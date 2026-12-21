import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chainLockSummarySchema } from '@defcon/shared/dist/contracts';

// The home page overview needs the statistics; they have nothing to do with ChainLocks.
vi.mock('../src/services/stats.service', () => ({ getStatsData: async () => ({ blockHeight: 0 }) }));

import blocksRoutes from '../src/routes/blocks.routes';
import dashboardRoutes, { getDashboardBootPayload } from '../src/routes/dashboard.routes';
import networkRoutes, { invalidateNetworkCache } from '../src/routes/network.routes';
import transactionsRoutes from '../src/routes/transactions.routes';
import { Block } from '../src/models/Block';
import { SyncState } from '../src/models/SyncState';
import { Transaction } from '../src/models/Transaction';
import { chainLockService } from '../src/services/chainLock.service';
import * as chainTipService from '../src/services/chainTip.service';
import { realtimeService } from '../src/services/realtime.service';
import { rpcService } from '../src/services/rpc.service';

// What the block, transaction and network answers say about ChainLocks. The state comes from the
// one background read of the node; here that read is run by hand, with a node and a database that
// hold the same chain.

const hashAt = (height: number) => height.toString(16).padStart(64, '0');
const txidIn = (height: number) => `7${height.toString(16).padStart(63, '0')}`;
const SHORT_CACHE = /^private, max-age=\d+, stale-while-revalidate=\d+$/;
const NO_STORE = 'no-store, no-cache, must-revalidate, max-age=0';

