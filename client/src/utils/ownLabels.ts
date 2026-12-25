import { useSyncExternalStore } from 'react';
import { createBrowserStore } from './browserStore';

/**
 * The visitor's own names for addresses and masternodes, such as "Cold wallet" or "Node 3". They are
 * kept in this browser and never sent anywhere: the server does not know that there are any.
 */
export const LABELS_KEY = 'deftrack-own-labels';
export const MAX_LABELS = 200;
export const MAX_LABEL_LENGTH = 40;
/** A file of 200 labels is about 25 kB; anything much larger is not one. */
export const MAX_FILE_BYTES = 200_000;

const ADDRESS = /^D[1-9A-HJ-NP-Za-km-z]{25,34}$/;
const PRO_TX = /^[0-9a-f]{64}$/;
const FILE_KIND = 'deftrack-own-labels';

export type OwnLabels = ReadonlyMap<string, string>;

/** A proTxHash can be written in capitals; an address is another one in other letters. */
const idOf = (id: string) => (/^[0-9a-fA-F]{64}$/.test(id) ? id.toLowerCase() : id);
const isId = (id: string) => ADDRESS.test(id) || PRO_TX.test(id);

/** Whether this is an address, or a masternode's proTxHash: a page can also be opened with anything else. */
export const canBeNamed = (id: string, what: 'address' | 'masternode') => (what === 'address' ? ADDRESS : PRO_TX).test(idOf(id));

/** Control characters, half characters, and marks nobody sees that turn the text around them. */
const UNSEEN = /[\p{Cc}\p{Cs}\u061C\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

/** Something to see: more than spaces, marks, and the few letters and signs that are drawn as nothing. */
const SEEN = /[^\s\p{C}\p{M}\u115F\u1160\u2800\u3164\uFFA0]/u;

/** One line of plain text, at most 40 characters; empty when there is nothing in it to see. */
export function cleanLabel(text: string): string {
  // A byte order mark counts as white space, but separates nothing.
  const line = text.normalize('NFC').replace(/[^\S\uFEFF]/gu, ' ').replace(UNSEEN, '').replace(/ +/g, ' ').trim();
  if (!SEEN.test(line)) return '';
  // A cut can fall inside an emoji made of several: the joiner left at the end goes too.
  return [...line].slice(0, MAX_LABEL_LENGTH).join('').replace(/[ \u200D]+$/u, '');
}

/** The first `most` labels in a saved object, by address or proTxHash; anything that is not one is dropped. */
export function readLabels(saved: unknown, most = MAX_LABELS): Map<string, string> {
  const labels = new Map<string, string>();
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return labels;
  for (const [key, text] of Object.entries(saved)) {
    const id = idOf(key);
    const label = typeof text === 'string' ? cleanLabel(text) : '';
    if (isId(id) && label) labels.set(id, label);
    if (labels.size === most) break;
  }
  return labels;
}

const store = createBrowserStore<OwnLabels>(LABELS_KEY, (saved) => readLabels(saved));
const keep = (labels: Map<string, string>) => store.save(labels, Object.fromEntries(labels));

/** The label as it is at this moment, for code that runs outside a render. */
export const ownLabel = (id: string): string | null => store.current().value.get(idOf(id)) ?? null;

/** Whether the labels survive a reload; a browser that refuses to save says so only when it is asked to. */
export const labelsAreKept = (): boolean => store.current().persistent;

export type LabelResult = 'saved' | 'removed' | 'full' | 'invalid';

/**
 * Gives an address or a masternode a name; an empty one takes it away. A full list refuses a new one,
 * and what is neither an address nor a proTxHash has none: it would be gone after a reload.
 */
export function setLabel(id: string, text: string): LabelResult {
  const labels = new Map(store.current().value);
  const key = idOf(id);
  if (!isId(key)) return 'invalid';
  const label = cleanLabel(text);
  if (!label) {
    labels.delete(key);
    keep(labels);
    return 'removed';
  }
  if (!labels.has(key) && labels.size >= MAX_LABELS) return 'full';
  labels.set(key, label);
  keep(labels);
  return 'saved';
}

/** The labels as the text of a file that `addLabelsFrom` reads back. */
export function labelsFile(labels: OwnLabels): string {
  return `${JSON.stringify({ kind: FILE_KIND, version: 1, labels: Object.fromEntries(labels) }, null, 2)}\n`;
}

/**
 * Adds the labels of such a file to those already here, as long as there is room; for the same address
 * or masternode the file's counts. Null when the text is not such a file, or holds no label. `added` is
 * how many are new or changed, `left` how many of the file did not fit.
 */
export function addLabelsFrom(text: string): { added: number; left: number } | null {
  let file: { kind?: unknown; labels?: unknown } | null;
  try {
    file = JSON.parse(text);
  } catch {
    return null;
  }
  if (!file || typeof file !== 'object' || file.kind !== FILE_KIND) return null;
  const inFile = readLabels(file.labels, Infinity);
  if (inFile.size === 0) return null;
  const labels = new Map(store.current().value);
  let added = 0;
  let left = 0;
  for (const [id, label] of inFile) {
    if (labels.get(id) === label) continue;
    if (!labels.has(id) && labels.size >= MAX_LABELS) {
      left += 1;
      continue;
    }
    labels.set(id, label);
    added += 1;
  }
  if (added > 0) keep(labels);
  return { added, left };
}

export function useOwnLabels() {
  const { value, persistent } = useSyncExternalStore(store.subscribe, store.current, store.current);
  return {
    labels: value,
    persistent,
    labelOf: (id: string | null | undefined) => (id ? value.get(idOf(id)) ?? null : null),
  };
}
