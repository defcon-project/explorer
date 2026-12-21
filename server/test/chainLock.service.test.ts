import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Block } from '../src/models/Block';
import { bumpChainEpoch } from '../src/services/chainEpoch.service';
import { ChainLockService } from '../src/services/chainLock.service';
import { realtimeService } from '../src/services/realtime.service';
import { rpcService } from '../src/services/rpc.service';

// The ChainLock state the block and transaction answers are made from. The node says which block
// it locked; a block of ours counts as locked only when our database holds that block.

const LOCKED = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const NEXT = 'c'.repeat(64);

describe('the ChainLock state kept for the answers', () => {
  let now = 9_000_000;
  let service: ChainLockService;
  /** Our database: the hash stored at each height. */
  let stored: Map<number, string>;
  let nodeInfo: ReturnType<typeof vi.spyOn>;
  let findOne: ReturnType<typeof vi.spyOn>;
  let published: ReturnType<typeof vi.spyOn>;

  const nodeSays = (chainlock: unknown) => nodeInfo.mockResolvedValue({ blocks: 500, chainlock });
  const lock = (height: number, blockhash: string, ageBlocks = 0) =>
    ({ enabled: true, height, blockhash, time: 1_788_609_600, age_blocks: ageBlocks });

  beforeEach(() => {
    now = 9_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    service = new ChainLockService();
    stored = new Map();
    nodeInfo = vi.spyOn(rpcService, 'call');
    findOne = vi.spyOn(Block, 'findOne').mockImplementation(((filter: { height: number }) => ({
      select: () => ({ lean: async () => (stored.has(filter.height) ? { hash: stored.get(filter.height) } : null) }),
    })) as never);
    published = vi.spyOn(realtimeService, 'publishChainLock').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('says nothing before the node has been read', () => {
    expect(service.lockedAt(1)).toBeUndefined();
    expect(service.summary()).toBeNull();
  });

  it('counts a block at or below the lock as locked, and one above it as not yet', async () => {
    nodeSays(lock(500, LOCKED));
    stored.set(500, LOCKED);

    await service.refresh();

    expect(service.lockedAt(0)).toBe(true);
    expect(service.lockedAt(499)).toBe(true);
    expect(service.lockedAt(500)).toBe(true);
    expect(service.lockedAt(501)).toBe(false);
    expect(findOne).toHaveBeenCalledWith({ height: 500 });
  });

  it('says nothing about a record that has no usable height', async () => {
    nodeSays(lock(500, LOCKED));
    stored.set(500, LOCKED);
    await service.refresh();

    // What a stored transaction without its block height would be asked with: not "not yet".
    for (const height of [undefined, null, Number.NaN, -1, 500.5, '501']) {
      expect(service.lockedAt(height as never), String(height)).toBeUndefined();
    }
    expect(service.lockedAt(0)).toBe(true);
  });

  it('says nothing about any block while our database holds another block at the lock height', async () => {
    nodeSays(lock(500, LOCKED));
    stored.set(500, OTHER);

    await service.refresh();

    expect([499, 500, 501].map((height) => service.lockedAt(height))).toEqual([undefined, undefined, undefined]);
    // The node's own view is still reported.
    expect(service.summary()).toMatchObject({ enabled: true, height: 500, hash: LOCKED });
    expect(published).not.toHaveBeenCalled();
  });

  it('says nothing while our database has not reached the lock height', async () => {
    nodeSays(lock(500, LOCKED));

    await service.refresh();

    expect([499, 500, 501].map((height) => service.lockedAt(height))).toEqual([undefined, undefined, undefined]);
  });

  describe('when the node cannot be read', () => {
    it('says nothing, and not "not yet", when the first read fails', async () => {
      nodeInfo.mockRejectedValue(new Error('RPC getblockchaininfo: socket hang up'));

      await expect(service.refresh()).rejects.toThrow('socket hang up');

      expect(service.lockedAt(500)).toBeUndefined();
      expect(service.lockedAt(501)).toBeUndefined();
      expect(service.summary()).toBeNull();
    });

    it('keeps the last read for a few seconds, then says nothing', async () => {
      nodeSays(lock(500, LOCKED, 1));
      stored.set(500, LOCKED);
      await service.refresh();
      nodeInfo.mockRejectedValue(new Error('RPC getblockchaininfo: socket hang up'));

      now += 15_000;
      await expect(service.refresh()).rejects.toThrow();
      expect(service.lockedAt(500)).toBe(true);
      expect(service.lockedAt(501)).toBe(false);
      expect(service.summary()).toMatchObject({ height: 500, blocksBehind: 1 });

      now += 1;
      expect(service.lockedAt(500)).toBeUndefined();
      expect(service.lockedAt(501)).toBeUndefined();
      expect(service.summary()).toBeNull();
    });

    it('says nothing when the server clock has been set back to before the last read', async () => {
      nodeSays(lock(500, LOCKED, 1));
      stored.set(500, LOCKED);
      await service.refresh();
      nodeInfo.mockRejectedValue(new Error('RPC getblockchaininfo: socket hang up'));

      // An hour back: by the clock the reading would stay "new" for an hour with the node down.
      now -= 3_600_000;
      expect(service.lockedAt(500)).toBeUndefined();
      expect(service.lockedAt(501)).toBeUndefined();
      expect(service.summary()).toBeNull();

      // The next read that works is dated by the new clock.
      nodeSays(lock(500, LOCKED, 1));
      await service.refresh();
      expect(service.lockedAt(500)).toBe(true);
      expect(service.lockedAt(501)).toBe(false);
    });

    it('says nothing when the node does not report its lock', async () => {
      // A node before v23.1.1 has no `chainlock` in this answer.
      nodeInfo.mockResolvedValue({ blocks: 500, bestblockhash: LOCKED });

      await service.refresh();

      expect(service.lockedAt(500)).toBeUndefined();
      expect(service.summary()).toBeNull();
      expect(findOne).not.toHaveBeenCalled();
    });

    it.each([
      ['a height that is not a whole number', { enabled: true, height: 500.5, blockhash: LOCKED }],
      ['a negative height', { enabled: true, height: -1, blockhash: LOCKED }],
      ['a hash that is not a block hash', { enabled: true, height: 500, blockhash: 'none' }],
      ['no word on whether ChainLocks are on', { height: 500, blockhash: LOCKED }],
    ])('says nothing when the node reports %s', async (_what, chainlock) => {
      nodeSays(chainlock);
      stored.set(500, LOCKED);

      await service.refresh();

      expect(service.lockedAt(500)).toBeUndefined();
      expect(service.summary()).toBeNull();
    });
  });

  it('says nothing while ChainLocks are switched off, and reports that they are off', async () => {
    nodeSays(lock(500, LOCKED));
    stored.set(500, LOCKED);
    await service.refresh();
    expect(service.lockedAt(500)).toBe(true);

    nodeSays({ enabled: false });
    await service.refresh();

    expect(service.lockedAt(500)).toBeUndefined();
    expect(service.lockedAt(501)).toBeUndefined();
    expect(service.summary()).toEqual({ enabled: false, height: null, hash: null, blocksBehind: null });

    // A block such a node still names is not enforced: it does not count either.
    nodeSays({ ...lock(500, LOCKED), enabled: false });
    await service.refresh();

    expect(service.lockedAt(500)).toBeUndefined();
    expect(service.lockedAt(501)).toBeUndefined();
    expect(service.summary()).toEqual({ enabled: false, height: null, hash: null, blocksBehind: null });
  });

  it('says nothing while the node names no locked block yet', async () => {
    nodeSays({ enabled: true });

    await service.refresh();

    expect(service.lockedAt(500)).toBeUndefined();
    expect(service.summary()).toEqual({ enabled: true, height: null, hash: null, blocksBehind: null });
  });

  it('reports how far the node tip is above its lock', async () => {
    nodeSays(lock(500, LOCKED.toUpperCase(), 3));

    await service.refresh();

    expect(service.summary()).toEqual({ enabled: true, height: 500, hash: LOCKED, blocksBehind: 3 });
  });

  describe('after a rollback', () => {
    it('does not count a block as locked until the lock is checked against the new chain', async () => {
      nodeSays(lock(500, LOCKED));
      stored.set(500, LOCKED);
      await service.refresh();
      expect(service.lockedAt(499)).toBe(true);

      // The indexer removed blocks: what was read before describes a chain that is gone.
      bumpChainEpoch();
      stored.set(500, OTHER);

      expect([499, 500, 501].map((height) => service.lockedAt(height))).toEqual([undefined, undefined, undefined]);

      await service.refresh();
      expect(findOne).toHaveBeenCalledTimes(2);
      expect([499, 500, 501].map((height) => service.lockedAt(height))).toEqual([undefined, undefined, undefined]);

      // Once the indexer has the locked block again, the lock counts again.
      stored.set(500, LOCKED);
      await service.refresh();
      expect(service.lockedAt(499)).toBe(true);
    });

    it('does not keep a lock that was confirmed while blocks were being removed', async () => {
      nodeSays(lock(500, LOCKED));
      findOne.mockImplementation((() => ({
        select: () => ({
          lean: async () => {
            bumpChainEpoch();
            return { hash: LOCKED };
          },
        }),
      })) as never);

      await service.refresh();

      expect(service.lockedAt(500)).toBeUndefined();
      expect(published).not.toHaveBeenCalled();
    });
  });

  describe('a lock the indexer has not reached yet', () => {
    it('keeps the lower lock our database holds, and says nothing above it', async () => {
      nodeSays(lock(500, LOCKED));
      stored.set(500, LOCKED);
      await service.refresh();

      // The node locked the next block before the indexer stored it.
      nodeSays(lock(501, NEXT));
      await service.refresh();

      expect(service.lockedAt(500)).toBe(true);
      // Block 501 may be locked already: it is not reported as "not yet".
      expect(service.lockedAt(501)).toBeUndefined();
      expect(service.lockedAt(502)).toBeUndefined();
    });

    it('counts the block as locked as soon as the indexer stores it, without another read', async () => {
      nodeSays(lock(500, LOCKED));
      stored.set(500, LOCKED);
      await service.refresh();
      nodeSays(lock(501, NEXT));
      await service.refresh();
      findOne.mockClear();
      published.mockClear();

      service.noteIndexedBlock({ height: 501, hash: NEXT });

      expect(service.lockedAt(501)).toBe(true);
      expect(service.lockedAt(502)).toBe(false);
      expect(findOne).not.toHaveBeenCalled();
      expect(published).toHaveBeenCalledExactlyOnceWith({ height: 501, hash: NEXT });
    });

    it('ignores a stored block that is not the locked one', async () => {
      nodeSays(lock(501, NEXT));
      await service.refresh();

      service.noteIndexedBlock({ height: 501, hash: OTHER });
      service.noteIndexedBlock({ height: 500, hash: NEXT });

      expect(service.lockedAt(501)).toBeUndefined();
      expect(published).not.toHaveBeenCalled();
    });

    it('ignores a stored block when the last read of the node is too old', async () => {
      nodeSays(lock(501, NEXT));
      await service.refresh();
      now += 15_001;

      service.noteIndexedBlock({ height: 501, hash: NEXT });
      now -= 15_001;

      expect(service.lockedAt(501)).toBeUndefined();
    });
  });

  it('drops the lock it held when the node names a lower one that our database does not hold', async () => {
    nodeSays(lock(500, LOCKED));
    stored.set(500, LOCKED);
    await service.refresh();

    nodeSays(lock(498, OTHER));
    stored.set(498, NEXT);
    await service.refresh();

    expect([497, 498, 500].map((height) => service.lockedAt(height))).toEqual([undefined, undefined, undefined]);
  });

  describe('telling the open pages', () => {
    it('announces each lock once, when our database holds its block', async () => {
      nodeSays(lock(500, LOCKED));
      stored.set(500, LOCKED);

      await service.refresh();
      await service.refresh();

      expect(published).toHaveBeenCalledExactlyOnceWith({ height: 500, hash: LOCKED });
      // The unchanged lock is not checked against the database again.
      expect(findOne).toHaveBeenCalledTimes(1);

      nodeSays(lock(501, NEXT));
      stored.set(501, NEXT);
      await service.refresh();

      expect(published).toHaveBeenCalledTimes(2);
      expect(published).toHaveBeenLastCalledWith({ height: 501, hash: NEXT });
    });
  });

  it('asks the node only when refreshed, never when an answer reads the state', async () => {
    nodeSays(lock(500, LOCKED));
    stored.set(500, LOCKED);
    await service.refresh();
    // One question, to the node itself: not the answer the RPC layer keeps for other readers.
    expect(nodeInfo.mock.calls).toEqual([['getblockchaininfo', [], { fresh: true }]]);
    nodeInfo.mockClear();
    findOne.mockClear();

    for (let height = 400; height < 600; height += 1) service.lockedAt(height);
    service.summary();

    expect(nodeInfo).not.toHaveBeenCalled();
    expect(findOne).not.toHaveBeenCalled();
  });
});