describe('ChainLock state in the answers', () => {
  const app = express();
  app.use('/api/blocks', blocksRoutes);
  app.use('/api/block', blocksRoutes);
  app.use('/api/tx', transactionsRoutes);
  app.use('/api/network', networkRoutes);
  app.use('/api/dashboard', dashboardRoutes);

  let tip = 0;
  let now = Date.now();
  /** How often a route read a block or a block list; the lock check's own read is counted apart. */
  let reads = { block: 0, list: 0, tx: 0 };
  /** The node's answer to `getblockchaininfo`, for the background read and for the routes alike. */
  const nodeInfo = vi.fn();

  const storedBlock = (height: number) => ({
    hash: hashAt(height), height, time: 1_788_609_600 + height * 150, nTx: 1, txids: [],
    rewardSat: 1_050_000_000_000, totalValueOutSat: 2_000_000_000,
    ...(height < tip ? { nextblockhash: hashAt(height + 1) } : {}),
  });

  /** The node's answer with its newest lock, and one background read of it. */
  async function nodeLocks(height: number) {
    nodeInfo.mockResolvedValue({
      blocks: tip, headers: tip,
      chainlock: { enabled: true, height, blockhash: hashAt(height), time: 1_788_609_600, age_blocks: tip - height },
    });
    await chainLockService.refresh();
  }
  async function nodeSays(chainlock: unknown) {
    nodeInfo.mockResolvedValue({ blocks: tip, headers: tip, ...(chainlock === undefined ? {} : { chainlock }) });
    await chainLockService.refresh();
  }

  const get = (path: string) => request(app).get(path);
  const lockStates = (rows: Array<{ height: number; chainLocked?: boolean }>) =>
    rows.map((row) => [row.height, row.chainLocked]);

  beforeEach(() => {
    // Every test has its own heights, so no answer kept by a route from another test is met.
    tip += 10_000;
    reads = { block: 0, list: 0, tx: 0 };
    // The clock only moves when a test moves it.
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    nodeInfo.mockReset();
    vi.spyOn(rpcService, 'call').mockImplementation((async (method: string) => {
      if (method === 'getblockchaininfo') return nodeInfo();
      throw new Error(`RPC ${method} is not part of this test`);
    }) as never);
    vi.spyOn(realtimeService, 'publishChainLock').mockImplementation(() => undefined);
    vi.spyOn(chainTipService, 'getChainTip').mockImplementation(async () => ({ height: tip, time: 1_788_700_000, hash: hashAt(tip) }));

    vi.spyOn(Block, 'findOne').mockImplementation(((filter: { height?: number; hash?: string }) => {
      const height = filter.height ?? Number.parseInt(filter.hash ?? '', 16);
      let forLockCheck = false;
      const query = {
        select: () => { forLockCheck = true; return query; },
        lean: async () => {
          if (!forLockCheck) reads.block += 1;
          return height <= tip ? storedBlock(height) : null;
        },
      };
      return query;
    }) as never);
    vi.spyOn(Block, 'find').mockImplementation((() => {
      let limit = 10;
      const query = {
        sort: () => query, skip: () => query, select: () => query,
        limit: (count: number) => { limit = count; return query; },
        lean: async () => {
          reads.list += 1;
          return Array.from({ length: limit }, (_, index) => storedBlock(tip - index));
        },
      };
      return query;
    }) as never);
    vi.spyOn(Block, 'countDocuments').mockResolvedValue(tip + 1);
    vi.spyOn(Transaction, 'findOne').mockImplementation(((filter: { txid: string }) => ({
      lean: async () => {
        reads.tx += 1;
        return {
          txid: filter.txid, blockheight: Number.parseInt(filter.txid.slice(1), 16), blockhash: 'x',
          totalValueOutSat: 200_000_000, totalValueInSat: 250_000_000, feeSat: 50_000_000,
        };
      },
    })) as never);
  });

  afterEach(() => {
    invalidateNetworkCache();
    vi.restoreAllMocks();
    // Past every route's kept answers and the last read of the node.
    now += 86_400_000;
  });

  describe('a block', () => {
    it('is "not yet" above the lock and locked at or below it, by height and by hash', async () => {
      await nodeLocks(tip - 2);

      const above = await get(`/api/block/${tip - 1}`);
      const at = await get(`/api/block/${tip - 2}`);
      const belowByHash = await get(`/api/block/${hashAt(tip - 3)}`);

      expect(above.body.data).toMatchObject({ height: tip - 1, chainLocked: false, confirmations: 2 });
      expect(at.body.data).toMatchObject({ height: tip - 2, chainLocked: true });
      expect(belowByHash.body.data).toMatchObject({ height: tip - 3, chainLocked: true });
    });

    it('turns locked when the lock arrives, without the block being read again', async () => {
      await nodeLocks(tip - 2);
      const before = await get(`/api/block/${tip - 1}`);

      await nodeLocks(tip - 1);
      const after = await get(`/api/block/${tip - 1}`);

      expect(before.body.data.chainLocked).toBe(false);
      expect(after.body.data.chainLocked).toBe(true);
      expect(reads.block).toBe(1);
    });

    it('may not be kept by a browser or a CDN while it says "not yet"', async () => {
      await nodeLocks(tip - 2);

      const awaiting = await get(`/api/block/${tip - 1}`);
      const locked = await get(`/api/block/${tip - 2}`);

      expect(awaiting.headers['cache-control']).toBe(NO_STORE);
      // The CDN reads its own headers before Cache-Control.
      expect(awaiting.headers['cdn-cache-control']).toBe('no-store');
      expect(awaiting.headers['cloudflare-cdn-cache-control']).toBe('no-store');
      expect(locked.headers['cache-control']).toMatch(SHORT_CACHE);
      expect(locked.headers['cdn-cache-control']).toMatch(/^public, max-age=\d+/);
      expect(locked.headers['cloudflare-cdn-cache-control']).toBe(locked.headers['cdn-cache-control']);
    });
  });

  describe('the block lists', () => {
    it.each([
      ['the paged list', (limit: number) => `/api/blocks?page=1&limit=${limit}`],
      ['the list read by cursor', (limit: number) => `/api/blocks?cursor=1&limit=${limit}`],
      ['the latest blocks', (count: number) => `/api/blocks/latest?count=${count}`],
    ])('%s marks each row, and is not kept while a row says "not yet"', async (_what, path) => {
      await nodeLocks(tip - 2);

      const res = await get(path(4));

      expect(lockStates(res.body.data)).toEqual([[tip, false], [tip - 1, false], [tip - 2, true], [tip - 3, true]]);
      expect(res.headers['cache-control']).toBe(NO_STORE);

      await nodeLocks(tip);
      const locked = await get(path(4));

      expect(lockStates(locked.body.data)).toEqual([[tip, true], [tip - 1, true], [tip - 2, true], [tip - 3, true]]);
      expect(locked.headers['cache-control']).toMatch(SHORT_CACHE);
    });

    it('the kept list of the latest blocks follows the lock without being read again', async () => {
      await nodeLocks(tip - 1);
      const before = await get('/api/blocks/latest?count=3');
      await nodeLocks(tip);
      const after = await get('/api/blocks/latest?count=3');

      expect(lockStates(before.body.data)).toEqual([[tip, false], [tip - 1, true], [tip - 2, true]]);
      expect(lockStates(after.body.data)).toEqual([[tip, true], [tip - 1, true], [tip - 2, true]]);
      expect(reads.list).toBe(1);
    });
  });

  describe('a transaction', () => {
    it('takes the state of its block, and turns locked without being read again', async () => {
      await nodeLocks(tip - 2);

      const awaiting = await get(`/api/tx/${txidIn(tip - 1)}`);
      const locked = await get(`/api/tx/${txidIn(tip - 2)}`);
      await nodeLocks(tip - 1);
      const later = await get(`/api/tx/${txidIn(tip - 1)}`);

      expect(awaiting.body.data).toMatchObject({ blockheight: tip - 1, chainLocked: false, confirmations: 2 });
      expect(awaiting.headers['cache-control']).toBe(NO_STORE);
      expect(locked.body.data).toMatchObject({ blockheight: tip - 2, chainLocked: true });
      expect(locked.headers['cache-control']).toMatch(SHORT_CACHE);
      expect(later.body.data.chainLocked).toBe(true);
      expect(reads.tx).toBe(2);
    });
  });

  describe('when the state is not known', () => {
    it.each([
      ['ChainLocks are switched off', { enabled: false }],
      ['the node names no lock yet', { enabled: true }],
      ['the node does not report its lock', undefined],
    ])('nothing is said while %s', async (_what, chainlock) => {
      await nodeLocks(tip - 2);
      await nodeSays(chainlock);
      // A node that reports nothing leaves the last read in place until it is too old.
      if (chainlock === undefined) now += 15_001;

      const block = await get(`/api/block/${tip - 5}`);
      const list = await get('/api/blocks?page=1&limit=3');
      const latest = await get('/api/blocks/latest?count=5');
      const tx = await get(`/api/tx/${txidIn(tip - 5)}`);

      expect(block.status).toBe(200);
      expect(block.body.data).not.toHaveProperty('chainLocked');
      for (const row of [...list.body.data, ...latest.body.data]) expect(row).not.toHaveProperty('chainLocked');
      expect(tx.body.data).not.toHaveProperty('chainLocked');
      // An answer without the state is kept like any other.
      expect(block.headers['cache-control']).toMatch(SHORT_CACHE);
      expect(list.headers['cache-control']).toMatch(SHORT_CACHE);
    });

    it('nothing is said, and not "not yet", once the node has failed to answer for a while', async () => {
      await nodeLocks(tip - 2);
      nodeInfo.mockRejectedValue(new Error('RPC getblockchaininfo: socket hang up'));
      await expect(chainLockService.refresh()).rejects.toThrow();

      const soon = await get(`/api/block/${tip - 1}`);
      now += 15_001;
      const late = await get(`/api/block/${tip - 1}`);
      const lateLocked = await get(`/api/block/${tip - 2}`);

      expect(soon.body.data.chainLocked).toBe(false);
      expect(late.body.data).not.toHaveProperty('chainLocked');
      expect(lateLocked.body.data).not.toHaveProperty('chainLocked');
    });
  });

  it('no block or transaction request asks the node', async () => {
    await nodeLocks(tip - 2);
    nodeInfo.mockClear();
    const rpcCall = vi.mocked(rpcService.call);
    rpcCall.mockClear();

    for (const path of [
      `/api/block/${tip - 1}`, `/api/block/${tip - 2}`, `/api/block/${hashAt(tip - 3)}`,
      '/api/blocks?page=1&limit=5', '/api/blocks?cursor=1&limit=5', '/api/blocks/latest?count=6',
      `/api/tx/${txidIn(tip - 1)}`, `/api/tx/${txidIn(tip - 4)}`,
    ]) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(JSON.stringify(res.body), path).toContain('"chainLocked"');
    }

    expect(nodeInfo).not.toHaveBeenCalled();
    expect(rpcCall).not.toHaveBeenCalled();
  });

  describe('the Network answer', () => {
    beforeEach(() => {
      vi.spyOn(rpcService, 'getNetworkInfo').mockResolvedValue({ connections: 2, protocolversion: 70243, subversion: '/DeFCoN Core:23.1.1/' });
      vi.spyOn(rpcService, 'getPeerInfo').mockResolvedValue([]);
    });

    it('gives the node\'s newest lock and how far its tip is above it', async () => {
      await nodeLocks(tip - 2);

      const res = await get('/api/network');

      expect(res.status).toBe(200);
      expect(res.body.data.chainLock).toEqual({ enabled: true, height: tip - 2, hash: hashAt(tip - 2), blocksBehind: 2 });
      expect(chainLockSummarySchema.parse(res.body.data.chainLock)).toEqual(res.body.data.chainLock);
    });

    it('gives the lock of this moment with a kept answer, and null once it is not known', async () => {
      await nodeLocks(tip - 2);
      const first = await get('/api/network');
      await nodeLocks(tip);
      const second = await get('/api/network');
      await nodeSays({ enabled: false });
      const off = await get('/api/network');

      expect(first.body.data.chainLock).toMatchObject({ height: tip - 2, blocksBehind: 2 });
      expect(second.body.data.chainLock).toMatchObject({ height: tip, blocksBehind: 0 });
      expect(off.body.data.chainLock).toEqual({ enabled: false, height: null, hash: null, blocksBehind: null });
      expect(chainLockSummarySchema.parse(off.body.data.chainLock)).toEqual(off.body.data.chainLock);
      // All three were the one kept answer.
      expect(rpcService.getNetworkInfo).toHaveBeenCalledTimes(1);

      // The node stops answering: the kept answer is still sent, but without the old lock.
      nodeInfo.mockRejectedValue(new Error('rpc down'));
      vi.mocked(rpcService.getNetworkInfo).mockRejectedValue(new Error('rpc down'));
      await expect(chainLockService.refresh()).rejects.toThrow();
      now += 15_001;
      const stale = await get('/api/network');

      expect(stale.status).toBe(200);
      expect(stale.body.data.connections).toBe(2);
      expect(stale.body.data.chainLock).toBeNull();
    });
  });

  describe('the home page overview', () => {
    beforeEach(() => {
      const none = () => {
        const query: Record<string, unknown> = {};
        for (const name of ['sort', 'limit', 'select', 'lean']) query[name] = () => query;
        query.then = (resolve: (rows: unknown[]) => unknown) => Promise.resolve([]).then(resolve);
        query.cursor = () => ({ async *[Symbol.asyncIterator]() {}, close: async () => {} });
        return query;
      };
      vi.spyOn(Transaction, 'find').mockImplementation(none as never);
      vi.spyOn(SyncState, 'findOne').mockReturnValue({ lean: async () => ({ key: 'main', lastSyncedHeight: tip, isRunning: false }) } as never);
      vi.spyOn(rpcService, 'getBlockCount').mockImplementation(async () => tip);
    });

    it('marks each block with the state of the moment the answer is sent', async () => {
      await nodeLocks(tip - 1);
      const before = await get('/api/dashboard/overview');
      await nodeLocks(tip);
      const after = await get('/api/dashboard/overview');
      const inPage = await getDashboardBootPayload();

      expect(lockStates(before.body.data.blocks).slice(0, 3)).toEqual([[tip, false], [tip - 1, true], [tip - 2, true]]);
      expect(lockStates(after.body.data.blocks).slice(0, 3)).toEqual([[tip, true], [tip - 1, true], [tip - 2, true]]);
      expect(lockStates(inPage.data.blocks as never).slice(0, 2)).toEqual([[tip, true], [tip - 1, true]]);
      // The overview itself was built once; only the state was added again.
      expect(reads.list).toBe(1);
      expect(before.headers['cache-control']).toBe(NO_STORE);
    });
  });
});
