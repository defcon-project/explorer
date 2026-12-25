import { highestDay, payoutDays } from '../../client/src/pages/masternodes/payoutHistoryModel';

const at = (iso: string) => Date.parse(iso) / 1000;
const FROM = at('2026-12-18T15:00:00Z');
const TO = at('2026-12-25T15:00:00Z');

describe('the days of a payout history', () => {
  it('has every UTC day of the period, also those without a payout, and adds up each day exactly', () => {
    const days = payoutDays([
      { time: at('2026-12-25T00:00:00Z'), amountSat: '500000000000' },
      { time: at('2026-12-24T23:59:59Z'), amountSat: '9007199254740993' },
      { time: at('2026-12-24T00:00:00Z'), amountSat: '1' },
      { time: at('2026-12-18T15:00:00Z'), amountSat: '1000000000000' },
    ], FROM, TO);

    expect(days.map((day) => day.date)).toEqual(['18', '19', '20', '21', '22', '23', '24', '25'].map((day) => `2026-12-${day}`));
    expect(days.map((day) => [day.count, day.amountSat])).toEqual([
      [1, 1_000_000_000_000n], [0, 0n], [0, 0n], [0, 0n], [0, 0n], [0, 0n], [2, 9_007_199_254_740_994n], [1, 500_000_000_000n],
    ]);
  });

  it('leaves out what is not of the period', () => {
    expect(payoutDays([{ time: at('2026-12-26T00:00:00Z'), amountSat: '5' }], FROM, TO).every((day) => day.count === 0)).toBe(true);
  });

  it('finds the highest day, the latest of equal ones, and none without a payout', () => {
    const days = payoutDays([
      { time: at('2026-12-19T01:00:00Z'), amountSat: '7' }, { time: at('2026-12-21T01:00:00Z'), amountSat: '7' }, { time: at('2026-12-22T01:00:00Z'), amountSat: '3' },
    ], FROM, TO);
    expect(highestDay(days)?.date).toBe('2026-12-21');
    expect(highestDay(payoutDays([], FROM, TO))).toBeNull();
  });
});
