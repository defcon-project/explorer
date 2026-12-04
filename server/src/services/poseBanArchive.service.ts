import { Types } from 'mongoose';
import type { PoseBanArchiveContract } from '@defcon/shared/dist/contracts';
import {
  BAN_ARCHIVE_SCHEMA_VERSION,
  BAN_ARCHIVE_WAVE_MIN_NODES,
  BAN_ARCHIVE_WAVE_WINDOW_MINUTES,
  banArchiveCsv,
  banArchiveJson,
  buildBanArchiveEvents,
  sha256Hex,
  summarizeBanArchive,
  toBanArchiveRow,
  type BanArchiveMeta,
} from '../domain/pose/banArchive';
import { mapStoredBanEvent } from '../domain/pose/banPresentation';
import { MasternodeEvent } from '../models/MasternodeEvent';
import {
  BEFORE_V231_ARCHIVE_KEY,
  PoseBanArchive,
  PoseBanArchiveRow,
  type PoseBanArchiveDoc,
} from '../models/PoseBanArchive';
import { logger } from '../utils/logger';
import { PeriodicTask } from '../utils/periodicTask';
import { resolvePoseEra } from './poseEra.service';

/** Blocks on top of the activation block before the copy is taken; ChainLocks make a deeper reorg unlikely. */
export const BAN_ARCHIVE_FREEZE_CONFIRMATIONS = 12;
const INTERVAL_MS = 10 * 60 * 1000;
const STARTUP_DELAY_MS = 2 * 60 * 1000;
const INSERT_BATCH = 1000;

export type BanArchiveFormat = 'csv' | 'json';
export type BanArchiveFile = { body: string; sha256: string; filename: string; contentType: string };
export type FreezeResult = { status: 'exists' } | { status: 'waiting' } | { status: 'frozen'; rows: number };

const EVENT_FIELDS = {
  nodeId: 1, service: 1, previousStatus: 1, currentStatus: 1, detectedAt: 1, eventStatus: 1,
  proTxHash: 1, ip: 1, countryCode: 1, countryName: 1, operatorPubkey: 1, payoutAddress: 1,
  provider: 1, providerSource: 1, providerTagCidr: 1, providerTagSource: 1, providerConfidence: 1,
  poseBanHeight: 1, detectedHeight: 1, recoveredAt: 1, recoveredHeight: 1,
  recoveryTransition: 1, _id: 0,
} as const;

function metaOf(manifest: PoseBanArchiveDoc): BanArchiveMeta {
  return {
    cutoffHeight: manifest.cutoffHeight,
    cutoffBlockHash: manifest.cutoffBlockHash,
    cutoffAt: new Date(manifest.cutoffAt).toISOString(),
    frozenAt: new Date(manifest.frozenAt).toISOString(),
    waveWindowMinutes: manifest.waveWindowMinutes,
    waveMinNodes: manifest.waveMinNodes,
    eras: manifest.eras,
  };
}

/**
 * Copies the ban events recorded before v23.1 into a collection without TTL, once.
 *
 * The copy starts when the node shows the v23.1 activation block buried under
 * `BAN_ARCHIVE_FREEZE_CONFIRMATIONS` blocks. It takes every ban event whose ban block is before
 * the activation height, and those without a known ban block that were detected before the
 * activation block's time. Rows go in first under a new freeze id and the manifest last, so an
 * interrupted copy leaves no manifest and the next pass starts again; downloads read only the
 * rows of the manifest's freeze id. One API process runs this task.
 */
export class PoseBanArchiveService {
  private frozen = false;
  private readonly fileCache = new Map<string, BanArchiveFile>();
  private readonly task = new PeriodicTask({
    intervalMs: INTERVAL_MS,
    startupDelayMs: STARTUP_DELAY_MS,
    run: async () => {
      const result = await this.freezeOnce();
      if (result.status === 'frozen') logger.info(`PoSe ban archive frozen with ${result.rows} events`);
      if (result.status !== 'waiting') this.task.stop();
    },
    onError: (error) => logger.warn('PoSe ban archive: freeze failed; the next pass retries', error),
  });

  async start(): Promise<void> {
    await this.task.start();
  }

  stop(): void {
    this.task.stop();
  }

