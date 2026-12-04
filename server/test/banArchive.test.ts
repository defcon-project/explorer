import { describe, expect, it } from 'vitest';
import type { HistoricalBanEvent } from '../src/domain/pose/banAnalytics';
import {
  BAN_ARCHIVE_COLUMNS,
  banArchiveCsv,
  banArchiveEra,
  banArchiveJson,
  buildBanArchiveEvents,
  sha256Hex,
  summarizeBanArchive,
  toBanArchiveRow,
  type BanArchiveMeta,
} from '../src/domain/pose/banArchive';

const T0 = Date.parse('2026-11-01T10:00:00.000Z');

function event(overrides: Partial<HistoricalBanEvent> = {}): HistoricalBanEvent {
  return {
    nodeId: 'node-a', service: '198.51.100.1:8192', previousStatus: 'POSE_BAN_HEIGHT', currentStatus: 'POSE_BANNED',
    at: T0, dedupeId: 'protx-a', proTxHash: 'protx-a', ip: '198.51.100.1', countryCode: 'DE', countryName: 'Germany',
    operatorPubkey: 'op-a', payoutAddress: 'Dabc', provider: 'Contabo', providerSource: 'auto', providerTagCidr: null,
    providerTagSource: null, providerConfidence: 90, asn: 51167, asnOrg: 'Contabo GmbH', poseBanHeight: 150000,
    detectedHeight: 150002, recoveredAt: null, recoveredHeight: null, recoveryTransition: null, eventStatus: 'banned',
    ...overrides,
  };
}

function meta(overrides: Partial<BanArchiveMeta> = {}): BanArchiveMeta {
  return {
    cutoffHeight: 187200, cutoffBlockHash: 'a'.repeat(64), cutoffAt: '2026-12-14T13:00:00.000Z',
    frozenAt: '2026-12-14T13:40:00.000Z', waveWindowMinutes: 30, waveMinNodes: 3, eras: [], ...overrides,
  };
}

