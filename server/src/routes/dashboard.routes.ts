import { Router, Request, Response } from 'express';
import { Block } from '../models/Block';
import { SyncState } from '../models/SyncState';
import { Transaction, transferCandidateFilter } from '../models/Transaction';
import { config } from '../config';
import { withCachePolicy } from '../middleware/cachePolicy';
import { getChainEpoch } from '../services/chainEpoch.service';
import { getChainTip } from '../services/chainTip.service';
import { withChainLock } from '../services/chainLock.service';
import { rpcService } from '../services/rpc.service';
import { getStatsData } from '../services/stats.service';
import { withBlockProducers } from '../services/blockRoles.service';
import { isTransfer, type TransferTx } from '../utils/transfers';
import { normalizeBlockAmounts, normalizeTransactionAmounts } from '../utils/amounts';
import { sendInternalError } from '../utils/validation';
import { mapPublicSyncError } from '../utils/publicSyncError';
import { logger } from '../utils/logger';

const router = Router();

// The two lists on the home page show the same number of rows.
const BLOCKS_LIMIT = 10;
const TXS_LIMIT = 10;
// The "Transfers" list is read from the transfers index in batches of this many. Nearly every entry
// there is a transfer, so the first batch normally holds the whole list.
const TRANSFER_BATCH = 20;
const TTL_MS = Math.max(15_000, Math.min(30_000, config.cache.ttlSeconds * 2000));
const STALE_MAX_MS = Math.max(TTL_MS * 4, 120_000);

const BLOCK_LIST_PROJECTION = {
  hash: 1,
  height: 1,
  time: 1,
  nTx: 1,
  difficulty: 1,
  totalValueOutSat: 1,
  minedBy: 1,
  rewardSat: 1,
  size: 1,
  // The first two transactions name the block's producer (withBlockProducers).
  txids: { $slice: 2 },
};

const TX_LIST_PROJECTION = {
  txid: 1,
  blockheight: 1,
  blocktime: 1,
  totalValueOutSat: 1,
  totalValueInSat: 1,
  feeSat: 1,
  isCoinbase: 1,
  size: 1,
  // Version 3 marks the special transactions, among them a masternode's provider transactions.
  version: 1,
  // What the client needs to tell a stake from a transfer (classifyTransaction).
  'vin.address': 1,
  'vout.valueSat': 1,
  'vout.scriptPubKey.type': 1,
  'vout.scriptPubKey.addresses': { $slice: 1 },
};

// What isTransfer needs, so that only transfers are listed.
const TRANSFER_PROJECTION = {
  ...TX_LIST_PROJECTION,
  'vout.scriptPubKey.hex': 1,
  'vout.scriptPubKey.addresses': 1,
};

function withBlockConfirmations<T extends { height: number; confirmations?: number }>(
  block: T,
  bestHeight: number
): T {
  (block as Record<string, unknown>).confirmations = Math.max(0, bestHeight - block.height + 1);
  return block;
}

function withTxConfirmations<T extends { blockheight: number; confirmations?: number }>(
  tx: T,
  bestHeight: number
): T {
  (tx as Record<string, unknown>).confirmations = Math.max(0, bestHeight - tx.blockheight + 1);
  return tx;
}

type DashboardPayload = {
  success: true;
  data: {
    stats: Awaited<ReturnType<typeof getStatsData>>;
    sync: {
      isRunning: boolean;
      lastSyncedHeight: number;
      daemonHeight: number;
      blocksRemaining: number;
      progress: number;
      error: string | null;
    };
    blocks: Array<Record<string, unknown>>;
    txs: Array<Record<string, unknown>>;
    /** The latest transactions that move coins, however old (the home page's "Transfers"). */
    transfers: Array<Record<string, unknown>>;
  };
};

