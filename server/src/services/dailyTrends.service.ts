import type { DailyTrendContract, DailyTrendsContract } from '@defcon/shared/dist/contracts';
import { Block } from '../models/Block';
import { Transaction, transferCandidateFilter } from '../models/Transaction';
import { logger } from '../utils/logger';
import { PeriodicTask } from '../utils/periodicTask';
import { summarizeBlocks, type SummaryBlock } from './blockRoles.service';
import { getChainEpoch } from './chainEpoch.service';
import { getChainTip } from './chainTip.service';
import { countLegacyAddresses } from './stats.service';

/**
 * What the chain did on each finished day in UTC, counted from the indexed blocks and transactions.
 *
 * A finished day does not change any more, so each is counted once and kept in memory; nothing is
 * written to the database. After a start the days are counted one by one, the newest first, in the
 * background: a day takes some hundredths of a second.
 */

const DAY_SECONDS = 86_400;
const LONG_GAP_SECONDS = 20 * 60;
/** The chain has to be this far into the next day: a late block can still carry a time before midnight. */
const SETTLED_SECONDS = 2 * 3_600;
/** The longest period that is asked for. */
export const MAX_DAYS = 365;
/** A breath for other work between two days. */
const PAUSE_MS = 20;

const dateOf = (dayStart: number) => new Date(dayStart * 1000).toISOString().slice(0, 10);
const dayOf = (time: number) => Math.floor(time / DAY_SECONDS) * DAY_SECONDS;

type DayBlock = SummaryBlock & { height: number; hash: string; time: number; difficulty?: number };

interface CountedDay {
  trend: DailyTrendContract;
  /** The last block of the day: while the chain has it, the day has not changed. */
  lastBlock: { height: number; hash: string } | null;
}

/** Counts one day from the chain as it is stored. */
export async function countDay(dayStart: number): Promise<CountedDay> {
  const during = { $gte: dayStart, $lt: dayStart + DAY_SECONDS };
  const [blocks, transfers, newAddresses] = await Promise.all([
    Block.find({ time: during })
      .select({ _id: 0, height: 1, hash: 1, time: 1, difficulty: 1, totalValueOutSat: 1, txids: { $slice: 2 } })
      .lean<DayBlock[]>(),
    Transaction.countDocuments({ ...transferCandidateFilter(), blocktime: during }),
    countLegacyAddresses({ firstSeen: during }),
  ]);
  blocks.sort((a, b) => a.height - b.height);

  // The first block of the day ends a gap that began the day before.
  const before = blocks.length > 0 ? await Block.findOne({ height: blocks[0].height - 1 }).select({ _id: 0, time: 1 }).lean<{ time: number }>() : null;
  const times = [...(before ? [before.time] : []), ...blocks.map((block) => block.time)];
  const gaps = times.slice(1).map((time, index) => Math.max(0, time - times[index]));
  const difficulties = blocks.flatMap(({ difficulty }) => (typeof difficulty === 'number' && Number.isFinite(difficulty) ? [difficulty] : []));

  const { stakers, transferSat, topFourShare } = await summarizeBlocks(blocks);
  const lastBlock = blocks.at(-1);
  return {
    trend: {
      date: dateOf(dayStart),
      blocks: blocks.length,
      longGaps: gaps.filter((gap) => gap > LONG_GAP_SECONDS).length,
      longestGapSeconds: gaps.length > 0 ? Math.max(...gaps) : null,
      difficulty: difficulties.length > 0 ? difficulties.reduce((sum, value) => sum + value, 0) / difficulties.length : null,
      transfers,
      transferSat: transferSat?.toString() ?? null,
      stakingWallets: stakers ?? null,
      topFourShare: topFourShare ?? null,
      newAddresses,
    },
    lastBlock: lastBlock ? { height: lastBlock.height, hash: lastBlock.hash } : null,
  };
}

const CSV_HEADER = 'date_utc,blocks,average_block_seconds,gaps_over_20_minutes,longest_gap_seconds,average_difficulty,transfers,transferred_dfcn,staking_wallets,top_four_share_percent,new_addresses';

