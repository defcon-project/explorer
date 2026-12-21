import { describe, expect, it, vi } from 'vitest';

// Just after a start the server keeps no home page overview yet. Each test file runs with its own
// copy of the modules, so here the overview cache starts empty, as it does on a fresh server.

const held = vi.hoisted(() => {
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  /** A database query that answers `result()` when awaited or read through a cursor, whatever is chained on it. */
  const query = (result: () => Promise<unknown>) => {
    const chain: Record<string, unknown> = {};
    for (const name of ['sort', 'limit', 'select', 'lean']) chain[name] = () => chain;
    chain.then = (onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
      result().then(onFulfilled, onRejected);
    chain.cursor = () => ({
      async *[Symbol.asyncIterator]() {
        yield* (await result()) as unknown[];
      },
      close: async () => {},
    });
    return chain;
  };
  return { release: () => release(), released, query };
});

// The block list waits until the test releases it; everything else answers at once.
vi.mock('../src/models/Block', () => ({
  Block: { find: () => held.query(() => held.released.then(() => [{ height: 9, hash: 'b'.repeat(64), txids: [] }])) },
}));
vi.mock('../src/models/Transaction', () => ({
  Transaction: { find: () => held.query(async () => []) },
  transferCandidateFilter: () => ({}),
}));
vi.mock('../src/models/SyncState', () => ({
  SyncState: { findOne: () => held.query(async () => ({ key: 'main', lastSyncedHeight: 9, isRunning: false })) },
}));
vi.mock('../src/services/stats.service', () => ({ getStatsData: async () => ({ blockHeight: 9 }) }));
vi.mock('../src/services/chainTip.service', () => ({ getChainTip: async () => ({ height: 9 }) }));
vi.mock('../src/services/rpc.service', () => ({ rpcService: { getBlockCount: async () => 9 } }));
vi.mock('../src/services/blockRoles.service', () => ({ withBlockProducers: async (blocks: unknown) => blocks }));

import { getDashboardBootPayload } from '../src/routes/dashboard.routes';

/** Resolves to 'still waiting' when the promise has not settled within `ms`. */
const within = <T,>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, new Promise<'still waiting'>((resolve) => setTimeout(() => resolve('still waiting'), ms))]);

describe('the home page overview for the page HTML, just after a start', () => {
  it('waits for the first build when there is no overview yet, and then hands that one out at once', async () => {
    const first = getDashboardBootPayload();
    expect(await within(first, 300)).toBe('still waiting');

    held.release();
    const payload = await first;
    expect((payload.data as unknown as { blocks: Array<{ height: number }> }).blocks.map((block) => block.height)).toEqual([9]);

    // From then on the page gets the kept overview without waiting: the same rows, with their age.
    // Each answer has its own copy of the rows, because it adds their ChainLock state of that moment.
    const again = await within(getDashboardBootPayload(), 50);
    expect(again).not.toBe('still waiting');
    expect((again as typeof payload).data.blocks).toEqual(payload.data.blocks);
    expect((again as typeof payload).data.txs).toBe(payload.data.txs);
    expect((again as typeof payload).data.ageSeconds).toBeGreaterThanOrEqual(0);
  });
});
