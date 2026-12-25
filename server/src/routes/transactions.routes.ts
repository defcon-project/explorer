import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { Transaction } from '../models/Transaction';
import { config } from '../config';
import { getChainTip } from '../services/chainTip.service';
import { withTxChainLock } from '../services/chainLock.service';
import { readMissingSpecialTx } from '../services/specialTx.service';
import { txWatchService } from '../services/txWatch.service';
import { skipCache, skipCacheWhileAwaitingChainLock, withCachePolicy } from '../middleware/cachePolicy';
import type { TxLiveContract } from '@defcon/shared';
import { createChainCache } from '../utils/chainCache';
import { normalizeTransactionAmounts } from '../utils/amounts';
import {
  firstValidationIssueMessage,
  parseLatestCountQuery,
  parsePaginationQuery,
  sendInternalError,
  sendValidationError,
  txidParamSchema,
} from '../utils/validation';

const router = Router();
const LATEST_TXS_TTL_MS = Math.max(1000, Math.min(10_000, config.cache.ttlSeconds * 1000));
const LATEST_TXS_STALE_MAX_MS = Math.max(LATEST_TXS_TTL_MS * 4, 60_000);
const latestTxsCache = createChainCache<number, Array<Record<string, unknown>>>({
  ttlMs: LATEST_TXS_TTL_MS,
  staleMs: LATEST_TXS_STALE_MAX_MS,
  maxEntries: 100,
});
const TX_DETAIL_TTL_MS = Math.max(1000, Math.min(20_000, config.cache.ttlSeconds * 2_000));
const TX_DETAIL_STALE_MAX_MS = Math.max(TX_DETAIL_TTL_MS * 4, 120_000);
type TxDetail = Record<string, unknown> & { blockheight: number };
// The cache holds the transaction, not the answer: the confirmations are counted from the chain tip
// each time it is served, so a cached transaction does not keep the count it was first read with.
type TxDetailEntry = { tx: TxDetail; bestHeight: number };
const txDetailCache = createChainCache<string, TxDetailEntry | null>({
  ttlMs: TX_DETAIL_TTL_MS,
  staleMs: TX_DETAIL_STALE_MAX_MS,
  maxEntries: 512,
  // A transaction that is not indexed yet may arrive with the next block.
  keep: (entry) => entry !== null,
});
const totalTxCountCache = createChainCache<'total', number>({ ttlMs: 15_000, maxEntries: 1 });

/**
 * The answer for a cached transaction: a copy, with the confirmations counted from the current
 * tip, the ChainLock state of its block at this moment, and what the explorer saw of it while it
 * waited for a block. If the tip cannot be read, the height the transaction was cached with stands
 * in, so a database outage still gets the last known answer.
 */
async function txDetailPayload(
  txid: string,
  entry: TxDetailEntry
): Promise<{ success: true; data: TxDetail & { chainLocked?: boolean; live?: TxLiveContract } }> {
  const bestHeight = await getChainTip().then((tip) => tip.height, () => entry.bestHeight);
  const data: TxDetail & { chainLocked?: boolean; live?: TxLiveContract } =
    withTxConfirmations(withTxChainLock(entry.tx), bestHeight);
  const live = txWatchService.observed(txid);
  if (live) data.live = live;
  return { success: true, data };
}

function getTotalTxCount(): Promise<number> {
  return totalTxCountCache.get('total', async () => Transaction.countDocuments());
}

const TX_LIST_PROJECTION = {
  txid: 1,
  blockheight: 1,
  blocktime: 1,
  totalValueOutSat: 1,
  feeSat: 1,
  isCoinbase: 1,
  'vin.txid': 1,
  'vout.valueSat': 1,
  'vout.scriptPubKey.addresses': { $slice: 1 },
};

function withTxConfirmations<T extends { blockheight: number; confirmations?: number }>(
  tx: T,
  bestHeight: number
): T {
  (tx as Record<string, unknown>).confirmations = Math.max(0, bestHeight - tx.blockheight + 1);
  return tx;
}

