import { Link } from 'react-router-dom';
import {
  HiOutlineQueueList,
  HiOutlineClock,
  HiOutlineDocumentText,
} from 'react-icons/hi2';
import { useQuery } from '@tanstack/react-query';
import { useAutoRefresh } from '../context/AutoRefreshContext';
import { AUTO_REFRESH_MS } from '../queryClient';
import { fetchMempool, fetchStats } from '../services/api';
import { truncateHash, formatAge, formatBytes, formatCoin } from '../utils/formatters';
import StatePanel from '../components/ui/StatePanel';
import RefreshFailedNote from '../components/ui/RefreshFailedNote';
import { getErrorMessage } from '../components/flow/flowModel';
import './PageStyles.css';
import './MempoolPage.css';
import { txPath } from '../utils/routes';

export default function MempoolPage() {
  const { realtimeConnected } = useAutoRefresh();
  const mempoolQuery = useQuery({
    queryKey: ['mempool', 25],
    queryFn: () => fetchMempool(25),
    // No realtime event announces a new unconfirmed transaction, so over the realtime connection
    // the page asks on its own; without it, the fallback polling already does.
    refetchInterval: realtimeConnected ? AUTO_REFRESH_MS : false,
  });
  const { data: stats } = useQuery({
    queryKey: ['stats'],
    queryFn: fetchStats,
  });
  const mempool = mempoolQuery.data;
  // Loading is only the wait for a first answer: a refresh keeps the list on screen.
  const loading = mempool === undefined && mempoolQuery.isPending;
  // Failed with nothing to show: the numbers are unknown, not zero. A refresh that fails after an
  // answer keeps that answer, with a note of its age.
  const failed = mempool === undefined && mempoolQuery.error != null;
  const staleSince = mempool !== undefined && mempoolQuery.isRefetchError ? mempoolQuery.dataUpdatedAt : null;
  const retry = () => {
    void mempoolQuery.refetch();
  };

  const info = mempool?.info;
  const txs = mempool?.txs || [];
  const countText = (value: number | undefined, format: (n: number) => string) =>
    loading ? '…' : typeof value === 'number' ? format(value) : 'N/A';

  return (
    <div className="fade-in">
      <div className="mempool-hero">
        <h1 className="mempool-hero-title"><HiOutlineQueueList /> Mempool</h1>
        <p className="mempool-hero-subtitle">
          Unconfirmed transactions waiting to be included in a block
        </p>
      </div>

      <div className="mempool-stats">
        <div className="mempool-stat mempool-stat--queue">
          <div className="mempool-stat-label"><HiOutlineDocumentText /> Pending TXs</div>
          <div className="mempool-stat-value">{countText(info?.size, String)}</div>
        </div>
        <div className="mempool-stat mempool-stat--size">
          <div className="mempool-stat-label"><HiOutlineQueueList /> Mempool Size</div>
          <div className="mempool-stat-value">{countText(info?.bytes, formatBytes)}</div>
        </div>
        <div className="mempool-stat mempool-stat--time">
          <div className="mempool-stat-label"><HiOutlineClock /> Est. Next Block</div>
          <div className="mempool-stat-value">
            {stats?.avgBlockTime ? `~${Math.round(stats.avgBlockTime)}s` : 'N/A'}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title"><HiOutlineDocumentText /> Pending Transactions</h2>
        </div>
        {staleSince != null && <RefreshFailedNote since={staleSince} />}
        {failed ? (
          // A request that failed says nothing about the mempool: it is not an empty one.
          <StatePanel
            tone="danger"
            title="The mempool could not be loaded"
            description={getErrorMessage(mempoolQuery.error, 'The request for the mempool failed.')}
            action={
              <button type="button" className="btn btn-secondary" onClick={retry}>
                Try again
              </button>
            }
          />
        ) : loading ? (
          <div className="mempool-loading">Loading mempool…</div>
        ) : txs.length === 0 ? (
          <div className="mempool-empty">Mempool is currently empty</div>
        ) : (
          <div className="table-wrapper">
            <table>
              <thead>
                <tr>
                  <th>TX Hash</th>
                  <th>Value</th>
                  <th>Fee</th>
                  <th>Size</th>
                  <th>Age</th>
                </tr>
              </thead>
              <tbody>
                {txs.map((tx) => (
                  <tr key={tx.txid}>
                    <td>
                      <Link to={txPath(tx.txid)} className="hash mono">
                        {truncateHash(tx.txid, 12)}
                      </Link>
                    </td>
                    <td className="mono">
                      {typeof tx.totalValueOut === 'number' ? `${formatCoin(tx.totalValueOut)} DFCN` : '-'}
                    </td>
                    <td className="mono text-muted">
                      {typeof tx.fee === 'number' ? `${formatCoin(tx.fee)} DFCN` : '-'}
                    </td>
                    <td>{typeof tx.size === 'number' ? formatBytes(tx.size) : '-'}</td>
                    <td className="text-muted">{typeof tx.time === 'number' ? formatAge(tx.time) : '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
