import { z } from 'zod';
import { apiSuccessSchema } from './api';

export const marketSourceSchema = z.enum(['coingecko', 'qutrade']);

/** `stale`: the source's own update time (`lastUpdatedAt`) is ten minutes old or more. */
export const marketFreshnessSchema = z.enum(['fresh', 'stale', 'unknown']);

const isoTime = z.string().datetime();

export const marketSnapshotDataSchema = z.object({
  available: z.boolean(),
  source: marketSourceSchema.nullable(),
  /**
   * When the source last updated its price data: on an exchange the time of its ticker, which
   * moves without a trade. Not the time of the last trade (`lastTradeAt`).
   */
  lastUpdatedAt: isoTime.nullable(),
  freshness: marketFreshnessSchema,
  /** Seconds since `lastUpdatedAt`. */
  ageSeconds: z.number().int().nonnegative().nullable(),
  price: z
    .object({
      /** On an exchange: the last price of the market named in `pair`. */
      usd: z.number().finite().nullable(),
      btc: z.number().finite().nullable(),
      change24h: z.number().finite().nullable(),
      volume24h: z.number().finite().nullable(),
      marketCap: z.number().finite().nullable(),
    })
    .nullable(),
  /** The exchange the price comes from (`Qutrade`); null for an aggregated price (CoinGecko). */
  exchange: z.string().nullable(),
  /**
   * What `price.usd` is quoted in, as BASE/QUOTE: the exchange market (`DFCN/USDT` on Qutrade),
   * or `DFCN/USD` for an aggregated price. Null when there is no USD price.
   */
  pair: z.string().nullable(),
  /**
   * Time of the newest trade on that market. Null when it is not known: the source gives no trade
   * list (CoinGecko), the trade list could not be read in time, or nobody traded in the last 30 days.
   */
  lastTradeAt: isoTime.nullable(),
  /** When the server read this snapshot from the source. Null when the source gave no usable price. */
  fetchedAt: isoTime.nullable(),
});

export const marketSnapshotApiResponseSchema = apiSuccessSchema(marketSnapshotDataSchema);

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
  source: marketSourceSchema.nullable(),
  days: z.number().int().positive().nullable(),
  /**
   * True when the period holds older points than the ones returned, because
   * the price source could not be read that far back in one go.
   */
  truncated: z.boolean(),
  points: z.array(marketHistoryPointSchema),
});

export const marketHistoryApiResponseSchema = apiSuccessSchema(marketHistoryDataSchema);

export type MarketSnapshotDataContract = z.infer<typeof marketSnapshotDataSchema>;
export type MarketSnapshotApiResponse = z.infer<typeof marketSnapshotApiResponseSchema>;
export type MarketHistoryStatus = z.infer<typeof marketHistoryStatusSchema>;
export type MarketHistoryPointContract = z.infer<typeof marketHistoryPointSchema>;
export type MarketHistoryDataContract = z.infer<typeof marketHistoryDataSchema>;
export type MarketHistoryApiResponse = z.infer<typeof marketHistoryApiResponseSchema>;
