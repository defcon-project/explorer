import type { MasternodePayoutsContract } from '@defcon/shared/dist/contracts';
import { matchPayment, parseBlockPayments, type NodeBlockPayment } from '../domain/payments/blockPayment';
import { Block } from '../models/Block';
import { MasternodePayment } from '../models/MasternodePayment';
import { Transaction } from '../models/Transaction';
import { satToBigInt, type SatLike } from '../utils/amounts';
import { createChainCache } from '../utils/chainCache';
import { logger } from '../utils/logger';
import { PeriodicTask } from '../utils/periodicTask';
import { getChainTip } from './chainTip.service';
import { rpcService } from './rpc.service';

/**
 * Records which masternode each block paid, and answers what one masternode was paid.
 *
 * The chain itself shows a payment to an address, and many masternodes share one. DeFCoN Core knows
 * the masternode (`masternode payments`), so it is asked once for every new block, and its answer is
 * kept when the block's coinbase bears it out. The record starts with the newest block of the first
 * run and only goes forward: filling in the blocks before it is a step of its own.
 */

const TICK_MS = 20_000;
/** Blocks asked for in one call while the record is behind. */
const BATCH = 50;
/**
 * Core will never answer for such a block, so the record does not wait for it. Every other error is
 * the node's state: it is down, its transaction index is missing or still being built, or it has not
 * connected our block yet. The record then waits, because a block that was passed over is not asked
 * for again and its payment would stay without a masternode for good.
 */
const NO_ANSWER_FOR_BLOCK = /is not valid/;
/** How long the node is left alone after an error. */
const AFTER_ERROR_MS = 5 * 60_000;

type StoredBlock = { height: number; hash: string; time: number };
type StoredCoinbase = {
  txid: string;
  blockhash: string;
  vout?: Array<{ n?: number; valueSat?: SatLike; scriptPubKey?: { hex?: string } }>;
};

export class MasternodePayoutRecorder {
  private stopped = false;
  private waitUntilMs = 0;
  private readonly task = new PeriodicTask({
    intervalMs: TICK_MS,
    run: async () => {
      if (Date.now() >= this.waitUntilMs) await this.record();
    },
    onError: (error) => {
      this.waitUntilMs = Date.now() + AFTER_ERROR_MS;
      logger.warn(`The masternode payments could not be recorded; the next try is in ${AFTER_ERROR_MS / 60_000} minutes:`, error);
    },
  });

  start(): Promise<void> {
    this.stopped = false;
    return this.task.start();
  }

  stop(): void {
    this.stopped = true;
    this.task.stop();
  }

  /** Brings the record up to the newest indexed block. */
  async record(): Promise<void> {
    let next = await this.nextHeight();
    while (next != null && !this.stopped) {
      const blocks = await Block.find({ height: { $gte: next } })
        .sort({ height: 1 })
        .limit(BATCH)
        .select({ height: 1, hash: 1, time: 1, _id: 0 })
        .lean<StoredBlock[]>();
      const first: number = next;
      const run = blocks.filter((block, index) => block.height === first + index);
      if (run.length === 0) return;

      const payments = await this.ask(run);
      const rows = await this.rows(run.slice(0, payments.length), payments);
      if (rows.length > 0) await MasternodePayment.insertMany(rows);
      // The node is on other blocks than ours: the indexer has to follow it first.
      if (rows.length < payments.length) return;
      next = first + rows.length;
    }
  }

  /** The block to record next; null while our blocks are being replaced. */
  private async nextHeight(): Promise<number | null> {
    for (;;) {
      const newest = await MasternodePayment.findOne().sort({ height: -1 }).select({ height: 1, hash: 1 }).lean<{ height: number; hash: string }>();
      if (!newest) return (await getChainTip()).height;
      const block = await Block.findOne({ height: newest.height }).select({ hash: 1 }).lean<{ hash: string }>();
      if (!block) return null;
      if (block.hash === newest.hash) return newest.height + 1;
      // A rollback deletes the rows of the replaced blocks. This one was written at that very moment.
      await MasternodePayment.deleteOne({ height: newest.height, hash: newest.hash });
    }
  }

  /** What the node says of these blocks: as many of them as it answers for, at least one. */
  private async ask(run: StoredBlock[]): Promise<Array<NodeBlockPayment | null>> {
    try {
      const answer = parseBlockPayments(await rpcService.call('masternode', ['payments', run[0].hash, run.length]));
      // Nothing is said of the first block of the chain, which pays nobody.
      return answer.length > 0 ? answer.slice(0, run.length) : [null];
    } catch (error) {
      // One block without an answer fails the whole call: alone, it shows which one it is.
      if (run.length > 1) return this.ask(run.slice(0, 1));
      if (NO_ANSWER_FOR_BLOCK.test(String((error as Error)?.message))) return [null];
      throw error;
    }
  }

