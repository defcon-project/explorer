import { readSpecialTx, type SpecialTxFields } from '../domain/transactions/specialTx';
import { logger } from '../utils/logger';
import { rpcService } from './rpc.service';

/**
 * What a special transaction did, for transactions that were indexed before the explorer stored it.
 * The node is asked once for each, when somebody opens it; there is no refill of the old ones.
 */

/** Core reads a type and a payload only from this version on (`CTransaction::IsSpecialTxVersion`). */
const SPECIAL_VERSION = 3;
/** How many answers are kept. A transaction in a block does not change, so they do not expire. */
const MAX_KEPT = 2_000;
/** After a failed read the node is left alone this long for that transaction. */
const RETRY_AFTER_MS = 60_000;
/** The most reads at a time, so that a crawler on old pages cannot keep the node busy. */
const MAX_READS = 4;
/** How long a page waits. A later answer is kept for the next request. */
const WAIT_MS = 2_000;

type Kept = { fields: SpecialTxFields; retryAtMs: number };

const kept = new Map<string, Kept>();
const reads = new Map<string, Promise<SpecialTxFields>>();

function keep(key: string, entry: Kept): void {
  kept.delete(key);
  if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value as string);
  kept.set(key, entry);
}

async function read(key: string, txid: string, blockhash: string): Promise<SpecialTxFields> {
  try {
    // With the block's hash the node finds it without a transaction index.
    const fields = readSpecialTx(await rpcService.getRawTransaction(txid, true, blockhash));
    // An answer that does not even name the type is no answer: it is asked again like a failed read.
    keep(key, { fields, retryAtMs: fields.txType == null ? Date.now() + RETRY_AFTER_MS : Number.POSITIVE_INFINITY });
    return fields;
  } catch (error) {
    logger.debug(`Could not read the type of transaction ${txid}:`, error);
    keep(key, { fields: {}, retryAtMs: Date.now() + RETRY_AFTER_MS });
    return {};
  } finally {
    reads.delete(key);
  }
}

/**
 * The type and the meaning of an indexed transaction, to be added to its stored fields: nothing when
 * they are stored with it, when it is an ordinary transaction, or while the node cannot say.
 */
export async function readMissingSpecialTx({ txid, blockhash, version, txType }: Record<string, unknown>): Promise<SpecialTxFields> {
  if (txType != null || typeof version !== 'number' || version < SPECIAL_VERSION) return {};
  if (typeof txid !== 'string' || typeof blockhash !== 'string') return {};

  const key = `${txid}:${blockhash}`;
  const known = kept.get(key);
  if (known && Date.now() < known.retryAtMs) return known.fields;

  let running = reads.get(key);
  if (!running) {
    if (reads.size >= MAX_READS) return {};
    running = read(key, txid, blockhash);
    reads.set(key, running);
  }
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<SpecialTxFields>((resolve) => { timer = setTimeout(() => resolve({}), WAIT_MS); });
  try {
    return await Promise.race([running, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** For the tests: nothing is known of any transaction. */
export function forgetSpecialTxForTests(): void {
  kept.clear();
  reads.clear();
}
