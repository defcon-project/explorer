import type { CoinConfigView, MasternodeSummaryView, StatsView } from '../types/api';

export interface MasternodeEconomicsInput {
  stats: Partial<Pick<StatsView, 'blockReward' | 'stakingReward' | 'avgBlockTime' | 'supply' | 'masternodes'>> | undefined;
  coin: Pick<CoinConfigView, 'MASTERNODE_COLLATERAL' | 'BLOCK_TIME_SECONDS'> | undefined;
  summary: Partial<Pick<MasternodeSummaryView, 'total' | 'enabled' | 'poseBanned'>> | undefined;
}

export interface MasternodeEconomics {
  /** What the newest block minted; 0 when the server does not report it. */
  totalBlockReward: number;
  /** The stake part of that block reward; 0 when the block has none or the split is unknown. */
  effectiveStakingReward: number;
  /** The masternode part of that block reward; 0 when the split is unknown. */
  mnRewardPerBlock: number;
  supply: number;
  collateral: number;
  onlineMn: number;
  totalMn: number;
  poseBannedMn: number;
  hasOnlineMn: boolean;
  avgBlockTime: number;
  /** Yearly masternode income as a percentage of the collateral; 0 when it cannot be computed. */
  roi: number;
  paybackDays: number;
  avgRewardFreqSec: number;
  coinsLockedOnline: number;
  /** Collateral of the online masternodes as a percentage of the circulating supply; 0 when unknown. */
  coinsLockedOnlinePct: number;
}

const amountOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/**
 * Masternode income figures shared by the Rewards page and the dashboard. The block reward is split
 * into the stake reward and the masternode payment; every online masternode gets an equal share of
 * the daily masternode pool. A missing input makes the dependent figures 0, never a guess.
 *
 * The split is the server's, which follows the chain's rule for the newest block's height. Without
 * a block reward, or without its stake part, the masternode payment is unknown: the coin's
 * `INITIAL_REWARD` is the payment before v23.1 only, so it cannot stand in.
 */
export function computeMasternodeEconomics({ stats, coin, summary }: MasternodeEconomicsInput): MasternodeEconomics {
  const totalBlockReward = amountOrNull(stats?.blockReward) ?? 0;
  const reportedStakingReward = amountOrNull(stats?.stakingReward);
  const effectiveStakingReward = reportedStakingReward ?? 0;
  const mnRewardPerBlock =
    reportedStakingReward === null ? 0 : Math.max(totalBlockReward - reportedStakingReward, 0);
  const collateral = coin?.MASTERNODE_COLLATERAL ?? 0;
  const totalMn = summary?.total ?? 0;
  const onlineMn = summary?.enabled ?? stats?.masternodes ?? 0;
  const poseBannedMn = summary?.poseBanned ?? 0;
  const avgBlockTime = Math.max(1, stats?.avgBlockTime || coin?.BLOCK_TIME_SECONDS || 150);
  const blocksPerDay = 86400 / avgBlockTime;

  const dailyMnPool = mnRewardPerBlock * blocksPerDay;
  const hasOnlineMn = onlineMn > 0;
  const dailyIncome = hasOnlineMn ? dailyMnPool / onlineMn : 0;
  const yearlyIncome = dailyIncome * 365;

  const roi = collateral > 0 && yearlyIncome > 0 ? (yearlyIncome / collateral) * 100 : 0;
  const paybackDays = dailyIncome > 0 && collateral > 0 ? Math.round(collateral / dailyIncome) : 0;
  const avgRewardFreqSec = onlineMn > 0 ? onlineMn * avgBlockTime : 0;

  const coinsLockedOnline = onlineMn * collateral;
  const supply = stats?.supply?.circulating ?? 0;
  const coinsLockedOnlinePct = supply > 0 && coinsLockedOnline > 0 ? (coinsLockedOnline / supply) * 100 : 0;

  return {
    totalBlockReward,
    effectiveStakingReward,
    mnRewardPerBlock,
    supply,
    collateral,
    onlineMn,
    totalMn,
    poseBannedMn,
    hasOnlineMn,
    avgBlockTime,
    roi,
    paybackDays,
    avgRewardFreqSec,
    coinsLockedOnline,
    coinsLockedOnlinePct,
  };
}
