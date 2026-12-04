import { Router, Request, Response } from 'express';
import { statsApiResponseSchema, type StatsApiResponse } from '@defcon/shared/dist/contracts';
import { getStatsData, getStatsGeneration } from '../services/stats.service';
import { withCachePolicy } from '../middleware/cachePolicy';
import { config } from '../config';
import { sendInternalError } from '../utils/validation';

const router = Router();
const STATS_TTL_MS = Math.max(3000, Math.min(15_000, config.cache.ttlSeconds * 1000));
const STATS_STALE_MAX_MS = Math.max(STATS_TTL_MS * 4, 60_000);

// Each entry carries the statistics generation it was built for (stats.service): after a block at
// the chain tip an older entry is out of date even within its TTL, and stays only as the fallback.
let statsCache: { atMs: number; payload: StatsApiResponse; generation: number } | null = null;
let statsInFlight: { generation: number; promise: Promise<StatsApiResponse> } | null = null;

export async function getStatsPayload(): Promise<StatsApiResponse> {
  const generation = getStatsGeneration();
  if (statsCache && statsCache.generation === generation && Date.now() - statsCache.atMs < STATS_TTL_MS) {
    return statsCache.payload;
  }

  const staleFallbackAllowed = !!statsCache && Date.now() - statsCache.atMs < STATS_STALE_MAX_MS;

  if (!statsInFlight || statsInFlight.generation !== generation) {
    statsInFlight = {
      generation,
      promise: (async () => statsApiResponseSchema.parse({ success: true, data: await getStatsData() }))(),
    };
  }

  const activeInFlight = statsInFlight;
  try {
    const payload = await activeInFlight.promise;
    if (!statsCache || activeInFlight.generation >= statsCache.generation) {
      statsCache = { atMs: Date.now(), payload, generation: activeInFlight.generation };
    }
    return payload;
  } catch (error) {
    if (staleFallbackAllowed && statsCache) {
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
