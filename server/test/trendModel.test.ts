import { describe, expect, it } from 'vitest';
import type { DailyTrendContract } from '@defcon/shared/dist/contracts';
import { axisTop, trendColumns, trendLines, trendPoints, TRENDS, trendSummary, type TrendPoint } from '../../client/src/pages/network/trendModel';

const day = (overrides: Partial<DailyTrendContract> = {}): DailyTrendContract => ({
  date: '2026-12-24', blocks: 576, longGaps: 1, longestGapSeconds: 1_300, difficulty: 412.5, transfers: 96, transferSat: '1234567800000000',
  stakingWallets: 57, topFourShare: 44.12, newAddresses: 1, ...overrides,
});
const points = (...values: Array<number | null>): TrendPoint[] => values.map((value, index) => ({ date: `2026-12-${String(index + 1).padStart(2, '0')}`, value }));

describe('the figures of the Trends section', () => {
  const said = (overrides: Partial<DailyTrendContract> = {}) => TRENDS.map((trend) => {
    const [{ value }] = trendPoints(trend, [day(overrides)]);
    return value == null ? null : trend.text(value);
  });

  it('say what a day was, each with its unit', () => {
    expect(said()).toEqual(['2.50 minutes', '1 pause', '413', '96 transfers', '12,345,678 DFCN', '57 wallets', '44.1%', '1 address']);
    expect(said({ blocks: 400, longGaps: 3, difficulty: 12.345, transfers: 1, stakingWallets: 1, newAddresses: 0 }))
      .toEqual(['3.60 minutes', '3 pauses', '12.35', '1 transfer', '12,345,678 DFCN', '1 wallet', '44.1%', '0 addresses']);
    // An average is seldom a whole number.
    expect(TRENDS.find(({ key }) => key === 'gaps')!.text(0.2333)).toBe('0.2 pauses');
  });

  it('are unknown, not zero, where the server does not know them', () => {
    expect(said({ blocks: 0, difficulty: null, transferSat: null, stakingWallets: null, topFourShare: null })).toEqual([null, '1 pause', null, '96 transfers', null, null, null, '1 address']);
  });

  it('have a title and a sentence each, and no two the same', () => {
    expect(new Set(TRENDS.map(({ title }) => title)).size).toBe(8);
    expect(TRENDS.every(({ note }) => note.length > 20 && note.endsWith('.'))).toBe(true);
  });
});

describe('the drawing of a figure', () => {
  it('ends at the next round number above the largest value', () => {
    expect([0.3, 1, 1.01, 2.3, 26, 49, 50, 51, 730, 1_000, 99_999].map((largest) => axisTop(points(0, largest)))).toEqual([0.5, 1, 2, 2.5, 50, 50, 50, 100, 1_000, 1_000, 100_000]);
    expect([axisTop(points(0, 0)), axisTop(points(null)), axisTop([])]).toEqual([1, 1, 1]);
  });

  it('starts at zero, and has a gap where a day is not known', () => {
    expect(trendLines(points(0, 50, 100), 100)).toEqual(['M0 100L1 50L2 0']);
    expect(trendLines(points(null, 50, 25, null, null, 75, null), 100)).toEqual(['M1 50L2 75', 'M5 25L5 25']);
    expect(trendLines(points(null, null), 100)).toEqual([]);
  });

  it('has a column for each day with a count, and none for a day without one', () => {
    expect(trendColumns(points(0, 1, null, 2), 2)).toEqual(['M1 100V50', 'M3 100V0']);
    expect(TRENDS.filter(({ columns }) => columns).map(({ key }) => key)).toEqual(['gaps']);
  });

  it('is summed up by its latest known day, its average and its two ends', () => {
    expect(trendSummary(points(4, null, 1, 7, 7, null))).toEqual({
      latest: { date: '2026-12-05', value: 7 }, average: 4.75, lowest: { date: '2026-12-03', value: 1 }, highest: { date: '2026-12-04', value: 7 },
    });
    expect(trendSummary(points(null))).toBeNull();
  });
});
