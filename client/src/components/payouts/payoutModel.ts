import { expectedBlockTimeMs } from '@defcon/shared';
import type { PaymentEntryView, PaymentQueueView } from '../../types/api';

/**
 * When a masternode is paid next, and how to say it in the visitor's own time.
 *
 * The block is certain as long as the masternode list does not change: Core pays in a fixed order.
 * The clock is not, because blocks do not come evenly. Measured on 6 000 blocks (2026-12-13 to
 * 12-23), the window below held the real time in 98 of 100 cases for the next block and in 93 for a
 * whole round ahead.
 */

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** How long after its block a payment still counts as just received. */
const JUST_PAID_MS = 10 * MINUTE_MS;
/** Closer than this the minute is shown; farther away the time is rounded to five minutes. */
const NEAR_MS = 15 * MINUTE_MS;

export type Payout =
  | {
      kind: 'queued';
      height: number;
      /** 1: the next block pays it. Also its place in line. */
      blocksAway: number;
      expectedMs: number;
      earliestMs: number;
      latestMs: number;
      justPaid: boolean;
    }
  | { kind: 'banned' | 'suspended' | 'unknown' };

export type QueuedPayout = Extract<Payout, { kind: 'queued' }>;

/** The newest block the page knows of, and its time when it knows that too. */
export interface KnownBlock {
  height: number;
  time: number | null;
}

/** An entry whose block has come since the order was read: `dueHeight` was its block, and its next one is not known. */
export type PageEntry = PaymentEntryView & { dueHeight?: number };

/** The payment order brought up to the newest block the page knows. */
export interface PageQueue extends PaymentQueueView {
  /** How many blocks have come since the block the order was read at. */
  behind: number;
  entries: PageEntry[];
}

/**
 * The order counted from the newest block on the page. Normally both are the same block. When the
 * node could not be asked for a while, the order is older: the blocks it names still hold if the
 * list has not changed, only they are nearer now. A node whose block has come has no known place
 * until the order is read again.
 */
export function upToBlock(queue: PaymentQueueView, newest: KnownBlock | null): PageQueue {
  const behind = newest ? Math.max(0, newest.height - queue.height) : 0;
  if (!newest || behind === 0) return { ...queue, behind: 0 };
  return {
    ...queue,
    behind,
    height: newest.height,
    blockTime: newest.time ?? queue.blockTime + behind * queue.secondsPerBlock,
    entries: queue.entries.map((entry) => (
      entry.nextHeight != null && entry.nextHeight <= newest.height ? { ...entry, nextHeight: null, dueHeight: entry.nextHeight } : entry
    )),
  };
}

/**
 * Whether the order is too old to say what the coming block does. One block of difference is the
 * moment between a block's arrival and the new order.
 */
export function isOutdated(queue: Pick<PageQueue, 'behind'>): boolean {
  return queue.behind > 1;
}

/** The visitor's zone and language by default; both can be given, for UTC and for tests. */
export interface ClockOptions {
  timeZone?: string;
  locale?: string;
}

export function paymentEntry(queue: PaymentQueueView | undefined, proTxHash: string | null | undefined): PaymentEntryView | undefined {
  const wanted = proTxHash?.toLowerCase();
  return wanted ? queue?.entries.find((entry) => entry.proTxHash === wanted) : undefined;
}

export function payoutOfEntry(queue: PaymentQueueView, entry: PaymentEntryView, nowMs: number): Payout {
  if (entry.state !== 'queued' || entry.nextHeight == null) {
    return { kind: entry.state === 'queued' ? 'unknown' : entry.state };
  }
  const blocksAway = Math.max(1, entry.nextHeight - queue.height);
  const expectedMs = expectedBlockTimeMs(queue, entry.nextHeight, nowMs);
  // The uncertainty grows with the distance, but not without end: the chain keeps its pace.
  const earlyMs = Math.min(20, 2 + 4 * Math.sqrt(blocksAway)) * MINUTE_MS;
  const lateMs = Math.min(30, 5 + 4 * Math.sqrt(blocksAway)) * MINUTE_MS;
  return {
    kind: 'queued',
    height: entry.nextHeight,
    blocksAway,
    expectedMs,
    earliestMs: Math.max(nowMs, expectedMs - earlyMs),
    latestMs: expectedMs + lateMs,
    justPaid: Boolean(entry.lastPaidHeight) && queue.height - entry.lastPaidHeight! <= 1
      && entry.lastPaidAt != null && nowMs - entry.lastPaidAt * 1000 < JUST_PAID_MS,
  };
}

