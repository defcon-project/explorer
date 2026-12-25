import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { txLiveSchema } from '@defcon/shared/dist/contracts';
import { Transaction } from '../src/models/Transaction';
import { realtimeService } from '../src/services/realtime.service';
import { rpcService } from '../src/services/rpc.service';
import { TxWatchService, type TxWatchAnswer } from '../src/services/txWatch.service';

// The follower of transactions that wait for a block, against a node that is played here: a
// mempool, InstantSend locks, and (for a node with a transaction index) the blocks it reports.

const txid = (n: number) => n.toString(16).padStart(64, '0');
const GENESIS_HASH = 'f'.repeat(64);
const GENESIS_TXID = `e${'0'.repeat(63)}`;
const FUNDING = txid(0xf00d);
const ADDRESS = 'DQk5Nq4rM1Vd2mW8sYt3uJc7hXb6eZpA9L';

describe('following transactions that wait for a block', () => {
  let watch: TxWatchService;
  /** The played node. */
  let node: {
    mempool: Map<string, { time: number; feeCoin?: number; instantlock?: string }>;
    mined: Map<string, number>;
    /** Transactions of blocks that left the chain, with the block: a node with a transaction index keeps them. */
    replaced: Map<string, string>;
    locks: Set<string>;
    down: boolean;
    /** Replaces the answer of one method, for a node that answers wrongly or not at all. */
    override: Map<string, (params: unknown[]) => unknown>;
    calls: Array<{ method: string; ids: string[] }>;
  };
  let published: string[];

  const rawTx = (id: string) => ({
    txid: id, version: 2, type: 0, size: 226, locktime: 0, instantlock: false, chainlock: false,
    vin: [
      { txid: FUNDING, vout: 1, scriptSig: { asm: 'sig', hex: '00' }, sequence: 4294967295 },
      { txid: txid(0xbeef), vout: 0, scriptSig: { asm: 'sig', hex: '00' }, sequence: 4294967295 },
    ],
    vout: [
      { value: 12.5, valueSat: 1_250_000_000, n: 0, scriptPubKey: { asm: 'a', hex: '76', type: 'pubkeyhash', address: ADDRESS } },
      { value: 0.00000001, valueSat: 1, n: 1, scriptPubKey: { asm: 'b', hex: '76', type: 'pubkeyhash', addresses: [ADDRESS, 'DSecond'] } },
    ],
  });

  const calls = (method: string) => node.calls.filter((call) => call.method === method);
  const methods = () => node.calls.map((call) => call.method);
  const pending = (answer: TxWatchAnswer) => {
    if (!answer.known) throw new Error(`expected a followed transaction, got "${answer.node}"`);
    return answer.tx;
  };
  /** A full read by the background task, one second after the last one at the earliest. */
  async function tick() {
    const read = watch.refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    await read;
  }
  /** A request, with the second the follower may wait before it reads the node again. */
  async function view(id: string) {
    const answer = watch.view(id);
    await vi.advanceTimersByTimeAsync(1_000);
    return answer;
  }
  /** Requests that arrive together, and the same second. */
  async function viewAll(ids: string[]) {
    const answers = Promise.all(ids.map((id) => watch.view(id)));
    await vi.advanceTimersByTimeAsync(1_000);
    return answers;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
    watch = new TxWatchService();
    node = { mempool: new Map(), mined: new Map(), replaced: new Map(), locks: new Set(), down: false, override: new Map(), calls: [] };
    published = [];
    vi.spyOn(realtimeService, 'publishTxStatus').mockImplementation(({ txid: id }) => { published.push(id); });

    vi.spyOn(rpcService, 'call').mockImplementation((async (method: string, params: unknown[] = []) => {
      const ids = Array.isArray(params[0]) ? (params[0] as string[]) : [String(params[0])];
      node.calls.push({ method, ids });
      if (node.down) throw new Error(`RPC ${method}: connect ECONNREFUSED`);
      const override = node.override.get(method);
      if (override) return override(params);
      switch (method) {
        case 'getblockhash': return GENESIS_HASH;
        case 'getblock': return { hash: GENESIS_HASH, height: 0, tx: [GENESIS_TXID] };
        case 'gettxchainlocks':
          if (ids.length > 100) throw new Error('RPC gettxchainlocks: Up to 100 txids only');
          if (ids.includes(GENESIS_TXID)) throw new Error('RPC gettxchainlocks: The genesis block coinbase is not considered an ordinary transaction and cannot be retrieved');
          return ids.map((id) => {
            if (node.mempool.has(id)) return { height: -1, chainlock: false, mempool: true };
            if (node.mined.has(id)) return { height: node.mined.get(id), chainlock: false, mempool: false };
            // Core v23.1.1 says "mempool" of whatever it finds outside the blocks of its chain.
            if (node.replaced.has(id)) return { height: -1, chainlock: false, mempool: true };
            return { height: -1, chainlock: false, mempool: false };
          });
        case 'getislocks':
          if (ids.length > 100) throw new Error('RPC getislocks: Up to 100 txids only');
          return ids.map((id) => (node.locks.has(id) ? { txid: id, inputs: [], cycleHash: '00', signature: '00', hex: '00' } : 'None'));
        case 'getrawtransaction':
          if (node.mempool.has(ids[0])) return rawTx(ids[0]);
          if (node.mined.has(ids[0])) return { ...rawTx(ids[0]), blockhash: 'b'.repeat(64), height: node.mined.get(ids[0]), confirmations: 1 };
          if (node.replaced.has(ids[0])) return { ...rawTx(ids[0]), blockhash: node.replaced.get(ids[0]), height: -1, confirmations: 0 };
          throw new Error('RPC getrawtransaction: No such mempool or blockchain transaction');
        case 'getmempoolentry': {
          const entry = node.mempool.get(ids[0]);
          if (!entry) throw new Error('RPC getmempoolentry: Transaction not in mempool');
          return {
            vsize: 226, time: entry.time, height: 150_000,
            ...(entry.feeCoin === undefined ? {} : { fees: { base: entry.feeCoin, modified: entry.feeCoin } }),
            instantlock: entry.instantlock ?? (node.locks.has(ids[0]) ? 'true' : 'false'),
          };
        }
        default: throw new Error(`RPC ${method} is not part of this test`);
      }
    }) as never);

    // The database holds the transaction that the first input spends, and not the second one's.
    vi.spyOn(Transaction, 'find').mockImplementation(((filter: { txid: { $in: string[] } }) => ({
      select: () => ({
        lean: async () => (filter.txid.$in.includes(FUNDING)
          ? [{ txid: FUNDING, vout: [{ n: 0, valueSat: 5 }, { n: 1, valueSat: '2000000000', scriptPubKey: { addresses: [ADDRESS] } }] }]
          : []),
      }),
    })) as never);
  });

  afterEach(() => {
    watch.stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('a transaction the node does not know', () => {
    it('is "not known", and the node is never asked for it on its own', async () => {
      expect(await view(txid(1))).toEqual({ known: false, node: 'not-known' });

      expect(methods()).toEqual(['getblockhash', 'getblock', 'gettxchainlocks', 'getislocks']);
      expect(calls('gettxchainlocks')[0].ids).toEqual([txid(1)]);
    });

    it('turns up as soon as the node has it, and the open pages are told', async () => {
      await view(txid(1));
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      await tick();

      expect(published).toEqual([txid(1)]);
      expect(pending(await view(txid(1))).live.state).toBe('mempool');
    });
  });

  describe('a transaction that waits in the mempool', () => {
    beforeEach(() => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
    });

    it('comes with its outputs, the inputs the database knows, the fee and the time the node first saw it', async () => {
      const tx = pending(await view(txid(1)));

      expect(tx).toMatchObject({
        txid: txid(1), pending: true, confirmations: 0, version: 2, size: 226, locktime: 0, isCoinbase: false,
        totalValueOutSat: '1250000001', totalValueOut: 12.50000001, feeSat: '10000', fee: 0.0001, isDonation: false,
      });
      expect(tx.vout).toEqual([
        { n: 0, valueSat: '1250000000', value: 12.5, scriptPubKey: { asm: 'a', hex: '76', type: 'pubkeyhash', addresses: [ADDRESS] } },
        { n: 1, valueSat: '1', value: 0.00000001, scriptPubKey: { asm: 'b', hex: '76', type: 'pubkeyhash', addresses: [ADDRESS, 'DSecond'] } },
      ]);
      // The second input spends an output the database does not hold: no amount, and no total.
      expect(tx.vin).toEqual([
        { txid: FUNDING, vout: 1, scriptSig: { asm: 'sig', hex: '00' }, sequence: 4294967295, valueSat: '2000000000', value: 20, address: ADDRESS },
        { txid: txid(0xbeef), vout: 0, scriptSig: { asm: 'sig', hex: '00' }, sequence: 4294967295 },
      ]);
      expect(tx).not.toHaveProperty('totalValueInSat');
      expect(tx).not.toHaveProperty('totalValueIn');
      expect(tx).not.toHaveProperty('blockheight');
      expect(tx).not.toHaveProperty('blockhash');
      expect(tx).not.toHaveProperty('blocktime');
      expect(tx.live).toEqual({
        firstSeenAt: 1_797_854_400, instantLock: 'none-seen', state: 'mempool',
        checkedAt: Math.floor(Date.now() / 1000) - 1, stale: false,
      });
      expect(txLiveSchema.safeParse(tx.live).success).toBe(true);
    });

    it('keeps every digit of an amount that a JavaScript number cannot hold', async () => {
      // 2^53 + 1 satoshis: the node client hands such an amount over as text.
      const { vout, ...rest } = rawTx(txid(1));
      node.override.set('getrawtransaction', () => ({
        ...rest, vout: [{ ...vout[0], value: 90_071_992.54740993, valueSat: '9007199254740993' }, vout[1]],
      }));

      const tx = pending(await view(txid(1)));

      expect(tx.vout?.map((output) => output.valueSat)).toEqual(['9007199254740993', '1']);
      expect(tx.totalValueOutSat).toBe('9007199254740994');
    });

    it('has no fee when the node gives none and an input is not known', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400 });

      const tx = pending(await view(txid(1)));

      expect(tx).not.toHaveProperty('feeSat');
      expect(tx).not.toHaveProperty('fee');
    });

    it('gives no amount for an input whose stored output is not at its own place', async () => {
      // The database gives the spent transaction's outputs in another order than the chain has them.
      vi.mocked(Transaction.find).mockImplementation((() => ({
        select: () => ({
          lean: async () => [{ txid: FUNDING, vout: [{ n: 1, valueSat: '2000000000', scriptPubKey: { addresses: [ADDRESS] } }, { n: 0, valueSat: 5 }] }],
        }),
      })) as never);

      const tx = pending(await view(txid(1)));

      expect(tx.vin?.[0]).toEqual({ txid: FUNDING, vout: 1, scriptSig: { asm: 'sig', hex: '00' }, sequence: 4294967295 });
      expect(tx).not.toHaveProperty('totalValueInSat');
    });

    it('is fetched once when a page asks for it, and again a minute later, not with every read', async () => {
      await view(txid(1));
      for (let read = 0; read < 10; read += 1) {
        await vi.advanceTimersByTimeAsync(4_000);
        await tick();
      }
      await view(txid(1));
      const inTheFirstMinute = [calls('getrawtransaction').length, calls('getmempoolentry').length];
      await vi.advanceTimersByTimeAsync(10_000);
      await tick();

      expect(inTheFirstMinute).toEqual([1, 1]);
      expect(calls('getrawtransaction')).toHaveLength(2);
      expect(calls('getmempoolentry')).toHaveLength(2);
      // What it is made of is put together once: its inputs are read from the database once.
      expect(Transaction.find).toHaveBeenCalledTimes(1);
      expect(published).toEqual([]);
    });

    it('is fetched again by the next read when the node did not give it the first time', async () => {
      node.override.set('getrawtransaction', () => { throw new Error('RPC getrawtransaction: timeout'); });
      const first = pending(await view(txid(1)));
      node.override.clear();
      await tick();
      const second = pending(await view(txid(1)));

      expect(first).toEqual({ txid: txid(1), pending: true, confirmations: 0, live: expect.objectContaining({ state: 'mempool', firstSeenAt: null }) });
      expect(second.vout).toHaveLength(2);
      expect(published).toEqual([txid(1)]);
    });

    it('says what a special transaction does before a block holds it', async () => {
      const waiting = { ...rawTx(txid(1)), version: 3, type: 4, proUpRevTx: { version: 2, proTxHash: txid(0xabc), reason: 1, inputsHash: txid(0) } };
      node.override.set('getrawtransaction', () => waiting);

      expect(pending(await view(txid(1)))).toMatchObject({ txType: 4, special: { kind: 'revoke', proTxHash: txid(0xabc), reason: 'end-of-service' } });
    });

    it('does not take a transaction the node gave under another id', async () => {
      node.override.set('getrawtransaction', () => rawTx(txid(2)));

      const tx = pending(await view(txid(1)));

      expect(tx).not.toHaveProperty('vout');
    });
  });

  describe('the InstantSend lock', () => {
    beforeEach(() => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
    });

    it('is "none seen" while the node holds none, then locked, and stays locked when the node forgets it', async () => {
      const waiting = pending(await view(txid(1))).live.instantLock;
      node.locks.add(txid(1));
      await tick();
      const locked = pending(await view(txid(1))).live.instantLock;
      node.locks.clear();
      await tick();
      const later = pending(await view(txid(1))).live.instantLock;

      expect([waiting, locked, later]).toEqual(['none-seen', 'locked', 'locked']);
      expect(published).toEqual([txid(1)]);
    });

    it.each([
      ['"true"', 'true', 'locked'],
      ['"false"', 'false', 'none-seen'],
      ['"unknown"', 'unknown', 'none-seen'],
    ])('reads the mempool entry\'s word %s as a word, not as yes', async (_word, instantlock, expected) => {
      node.mempool.set(txid(1), { time: 1_797_854_400, instantlock });

      expect(pending(await view(txid(1))).live.instantLock).toBe(expected);
    });

    it('stays unknown for a transaction first met in a block: the node may have forgotten its lock', async () => {
      node.mempool.clear();
      node.mined.set(txid(1), 150_001);

      expect(pending(await view(txid(1))).live).toMatchObject({ state: 'mined', minedHeight: 150_001, instantLock: 'unknown', firstSeenAt: null });
    });
  });

  describe('a transaction that leaves the mempool', () => {
    beforeEach(() => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
    });

    it('is "left the mempool" while the node reports no block for it, and keeps what was fetched', async () => {
      await view(txid(1));
      node.mempool.clear();
      await tick();
      const tx = pending(await view(txid(1)));

      expect(tx.live).toMatchObject({ state: 'left-mempool', firstSeenAt: 1_797_854_400, instantLock: 'none-seen' });
      expect(tx.live).not.toHaveProperty('minedHeight');
      expect(tx.vout).toHaveLength(2);
      expect(published).toEqual([txid(1)]);
    });

    it('is "mined" with the height when the node reports its block', async () => {
      await view(txid(1));
      node.mempool.clear();
      node.mined.set(txid(1), 150_002);
      await tick();

      expect(pending(await view(txid(1))).live).toMatchObject({ state: 'mined', minedHeight: 150_002 });
    });

    it('is waiting again when it comes back to the mempool', async () => {
      await view(txid(1));
      node.mempool.clear();
      node.mined.set(txid(1), 150_002);
      await tick();
      node.mined.clear();
      node.mempool.set(txid(1), { time: 1_797_854_999, feeCoin: 0.0001 });
      await tick();
      const live = pending(await view(txid(1))).live;

      expect(live.state).toBe('mempool');
      expect(live).not.toHaveProperty('minedHeight');
    });
  });

  describe('a transaction of a block that was replaced', () => {
    const OLD_BLOCK = 'a'.repeat(64);
    /** Twelve reads of the background task, five seconds apart: a minute. */
    async function aMinuteOfReads() {
      for (let read = 0; read < 12; read += 1) {
        await vi.advanceTimersByTimeAsync(4_000);
        await tick();
      }
    }

    it('is not waiting, though the node calls it "mempool": it comes with the block it was in', async () => {
      node.replaced.set(txid(1), OLD_BLOCK);

      expect(await view(txid(1))).toEqual({ known: false, node: 'not-known' });
      expect(calls('getrawtransaction')).toHaveLength(1);
      // The node has no mempool entry for it and would answer with an error: it is not asked.
      expect(calls('getmempoolentry')).toHaveLength(0);
    });

    it('is fetched again a minute later, not with every read', async () => {
      node.replaced.set(txid(1), OLD_BLOCK);
      await view(txid(1));
      for (let read = 0; read < 10; read += 1) {
        await vi.advanceTimersByTimeAsync(4_000);
        await tick();
      }
      const inTheFirstMinute = calls('getrawtransaction').length;
      await aMinuteOfReads();

      expect(inTheFirstMinute).toBe(1);
      expect(calls('getrawtransaction')).toHaveLength(2);
      expect(await view(txid(1))).toEqual({ known: false, node: 'not-known' });
      expect(published).toEqual([]);
    });

    it('is fetched again by the next read after the clock was set back', async () => {
      node.replaced.set(txid(1), OLD_BLOCK);
      await view(txid(1));
      vi.setSystemTime(Date.now() - 3_600_000);
      await tick();

      expect(calls('getrawtransaction')).toHaveLength(2);
    });

    it('waits again once the node has it back in its mempool', async () => {
      node.replaced.set(txid(1), OLD_BLOCK);
      await view(txid(1));
      // Sent again: the node reports it the same way as before.
      node.mempool.set(txid(1), { time: 1_797_855_000, feeCoin: 0.0001 });
      await aMinuteOfReads();
      const tx = pending(await view(txid(1)));

      expect(tx.live).toMatchObject({ state: 'mempool', firstSeenAt: 1_797_855_000, instantLock: 'none-seen' });
      expect(tx.vout).toHaveLength(2);
      expect(published).toEqual([txid(1)]);
    });

    it('that waited before is "left the mempool", with what was fetched while it waited', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      await view(txid(1));
      node.mempool.clear();
      node.mined.set(txid(1), 150_002);
      await tick();
      // Its block is replaced, and the new chain does not let it back into the mempool.
      node.mined.clear();
      node.replaced.set(txid(1), OLD_BLOCK);
      await tick();
      const tx = pending(await view(txid(1)));

      expect(tx.live).toMatchObject({ state: 'left-mempool', firstSeenAt: 1_797_854_400 });
      expect(tx.live).not.toHaveProperty('minedHeight');
      expect(tx.vout).toHaveLength(2);
      expect(published).toEqual([txid(1), txid(1)]);
    });

    it('that was seen waiting, and whose block came and went between two reads, does not stay a waiting one', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      await view(txid(1));
      // A block took it in and was replaced, and the new chain does not let it back into the
      // mempool. No read saw the block, and the node goes on calling the transaction "mempool".
      node.mempool.clear();
      node.replaced.set(txid(1), OLD_BLOCK);
      await tick();
      const soonAfter = pending(await view(txid(1))).live.state;
      await aMinuteOfReads();
      const tx = pending(await view(txid(1)));

      expect(soonAfter).toBe('mempool');
      expect(tx.live).toMatchObject({ state: 'left-mempool', firstSeenAt: 1_797_854_400, stale: false });
      expect(tx.vout).toHaveLength(2);
      expect(published).toEqual([txid(1)]);
    });

    it('is asked about anew after the database held it: what the node said before its block does not count', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      await view(txid(1));
      // A block took it, the route found it in the database, and seconds later that block was
      // replaced while the node could not be asked.
      node.mempool.clear();
      watch.observed(txid(1));
      node.down = true;

      expect(await view(txid(1))).toEqual({ known: false, node: 'unavailable' });
    });

    it('is not taken for a waiting one after the database held it', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      await view(txid(1));
      // A block took it and the route found it in the database; then that block was replaced.
      node.mempool.clear();
      watch.observed(txid(1));
      await tick();
      node.replaced.set(txid(1), OLD_BLOCK);
      await vi.advanceTimersByTimeAsync(20_000);

      expect(pending(await view(txid(1))).live).toMatchObject({ state: 'left-mempool', stale: false });
    });

    it('keeps the time it was first seen when it returns to the mempool after its block was replaced', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      await view(txid(1));
      node.mempool.clear();
      node.mined.set(txid(1), 150_002);
      await tick();
      node.mined.clear();
      node.mempool.set(txid(1), { time: 1_797_855_000, feeCoin: 0.0001 });
      await tick();

      expect(pending(await view(txid(1))).live).toMatchObject({ state: 'mempool', firstSeenAt: 1_797_854_400 });
      expect(calls('getrawtransaction')).toHaveLength(2);
    });

    it('is "mined" when its block joined the chain between the node\'s two answers', async () => {
      node.mined.set(txid(1), 150_003);
      node.override.set('gettxchainlocks', (params) => (params[0] as string[]).map(() => ({ height: -1, chainlock: false, mempool: true })));

      expect(pending(await view(txid(1))).live).toMatchObject({ state: 'mined', minedHeight: 150_003, instantLock: 'unknown' });
    });
  });

  describe('telling the open pages', () => {
    it('says nothing while nothing changes, and nothing for the read a first request waits for', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      await view(txid(1));
      await tick();
      await tick();

      expect(published).toEqual([]);
    });

    it('tells of a transaction that turns up after its page was told the node could not be asked', async () => {
      node.down = true;
      const first = await view(txid(1));
      node.down = false;
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      await tick();

      expect(first).toEqual({ known: false, node: 'unavailable' });
      expect(published).toEqual([txid(1)]);
    });

    it('tells of it also when the page got its answer while the node was still being read', async () => {
      // The node answers after three seconds: the request has given up half a second before.
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      node.override.set('gettxchainlocks', (params) => new Promise((resolve) => {
        setTimeout(() => resolve((params[0] as string[]).map(() => ({ height: -1, chainlock: false, mempool: true }))), 3_000);
      }));
      let first: TxWatchAnswer | undefined;
      void watch.view(txid(1)).then((value) => { first = value; });
      await vi.advanceTimersByTimeAsync(2_500);
      const early = first;
      await vi.advanceTimersByTimeAsync(1_000);

      expect(early).toEqual({ known: false, node: 'unavailable' });
      expect(published).toEqual([txid(1)]);
    });
  });

  describe('the work the node gets', () => {
    it('asks about 100 transactions in one call of each kind, and about 101 in two', async () => {
      const first = Array.from({ length: 100 }, (_, index) => txid(1_000 + index));
      await viewAll(first);

      expect(calls('gettxchainlocks').map((call) => call.ids.length)).toEqual([100]);
      expect(calls('getislocks').map((call) => call.ids.length)).toEqual([100]);

      node.calls = [];
      await view(txid(2_000));
      await tick();

      expect(calls('gettxchainlocks').map((call) => call.ids.length)).toEqual([1, 100, 1]);
      expect(calls('getislocks').map((call) => call.ids.length)).toEqual([1, 100, 1]);
    });

    it('costs the same for fifty requests as for one, for one transaction and for fifty', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      await view(txid(1));
      const one = methods();

      watch = new TxWatchService();
      node.calls = [];
      await viewAll(Array.from({ length: 50 }, () => txid(1)));
      const fiftyOnOne = methods();

      watch = new TxWatchService();
      node.calls = [];
      await viewAll(Array.from({ length: 50 }, (_, index) => txid(3_000 + index)));
      const fiftyOnFifty = methods();

      expect(one).toEqual(['getblockhash', 'getblock', 'gettxchainlocks', 'getislocks', 'getrawtransaction', 'getmempoolentry']);
      expect(fiftyOnOne).toEqual(one);
      // Fifty transactions the node does not have: still one call of each kind, and none on their own.
      expect(fiftyOnFifty).toEqual(['getblockhash', 'getblock', 'gettxchainlocks', 'getislocks']);
    });

    it('is the same every five seconds with fifty viewers as with one', async () => {
      /** What the node is asked in two minutes of polling viewers and background reads. */
      async function twoMinutes(viewers: number) {
        watch = new TxWatchService();
        await view(txid(1));
        node.calls = [];
        for (let second = 0; second < 120; second += 5) {
          const read = watch.refresh();
          const answers = Promise.all(Array.from({ length: viewers }, () => watch.view(txid(1))));
          await vi.advanceTimersByTimeAsync(5_000);
          await Promise.all([read, answers]);
        }
        return methods();
      }
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      const one = await twoMinutes(1);
      const fifty = await twoMinutes(50);

      // Twenty-four reads of two calls each, and the transaction is fetched again once, a minute on.
      const count = (method: string) => one.filter((called) => called === method).length;
      expect(['gettxchainlocks', 'getislocks', 'getrawtransaction', 'getmempoolentry'].map(count)).toEqual([24, 24, 1, 1]);
      expect(one).toHaveLength(50);
      expect(fifty).toEqual(one);
    });

    it('does not ask again for a request while the last answer is current', async () => {
      await view(txid(1));
      node.calls = [];
      await vi.advanceTimersByTimeAsync(13_000);
      await view(txid(1));

      expect(node.calls).toEqual([]);
    });

    it('answers a request at once while the last answer is current: there is no read to wait for', async () => {
      await watch.view(txid(1));
      let answered = false;
      void watch.view(txid(1)).then(() => { answered = true; });
      // No time passes. A read would start a second after the last one at the earliest.
      await vi.advanceTimersByTimeAsync(0);

      expect(answered).toBe(true);
    });

    it('starts the next read no sooner than a second after the last one', async () => {
      await watch.view(txid(1));
      node.calls = [];
      const next = watch.view(txid(2));
      await vi.advanceTimersByTimeAsync(900);
      const early = node.calls.length;
      await vi.advanceTimersByTimeAsync(100);
      await next;

      expect(early).toBe(0);
      // Only the new transaction is asked about: the first one's answer is still current.
      expect(calls('gettxchainlocks').map((call) => call.ids)).toEqual([[txid(2)]]);
    });

    it('fetches at most twenty waiting transactions in one read, and the rest in the next', async () => {
      const ids = Array.from({ length: 25 }, (_, index) => txid(4_000 + index));
      ids.forEach((id) => node.mempool.set(id, { time: 1_797_854_400, feeCoin: 0.0001 }));
      await viewAll(ids);
      const first = calls('getrawtransaction').length;
      await tick();

      expect(first).toBe(20);
      expect(calls('getrawtransaction')).toHaveLength(25);
    });

    it('fetches a transaction no page has seen yet before the ones it fetches again', async () => {
      const ids = Array.from({ length: 20 }, (_, index) => txid(5_000 + index));
      [...ids, txid(1)].forEach((id) => node.mempool.set(id, { time: 1_797_854_400, feeCoin: 0.0001 }));
      await viewAll(ids);
      await vi.advanceTimersByTimeAsync(60_000);
      // The twenty are due again and a page asks for a new one: twenty-one, for a read that fetches twenty.
      const tx = pending(await view(txid(1)));

      expect(tx.vout).toHaveLength(2);
    });

    it('leaves the genesis coinbase out of the calls, which the node would refuse as a whole', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      const [genesis, other] = await viewAll([GENESIS_TXID, txid(1)]);

      expect(genesis).toEqual({ known: false, node: 'not-known' });
      expect(pending(other).live.state).toBe('mempool');
      expect(calls('gettxchainlocks').map((call) => call.ids)).toEqual([[txid(1)]]);
      expect(calls('getblockhash')).toHaveLength(1);
    });
  });

  describe('the list of followed transactions', () => {
    it('drops a transaction ten minutes after the last request for it', async () => {
      await view(txid(1));
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await view(txid(2));
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
      node.calls = [];
      await tick();

      expect(calls('gettxchainlocks').map((call) => call.ids)).toEqual([[txid(2)]]);
    });

    it('holds 500 transactions; the one asked for longest ago makes room for a new one', async () => {
      await view(txid(1));
      await vi.advanceTimersByTimeAsync(1_000);
      await viewAll(Array.from({ length: 499 }, (_, index) => txid(5_000 + index)));
      await vi.advanceTimersByTimeAsync(1_000);
      await view(txid(9_999));
      node.calls = [];
      await tick();
      const asked = calls('gettxchainlocks').flatMap((call) => call.ids);

      expect(asked).toHaveLength(500);
      expect(asked).not.toContain(txid(1));
      expect(asked).toContain(txid(9_999));
    });

    it('stops asking about a transaction the database holds, and asks again when it does not', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      node.locks.add(txid(1));
      await view(txid(1));

      // A block took it; the route found it in the database.
      node.mempool.clear();
      const seen = watch.observed(txid(1));
      node.calls = [];
      await tick();
      const whileStored = node.calls.length;

      // The block was replaced, and the transaction waits again.
      node.mempool.set(txid(1), { time: 1_797_855_000, feeCoin: 0.0001 });
      await vi.advanceTimersByTimeAsync(20_000);
      const again = pending(await view(txid(1)));

      expect(seen).toEqual({ firstSeenAt: 1_797_854_400, instantLock: 'locked' });
      expect(txLiveSchema.safeParse(seen).success).toBe(true);
      expect(whileStored).toBe(0);
      expect(again.live).toMatchObject({ state: 'mempool', stale: false, instantLock: 'locked' });
    });

    it('has nothing to say of a stored transaction it never followed, and does not start to follow it', async () => {
      expect(watch.observed(txid(1))).toBeUndefined();
      await tick();

      expect(node.calls).toEqual([]);
    });

    it('has nothing to say of a stored transaction the node never had while it was followed', async () => {
      await view(txid(1));

      expect(watch.observed(txid(1))).toBeUndefined();
    });
  });

  describe('when the node cannot be asked', () => {
    it('keeps the last state of a followed transaction and marks it stale once it is too old', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      const checkedAt = pending(await view(txid(1))).live.checkedAt;
      node.down = true;
      await vi.advanceTimersByTimeAsync(10_000);
      const stillCurrent = pending(await view(txid(1))).live;
      await vi.advanceTimersByTimeAsync(5_000);
      const stale = pending(await view(txid(1)));

      expect(stillCurrent).toMatchObject({ state: 'mempool', stale: false, checkedAt });
      expect(stale.live).toMatchObject({ state: 'mempool', stale: true, checkedAt });
      expect(stale.vout).toHaveLength(2);
    });

    it('says "unavailable", not "not known", of a transaction it could not ask about', async () => {
      node.down = true;

      expect(await view(txid(1))).toEqual({ known: false, node: 'unavailable' });
    });

    it('says "unavailable" of a transaction that was not known once that answer is too old', async () => {
      await view(txid(1));
      node.down = true;
      await vi.advanceTimersByTimeAsync(16_000);

      expect(await view(txid(1))).toEqual({ known: false, node: 'unavailable' });
    });

    it('answers a request after two and a half seconds when the node does not answer', async () => {
      node.override.set('gettxchainlocks', () => new Promise(() => undefined));
      let answer: TxWatchAnswer | undefined;
      void watch.view(txid(1)).then((value) => { answer = value; });
      await vi.advanceTimersByTimeAsync(2_400);
      const early = answer;
      await vi.advanceTimersByTimeAsync(100);

      expect(early).toBeUndefined();
      expect(answer).toEqual({ known: false, node: 'unavailable' });
    });

    it('is current again with the first read that works', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      await view(txid(1));
      node.down = true;
      await vi.advanceTimersByTimeAsync(20_000);
      node.down = false;

      expect(pending(await view(txid(1))).live.stale).toBe(false);
    });

    it.each([
      ['fewer answers than ids', 'gettxchainlocks', () => []],
      ['an answer that is not a list', 'gettxchainlocks', () => ({ height: -1 })],
      ['a height that is not a number', 'gettxchainlocks', (params: unknown[]) => (params[0] as string[]).map(() => ({ height: '5', chainlock: false, mempool: false }))],
      ['a lock for another transaction', 'getislocks', (params: unknown[]) => (params[0] as string[]).map(() => ({ txid: txid(77) }))],
      ['fewer locks than ids', 'getislocks', () => []],
    ])('takes nothing from a read with %s', async (_what, method, answer) => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      node.override.set(method, answer);

      expect(await view(txid(1))).toEqual({ known: false, node: 'unavailable' });
    });

    it('takes nothing of a group of answers in which one lock is for another transaction', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      node.mempool.set(txid(2), { time: 1_797_854_400, feeCoin: 0.0001 });
      node.override.set('getislocks', (params) => (params[0] as string[]).map((id, index) => (index === 0 ? 'None' : { txid: txid(77), for: id })));

      expect(await viewAll([txid(1), txid(2)])).toEqual([
        { known: false, node: 'unavailable' },
        { known: false, node: 'unavailable' },
      ]);
      expect(calls('getrawtransaction')).toHaveLength(0);
    });

    it('tells the open pages what a read changed before it failed', async () => {
      const ids = Array.from({ length: 101 }, (_, index) => txid(7_000 + index));
      await viewAll(ids);
      // The first hundred are answered; the call for the last one fails.
      node.mempool.set(ids[0], { time: 1_797_854_400, feeCoin: 0.0001 });
      node.override.set('gettxchainlocks', (params) => {
        const asked = params[0] as string[];
        if (asked.includes(ids[100])) throw new Error('RPC gettxchainlocks: timeout');
        return asked.map((id) => ({ height: -1, chainlock: false, mempool: node.mempool.has(id) }));
      });
      await vi.advanceTimersByTimeAsync(4_000);
      await tick();

      expect(published).toEqual([ids[0]]);
    });

    it('does not count an answer dated after the present: the clock was set back', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      await view(txid(1));
      vi.setSystemTime(new Date('2026-12-21T11:00:00Z'));
      node.down = true;

      expect(pending(await view(txid(1))).live.stale).toBe(true);
    });

    it('reads the node again within a second after the clock was set back', async () => {
      node.mempool.set(txid(1), { time: 1_797_854_400, feeCoin: 0.0001 });
      await view(txid(1));
      vi.setSystemTime(new Date('2026-12-21T11:00:00Z'));
      node.calls = [];

      const live = pending(await view(txid(1))).live;

      // The last fetch of the transaction is dated after the present too: it is fetched again.
      expect(methods()).toEqual(['gettxchainlocks', 'getislocks', 'getrawtransaction', 'getmempoolentry']);
      expect(live).toMatchObject({ state: 'mempool', stale: false });
    });
  });
});
