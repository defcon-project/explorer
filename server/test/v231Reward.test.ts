import express from 'express';
import request from 'supertest';
import { Block } from '../src/models/Block';
import blocksV1Routes from '../src/routes/v1/blocks.v1.routes';
import rewardsV1Routes from '../src/routes/v1/rewards.v1.routes';
import { rpcService } from '../src/services/rpc.service';
import { stakeRewardSatOf } from '../src/services/stats.service';
import { resetV231ActivationForTests, resolveV231ActivationHeight } from '../src/services/v231Activation.service';

// DeFCoN Core v23.1.1 pays a masternode 5 000 DFCN instead of 10 000 from mainnet block 191 232
// on; the stake reward stays 500 DFCN. A block mints the two together.
const LAST_V230 = { height: 191_231, rewardSat: '1050000000000' }; // 10 000 + 500 DFCN
const FIRST_V231 = { height: 191_232, rewardSat: '550000000000' }; // 5 000 + 500 DFCN

const app = express();
app.use('/api/v1/blocks', blocksV1Routes);
app.use('/api/v1/rewards', rewardsV1Routes);

// Both routes keep their answer for a short while, and longer as a stale fallback. Each test
// starts an hour after the previous one, so none of them can be served another's answer.
let clockMs = Date.UTC(2026, 11, 21);
function advance(ms: number) {
  clockMs += ms;
  vi.spyOn(Date, 'now').mockReturnValue(clockMs);
}
const nextHour = () => advance(3_600_000);

function nodeReports(v231: unknown) {
  return vi.spyOn(rpcService, 'getBlockchainInfo').mockResolvedValue({ blocks: 191_300, softforks: { v231 } });
}

function findQuery<T>(value: T[]) {
  return {
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(value),
  };
}

function findOneQuery<T>(value: T | null) {
  return {
    sort: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    lean: vi.fn().mockResolvedValue(value),
  };
}

async function latestSplits(count: number) {
  const res = await request(app).get('/api/v1/blocks/latest').query({ count });
  expect(res.status).toBe(200);
  return res.body.data.map((block: { height: number; rewardSplit: unknown }) => [block.height, block.rewardSplit]);
}

beforeEach(() => {
  resetV231ActivationForTests();
  nextHour();
});

describe('masternode payment from v23.1', () => {
  it('GET /api/v1/blocks/latest splits each block by the payment at its own height', async () => {
    nodeReports({ type: 'buried', active: false, height: 191_232 });
    vi.spyOn(Block, 'find').mockReturnValue(findQuery([FIRST_V231, LAST_V230]) as never);

    expect(await latestSplits(2)).toEqual([
      [191_232, { total: 5_500, mn: 5_000, stake: 500 }],
      [191_231, { total: 10_500, mn: 10_000, stake: 500 }],
    ]);
  });

  it('follows an activation height the node reports even when it differs from the built-in one', async () => {
    // A later release that moves the activation: block 191 232 still mints 10 000 + 500 DFCN.
    nodeReports({ type: 'buried', active: false, height: 191_240 });
    const moved = { height: 191_232, rewardSat: '1050000000000' };
    vi.spyOn(Block, 'find').mockReturnValue(findQuery([moved]) as never);

    expect(await latestSplits(1)).toEqual([[191_232, { total: 10_500, mn: 10_000, stake: 500 }]]);
  });

  it('GET /api/v1/rewards/current uses the payment at the newest block from v23.1', async () => {
    nodeReports({ height: 191_232 });
    vi.spyOn(Block, 'findOne').mockReturnValue(findOneQuery(FIRST_V231) as never);

    const res = await request(app).get('/api/v1/rewards/current');

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ blockRewardTotal: 5_500, mnReward: 5_000, stakeReward: 500, source: 'derived' });
  });

  it('GET /api/v1/rewards/current keeps 10 000 DFCN for the last block before v23.1', async () => {
    nodeReports({ height: 191_232 });
    vi.spyOn(Block, 'findOne').mockReturnValue(findOneQuery(LAST_V230) as never);

    const res = await request(app).get('/api/v1/rewards/current');

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ blockRewardTotal: 10_500, mnReward: 10_000, stakeReward: 500, source: 'derived' });
  });

  it('GET /api/v1/rewards/current follows an activation height the node reports', async () => {
    // A later release that moves the activation: block 191 232 still mints 10 000 + 500 DFCN.
    nodeReports({ height: 191_240 });
    vi.spyOn(Block, 'findOne').mockReturnValue(findOneQuery({ height: 191_232, rewardSat: '1050000000000' }) as never);

    const res = await request(app).get('/api/v1/rewards/current');

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ blockRewardTotal: 10_500, mnReward: 10_000, stakeReward: 500, source: 'derived' });
  });

  it('the statistics derive the stake reward from the payment at the block height', () => {
    expect(stakeRewardSatOf(1_050_000_000_000n, 191_231, 191_232)).toBe(50_000_000_000n);
    expect(stakeRewardSatOf(550_000_000_000n, 191_232, 191_232)).toBe(50_000_000_000n);
    // A block that minted no more than the payment has no stake part to show.
    expect(stakeRewardSatOf(500_000_000_000n, 191_232, 191_232)).toBe(0n);
    expect(stakeRewardSatOf(550_000_000_000n, 191_231, 191_232)).toBe(0n);
    // The activation height comes from the caller, not from a fixed number.
    expect(stakeRewardSatOf(1_050_000_000_000n, 191_232, 191_240)).toBe(50_000_000_000n);
  });
});

