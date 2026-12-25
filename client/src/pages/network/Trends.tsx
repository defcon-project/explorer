import { useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { DailyTrendsContract } from '@defcon/shared';
import { HiOutlineArrowDownTray } from 'react-icons/hi2';
import FilterChips from '../../components/ui/FilterChips';
import RefreshFailedNote from '../../components/ui/RefreshFailedNote';
import StatePanel from '../../components/ui/StatePanel';
import { useNearViewport } from '../../hooks/useNearViewport';
import { dailyTrendsCsvUrl } from '../../services/api';
import { fetchDailyTrends } from '../../services/validatedApi';
import { formatNumber } from '../../utils/formatters';
import TrendChart from './TrendChart';
import { TRENDS, trendPoints } from './trendModel';
import './Trends.css';

const PERIODS = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '365 days' },
] as const;
type Period = (typeof PERIODS)[number]['value'];

/** The figures change once a day; while the server is still counting, more days arrive every few seconds. */
const REFRESH_MS = 30 * 60_000;
const COUNTING_REFRESH_MS = 5_000;

function Numbers({ series }: { series: DailyTrendsContract['series'] }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="trend-numbers" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Show the numbers</summary>
      {open && (
        <div className="table-wrapper">
          <table>
            <thead>
              <tr><th scope="col">Day (UTC)</th>{TRENDS.map(({ key, title }) => <th key={key} scope="col">{title}</th>)}</tr>
            </thead>
            <tbody>
              {[...series].reverse().map((day) => (
                <tr key={day.date}>
                  <th scope="row">{day.date}</th>
                  {TRENDS.map(({ key, value, text }) => {
                    const figure = value(day);
                    return <td key={key}>{figure == null ? <span className="text-muted">not known</span> : text(figure)}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

/** What the chain did on each finished day: eight small charts over the same period, and their numbers. */
export default function Trends() {
  const [period, setPeriod] = useState<Period>('90');
  const [section, near] = useNearViewport<HTMLElement>(true);
  const query = useQuery({
    queryKey: ['network-daily', period],
    queryFn: () => fetchDailyTrends(period),
    enabled: near,
    staleTime: 5 * 60_000,
    refetchInterval: ({ state }) => (state.data && state.data.pending > 0 ? COUNTING_REFRESH_MS : REFRESH_MS),
    placeholderData: undefined,
  });
  const { data } = query;
  const charts = useMemo(() => (data ? TRENDS.map((trend) => ({ trend, points: trendPoints(trend, data.series) })) : []), [data]);

  let body: ReactNode;
  if (!data) {
    body = query.isError ? (
      <StatePanel
        tone="danger"
        title="The daily figures could not be loaded"
        action={<button type="button" className="btn btn-secondary" onClick={() => void query.refetch()}>Try again</button>}
      />
    ) : (
      <StatePanel title="Loading the daily figures..." />
    );
  } else {
    body = (
      <>
        {query.isRefetchError && <RefreshFailedNote since={query.dataUpdatedAt} />}
        {data.pending > 0 && (
          <p className="trends-pending" role="status">
            {data.pending === 1
              ? '1 day of this period is still being counted. It appears here as it is ready.'
              : `${formatNumber(data.pending)} days of this period are still being counted. They appear here as they are ready.`}
          </p>
        )}
        {data.series.length > 0 ? (
          <>
            <div className="trends-grid">
              {charts.map(({ trend, points }) => <TrendChart key={`${trend.key}-${period}`} trend={trend} points={points} />)}
            </div>
            <Numbers key={period} series={data.series} />
          </>
        ) : (
          data.pending === 0 && <StatePanel title="No finished day yet" description="The first figures come after the chain's first whole day." />
        )}
      </>
    );
  }

  return (
    <section className="card trends" aria-labelledby="trends-title" ref={section}>
      <div className="card-header trends-header">
        <div>
          <h2 className="card-title" id="trends-title">Trends</h2>
          <p className="network-card-subtitle">Every finished day in UTC, counted from the blocks of the chain.</p>
        </div>
        <div className="trends-controls">
          <FilterChips options={[...PERIODS]} value={period} onChange={setPeriod} label="Period" />
          {data && data.pending === 0 && data.series.length > 0 && (
            <a className="btn btn-sm btn-secondary" href={dailyTrendsCsvUrl(period)} download>
              <HiOutlineArrowDownTray aria-hidden="true" /> CSV
            </a>
          )}
        </div>
      </div>
      {body}
    </section>
  );
}
