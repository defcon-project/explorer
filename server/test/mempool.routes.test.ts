import express from 'express';
import request from 'supertest';
import { vi } from 'vitest';
import mempoolRoutes from '../src/routes/mempool.routes';
import { rpcService } from '../src/services/rpc.service';

describe('mempool routes', () => {
  const app = express();
  app.use('/api/mempool', mempoolRoutes);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('GET /api/mempool returns 400 for invalid limit', async () => {
    const res = await request(app).get('/api/mempool').query({ limit: 0 });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'BAD_REQUEST' },
    });
  });

  it('GET /api/mempool returns 503 when RPC fails', async () => {
    jest.spyOn(rpcService, 'getMempoolInfo').mockRejectedValue(new Error('rpc down'));
    jest.spyOn(rpcService, 'getRawMemPool').mockResolvedValue([]);

    const res = await request(app).get('/api/mempool').query({ limit: 6 });

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'SERVICE_UNAVAILABLE' },
    });
  });

  it('GET /api/mempool returns mempool info with sampled tx data', async () => {
    jest.spyOn(rpcService, 'getMempoolInfo').mockResolvedValue({
      size: 2,
      bytes: 1234,
      usage: 2048,
    });
    jest.spyOn(rpcService, 'getRawMemPool').mockResolvedValue(['tx1', 'tx2']);
    jest.spyOn(rpcService, 'getMempoolEntry').mockResolvedValue({
      fees: { base: 0.1 },
      vsize: 220,
      time: 1_700_000_000,
    });
    jest.spyOn(rpcService, 'getRawTransactionMulti').mockResolvedValue({
      tx1: { size: 220, vout: [{ value: 1.25 }] },
      tx2: { size: 220, vout: [{ value: 2.5 }] },
    });

    const res = await request(app).get('/api/mempool').query({ limit: 5 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.info).toMatchObject({
      size: 2,
      bytes: 1234,
      usage: 2048,
    });
    expect(res.body.data.txs).toHaveLength(2);
    expect(res.body.data.txs[0]).toEqual({ txid: 'tx1', fee: 0.1, size: 220, time: 1_700_000_000, totalValueOut: 1.25 });
    expect(res.body.data.txs[1]).toMatchObject({ txid: 'tx2', totalValueOut: 2.5 });
  });

  // The route keeps an answer per limit, so each case asks with its own.
  it.each([
    ['small amounts', 11, [{ value: 0.1, valueSat: 10_000_000 }, { value: 0.2, valueSat: 20_000_000 }], 0.3],
    // The first is 2^53 + 1 satoshis, which the node client hands over as text.
    ['a very large amount', 12, [{ value: 90_071_992.54740993, valueSat: '9007199254740993' }, { value: 0.00000001, valueSat: 1 }], 90_071_992.54740994],
    ['amounts without satoshis', 13, [{ value: 0.1 }, { value: 0.2 }], 0.3],
  ])('GET /api/mempool adds up %s in whole satoshis', async (_name, limit, vout, total) => {
    jest.spyOn(rpcService, 'getMempoolInfo').mockResolvedValue({ size: 1 });
    jest.spyOn(rpcService, 'getRawMemPool').mockResolvedValue(['tx1']);
    jest.spyOn(rpcService, 'getMempoolEntry').mockResolvedValue({});
    jest.spyOn(rpcService, 'getRawTransactionMulti').mockResolvedValue({ tx1: { vout } });

    const res = await request(app).get('/api/mempool').query({ limit });

    expect(res.body.data.txs[0].totalValueOut).toBe(total);
  });
});