// Moves on when a block is indexed at the chain tip, and with the chain epoch when blocks were
// replaced. A snapshot of an earlier generation is out of date even within its TTL; it stays only as
// the fallback for a failed rebuild, and one from before a rollback (an earlier epoch) not even so.
let tipBlocks = 0;
const currentGeneration = () => tipBlocks + getChainEpoch();
type Snapshot = { atMs: number; payload: DashboardPayload; generation: number; epoch: number };
let cached: Snapshot | null = null;
let inFlight: { generation: number; epoch: number; promise: Promise<DashboardPayload> } | null = null;
// When each overview's build started, for the age its answers give. Kept beside the payload, which
// every answer and the snapshot share, so that an answer never writes into it.
const builtAt = new WeakMap<DashboardPayload, number>();

/** An overview as an answer gives it: with its age, and marked when it stands in for a failed rebuild. */
type AgedDashboardPayload = DashboardPayload & {
  data: DashboardPayload['data'] & { ageSeconds?: number; stale?: true };
};

/**
 * A copy of the overview with its age in whole seconds by the server's clock (a visitor's clock may
 * be off, so the answer gives no time of day), and `stale: true` when it is the fallback for a
 * failed rebuild. Without a known build time there is no age. Each block carries its ChainLock
 * state of this moment: the kept overview has none, because a lock arrives seconds after its block.
 */
function withAge(payload: DashboardPayload, stale = false): AgedDashboardPayload {
  const at = builtAt.get(payload);
  const age = at == null ? {} : { ageSeconds: Math.max(0, Math.floor((Date.now() - at) / 1000)) };
  const blocks = payload.data.blocks.map((block) => withChainLock(block as Record<string, unknown> & { height: number }));
  return { ...payload, data: { ...payload.data, blocks, ...age, ...(stale ? { stale: true as const } : {}) } };
}

/** The snapshot that can stand in for a build: of the current chain, and not too old. */
function usableSnapshot(): Snapshot | null {
  return cached && cached.epoch === getChainEpoch() && Date.now() - cached.atMs < STALE_MAX_MS ? cached : null;
}

type ListedTx = Record<string, unknown> & TransferTx & { blockheight: number };

/**
 * The latest transactions that move coins (isTransfer), newest first and however old. They are read
 * from the transfers index, which leaves out the block rewards, stakes and protocol transactions in
 * between; what it still holds, such as a masternode's provider transaction, is sorted out here.
 */
async function latestTransfers(): Promise<ListedTx[]> {
  const found: ListedTx[] = [];
  const cursor = Transaction.find(transferCandidateFilter())
    .sort({ blockheight: -1, _id: -1 })
    .select(TRANSFER_PROJECTION)
    .lean<ListedTx>()
    .cursor({ batchSize: TRANSFER_BATCH });
  try {
    for await (const tx of cursor) {
      if (!isTransfer(tx)) continue;
      found.push(tx);
      if (found.length >= TXS_LIMIT) break;
    }
  } finally {
    // Leaving the loop early does not close a Mongoose cursor.
    await cursor.close().catch(() => undefined);
  }
  return found;
}

async function buildDashboardPayload(): Promise<DashboardPayload> {
  const [stats, tip, blocks, txs, latestTransferTxs, syncState, daemonHeightResult] = await Promise.all([
    getStatsData(),
    getChainTip(),
    Block.find()
      .sort({ height: -1 })
      .limit(BLOCKS_LIMIT)
      .select(BLOCK_LIST_PROJECTION)
      .lean<Array<Record<string, unknown> & { height: number; txids?: unknown }>>()
      .then(withBlockProducers),
    Transaction.find().sort({ blockheight: -1, _id: -1 }).limit(TXS_LIMIT).select(TX_LIST_PROJECTION).lean(),
    latestTransfers(),
    SyncState.findOne({ key: 'main' }).lean(),
    rpcService.getBlockCount().catch(() => null),
  ]);

  const bestHeight = tip.height;
  const normalizedBlocks = blocks.map((block) =>
    withBlockConfirmations(normalizeBlockAmounts(block), bestHeight)
  );
  const normalizeTx = (tx: Record<string, unknown> & { blockheight: number }) =>
    withTxConfirmations(normalizeTransactionAmounts(tx, { maxVoutAddresses: 1 }), bestHeight);
  const normalizedTxs = txs.map(normalizeTx);
  const transfers = latestTransferTxs.map(normalizeTx);

  const daemonHeight = typeof daemonHeightResult === 'number' ? daemonHeightResult : -1;
  const lastSyncedHeight = syncState?.lastSyncedHeight ?? -1;
  const rawProgress = daemonHeight > 0 ? ((lastSyncedHeight + 1) / (daemonHeight + 1)) * 100 : 0;
  const progress = Math.max(0, Math.min(100, rawProgress));

  return {
    success: true,
    data: {
      stats,
      sync: {
        isRunning: syncState?.isRunning ?? false,
        lastSyncedHeight,
        daemonHeight,
        blocksRemaining: daemonHeight >= 0 ? Math.max(0, daemonHeight - lastSyncedHeight) : 0,
        progress: Math.round(progress * 100) / 100,
        error: mapPublicSyncError(syncState?.error, typeof daemonHeightResult === 'number').error,
      },
      blocks: normalizedBlocks,
      txs: normalizedTxs,
      transfers,
    },
  };
}

