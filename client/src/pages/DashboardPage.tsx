import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  HiOutlineArrowRight,
  HiOutlineArrowTrendingUp,
  HiOutlineBanknotes,
  HiOutlineChevronDown,
  HiOutlineChevronUp,
  HiOutlineCube,
} from 'react-icons/hi2';
import { fetchBlockTxs, fetchCoin, fetchDashboardOverview, fetchMasternodeSummary } from '../services/api';
import {
  formatAge,
  formatBytes,
  formatCoin,
  formatNumber,
  formatSmallPrice,
  formatUtcDateTime,
  parseDate,
  truncateHash,
} from '../utils/formatters';
import { useMarketSnapshot } from '../hooks/useMarketSnapshot';
import { usePageVisibility } from '../hooks/usePageVisibility';
import { useNearViewport } from '../hooks/useNearViewport';
import type { DashboardBlockView, DashboardTxView, TxListItemView, TxView } from '../types/api';
import { classifyTransaction, masternodeTxName, splitOutputs } from '../components/flow/flowModel';
import { otherOutputsText, transferRowTitle } from '../components/dashboard/transferRowModel';
import { formatSats } from '../utils/sats';
import ChainLockBadge from '../components/ui/ChainLockBadge';
import FilterChips, { type FilterChipOption } from '../components/ui/FilterChips';
import ChartBoundary from '../components/dashboard/ChartBoundary';
import MyMasternodesBand from '../components/dashboard/MyMasternodesBand';
import OwnLabel from '../components/ui/OwnLabel';
import StatePanel from '../components/ui/StatePanel';
import TimeText from '../components/ui/TimeText';
import { bootDataReadAt } from '../utils/bootData';
import { isOverview, keptOverview, type KeptOverview } from '../utils/overviewAnswer';
import { useFavoriteMasternodes } from '../utils/favoriteMasternodes';
import { buildFlowChartPoints, formatUtcHour, formatUtcHourSpan, type FlowPointInput } from '../components/dashboard/liveFlowModel';
import './DashboardPage.css';
import { txPath } from '../utils/routes';
import { computeMasternodeEconomics } from '../utils/masternodeEconomics';
const TX_PREVIEW_MAX = 12;
const REWARD_TOLERANCE = 0.0000001;
const PROTOCOL_TX_TOLERANCE = 0.0000001;
const EMPTY_BLOCKS: DashboardBlockView[] = [];
const EMPTY_TXS: DashboardTxView[] = [];
const EMPTY_FLOW: FlowPointInput[] = [];

// Recharts loads only with this chart, and the chart only when the visitor comes near its card:
// on a phone the card starts about two screens down, and many visits never get there.
const LiveFlowChart = lazy(() => import('../components/dashboard/LiveFlowChart'));
// What the "Latest Transactions" card lists: only transactions that move coins (the default), or all.
type LatestTxView = 'transfers' | 'all';
const LATEST_TX_VIEW_OPTIONS: FilterChipOption<LatestTxView>[] = [
  { value: 'transfers', label: 'Transfers' },
  { value: 'all', label: 'All' },
];
// The visitor's choice, kept in this browser only. The default needs no entry.
const LATEST_TX_VIEW_KEY = 'deftrack.latestTxView';
// The earlier "Hide rewards" choice. Its "on" is the new default and its "off" is not carried over,
// so it is only removed.
const OLD_HIDE_REWARDS_KEY = 'deftrack.hideRewards';

function readLatestTxView(): LatestTxView {
  try {
    window.localStorage.removeItem(OLD_HIDE_REWARDS_KEY);
    return window.localStorage.getItem(LATEST_TX_VIEW_KEY) === 'all' ? 'all' : 'transfers';
  } catch {
    return 'transfers';
  }
}

function writeLatestTxView(view: LatestTxView): void {
  try {
    if (view === 'all') window.localStorage.setItem(LATEST_TX_VIEW_KEY, 'all');
    else window.localStorage.removeItem(LATEST_TX_VIEW_KEY);
  } catch {
    // Storage unavailable (private window, blocked site data): the choice lasts for this page only.
  }
}

