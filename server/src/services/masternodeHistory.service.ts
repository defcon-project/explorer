import type { MasternodeHistoryContract, SpecialTxContract } from '@defcon/shared/dist/contracts';
import { Block } from '../models/Block';
import { Transaction } from '../models/Transaction';
import { createChainCache } from '../utils/chainCache';
import { getChainTip } from './chainTip.service';
import { readMissingSpecialTx } from './specialTx.service';

/**
 * What the chain's transactions did to one masternode since its registration: the special
 * transactions that name it, as they are stored with each new block (specialTx.service.ts). Blocks
 * indexed before that feature have no such information, so the answer says where it begins.
 */

/** The newest changes are listed; a masternode that is updated all the time still gives a readable answer. */
const MAX_CHANGES = 200;

type StoredChange = { txid: string; blockheight: number; blocktime: number; special: SpecialTxContract };

/** Whether the transactions of the block at `height` were stored with their type: its coinbase tells. */
async function hasTypes(height: number): Promise<boolean> {
  const coinbase = await Transaction.findOne({ blockheight: height, isCoinbase: true }).select({ txType: 1 }).lean<{ txType?: number }>();
  return coinbase?.txType != null;
}

const startCache = createChainCache<'start', number | null>({
  ttlMs: 60 * 60_000,
  staleMs: 24 * 60 * 60_000,
  maxEntries: 1,
  // Until the first block with types is there, it can come with any new block.
  keep: (start) => start !== null,
});

/**
 * The first block whose transactions were stored with their type. Every block after it has them too,
 * so it is found by halving the chain: about twenty lookups by index, once an hour.
 */
export function firstTypedHeight(): Promise<number | null> {
  return startCache.get('start', async () => {
    let high = (await getChainTip()).height;
    if (!(await hasTypes(high))) return null;
    let low = -1; // the highest block known to be without
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (await hasTypes(middle)) high = middle;
      else low = middle;
    }
    return high;
  });
}

/** The newest changes of a masternode, one more than are listed; of one block, the later one first. */
export function newestChanges(proTxHash: string) {
  return Transaction.find({ 'special.proTxHash': proTxHash, txid: { $ne: proTxHash } })
    // Transactions are stored in the order of their block, which decides between two of the same block.
    .sort({ blockheight: -1, _id: -1 })
    .limit(MAX_CHANGES + 1);
}

async function readHistory(proTxHash: string, registeredHeight: number | null): Promise<MasternodeHistoryContract> {
  const [registration, found, typedFrom] = await Promise.all([
    // A masternode is known by the transaction that registered it.
    Transaction.findOne({ txid: proTxHash }).select({ txid: 1, blockhash: 1, blockheight: 1, blocktime: 1, version: 1, txType: 1, special: 1, _id: 0 })
      .lean<{ txid: string; blockhash: string; blockheight: number; blocktime: number; version?: number; txType?: number; special?: SpecialTxContract }>(),
    newestChanges(proTxHash)
      .select({ txid: 1, blockheight: 1, blocktime: 1, special: 1, _id: 0 })
      .lean<StoredChange[]>(),
    firstTypedHeight(),
  ]);
  const changes = found.slice(0, MAX_CHANGES);
  // With more changes than are listed, the list is complete only after the oldest one in it.
  const recordedFromHeight = typedFrom != null && found.length > changes.length
    ? Math.max(typedFrom, changes[changes.length - 1].blockheight + 1)
    : typedFrom;
  const height = registration?.blockheight ?? registeredHeight;
  const block = !registration && height != null ? await Block.findOne({ height }).select({ time: 1 }).lean<{ time: number }>() : null;
  return {
    proTxHash,
    registration: {
      txid: proTxHash,
      height,
      time: registration?.blocktime ?? block?.time ?? null,
      special: registration ? registration.special ?? (await readMissingSpecialTx(registration)).special ?? null : null,
    },
    changes: changes.map(({ txid, blockheight, blocktime, special }) => ({ txid, height: blockheight, time: blocktime, special })),
    recordedFromHeight,
  };
}

const historyCache = createChainCache<string, MasternodeHistoryContract>({ ttlMs: 30_000, staleMs: 10 * 60_000, maxEntries: 300 });

/** `registeredHeight` is the node's own word for a registration that is not in the database. */
export function getMasternodeHistory(proTxHash: string, registeredHeight: number | null): Promise<MasternodeHistoryContract> {
  return historyCache.get(proTxHash, () => readHistory(proTxHash, registeredHeight));
}
