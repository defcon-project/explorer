import { z } from 'zod';

/**
 * What the explorer saw of a transaction through its own node, as `GET /api/tx/{txid}` gives it in
 * `live`. The explorer follows a transaction from the moment a page asks for it until ten minutes
 * after the last request, so a transaction nobody asked for while it waited has no `live`.
 */
export const txLiveSchema = z.object({
  /** Unix seconds: when the node took the transaction into its mempool. null: the explorer missed it. */
  firstSeenAt: z.number().int().positive().nullable(),
  /**
   * The InstantSend lock: `locked` once the node held one; `none-seen` while the explorer followed
   * the waiting transaction and the node held none; `unknown` when the explorer did not look in time.
   */
  instantLock: z.enum(['locked', 'none-seen', 'unknown']),
  /**
   * Only on a transaction that is not in a block the explorer holds. `mempool`: it waits in the
   * node's mempool. `mined`: the node has it in a block the explorer has not read yet.
   * `left-mempool`: it was in the mempool, and the node does not report it in a block.
   */
  state: z.enum(['mempool', 'mined', 'left-mempool']).optional(),
  /** With `mined`: the height the node gave. */
  minedHeight: z.number().int().nonnegative().optional(),
  /** With `state`: Unix seconds of the node's answer that `state` is from. */
  checkedAt: z.number().int().positive().optional(),
  /** With `state`: true when that answer is too old to be current, because the node could not be asked. */
  stale: z.boolean().optional(),
}).strict();

export type TxLiveContract = z.infer<typeof txLiveSchema>;
