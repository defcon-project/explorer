import { Router, Request, Response } from 'express';
import { Block } from '../models/Block';
import { Transaction } from '../models/Transaction';
import { config } from '../config';
import { getChainTip } from '../services/chainTip.service';
import { withChainLock } from '../services/chainLock.service';
import { loadBlockRoles, withBlockProducers } from '../services/blockRoles.service';
import { skipCacheWhileAwaitingChainLock, withCachePolicy } from '../middleware/cachePolicy';
import { createChainCache } from '../utils/chainCache';
import { normalizeBlockAmounts, normalizeTransactionAmounts } from '../utils/amounts';
import {
  blocksRangeQuerySchema,
  firstValidationIssueMessage,
  hashOrHeightParamSchema,
  parseLatestCountQuery,
  parsePaginationQuery,
  sendInternalError,
  sendValidationError,
} from '../utils/validation';

const router = Router();
const LATEST_BLOCKS_TTL_MS = Math.max(1000, Math.min(10_000, config.cache.ttlSeconds * 1000));
const LATEST_BLOCKS_STALE_MAX_MS = Math.max(LATEST_BLOCKS_TTL_MS * 4, 60_000);
const BLOCK_SUMMARY_TTL_MS = Math.max(1000, Math.min(15_000, config.cache.ttlSeconds * 1000));
const BLOCK_SUMMARY_STALE_MAX_MS = Math.max(BLOCK_SUMMARY_TTL_MS * 4, 90_000);
const BLOCK_TX_PAGE_TTL_MS = Math.max(1000, Math.min(12_000, config.cache.ttlSeconds * 1000));
const BLOCK_TX_PAGE_STALE_MAX_MS = Math.max(BLOCK_TX_PAGE_TTL_MS * 4, 90_000);

type BlockSummary = Record<string, unknown> & { height: number };
// The cache holds the block and the tip height it was read at, not the answer: the confirmations
// are counted from the chain tip each time the block is served.
type BlockSummaryEntry = { block: BlockSummary; bestHeight: number };
type BlockTxPage = {
  success: true;
  data: Array<Record<string, unknown>>;
  pagination: { page: number; limit: number; total: number; pages: number };
};

const latestBlocksCache = createChainCache<number, Array<Record<string, unknown>>>({
  ttlMs: LATEST_BLOCKS_TTL_MS,
  staleMs: LATEST_BLOCKS_STALE_MAX_MS,
  maxEntries: 100,
});
const totalBlockCountCache = createChainCache<'total', number>({ ttlMs: 15_000, maxEntries: 1 });
const blockSummaryCache = createChainCache<string, BlockSummaryEntry | null>({
  ttlMs: BLOCK_SUMMARY_TTL_MS,
  staleMs: BLOCK_SUMMARY_STALE_MAX_MS,
  maxEntries: 300,
  // A block that is not indexed yet may be there a moment later.
  keep: (entry) => entry !== null,
});
const blockTxPageCache = createChainCache<string, BlockTxPage>({
  ttlMs: BLOCK_TX_PAGE_TTL_MS,
  staleMs: BLOCK_TX_PAGE_STALE_MAX_MS,
  maxEntries: 500,
});

function getTotalBlockCount(): Promise<number> {
  return totalBlockCountCache.get('total', async () => Block.countDocuments());
}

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

const BLOCK_TX_LIST_PROJECTION = {
  txid: 1,
  blockheight: 1,
  blocktime: 1,
  totalValueInSat: 1,
  totalValueOutSat: 1,
  feeSat: 1,
  size: 1,
  isCoinbase: 1,
  txType: 1,
  'vout.valueSat': 1,
  'vout.scriptPubKey.addresses': { $slice: 1 },
};

function withBlockConfirmations<T extends { height: number; confirmations?: number }>(
  block: T,
  bestHeight: number
): T {
  (block as Record<string, unknown>).confirmations = Math.max(0, bestHeight - block.height + 1);
  return block;
}

/** The current tip height, or null when the tip cannot be read. */
function readTipHeight(): Promise<number | null> {
  return getChainTip().then((tip) => tip.height, () => null);
}

/**
 * The answer for a cached block: a copy, with the confirmations counted from the given tip height
 * and the ChainLock state of this moment.
 */
function blockSummaryPayload(
  entry: BlockSummaryEntry,
  bestHeight: number
): { success: true; data: BlockSummary & { chainLocked?: boolean } } {
  return { success: true, data: withBlockConfirmations(withChainLock(entry.block), bestHeight) };
}

