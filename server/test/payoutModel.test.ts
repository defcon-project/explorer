import {
  aheadText,
  clockText,
  dayAndClock,
  isOutdated,
  payoutOf,
  queueSlots,
  upToBlock,
  windowText,
  zoneName,
} from '../../client/src/components/payouts/payoutModel';
import type { PaymentQueueView } from '../../client/src/types/api';

// When the visitor's masternode is paid next, in the visitor's own time. The queue is as of block
// 192 000, found at 12:00 UTC; the next blocks are expected 2.5 minutes apart.
const FOUND = Date.UTC(2026, 11, 23, 12, 0, 0);
const MINUTE = 60_000;
const hash = (i: number) => i.toString(16).padStart(64, '0');

function queueOf(overrides: Partial<PaymentQueueView> = {}): PaymentQueueView {
  return {
    height: 192_000, blockTime: FOUND / 1000, observedAt: new Date(FOUND).toISOString(), secondsPerBlock: 150, reward: 5_000, queueLength: 182,
    entries: Array.from({ length: 182 }, (_, index) => ({
      proTxHash: hash(index + 1), state: 'queued' as const, lastPaidHeight: 191_819 + index, lastPaidAt: FOUND / 1000 - (181 - index) * 150, nextHeight: 192_001 + index,
    })),
    ...overrides,
  };
}

const budapest = { timeZone: 'Europe/Budapest', locale: 'hu-HU' };
const newYork = { timeZone: 'America/New_York', locale: 'en-US' };

describe('the next payout of one masternode', () => {
  it('names the block, how far it is and when it is expected', () => {
    const payout = payoutOf(queueOf(), hash(40), FOUND);
    expect(payout).toMatchObject({ kind: 'queued', height: 192_040, blocksAway: 40, justPaid: false });
    if (payout.kind !== 'queued') throw new Error('not queued');
    expect(payout.expectedMs).toBe(FOUND + 100 * MINUTE);
    expect(payout.earliestMs).toBe(FOUND + 80 * MINUTE);
    expect(payout.latestMs).toBe(FOUND + 130 * MINUTE);
  });

  it('is surer of a near block than of a far one, and never names a time that has passed', () => {
    const spread = (i: number) => {
      const payout = payoutOf(queueOf(), hash(i), FOUND);
      if (payout.kind !== 'queued') throw new Error('not queued');
      expect(payout.earliestMs).toBeGreaterThanOrEqual(FOUND);
      return payout.latestMs - payout.earliestMs;
    };
    expect(spread(1)).toBeLessThan(spread(10));
    expect(spread(10)).toBeLessThan(spread(182));
    expect(spread(182)).toBe(50 * MINUTE);
  });

  it('moves along while the next block is late', () => {
    const late = FOUND + 20 * MINUTE;
    const next = payoutOf(queueOf(), hash(1), late);
    const third = payoutOf(queueOf(), hash(3), late);
    expect(next).toMatchObject({ blocksAway: 1, expectedMs: late });
    expect(third).toMatchObject({ blocksAway: 3, expectedMs: late + 5 * MINUTE });
  });

  it('finds the registration whatever the case of its hash, and says when a payment has just come', () => {
    const queue = queueOf({ entries: [{ proTxHash: 'ab'.repeat(32), state: 'queued', lastPaidHeight: 192_000, lastPaidAt: FOUND / 1000, nextHeight: 192_182 }] });
    expect(payoutOf(queue, 'AB'.repeat(32), FOUND + MINUTE)).toMatchObject({ kind: 'queued', justPaid: true });
    // Two blocks later it is an ordinary wait again.
    expect(payoutOf({ ...queue, height: 192_002 }, 'ab'.repeat(32), FOUND + 5 * MINUTE)).toMatchObject({ justPaid: false });
    // An old list does not make an old payment new.
    expect(payoutOf(queue, 'ab'.repeat(32), FOUND + 60 * MINUTE)).toMatchObject({ justPaid: false });
  });

  it('gives no time to a node that is not in line', () => {
    const entry = (state: 'banned' | 'suspended' | 'unknown') =>
      queueOf({ entries: [{ proTxHash: hash(1), state, lastPaidHeight: 191_000, lastPaidAt: null, nextHeight: null }] });
    expect(payoutOf(entry('banned'), hash(1), FOUND)).toEqual({ kind: 'banned' });
    expect(payoutOf(entry('suspended'), hash(1), FOUND)).toEqual({ kind: 'suspended' });
    expect(payoutOf(entry('unknown'), hash(1), FOUND)).toEqual({ kind: 'unknown' });
    expect(payoutOf(queueOf(), hash(999), FOUND)).toEqual({ kind: 'unknown' });
    expect(payoutOf(undefined, hash(1), FOUND)).toEqual({ kind: 'unknown' });
  });
});

