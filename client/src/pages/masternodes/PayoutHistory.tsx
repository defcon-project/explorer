import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { MasternodePayoutsContract } from '@defcon/shared';
import { HiOutlineArrowDownTray } from 'react-icons/hi2';
import { masternodePayoutsCsvUrl } from '../../services/api';
import { fetchMasternodePayouts } from '../../services/validatedApi';
import FilterChips from '../../components/ui/FilterChips';
import Pager from '../../components/ui/Pager';
import StatePanel from '../../components/ui/StatePanel';
import TimeText from '../../components/ui/TimeText';
import { formatNumber, truncateHash } from '../../utils/formatters';
import { blockPath, txPath } from '../../utils/routes';
import { formatSatsAmount } from '../../utils/sats';
import { highestDay, payoutDays, type PayoutDay } from './payoutHistoryModel';
import './PayoutHistory.css';

const PERIODS = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
] as const;
type Period = (typeof PERIODS)[number]['value'];

const PAGE_SIZE = 10;
/** The page is often left open: the list follows the chain without a reload. */
const REFRESH_MS = 120_000;
/** The record follows the chain within seconds; from this many blocks behind, about 50 minutes, the card says so. */
const BEHIND_BLOCKS = 20;

const payoutCount = (count: number) => `${formatNumber(count)} payout${count === 1 ? '' : 's'}`;
const dayText = (day: PayoutDay) => `${day.date}: ${day.count === 0 ? 'no payout' : `${formatSatsAmount(day.amountSat)} in ${payoutCount(day.count)}`}`;

/** One column for each day (UTC). The line above names the day under the pointer, else the highest one. */
function DailyColumns({ days }: { days: PayoutDay[] }) {
  const [active, setActive] = useState<PayoutDay | null>(null);
  const highest = highestDay(days);
  if (!highest) return null;
  const [first, last] = [days[0], days[days.length - 1]];
  return (
    <div className="mnp-chart">
      <p className="mnp-readout">{active ? dayText(active) : `Highest day, ${dayText(highest)}`}</p>
      <div
        className="mnp-columns"
        role="img"
        aria-label={`DFCN received on each day (UTC) from ${first.date} to ${last.date}. Highest day, ${dayText(highest)}. The payouts are listed below.`}
        style={{ '--mnp-days': days.length } as CSSProperties}
        onPointerLeave={() => setActive(null)}
      >
        {days.map((day) => (
          <span key={day.date} className="mnp-day" onPointerEnter={() => setActive(day)} onPointerDown={() => setActive(day)}>
            {day.count > 0 && (
              <span className="mnp-column" style={{ '--mnp-share': Number(day.amountSat) / Number(highest.amountSat) } as CSSProperties} />
            )}
          </span>
        ))}
      </div>
      <p className="mnp-axis" aria-hidden="true"><span>{first.date}</span><span>{last.date}</span></p>
    </div>
  );
}

/** What the figures leave out, and why: the record is younger than the period or has stopped, or a block's masternode is not known. */
function Limits({ data }: { data: MasternodePayoutsContract }) {
  const { recorded, from, unassigned } = data;
  const lines: ReactNode[] = [];
  if (!recorded) {
    lines.push('The explorer has not recorded yet which masternode the blocks paid.');
  } else if (recorded.fromTime > from) {
    lines.push(
      <>
        Earlier history is not loaded: the explorer records which masternode a block paid since block{' '}
        <Link to={blockPath(recorded.fromHeight)}>#{formatNumber(recorded.fromHeight)}</Link> (<TimeText value={recorded.fromTime * 1000} />).
      </>,
    );
  }
  if (recorded && recorded.blocksBehind >= BEHIND_BLOCKS) {
    lines.push(
      <>
        The payouts of the newest {formatNumber(recorded.blocksBehind)} blocks are not listed yet: the record has reached block{' '}
        <Link to={blockPath(recorded.toHeight)}>#{formatNumber(recorded.toHeight)}</Link>.
      </>,
    );
  }
  if (unassigned && unassigned.count > 0) {
    lines.push(
      `Blocks whose masternode is not known paid ${formatSatsAmount(BigInt(unassigned.amountSat))} in ${payoutCount(unassigned.count)} to its payout address, `
      + (unassigned.sharedBy > 1 ? `which ${formatNumber(unassigned.sharedBy)} masternodes use today.` : 'which no other masternode uses today.'),
    );
  }
  return lines.length === 0 ? null : <div className="mnp-limits">{lines.map((line, index) => <p key={index} className="mnd-note">{line}</p>)}</div>;
}

