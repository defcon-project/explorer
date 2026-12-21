import { z } from 'zod';

/**
 * The node's newest ChainLock, as `GET /api/network` gives it in `chainLock`. A ChainLock is the
 * masternode quorum's signature on a block; the node never replaces that block or one below it.
 * The whole object is null when the server has no current reading from its node.
 */
export const chainLockSummarySchema = z.object({
  /** Whether ChainLocks are switched on at the node. */
  enabled: z.boolean(),
  /** Height of the locked block; null while the node names none. */
  height: z.number().int().nonnegative().nullable(),
  /** Hash of the locked block; null with the height. */
  hash: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  /** Blocks of the node's chain above the locked block; 0 while its tip is locked. */
  blocksBehind: z.number().int().nonnegative().nullable(),
}).strict();

export type ChainLockSummaryContract = z.infer<typeof chainLockSummarySchema>;
