import express from 'express';
import request from 'supertest';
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
    jest.spyOn(rpcService, 'getRawTransaction').mockResolvedValue({
      fee: 0.1,
      size: 220,
      time: 1_700_000_000,
      vout: [{ value: 1.25 }],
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
    expect(res.body.data.txs[0]).toMatchObject({
      txid: 'tx1',
    });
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
    jest.spyOn(rpcService, 'getRawTransaction').mockResolvedValue({ vout });

    const res = await request(app).get('/api/mempool').query({ limit });

    expect(res.body.data.txs[0].totalValueOut).toBe(total);
  });
});