router.get('/', withCachePolicy('short'), async (req: Request, res: Response) => {
  try {
    const paginationParsed = parsePaginationQuery(req.query as Record<string, unknown>, {
      page: 1,
      limit: 20,
    });
    if (!paginationParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(paginationParsed.error));
    }
    const { page, limit } = paginationParsed.data;
    const skip = (page - 1) * limit;
    const cursorModeRequested =
      req.query.cursor === '1' ||
      req.query.cursor === 'true';
    const cursorBlockheightRaw = req.query.cursorBlockheight;
    const cursorIdRaw = req.query.cursorId;

    let cursorBlockheight: number | null = null;
    if (
      cursorBlockheightRaw !== undefined &&
      cursorBlockheightRaw !== null &&
      String(cursorBlockheightRaw).trim() !== ''
    ) {
      const parsed = Number.parseInt(String(cursorBlockheightRaw), 10);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return sendValidationError(res, 'cursorBlockheight must be a positive integer');
      }
      cursorBlockheight = parsed;
    }

    let cursorId: string | null = null;
    if (cursorIdRaw !== undefined && cursorIdRaw !== null && String(cursorIdRaw).trim() !== '') {
      const parsed = String(cursorIdRaw).trim();
      if (!mongoose.Types.ObjectId.isValid(parsed)) {
        return sendValidationError(res, 'cursorId must be a valid ObjectId');
      }
      cursorId = parsed;
    }

    if (cursorId && cursorBlockheight == null) {
      return sendValidationError(res, 'cursorBlockheight is required when cursorId is provided');
    }

    if (cursorModeRequested || cursorBlockheight != null) {
      const query: Record<string, unknown> = {};
      if (cursorBlockheight != null && cursorId) {
        query.$or = [
          { blockheight: { $lt: cursorBlockheight } },
          { blockheight: cursorBlockheight, _id: { $lt: new mongoose.Types.ObjectId(cursorId) } },
        ];
      } else if (cursorBlockheight != null) {
        query.blockheight = { $lt: cursorBlockheight };
      }

      const [rows, tip] = await Promise.all([
        Transaction.find(query)
          .sort({ blockheight: -1, _id: -1 })
          .limit(limit + 1)
          .select(TX_LIST_PROJECTION)
          .lean(),
        getChainTip(),
      ]);

      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const bestHeight = tip.height;
      const data = pageRows.map((tx) =>
        withTxConfirmations(normalizeTransactionAmounts(tx, { maxVoutAddresses: 1 }), bestHeight)
      );
      const lastRow = pageRows.length > 0 ? (pageRows[pageRows.length - 1] as { blockheight: number; _id: unknown }) : null;
      const nextCursor =
        hasMore && lastRow
          ? {
              cursorBlockheight: lastRow.blockheight,
              cursorId: String(lastRow._id),
            }
          : null;

      return res.json({
        success: true,
        data,
        cursor: {
          mode: 'cursor',
          hasMore,
          next: nextCursor,
        },
      });
    }

    const [txs, total, tip] = await Promise.all([
      Transaction.find()
        .sort({ blockheight: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .select(TX_LIST_PROJECTION)
        .lean(),
      getTotalTxCount(),
      getChainTip(),
    ]);
    const bestHeight = tip.height;
    const data = txs.map((tx) =>
      withTxConfirmations(normalizeTransactionAmounts(tx, { maxVoutAddresses: 1 }), bestHeight)
    );

    res.json({
      success: true,
      data,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    sendInternalError(res, 'Failed to fetch transactions', error);
  }
});

router.get('/latest', withCachePolicy('short'), async (req: Request, res: Response) => {
  try {
    const countParsed = parseLatestCountQuery(req.query as Record<string, unknown>, 10);
    if (!countParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(countParsed.error));
    }
    const { count } = countParsed.data;
    const data = await latestTxsCache.get(count, async () => {
      const [txs, tip] = await Promise.all([
        Transaction.find()
          .sort({ blockheight: -1, _id: -1 })
          .limit(count)
          .select(TX_LIST_PROJECTION)
          .lean(),
        getChainTip(),
      ]);
      return txs.map((tx) =>
        withTxConfirmations(normalizeTransactionAmounts(tx, { maxVoutAddresses: 1 }), tip.height)
      );
    });
    return res.json({ success: true, data });
  } catch (error) {
    sendInternalError(res, 'Failed to fetch transactions', error);
  }
});

router.get('/:txid', withCachePolicy('short'), async (req: Request, res: Response) => {
  try {
    const paramParsed = txidParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(paramParsed.error));
    }
    // The schema lowers the id, so it is also the cache key.
    const { txid } = paramParsed.data;
    const entry = await txDetailCache.get(txid, async () => {
      const [tx, tip] = await Promise.all([
        Transaction.findOne({ txid }).lean<Record<string, unknown> & { blockheight: number }>(),
        getChainTip(),
      ]);
      if (!tx) return null;
      return { tx: normalizeTransactionAmounts({ ...tx, ...(await readMissingSpecialTx(tx)) }), bestHeight: tip.height };
    });
    if (!entry) {
      // Not in a block the explorer holds. What the node says of it changes within seconds, so
      // neither answer may be repeated by a browser or a CDN.
      skipCache(res);
      const live = await txWatchService.view(txid);
      if (live.known) return res.json({ success: true, data: live.tx });
      return res
        .status(404)
        .json({ success: false, error: { code: 'NOT_FOUND', message: 'Transaction not found', node: live.node } });
    }
    const payload = await txDetailPayload(txid, entry);
    skipCacheWhileAwaitingChainLock(res, [payload.data]);
    return res.json(payload);
  } catch (error) {
    sendInternalError(res, 'Failed to fetch transaction', error);
  }
});

export default router;
