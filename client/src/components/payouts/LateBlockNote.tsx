import type { PaymentQueueView } from '../../types/api';
import { formatNumber } from '../../utils/formatters';
import { aheadText, isOutdated, type PageQueue } from './payoutModel';

/** Blocks are normally minutes apart; past this the times below them are only moving along. */
const LATE_MS = 30 * 60_000;

/** Said when the page knows newer blocks than the payment order does, because the order could not be read since. */
export function OutdatedOrderNote({ queue }: { queue: PageQueue }) {
  if (!isOutdated(queue)) return null;
  return (
    <p className="payout-note payout-outdated" role="status">
      This payment order is from block #{formatNumber(queue.height - queue.behind)}, {formatNumber(queue.behind)} blocks ago: a newer one could not be
      read yet. The blocks named here hold unless the masternode list has changed since.
    </p>
  );
}

/**
 * Said when no newer block is known for a long time, because the chain is slow or because this page
 * could not be refreshed: every expected time then keeps moving with the clock.
 */
export default function LateBlockNote({ queue, nowMs }: { queue: PaymentQueueView; nowMs: number }) {
  const ageMs = nowMs - queue.blockTime * 1000;
  if (ageMs < LATE_MS) return null;
  return (
    <p className="payout-note payout-late" role="status">
      The newest block known here is {aheadText(ageMs)} old. Until the next one arrives, the expected times keep moving.
    </p>
  );
}