  private async rows(run: StoredBlock[], payments: Array<NodeBlockPayment | null>) {
    const coinbases = await Transaction.find({ blockhash: { $in: run.map((block) => block.hash) }, isCoinbase: true })
      .select({ txid: 1, blockhash: 1, 'vout.n': 1, 'vout.valueSat': 1, 'vout.scriptPubKey.hex': 1, _id: 0 })
      .lean<StoredCoinbase[]>();
    const coinbaseOf = new Map(coinbases.map((tx) => [tx.blockhash, tx]));

    const rows = [];
    for (const [index, block] of run.entries()) {
      const payment = payments[index];
      if (payment && payment.blockhash !== block.hash) break;
      const coinbase = coinbaseOf.get(block.hash);
      const outputs = (coinbase?.vout ?? []).map((output, n) => ({
        n: output.n ?? n, amountSat: satToBigInt(output.valueSat), script: output.scriptPubKey?.hex ?? '',
      }));
      const matched = payment ? matchPayment(payment, outputs) : null;
      if (payment && !matched) logger.warn(`Block ${block.height}: the masternode payment the node reports is not in the coinbase; recorded without a masternode.`);
      rows.push({
        height: block.height, hash: block.hash, time: block.time,
        proTxHash: matched?.proTxHash ?? null, txid: matched ? coinbase!.txid : null,
        outputs: (matched?.outputs ?? []).map((output) => ({ ...output, amountSat: output.amountSat.toString() })),
      });
    }
    return rows;
  }
}

export const masternodePayoutRecorder = new MasternodePayoutRecorder();

export type PayoutDays = MasternodePayoutsContract['days'];

const payoutCache = createChainCache<string, MasternodePayoutsContract>({ ttlMs: 30_000, staleMs: 10 * 60_000, maxEntries: 300 });

interface PaymentSum {
  count: number;
  amountSat: bigint;
}

/** What the coinbases of some blocks paid to `address`. */
async function coinbasePayments(address: string, blockheight: Record<string, unknown>): Promise<PaymentSum> {
  const [sum] = await Transaction.aggregate<{ count: number; amountSat: SatLike }>([
    { $match: { 'vout.scriptPubKey.addresses': address, blockheight, isCoinbase: true } },
    {
      $project: {
        paid: {
          $sum: {
            $map: {
              input: { $filter: { input: '$vout', as: 'output', cond: { $in: [address, { $ifNull: ['$$output.scriptPubKey.addresses', []] }] } } },
              as: 'output',
              in: '$$output.valueSat',
            },
          },
        },
      },
    },
    { $group: { _id: null, count: { $sum: 1 }, amountSat: { $sum: '$paid' } } },
  ]);
  return { count: sum?.count ?? 0, amountSat: satToBigInt(sum?.amountSat) };
}

/** What `address` got from the blocks from `fromHeight` on of which no masternode is known: those before the record, and those without a proven one. */
async function unassignedPayments(address: string, fromHeight: number, recordedFrom: number | null): Promise<{ count: number; amountSat: string }> {
  const unproven = recordedFrom == null ? [] : await MasternodePayment.find({ proTxHash: null, height: { $gte: Math.max(fromHeight, recordedFrom) } })
    .select({ height: 1, _id: 0 })
    .lean<Array<{ height: number }>>();
  const none: PaymentSum = { count: 0, amountSat: 0n };
  const [before, since] = await Promise.all([
    recordedFrom != null && recordedFrom <= fromHeight
      ? none
      : coinbasePayments(address, { $gte: fromHeight, ...(recordedFrom == null ? {} : { $lt: recordedFrom }) }),
    unproven.length === 0 ? none : coinbasePayments(address, { $in: unproven.map((row) => row.height) }),
  ]);
  return { count: before.count + since.count, amountSat: (before.amountSat + since.amountSat).toString() };
}

async function readPayouts(proTxHash: string, days: PayoutDays, payee: { address: string; sharedBy: number } | null): Promise<MasternodePayoutsContract> {
  const to = Math.floor(Date.now() / 1000);
  const from = to - days * 86_400;
  const edge = (order: 1 | -1) => MasternodePayment.findOne().sort({ height: order }).select({ height: 1, time: 1 }).lean<{ height: number; time: number }>();
  const [tip, first, last, rows, firstBlock] = await Promise.all([
    getChainTip(),
    edge(1),
    edge(-1),
    MasternodePayment.find({ proTxHash, time: { $gte: from } })
      .sort({ height: -1 })
      .lean<Array<{ height: number; time: number; txid: string; outputs: Array<{ address: string; amountSat: SatLike }> }>>(),
    Block.findOne({ time: { $gte: from } }).sort({ time: 1 }).select({ height: 1 }).lean<{ height: number }>(),
  ]);

  const payouts = rows.map((row) => {
    const outputs = row.outputs.map((output) => ({ address: output.address, amountSat: satToBigInt(output.amountSat) }));
    return {
      height: row.height,
      time: row.time,
      txid: row.txid,
      amountSat: outputs.reduce((sum, output) => sum + output.amountSat, 0n).toString(),
      outputs: outputs.map((output) => ({ address: output.address, amountSat: output.amountSat.toString() })),
    };
  });
  return {
    proTxHash,
    days,
    from,
    to,
    recorded: first && last
      ? { fromHeight: first.height, fromTime: first.time, toHeight: last.height, blocksBehind: Math.max(0, tip.height - last.height) }
      : null,
    total: { count: payouts.length, amountSat: payouts.reduce((sum, payout) => sum + BigInt(payout.amountSat), 0n).toString() },
    payouts,
    unassigned: payee && {
      ...payee,
      ...(firstBlock ? await unassignedPayments(payee.address, firstBlock.height, first?.height ?? null) : { count: 0, amountSat: '0' }),
    },
  };
}

/** What the blocks of the last `days` days paid to one masternode, and what its payout address got that cannot be tied to one. */
export function getMasternodePayouts(proTxHash: string, days: PayoutDays, payee: { address: string; sharedBy: number } | null): Promise<MasternodePayoutsContract> {
  return payoutCache.get(`${proTxHash}:${days}:${payee?.address ?? ''}:${payee?.sharedBy ?? 0}`, () => readPayouts(proTxHash, days, payee));
}
