import { BURN } from '@defcon/shared';
import type { BurnContract, PendingBurnContract } from '@defcon/shared/dist/contracts';
import { Address } from '../models/Address';
import { Transaction } from '../models/Transaction';
import { exactSat } from '../utils/blockRoles';
import { createChainCache } from '../utils/chainCache';
import { logger } from '../utils/logger';
import { withChainLock } from './chainLock.service';
import { rpcService } from './rpc.service';
import { normalizeSat } from './sync/addressIndexing';

/**
 * The DFCN that was burned, read from the stored transactions, so it follows the chain: a block that is
 * replaced takes its burns with it.
 *
 * Two outputs burn, and only with an amount: one that pays the burn address, and one that holds the
 * script itself. Any other OP_RETURN output is a note, or lost to somebody else's mistake: it is not
 * counted. What each one is, is told by the whole output script, not by the address or the text.
 */

/** In satoshis: paid to the burn address, and burned in an output that holds the script itself. */
interface Burned {
  toAddressSat: bigint;
  directSat: bigint;
}
export type BurnedTotal = Burned & { count: number };

type Output = { scriptPubKey?: { hex?: unknown } | null } | null | undefined;

/** What a transaction burned, or null when it burned nothing. `amountOf` reads an output's satoshis. */
export function burnedBy<T extends Output>(vout: readonly T[] | null | undefined, amountOf: (output: T) => bigint | null): Burned | null {
  const burned: Burned = { toAddressSat: 0n, directSat: 0n };
  for (const output of vout ?? []) {
    const script = output?.scriptPubKey?.hex;
    if (script === BURN.ADDRESS_SCRIPT) burned.toAddressSat += amountOf(output) ?? 0n;
    if (script === BURN.SCRIPT) burned.directSat += amountOf(output) ?? 0n;
  }
  return burned.toAddressSat + burned.directSat > 0n ? burned : null;
}

const inText = ({ toAddressSat, directSat }: Burned) => ({
  amountSat: (toAddressSat + directSat).toString(), toAddressSat: toAddressSat.toString(), directSat: directSat.toString(),
});

/**
 * The transactions that burned something. The first kind is found by the index of addresses, the second
 * by an index that holds only such transactions (`direct_burns`): its outputs have no address.
 */
function burnFilter() {
  const pays = (hex: string) => ({ $elemMatch: { 'scriptPubKey.hex': hex, valueSat: { $gt: 0 } } });
  return {
    $or: [
      { involvedAddresses: BURN.ADDRESS, vout: pays(BURN.ADDRESS_SCRIPT) },
      { 'vout.scriptPubKey.hex': BURN.SCRIPT, vout: pays(BURN.SCRIPT) },
    ],
  };
}

const totalCache = createChainCache<'total', BurnedTotal>({ ttlMs: 3_000, staleMs: 60_000, maxEntries: 1 });

/** All that was burned in blocks. */
export function readBurnedTotal(): Promise<BurnedTotal> {
  return totalCache.get('total', async () => {
    const sumOf = (hex: string) => ({
      $sum: { $map: { input: { $filter: { input: '$vout', as: 'out', cond: { $eq: ['$$out.scriptPubKey.hex', hex] } } }, as: 'out', in: '$$out.valueSat' } },
    });
    const [sum] = await Transaction.aggregate<{ count: number; toAddress: unknown; direct: unknown }>([
      { $match: burnFilter() },
      { $project: { toAddress: sumOf(BURN.ADDRESS_SCRIPT), direct: sumOf(BURN.SCRIPT) } },
      { $group: { _id: null, count: { $sum: 1 }, toAddress: { $sum: '$toAddress' }, direct: { $sum: '$direct' } } },
    ]);
    return { count: sum?.count ?? 0, toAddressSat: exactSat(sum?.toAddress) ?? 0n, directSat: exactSat(sum?.direct) ?? 0n };
  });
}

type StoredBurn = { txid: string; blockheight: number; blocktime: number; vout?: Array<{ valueSat?: unknown; scriptPubKey?: { hex?: string } }> };