describe('PoSe ban archive', () => {
  it('assigns the era from the ban block, not from when deftrack saw it', () => {
    expect(banArchiveEra(144887)).toBe('pre-q60');
    expect(banArchiveEra(144888)).toBe('q60');
    expect(banArchiveEra(187199)).toBe('q60');
    expect(banArchiveEra(null)).toBe('unknown');
    expect(toBanArchiveRow(event({ poseBanHeight: 144887, detectedHeight: 145000 })).era).toBe('pre-q60');
  });

  it('keeps one row per distinct ban in a fixed order whatever order the events came in', () => {
    const a = event({ at: T0 + 2000 });
    const duplicateOfA = event({ at: T0 + 1000 });
    const b = event({ nodeId: 'node-b', dedupeId: 'protx-b', proTxHash: 'protx-b', at: T0 + 2000, poseBanHeight: 150001 });
    const c = event({ nodeId: 'node-c', dedupeId: 'protx-c', proTxHash: 'protx-c', at: T0 });
    const forward = buildBanArchiveEvents([a, duplicateOfA, b, c]).map(toBanArchiveRow);
    const backward = buildBanArchiveEvents([c, b, duplicateOfA, a]).map(toBanArchiveRow);
    expect(forward.map((row) => row.proTxHash)).toEqual(['protx-c', 'protx-a', 'protx-b']);
    expect(banArchiveCsv(backward)).toBe(banArchiveCsv(forward));
  });

  it('writes RFC 4180 CSV and keeps formula-like text from running in a spreadsheet', () => {
    const row = toBanArchiveRow(event({ provider: 'Example, "Hosting"\nLtd', operatorPubkey: '=HYPERLINK("x")', service: '-1+1', recoveredAt: T0 + 60_000, recoveredHeight: 150010, eventStatus: 'recovered' }));
    const csv = banArchiveCsv([row]);
    const [header, line, end] = csv.split('\r\n');
    expect(header.split(',')).toHaveLength(BAN_ARCHIVE_COLUMNS.length);
    expect(header.startsWith('era,detected_at,pose_ban_height,detected_height,confirmed_transition,')).toBe(true);
    expect(line).toContain('"Example, ""Hosting""\nLtd"');
    expect(line).toContain(`"'=HYPERLINK(""x"")"`);
    expect(line).toContain(",'-1+1,");
    expect(line).toContain(',2026-11-01T10:01:00.000Z,150010,');
    expect(line.startsWith('q60,2026-11-01T10:00:00.000Z,150000,150002,true,POSE_BAN_HEIGHT,POSE_BANNED,recovered,')).toBe(true);
    expect(end).toBe('');
  });

  it('leaves unknown values empty instead of inventing them', () => {
    const row = toBanArchiveRow(event({ poseBanHeight: null, previousStatus: 'ENABLED', proTxHash: null, ip: '', countryCode: 'UNK', provider: null }));
    expect(row).toMatchObject({ era: 'unknown', poseBanHeight: null, proTxHash: null, ip: null, countryCode: null, provider: null });
    expect(Object.keys(row)).not.toContain('asn');
    expect(banArchiveCsv([row]).split('\r\n')[1].startsWith('unknown,2026-11-01T10:00:00.000Z,,150002,true,ENABLED,')).toBe(true);
  });

  it('gives the same bytes and hash for rows read back from storage in another key order', () => {
    const rows = [toBanArchiveRow(event())];
    const reordered = rows.map((row) => Object.fromEntries(Object.entries(row).reverse()));
    const eras = summarizeBanArchive([event()], 187200);
    const stored = eras.map((era) => Object.fromEntries(Object.entries(era).reverse())) as typeof eras;
    expect(sha256Hex(banArchiveCsv(reordered))).toBe(sha256Hex(banArchiveCsv(rows)));
    expect(banArchiveJson(meta({ eras: stored }), reordered)).toBe(banArchiveJson(meta({ eras }), rows));
    const json = JSON.parse(banArchiveJson(meta({ eras }), rows));
    expect(json).toMatchObject({ schemaVersion: 1, cutoffHeight: 187200, rows: [{ era: 'q60', poseBanHeight: 150000 }] });
    expect(Object.keys(json.rows[0])).toEqual([...BAN_ARCHIVE_COLUMNS]);
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('summarizes each era with the page default wave grouping', () => {
    const wave = [0, 1, 2].map((index) => event({
      nodeId: `wave-${index}`, dedupeId: `protx-w${index}`, proTxHash: `protx-w${index}`, ip: `198.51.100.${10 + index}`,
      at: T0 + index * 60_000, poseBanHeight: 150000 + index,
    }));
    const isolated = event({ nodeId: 'iso', dedupeId: 'protx-iso', proTxHash: 'protx-iso', at: T0 + 5 * 3_600_000, poseBanHeight: 150200 });
    const seenAlreadyBanned = event({ nodeId: 'seen', dedupeId: 'protx-seen', proTxHash: 'protx-seen', previousStatus: 'UNKNOWN', poseBanHeight: 150300, at: T0 + 6 * 3_600_000 });
    const preQ60 = event({ nodeId: 'old', dedupeId: 'protx-old', proTxHash: 'protx-old', poseBanHeight: 144000, at: T0 - 86_400_000 });
    const [pre, q60, unknown] = summarizeBanArchive([...wave, isolated, seenAlreadyBanned, preQ60], 187200);
    expect(q60).toEqual({
      era: 'q60', fromHeight: 144888, toHeight: 187199, events: 5, confirmedEvents: 4, uniqueNodes: 4, waves: 1, largestWave: 3,
      firstAt: '2026-11-01T10:00:00.000Z', lastAt: '2026-11-01T16:00:00.000Z',
    });
    expect(pre).toMatchObject({ era: 'pre-q60', fromHeight: null, toHeight: 144887, events: 1, confirmedEvents: 1, waves: 0 });
    expect(unknown).toMatchObject({ era: 'unknown', events: 0, firstAt: null, lastAt: null });
  });
});
