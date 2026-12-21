import { Router, Request, Response } from 'express';
import { Block } from '../models/Block';
import { Transaction } from '../models/Transaction';
import { Address } from '../models/Address';
import { COIN } from '@defcon/shared';
import { searchApiResponseSchema, type SearchApiResponse } from '@defcon/shared/dist/contracts';
import { config } from '../config';
import { skipCache, withCachePolicy } from '../middleware/cachePolicy';
import { txWatchService } from '../services/txWatch.service';
import { createChainCache } from '../utils/chainCache';
import {
  firstValidationIssueMessage,
  searchQuerySchema,
  sendInternalError,
  sendValidationError,
} from '../utils/validation';

const router = Router();

// Base58 character set (no 0, O, I, l)
const BASE58_RE = /^[123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz]+$/;
const HEX64_RE = /^[a-fA-F0-9]{64}$/;
const NUMERIC_RE = /^\d+$/;

const SEARCH_CACHE_TTL_MS = Math.max(1000, Math.min(15_000, config.cache.ttlSeconds * 1000));
const SEARCH_STALE_MAX_MS = Math.max(SEARCH_CACHE_TTL_MS * 4, 60_000);

type SearchPayload = SearchApiResponse | null;

// A search that found nothing is kept too.
const searchCache = createChainCache<string, SearchPayload>({
  ttlMs: SEARCH_CACHE_TTL_MS,
  staleMs: SEARCH_STALE_MAX_MS,
  maxEntries: 256,
});

function isValidAddressFormat(q: string): boolean {
  return (
    q.length >= 26 &&
    q.length <= 35 &&
    q.startsWith(COIN.ADDRESS_PREFIX) &&
    BASE58_RE.test(q)
  );
}

function createSearchPayload(data: unknown): SearchApiResponse {
  return searchApiResponseSchema.parse({ success: true, data });
}

async function performSearch(q: string): Promise<SearchPayload> {
  // Block height (numeric only)
  if (NUMERIC_RE.test(q)) {
    const height = parseInt(q, 10);
    if (height >= 0 && height <= 100_000_000) {
      const block = await Block.findOne({ height }).select({ height: 1, hash: 1 }).lean();
      if (block) {
        return createSearchPayload({ type: 'block', matchedBy: 'height', result: block });
      }
    }
  }

  // Block hash or txid (strict 64-char hex) - query both in parallel
  if (HEX64_RE.test(q)) {
    const [block, tx] = await Promise.all([
      Block.findOne({ hash: q }).select({ height: 1, hash: 1 }).lean(),
      Transaction.findOne({ txid: q }).select({ txid: 1 }).lean(),
    ]);
    if (block) {
      return createSearchPayload({ type: 'block', matchedBy: 'hash', result: block });
    }
    if (tx) {
      return createSearchPayload({ type: 'transaction', matchedBy: 'txid', result: tx });
    }
  }

  // Address (valid Base58 format with correct prefix only)
  if (isValidAddressFormat(q)) {
    const address = await Address.findOne({ address: q }).select({ address: 1 }).lean();
    if (address) {
      return createSearchPayload({ type: 'address', matchedBy: 'address', result: address });
    }
  }

  return null;
}

router.get('/', withCachePolicy('short'), async (req: Request, res: Response) => {
  try {
    const queryParsed = searchQuerySchema.safeParse({ q: req.query.q });
    if (!queryParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(queryParsed.error));
    }
    // Hashes are stored in lower case, so one typed in capitals is lowered before the lookup and
    // the cache key. Anything else keeps its case: an address is base58, where case is part of it.
    const typed = queryParsed.data.q;
    const q = HEX64_RE.test(typed) ? typed.toLowerCase() : typed;
    const payload = await searchCache.get(q, () => performSearch(q));
    if (payload) return res.json(payload);
    if (HEX64_RE.test(q)) {
      // It may be a transaction that waits for a block: the node is asked, with the other followed
      // transactions. Neither answer is kept: a transaction just sent is there seconds later.
      skipCache(res);
      const live = await txWatchService.view(q);
      if (live.known) {
        return res.json(createSearchPayload({ type: 'transaction', matchedBy: 'txid', result: { txid: q } }));
      }
    }
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'No results found' } });
  } catch (error) {
    sendInternalError(res, 'Search failed', error);
  }
});

export default router;
