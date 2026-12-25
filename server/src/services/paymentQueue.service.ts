import { COIN, expectedBlockTimeMs, masternodePaymentAt } from '@defcon/shared';
import type { MasternodePaymentQueueContract } from '@defcon/shared/dist/contracts';
import { buildPaymentQueue, parseRegistrations } from '../domain/payments/paymentQueue';
import { Block } from '../models/Block';
import { createChainCache } from '../utils/chainCache';
import { getChainTip } from './chainTip.service';
import { rpcService } from './rpc.service';
import { resolveV231ActivationHeight } from './v231Activation.service';

/**
 * When each masternode was paid last and which block will pay it next, for the whole list at once.
 *
 * The list changes only with a block, so the node is asked once per block for all visitors. It is
 * asked for the list at our own newest block: the places, the block times and the height the site
 * shows then belong together even while the indexer is behind the node.
 */
const TTL_MS = 10 * 60_000;
/** How long the last answer may stand in while the node fails. It names the block it belongs to. */
const STALE_MS = 30 * 60_000;

const queueCache = createChainCache<'queue', MasternodePaymentQueueContract>({ ttlMs: TTL_MS, staleMs: STALE_MS, maxEntries: 1 });

async function readBlockTimes(heights: number[]): Promise<Map<number, number>> {
  if (heights.length === 0) return new Map();
  const blocks = await Block.find({ height: { $in: heights } })
    .select({ height: 1, time: 1, _id: 0 })
    .lean<Array<{ height: number; time: number }>>();
  return new Map(blocks.map((block) => [block.height, block.time]));
}

async function readQueue(tip: { height: number; time: number }): Promise<MasternodePaymentQueueContract> {
  const [list, v231Height] = await Promise.all([
    rpcService.call('protx', ['list', 'registered', 1, tip.height]),
    resolveV231ActivationHeight(),
  ]);
  const { queueLength, entries } = buildPaymentQueue(parseRegistrations(list), tip.height);
  const paidHeights = new Set(entries.flatMap((entry) => (entry.lastPaidHeight ? [entry.lastPaidHeight] : [])));
  const times = await readBlockTimes([...paidHeights]);

  return {
    height: tip.height,
    blockTime: tip.time,
    observedAt: new Date().toISOString(),
    secondsPerBlock: COIN.BLOCK_TIME_SECONDS,
    reward: masternodePaymentAt(tip.height + 1, v231Height),
    queueLength,
    entries: entries.map((entry) => ({
      ...entry,
      lastPaidAt: entry.lastPaidHeight ? times.get(entry.lastPaidHeight) ?? null : null,
    })),
  };
}

async function queueAt(tip: { height: number; time: number }): Promise<MasternodePaymentQueueContract> {
  if (tip.height <= 0) throw new Error('No block is indexed yet');
  return queueCache.get('queue', () => readQueue(tip), (queue) => queue.height === tip.height);
}

export async function getPaymentQueue(): Promise<MasternodePaymentQueueContract> {
  return queueAt(await getChainTip());
}

export interface PayoutPlace {
  /** 1: the next block pays it. */
  queuePosition: number | null;
  /** In how many seconds that is expected. */
  nextPayoutEta: number | null;
}
const NO_PLACE: PayoutPlace = { queuePosition: null, nextPayoutEta: null };
/** How long the answer about one masternode waits for its place: the rest of it does not depend on the order. */
const PLACE_WAIT_MS = 2_000;

async function readPlace(proTxHash: string): Promise<PayoutPlace> {
  const tip = await getChainTip();
  const queue = await queueAt(tip);
  const nextHeight = queue.entries.find((entry) => entry.proTxHash === proTxHash)?.nextHeight;
  // While the node fails the order is older than the tip: the places are counted from the tip, and a
  // masternode whose block has come since has no known place.
  if (nextHeight == null || nextHeight <= tip.height) return NO_PLACE;
  const nowMs = Date.now();
  const newest = { height: tip.height, blockTime: tip.time, secondsPerBlock: queue.secondsPerBlock };
  return {
    queuePosition: nextHeight - tip.height,
    nextPayoutEta: Math.round((expectedBlockTimeMs(newest, nextHeight, nowMs) - nowMs) / 1000),
  };
}

/** Where one masternode stands in line; empty when it has no known place or the order does not come in time. */
export async function getPayoutPlace(proTxHash: string | null): Promise<PayoutPlace> {
  if (!proTxHash) return NO_PLACE;
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<PayoutPlace>((resolve) => { timer = setTimeout(() => resolve(NO_PLACE), PLACE_WAIT_MS); });
  try {
    return await Promise.race([readPlace(proTxHash.toLowerCase()).catch(() => NO_PLACE), limit]);
  } finally {
    clearTimeout(timer);
  }
}
