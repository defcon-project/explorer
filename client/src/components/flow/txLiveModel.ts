import type { ChainRecord } from '../../hooks/useChainRecord';
import type { TxView } from '../../types/api';

// What the transaction page says of a transaction on its way into the chain: seen by the
// explorer's node, InstantSend lock, block, ChainLock. Every word here is the explorer's own node's
// view, as the server last read it; what the server did not say stays "not known".

/** done: it happened. waiting: expected next. later: not yet due. stopped: it will not happen as things are. */
export type TxStepState = 'done' | 'waiting' | 'later' | 'unknown' | 'stopped';

export interface TxStep {
  key: 'seen' | 'instantsend' | 'block' | 'chainlock';
  label: string;
  state: TxStepState;
  detail: string;
  /** Unix seconds: the step's time, shown in place of `detail`. */
  at?: number;
  /** The block to link `detail` to. */
  blockHeight?: number;
}

export interface TxLiveView {
  /** For the heading, in place of the confirmations; null for a transaction in a block. */
  headline: string | null;
  steps: TxStep[];
  /** A sentence under the steps; null when the steps say it all. */
  note: string | null;
  /** The server could not ask the node since `checkedAt` (Unix seconds; null when it never could). */
  stale: boolean;
  checkedAt: number | null;
}

const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const isHeight = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** Where our node last had a transaction that is in no block the explorer holds. */
type Waiting =
  | { at: 'mempool' }
  // In a block of the node's chain that the explorer has not read yet.
  | { at: 'mined'; height: number }
  // It waited before; now the node does not have it waiting and reports no block for it.
  | { at: 'left-mempool' }
  // The server did not say, or what it said cannot be used.
  | { at: 'not-known' };

function waitingAt(tx: ChainRecord<TxView>): Waiting {
  const live = tx.live;
  if (live?.state === 'mempool') return { at: 'mempool' };
  if (live?.state === 'mined' && isHeight(live.minedHeight)) return { at: 'mined', height: live.minedHeight };
  if (live?.state === 'left-mempool') return { at: 'left-mempool' };
  return { at: 'not-known' };
}

/**
 * The "Block" fact of a transaction that is in no block the explorer holds, in the same words as
 * the heading and the block step. That no block has it is known only of a transaction our node
 * holds waiting: a node without a transaction index does not find a transaction once a block has it.
 */
export function waitingBlockFact(tx: ChainRecord<TxView>, formatNumber: (value: number) => string): string {
  const where = waitingAt(tx);
  if (where.at === 'mined') return `#${formatNumber(where.height)}, not read by the explorer yet`;
  return where.at === 'mempool' ? 'Not in a block yet' : 'Not known';
}

/**
 * The steps of a transaction that waits for a block, or that the explorer followed while it
 * waited. Null for any other transaction: the page then shows it as it always did.
 */
