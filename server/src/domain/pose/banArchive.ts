import { createHash } from 'node:crypto';
import {
  banEventIdentity,
  buildBanWaves,
  deduplicateBanEvents,
  isConfirmedBanTransition,
  Q60_ACTIVATION_HEIGHT,
  type HistoricalBanEvent,
} from './banAnalytics';
import { mapBanWaveNode } from './banPresentation';

export const BAN_ARCHIVE_SCHEMA_VERSION = 1;
/** The page's default wave grouping, so the archive summary matches what the page showed. */
export const BAN_ARCHIVE_WAVE_WINDOW_MINUTES = 30;
export const BAN_ARCHIVE_WAVE_MIN_NODES = 3;

export type BanArchiveEra = 'pre-q60' | 'q60' | 'unknown';

/**
 * Column order of the CSV and key order of each JSON row. Changing it changes the hashes. Only what
 * the stored event holds: the page adds ASN and live details from the current node list, which an
 * archive must not freeze as if it were part of the event.
 */
export const BAN_ARCHIVE_COLUMNS = [
  'era',
  'detectedAt',
  'poseBanHeight',
  'detectedHeight',
  'confirmedTransition',
  'previousStatus',
  'currentStatus',
  'eventStatus',
  'recoveredAt',
  'recoveredHeight',
  'proTxHash',
  'nodeId',
  'service',
  'ip',
  'countryCode',
  'provider',
  'operatorPubkey',
  'payoutAddress',
] as const;

export type BanArchiveColumn = (typeof BAN_ARCHIVE_COLUMNS)[number];
export type BanArchiveRow = Record<BanArchiveColumn, string | number | boolean | null>;

