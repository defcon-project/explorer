import { z } from 'zod';
import { apiSuccessSchema } from './api';

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const count = z.number().int().nonnegative();
/** Whole satoshis, as a string. */
const satoshis = z.string().regex(/^\d+$/);

/** What was burnt: in all, by paying the burn address, and in outputs that hold the script itself. */
const burntSchema = z.object({ amountSat: satoshis, toAddressSat: satoshis, directSat: satoshis });

export const burnSchema = burntSchema.extend({
  txid: hash,
  height: count,
  time: count,
  /** Absent while it is not known. */
  chainLocked: z.boolean().optional(),
});
export const pendingBurnSchema = burntSchema.extend({ txid: hash });

/** `GET /api/burn`: every DFCN that was burnt, newest first. */
export const burnPageSchema = z.object({
  address: z.string(),
  script: z.string(),
  addressScript: z.string(),
  /** Of transactions in blocks only. `count` is how many transactions burnt something. */
  total: burntSchema.extend({ count }),
  burns: z.array(burnSchema),
  /** What waits for a block, in no sum; null when it is not known: the node could not be asked, or its mempool is long and not looked through yet. */
  pending: z.array(pendingBurnSchema).nullable(),
});

export const burnApiResponseSchema = apiSuccessSchema(burnPageSchema).extend({
  pagination: z.object({ page: count, limit: count, total: count, pages: count }),
});

export type BurnContract = z.infer<typeof burnSchema>;
export type PendingBurnContract = z.infer<typeof pendingBurnSchema>;
export type BurnPageContract = z.infer<typeof burnPageSchema>;
