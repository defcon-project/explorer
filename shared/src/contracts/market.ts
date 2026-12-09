import { z } from 'zod';
import { apiSuccessSchema } from './api';

/**
 * What a price history answer means:
 * - `ok`: the price source answered and the period has points;
 * - `empty`: the price source answered and the period has no points (on an
 *   exchange: nobody traded);
 * - `unavailable`: the price source is not configured, did not answer, or its
 *   answer could not be used. Nothing is known about the period.
 */
export const marketHistoryStatusSchema = z.enum(['ok', 'empty', 'unavailable']);

export const marketHistoryPointSchema = z.object({
  /** Unix seconds. With an exchange as the source, the time of one trade. */
  timestamp: z.number().int().nonnegative(),
  priceUsd: z.number().finite(),
  volumeUsd: z.number().finite().nullable(),
});

export const marketHistoryDataSchema = z.object({
  /** True when `points` is not empty. `status` says why it is empty. */
  available: z.boolean(),
  status: marketHistoryStatusSchema,
  source: z.enum(['coingecko', 'qutrade']).nullable(),
  days: z.number().int().positive().nullable(),
  /**
   * True when the period holds older points than the ones returned, because
   * the price source could not be read that far back in one go.
   */
  truncated: z.boolean(),
  points: z.array(marketHistoryPointSchema),
});

export const marketHistoryApiResponseSchema = apiSuccessSchema(marketHistoryDataSchema);

export type MarketHistoryStatus = z.infer<typeof marketHistoryStatusSchema>;
export type MarketHistoryPointContract = z.infer<typeof marketHistoryPointSchema>;
export type MarketHistoryDataContract = z.infer<typeof marketHistoryDataSchema>;
export type MarketHistoryApiResponse = z.infer<typeof marketHistoryApiResponseSchema>;
