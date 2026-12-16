import { Router, Request, Response } from 'express';
import { Transaction } from '../../models/Transaction';
import { config } from '../../config';
import { withCachePolicy } from '../../middleware/cachePolicy';
import { createChainCache } from '../../utils/chainCache';
import { normalizeTransactionAmounts, satToBigInt } from '../../utils/amounts';
import {
  firstValidationIssueMessage,
  parseV1LatestCount,
  sendInternalError,
  sendValidationError,
} from '../../utils/validation';

const router = Router();
const V1_LATEST_TXS_TTL_MS = Math.max(1000, Math.min(10_000, config.cache.ttlSeconds * 1000));
const V1_LATEST_TXS_STALE_MAX_MS = Math.max(V1_LATEST_TXS_TTL_MS * 4, 60_000);
type V1LatestTxsPayload = { success: true; data: Array<Record<string, unknown>> };
const latestV1TxsCache = createChainCache<number, V1LatestTxsPayload>({
  ttlMs: V1_LATEST_TXS_TTL_MS,
  staleMs: V1_LATEST_TXS_STALE_MAX_MS,
  maxEntries: 32,
});

const TX_PROJECTION = {
  txid: 1,
  blockheight: 1,
  blocktime: 1,
  totalValueInSat: 1,
  totalValueOutSat: 1,
  feeSat: 1,
  isCoinbase: 1,
  'vout.valueSat': 1,
  'vout.scriptPubKey.addresses': { $slice: 1 },
};

function classifyTx(tx: Record<string, unknown>): string {
  const isDonation = tx.isDonation === true;
  if (isDonation) return 'donation';

  const isCoinbase = tx.isCoinbase === true;
  if (isCoinbase) return 'blockReward';

  const feeSat = satToBigInt(tx.feeSat as Parameters<typeof satToBigInt>[0]);
  const totalInSat = satToBigInt(tx.totalValueInSat as Parameters<typeof satToBigInt>[0]);
  const totalOutSat = satToBigInt(tx.totalValueOutSat as Parameters<typeof satToBigInt>[0]);
  if (feeSat === 0n && totalOutSat > totalInSat) return 'stakeReward';
  return 'normal';
}

router.get('/latest', withCachePolicy('short'), async (req: Request, res: Response) => {
  try {
    const countParsed = parseV1LatestCount(req.query as Record<string, unknown>, 10);
    if (!countParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(countParsed.error));
    }
    const { count } = countParsed.data;
    const payload = await latestV1TxsCache.get(count, async () => {
      const txs = await Transaction.find()
        .sort({ blockheight: -1, _id: -1 })
        .limit(count)
        .select(TX_PROJECTION)
        .lean();
      const data = txs.map((tx) => {
        const normalized = normalizeTransactionAmounts(tx, { maxVoutAddresses: 1 });
        return {
          ...normalized,
          txType: classifyTx(normalized),
        };
      });
      return { success: true, data };
    });
    return res.json(payload);
  } catch (error) {
    sendInternalError(res, 'Failed to fetch latest transactions', error);
  }
});

export default router;