describe('v23.1 activation height', () => {
  it('uses the height built into Core v23.1.1 when the node does not report one', async () => {
    vi.spyOn(rpcService, 'getBlockchainInfo').mockResolvedValue({ blocks: 191_300, softforks: {} });
    expect(await resolveV231ActivationHeight()).toBe(191_232);
  });

  it('uses the built-in height when the node does not answer, without throwing', async () => {
    vi.spyOn(rpcService, 'getBlockchainInfo').mockRejectedValue(new Error('connect ECONNREFUSED'));
    expect(await resolveV231ActivationHeight()).toBe(191_232);
  });

  it('keeps the last height the node reported while the node is away', async () => {
    const ask = vi
      .spyOn(rpcService, 'getBlockchainInfo')
      .mockResolvedValueOnce({ blocks: 191_300, softforks: { v231: { height: 191_240 } } })
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue({ blocks: 191_300, softforks: {} });
    expect(await resolveV231ActivationHeight()).toBe(191_240);

    // The next check fails, and the one after it gets no height: each runs in the background, and
    // once it has finished the reported height is still the one in use.
    for (const calls of [2, 3]) {
      nextHour();
      expect(await resolveV231ActivationHeight()).toBe(191_240);
      await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(calls));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(await resolveV231ActivationHeight()).toBe(191_240);
    }
  });

  it('asks the node again only after a minute, and answers at once meanwhile', async () => {
    const ask = vi
      .spyOn(rpcService, 'getBlockchainInfo')
      .mockResolvedValueOnce({ blocks: 191_300, softforks: { v231: { height: 191_232 } } })
      .mockResolvedValue({ blocks: 191_300, softforks: { v231: { height: 191_240 } } });
    expect(await resolveV231ActivationHeight()).toBe(191_232);
    advance(59_000);
    expect(await resolveV231ActivationHeight()).toBe(191_232);
    expect(ask).toHaveBeenCalledTimes(1);

    // A minute on, the known height is returned at once and the node is asked behind it; its new
    // answer shows up once that check has finished.
    advance(1_000);
    expect(await resolveV231ActivationHeight()).toBe(191_232);
    await vi.waitFor(async () => expect(await resolveV231ActivationHeight()).toBe(191_240));
    expect(ask).toHaveBeenCalledTimes(2);
  });
});