/** One page of the burns in blocks, newest first, each with the ChainLock state of this moment. */
async function readBurns(page: number, limit: number): Promise<BurnContract[]> {
  const txs = await Transaction.find(burnFilter())
    .sort({ blockheight: -1, _id: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .select({ _id: 0, txid: 1, blockheight: 1, blocktime: 1, 'vout.valueSat': 1, 'vout.scriptPubKey.hex': 1 })
    .lean<StoredBurn[]>();
  return txs.flatMap(({ txid, blockheight, blocktime, vout }) => {
    const burned = burnedBy(vout, (output) => exactSat(output?.valueSat));
    return burned ? [withChainLock({ txid, height: blockheight, time: blocktime, ...inText(burned) })] : [];
  });
}

type RawTransaction = { vout?: Array<{ value?: number; valueSat?: unknown; scriptPubKey?: { hex?: string } }> };

/** Core gives at most this many transactions in one answer. */
const ASKED_AT_ONCE = 100;
/** The most new transactions looked at in one read; a mempool that holds more is looked through over the next ones. */
const NEW_PER_READ = 500;
const PENDING_TTL_MS = 5_000;

/** The burns that wait in the node's mempool. Each transaction is read once and remembered while it waits. */
export class PendingBurns {
  private known = new Map<string, Burned | null>();
  private last: { atMs: number; burns: Promise<PendingBurnContract[] | null> } | null = null;

  /** Null when the node does not answer, or while part of a long mempool is still to be looked at: neither is "nothing waits". */
  read(): Promise<PendingBurnContract[] | null> {
    const age = this.last ? Date.now() - this.last.atMs : Infinity;
    if (!this.last || age < 0 || age >= PENDING_TTL_MS) {
      this.last = {
        atMs: Date.now(),
        burns: this.ask().catch((error) => {
          logger.debug('The mempool could not be searched for burns:', error);
          return null;
        }),
      };
    }
    return this.last.burns;
  }

  private async ask(): Promise<PendingBurnContract[] | null> {
    const waiting = await rpcService.getRawMemPool();
    const known = new Map<string, Burned | null>();
    for (const txid of waiting) {
      const burned = this.known.get(txid);
      if (burned !== undefined) known.set(txid, burned);
    }
    const left = waiting.filter((txid) => !known.has(txid));
    const unknown = left.slice(0, NEW_PER_READ);
    for (let at = 0; at < unknown.length; at += ASKED_AT_ONCE) {
      const txids = unknown.slice(at, at + ASKED_AT_ONCE);
      const answers = await rpcService.getRawTransactionMulti(txids);
      for (const txid of txids) {
        // The text "None" stands for one that has left the mempool since: it is not remembered.
        const tx = answers?.[txid];
        if (tx && typeof tx === 'object') known.set(txid, burnedBy((tx as RawTransaction).vout, (output) => normalizeSat(output?.valueSat, output?.value)));
      }
    }
    this.known = known;
    if (left.length > unknown.length) return null;
    return waiting.flatMap((txid) => {
      const burned = known.get(txid);
      return burned ? [{ txid, ...inText(burned) }] : [];
    });
  }
}

const pendingBurns = new PendingBurns();

/** Everything the burn page shows. */
export async function readBurnPage(page: number, limit: number) {
  const [total, burns, pending] = await Promise.all([readBurnedTotal(), readBurns(page, limit), pendingBurns.read()]);
  // A transaction that is in a stored block waits no more, whatever the node said a moment ago.
  const stored = pending?.length
    ? await Transaction.find({ txid: { $in: pending.map(({ txid }) => txid) } }).select({ _id: 0, txid: 1 }).lean<Array<{ txid: string }>>()
    : [];
  const inBlocks = new Set(stored.map(({ txid }) => txid));
  return {
    data: {
      address: BURN.ADDRESS, script: BURN.SCRIPT, addressScript: BURN.ADDRESS_SCRIPT,
      total: { count: total.count, ...inText(total) },
      burns,
      pending: pending && pending.filter(({ txid }) => !inBlocks.has(txid)),
    },
    pagination: { page, limit, total: total.count, pages: Math.ceil(total.count / limit) },
  };
}

/**
 * What circulates, from the node's `moneysupply`: Core adds up every output of every block less every
 * input (`nMoneySupply` in ConnectBlock, src/validation.cpp). Neither kind of burn is taken off there,
 * not even an OP_RETURN output, which the node does leave out of its unspent outputs.
 */
export async function withoutBurned(moneySupplySat: bigint): Promise<bigint> {
  const { toAddressSat, directSat } = await readBurnedTotal();
  const left = moneySupplySat - toAddressSat - directSat;
  return left > 0n ? left : 0n;
}

/**
 * What circulates while the node does not say how much there is: the sum of all balances, those of scripts
 * included. They hold what the burn address got, but not what was burned directly: that has no address.
 */
export async function supplyOfBalances(): Promise<bigint> {
  const [[sum], { toAddressSat }] = await Promise.all([
    Address.aggregate<{ totalSat: unknown }>([
      { $match: { balanceSat: { $gt: 0 } } },
      { $group: { _id: null, totalSat: { $sum: '$balanceSat' } } },
    ]),
    readBurnedTotal(),
  ]);
  const left = (exactSat(sum?.totalSat) ?? 0n) - toAddressSat;
  return left > 0n ? left : 0n;
}
