import { Link } from 'react-router-dom';
import { HiOutlineListBullet, HiOutlineTrophy } from 'react-icons/hi2';
import { useQuery } from '@tanstack/react-query';
import { fetchRichList, fetchDistribution, fetchStats } from '../services/api';
import { formatNumber, truncateHash, formatAge, formatDate } from '../utils/formatters';
import { usePageVisibility } from '../hooks/usePageVisibility';
import { usePagedQuery } from '../hooks/usePagedQuery';
import OwnLabel from '../components/ui/OwnLabel';
import Pager from '../components/ui/Pager';
import StatePanel from '../components/ui/StatePanel';
import RefreshFailedNote from '../components/ui/RefreshFailedNote';
import { getErrorMessage } from '../components/flow/flowModel';
import './PageStyles.css';
import { addressPath } from '../utils/routes';

const PAGE_SIZE = 100;

/** A positive amount, or null: a missing or zero supply cannot divide a balance. */
function positiveOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function countOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A figure that is not known: still on its way, or missing from the answers that came. */
function unknownText(waiting: boolean): string {
  return waiting ? '…' : 'N/A';
}

function percentText(value: unknown, waiting: boolean): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}%` : unknownText(waiting);
}

export default function RichListPage() {
  const isPageVisible = usePageVisibility();

  const list = usePagedQuery({
    queryKey: (page) => ['richlist', page, PAGE_SIZE],
    queryFn: (page) => fetchRichList(page, PAGE_SIZE),
    pagesOf: (answer) => answer.pagination?.pages,
    staleTime: 45_000,
    refetchInterval: isPageVisible ? 90_000 : false,
  });
  const distQuery = useQuery({
    queryKey: ['richlist-distribution'],
    queryFn: fetchDistribution,
    staleTime: 45_000,
    refetchInterval: isPageVisible ? 90_000 : false,
  });
  const statsQuery = useQuery({
    queryKey: ['stats'],
    queryFn: fetchStats,
    staleTime: 45_000,
    refetchInterval: isPageVisible ? 90_000 : false,
  });
  const dist = distQuery.data;
  const stats = statsQuery.data;

  const addresses = list.answer?.data || [];
  // Without a supply from either source the shares are unknown, not a share of 1 DFCN.
  const supply = positiveOrNull(stats?.supply?.circulating) ?? positiveOrNull(dist?.moneySupply);
  const totalAddresses = countOrNull(dist?.totalAddresses) ?? countOrNull(stats?.totalAddresses);
  // A figure that either answer may bring waits while one of them is on its way; the top holders'
  // shares come from the distribution only.
  const waitingForEither = statsQuery.isPending || distQuery.isPending;
  const waitingForDistribution = distQuery.isPending;

  return (
    <div className="fade-in">
      <div className="page-header">
        <h1 className="page-title"><HiOutlineListBullet /> Rich List</h1>
        <p className="page-subtitle">Top DEFCON addresses ranked by balance</p>
      </div>

      <div className="grid-stats" style={{ marginBottom: '1.5rem' }}>
        <div className="stat-card">
          <div className="stat-label"><HiOutlineTrophy /> Total Addresses</div>
          <div className="stat-value">{totalAddresses != null ? formatNumber(totalAddresses) : unknownText(waitingForEither)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Circulating Supply</div>
          <div className="stat-value">{supply != null ? formatNumber(supply) : unknownText(waitingForEither)}</div>
          {supply != null && <div className="stat-change">DFCN</div>}
        </div>
        <div className="stat-card">
          <div className="stat-label">Top 10 Hold</div>
          <div className="stat-value">{percentText(dist?.top10?.percentage, waitingForDistribution)}</div>
          <div className="stat-change">of total supply</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Top 100 Hold</div>
          <div className="stat-value">{percentText(dist?.top100?.percentage, waitingForDistribution)}</div>
          <div className="stat-change">of total supply</div>
        </div>
      </div>

      <div className="card">
        {list.staleSince != null && <RefreshFailedNote since={list.staleSince} />}
        {list.isLoading ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}>Loading rich list...</div>
        ) : list.error ? (
          // A request that failed says nothing about who holds what: it is not an empty list.
          <StatePanel
            tone="danger"
            title="The rich list could not be loaded"
            description={getErrorMessage(list.error, 'The request for this page failed.')}
            action={
              <button type="button" className="btn btn-secondary" onClick={list.retry}>
                Try again
              </button>
            }
          />
        ) : addresses.length === 0 ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}>No addresses with balance found yet</div>
        ) : (
          <div className="table-wrapper" aria-busy={list.loadingPage != null}>
            <table>
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Address</th>
                  <th>Balance (DFCN)</th>
                  <th>% of Supply</th>
                  <th>TX Count</th>
                  <th>Last Active</th>
                </tr>
              </thead>
              <tbody>
                {addresses.map((entry) => {
                  const pct = supply != null ? (entry.balance / supply) * 100 : null;
                  return (
                    <tr key={entry.rank}>
                      <td>
                        <span className={`badge ${entry.rank <= 3 ? 'warning' : ''}`}>
                          #{entry.rank}
                        </span>
                      </td>
                      <td>
                        <Link to={addressPath(entry.address)} className="hash mono">
                          {truncateHash(entry.address, 12)}
                        </Link>
                        <OwnLabel id={entry.address} />
                      </td>
                      <td className="mono" style={{ fontWeight: 600 }}>
                        {formatNumber(entry.balance, 2)}
                      </td>
                      <td>
                        {pct != null ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <div className="supply-bar" style={{ width: '60px' }}>
                              <div className="supply-bar-fill" style={{ width: `${Math.min(pct, 100)}%` }} />
                            </div>
                            <span className="text-secondary">{pct.toFixed(2)}%</span>
                          </div>
                        ) : (
                          <span className="text-muted">{unknownText(waitingForEither)}</span>
                        )}
                      </td>
                      <td>{formatNumber(entry.txCount)}</td>
                      <td className="text-muted" title={entry.lastSeen ? formatDate(entry.lastSeen) : undefined}>
                        {entry.lastSeen ? formatAge(entry.lastSeen) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <Pager page={list.page} pages={list.pages} onPage={list.goTo} label="Rich list pages" loadingPage={list.loadingPage} />
      </div>
    </div>
  );
}
