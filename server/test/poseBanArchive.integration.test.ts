import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { poseBanArchiveSchema } from '@defcon/shared/dist/contracts';
import { MasternodeEvent } from '../src/models/MasternodeEvent';
import { BEFORE_V231_ARCHIVE_KEY, PoseBanArchive, PoseBanArchiveRow } from '../src/models/PoseBanArchive';
import { resolvePoseEra } from '../src/services/poseEra.service';
import { PoseBanArchiveService } from '../src/services/poseBanArchive.service';
import { sha256Hex } from '../src/domain/pose/banArchive';

vi.mock('../src/services/poseEra.service', () => ({ resolvePoseEra: vi.fn() }));

const HASH = 'f'.repeat(64);
const ACTIVATED_AT = new Date('2026-12-14T13:00:00.000Z');
const minutes = (n: number) => new Date(ACTIVATED_AT.getTime() + n * 60_000);

function era(tipHeight: number) {
  vi.mocked(resolvePoseEra).mockResolvedValue({
    status: 'active', v231Height: 187200, tipHeight, activatedAt: ACTIVATED_AT, activationHash: HASH,
  });
}

function ban(nodeId: string, poseBanHeight: number | null, detectedAt: Date, extra: Record<string, unknown> = {}) {
  return {
    nodeId, proTxHash: `protx-${nodeId}`, service: '198.51.100.7:8192', previousStatus: poseBanHeight == null ? 'ENABLED' : 'POSE_BAN_HEIGHT',
    currentStatus: 'POSE_BANNED', eventType: 'ban', eventStatus: 'banned', poseBanHeight, detectedAt, ip: '198.51.100.7', ...extra,
  };
}

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const uri = process.env.TEST_POSE_MONGO_URI;
describe.skipIf(!uri)('PoSe ban archive freeze with disposable MongoDB', () => {
  beforeAll(async () => {
    if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(uri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database: other suites clear their collections and may run at the same time.
    await mongoose.connect(`${uri}ba`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([MasternodeEvent.init(), PoseBanArchive.init(), PoseBanArchiveRow.init()]);
  });
  beforeEach(async () => {
    vi.mocked(resolvePoseEra).mockReset();
    await Promise.all([MasternodeEvent.deleteMany({}), PoseBanArchive.deleteMany({}), PoseBanArchiveRow.deleteMany({})]);
    await MasternodeEvent.insertMany([
      ban('pre', 144000, new Date('2026-09-20T08:00:00Z')),
      ban('q60-a', 150000, new Date('2026-10-20T08:00:00Z')),
      // The same ban seen twice is one archived event.
      ban('q60-a', 150000, new Date('2026-10-20T08:05:00Z'), { eventKey: 'dup' }),
      ban('q60-b', 150001, new Date('2026-10-20T08:01:00Z'), { provider: '=cmd', eventStatus: 'recovered', recoveredAt: new Date('2026-10-21T00:00:00Z') }),
      // Banned before v23.1, first seen after it.
      ban('late', 187150, minutes(30)),
      ban('no-block-before', null, minutes(-30)),
      ban('no-block-after', null, minutes(30)),
      ban('v231', 187210, minutes(40)),
      { ...ban('status-only', 150002, new Date('2026-10-22T08:00:00Z')), eventType: 'status' },
    ]);
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('waits until the activation block is buried before copying anything', async () => {
    const service = new PoseBanArchiveService();
    vi.mocked(resolvePoseEra).mockResolvedValue({ status: 'pending', v231Height: 187200, tipHeight: 187100 });
    await expect(service.freezeOnce()).resolves.toEqual({ status: 'waiting' });
    era(187211);
    await expect(service.freezeOnce()).resolves.toEqual({ status: 'waiting' });
    expect(await PoseBanArchive.countDocuments()).toBe(0);
    expect(await PoseBanArchiveRow.countDocuments()).toBe(0);
    await expect(service.download('csv')).resolves.toBeNull();
    const status = poseBanArchiveSchema.parse(await service.status());
    expect(status.archive).toEqual({ status: 'pending', freezesAtHeight: 187212 });
  });

  it('copies the earlier ban events once and serves files that match the stored hashes', async () => {
    era(187212);
    const now = new Date('2026-12-14T13:40:00.000Z');
    await expect(new PoseBanArchiveService().freezeOnce(now)).resolves.toEqual({ status: 'frozen', rows: 5 });

    const service = new PoseBanArchiveService();
    const manifest = await PoseBanArchive.findOne({ key: BEFORE_V231_ARCHIVE_KEY }).lean();
    expect(manifest).toMatchObject({ cutoffHeight: 187200, cutoffBlockHash: HASH, rows: 5, schemaVersion: 1 });
    const csv = await service.download('csv');
    const json = await service.download('json');
    expect(csv?.sha256).toBe(manifest?.csvSha256);
    expect(json?.sha256).toBe(manifest?.jsonSha256);
    expect(sha256Hex(csv!.body)).toBe(manifest?.csvSha256);
    expect(csv!.filename).toBe('deftrack-pose-bans-before-v23.1-187200.csv');

    const parsed = JSON.parse(json!.body);
    // Detection order; the era follows the ban block, so the late-seen pre-v23.1 ban is still Q60.
    expect(parsed.rows.map((row: { nodeId: string; era: string }) => `${row.nodeId}:${row.era}`)).toEqual([
      'pre:pre-q60', 'q60-b:q60', 'q60-a:q60', 'no-block-before:unknown', 'late:q60',
    ]);
    expect(csv!.body).toContain("'=cmd");
    expect(parsed.frozenAt).toBe('2026-12-14T13:40:00.000Z');
    expect(parsed.eras.find((summary: { era: string }) => summary.era === 'q60'))
      .toMatchObject({ events: 3, confirmedEvents: 3, uniqueNodes: 3, toHeight: 187199 });

    const status = poseBanArchiveSchema.parse(await service.status());
    expect(status.archive).toMatchObject({ status: 'frozen', rows: 5, cutoffAt: ACTIVATED_AT.toISOString(), csvSha256: manifest?.csvSha256 });

    // A later pass, a restart or newer events change nothing.
    await MasternodeEvent.create(ban('later', 187100, minutes(90)));
    await expect(new PoseBanArchiveService().freezeOnce()).resolves.toEqual({ status: 'exists' });
    expect(await PoseBanArchiveRow.countDocuments()).toBe(5);
    expect((await new PoseBanArchiveService().download('csv'))?.body).toBe(csv!.body);
  });

  it('outlives the 90-day retention of the events it was copied from', async () => {
    era(187300);
    await new PoseBanArchiveService().freezeOnce();
    const indexes = await PoseBanArchive.collection.indexes();
    const rowIndexes = await PoseBanArchiveRow.collection.indexes();
    expect([...indexes, ...rowIndexes].some((index) => index.expireAfterSeconds != null)).toBe(false);
    await MasternodeEvent.deleteMany({});
    const csv = await new PoseBanArchiveService().download('csv');
    expect(csv?.body.split('\r\n').filter(Boolean)).toHaveLength(6);
  });

  it('discards the rows of an interrupted copy and starts again', async () => {
    era(187300);
    await PoseBanArchiveRow.insertMany([0, 1, 2].map((seq) => ({ key: BEFORE_V231_ARCHIVE_KEY, freezeId: 'interrupted', seq, data: { nodeId: 'ghost' } })));
    await expect(new PoseBanArchiveService().freezeOnce()).resolves.toEqual({ status: 'frozen', rows: 5 });
    expect(await PoseBanArchiveRow.countDocuments({ freezeId: 'interrupted' })).toBe(0);
    expect((await new PoseBanArchiveService().download('json'))?.body).not.toContain('ghost');
  });

  it('refuses to serve rows that no longer match the stored hash', async () => {
    era(187300);
    await new PoseBanArchiveService().freezeOnce();
    await PoseBanArchiveRow.updateOne({ seq: 0 }, { $set: { 'data.ip': '203.0.113.1' } });
    await expect(new PoseBanArchiveService().download('csv')).rejects.toThrow('does not match its stored hash');
    await PoseBanArchiveRow.deleteOne({ seq: 1 });
    await expect(new PoseBanArchiveService().download('json')).rejects.toThrow('row count');
  });
});
