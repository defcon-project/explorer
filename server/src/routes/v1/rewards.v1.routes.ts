import { Router, Request, Response } from 'express';
import { masternodePaymentAt } from '@defcon/shared';
import { Block } from '../../models/Block';
import { config } from '../../config';
import { withCachePolicy } from '../../middleware/cachePolicy';
import { createChainCache } from '../../utils/chainCache';
import { resolveV231ActivationHeight } from '../../services/v231Activation.service';
import { satToCoin, type SatLike } from '../../utils/amounts';
import { sendInternalError } from '../../utils/validation';

const router = Router();
const CURRENT_REWARDS_TTL_MS = Math.max(2_000, Math.min(20_000, config.cache.ttlSeconds * 2_000));
const CURRENT_REWARDS_STALE_MAX_MS = Math.max(CURRENT_REWARDS_TTL_MS * 4, 60_000);
type CurrentRewardsPayload = {
  success: true;
  data: {
    blockRewardTotal: number;
    mnReward: number | null;
    stakeReward: number | null;
    source: 'derived';
  };
};
const currentRewardsCache = createChainCache<'current', CurrentRewardsPayload>({
  ttlMs: CURRENT_REWARDS_TTL_MS,
  staleMs: CURRENT_REWARDS_STALE_MAX_MS,
  maxEntries: 1,
});

router.get('/current', withCachePolicy('short'), async (_req: Request, res: Response) => {
  try {
    const payload = await currentRewardsCache.get('current', async () => {
      const [latestBlock, v231Height] = await Promise.all([
        Block.findOne().sort({ height: -1 }).select({ height: 1, rewardSat: 1 }).lean<{ height?: number; rewardSat?: SatLike }>(),
        resolveV231ActivationHeight(),
      ]);

      const blockRewardTotal = satToCoin(latestBlock?.rewardSat);

      let mnReward: number | null = null;
      let stakeReward: number | null = null;

      if (blockRewardTotal > 0 && typeof latestBlock?.height === 'number') {
        const baseMasternodeReward = masternodePaymentAt(latestBlock.height, v231Height);
        mnReward = Math.min(blockRewardTotal, baseMasternodeReward);
        stakeReward = Math.max(0, blockRewardTotal - mnReward);
      }

      return {
        success: true,
        data: { blockRewardTotal, mnReward, stakeReward, source: 'derived' },
      };
    });
    return res.json(payload);
  } catch (error) {
    sendInternalError(res, 'Failed to fetch current rewards', error);
  }
});

export default router;
