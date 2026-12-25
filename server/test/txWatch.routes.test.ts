import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { txLiveSchema } from '@defcon/shared/dist/contracts';
import searchRoutes from '../src/routes/search.routes';
import transactionsRoutes from '../src/routes/transactions.routes';
import { Address } from '../src/models/Address';
import { Block } from '../src/models/Block';
import { Transaction } from '../src/models/Transaction';
import { bumpChainEpoch } from '../src/services/chainEpoch.service';
import * as chainTipService from '../src/services/chainTip.service';
import { realtimeService } from '../src/services/realtime.service';
import { rpcService } from '../src/services/rpc.service';
import { txWatchService } from '../src/services/txWatch.service';

// What the transaction and the search answers say of a transaction that waits for a block. The
// node and the database are played here; the follower is the server's own, read through the routes.

const SHORT_CACHE = /^private, max-age=\d+, stale-while-revalidate=\d+$/;
const NO_STORE = 'no-store, no-cache, must-revalidate, max-age=0';
const GENESIS_TXID = `e${'0'.repeat(63)}`;

describe('a transaction that waits for a block, in the answers', () => {
  const app = express();
  app.use('/api/tx', transactionsRoutes);
  app.use('/api/search', searchRoutes);

  let serial = 0;
  let now = Date.parse('2026-12-21T12:00:00Z');
  /** This test's own transaction ids, so nothing kept from another test is met. */
  let txid: (n: number) => string;
  let node: { mempool: Set<string>; replaced: Set<string>; locks: Set<string>; down: boolean; calls: string[] };
  /** The transactions the database holds, with the height of their block. */
  let stored: Map<string, number>;
  let dbReads = 0;

  const get = (path: string) => request(app).get(path);
  /** Time passes; the follower reads the node again for the next request. */
  const later = (ms: number) => { now += ms; };
  const noStore = (headers: Record<string, string>) => [
    headers['cache-control'], headers['cdn-cache-control'], headers['cloudflare-cdn-cache-control'],
  ];

  beforeEach(() => {
    serial += 1;
    const prefix = serial.toString(16).padStart(4, '0');
    txid = (n) => `${prefix}${n.toString(16).padStart(60, '0')}`;
    node = { mempool: new Set(), replaced: new Set(), locks: new Set(), down: false, calls: [] };
    stored = new Map();
    dbReads = 0;
    // The clock only moves when a test moves it.
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.spyOn(realtimeService, 'publishTxStatus').mockImplementation(() => undefined);
    vi.spyOn(chainTipService, 'getChainTip').mockImplementation(async () => ({ height: 150_010, time: 1_797_854_000, hash: 'tip' }));

    vi.spyOn(rpcService, 'call').mockImplementation((async (method: string, params: unknown[] = []) => {
      node.calls.push(method);
      if (node.down) throw new Error(`RPC ${method}: connect ECONNREFUSED`);
      const ids = Array.isArray(params[0]) ? (params[0] as string[]) : [String(params[0])];
      switch (method) {
        case 'getblockhash': return 'f'.repeat(64);
        case 'getblock': return { tx: [GENESIS_TXID] };
        // A node with a transaction index also finds the transactions of the blocks it replaced,
        // and calls them "mempool" like the waiting ones.
        case 'gettxchainlocks': return ids.map((id) => ({ height: -1, chainlock: false, mempool: node.mempool.has(id) || node.replaced.has(id) }));
        case 'getislocks': return ids.map((id) => (node.locks.has(id) ? { txid: id } : 'None'));
        case 'getrawtransaction':
          return {
            txid: ids[0], version: 2, size: 191, locktime: 0, vin: [],
            vout: [{ value: 3, valueSat: 300_000_000, n: 0, scriptPubKey: { asm: 'a', hex: '76', type: 'pubkeyhash', address: 'DFirst' } }],
            ...(node.replaced.has(ids[0]) ? { blockhash: 'a'.repeat(64), height: -1, confirmations: 0 } : {}),
          };
        case 'getmempoolentry':
          if (!node.mempool.has(ids[0])) throw new Error('RPC getmempoolentry: Transaction not in mempool');
          return { time: 1_797_854_400, fees: { base: 0.00001 }, instantlock: 'false' };
        default: throw new Error(`RPC ${method} is not part of this test`);
      }
    }) as never);

    vi.spyOn(Transaction, 'findOne').mockImplementation(((filter: { txid: string }) => {
      const answer = async () => {
        dbReads += 1;
        const height = stored.get(filter.txid);
        return height === undefined ? null : {
          txid: filter.txid, blockheight: height, blockhash: 'b'.repeat(64), blocktime: 1_797_854_500,
          totalValueOutSat: 300_000_000, totalValueInSat: 300_001_000, feeSat: 1_000, vin: [], vout: [],
        };
      };
      // The transaction route reads the whole record; the search only asks whether it is there.
      return { lean: answer, select: () => ({ lean: answer }) };
    }) as never);
    vi.spyOn(Transaction, 'find').mockImplementation((() => ({ select: () => ({ lean: async () => [] }) })) as never);
    vi.spyOn(Block, 'findOne').mockImplementation((() => ({ select: () => ({ lean: async () => null }) })) as never);
    vi.spyOn(Address, 'findOne').mockImplementation((() => ({ select: () => ({ lean: async () => null }) })) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    // Past every kept answer, and past the ten minutes the follower keeps a transaction.
    now += 86_400_000;
  });

  describe('GET /api/tx/{txid}', () => {
    it('does not show the transaction of a replaced block as a waiting one, whatever the node calls it', async () => {
      node.replaced.add(txid(1));

      const tx = await get(`/api/tx/${txid(1)}`);
      const search = await get(`/api/search?q=${txid(1)}`);

      expect(tx.status).toBe(404);
      expect(tx.body.error).toMatchObject({ code: 'NOT_FOUND', node: 'not-known' });
      expect(search.status).toBe(404);
    });

    it('gives a waiting transaction without a block, with what the node says of it', async () => {
      node.mempool.add(txid(1));

      const res = await get(`/api/tx/${txid(1)}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        txid: txid(1), pending: true, confirmations: 0, size: 191, totalValueOutSat: '300000000', feeSat: '1000',
        live: { state: 'mempool', firstSeenAt: 1_797_854_400, instantLock: 'none-seen', stale: false },
      });
      expect(res.body.data).not.toHaveProperty('blockheight');
      expect(res.body.data).not.toHaveProperty('blockhash');
      expect(res.body.data).not.toHaveProperty('chainLocked');
      expect(txLiveSchema.safeParse(res.body.data.live).success).toBe(true);
    });

    it('may not be kept by a browser or a CDN while the transaction is not in a block', async () => {
      node.mempool.add(txid(1));

      const waiting = await get(`/api/tx/${txid(1)}`);
      const unknown = await get(`/api/tx/${txid(2)}`);

      expect(noStore(waiting.headers)).toEqual([NO_STORE, 'no-store', 'no-store']);
      expect(unknown.status).toBe(404);
      expect(noStore(unknown.headers)).toEqual([NO_STORE, 'no-store', 'no-store']);
    });

    it('answers 404 for a transaction the node does not know either, and says that the node was asked', async () => {
      const res = await get(`/api/tx/${txid(1)}`);

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ success: false, error: { code: 'NOT_FOUND', message: 'Transaction not found', node: 'not-known' } });
      expect(node.calls).not.toContain('getrawtransaction');
      expect(node.calls).not.toContain('getmempoolentry');
    });

    it('answers 404 and says so when the node could not be asked', async () => {
      node.down = true;

      const res = await get(`/api/tx/${txid(1)}`);

      expect(res.status).toBe(404);
      expect(res.body.error).toEqual({ code: 'NOT_FOUND', message: 'Transaction not found', node: 'unavailable' });
    });

    it('keeps the last state, marked stale, when the node stops answering', async () => {
      node.mempool.add(txid(1));
      const before = await get(`/api/tx/${txid(1)}`);
      node.down = true;
      later(16_000);
      const after = await get(`/api/tx/${txid(1)}`);

      expect(after.status).toBe(200);
      expect(after.body.data.live).toMatchObject({ state: 'mempool', stale: true, checkedAt: before.body.data.live.checkedAt });
      expect(after.body.data.size).toBe(191);
    });

    it('once it is in a block, gives the block and what was seen of it while it waited', async () => {
      node.mempool.add(txid(1));
      node.locks.add(txid(1));
      await get(`/api/tx/${txid(1)}`);
      node.mempool.clear();
      stored.set(txid(1), 150_009);

      const res = await get(`/api/tx/${txid(1)}`);

      expect(res.body.data).toMatchObject({
        txid: txid(1), blockheight: 150_009, confirmations: 2,
        live: { firstSeenAt: 1_797_854_400, instantLock: 'locked' },
      });
      expect(res.body.data).not.toHaveProperty('pending');
      expect(res.body.data.live).toEqual({ firstSeenAt: 1_797_854_400, instantLock: 'locked' });
      expect(txLiveSchema.safeParse(res.body.data.live).success).toBe(true);
      expect(res.headers['cache-control']).toMatch(SHORT_CACHE);
    });

    it('says nothing of the wait of a stored transaction nobody followed, and never asks the node about it', async () => {
      stored.set(txid(1), 150_000);

      const res = await get(`/api/tx/${txid(1)}`);
      later(6_000);
      const again = await get(`/api/tx/${txid(1)}`);

      expect(res.body.data).toMatchObject({ txid: txid(1), blockheight: 150_000, confirmations: 11 });
      expect(res.body.data).not.toHaveProperty('live');
      expect(again.body.data).not.toHaveProperty('live');
      expect(node.calls).toEqual([]);
    });

    it('is waiting again, not confirmed from a kept answer, when its block is replaced', async () => {
      node.mempool.add(txid(1));
      await get(`/api/tx/${txid(1)}`);
      node.mempool.clear();
      stored.set(txid(1), 150_010);
      const confirmed = await get(`/api/tx/${txid(1)}`);

      // The node replaced the block: the indexer removed it, and the transaction waits again.
      stored.clear();
      bumpChainEpoch();
      node.mempool.add(txid(1));
      later(1_000);
      const replaced = await get(`/api/tx/${txid(1)}`);

      // A later block takes it in.
      node.mempool.clear();
      stored.set(txid(1), 150_011);
      later(1_000);
      const included = await get(`/api/tx/${txid(1)}`);

      expect(confirmed.body.data).toMatchObject({ blockheight: 150_010, confirmations: 1 });
      expect(replaced.status).toBe(200);
      expect(replaced.body.data).toMatchObject({ pending: true, confirmations: 0, live: { state: 'mempool', stale: false } });
      expect(replaced.body.data).not.toHaveProperty('blockheight');
      expect(noStore(replaced.headers)).toEqual([NO_STORE, 'no-store', 'no-store']);
      expect(included.body.data).toMatchObject({ blockheight: 150_011 });
      expect(included.body.data).not.toHaveProperty('pending');
    });

    it('answers 404 for a transaction of a replaced block that the node does not hold any more', async () => {
      stored.set(txid(1), 150_010);
      await get(`/api/tx/${txid(1)}`);
      stored.clear();
      bumpChainEpoch();

      const res = await get(`/api/tx/${txid(1)}`);

      expect(res.status).toBe(404);
      expect(res.body.error.node).toBe('not-known');
    });

    it('costs the node the same for fifty requests at once as for one', async () => {
      node.mempool.add(txid(1));
      node.mempool.add(txid(2));
      await get(`/api/tx/${txid(1)}`);
      // The first request of the test file also looks up the genesis coinbase, once for the process.
      const one = node.calls.filter((method) => !['getblockhash', 'getblock'].includes(method));
      node.calls = [];
      later(1_000);

      const answers = await Promise.all(Array.from({ length: 50 }, () => get(`/api/tx/${txid(2)}`)));

      expect(one).toEqual(['gettxchainlocks', 'getislocks', 'getrawtransaction', 'getmempoolentry']);
      expect(node.calls).toEqual(one);
      expect(answers.map((res) => res.body.data.live.state)).toEqual(Array.from({ length: 50 }, () => 'mempool'));
    });

    it('asks the node nothing for requests that come while its last answer is current', async () => {
      node.mempool.add(txid(1));
      await get(`/api/tx/${txid(1)}`);
      node.calls = [];
      later(10_000);

      const answers = await Promise.all(Array.from({ length: 50 }, () => get(`/api/tx/${txid(1)}`)));

      expect(node.calls).toEqual([]);
      expect(answers.every((res) => res.body.data.live.stale === false)).toBe(true);
    });
  });

  describe('GET /api/search', () => {
    it('finds a waiting transaction by its id', async () => {
      node.mempool.add(txid(1));

      const res = await get('/api/search').query({ q: txid(1).toUpperCase() });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: { type: 'transaction', matchedBy: 'txid', result: { txid: txid(1) } } });
      expect(noStore(res.headers)).toEqual([NO_STORE, 'no-store', 'no-store']);
    });

    it('answers 404 for an id nobody knows, and that answer may not be kept: the transaction may arrive seconds later', async () => {
      const missing = await get('/api/search').query({ q: txid(1) });
      node.mempool.add(txid(1));
      // The background read, five seconds later.
      later(5_000);
      await txWatchService.refresh();
      const found = await get('/api/search').query({ q: txid(1) });

      expect(missing.status).toBe(404);
      expect(missing.body).toEqual({ success: false, error: { code: 'NOT_FOUND', message: 'No results found' } });
      expect(noStore(missing.headers)).toEqual([NO_STORE, 'no-store', 'no-store']);
      expect(found.status).toBe(200);
      expect(found.body.data).toMatchObject({ type: 'transaction', result: { txid: txid(1) } });
    });

    it('does not ask the node for a stored transaction, nor for a query that is not a transaction id', async () => {
      stored.set(txid(1), 150_000);

      const storedTx = await get('/api/search').query({ q: txid(1) });
      const height = await get('/api/search').query({ q: `9${serial}00000` });
      const address = await get('/api/search').query({ q: 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj' });

      expect(storedTx.status).toBe(200);
      expect(storedTx.headers['cache-control']).toMatch(SHORT_CACHE);
      expect(height.status).toBe(404);
      expect(height.headers['cache-control']).toMatch(SHORT_CACHE);
      expect(address.status).toBe(404);
      expect(node.calls).toEqual([]);
      expect(dbReads).toBeGreaterThan(0);
    });
  });
});