/** The one label the address page uses too: Reward, Stake, Protocol, a masternode transaction's name, or Transfer. */
function classifyListedTx(tx: DashboardTxView) {
  // The overview carries every field the classifier reads; the rest of a full transaction is not needed.
  return classifyTransaction(tx as unknown as TxView);
}

/** "Staked by D…", "Mined by D…" or "Producer unknown", from the producer the server read from the chain. */
function producerText(block: DashboardBlockView): { text: string; title?: string } {
  const producer = block.producer;
  if (!producer) return { text: 'Producer unknown' };
  const verb = producer.kind === 'miner' ? 'Mined by' : 'Staked by';
  return { text: `${verb} ${truncateHash(producer.address, 8)}`, title: producer.address };
}

type RewardRole = 'mn' | 'stake' | 'protocol' | 'transfer';

interface PreviewTxBreakdown {
  role: RewardRole;
  totalInput: number;
  totalOutput: number;
  rewardDelta: number;
}

function getPreviewTxBreakdown(tx: TxListItemView, stakeRewardPerBlock: number | null): PreviewTxBreakdown {
  const totalInput = typeof tx.totalValueIn === 'number' ? tx.totalValueIn : 0;
  const totalOutput = typeof tx.totalValueOut === 'number' ? tx.totalValueOut : 0;
  const rewardDelta = Math.max(totalOutput - totalInput, 0);

  if (rewardDelta <= REWARD_TOLERANCE) {
    // Nothing in and nothing out: the chain's own transaction, such as a quorum commitment.
    return { role: totalInput === 0 && totalOutput === 0 ? 'protocol' : 'transfer', totalInput, totalOutput, rewardDelta: 0 };
  }

  if (stakeRewardPerBlock != null && Math.abs(rewardDelta - stakeRewardPerBlock) <= REWARD_TOLERANCE) {
    return { role: 'stake', totalInput, totalOutput, rewardDelta };
  }

  if (tx.isCoinbase) {
    return { role: 'mn', totalInput, totalOutput, rewardDelta };
  }

  return { role: 'mn', totalInput, totalOutput, rewardDelta };
}

function previewLabel(role: RewardRole, tx: TxListItemView): string {
  if (role === 'stake') return 'Stake Reward';
  if (role === 'mn') return 'MN Reward';
  if (role === 'protocol') return 'Protocol';
  return masternodeTxName(tx.txType) ?? 'Transfer';
}

/** The current time, refreshed every minute, so time-dependent labels move on without new data. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function formatMarketAge(ageSeconds: number | null | undefined): string | null {
  if (typeof ageSeconds !== 'number' || !Number.isFinite(ageSeconds) || ageSeconds < 0) return null;
  if (ageSeconds < 60) return `${Math.floor(ageSeconds)}s`;
  const minutes = Math.floor(ageSeconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

const COMPACT_NUMBER = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

function formatCompactCoin(value: number): string {
  return COMPACT_NUMBER.format(value);
}

function formatBlockTime(seconds: number): string {
  const rounded = Math.round(seconds);
  if (rounded < 60) return `${rounded}s`;
  return `${Math.floor(rounded / 60)}m ${rounded % 60}s`;
}

/** Same precision as the Rewards page: the ROI with two decimals, the locked share with one. */
function formatPercent(value: number, digits: number): string {
  return `${value.toFixed(digits)}%`;
}

interface HeroMetricProps {
  label: string;
  value: string;
  note?: string;
  title?: string;
}

function HeroMetric({ label, value, note, title }: HeroMetricProps) {
  return (
    <div className="dashboard-metric">
      <dt className="dashboard-metric-label">{label}</dt>
      <dd className="dashboard-metric-value" title={title}>{value}</dd>
      {note && <dd className="dashboard-metric-note">{note}</dd>}
    </div>
  );
}

/** The overview with the time its request was answered and the time the server built it (see keptOverview). */
async function fetchOverviewWithTime(): Promise<KeptOverview> {
  const overview = await fetchDashboardOverview();
  // A 200 that carries no overview is a failed request, like any other failure.
  if (!isOverview(overview)) throw new Error('The overview answer carries no overview.');
  return keptOverview(overview, Date.now());
}