export function payoutOf(queue: PaymentQueueView | undefined, proTxHash: string | null | undefined, nowMs: number): Payout {
  const entry = paymentEntry(queue, proTxHash);
  return queue && entry ? payoutOfEntry(queue, entry, nowMs) : { kind: 'unknown' };
}

export interface QueueSlot {
  height: number;
  proTxHash: string;
  mine: boolean;
}

/** The next `count` blocks with the masternode each one pays; `favorites` are lower-case proTxHashes. */
export function queueSlots(queue: PaymentQueueView | undefined, favorites: ReadonlySet<string>, count: number): QueueSlot[] {
  return (queue?.entries ?? [])
    .flatMap(({ nextHeight, proTxHash }) => (nextHeight == null ? [] : [{ height: nextHeight, proTxHash, mine: favorites.has(proTxHash) }]))
    .sort((a, b) => a.height - b.height)
    .slice(0, count);
}

// Building a formatter is slow, and a table asks for the same few over and over.
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(kind: 'clock' | 'day' | 'date', { timeZone, locale }: ClockOptions): Intl.DateTimeFormat {
  const key = `${kind}|${timeZone ?? ''}|${locale ?? ''}`;
  let found = formatters.get(key);
  if (!found) {
    if (kind === 'clock') {
      const twelveHour = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hour12 === true;
      found = new Intl.DateTimeFormat(locale, {
        timeZone, numberingSystem: 'latn', minute: '2-digit',
        ...(twelveHour ? { hour: 'numeric', hour12: true } : { hour: '2-digit', hourCycle: 'h23' }),
      });
    } else if (kind === 'day') {
      found = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' });
    } else {
      found = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' });
    }
    formatters.set(key, found);
  }
  return found;
}

/** "14:32", or "2:32 PM" for a visitor whose browser uses the 12-hour clock. */
export function clockText(ms: number, options: ClockOptions = {}): string {
  return formatter('clock', options).format(ms);
}

/** The calendar day of a moment in the given zone, as a day number: a day is not always 24 hours long. */
function dayNumber(ms: number, options: ClockOptions): number {
  const parts = Object.fromEntries(formatter('day', options).formatToParts(ms).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day) / DAY_MS;
}

/** "Today", "Tomorrow", "Yesterday", else "Fri, Dec 25", by the visitor's calendar. */
export function dayText(ms: number, nowMs: number, options: ClockOptions = {}): string {
  const days = dayNumber(ms, options) - dayNumber(nowMs, options);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  return formatter('date', options).format(ms);
}

/** "Today 14:32". */
export function dayAndClock(ms: number, nowMs: number, options: ClockOptions = {}): string {
  return `${dayText(ms, nowMs, options)} ${clockText(ms, options)}`;
}

/** The expected time without more precision than it has: to five minutes, or to the minute when it is near. */
export function roundedExpected(expectedMs: number, nowMs: number): number {
  const step = expectedMs - nowMs < NEAR_MS ? MINUTE_MS : 5 * MINUTE_MS;
  return Math.round(expectedMs / step) * step;
}

/** "14:10 – 15:05"; across midnight "today 23:40 – tomorrow 00:20". */
export function windowText(fromMs: number, toMs: number, nowMs: number, options: ClockOptions = {}): string {
  const step = 5 * MINUTE_MS;
  const from = Math.floor(fromMs / step) * step;
  const to = Math.ceil(toMs / step) * step;
  if (dayNumber(from, options) === dayNumber(to, options)) return `${clockText(from, options)} – ${clockText(to, options)}`;
  const named = (ms: number) => dayAndClock(ms, nowMs, options).replace(/^(Today|Tomorrow|Yesterday)/, (day) => day.toLowerCase());
  return `${named(from)} – ${named(to)}`;
}

/** "2 h 10 min"; under a minute, or late, "any moment". */
export function aheadText(ms: number): string {
  if (ms < MINUTE_MS) return 'any moment';
  const minutes = Math.round(ms / MINUTE_MS);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** "Europe/Budapest", "America/New York". */
export function zoneName(timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  return timeZone.replace(/_/g, ' ');
}
