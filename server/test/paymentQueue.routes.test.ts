import express from 'express';
import request from 'supertest';
import { masternodePaymentQueueApiResponseSchema } from '@defcon/shared/dist/contracts';
import masternodesV1Routes from '../src/routes/v1/masternodes.v1.routes';
import { Block } from '../src/models/Block';
import { bumpChainEpoch } from '../src/services/chainEpoch.service';
import { getChainTip } from '../src/services/chainTip.service';
import { getEnrichedNodes } from '../src/services/masternode.service';
import { rpcService } from '../src/services/rpc.service';
import { resolveV231ActivationHeight } from '../src/services/v231Activation.service';

vi.mock('../src/services/masternode.service', () => ({ getEnrichedNodes: vi.fn() }));
vi.mock('../src/services/chainTip.service', () => ({ getChainTip: vi.fn(), invalidateChainTip: vi.fn() }));
vi.mock('../src/services/v231Activation.service', () => ({ resolveV231ActivationHeight: vi.fn() }));

const TIP = { height: 192_000, time: 1_798_000_000, hash: '11'.repeat(32) };
const hash = (name: string) => name.padStart(64, '0');
const registered = (name: string, lastPaidHeight: number, state: Record<string, unknown> = {}) => ({
  type: 'Regular', proTxHash: hash(name),
  state: { registeredHeight: 100, lastPaidHeight, PoSeRevivedHeight: -1, PoSeBanHeight: -1, dslBanHeight: -1, rewardSuspended: false, ...state },
});
const LIST = [
  registered('a', 191_990),
  registered('b', 191_950),
  registered('c', 191_900, { PoSeBanHeight: 191_960 }),
  registered('d', 191_970),
];

function mockBlockTimes(times: Record<number, number>) {
  return vi.spyOn(Block, 'find').mockReturnValue({
    select: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(Object.entries(times).map(([height, time]) => ({ height: Number(height), time }))),
  } as never);
}