export function txLiveView(tx: ChainRecord<TxView>, formatNumber: (value: number) => string): TxLiveView | null {
  const pending = tx.pending === true;
  const live = tx.live;
  if (!pending && !live) return null;

  // What the node said of a transaction in no block the explorer holds; null for one in a block.
  const where = pending ? waitingAt(tx) : null;
  const lock = live?.instantLock ?? 'unknown';
  const firstSeenAt = isTime(live?.firstSeenAt) ? live.firstSeenAt : null;
  const inBlock = !pending && !tx.replaced;

  const seen: TxStep = { key: 'seen', label: 'Seen by our node', state: 'unknown', detail: 'Not known' };
  if (firstSeenAt != null) {
    seen.state = 'done';
    seen.detail = '';
    seen.at = firstSeenAt;
  } else if (where?.at === 'mempool' || where?.at === 'left-mempool') {
    seen.state = 'done';
    seen.detail = 'Time not recorded';
  } else if (!pending || where?.at === 'mined') {
    seen.detail = 'Not followed before its block';
  }

  const instantSend: TxStep = { key: 'instantsend', label: 'InstantSend lock', state: 'unknown', detail: 'Not known' };
  if (lock === 'locked') {
    instantSend.state = 'done';
    instantSend.detail = 'Locked';
  } else if (lock === 'none-seen') {
    // Only a transaction that still waits can get its lock; later the node may have forgotten one.
    const waits = where?.at === 'mempool';
    instantSend.state = waits ? 'waiting' : 'unknown';
    instantSend.detail = waits ? 'No lock yet' : 'No lock seen';
  }

  const block: TxStep = { key: 'block', label: 'Included in a block', state: 'unknown', detail: 'Not known' };
  if (inBlock) {
    block.state = 'done';
    if (isHeight(tx.blockheight)) {
      block.detail = `Block #${formatNumber(tx.blockheight)}`;
      block.blockHeight = tx.blockheight;
    } else {
      block.detail = 'In a block';
    }
  } else if (tx.replaced) {
    block.state = 'stopped';
    block.detail = 'Its block was replaced';
  } else if (where?.at === 'mined') {
    block.state = 'done';
    block.detail = `Block ${waitingBlockFact(tx, formatNumber)}`;
  } else if (where?.at === 'mempool') {
    block.state = 'waiting';
    block.detail = 'Waiting for a block';
  } else if (where?.at === 'left-mempool') {
    // Not "stopped": the node says only that it does not have the transaction waiting any more.
    // A block may hold it that a node without a transaction index does not report.
    block.detail = 'Not waiting in our node any more';
  }

  const chainLock: TxStep = { key: 'chainlock', label: 'ChainLocked', state: 'unknown', detail: 'Not known' };
  if (inBlock && tx.chainLocked === true) {
    chainLock.state = 'done';
    chainLock.detail = 'Final';
  } else if (inBlock && tx.chainLocked === false) {
    chainLock.state = 'waiting';
    chainLock.detail = 'Awaiting ChainLock';
  } else if (where?.at === 'mempool') {
    chainLock.state = 'later';
    chainLock.detail = 'After its block';
  } else if (where?.at === 'mined') {
    chainLock.state = 'later';
    chainLock.detail = 'After the explorer reads its block';
  }

  let headline: string | null = null;
  let note: string | null = null;
  if (where) {
    if (where.at === 'mempool') headline = 'Waiting for a block';
    else if (where.at === 'mined') headline = `In block #${formatNumber(where.height)}`;
    else if (where.at === 'left-mempool') headline = "Not in our node's mempool";
    else headline = 'Status not known';
    if (where.at === 'left-mempool') {
      note = 'Our node no longer has this transaction waiting. It may have been replaced or dropped, '
        + 'or a block may already hold it: this page shows it as soon as the explorer has read that block.';
    }
  }

  return {
    headline,
    steps: [seen, instantSend, block, chainLock],
    note,
    stale: pending && live?.stale === true,
    checkedAt: isTime(live?.checkedAt) ? live.checkedAt : null,
  };
}

/** What a "not found" answer says of the node: it was asked, it could not be asked, or (an older server) nothing. */
export function notFoundNode(error: unknown): 'not-known' | 'unavailable' | null {
  const node = (error as { response?: { data?: { error?: { node?: unknown } } } })?.response?.data?.error?.node;
  return node === 'not-known' || node === 'unavailable' ? node : null;
}

/**
 * The transaction on screen, after the server answered "not found" for it. One that was in a block
 * was replaced with its block. One that waited was in no block the explorer held, so nothing was
 * replaced: the node does not have it waiting any more, or could not be asked.
 */
export function afterNotFound(known: ChainRecord<TxView>, error: unknown): ChainRecord<TxView> {
  if (!known.pending) return { ...known, replaced: true };
  const live = known.live ?? { firstSeenAt: null, instantLock: 'unknown' as const };
  // Only a server that asked its node says the node does not have it. Any other "not found" says
  // nothing of the node: what it last reported stays, marked as old.
  return notFoundNode(error) === 'not-known'
    ? { ...known, live: { ...live, state: 'left-mempool', stale: false } }
    : { ...known, live: { ...live, stale: true } };
}

/** Whether the list of inputs and outputs came with the transaction; a waiting one can arrive without. */
export function hasInputsAndOutputs(tx: TxView): boolean {
  const lists = tx as { vin?: unknown; vout?: unknown };
  return Array.isArray(lists.vin) && Array.isArray(lists.vout);
}
