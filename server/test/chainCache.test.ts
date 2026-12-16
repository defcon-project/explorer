import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Block } from '../src/models/Block';
import { bumpChainEpoch } from '../src/services/chainEpoch.service';
import { getChainTip, invalidateChainTip } from '../src/services/chainTip.service';
import { createChainCache } from '../src/utils/chainCache';

/** A read that answers when the test says so. */
function heldRead<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const answer = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { load: vi.fn(() => answer), resolve, reject };
}

const offline = () => Promise.reject(new Error('database unavailable'));

describe('the cache for chain data', () => {
  let now = 0;
  beforeEach(() => {
    now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
  });
  const newCache = (options: Partial<Parameters<typeof createChainCache<string, string | null>>[0]> = {}) =>
    createChainCache<string, string | null>({ ttlMs: 10_000, staleMs: 60_000, maxEntries: 2, ...options });

  it('serves an answer until its time is over, then reads again', async () => {
    const cache = newCache();
    const load = vi.fn().mockResolvedValueOnce('first').mockResolvedValueOnce('second');
    expect(await cache.get('a', load)).toBe('first');
    now += 9_999;
    expect(await cache.get('a', load)).toBe('first');
    now += 1;
    expect(await cache.get('a', load)).toBe('second');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('reads once for requests that arrive while it reads, and tells each of them about a failure', async () => {
    const cache = newCache();
    const read = heldRead<string>();
    const both = [cache.get('a', read.load), cache.get('a', read.load)];
    await Promise.resolve();
    read.resolve('shared');
    expect(await Promise.all(both)).toEqual(['shared', 'shared']);
    expect(read.load).toHaveBeenCalledTimes(1);

    const failing = heldRead<string>();
    const failed = Promise.allSettled([cache.get('b', failing.load), cache.get('b', failing.load)]);
    failing.reject(new Error('database unavailable'));
    expect((await failed).map((result) => result.status)).toEqual(['rejected', 'rejected']);
    // The failure is not kept: the next request reads again.
    expect(await cache.get('b', async () => 'back')).toBe('back');
  });

  it('an older answer stands in for a failed read, but only up to its limit and only if one is set', async () => {
    const cache = newCache();
    await cache.get('a', async () => 'old');
    now += 59_999;
    expect(await cache.get('a', offline)).toBe('old');
    now += 1;
    await expect(cache.get('a', offline)).rejects.toThrow('database unavailable');

    const withoutStandIn = newCache({ staleMs: undefined });
    await withoutStandIn.get('a', async () => 'old');
    now += 10_000;
    await expect(withoutStandIn.get('a', offline)).rejects.toThrow('database unavailable');
  });

  it('after a rollback a kept answer is neither served nor stands in', async () => {
    const cache = newCache();
    await cache.get('a', async () => 'old chain');
    bumpChainEpoch();
    await expect(cache.get('a', offline)).rejects.toThrow('database unavailable');
    expect(await cache.get('a', async () => 'new chain')).toBe('new chain');
  });

  it('a read from before a rollback is not joined, and does not replace what was read after it', async () => {
    const cache = newCache();
    const before = heldRead<string>();
    const early = cache.get('a', before.load);
    await Promise.resolve();
    bumpChainEpoch();

    expect(await cache.get('a', async () => 'new chain')).toBe('new chain');
    before.resolve('old chain');
    expect(await early).toBe('old chain');
    expect(await cache.get('a', offline)).toBe('new chain');
  });

  it('what a read from before a rollback brings after it is not kept', async () => {
    const cache = newCache();
    const before = heldRead<string>();
    const early = cache.get('a', before.load);
    await Promise.resolve();
    bumpChainEpoch();
    before.resolve('old chain');
    expect(await early).toBe('old chain');
    await expect(cache.get('a', offline)).rejects.toThrow('database unavailable');
  });

  it('a read from before a rollback that fails after it gets no stand-in from the old chain', async () => {
    const cache = newCache();
    await cache.get('a', async () => 'old chain');
    now += 20_000;
    const read = heldRead<string>();
    const answer = cache.get('a', read.load);
    bumpChainEpoch();
    read.reject(new Error('database unavailable'));
    await expect(answer).rejects.toThrow('database unavailable');
  });

  it('reads again when the caller turns a kept answer down, which still stands in if that fails', async () => {
    const cache = newCache();
    await cache.get('a', async () => 'tip block');
    expect(await cache.get('a', offline, () => false)).toBe('tip block');
    expect(await cache.get('a', async () => 'block with a next one', (value) => value !== 'tip block')).toBe('block with a next one');
  });

  it('does not keep what `keep` refuses', async () => {
    const cache = newCache({ keep: (value) => value !== null });
    expect(await cache.get('a', async () => null)).toBeNull();
    expect(await cache.get('a', async () => 'arrived')).toBe('arrived');
  });

  it('makes room by dropping the answer used longest ago', async () => {
    const cache = newCache();
    await cache.get('a', async () => 'a');
    await cache.get('b', async () => 'b');
    await cache.get('a', offline); // used again
    await cache.get('c', async () => 'c');
    expect(await cache.get('a', offline)).toBe('a');
    expect(await cache.get('c', offline)).toBe('c');
    await expect(cache.get('b', offline)).rejects.toThrow('database unavailable');
  });
});

describe('the cached chain tip', () => {
  it('does not keep a tip that was being read when the tip moved', async () => {
    const reads = [heldRead<{ height: number; time: number }>(), heldRead<{ height: number; time: number }>()];
    let asked = 0;
    const query = { sort: () => query, select: () => query, lean: () => reads[asked++].load() };
    vi.spyOn(Block, 'findOne').mockReturnValue(query as never);

    invalidateChainTip();
    const early = getChainTip();
    invalidateChainTip();
    const late = getChainTip();
    reads[1].resolve({ height: 99, time: 2 });
    expect((await late).height).toBe(99);
    reads[0].resolve({ height: 100, time: 1 });
    expect((await early).height).toBe(100);

    expect((await getChainTip()).height).toBe(99);
    expect(asked).toBe(2);
    invalidateChainTip();
  });
});
