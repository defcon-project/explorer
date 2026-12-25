/**
 * When a coming block is expected, in milliseconds: one block per `secondsPerBlock` after the
 * newest one. While the next block is late it is expected now, and the ones after it move along.
 */
export function expectedBlockTimeMs(
  newest: { height: number; blockTime: number; secondsPerBlock: number },
  height: number,
  nowMs: number,
): number {
  const paceMs = newest.secondsPerBlock * 1000;
  const nextBlockMs = Math.max(newest.blockTime * 1000 + paceMs, nowMs);
  return nextBlockMs + Math.max(0, height - newest.height - 1) * paceMs;
}