describe('GET /api/v1/masternodes/payment-queue', () => {
  const app = express();
  app.use('/api/v1/masternodes', masternodesV1Routes);
  const read = () => request(app).get('/api/v1/masternodes/payment-queue');
  const entry = (body: { data: { entries: Array<{ proTxHash: string }> } }, name: string) =>
    body.data.entries.find((item) => item.proTxHash === hash(name));

  beforeEach(() => {
    // A new epoch empties the cache between the tests.
    bumpChainEpoch();
    vi.useFakeTimers({ now: (TIP.time + 60) * 1000, toFake: ['Date'] });
    vi.mocked(getChainTip).mockResolvedValue(TIP);
    vi.mocked(resolveV231ActivationHeight).mockResolvedValue(191_232);
    mockBlockTimes({ 191_990: TIP.time - 1_500, 191_950: TIP.time - 7_500, 191_970: TIP.time - 4_500 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('lists every registration with its last payment and the block that will pay it, as of the newest block', async () => {
    const call = vi.spyOn(rpcService, 'call').mockResolvedValue(LIST);
    const res = await read();

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(masternodePaymentQueueApiResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.data).toMatchObject({ height: 192_000, blockTime: TIP.time, secondsPerBlock: 150, reward: 5_000, queueLength: 3 });
    // The list is asked for at our own newest block, so the places and the block times belong together.
    expect(call).toHaveBeenCalledWith('protx', ['list', 'registered', 1, 192_000]);
    expect(entry(res.body, 'b')).toEqual({ proTxHash: hash('b'), state: 'queued', lastPaidHeight: 191_950, lastPaidAt: TIP.time - 7_500, nextHeight: 192_001 });
    expect(entry(res.body, 'd')).toMatchObject({ nextHeight: 192_002 });
    expect(entry(res.body, 'a')).toMatchObject({ nextHeight: 192_003 });
    // The block of c's last payment is not in the database: its time stays unknown.
    expect(entry(res.body, 'c')).toEqual({ proTxHash: hash('c'), state: 'banned', lastPaidHeight: 191_900, lastPaidAt: null, nextHeight: null });
  });

  it('gives the reward of the next block, not of the newest one', async () => {
    vi.spyOn(rpcService, 'call').mockResolvedValue(LIST);
    vi.mocked(resolveV231ActivationHeight).mockResolvedValue(192_001);
    expect((await read()).body.data.reward).toBe(5_000);

    bumpChainEpoch();
    vi.mocked(resolveV231ActivationHeight).mockResolvedValue(192_002);
    expect((await read()).body.data.reward).toBe(10_000);
  });

  it('asks the node once per block, however many visitors there are', async () => {
    const call = vi.spyOn(rpcService, 'call').mockResolvedValue(LIST);
    await Promise.all([read(), read(), read()]);
    await read();
    expect(call).toHaveBeenCalledTimes(1);

    vi.mocked(getChainTip).mockResolvedValue({ ...TIP, height: 192_001, time: TIP.time + 150 });
    expect((await read()).body.data.height).toBe(192_001);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('keeps the last answer when the node fails, with the block it belongs to; without one it answers 503', async () => {
    const call = vi.spyOn(rpcService, 'call').mockRejectedValue(new Error('socket hang up'));
    expect((await read()).status).toBe(503);

    call.mockResolvedValue(LIST);
    await read();
    vi.mocked(getChainTip).mockResolvedValue({ ...TIP, height: 192_001 });
    call.mockRejectedValue(new Error('socket hang up'));
    const res = await read();
    expect(res.status).toBe(200);
    expect(res.body.data.height).toBe(192_000);
  });

  it('answers 503 for a list it cannot read, and before the first block is indexed', async () => {
    vi.spyOn(rpcService, 'call').mockResolvedValue({ unexpected: true });
    expect((await read()).status).toBe(503);

    vi.spyOn(rpcService, 'call').mockResolvedValue(LIST);
    vi.mocked(getChainTip).mockResolvedValue({ height: 0, time: 0 });
    expect((await read()).status).toBe(503);
  });

  describe('the payout fields of one masternode', () => {
    const node = (name: string, registeredAt: number, status = 'ENABLED') => ({ id: `${name}-1`, proTxHash: hash(name).toUpperCase(), service: '203.0.113.1:8192', status, activeSeconds: 60, registeredAt });
    const detail = (name: string) => request(app).get(`/api/v1/masternodes/${hash(name).toUpperCase()}`);

    beforeEach(() => {
      // By registration the order would be a, d, b: the opposite of the real one.
      vi.mocked(getEnrichedNodes).mockResolvedValue([node('a', 1), node('b', 3), node('c', 4, 'POSE_BANNED'), node('d', 2)] as never);
    });

    it('come from the payment order, not from the order of registration', async () => {
      vi.spyOn(rpcService, 'call').mockResolvedValue(LIST);
      // The next block is expected 90 seconds from now, then one every 150 seconds.
      expect((await detail('b')).body.data).toMatchObject({ queuePosition: 1, nextPayoutEta: 90 });
      expect((await detail('d')).body.data).toMatchObject({ queuePosition: 2, nextPayoutEta: 240 });
      expect((await detail('a')).body.data).toMatchObject({ queuePosition: 3, nextPayoutEta: 390 });
    });

    it('are empty for a banned node, and for every node while the order is not known', async () => {
      const call = vi.spyOn(rpcService, 'call').mockResolvedValue(LIST);
      expect((await detail('c')).body.data).toMatchObject({ queuePosition: null, nextPayoutEta: null });

      bumpChainEpoch();
      call.mockRejectedValue(new Error('socket hang up'));
      const res = await detail('b');
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ service: '203.0.113.1:8192', queuePosition: null, nextPayoutEta: null });
    });

    it('are counted from the newest block while the node fails, and empty for a node whose block has come since', async () => {
      const call = vi.spyOn(rpcService, 'call').mockResolvedValue(LIST);
      await read();
      vi.mocked(getChainTip).mockResolvedValue({ ...TIP, height: 192_001, time: TIP.time + 30 });
      call.mockRejectedValue(new Error('socket hang up'));

      // The order still is the one of block 192 000: b was to be paid by 192 001, d by 192 002.
      expect((await detail('b')).body.data).toMatchObject({ queuePosition: null, nextPayoutEta: null });
      expect((await detail('d')).body.data).toMatchObject({ queuePosition: 1, nextPayoutEta: 120 });
      expect((await detail('a')).body.data).toMatchObject({ queuePosition: 2, nextPayoutEta: 270 });
    });

    it('do not hold the rest of the answer back when the node does not reply', async () => {
      let reply = (_list: unknown) => {};
      vi.spyOn(rpcService, 'call').mockReturnValue(new Promise((resolve) => { reply = resolve; }));
      const started = performance.now();
      const res = await detail('b');
      const waited = performance.now() - started;
      reply(LIST);

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ service: '203.0.113.1:8192', queuePosition: null, nextPayoutEta: null });
      expect(waited).toBeLessThan(4_000);
      // The late reply is not lost: the next request finds the order.
      expect((await detail('b')).body.data).toMatchObject({ queuePosition: 1 });
    });
  });
});