describe('the amounts of the waiting transactions', () => {
  const ENTRY = { fees: { base: 0.1 }, vsize: 220, time: 1_700_000_000 };
  const TXIDS = Array.from({ length: 10 }, (_, n) => `tx${n}`);

  /** The route with nothing kept from an earlier question, beside the node client it asks. */
  async function freshRoute(txids: string[]) {
    vi.resetModules();
    const { default: routes } = await import('../src/routes/mempool.routes');
    const { rpcService: node } = await import('../src/services/rpc.service');
    vi.spyOn(node, 'getMempoolInfo').mockResolvedValue({ size: txids.length });
    vi.spyOn(node, 'getRawMemPool').mockResolvedValue(txids);
    vi.spyOn(node, 'getMempoolEntry').mockResolvedValue(ENTRY);
    const app = express();
    app.use('/api/mempool', routes);
    return {
      node,
      single: vi.spyOn(node, 'getRawTransaction').mockRejectedValue(new Error('not to be asked')),
      list: async () => {
        const res = await request(app).get('/api/mempool').query({ limit: 30 });
        expect(res.status).toBe(200);
        return res.body.data.txs as Array<{ txid: string; fee?: number; size?: number; time?: number; totalValueOut?: number | null }>;
      },
    };
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('come from one question about the first eight, not from one for each', async () => {
    const { node, single, list } = await freshRoute(TXIDS);
    const multi = vi.spyOn(node, 'getRawTransactionMulti').mockImplementation(async (txids: string[]) =>
      Object.fromEntries(txids.map((txid) => [txid, { vout: [{ value: Number(txid.slice(2)) + 1 }] }]))
    );

    const txs = await list();

    expect(multi.mock.calls).toEqual([[TXIDS.slice(0, 8)]]);
    expect(single).not.toHaveBeenCalled();
    expect(txs.map(({ txid, totalValueOut }) => [txid, totalValueOut])).toEqual(
      TXIDS.map((txid, n) => [txid, n < 8 ? n + 1 : null])
    );
  });

  it('are missing only for the one the node no longer has', async () => {
    const { node, list } = await freshRoute(['tx0', 'tx1', 'tx2']);
    // What Core gives for a transaction it does not find; an answer can also lack one.
    vi.spyOn(node, 'getRawTransactionMulti').mockResolvedValue({ tx0: 'None', tx1: { vout: [{ value: 7 }] } });

    expect(await list()).toEqual([
      { txid: 'tx0', fee: 0.1, size: 220, time: 1_700_000_000, totalValueOut: null },
      { txid: 'tx1', fee: 0.1, size: 220, time: 1_700_000_000, totalValueOut: 7 },
      { txid: 'tx2', fee: 0.1, size: 220, time: 1_700_000_000, totalValueOut: null },
    ]);
  });

  it.each([
    ['cannot be read', async () => { throw new Error('RPC getrawtransactionmulti: Method not found'); }],
    ['are no list', async () => null as never],
  ])('are left out when they %s; the list itself still comes', async (_name, answer) => {
    const { node, list } = await freshRoute(['tx0', 'tx1']);
    vi.spyOn(node, 'getRawTransactionMulti').mockImplementation(answer);

    expect(await list()).toEqual(['tx0', 'tx1'].map((txid) => ({ txid, fee: 0.1, size: 220, time: 1_700_000_000, totalValueOut: null })));
  });

  it('are not shown for a transaction that has left the mempool', async () => {
    const { node, list } = await freshRoute(['tx0', 'tx1']);
    vi.spyOn(node, 'getMempoolEntry').mockImplementation(async (txid: string) => {
      if (txid === 'tx0') throw new Error('RPC getmempoolentry: Transaction not in mempool');
      return ENTRY;
    });
    vi.spyOn(node, 'getRawTransactionMulti').mockResolvedValue({ tx0: { vout: [{ value: 3 }] }, tx1: { vout: [{ value: 7 }] } });

    expect(await list()).toEqual([{ txid: 'tx0' }, expect.objectContaining({ txid: 'tx1', totalValueOut: 7 })]);
  });

  it('are not asked for when nothing waits', async () => {
    const { node, list } = await freshRoute([]);
    const multi = vi.spyOn(node, 'getRawTransactionMulti').mockResolvedValue({});

    expect(await list()).toEqual([]);
    expect(multi).not.toHaveBeenCalled();
  });
});