/**
 * In place of a list or a chart whose data did not arrive. A request that failed says nothing
 * about the chain, so this is not the wording of an empty list.
 */
function Unavailable({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="latest-placeholder dashboard-unavailable">
      <p>{text}</p>
      <button type="button" className="btn btn-sm btn-secondary" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

interface LatestBlockRowProps {
  block: DashboardBlockView;
  stakeRewardPerBlock: number | null;
  isExpanded: boolean;
  onToggle: (height: number) => void;
  priceUsd: number | null;
}

function LatestBlockRow({ block, stakeRewardPerBlock, isExpanded, onToggle, priceUsd }: LatestBlockRowProps) {
  const previewLimit = Math.min(Math.max(block.nTx, 2), TX_PREVIEW_MAX);
  const { data: txPreviewResponse, isLoading: txPreviewLoading } = useQuery({
    queryKey: ['block-preview-txs', block.height, previewLimit],
    queryFn: () => fetchBlockTxs(String(block.height), 1, previewLimit),
    enabled: isExpanded,
    staleTime: 30_000,
  });

  const txPreview = txPreviewResponse?.data || [];
  const totalReward = typeof block.reward === 'number' ? block.reward : 0;
  const splitStake =
    stakeRewardPerBlock != null && totalReward >= stakeRewardPerBlock ? stakeRewardPerBlock : 0;
  const splitMasternode = Math.max(totalReward - splitStake, 0);
  const producer = producerText(block);

  return (
    <article className={`latest-item-shell ${isExpanded ? 'expanded' : ''}`}>
      <button
        type="button"
        className="latest-item-trigger"
        onClick={() => onToggle(block.height)}
        aria-expanded={isExpanded}
        aria-controls={`latest-block-preview-${block.height}`}
      >
        <div className="latest-item-icon block-icon">
          <HiOutlineCube />
        </div>
        <div className="latest-item-info">
          {/* The same reward goes to every block, so it waits in the opened details. */}
          <div className="latest-item-primary">
            <span className="latest-height">#{formatNumber(block.height)}</span>
            <span className="latest-txcount">{block.nTx} txs</span>
            <ChainLockBadge locked={block.chainLocked} compact />
          </div>
          <div className="latest-item-secondary">
            <span className="latest-time">{formatAge(block.time)}</span>
            <span className="latest-producer" title={producer.title}>{producer.text}</span>
            <OwnLabel id={block.producer?.address} />
          </div>
        </div>
        <span className="latest-expand-icon" aria-hidden="true">
          {isExpanded ? <HiOutlineChevronUp /> : <HiOutlineChevronDown />}
        </span>
      </button>

      {isExpanded && (
        <div id={`latest-block-preview-${block.height}`} className="latest-item-expand">
          <div className="latest-item-expand-header">
            <div className="latest-inline-title-wrap">
              <span className="latest-inline-title">Block transactions</span>
              <span className="latest-inline-help">Reward = Output - Input</span>
            </div>
            <Link to={`/block/${encodeURIComponent(String(block.height))}`} className="latest-inline-link">
              Open block <HiOutlineArrowRight />
            </Link>
          </div>

          <div className="latest-block-reward">
            {splitStake > 0 && (
              <>
                <span className="reward-chip reward-chip-mn">MN {formatCoin(splitMasternode)} DFCN</span>
                <span className="reward-chip reward-chip-stake">Stake {formatCoin(splitStake)} DFCN</span>
              </>
            )}
            <span className="latest-size">
              Block reward {formatCoin(totalReward)} DFCN
              {priceUsd != null && totalReward > 0 ? ` ~ $${formatSmallPrice(totalReward * priceUsd, 4)}` : ` · ${formatBytes(block.size)}`}
            </span>
          </div>

          {txPreviewLoading ? (
            <div className="latest-inline-loading">Loading {block.nTx} transaction(s)...</div>
          ) : txPreview.length === 0 ? (
            <div className="latest-inline-loading">No transactions found for this block.</div>
          ) : (
            <div className="latest-inline-list">
              {txPreview.map((tx) => {
                const { role: txRole, totalInput, totalOutput, rewardDelta } = getPreviewTxBreakdown(
                  tx,
                  stakeRewardPerBlock
                );

                return (
                  <div key={tx.txid} className="latest-inline-item">
                    <div className="latest-inline-main">
                      <Link to={txPath(tx.txid)} className="mono hash">
                        {truncateHash(tx.txid, 14)}
                      </Link>
                      {tx.isDonation && <span className="badge donate">Donate</span>}
                      <span className={`badge latest-inline-badge latest-inline-badge-${txRole}`}>
                        {previewLabel(txRole, tx)}
                      </span>
                    </div>
                    <div className="latest-inline-meta">
                      {tx.isDonation && (tx.donationAmount || 0) > 0 ? (
                        <>
                          <span className="mono latest-inline-donate">
                            Donated {formatCoin(tx.donationAmount || 0)} DFCN
                          </span>
                          <span className="mono latest-inline-io">
                            In {formatCoin(totalInput)}
                            {' -> '}
                            Out {formatCoin(totalOutput)} DFCN
                          </span>
                        </>
                      ) : rewardDelta > 0 ? (
                        <>
                          <span className="mono latest-inline-reward">Reward +{formatCoin(rewardDelta)} DFCN</span>
                          <span className="mono latest-inline-io">
                            In {formatCoin(totalInput)}
                            {' -> '}
                            Out {formatCoin(totalOutput)} DFCN
                          </span>
                        </>
                      ) : (
                        <span className="mono latest-inline-io">Out {formatCoin(totalOutput)} DFCN</span>
                      )}
                      <span>{formatAge(tx.blocktime || block.time)}</span>
                      <span>{formatBytes(tx.size || 0)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {block.nTx > txPreview.length && (
            <div className="latest-inline-more">
              Showing first {txPreview.length} of {block.nTx} txs.
            </div>
          )}
        </div>
      )}
    </article>
  );
}

export default function DashboardPage() {
  const [expandedBlockHeight, setExpandedBlockHeight] = useState<number | null>(null);
  const [txView, setTxView] = useState(readLatestTxView);
  // The "My masternodes" band, and its request for the masternode list, exist only while something is starred.
  const { favorites, persistent: favoritesPersistent } = useFavoriteMasternodes();
  const overviewQuery = useQuery({
    queryKey: ['dashboard-overview'],
    queryFn: fetchOverviewWithTime,
  });
  const overview = overviewQuery.data;
  // Without an overview the page either waits for the first answer or has nothing to show. After a
  // failed request, or with the browser offline, it is the second, also while a new try is on its
  // way: the page says "not available" and does not flip back to "loading" on every try.
  const overviewUnavailable =
    !overview && (overviewQuery.isError || overviewQuery.errorUpdateCount > 0 || overviewQuery.isPaused);
  const overviewLoading = !overview && !overviewUnavailable;
  // The rows on screen could not be refreshed: a request failed after they arrived, or the server
  // answered with the overview it kept because its own rebuild failed. They are from the last answer
  // that did arrive, or from the data the server put into the page.
  // The query's own error flag and update time cannot tell this: the realtime connection writes
  // the sync state and the newest block into the kept overview on every message, and such a write
  // clears the flag and renews the time while the rows stay as old as they were.
  // A failed request is weighed against when the rows arrived, not when the server built them: an
  // overview the server kept for a few seconds is still a refresh that worked.
  const overviewArrivedAt = overview?.fetchedAt ?? bootDataReadAt();
  const overviewDataAt = overview?.dataAt ?? overviewArrivedAt;
  const overviewStale =
    overview != null && (overview.stale === true || overviewQuery.errorUpdatedAt > (overviewArrivedAt ?? 0));
  const retryOverview = () => {
    void overviewQuery.refetch();
  };
  // The same inputs as the Rewards page, under the same query keys and refresh, so both pages show one ROI.
  // The overview refreshes with new blocks; the masternode list does not, so it polls like on the Rewards page.
  const isPageVisible = usePageVisibility();
  const coinQuery = useQuery({ queryKey: ['coin'], queryFn: fetchCoin });
  const masternodeSummaryQuery = useQuery({
    queryKey: ['masternodes', 'summary', 'rewards-fallback'],
    queryFn: fetchMasternodeSummary,
    staleTime: 45_000,
    refetchInterval: isPageVisible ? 90_000 : false,
  });
  const { data: market, isLoading: marketLoading } = useMarketSnapshot({
    staleTime: 45_000,
    refetchInterval: 60_000,
  });
  const priceUsd = typeof market?.price?.usd === 'number' ? market.price.usd : null;
  const priceChange24h = typeof market?.price?.change24h === 'number' ? market.price.change24h : null;
  const marketAge = formatMarketAge(market?.ageSeconds);
  // The price is one market's last price: say which market and exchange, and when it last traded.
  const marketLabel = market?.pair ? market.pair.replace('/', ' / ') : 'DFCN price';
  const lastTrade = parseDate(market?.lastTradeAt);
  const stats = overview?.stats;
  const blocks = overview?.blocks ?? EMPTY_BLOCKS;
  const txs = overview?.txs ?? EMPTY_TXS;
  // "Transfers" is the server's list of the latest transactions that move coins, however old. Never
  // more rows than the block list shows.
  const listedTxs = useMemo(() => {
    const source = txView === 'transfers' ? (overview?.transfers ?? EMPTY_TXS) : txs;
    return blocks.length > 0 ? source.slice(0, blocks.length) : source;
  }, [txView, overview?.transfers, txs, blocks.length]);
  const changeTxView = (view: LatestTxView) => {
    setTxView(view);
    writeLatestTxView(view);
  };

  // The three figures of the 24-hour card cover the same 24 hours, to the second; the hourly list does
  // not, so nothing here adds up its hours. A figure the server did not send is unknown, not 0.
  const transferValue24h = typeof stats?.transferValue24h === 'number' ? stats.transferValue24h : null;
  const blockCount24h = typeof stats?.blockCount24h === 'number' ? stats.blockCount24h : null;
  const txCount24h = typeof stats?.txCount24h === 'number' ? stats.txCount24h : null;
  const flow24h = stats?.flow24h ?? EMPTY_FLOW;
  const avgTxPerBlock24h =
    blockCount24h != null && blockCount24h > 0 && txCount24h != null ? txCount24h / blockCount24h : null;
  // The newest hour counts as still filling up until it ends; checked again every minute.
  const nowMs = useMinuteClock();
  const flowPoints = useMemo(() => buildFlowChartPoints(flow24h, nowMs), [flow24h, nowMs]);
  // The chart's code is asked for when the visitor comes near its card. The watch starts with the
  // data: the same answer fills the lists above, so the card is by then where it will stay.
  const [flowCardRef, chartNear] = useNearViewport<HTMLElement>(flowPoints.length > 0);
  const currentFlowHour = flowPoints.find((point) => point.inProgress) ?? null;
  const stakeRewardPerBlock =
    typeof stats?.stakingReward === 'number' && stats.stakingReward > 0 ? stats.stakingReward : null;

  const masternodeSummary = masternodeSummaryQuery.isError ? undefined : masternodeSummaryQuery.data;
  const economics = useMemo(
    () => computeMasternodeEconomics({ stats, coin: coinQuery.data, summary: masternodeSummary }),
    [stats, coinQuery.data, masternodeSummary]
  );
  // A figure is "..." while its inputs load and "N/A" when they did not arrive or cannot give one.
  const statsValue = (render: () => string | null) => {
    if (overviewLoading) return '...';
    if (!stats) return 'N/A';
    return render() ?? 'N/A';
  };
  const circulating = typeof stats?.supply?.circulating === 'number' && stats.supply.circulating > 0
    ? stats.supply.circulating
    : null;
  // Wait for the masternode list too, so the figure does not first show the fallback count and then jump.
  const economicsLoading = coinQuery.isLoading || masternodeSummaryQuery.isLoading;
  const roiValue = economicsLoading
    ? '...'
    : statsValue(() => (coinQuery.data && economics.roi > 0 ? formatPercent(economics.roi, 2) : null));
  const lockedValue = economicsLoading
    ? '...'
    : statsValue(() => (coinQuery.data && economics.coinsLockedOnlinePct > 0 ? formatPercent(economics.coinsLockedOnlinePct, 1) : null));

  return (
    <div className="dashboard fade-in">
      <section className="dashboard-hero" aria-label="Dashboard overview">
        <dl className="dashboard-metrics">
          <div className="dashboard-metric" aria-label="DFCN market snapshot">
            <dt className="dashboard-metric-label">{marketLabel}</dt>
            <dd className="dashboard-market-main">
              <strong className="dashboard-metric-value">
                {marketLoading ? '...' : priceUsd != null ? `$${formatSmallPrice(priceUsd, 4)}` : 'N/A'}
              </strong>
              {priceChange24h != null && !marketLoading && (
                <span className={`dashboard-market-change ${priceChange24h >= 0 ? 'positive' : 'negative'}`}>
                  {priceChange24h >= 0 ? '+' : ''}
                  {priceChange24h.toFixed(2)}%
                </span>
              )}
            </dd>
            {!marketLoading && priceUsd != null && market?.exchange && (
              <dd className="dashboard-metric-note dashboard-market-source">
                {market.exchange}
                {lastTrade && (
                  <>
                    {' · last trade '}
                    <time dateTime={lastTrade.toISOString()} title={formatUtcDateTime(lastTrade)}>
                      {formatAge(Math.floor(lastTrade.getTime() / 1000))}
                    </time>
                  </>
                )}
              </dd>
            )}
            {market?.freshness === 'stale' && (
              <dd className="dashboard-market-freshness">
                <span role="status">Market data delayed{marketAge ? ` · ${marketAge} ago` : ''}</span>
              </dd>
            )}
          </div>
          <HeroMetric
            label="Circulating supply"
            value={statsValue(() => (circulating != null ? `${formatCompactCoin(circulating)} DFCN` : null))}
            title={circulating != null ? `${formatNumber(circulating)} DFCN` : undefined}
          />
          <HeroMetric label="Masternode ROI" value={roiValue} note="per year at the current reward" />
          <HeroMetric
            label="Avg block time"
            value={statsValue(() => (typeof stats?.avgBlockTime === 'number' && stats.avgBlockTime > 0 ? formatBlockTime(stats.avgBlockTime) : null))}
            note="7-day average"
            title={typeof stats?.avgBlockTime === 'number' && stats.avgBlockTime > 0 ? `${stats.avgBlockTime} seconds` : undefined}
          />
          <HeroMetric label="Collateral locked" value={lockedValue} note="of the circulating supply" />
          <HeroMetric
            label="Transactions (24h)"
            value={statsValue(() => (txCount24h != null ? formatNumber(txCount24h) : null))}
          />
        </dl>
      </section>

      {favorites.length > 0 && <MyMasternodesBand favorites={favorites} persistent={favoritesPersistent} />}

      {overviewStale && (
        <div role="status">
          <StatePanel
            className="dashboard-stale-notice"
            tone="warning"
            title="The latest data could not be refreshed"
            description={
              overviewDataAt != null ? (
                <>
                  Showing data from <TimeText value={overviewDataAt} />.
                </>
              ) : (
                'Showing the last data that arrived.'
              )
            }
            action={
              <button type="button" className="btn btn-sm btn-secondary" onClick={retryOverview}>
                Try again
              </button>
            }
          />
        </div>
      )}

      <section className="grid-2 dashboard-latest">
        <div className="card latest-card">
          <div className="card-header dashboard-section-header">
            <h2 className="card-title">
              <HiOutlineCube /> Latest Blocks
            </h2>
            <Link to="/blocks" className="btn btn-sm btn-secondary">
              View all <HiOutlineArrowRight />
            </Link>
          </div>
          <div className="latest-list">
            {overviewLoading ? (
              <div className="latest-placeholder">Loading blocks...</div>
            ) : overviewUnavailable ? (
              <Unavailable text="Blocks are not available right now." onRetry={retryOverview} />
            ) : blocks.length === 0 ? (
              <div className="latest-placeholder">No blocks available yet.</div>
            ) : (
              blocks.map((block) => (
                <LatestBlockRow
                  key={block.height}
                  block={block}
                  stakeRewardPerBlock={stakeRewardPerBlock}
                  isExpanded={expandedBlockHeight === block.height}
                  onToggle={(height) =>
                    setExpandedBlockHeight((currentHeight) => (currentHeight === height ? null : height))
                  }
                  priceUsd={priceUsd}
                />
              ))
            )}
          </div>
        </div>

        <div className="card latest-card">
          <div className="card-header dashboard-section-header">
            <h2 className="card-title">
              <HiOutlineBanknotes /> Latest Transactions
            </h2>
            <div className="latest-header-actions">
              <FilterChips label="Transactions to show" options={LATEST_TX_VIEW_OPTIONS} value={txView} onChange={changeTxView} />
              <Link to="/txs" className="btn btn-sm btn-secondary">
                View all <HiOutlineArrowRight />
              </Link>
            </div>
          </div>
          <div className="latest-list">
            {overviewLoading ? (
              <div className="latest-placeholder">Loading transactions...</div>
            ) : overviewUnavailable ? (
              <Unavailable text="Transactions are not available right now." onRetry={retryOverview} />
            ) : listedTxs.length === 0 ? (
              <div className="latest-placeholder">
                {txView === 'transfers' && txs.length > 0 ? 'No transfers found yet.' : 'No transactions available yet.'}
              </div>
            ) : (
              listedTxs.map((tx) => {
                const kind = classifyListedTx(tx);
                // A transfer shows its largest output and how much its other outputs are, not their sum:
                // the sum counts the change, which the chain does not mark.
                const donated = tx.isDonation === true && (tx.donationAmount || 0) > 0;
                // A masternode's own transaction that paid nobody: what its fee left came back to where it was.
                const paidNobody = tx.transfer === false && masternodeTxName(tx.txType) != null;
                const split = kind.kind === 'transfer' && !donated ? splitOutputs(tx as unknown as TxView) : null;
                const otherOutputs = split ? otherOutputsText(split) : null;
                return (
                <Link to={txPath(tx.txid)} key={tx.txid} className="latest-item">
                  <div className="latest-item-icon tx-icon">
                    <HiOutlineBanknotes />
                  </div>
                  <div className="latest-item-info">
                    <div className="latest-item-primary">
                      <span className={`badge latest-kind${kind.tone === 'neutral' ? '' : ` ${kind.tone}`}`}>{kind.label}</span>
                      <span className="mono hash">{truncateHash(tx.txid, 10)}</span>
                      {tx.isDonation && <span className="badge donate">Donate</span>}
                    </div>
                    <div className="latest-item-secondary">
                      <span>Block #{formatNumber(tx.blockheight)}</span>
                      <span className="latest-time">{formatAge(tx.blocktime)}</span>
                    </div>
                  </div>
                  <div className="latest-item-value" title={(!paidNobody && split && transferRowTitle(split)) || undefined}>
                    {donated ? (
                      <>
                        <span className="latest-amount latest-donate-amount">
                          Donated {formatCoin(tx.donationAmount || 0)} DFCN
                        </span>
                        <span className="latest-size">Tx total out {formatCoin(tx.totalValueOut)} DFCN</span>
                      </>
                    ) : paidNobody || (!tx.isCoinbase && Math.abs(tx.totalValueOut || 0) <= PROTOCOL_TX_TOLERANCE) ? (
                      <>
                        <span className="badge">{paidNobody ? 'Masternode TX' : 'Protocol TX'}</span>
                        <span className="latest-size">No coin transfer</span>
                      </>
                    ) : split ? (
                      <>
                        <span className="latest-amount">{formatSats(split.largestSat)} DFCN</span>
                        {otherOutputs ? (
                          <span className="latest-size latest-other-outputs">{otherOutputs}</span>
                        ) : (
                          <span className="latest-size">
                            {priceUsd != null ? `~ $${formatSmallPrice((Number(split.largestSat) / 1e8) * priceUsd, 4)}` : null}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="latest-amount">{formatCoin(tx.totalValueOut)} DFCN</span>
                        <span className="latest-size">
                          {priceUsd != null && (tx.totalValueOut || 0) > 0
                            ? `~ $${formatSmallPrice((tx.totalValueOut || 0) * priceUsd, 4)}`
                            : null}
                        </span>
                      </>
                    )}
                  </div>
                </Link>
                );
              })
            )}
          </div>
        </div>
      </section>

      <section className="card flow-card" ref={flowCardRef}>
        <div className="card-header dashboard-section-header">
          <h2 className="card-title">
            <HiOutlineArrowTrendingUp /> Live Flow (24h)
          </h2>
          <span className="text-muted">Hourly blocks and tx volume</span>
        </div>

        <div className="flow-kpis">
          <div className="flow-kpi">
            <span>Blocks (24h)</span>
            <strong>{overviewLoading ? '...' : blockCount24h != null ? formatNumber(blockCount24h) : 'n/a'}</strong>
          </div>
          <div className="flow-kpi">
            <span>Avg tx/block (24h)</span>
            <strong>
              {overviewLoading
                ? '...'
                : avgTxPerBlock24h != null
                  ? avgTxPerBlock24h.toFixed(2)
                  : 'n/a'}
            </strong>
          </div>
          <div
            className="flow-kpi"
            title="Outputs of ordinary transactions, change included. Block rewards and stakes are left out."
          >
            <span>Transfer volume (24h)</span>
            <strong>
              {overviewLoading
                ? '...'
                : transferValue24h != null
                  ? `~ ${formatCompactCoin(transferValue24h)} DFCN`
                  : 'n/a'}
            </strong>
          </div>
        </div>

        {flowPoints.length > 0 ? (
          <>
            {chartNear ? (
              <ChartBoundary>
                <Suspense fallback={<div className="flow-chart flow-chart-loading" role="status">Loading chart...</div>}>
                  <LiveFlowChart points={flowPoints} />
                </Suspense>
              </ChartBoundary>
            ) : (
              // The chart's place, kept at the chart's height until the visitor comes near the card.
              <div className="flow-chart flow-chart-loading" aria-hidden="true" />
            )}
            <div className="flow-legend">
              <span><i className="flow-swatch flow-swatch-blocks" /> Blocks per hour</span>
              <span><i className="flow-swatch flow-swatch-txs" /> Transactions per hour</span>
              {currentFlowHour ? (
                <span className="flow-legend-current">
                  <i className="flow-swatch flow-swatch-current" /> {formatUtcHour(currentFlowHour.startMs)} UTC still counting
                </span>
              ) : null}
              <span>
                {formatUtcHour(flowPoints[0].startMs)} - {formatUtcHour(flowPoints[flowPoints.length - 1].startMs)} UTC
              </span>
            </div>
            <details className="flow-table">
              <summary>Hourly numbers</summary>
              <div className="table-wrapper">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Hour (UTC)</th>
                      <th scope="col">Blocks</th>
                      <th scope="col">Transactions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {flowPoints.map((point) => (
                      <tr key={point.hour}>
                        <th scope="row">
                          {formatUtcHourSpan(point.startMs)}
                          {point.inProgress ? <span className="text-muted"> (in progress)</span> : null}
                        </th>
                        <td>{point.blocks == null ? 'n/a' : formatNumber(point.blocks)}</td>
                        <td>{point.txs == null ? 'n/a' : formatNumber(point.txs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        ) : overviewUnavailable ? (
          <Unavailable text="The 24h flow is not available right now." onRetry={retryOverview} />
        ) : (
          <div className="latest-placeholder">Waiting for 24h flow data...</div>
        )}
      </section>
    </div>
  );
}