const CSV_HEADER = BAN_ARCHIVE_COLUMNS.map((column) => column.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`));
/** Free-text columns that come from outside data and could start like a spreadsheet formula. */
const TEXT_COLUMNS = new Set<BanArchiveColumn>([
  'previousStatus', 'currentStatus', 'eventStatus', 'proTxHash', 'nodeId', 'service', 'ip',
  'countryCode', 'provider', 'operatorPubkey', 'payoutAddress',
]);

export type BanArchiveEraSummary = {
  era: BanArchiveEra;
  fromHeight: number | null;
  toHeight: number | null;
  events: number;
  confirmedEvents: number;
  uniqueNodes: number;
  waves: number;
  largestWave: number;
  firstAt: string | null;
  lastAt: string | null;
};

export type BanArchiveMeta = {
  cutoffHeight: number;
  cutoffBlockHash: string;
  cutoffAt: string;
  frozenAt: string;
  waveWindowMinutes: number;
  waveMinNodes: number;
  eras: BanArchiveEraSummary[];
};

/** The ban block decides the era; a ban without a known block stays unknown. */
export function banArchiveEra(poseBanHeight: number | null): BanArchiveEra {
  if (poseBanHeight == null) return 'unknown';
  return poseBanHeight >= Q60_ACTIVATION_HEIGHT ? 'q60' : 'pre-q60';
}

function optional(value: string | null | undefined): string | null {
  return value ? value : null;
}

function iso(ms: number | null): string | null {
  return ms == null || !Number.isFinite(ms) ? null : new Date(ms).toISOString();
}

export function toBanArchiveRow(event: HistoricalBanEvent): BanArchiveRow {
  return {
    era: banArchiveEra(event.poseBanHeight),
    detectedAt: iso(event.at),
    poseBanHeight: event.poseBanHeight,
    detectedHeight: event.detectedHeight,
    confirmedTransition: isConfirmedBanTransition(event),
    previousStatus: event.previousStatus,
    currentStatus: optional(event.currentStatus),
    eventStatus: event.eventStatus,
    recoveredAt: iso(event.recoveredAt),
    recoveredHeight: event.recoveredHeight,
    proTxHash: optional(event.proTxHash),
    nodeId: event.nodeId,
    service: event.service,
    ip: optional(event.ip),
    countryCode: event.countryCode && event.countryCode !== 'UNK' ? event.countryCode : null,
    provider: optional(event.provider),
    operatorPubkey: optional(event.operatorPubkey),
    payoutAddress: optional(event.payoutAddress),
  };
}

function compareEvents(a: HistoricalBanEvent, b: HistoricalBanEvent): number {
  return a.at - b.at
    || banEventIdentity(a).localeCompare(banEventIdentity(b))
    || (a.poseBanHeight ?? -1) - (b.poseBanHeight ?? -1)
    || a.previousStatus.localeCompare(b.previousStatus);
}

/** One row per distinct ban, in a fixed order, so the same events always give the same files. */
export function buildBanArchiveEvents(events: HistoricalBanEvent[]): HistoricalBanEvent[] {
  return deduplicateBanEvents(events).sort(compareEvents);
}

export function summarizeBanArchive(events: HistoricalBanEvent[], cutoffHeight: number): BanArchiveEraSummary[] {
  const bounds: Record<BanArchiveEra, { fromHeight: number | null; toHeight: number | null }> = {
    'pre-q60': { fromHeight: null, toHeight: Q60_ACTIVATION_HEIGHT - 1 },
    q60: { fromHeight: Q60_ACTIVATION_HEIGHT, toHeight: cutoffHeight - 1 },
    unknown: { fromHeight: null, toHeight: null },
  };
  return (['pre-q60', 'q60', 'unknown'] as const).map((era) => {
    const inEra = events.filter((event) => banArchiveEra(event.poseBanHeight) === era);
    const confirmed = inEra.filter(isConfirmedBanTransition);
    const waves = buildBanWaves(confirmed, {
      windowSeconds: BAN_ARCHIVE_WAVE_WINDOW_MINUTES * 60,
      minNodes: BAN_ARCHIVE_WAVE_MIN_NODES,
      toWaveNode: (event) => mapBanWaveNode(event),
    });
    const times = inEra.map((event) => event.at).filter(Number.isFinite);
    const first = times.reduce((min, at) => Math.min(min, at), Infinity);
    const last = times.reduce((max, at) => Math.max(max, at), -Infinity);
    return {
      era,
      ...bounds[era],
      events: inEra.length,
      confirmedEvents: confirmed.length,
      uniqueNodes: new Set(confirmed.map(banEventIdentity)).size,
      waves: waves.length,
      largestWave: waves.reduce((max, wave) => Math.max(max, wave.totalNodes), 0),
      firstAt: times.length ? iso(first) : null,
      lastAt: times.length ? iso(last) : null,
    };
  });
}

function rowValue(row: Record<string, unknown>, column: BanArchiveColumn): string | number | boolean | null {
  const value = row[column];
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : null;
}

function csvCell(column: BanArchiveColumn, value: string | number | boolean | null): string {
  if (value == null) return '';
  let text = String(value);
  // A spreadsheet would run a cell that starts like a formula; a leading quote keeps it as text.
  if (TEXT_COLUMNS.has(column) && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function banArchiveCsv(rows: Array<Record<string, unknown>>): string {
  const lines = [CSV_HEADER.join(',')];
  for (const row of rows) {
    lines.push(BAN_ARCHIVE_COLUMNS.map((column) => csvCell(column, rowValue(row, column))).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function banArchiveJson(meta: BanArchiveMeta, rows: Array<Record<string, unknown>>): string {
  return `${JSON.stringify({
    name: 'deftrack PoSe ban events before v23.1',
    schemaVersion: BAN_ARCHIVE_SCHEMA_VERSION,
    note: 'Ban events deftrack still held when v23.1 activated. Older events had already been removed by the 90-day retention. The era follows the on-chain ban block.',
    cutoffHeight: meta.cutoffHeight,
    cutoffBlockHash: meta.cutoffBlockHash,
    cutoffAt: meta.cutoffAt,
    frozenAt: meta.frozenAt,
    waveWindowMinutes: meta.waveWindowMinutes,
    waveMinNodes: meta.waveMinNodes,
    // Stored summaries come back from MongoDB; fix their key order so the hash does not depend on it.
    eras: meta.eras.map((era) => ({
      era: era.era, fromHeight: era.fromHeight, toHeight: era.toHeight, events: era.events,
      confirmedEvents: era.confirmedEvents, uniqueNodes: era.uniqueNodes, waves: era.waves,
      largestWave: era.largestWave, firstAt: era.firstAt, lastAt: era.lastAt,
    })),
    columns: BAN_ARCHIVE_COLUMNS,
    rows: rows.map((row) => Object.fromEntries(BAN_ARCHIVE_COLUMNS.map((column) => [column, rowValue(row, column)]))),
  })}\n`;
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
