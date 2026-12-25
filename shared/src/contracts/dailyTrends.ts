import { z } from 'zod';
import { apiSuccessSchema } from './api';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const count = z.number().int().nonnegative();
/** Whole satoshis, as a string. */
const satoshis = z.string().regex(/^\d+$/);

/** What the chain did on one day in UTC, counted from its blocks. A figure that is not known is null. */
export const dailyTrendSchema = z.object({
  date,
  blocks: count,
  /** Blocks that came more than 20 minutes after the one before them. */
  longGaps: count,
  /** The longest time between two blocks, in seconds; it belongs to the day of the later one. */
  longestGapSeconds: count.nullable(),
  /** The average difficulty of the day's blocks. */
  difficulty: z.number().nonnegative().nullable(),
  /** Transactions that are neither a block reward nor a stake, and have an output. */
  transfers: count,
  /** What ordinary transactions paid out, change included. */
  transferSat: satoshis.nullable(),
  /** Wallets that won a block; the addresses one stake spends count as one wallet. */
  stakingWallets: count.nullable(),
  /** The part of the staked blocks, in percent, that the four busiest wallets won. */
  topFourShare: z.number().min(0).max(100).nullable(),
  /** Addresses seen for the first time. */
  newAddresses: count,
});

/** `GET /api/v1/network/daily`: one entry for each finished day, oldest first. */
export const dailyTrendsSchema = z.object({
  /** The first and the last day that is, or will be, in `series`; null while no day is finished. */
  from: date.nullable(),
  to: date.nullable(),
  /** Days of the period that are still being counted, as in the first minutes after a start. */
  pending: count,
  series: z.array(dailyTrendSchema),
});

export const dailyTrendsApiResponseSchema = apiSuccessSchema(dailyTrendsSchema);

export type DailyTrendContract = z.infer<typeof dailyTrendSchema>;
export type DailyTrendsContract = z.infer<typeof dailyTrendsSchema>;
