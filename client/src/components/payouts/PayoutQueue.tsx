import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { HiOutlineQueueList, HiStar } from 'react-icons/hi2';
import { expectedBlockTimeMs } from '@defcon/shared';
import { useNow } from '../../hooks/useNow';
import { usePaymentQueue } from '../../hooks/usePaymentQueue';
import { formatNumber, truncateHash } from '../../utils/formatters';
import { masternodePath } from '../../utils/routes';
import OwnLabel from '../ui/OwnLabel';
import StatePanel from '../ui/StatePanel';
import LateBlockNote, { OutdatedOrderNote } from './LateBlockNote';
import ZoneToggle, { useClockZone } from './ZoneToggle';
import { aheadText, clockText, dayAndClock, isOutdated, queueSlots, roundedExpected } from './payoutModel';
import './payouts.css';

/** As many blocks as the node itself projects. */
const SLOTS = 20;

interface PayoutQueueProps {
  /** The visitor's starred proTxHashes, in lower case. */
  favorites: readonly string[];
  /** "IP:port" by lower-case proTxHash, for the nodes of the loaded list. */
  services: ReadonlyMap<string, string>;
}

/** The masternodes the next blocks pay, one tile per block, and the visitor's own next payment above them. */
export default function PayoutQueue({ favorites, services }: PayoutQueueProps) {
  const { queue, isPending } = usePaymentQueue();
  const nowMs = useNow(15_000);
  const { utc, clock, toggle } = useClockZone();
  const mine = useMemo(() => new Set(favorites), [favorites]);
  const slots = useMemo(() => queueSlots(queue, mine, Infinity), [queue, mine]);
  const nameOf = (proTxHash: string) => services.get(proTxHash) ?? truncateHash(proTxHash, 6);
  const expected = (height: number) => (queue ? expectedBlockTimeMs(queue, height, nowMs) : nowMs);
  const ahead = (height: number) => {
    const text = aheadText(expected(height) - nowMs);
    return text === 'any moment' ? text : `in ${text}`;
  };
  // Only an order as new as the page can say what the coming block does.
  const comingBlock = queue && !isOutdated(queue) ? queue.height + 1 : null;
  const myNext = slots.find((slot) => slot.mine);

  let body;
  if (isPending) {
    body = <StatePanel className="payout-state" title="Loading the payment order..." />;
  } else if (!queue || slots.length === 0) {
    body = (
      <StatePanel
        className="payout-state"
        tone="warning"
        title="Payout order unavailable right now"
        description="The next payments could not be read; the table below is not affected."
      />
    );
  } else {
    body = (
      <>
        <OutdatedOrderNote queue={queue} />
        {myNext && (
          <p className="payout-mine">
            <HiStar aria-hidden="true" /> Your next reward:{' '}
            <Link to={masternodePath(myNext.proTxHash)} className="mono">{nameOf(myNext.proTxHash)}</Link>
            <OwnLabel id={myNext.proTxHash} />{' '}
            <strong>≈ {dayAndClock(roundedExpected(expected(myNext.height), nowMs), nowMs, clock)}</strong>{' '}
            <span className="text-muted">({ahead(myNext.height)}, block #{formatNumber(myNext.height)})</span>
          </p>
        )}
        <ol className="payout-slots" aria-label="Next payouts">
          {slots.slice(0, SLOTS).map((slot) => (
            <li key={slot.height} className={`payout-slot${slot.height === comingBlock ? ' is-next' : ''}${slot.mine ? ' is-mine' : ''}`}>
              <Link to={masternodePath(slot.proTxHash)} title={slot.proTxHash}>
                <span className="payout-slot-block">
                  {slot.height === comingBlock ? 'Next block' : `#${formatNumber(slot.height)}`}
                  {slot.mine && (
                    <>
                      <span className="sr-only">One of your masternodes</span>
                      <HiStar aria-hidden="true" />
                    </>
                  )}
                </span>
                <span className="payout-slot-node mono">{nameOf(slot.proTxHash)}</span>
                <span className="payout-slot-time">≈ {clockText(roundedExpected(expected(slot.height), nowMs), clock)}</span>
                <span className="payout-slot-ahead">{ahead(slot.height)}</span>
                <OwnLabel id={slot.proTxHash} />
              </Link>
            </li>
          ))}
        </ol>
        <LateBlockNote queue={queue} nowMs={nowMs} />
      </>
    );
  }

  return (
    <section className="card payout-queue" aria-labelledby="payout-queue-title">
      <div className="card-header payout-header">
        <div>
          <h2 className="card-title" id="payout-queue-title">
            <HiOutlineQueueList aria-hidden="true" /> Payout queue
          </h2>
          {queue && queue.queueLength != null && queue.queueLength > 0 && (
            <p className="payout-subtitle">
              Every block pays one masternode {formatNumber(queue.reward)} DFCN. With {formatNumber(queue.queueLength)} in line, each one is paid about every{' '}
              {aheadText(queue.queueLength * queue.secondsPerBlock * 1000)}.
            </p>
          )}
        </div>
        {slots.length > 0 && <ZoneToggle utc={utc} onToggle={toggle} />}
      </div>
      {body}
    </section>
  );
}
