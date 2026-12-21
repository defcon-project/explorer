/**
 * Whether an answer the page keeps shows a block, or a transaction, as not ChainLocked yet: the
 * answer itself (a block or a transaction page), one of its `data` rows (a block list) or one of
 * its `blocks` (the home page overview). When a lock arrives, exactly these answers are asked for
 * again. A row without the field says nothing, so it does not count.
 */
export function awaitsChainLock(answer: unknown): boolean {
  if (!answer || typeof answer !== 'object') return false;
  const record = answer as { chainLocked?: unknown; data?: unknown; blocks?: unknown };
  if (record.chainLocked === false) return true;
  const rows = Array.isArray(record.data) ? record.data : Array.isArray(record.blocks) ? record.blocks : [];
  return rows.some((row) => row != null && typeof row === 'object' && (row as { chainLocked?: unknown }).chainLocked === false);
}
