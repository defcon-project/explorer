import { z } from 'zod';
import type { ChainLockSummaryContract } from '@defcon/shared/dist/contracts';
import { Block } from '../models/Block';
import { logger } from '../utils/logger';
import { PeriodicTask } from '../utils/periodicTask';
import { getChainEpoch } from './chainEpoch.service';
import { realtimeService } from './realtime.service';
import { rpcService } from './rpc.service';

/**
 * The newest ChainLock, read from the node by one background task for the whole server. A ChainLock
 * is the masternode quorum's signature on a block: the node never replaces that block or one below
 * it, so they are final. No request asks the node: every answer takes the state kept here.
 *
 * The source is `getblockchaininfo.chainlock` (DeFCoN Core v23.1.1): the newest lock the node
 * enforces. It names a block only while ChainLocks are switched on and the node knows the locked
 * block. `getbestchainlock` also reports a lock while they are switched off, when a block below it
 * can still be replaced, so it is not used. Each read asks the node itself, past the few seconds
 * `rpcService` keeps this answer for, so a reading is as old as its time says.
 *
 * What the node locked is not yet what this explorer shows: the indexer may be behind, or still on
 * blocks the node has replaced. A block of ours counts as locked only below a lock whose block our
 * database holds at the lock's height.
 */

const POLL_MS = 5_000;
/** How old the last successful read may be. Past it nothing is said: not "locked", not "not yet". */
const MAX_AGE_MS = 15_000;

const height = z.number().int().nonnegative();
const chainInfoSchema = z.object({
  chainlock: z.object({
    enabled: z.boolean(),
    height: height.optional(),
    blockhash: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
    age_blocks: height.optional(),
  }),
});

type Lock = { height: number; hash: string };

export class ChainLockService {
  /** What the node last said, and when. */
  private reading: { atMs: number; enabled: boolean; lock: Lock | null; blocksBehind: number | null } | null = null;
  /**
   * The lock whose block our database was seen to hold, with the chain epoch it was seen in. After
   * a rollback (a new epoch) it counts as missing until it is checked again.
   */
  private held: (Lock & { epoch: number }) | null = null;

  private readonly task = new PeriodicTask({
    intervalMs: POLL_MS,
    run: () => this.refresh(),
    onError: (error) => logger.debug('The ChainLock state could not be read:', error),
  });

  start(): Promise<void> {
    return this.task.start();
  }

  stop(): void {
    this.task.stop();
  }

  /** One read of the node's lock; our block at its height is read only when the lock is new to us. */
  async refresh(): Promise<void> {
    const info = chainInfoSchema.safeParse(await rpcService.call('getblockchaininfo', [], { fresh: true }));
    // A node that does not report its lock (before v23.1.1) leaves the state unknown.
    if (!info.success) return;

    const { enabled, height: lockHeight, blockhash, age_blocks: ageBlocks } = info.data.chainlock;
    const lock = enabled && lockHeight != null && blockhash != null
      ? { height: lockHeight, hash: blockhash.toLowerCase() }
      : null;
    this.reading = { atMs: Date.now(), enabled, lock, blocksBehind: lock ? ageBlocks ?? null : null };
    if (lock) await this.confirm(lock);
  }

  /**
   * The indexer calls this for each block it has written. The node often locks a block before the
   * indexer reaches it; then the block counts as locked from the moment it is stored.
   */
  noteIndexedBlock(block: Lock): void {
    const lock = this.freshReading()?.lock;
    if (!lock || lock.height !== block.height || lock.hash !== block.hash.toLowerCase()) return;
    if (this.currentHeld()?.hash !== lock.hash) this.hold(lock, getChainEpoch());
  }

  /**
   * Whether the block of ours at this height is locked: true, false (it is above the newest lock),
   * or undefined when that cannot be said: no current read, ChainLocks switched off, no lock yet,
   * or our database does not hold the locked block.
   */
  lockedAt(blockHeight: number): boolean | undefined {
    // A stored record without a usable height is in no known place of the chain.
    if (!Number.isInteger(blockHeight) || blockHeight < 0) return undefined;
    const lock = this.freshReading()?.lock;
    const held = this.currentHeld();
    if (!lock || !held) return undefined;
    if (blockHeight <= held.height) return true;
    // "Not yet" only above the node's newest lock. Above an older one we hold, the node may have
    // locked the block already.
    return held.hash === lock.hash ? false : undefined;
  }

  /** The node's own view, for the Network page; null without a current read. */
  summary(): ChainLockSummaryContract | null {
    const reading = this.freshReading();
    if (!reading) return null;
    return {
      enabled: reading.enabled,
      height: reading.lock?.height ?? null,
      hash: reading.lock?.hash ?? null,
      blocksBehind: reading.blocksBehind,
    };
  }

  private async confirm(lock: Lock): Promise<void> {
    if (this.currentHeld()?.hash === lock.hash) return;

    const epoch = getChainEpoch();
    const stored = await Block.findOne({ height: lock.height }).select({ hash: 1 }).lean<{ hash?: string } | null>();
    // The indexer may have stored and reported the block while this read ran.
    const held = this.currentHeld();
    if (held?.hash === lock.hash) return;

    // A rollback while the block was read: what was read may be gone.
    if (stored?.hash === lock.hash && epoch === getChainEpoch()) {
      this.hold(lock, epoch);
      return;
    }
    // Our database is behind the lock, or holds another block there. A lower lock it was seen to
    // hold still stands: the node only locks a block that builds on its earlier locks.
    if (held && held.height >= lock.height) this.held = null;
  }

  private hold(lock: Lock, epoch: number): void {
    this.held = { ...lock, epoch };
    // Open pages ask again for the blocks they show as not locked yet.
    realtimeService.publishChainLock(lock);
  }

  private freshReading() {
    if (!this.reading) return null;
    const ageMs = Date.now() - this.reading.atMs;
    // A reading from the future means the server's clock was set back: its age is not known.
    return ageMs >= 0 && ageMs <= MAX_AGE_MS ? this.reading : null;
  }

  private currentHeld() {
    return this.held && this.held.epoch === getChainEpoch() ? this.held : null;
  }
}

export const chainLockService = new ChainLockService();

/**
 * A copy of a block for an answer, with `chainLocked` as it is known at this moment: true, false
 * (not yet), or left out when it is not known. Added when the answer is sent, never kept in a
 * cache: a lock arrives seconds after its block.
 */
export function withChainLock<T extends { height: number }>(block: T): T & { chainLocked?: boolean } {
  const locked = chainLockService.lockedAt(block.height);
  return locked === undefined ? { ...block } : { ...block, chainLocked: locked };
}

/** The same for a transaction, by the block that holds it. */
export function withTxChainLock<T extends { blockheight: number }>(tx: T): T & { chainLocked?: boolean } {
  const locked = chainLockService.lockedAt(tx.blockheight);
  return locked === undefined ? { ...tx } : { ...tx, chainLocked: locked };
}
