import type { DailyTrendContract } from '@defcon/shared';
import { formatNumber } from '../../utils/formatters';

/** One chart of the Trends section: a figure of each finished day. */
export interface TrendDefinition {
  key: string;
  title: string;
  /** How the figure is worked out, for somebody who has never seen it. */
  note: string;
  /** Null when the figure is not known for that day. */
  value: (day: DailyTrendContract) => number | null;
  /** The value with its unit. */
  text: (value: number) => string;
  /** Drawn as a column for each day: for a small count, where a line between two days says nothing. */
  columns?: true;
}

const MINUTES_A_DAY = 1_440;
const SATS = 100_000_000;
const counted = (value: number, one: string, many = `${one}s`) => `${formatNumber(value, Number.isInteger(value) ? 0 : 1)} ${value === 1 ? one : many}`;

export const TRENDS: readonly TrendDefinition[] = [
  {
    key: 'spacing',
    title: 'Time between blocks',
    note: 'The 24 hours of the day divided by its blocks. The chain aims at 2.5 minutes.',
    value: ({ blocks }) => (blocks > 0 ? MINUTES_A_DAY / blocks : null),
    text: (value) => `${formatNumber(value, 2)} minutes`,
  },
  {
    key: 'gaps',
    title: 'Long pauses',
    note: 'Blocks that came more than 20 minutes after the one before them. About six a month are to be expected by chance alone.',
    value: ({ longGaps }) => longGaps,
    text: (value) => counted(value, 'pause'),
    columns: true,
  },
  {
    key: 'difficulty',
    title: 'Difficulty',
    note: 'The average of the day\'s blocks. It rises when more coins are staked and falls when fewer are.',
    value: ({ difficulty }) => difficulty,
    text: (value) => formatNumber(value, value < 100 ? 2 : 0),
  },
  {
    key: 'transfers',
    title: 'Transfers',
    note: 'Transactions that are neither a stake nor a block reward.',
    value: ({ transfers }) => transfers,
    text: (value) => counted(value, 'transfer'),
  },
  {
    key: 'volume',
    title: 'Moved by transfers',
    note: 'What the transfers paid out. The change that goes back to a sender is part of it, so less than this changed hands.',
    value: ({ transferSat }) => (transferSat == null ? null : Number(transferSat) / SATS),
    text: (value) => `${formatNumber(value)} DFCN`,
  },
  {
    key: 'wallets',
    title: 'Staking wallets',
    note: 'Wallets that won at least one block. Addresses whose coins were staked together count as one wallet.',
    value: ({ stakingWallets }) => stakingWallets,
    text: (value) => counted(value, 'wallet'),
  },
  {
    key: 'share',
    title: 'Blocks of the four busiest wallets',
    note: 'The part of the staked blocks that the four wallets with the most of them won. The lower it is, the more evenly the chain is secured.',
    value: ({ topFourShare }) => topFourShare,
    text: (value) => `${formatNumber(value, 1)}%`,
  },
  {
    key: 'addresses',
    title: 'New addresses',
    note: 'Addresses that appeared on the chain for the first time. One person can have many.',
    value: ({ newAddresses }) => newAddresses,
    text: (value) => counted(value, 'address', 'addresses'),
  },
];

export interface TrendPoint {
  date: string;
  value: number | null;
}

export const trendPoints = ({ value }: TrendDefinition, series: readonly DailyTrendContract[]): TrendPoint[] =>
  series.map((day) => ({ date: day.date, value: value(day) }));

/** The smallest of 1, 2, 2.5, 5 and their tenfolds that is not below the largest value; 1 for a flat zero. */
export function axisTop(points: readonly TrendPoint[]): number {
  const largest = Math.max(0, ...points.map(({ value }) => value ?? 0));
  if (largest <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(largest));
  const step = [1, 2, 2.5, 5, 10].find((part) => part * power >= largest * (1 - 1e-9)) ?? 10;
  return step * power;
}

/**
 * The line through the values as SVG paths, one for each run of known days: a day without a value is
 * a gap, not a zero. The drawing is `points.length - 1` wide and 100 high, zero at the bottom.
 */
export function trendLines(points: readonly TrendPoint[], top: number): string[] {
  const lines: string[] = [];
  let run: string[] = [];
  const end = () => {
    // A single day has no line to draw; doubled, its rounded ends make a dot.
    if (run.length > 0) lines.push(`M${run.join('L')}${run.length === 1 ? `L${run[0]}` : ''}`);
    run = [];
  };
  points.forEach(({ value }, index) => {
    if (value == null) end();
    else run.push(`${index} ${Math.round((100 - (value / top) * 100) * 100) / 100}`);
  });
  end();
  return lines;
}

/** A column from zero for each day that has more than that, in the same drawing. */
export function trendColumns(points: readonly TrendPoint[], top: number): string[] {
  return points.flatMap(({ value }, index) => (value ? [`M${index} 100V${Math.round((100 - (value / top) * 100) * 100) / 100}`] : []));
}

/** The latest known day, the average, and the lowest and highest day; null when no day is known. */
export function trendSummary(points: readonly TrendPoint[]) {
  const known = points.filter((point): point is { date: string; value: number } => point.value != null);
  if (known.length === 0) return null;
  const pick = (better: (a: number, b: number) => boolean) => known.reduce((best, point) => (better(point.value, best.value) ? point : best));
  return {
    latest: known[known.length - 1],
    average: known.reduce((sum, { value }) => sum + value, 0) / known.length,
    lowest: pick((a, b) => a < b),
    highest: pick((a, b) => a > b),
  };
}
