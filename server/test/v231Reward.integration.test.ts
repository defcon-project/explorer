import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Address } from '../src/models/Address';
import { Block } from '../src/models/Block';
import { Transaction } from '../src/models/Transaction';
import * as chainTipService from '../src/services/chainTip.service';
import * as masternodeService from '../src/services/masternode.service';
import { rpcService } from '../src/services/rpc.service';
import { getStatsData } from '../src/services/stats.service';
import { resetV231ActivationForTests } from '../src/services/v231Activation.service';

// This suite requires an explicitly supplied disposable localhost database.
const baseUri = process.env.TEST_POSE_MONGO_URI;
const dec = (sat: string) => mongoose.Types.Decimal128.fromString(sat);

// DeFCoN Core v23.1.1: 5 000 DFCN to the masternode from mainnet block 191 232, 10 000 before;
// 500 DFCN to the staker throughout.
const V230_REWARD = '1050000000000';
const V231_REWARD = '550000000000';
const V231 = { softforks: { v231: { type: 'buried', active: false, height: 191_232 } } };

async function storeTip(height: number, rewardSat: string) {
  const now = Math.floor(Date.now() / 1000);
  await Block.collection.insertOne({
    hash: height.toString(16).padStart(64, 'c'), height, time: now - 60, nTx: 1, size: 300, difficulty: 1, version: 1,
    merkleroot: 'm'.repeat(64), nonce: 0, bits: '1d00ffff', rewardSat: dec(rewardSat), totalValueOutSat: dec(rewardSat), txids: [],
  });
}

function nodeAt(height: number, mint?: number) {
  vi.spyOn(chainTipService, 'getChainTip').mockResolvedValue({ height, time: Math.floor(Date.now() / 1000) - 60, hash: 'tip' });
  vi.spyOn(rpcService, 'getBlockCount').mockResolvedValue(height);
  vi.spyOn(rpcService, 'getBlockchainInfo').mockResolvedValue({ moneysupply: 11_000_000_000, blocks: height, ...V231, ...(mint == null ? {} : { mint }) });
}

describe.skipIf(!baseUri)('stake reward in the statistics around v23.1, with disposable MongoDB', () => {
  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}rw`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Block.init(), Transaction.init(), Address.init()]);
  }, 60_000);
  beforeEach(async () => {
    await Promise.all([Block.deleteMany({}), Transaction.deleteMany({}), Address.deleteMany({})]);
    resetV231ActivationForTests();
    vi.spyOn(masternodeService, 'fetchRawMasternodes').mockResolvedValue([{ status: 'ENABLED' }] as never);
    vi.spyOn(rpcService, 'getNetworkHashPS').mockResolvedValue(0);
    vi.spyOn(rpcService, 'getNetworkInfo').mockResolvedValue({ connections: 8 });
    vi.spyOn(rpcService, 'getMempoolInfo').mockResolvedValue({ size: 0, bytes: 0 });
    vi.spyOn(rpcService, 'getDifficulty').mockResolvedValue(1);
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('takes 5 000 DFCN as the masternode part of the first v23.1 block', async () => {
    await storeTip(191_232, V231_REWARD);
    nodeAt(191_232);

    const stats = await getStatsData(true);

    expect({ blockReward: stats.blockReward, stakingReward: stats.stakingReward }).toEqual({ blockReward: 5_500, stakingReward: 500 });
  });

  it('splits the stored block by its own height, not by the height the node reports', async () => {
    // The indexer still shows the last v23.0 block while the node already counts the next one.
    await storeTip(191_231, V230_REWARD);
    nodeAt(191_231);
    vi.spyOn(rpcService, 'getBlockCount').mockResolvedValue(191_232);
    vi.spyOn(rpcService, 'getBlockchainInfo').mockResolvedValue({ moneysupply: 11_000_000_000, blocks: 191_232, ...V231 });

    const stats = await getStatsData(true);

    expect({ blockReward: stats.blockReward, stakingReward: stats.stakingReward }).toEqual({ blockReward: 10_500, stakingReward: 500 });
  });

  it('follows an activation height the node reports even when it differs from the built-in one', async () => {
    // A later release that moves the activation: block 191 232 still mints 10 000 + 500 DFCN.
    await storeTip(191_232, V230_REWARD);
    nodeAt(191_232);
    vi.spyOn(rpcService, 'getBlockchainInfo').mockResolvedValue({
      moneysupply: 11_000_000_000, blocks: 191_232, softforks: { v231: { type: 'buried', active: false, height: 191_240 } },
    });

    const stats = await getStatsData(true);

    expect({ blockReward: stats.blockReward, stakingReward: stats.stakingReward }).toEqual({ blockReward: 10_500, stakingReward: 500 });
  });

  it('splits the node-reported mint by the node height when no block is stored yet', async () => {
    nodeAt(191_232, 5_500);
    // The chain tip lookup finds no stored block at the node's height.

    const stats = await getStatsData(true);

    expect({ blockReward: stats.blockReward, stakingReward: stats.stakingReward }).toEqual({ blockReward: 5_500, stakingReward: 500 });
  });
});