export async function getDashboardPayload(): Promise<DashboardPayload> {
  const generation = currentGeneration();
  if (cached && cached.generation === generation && Date.now() - cached.atMs < TTL_MS) {
    return cached.payload;
  }

  // A build that started before the latest block is not joined: it may have read the old lists.
  if (!inFlight || inFlight.generation !== generation) {
    const startedAt = Date.now();
    const promise = buildDashboardPayload().then((payload) => {
      builtAt.set(payload, startedAt);
      return payload;
    });
    inFlight = { generation, epoch: getChainEpoch(), promise };
  }

  const activeInFlight = inFlight;
  try {
    const payload = await activeInFlight.promise;
    // An older build that finishes late does not replace a newer snapshot.
    if (!cached || activeInFlight.generation >= cached.generation) {
      cached = { atMs: Date.now(), payload, generation: activeInFlight.generation, epoch: activeInFlight.epoch };
    }
    return payload;
  } finally {
    if (inFlight === activeInFlight) {
      inFlight = null;
    }
  }
}

/**
 * The overview the server puts into the home page's HTML. The page asks for a fresh copy as soon
 * as it runs, so the kept snapshot, up to STALE_MAX_MS old, goes into the page at once; when it
 * is out of date (past its TTL, or from before the latest block) it is rebuilt behind it. Only
 * without a usable snapshot (just after a start, or a rollback) does the page wait for a build.
 * It carries its age, so that the page dates its rows by when they were built; it is never marked
 * stale, because nothing has failed: the page's own request says whether the refresh works.
 */
export async function getDashboardBootPayload(): Promise<AgedDashboardPayload> {
  const kept = usableSnapshot();
  if (!kept) return withAge(await getDashboardPayload());
  if (kept.generation !== currentGeneration() || Date.now() - kept.atMs >= TTL_MS) {
    getDashboardPayload().catch((error) => logger.debug('Home page overview rebuild failed:', error));
  }
  return withAge(kept.payload);
}

export async function prewarmDashboardOverviewCache(): Promise<void> {
  await getDashboardPayload();
}

/**
 * Sync calls this when it indexes a block at the chain tip (not while catching up): the next
 * request, or the prewarm sync starts right after, builds a new snapshot. Until one is built the
 * current snapshot stays as the fallback for a failed rebuild.
 */
export function invalidateDashboardCache(): void {
  tipBlocks += 1;
}

router.get('/overview', withCachePolicy('no-store'), async (_req: Request, res: Response) => {
  try {
    try {
      return res.json(withAge(await getDashboardPayload()));
    } catch (error) {
      // The rebuild failed: the kept overview answers, up to STALE_MAX_MS old, and says so.
      const kept = usableSnapshot();
      if (kept) return res.json(withAge(kept.payload, true));
      throw error;
    }
  } catch (error) {
    sendInternalError(res, 'Failed to fetch dashboard overview', error);
  }
});

export default router;
