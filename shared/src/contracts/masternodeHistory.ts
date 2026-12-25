import { z } from 'zod';
import { apiSuccessSchema } from './api';
import { specialTxSchema } from './specialTx';

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const height = z.number().int().nonnegative();

/** One transaction of the chain about the masternode. */
const changeSchema = z.object({
  txid: hash,
  height,
  /** Unix seconds. */
  time: z.number().int().nonnegative(),
  special: specialTxSchema,
});

/** `GET /api/v1/masternodes/{id}/history`: what the chain's transactions did to one masternode. */
export const masternodeHistorySchema = z.object({
  proTxHash: hash,
  /** The registration itself; `special` is null while what it set cannot be read. */
  registration: z.object({
    txid: hash,
    height: height.nullable(),
    time: z.number().int().nonnegative().nullable(),
    special: specialTxSchema.nullable(),
  }),
  /** Service and registration updates and revocations, newest first, at most 200. */
  changes: z.array(changeSchema),
  /**
   * Every change since this block is in `changes`; null while the explorer keeps none. A change made
   * between the registration and this block may be missing: the explorer did not keep yet what such a
   * transaction did, or there are more than 200 newer ones.
   */
  recordedFromHeight: height.nullable(),
});

export const masternodeHistoryApiResponseSchema = apiSuccessSchema(masternodeHistorySchema);

export type MasternodeHistoryContract = z.infer<typeof masternodeHistorySchema>;
