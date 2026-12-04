import { Schema, model } from 'mongoose';

/** The only archive so far: every ban event whose ban block is before v23.1. */
export const BEFORE_V231_ARCHIVE_KEY = 'before-v231';

export interface PoseBanArchiveEraSummaryDoc {
  era: 'pre-q60' | 'q60' | 'unknown';
  fromHeight: number | null;
  toHeight: number | null;
  events: number;
  confirmedEvents: number;
  uniqueNodes: number;
  waves: number;
  largestWave: number;
  firstAt: string | null;
  lastAt: string | null;
}

export interface PoseBanArchiveDoc {
  key: string;
  /** Rows of this freeze carry the same id; rows of an interrupted attempt carry another one. */
  freezeId: string;
  schemaVersion: number;
  cutoffHeight: number;
  cutoffBlockHash: string;
  cutoffAt: Date;
  frozenAt: Date;
  rows: number;
  csvSha256: string;
  jsonSha256: string;
  waveWindowMinutes: number;
  waveMinNodes: number;
  eras: PoseBanArchiveEraSummaryDoc[];
}

const eraSummarySchema = new Schema<PoseBanArchiveEraSummaryDoc>({
  era: { type: String, required: true, enum: ['pre-q60', 'q60', 'unknown'] },
  fromHeight: { type: Number, default: null },
  toHeight: { type: Number, default: null },
  events: { type: Number, required: true },
  confirmedEvents: { type: Number, required: true },
  uniqueNodes: { type: Number, required: true },
  waves: { type: Number, required: true },
  largestWave: { type: Number, required: true },
  firstAt: { type: String, default: null },
  lastAt: { type: String, default: null },
}, { _id: false });

/**
 * Written once, after the rows. It has no TTL: unlike `MasternodeEvent`, the archive is kept
 * after the 90-day retention removes the events it was copied from.
 */
const poseBanArchiveSchema = new Schema<PoseBanArchiveDoc>({
  key: { type: String, required: true, unique: true },
  freezeId: { type: String, required: true },
  schemaVersion: { type: Number, required: true },
  cutoffHeight: { type: Number, required: true },
  cutoffBlockHash: { type: String, required: true },
  cutoffAt: { type: Date, required: true },
  frozenAt: { type: Date, required: true },
  rows: { type: Number, required: true },
  csvSha256: { type: String, required: true },
  jsonSha256: { type: String, required: true },
  waveWindowMinutes: { type: Number, required: true },
  waveMinNodes: { type: Number, required: true },
  eras: { type: [eraSummarySchema], required: true },
}, { versionKey: false });

export interface PoseBanArchiveRowDoc {
  key: string;
  freezeId: string;
  seq: number;
  data: Record<string, unknown>;
}

const poseBanArchiveRowSchema = new Schema<PoseBanArchiveRowDoc>({
  key: { type: String, required: true },
  freezeId: { type: String, required: true },
  seq: { type: Number, required: true },
  data: { type: Schema.Types.Mixed, required: true },
}, { versionKey: false, minimize: false });
poseBanArchiveRowSchema.index({ freezeId: 1, seq: 1 }, { unique: true });
poseBanArchiveRowSchema.index({ key: 1 });

export const PoseBanArchive = model<PoseBanArchiveDoc>('PoseBanArchive', poseBanArchiveSchema);
export const PoseBanArchiveRow = model<PoseBanArchiveRowDoc>('PoseBanArchiveRow', poseBanArchiveRowSchema);
