import { Router, Request, Response } from 'express';
import { statsApiResponseSchema, type StatsApiResponse } from '@defcon/shared/dist/contracts';
import { getChainEpoch } from '../services/chainEpoch.service';
import { getStatsData, getStatsGeneration } from '../services/stats.service';
import { withCachePolicy } from '../middleware/cachePolicy';
import { config } from '../config';
import { sendInternalError } from '../utils/validation';

const router = Router();
const STATS_TTL_MS = Math.max(3000, Math.min(15_000, config.cache.ttlSeconds * 1000));
const STATS_STALE_MAX_MS = Math.max(STATS_TTL_MS * 4, 60_000);

// Each entry carries the statistics generation it was built for (stats.service): after a block at
// the chain tip an older entry is out of date even within its TTL, and stays only as the fallback.
// One from before a rollback (an earlier chain epoch) counts replaced blocks and is no fallback.
let statsCache: { atMs: number; payload: StatsApiResponse; generation: number; epoch: number } | null = null;
let statsInFlight: { generation: number; epoch: number; promise: Promise<StatsApiResponse> } | null = null;

export async function getStatsPayload(): Promise<StatsApiResponse> {
  const generation = getStatsGeneration();
  if (statsCache && statsCache.generation === generation && Date.now() - statsCache.atMs < STATS_TTL_MS) {
    return statsCache.payload;
  }

  if (!statsInFlight || statsInFlight.generation !== generation) {
    statsInFlight = {
      generation,
      epoch: getChainEpoch(),
      promise: (async () => statsApiResponseSchema.parse({ success: true, data: await getStatsData() }))(),
    };
  }

  const activeInFlight = statsInFlight;
  try {
    const payload = await activeInFlight.promise;
    if (!statsCache || activeInFlight.generation >= statsCache.generation) {
      statsCache = { atMs: Date.now(), payload, generation: activeInFlight.generation, epoch: activeInFlight.epoch };
    }
    return payload;
  } catch (error) {
    if (statsCache && statsCache.epoch === getChainEpoch() && Date.now() - statsCache.atMs < STATS_STALE_MAX_MS) {
      return statsCache.payload;
    }
    throw error;
  } finally {
    if (statsInFlight === activeInFlight) {
      statsInFlight = null;
    }
  }
}

router.get('/', withCachePolicy('short'), async (_req: Request, res: Response) => {
  try {
    return res.json(await getStatsPayload());
  } catch (error) {
    return sendInternalError(res, 'Failed to fetch stats', error);
  }
});

export default router;
