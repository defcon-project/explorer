import type { MasternodeHistoryContract } from '@defcon/shared';
import type { MasternodeNodeEventView } from '../../types/api';
import { truncateHash } from '../../utils/formatters';
import { addressPath } from '../../utils/routes';

/** One thing an event set or named, with the page it has. */
export interface TimelineDetail {
  label: string;
  text: string;
  href?: string;
  /** The whole address or key behind a shortened `text`. */
  full?: string;
}

export interface TimelineEntry {
  key: string;
  /** Milliseconds; null when the time is not known. */
  timeMs: number | null;
  title: string;
  /** The block it happened in; null for what only the explorer recorded. */
  height: number | null;
  /** The transaction that did it; null for what no transaction did. */
  txid: string | null;
  details: TimelineDetail[];
  /** A ban that ended: when, and in which block. */
  recovered: { timeMs: number | null; height: number | null } | null;
}

/** What an operator or an owner can set; undefined while it is not known. */
interface Settings {
  service?: string | null;
  operatorKey?: string;
  votingAddress?: string;
  payoutAddress?: string | null;
}

const short = (value: string) => truncateHash(value, 10);
const payout = (value: string | null): TimelineDetail =>
  (value ? { label: 'Payout address', text: short(value), href: addressPath(value), full: value } : { label: 'Payout address', text: 'None' });
const voting = (value: string): TimelineDetail => ({ label: 'Voting address', text: short(value), full: value });
const operatorKey = (value: string): TimelineDetail => ({ label: 'Operator key', text: short(value), full: value });
const service = (value: string | null): TimelineDetail => ({ label: 'Network address', text: value ?? 'None' });

const REASONS = { 'not-given': 'Not given', 'end-of-service': 'End of service', 'compromised-keys': 'Compromised keys', 'change-of-keys': 'Change of keys' };

/** "Payout address", "Payout address and operator key", "Payout address, voting address and operator key". */
function listed(names: string[]): string {
  const text = names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

type Special = MasternodeHistoryContract['changes'][number]['special'];

/** What a transaction did, against the settings before it, and the settings after it. */
function describeChange(special: Special, before: Settings): { title: string; details: TimelineDetail[]; after: Settings } {
  switch (special.kind) {
    case 'register':
      return {
        title: 'Registered',
        details: [service(special.service), payout(special.payoutAddress)],
        after: { service: special.service, operatorKey: special.operatorKey, votingAddress: special.votingAddress, payoutAddress: special.payoutAddress },
      };
    case 'update-service':
      return {
        title: before.service === undefined || before.service !== special.service ? 'Network address set' : 'Service update, same network address',
        details: [
          service(special.service),
          ...(special.operatorPayoutAddress ? [{ ...payout(special.operatorPayoutAddress), label: 'Operator payout address' }] : []),
        ],
        after: { ...before, service: special.service },
      };
    case 'update-registrar': {
      const { payoutAddress, votingAddress, operatorKey: key } = special;
      // A new operator key clears the network address: the new operator has to set one.
      const service = before.operatorKey === undefined ? undefined : before.operatorKey === key ? before.service : null;
      const after = { service, payoutAddress, votingAddress, operatorKey: key };
      const known = before.payoutAddress !== undefined && before.votingAddress !== undefined && before.operatorKey !== undefined;
      // The transaction names all three every time: without the ones before it, what changed is not known.
      if (!known) return { title: 'Registration update', details: [payout(payoutAddress), voting(votingAddress), operatorKey(key)], after };
      const changes = [
        ...(before.payoutAddress !== payoutAddress ? [{ name: 'payout address', detail: payout(payoutAddress) }] : []),
        ...(before.votingAddress !== votingAddress ? [{ name: 'voting address', detail: voting(votingAddress) }] : []),
        ...(before.operatorKey !== key ? [{ name: 'operator key', detail: operatorKey(key) }] : []),
      ];
      if (changes.length === 0) return { title: 'Registration update without a change', details: [], after };
      return { title: `${listed(changes.map(({ name }) => name))} changed`, details: changes.map(({ detail }) => detail), after };
    }
    case 'revoke':
      // The operator's key and the network address are cleared with it.
      return { title: 'Given up by its operator', details: [{ label: 'Reason', text: REASONS[special.reason] }], after: { ...before, service: null, operatorKey: '' } };
    default:
      return { title: 'Changed by a transaction', details: [], after: {} };
  }
}

/** Whether changes between the registration and the first kept block can be missing. */
export function hasGap({ registration, recordedFromHeight }: MasternodeHistoryContract): boolean {
  return recordedFromHeight == null || registration.height == null || registration.height < recordedFromHeight;
}

/** The registration and what the chain's transactions changed since, newest first. */
export function chainEntries(history: MasternodeHistoryContract): TimelineEntry[] {
  const { registration, changes } = history;
  const registered = registration.special ? describeChange(registration.special, {}) : { title: 'Registered', details: [], after: {} };
  // With a gap after the registration, its settings may have changed without the explorer knowing.
  let settings: Settings = hasGap(history) ? {} : registered.after;
  const entries: TimelineEntry[] = [{
    key: registration.txid, timeMs: registration.time == null ? null : registration.time * 1000, title: registered.title,
    height: registration.height, txid: registration.txid, details: registered.details, recovered: null,
  }];
  for (const change of [...changes].reverse()) {
    const { title, details, after } = describeChange(change.special, settings);
    settings = after;
    entries.push({ key: change.txid, timeMs: change.time * 1000, title, height: change.height, txid: change.txid, details, recovered: null });
  }
  return entries.reverse();
}

/** A status change, ban or recovery the explorer recorded; `title` is its wording (nodeEvents.ts). */
export function eventEntry(event: MasternodeNodeEventView, title: string, index: number): TimelineEntry {
  const time = Date.parse(event.detectedAt);
  const recoveredAt = event.recoveredAt ? Date.parse(event.recoveredAt) : NaN;
  const positive = (height: number | null | undefined) => (height != null && height > 0 ? height : null);
  return {
    key: String(event._id ?? `${event.detectedAt}-${index}`),
    timeMs: Number.isFinite(time) ? time : null,
    title,
    height: positive(event.poseBanHeight),
    txid: null,
    details: [],
    recovered: event.recoveredAt ? { timeMs: Number.isFinite(recoveredAt) ? recoveredAt : null, height: positive(event.recoveredHeight) } : null,
  };
}

/** Newest first; an entry without a time goes last. Entries of the same block keep the order they are given in. */
export function sortTimeline(entries: TimelineEntry[]): TimelineEntry[] {
  return [...entries].sort((a, b) => (b.timeMs ?? -Infinity) - (a.timeMs ?? -Infinity) || (b.height ?? 0) - (a.height ?? 0));
}
