import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { HiOutlineBanknotes } from 'react-icons/hi2';
import { useNow } from '../../hooks/useNow';
import { usePaymentQueue } from '../../hooks/usePaymentQueue';
import type { PaymentEntryView, PaymentQueueView } from '../../types/api';
import { formatAge, formatNumber } from '../../utils/formatters';
import { blockPath } from '../../utils/routes';
import StatePanel from '../ui/StatePanel';
import LateBlockNote, { OutdatedOrderNote } from './LateBlockNote';
import ZoneToggle, { useClockZone } from './ZoneToggle';
import {
  aheadText,
  dayAndClock,
  isOutdated,
  paymentEntry,
  payoutOfEntry,
  roundedExpected,
  windowText,
  type ClockOptions,
  type PageEntry,
  type QueuedPayout,
} from './payoutModel';
import './payouts.css';

/** From this many blocks before its payment the card lights up. */
const SOON_BLOCKS = 5;

function LastPaid({ entry, nowMs, clock }: { entry: PaymentEntryView; nowMs: number; clock: ClockOptions }) {
  if (entry.lastPaidHeight == null) return <span className="text-muted">Unknown</span>;
  if (entry.lastPaidHeight === 0) return <span className="text-muted">Never yet</span>;
  return (
    <>
      <Link to={blockPath(entry.lastPaidHeight)}>#{formatNumber(entry.lastPaidHeight)}</Link>
      {entry.lastPaidAt != null && (
        <span className="payout-fact-note">
          {dayAndClock(entry.lastPaidAt * 1000, nowMs, clock)} ({formatAge(entry.lastPaidAt)})
        </span>
      )}
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="payout-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Countdown({ payout, queue, nowMs, clock }: { payout: QueuedPayout; queue: PaymentQueueView; nowMs: number; clock: ClockOptions }) {
  const round = queue.queueLength ?? payout.blocksAway;
  // Full when the next block pays the node, almost empty right after its payment.
  const progress = Math.min(1, Math.max(0, 1 - (payout.blocksAway - 1) / Math.max(1, round)));
  const ahead = aheadText(payout.expectedMs - nowMs);
  return (
    <div className="payout-main">
      <div className="payout-ring" style={{ '--payout-progress': progress } as CSSProperties} aria-hidden="true">
        <svg viewBox="0 0 120 120">
          <defs>
            <linearGradient id="payout-ring-colour" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" className="payout-ring-start" />
              <stop offset="1" className="payout-ring-end" />
            </linearGradient>
          </defs>
          <circle className="payout-ring-track" cx="60" cy="60" r="52" />
          <circle className="payout-ring-value" cx="60" cy="60" r="52" pathLength={1} />
        </svg>
        <div className="payout-ring-text">
          <strong>{formatNumber(payout.blocksAway)}</strong>
          <span>{payout.blocksAway === 1 ? 'block to go' : 'blocks to go'}</span>
        </div>
      </div>
      <div className="payout-when">
        <p className="payout-time">
          <span aria-hidden="true">≈ </span>
          <time dateTime={new Date(payout.expectedMs).toISOString()}>
            {dayAndClock(roundedExpected(payout.expectedMs, nowMs), nowMs, clock)}
          </time>
        </p>
        <p className="payout-ahead">
          {ahead === 'any moment' ? 'Any moment now' : `In about ${ahead}`}
          <span className="payout-amount">{formatNumber(queue.reward)} DFCN</span>
        </p>
        <p className="payout-window">Most likely {windowText(payout.earliestMs, payout.latestMs, nowMs, clock)}</p>
      </div>
    </div>
  );
}

/** What a node that is not in line reads instead of a time. */
function notInLine({ state, dueHeight }: PageEntry, queue: PaymentQueueView) {
  if (dueHeight != null) {
    return {
      title: 'Its block has come',
      description: `Block #${formatNumber(dueHeight)} was this masternode's turn. Its next one shows as soon as the new payment order can be read.`,
    };
  }
  if (state === 'banned') {
    const round = queue.queueLength ? ` That is about ${aheadText((queue.queueLength + 1) * queue.secondsPerBlock * 1000)} of waiting.` : '';
    return { title: 'No reward while banned', description: `A banned masternode has no place in the payment order. After a PoSe ban it joins at the end of the line.${round}` };
  }
  if (state === 'suspended') {
    return { title: 'Reward suspended', description: 'The network pays this masternode nothing until it reports online again.' };
  }
  return { title: 'Next reward unknown right now', description: 'The payment order could not be told from the masternode list.' };
}

/**
 * When this masternode is paid next: a countdown in blocks, the expected time in the visitor's own
 * zone, and how far that time can be off. A node that is not in line reads why.
 */
export default function NextRewardCard({ proTxHash }: { proTxHash: string }) {
  const { queue, isPending } = usePaymentQueue();
  const nowMs = useNow(15_000);
  const { utc, clock, toggle } = useClockZone();
  const entry: PageEntry | undefined = paymentEntry(queue, proTxHash);

  let state = 'none';
  let body: ReactNode;
  if (isPending) {
    body = <StatePanel className="payout-state" title="Loading the payment order..." />;
  } else if (!queue || !entry) {
    body = (
      <StatePanel
        className="payout-state"
        tone="warning"
        title="Next reward unknown right now"
        description={queue ? 'The payment order does not list this masternode yet.' : 'The payment order could not be loaded; the details below are not affected.'}
      />
    );
  } else {
    const payout = payoutOfEntry(queue, entry, nowMs);
    const queued = payout.kind === 'queued' ? payout : null;
    // An order that is some blocks old cannot say what the coming block does.
    const current = !isOutdated(queue);
    if (queued) state = queued.justPaid ? 'paid' : current && queued.blocksAway <= SOON_BLOCKS ? 'soon' : 'waiting';
    body = (
      <>
        <OutdatedOrderNote queue={queue} />
        {queued?.justPaid && (
          <p className="payout-banner" role="status">
            Paid just now in block <Link to={blockPath(entry.lastPaidHeight!)}>#{formatNumber(entry.lastPaidHeight!)}</Link>. The next round has started.
          </p>
        )}
        {current && queued?.blocksAway === 1 && <p className="payout-banner" role="status">Next in line: the coming block pays this masternode.</p>}
        {queued ? (
          <Countdown payout={queued} queue={queue} nowMs={nowMs} clock={clock} />
        ) : (
          <StatePanel className="payout-state" tone="warning" {...notInLine(entry, queue)} />
        )}
        <dl className="payout-facts">
          {queued && <Fact label="Paid by block">#{formatNumber(queued.height)}</Fact>}
          {queued && queue.queueLength != null && (
            <Fact label="Place in line">{formatNumber(queued.blocksAway)} of {formatNumber(queue.queueLength)}</Fact>
          )}
          <Fact label="Last paid"><LastPaid entry={entry} nowMs={nowMs} clock={clock} /></Fact>
        </dl>
        {queued && <LateBlockNote queue={queue} nowMs={nowMs} />}
        {queued && (
          <p className="payout-note">
            The network pays masternodes in a fixed order, so the block is known until the list changes: when a masternode ahead drops out, it comes
            earlier. The time is an estimate, because blocks do not come evenly.
          </p>
        )}
      </>
    );
  }

  return (
    <section className="card payout-card" data-state={state} aria-labelledby="payout-title">
      <div className="card-header payout-header">
        <h2 className="card-title" id="payout-title">
          <HiOutlineBanknotes aria-hidden="true" /> Next reward
        </h2>
        {entry && <ZoneToggle utc={utc} onToggle={toggle} />}
      </div>
      {body}
    </section>
  );
}