/**
 * A block read while it was the chain tip has no link to the block after it. Once the chain has
 * grown past the height the block was read at, the cached copy is out of date and is read again.
 * Comparing with that height keeps a block whose link is missing for another reason from being
 * read on every request.
 */
function awaitsNextBlock(entry: BlockSummaryEntry, bestHeight: number): boolean {
  return entry.block.nextblockhash == null && bestHeight > entry.block.height && bestHeight > entry.bestHeight;
}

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
    const cursorHeightRaw = req.query.cursorHeight;
    let cursorHeight: number | null = null;
    if (cursorHeightRaw !== undefined && cursorHeightRaw !== null && String(cursorHeightRaw).trim() !== '') {
      const parsed = Number.parseInt(String(cursorHeightRaw), 10);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return sendValidationError(res, 'cursorHeight must be a positive integer');
      }
      cursorHeight = parsed;
    }

    const rangeParsed = blocksRangeQuerySchema.safeParse({
      from: req.query.from,
      to: req.query.to,
    });
    if (!rangeParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(rangeParsed.error));
    }
    let from = rangeParsed.data.from ?? null;
    let to = rangeParsed.data.to ?? null;

    if (from != null && to != null && from > to) {
      const tmp = from;
      from = to;
      to = tmp;
    }

    const filter: { time?: { $gte?: number; $lte?: number } } = {};
    if (from != null || to != null) {
      filter.time = {};
      if (from != null) filter.time.$gte = from;
      if (to != null) filter.time.$lte = to;
    }
    const baseFilter = filter as Record<string, unknown>;

    const hasTimeFilter = from != null || to != null;

    if (cursorModeRequested || cursorHeight != null) {
      const cursorFilter: Record<string, unknown> = { ...baseFilter };
      if (cursorHeight != null) {
        cursorFilter.height = { $lt: cursorHeight };
      }

      const [rows, tip] = await Promise.all([
        Block.find(cursorFilter)
          .sort({ height: -1 })
          .limit(limit + 1)
          .select(BLOCK_LIST_PROJECTION)
          .lean<Array<Record<string, unknown> & { height: number; txids?: unknown }>>(),
        getChainTip(),
      ]);

      const hasMore = rows.length > limit;
      const pageRows = await withBlockProducers(hasMore ? rows.slice(0, limit) : rows);
      const bestHeight = tip.height;
      const data = pageRows.map((block) =>
        withChainLock(withBlockConfirmations(normalizeBlockAmounts(block), bestHeight))
      );
      skipCacheWhileAwaitingChainLock(res, data);
      const lastRow = pageRows.length > 0 ? (pageRows[pageRows.length - 1] as { height: number }) : null;
      const nextCursorHeight = hasMore && lastRow ? lastRow.height : null;

      return res.json({
        success: true,
        data,
        cursor: {
          mode: 'cursor',
          hasMore,
          next: nextCursorHeight != null ? { cursorHeight: nextCursorHeight } : null,
        },
        filters: { from, to },
      });
    }

    const [blocks, total, tip] = await Promise.all([
      Block.find(filter)
        .sort({ height: -1 })
        .skip(skip)
        .limit(limit)
        .select(BLOCK_LIST_PROJECTION)
        .lean<Array<Record<string, unknown> & { height: number; txids?: unknown }>>()
        .then(withBlockProducers),
      hasTimeFilter ? Block.countDocuments(filter) : getTotalBlockCount(),
      getChainTip(),
    ]);
    const bestHeight = tip.height;
    const data = blocks.map((block) =>
      withChainLock(withBlockConfirmations(normalizeBlockAmounts(block), bestHeight))
    );
    skipCacheWhileAwaitingChainLock(res, data);

    res.json({
      success: true,
      data,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
      filters: { from, to },
    });
  } catch (error) {
    sendInternalError(res, 'Failed to fetch blocks', error);
  }
});