/** The days as a CSV file, one line each; what is not known is an empty cell. */
export function dailyTrendsCsv(series: readonly DailyTrendContract[]): string {
  const coins = (sat: string) => `${sat.padStart(9, '0').slice(0, -8)}.${sat.padStart(9, '0').slice(-8)}`;
  const lines = series.map((day) => [
    day.date, day.blocks, day.blocks > 0 ? (DAY_SECONDS / day.blocks).toFixed(1) : '', day.longGaps, day.longestGapSeconds ?? '', day.difficulty ?? '',
    day.transfers, day.transferSat == null ? '' : coins(day.transferSat), day.stakingWallets ?? '', day.topFourShare ?? '', day.newAddresses,
  ].join(','));
  return [CSV_HEADER, ...lines, ''].join('\r\n');
}

export class DailyTrends {
  private readonly counted = new Map<number, CountedDay>();
  private epoch = getChainEpoch();
  private stopped = false;
  private readonly task = new PeriodicTask({
    intervalMs: 5 * 60_000,
    startupDelayMs: 30_000,
    run: () => this.fill(),
    onError: (error) => logger.warn('The daily figures of the chain could not be counted; trying again in 5 minutes:', error),
  });

  start(): Promise<void> {
    this.stopped = false;
    return this.task.start();
  }

  stop(): void {
    this.stopped = true;
    this.task.stop();
  }

  /** Counts the finished days that are not known yet, the newest first. */
  async fill(): Promise<void> {
    const range = await this.range(MAX_DAYS);
    if (!range) return;
    for (let day = range.last; day >= range.first && !this.stopped; day -= DAY_SECONDS) {
      if (this.counted.has(day)) continue;
      const epoch = getChainEpoch();
      const counted = await countDay(day);
      // Blocks were replaced while they were being counted: begin again with the chain as it is now.
      if (epoch !== getChainEpoch()) return this.fill();
      this.counted.set(day, counted);
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    }
    for (const day of this.counted.keys()) if (day < range.first) this.counted.delete(day);
  }

  /** The finished days of the last `days` days, as far as they are counted. */
  async read(days: number): Promise<DailyTrendsContract> {
    const range = await this.range(days);
    if (!range) return { from: null, to: null, pending: 0, series: [] };
    const series: DailyTrendContract[] = [];
    let pending = 0;
    for (let day = range.first; day <= range.last; day += DAY_SECONDS) {
      const counted = this.counted.get(day);
      if (counted) series.push(counted.trend);
      else pending += 1;
    }
    return { from: dateOf(range.first), to: dateOf(range.last), pending, series };
  }

  /**
   * After a rollback, forgets the days that lost blocks. Each block names the one before it, so a day
   * whose last block is still there is whole, and so is every day before it.
   */
  private async forgetReplaced(): Promise<void> {
    const epoch = getChainEpoch();
    if (this.epoch === epoch) return;
    for (const [day, counted] of [...this.counted].sort(([a], [b]) => b - a)) {
      if (counted.lastBlock && (await Block.exists(counted.lastBlock))) break;
      // Unless it has been counted anew in the meantime.
      if (this.counted.get(day) === counted) this.counted.delete(day);
    }
    this.epoch = epoch;
  }

  /** The first and the last of the newest `days` finished days, by the time of the chain itself. */
  private async range(days: number): Promise<{ first: number; last: number } | null> {
    await this.forgetReplaced();
    const [tip, firstBlock] = await Promise.all([
      getChainTip(),
      // Block 0 was made before the chain started; its day would be counted with no other block.
      Block.findOne({ height: 1 }).select({ _id: 0, time: 1 }).lean<{ time: number }>(),
    ]);
    if (!tip.time || !firstBlock) return null;
    const last = dayOf(tip.time - SETTLED_SECONDS) - DAY_SECONDS;
    // The day the chain started on was not a whole one.
    const first = Math.max(dayOf(firstBlock.time) + DAY_SECONDS, last - (days - 1) * DAY_SECONDS);
    return first <= last ? { first, last } : null;
  }
}

export const dailyTrends = new DailyTrends();