describe('an order that is older than the newest block on the page', () => {
  it('stays as it is while the page knows no newer block', () => {
    for (const newest of [null, { height: 192_000, time: FOUND / 1000 }, { height: 191_998, time: null }]) {
      const queue = upToBlock(queueOf(), newest);
      expect(queue).toEqual({ ...queueOf(), behind: 0 });
      expect(isOutdated(queue)).toBe(false);
    }
  });

  it('counts from the newest block, and knows no place for a node whose block has come', () => {
    const now = FOUND + 9 * MINUTE;
    const queue = upToBlock(queueOf(), { height: 192_003, time: (FOUND + 8 * MINUTE) / 1000 });

    expect(queue).toMatchObject({ height: 192_003, behind: 3, blockTime: (FOUND + 8 * MINUTE) / 1000 });
    expect(isOutdated(queue)).toBe(true);
    // The block of the fortieth in line is the same one, 37 blocks away by now.
    expect(payoutOf(queue, hash(40), now)).toMatchObject({ kind: 'queued', height: 192_040, blocksAway: 37, expectedMs: FOUND + (8 + 37 * 2.5) * MINUTE });
    for (const passed of [1, 2, 3]) {
      expect(payoutOf(queue, hash(passed), now)).toEqual({ kind: 'unknown' });
      expect(queue.entries[passed - 1]).toMatchObject({ nextHeight: null, dueHeight: 192_000 + passed });
    }
    expect(queueSlots(queue, new Set(), 2).map((slot) => slot.height)).toEqual([192_004, 192_005]);
  });

  it('is not called outdated in the moment between a new block and the new order', () => {
    const queue = upToBlock(queueOf(), { height: 192_001, time: FOUND / 1000 + 150 });
    expect(isOutdated(queue)).toBe(false);
    expect(payoutOf(queue, hash(1), FOUND + 3 * MINUTE)).toEqual({ kind: 'unknown' });
    expect(payoutOf(queue, hash(2), FOUND + 3 * MINUTE)).toMatchObject({ kind: 'queued', blocksAway: 1 });
  });

  it('says of no payment that it has just come once more blocks have passed', () => {
    const paid = { proTxHash: hash(1), state: 'queued' as const, lastPaidHeight: 192_000, lastPaidAt: FOUND / 1000, nextHeight: 192_182 };
    const justPaid = (height: number) => payoutOf(upToBlock(queueOf({ entries: [paid] }), { height, time: null }), hash(1), FOUND + 6 * MINUTE);
    expect(justPaid(192_001)).toMatchObject({ justPaid: true });
    expect(justPaid(192_002)).toMatchObject({ justPaid: false });
  });

  it('takes the blocks in between at their normal pace when the time of the newest one is not known', () => {
    expect(upToBlock(queueOf(), { height: 192_004, time: null }).blockTime).toBe(FOUND / 1000 + 600);
  });
});

describe('times as the visitor reads them', () => {
  it('shows the same moment in each visitor\'s own zone and hour style', () => {
    const at = Date.UTC(2026, 11, 23, 13, 32);
    expect(clockText(at, budapest)).toBe('14:32');
    expect(clockText(at, newYork).replace(/\s/g, ' ')).toBe('8:32 AM');
  });

  it('names the day by the visitor\'s calendar, not by UTC', () => {
    const now = Date.UTC(2026, 11, 23, 21, 0); // 22:00 in Budapest, 16:00 in New York
    const later = Date.UTC(2026, 11, 23, 23, 30); // 00:30 in Budapest, 18:30 in New York
    expect(dayAndClock(later, now, budapest)).toBe('Tomorrow 00:30');
    expect(dayAndClock(later, now, newYork).replace(/\s/g, ' ')).toBe('Today 6:30 PM');
    expect(dayAndClock(Date.UTC(2026, 11, 25, 10, 0), now, budapest)).toBe('Fri, Dec 25 11:00');
  });

  it('gets the day right on the short and the long day of the clock change', () => {
    // 2027-03-28 has 23 hours in Budapest, 2026-10-25 has 25.
    expect(dayAndClock(Date.UTC(2027, 2, 28, 21, 30), Date.UTC(2027, 2, 27, 22, 30), budapest)).toBe('Tomorrow 23:30');
    expect(dayAndClock(Date.UTC(2026, 9, 25, 22, 30), Date.UTC(2026, 9, 24, 22, 30), budapest)).toBe('Today 23:30');
  });

  it('writes the window with the day only where it changes', () => {
    const now = Date.UTC(2026, 11, 23, 12, 0);
    const at = (h: number, m: number) => Date.UTC(2026, 11, 23, h, m);
    expect(windowText(at(13, 12), at(14, 1), now, budapest)).toBe('14:10 – 15:05');
    expect(windowText(at(22, 40), at(23, 20), now, budapest)).toBe('today 23:40 – tomorrow 00:20');
  });

  it('names the zone the way people write it', () => {
    expect(zoneName('America/New_York')).toBe('America/New York');
    expect(zoneName('UTC')).toBe('UTC');
  });

  it.each([
    [-5 * MINUTE, 'any moment'],
    [40_000, 'any moment'],
    [2.5 * MINUTE, '3 min'],
    [59.4 * MINUTE, '59 min'],
    [59.8 * MINUTE, '1 h'],
    [130 * MINUTE, '2 h 10 min'],
    [26 * 60 * MINUTE, '26 h'],
  ])('counts down in whole minutes: %d ms is "%s"', (ms, text) => {
    expect(aheadText(ms)).toBe(text);
  });
});

describe('the next blocks of the queue', () => {
  it('lists them in order, with the visitor\'s own nodes marked', () => {
    const queue = queueOf();
    // The order of the answer does not matter.
    const slots = queueSlots({ ...queue, entries: [...queue.entries].reverse() }, new Set([hash(3)]), 5);
    expect(slots.map((slot) => slot.height)).toEqual([192_001, 192_002, 192_003, 192_004, 192_005]);
    expect(slots.map((slot) => slot.mine)).toEqual([false, false, true, false, false]);
  });

  it('is empty while the order is not known', () => {
    expect(queueSlots(undefined, new Set(), 20)).toEqual([]);
    expect(queueSlots(queueOf({ queueLength: null, entries: [{ proTxHash: hash(1), state: 'unknown', lastPaidHeight: 5, lastPaidAt: 5, nextHeight: null }] }), new Set(), 20)).toEqual([]);
  });
});