function Payouts({ payouts }: { payouts: MasternodePayoutsContract['payouts'] }) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(payouts.length / PAGE_SIZE));
  const shown = Math.min(page, pages);
  return (
    <>
      <div className="mnd-events-wrap">
        <table className="mnd-events mnp-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Block</th>
              <th>Amount</th>
              <th>Transaction</th>
            </tr>
          </thead>
          <tbody>
            {payouts.slice((shown - 1) * PAGE_SIZE, shown * PAGE_SIZE).map((payout) => (
              <tr key={payout.height}>
                <td data-label="Time"><TimeText value={payout.time * 1000} /></td>
                <td data-label="Block"><Link to={blockPath(payout.height)}>#{formatNumber(payout.height)}</Link></td>
                <td data-label="Amount">
                  {formatSatsAmount(BigInt(payout.amountSat))}
                  {payout.outputs.length > 1 && (
                    <span className="mnp-share-note">of it {formatSatsAmount(BigInt(payout.outputs[1].amountSat))} to the operator</span>
                  )}
                </td>
                <td data-label="Transaction"><Link to={txPath(payout.txid)} className="mono" title={payout.txid}>{truncateHash(payout.txid, 8)}</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={shown} pages={pages} onPage={setPage} label="Payout pages" />
    </>
  );
}

/** What the blocks paid to this masternode in the last 7, 30 or 90 days: the sum, each day, and every payout. */
export default function PayoutHistory({ proTxHash }: { proTxHash: string }) {
  const [period, setPeriod] = useState<Period>('30');
  const query = useQuery({
    queryKey: ['masternode-payout-history', proTxHash, period],
    queryFn: () => fetchMasternodePayouts(proTxHash, period),
    staleTime: 60_000,
    refetchInterval: REFRESH_MS,
    placeholderData: undefined,
  });
  const { data } = query;
  const days = useMemo(() => (data ? payoutDays(data.payouts, data.from, data.to) : []), [data]);

  let body: ReactNode;
  if (query.isPending) {
    body = <StatePanel title="Loading payouts..." />;
  } else if (!data) {
    body = <StatePanel tone="danger" title="Payouts could not be loaded" description="The node details above are not affected." />;
  } else {
    body = (
      <>
        {data.total.count === 0 ? (
          <StatePanel title="No recorded payout in this period" />
        ) : (
          <>
            <dl className="mnp-totals">
              <div><dt>Received</dt><dd>{formatSatsAmount(BigInt(data.total.amountSat))}</dd></div>
              <div><dt>Payouts</dt><dd>{formatNumber(data.total.count)}</dd></div>
            </dl>
            <DailyColumns days={days} />
            {/* A new period starts on its first page. */}
            <Payouts key={period} payouts={data.payouts} />
          </>
        )}
        <Limits data={data} />
      </>
    );
  }

  return (
    <section className="card mnd-card mnp-card" aria-labelledby="mnp-title">
      <div className="card-header mnp-header">
        <div>
          <h2 className="card-title" id="mnp-title">Payout history</h2>
          <p className="mnd-card-subtitle">What the blocks paid to this masternode, matched with the payments inside each block.</p>
        </div>
        <div className="mnp-controls">
          <FilterChips options={[...PERIODS]} value={period} onChange={setPeriod} label="Period" />
          {data && data.total.count > 0 && (
            <a className="btn btn-sm btn-secondary" href={masternodePayoutsCsvUrl(proTxHash, period)} download>
              <HiOutlineArrowDownTray aria-hidden="true" /> CSV
            </a>
          )}
        </div>
      </div>
      {body}
    </section>
  );
}