router.get('/latest', withCachePolicy('short'), async (req: Request, res: Response) => {
  try {
    const countParsed = parseLatestCountQuery(req.query as Record<string, unknown>, 10);
    if (!countParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(countParsed.error));
    }
    const { count } = countParsed.data;
    const blocks = await latestBlocksCache.get(count, async () => {
      const [blocks, tip] = await Promise.all([
        Block.find()
          .sort({ height: -1 })
          .limit(count)
          .select(BLOCK_LIST_PROJECTION)
          .lean<Array<Record<string, unknown> & { height: number; txids?: unknown }>>()
          .then(withBlockProducers),
        getChainTip(),
      ]);
      return blocks.map((block) => withBlockConfirmations(normalizeBlockAmounts(block), tip.height));
    });
    // The kept list has no ChainLock state: that is added for each answer.
    const data = blocks.map((block) => withChainLock(block as Record<string, unknown> & { height: number }));
    skipCacheWhileAwaitingChainLock(res, data);
    return res.json({ success: true, data });
  } catch (error) {
    sendInternalError(res, 'Failed to fetch blocks', error);
  }
});

router.get('/:hashOrHeight', withCachePolicy('short'), async (req: Request, res: Response) => {
  try {
    const paramParsed = hashOrHeightParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(paramParsed.error));
    }
    // The schema lowers a hash, so it is also the cache key.
    const { hashOrHeight } = paramParsed.data;
    const isHeight = /^\d+$/.test(hashOrHeight);
    const tipHeight = await readTipHeight();
    const entry = await blockSummaryCache.get(
      isHeight ? `h:${hashOrHeight}` : `x:${hashOrHeight}`,
      async () => {
        const query = isHeight ? { height: parseInt(hashOrHeight, 10) } : { hash: hashOrHeight };
        const [block, tip] = await Promise.all([
          Block.findOne(query).lean<Record<string, unknown> & { height: number }>(),
          getChainTip(),
        ]);
        if (!block) return null;

        // Who staked (or mined) the block and which masternode it paid; null where the chain data
        // does not show it. `minedBy` stays as stored: the first address the coinbase pays.
        const roles = await loadBlockRoles(block.txids);
        return { block: { ...normalizeBlockAmounts(block), ...roles }, bestHeight: tip.height };
      },
      (cached) => cached === null || tipHeight === null || !awaitsNextBlock(cached, tipHeight)
    );
    if (!entry) {
      return res
        .status(404)
        .json({ success: false, error: { code: 'NOT_FOUND', message: 'Block not found' } });
    }
    // The tip may have moved while the block was read. When it could not be read at all, the height
    // the block was read at stands in.
    const bestHeight = tipHeight === null ? null : await readTipHeight();
    const payload = blockSummaryPayload(entry, bestHeight ?? entry.bestHeight);
    skipCacheWhileAwaitingChainLock(res, [payload.data]);
    return res.json(payload);
  } catch (error) {
    sendInternalError(res, 'Failed to fetch block', error);
  }
});

router.get('/:hashOrHeight/txs', withCachePolicy('short'), async (req: Request, res: Response) => {
  try {
    const paramParsed = hashOrHeightParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(paramParsed.error));
    }
    const { hashOrHeight } = paramParsed.data;

    const paginationParsed = parsePaginationQuery(req.query as Record<string, unknown>, {
      page: 1,
      limit: 20,
    });
    if (!paginationParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(paginationParsed.error));
    }
    const { page, limit } = paginationParsed.data;
    const skip = (page - 1) * limit;

    const isHeight = /^\d+$/.test(hashOrHeight);
    const cacheKey = `${isHeight ? 'h' : 'x'}:${hashOrHeight.toLowerCase()}:${page}:${limit}`;
    const payload = await blockTxPageCache.get(cacheKey, async () => {
      const query = isHeight ? { blockheight: parseInt(hashOrHeight, 10) } : { blockhash: hashOrHeight };

      const [txs, blockDoc, tip] = await Promise.all([
        Transaction.find(query).sort({ _id: 1 }).skip(skip).limit(limit).select(BLOCK_TX_LIST_PROJECTION).lean(),
        Block.findOne(isHeight ? { height: parseInt(hashOrHeight, 10) } : { hash: hashOrHeight })
          .select({ nTx: 1 })
          .lean<{ nTx?: number }>(),
        getChainTip(),
      ]);
      const total = blockDoc?.nTx ?? 0;
      const data = txs.map((tx) =>
        withTxConfirmations(normalizeTransactionAmounts(tx, { maxVoutAddresses: 1 }), tip.height)
      );
      return { success: true, data, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
    });
    return res.json(payload);
  } catch (error) {
    sendInternalError(res, 'Failed to fetch transactions', error);
  }
});

export default router;