  async freezeOnce(now = new Date()): Promise<FreezeResult> {
    if (this.frozen) return { status: 'exists' };
    await Promise.all([PoseBanArchive.init(), PoseBanArchiveRow.init()]);
    if (await PoseBanArchive.exists({ key: BEFORE_V231_ARCHIVE_KEY })) {
      this.frozen = true;
      return { status: 'exists' };
    }
    const era = await resolvePoseEra();
    if (era.status !== 'active' || era.tipHeight == null ||
      era.tipHeight < era.v231Height + BAN_ARCHIVE_FREEZE_CONFIRMATIONS) {
      return { status: 'waiting' };
    }

    const raw = await MasternodeEvent.find({
      eventType: 'ban',
      $or: [
        { poseBanHeight: { $lt: era.v231Height } },
        { poseBanHeight: null, detectedAt: { $lt: era.activatedAt } },
      ],
    }, EVENT_FIELDS).sort({ detectedAt: 1, nodeId: 1 }).lean();
    const events = buildBanArchiveEvents((raw as Array<Record<string, unknown>>).map((row) => mapStoredBanEvent(row)));
    const rows = events.map(toBanArchiveRow);
    const meta: BanArchiveMeta = {
      cutoffHeight: era.v231Height,
      cutoffBlockHash: era.activationHash,
      cutoffAt: era.activatedAt.toISOString(),
      frozenAt: now.toISOString(),
      waveWindowMinutes: BAN_ARCHIVE_WAVE_WINDOW_MINUTES,
      waveMinNodes: BAN_ARCHIVE_WAVE_MIN_NODES,
      eras: summarizeBanArchive(events, era.v231Height),
    };
    const csvSha256 = sha256Hex(banArchiveCsv(rows));
    const jsonSha256 = sha256Hex(banArchiveJson(meta, rows));

    // No manifest exists, so any stored row is left over from an interrupted attempt.
    await PoseBanArchiveRow.deleteMany({ key: BEFORE_V231_ARCHIVE_KEY });
    const freezeId = new Types.ObjectId().toHexString();
    for (let offset = 0; offset < rows.length; offset += INSERT_BATCH) {
      await PoseBanArchiveRow.insertMany(rows.slice(offset, offset + INSERT_BATCH).map((data, index) => ({
        key: BEFORE_V231_ARCHIVE_KEY, freezeId, seq: offset + index, data,
      })), { ordered: true });
    }
    try {
      await PoseBanArchive.create({
        key: BEFORE_V231_ARCHIVE_KEY,
        freezeId,
        schemaVersion: BAN_ARCHIVE_SCHEMA_VERSION,
        cutoffHeight: meta.cutoffHeight,
        cutoffBlockHash: meta.cutoffBlockHash,
        cutoffAt: era.activatedAt,
        frozenAt: now,
        rows: rows.length,
        csvSha256,
        jsonSha256,
        waveWindowMinutes: meta.waveWindowMinutes,
        waveMinNodes: meta.waveMinNodes,
        eras: meta.eras,
      });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      await PoseBanArchiveRow.deleteMany({ freezeId });
      this.frozen = true;
      return { status: 'exists' };
    }
    this.frozen = true;
    return { status: 'frozen', rows: rows.length };
  }

  async status(): Promise<PoseBanArchiveContract> {
    const [era, manifest] = await Promise.all([
      resolvePoseEra(),
      PoseBanArchive.findOne({ key: BEFORE_V231_ARCHIVE_KEY }).lean(),
    ]);
    const v231Height = era.status === 'unknown' ? null : era.v231Height;
    let archive: PoseBanArchiveContract['archive'];
    if (manifest) {
      archive = {
        status: 'frozen',
        ...metaOf(manifest),
        rows: manifest.rows,
        csvSha256: manifest.csvSha256,
        jsonSha256: manifest.jsonSha256,
      };
    } else if (v231Height != null) {
      archive = { status: 'pending', freezesAtHeight: v231Height + BAN_ARCHIVE_FREEZE_CONFIRMATIONS };
    } else {
      archive = { status: 'unavailable' };
    }
    return {
      generatedAt: new Date().toISOString(),
      era: {
        current: era.status === 'active' ? 'v231' : era.status === 'pending' ? 'q60' : 'unknown',
        v231Height,
        v231ActivatedAt: era.status === 'active' ? era.activatedAt.toISOString() : null,
        tipHeight: era.tipHeight,
      },
      archive,
    };
  }

  /** Null until the archive is frozen. Rebuilds the file from the stored rows and checks it against the stored hash. */
  async download(format: BanArchiveFormat): Promise<BanArchiveFile | null> {
    const manifest = await PoseBanArchive.findOne({ key: BEFORE_V231_ARCHIVE_KEY }).lean();
    if (!manifest) return null;
    const cacheKey = `${manifest.freezeId}:${format}`;
    const cached = this.fileCache.get(cacheKey);
    if (cached) return cached;

    const stored = await PoseBanArchiveRow.find({ freezeId: manifest.freezeId }, { data: 1, _id: 0 })
      .sort({ seq: 1 }).lean();
    if (stored.length !== manifest.rows) throw new Error('PoSe ban archive row count does not match its manifest');
    const rows = stored.map((row) => row.data);
    const body = format === 'csv' ? banArchiveCsv(rows) : banArchiveJson(metaOf(manifest), rows);
    const sha256 = sha256Hex(body);
    if (sha256 !== (format === 'csv' ? manifest.csvSha256 : manifest.jsonSha256)) {
      throw new Error('PoSe ban archive content does not match its stored hash');
    }
    const file = {
      body,
      sha256,
      filename: `deftrack-pose-bans-before-v23.1-${manifest.cutoffHeight}.${format}`,
      contentType: format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
    };
    this.fileCache.set(cacheKey, file);
    return file;
  }
}

export const poseBanArchiveService = new PoseBanArchiveService();
