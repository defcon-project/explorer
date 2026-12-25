import { z } from 'zod';
import { apiSuccessSchema } from './api';

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const height = z.number().int().nonnegative();
const unixSeconds = z.number().int().nonnegative();
/** Whole satoshis, as a string. */
const satoshis = z.string().regex(/^\d+$/);

const payoutSumSchema = z.object({ count: z.number().int().nonnegative(), amountSat: satoshis });

/** One block that paid the masternode. */
export const masternodePayoutSchema = z.object({
  height,
  time: unixSeconds,
  txid: hash,
  amountSat: satoshis,
  /** The outputs the payment is made of: one, or two when the operator has a share. */
  outputs: z.array(z.object({ address: z.string().min(1), amountSat: satoshis })).min(1),
});

/** `GET /api/v1/masternodes/{id}/payouts`: what one masternode was paid in the last 7, 30 or 90 days. */
export const masternodePayoutsSchema = z.object({
  proTxHash: hash,
  days: z.union([z.literal(7), z.literal(30), z.literal(90)]),
  /** The start of the period, and its end: the time of the answer. */
  from: unixSeconds,
  to: unixSeconds,
  /**
   * The blocks of which the explorer recorded which masternode they paid; null while there is none.
   * What was paid before the first one is not known for each masternode. `blocksBehind` counts the
   * newer blocks that are not recorded yet: a few at most, unless the node cannot answer.
   */
  recorded: z.object({ fromHeight: height, fromTime: unixSeconds, toHeight: height, blocksBehind: z.number().int().nonnegative() }).nullable(),
  total: payoutSumSchema,
  /** Newest first. */
  payouts: z.array(masternodePayoutSchema),
  /**
   * What block rewards paid to the masternode's present payout address in the period, in blocks of
   * which it is not known which masternode they paid; null when that address is not known. `sharedBy`
   * is how many masternodes name that address today: with more than one, the sum is not this one's.
   */
  unassigned: payoutSumSchema.extend({ address: z.string().min(1), sharedBy: z.number().int().positive() }).nullable(),
});

export const masternodePayoutsApiResponseSchema = apiSuccessSchema(masternodePayoutsSchema);

export type MasternodePayoutContract = z.infer<typeof masternodePayoutSchema>;
export type MasternodePayoutsContract = z.infer<typeof masternodePayoutsSchema>;
