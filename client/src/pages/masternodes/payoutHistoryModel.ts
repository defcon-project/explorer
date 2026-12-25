import type { MasternodePayoutContract } from '@defcon/shared';

const DAY_SECONDS = 86_400;

/** What one UTC day paid; a day without a payout has none. */
export interface PayoutDay {
  /** "2026-12-24" */
  date: string;
  count: number;
  amountSat: bigint;
}

/** Every UTC day from that of `from` to that of `to` (Unix seconds), oldest first. */
export function payoutDays(payouts: readonly Pick<MasternodePayoutContract, 'time' | 'amountSat'>[], from: number, to: number): PayoutDay[] {
  const days = new Map<number, PayoutDay>();
  for (let day = Math.floor(from / DAY_SECONDS); day <= Math.floor(to / DAY_SECONDS); day += 1) {
    days.set(day, { date: new Date(day * DAY_SECONDS * 1000).toISOString().slice(0, 10), count: 0, amountSat: BigInt(0) });
  }
  for (const { time, amountSat } of payouts) {
    const day = days.get(Math.floor(time / DAY_SECONDS));
    if (!day) continue;
    day.count += 1;
    day.amountSat += BigInt(amountSat);
  }
  return [...days.values()];
}

/** The day with the largest sum, the latest of equal ones; null when no day has a payout. */
export function highestDay(days: readonly PayoutDay[]): PayoutDay | null {
  return days.reduce<PayoutDay | null>((best, day) => (day.count > 0 && (!best || day.amountSat >= best.amountSat) ? day : best), null);
}
