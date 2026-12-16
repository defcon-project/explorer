import { Router, Request, Response } from 'express';
import { masternodePaymentAt } from '@defcon/shared';
import { Block } from '../../models/Block';
import { config } from '../../config';
import { withCachePolicy } from '../../middleware/cachePolicy';
import { createChainCache } from '../../utils/chainCache';
import { resolveV231ActivationHeight } from '../../services/v231Activation.service';
import { normalizeBlockAmounts, satToCoin, type SatLike } from '../../utils/amounts';
import {
  firstValidationIssueMessage,
  parseV1LatestCount,
  sendInternalError,
  sendValidationError,
} from '../../utils/validation';

const router = Router();
const V1_LATEST_BLOCKS_TTL_MS = Math.max(1000, Math.min(10_000, config.cache.ttlSeconds * 1000));
const V1_LATEST_BLOCKS_STALE_MAX_MS = Math.max(V1_LATEST_BLOCKS_TTL_MS * 4, 60_000);
type V1LatestBlocksPayload = {
  success: true;
  data: Array<Record<string, unknown>>;
  meta: { rewardSplitSource: 'derived' };
};
const latestV1BlocksCache = createChainCache<number, V1LatestBlocksPayload>({
  ttlMs: V1_LATEST_BLOCKS_TTL_MS,
  staleMs: V1_LATEST_BLOCKS_STALE_MAX_MS,
  maxEntries: 32,
});

const BLOCK_PROJECTION = {
  hash: 1,
  height: 1,
  time: 1,
  nTx: 1,
  difficulty: 1,
  totalValueOutSat: 1,
  minedBy: 1,
  rewardSat: 1,
  size: 1,
};

function round8(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

function addRewardSplit<T extends Record<string, unknown>>(
  block: T,
  v231Height: number
): T & { rewardSplit: Record<string, number> } {
  const reward = satToCoin(block.rewardSat as SatLike);
  // The masternode payment at the block's own height (5 000 DFCN from v23.1); the rest is the stake.
  const mn = Math.min(reward, masternodePaymentAt(block.height as number, v231Height));
  const stake = Math.max(0, reward - mn);

  return {
    ...block,
    rewardSplit: {
      total: reward,
      mn: round8(mn),
      stake: round8(stake),
    },
  };
}

router.get('/latest', withCachePolicy('short'), async (req: Request, res: Response) => {
  try {
    const countParsed = parseV1LatestCount(req.query as Record<string, unknown>, 10);
    if (!countParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(countParsed.error));
    }
    const { count } = countParsed.data;
    const payload = await latestV1BlocksCache.get(count, async () => {
      const [blocks, v231Height] = await Promise.all([
        Block.find().sort({ height: -1 }).limit(count).select(BLOCK_PROJECTION).lean(),
        resolveV231ActivationHeight(),
      ]);
      return {
        success: true,
        data: blocks.map((block) => addRewardSplit(normalizeBlockAmounts(block), v231Height)),
        meta: { rewardSplitSource: 'derived' },
      };
    });
    return res.json(payload);
  } catch (error) {
    sendInternalError(res, 'Failed to fetch latest blocks', error);
  }
});

export default router;
