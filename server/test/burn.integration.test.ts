import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BURN } from '@defcon/shared';
import { Address } from '../src/models/Address';
import { Block } from '../src/models/Block';
import { Transaction } from '../src/models/Transaction';
import burnRoutes from '../src/routes/burn.routes';
import richlistRoutes, { invalidateRichlistCache } from '../src/routes/richlist.routes';
import { PendingBurns } from '../src/services/burn.service';
import { bumpChainEpoch } from '../src/services/chainEpoch.service';
import { chainLockService } from '../src/services/chainLock.service';
import * as chainTipService from '../src/services/chainTip.service';
import * as masternodeService from '../src/services/masternode.service';
import { rpcService } from '../src/services/rpc.service';
import { getStatsData } from '../src/services/stats.service';

// What was burned, from the stored transactions: the sum, the list, what waits, and the supply without it.
// This suite requires an explicitly supplied disposable localhost database.
const baseUri = process.env.TEST_POSE_MONGO_URI;

const SENDER = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const OTHER_SCRIPT_ADDRESS = '9xS824QLL9LCpYBk5r8yThrArLptB8pVYv';
const COIN = 100_000_000n;
const NOW = 1_798_195_682;
const dec = (sat: bigint) => mongoose.Types.Decimal128.fromString(sat.toString());
const id = (n: number) => n.toString(16).padStart(64, '0');

type Out = { sat: bigint; hex: string; address?: string };
const toAddress = (sat: bigint): Out => ({ sat, hex: BURN.ADDRESS_SCRIPT, address: BURN.ADDRESS });
const direct = (sat: bigint): Out => ({ sat, hex: BURN.SCRIPT });
const change: Out = { sat: 5n * COIN, hex: '76a914', address: SENDER };

function tx(n: number, height: number, outs: Out[]) {
  return {
    txid: id(n), blockhash: id(height + 1_000_000), blockheight: height, blocktime: NOW + (height - 100) * 150, isCoinbase: false,
    vin: [{ txid: id(9), vout: 0, address: SENDER, valueSat: dec(100n * COIN) }],
    vout: outs.map(({ sat, hex, address }, at) => ({ n: at, valueSat: dec(sat), scriptPubKey: { hex, type: address ? 'pubkeyhash' : 'nulldata', addresses: address ? [address] : [] } })),
    involvedAddresses: [SENDER, ...outs.flatMap(({ address }) => address ?? [])],
  };
}

const CHAIN = [
  tx(1, 100, [toAddress(1n * COIN), change]),
  tx(2, 101, [change, direct(250_000_001n)]),
  // Both ways at once, and twice to the address.
  tx(3, 102, [toAddress(3n), toAddress(4n), direct(5n), change]),
  // None of these is a burn: another text, more after the text, the text with nothing on it, another script's address, an ordinary payment.
  tx(4, 103, [{ sat: 7n * COIN, hex: '6a0c4446434e2d4255524e2d5632' }, change]),
  tx(5, 103, [{ sat: 7n * COIN, hex: `${BURN.SCRIPT}00` }, change]),
  tx(6, 103, [direct(0n), change]),
  tx(7, 104, [{ sat: 7n * COIN, hex: 'a91441c98a140039816273e50db317422c11c2bfcc8887', address: OTHER_SCRIPT_ADDRESS }, change]),
  tx(8, 104, [change]),
];
const TOTAL = { count: 3, amountSat: (1n * COIN + 250_000_001n + 12n).toString(), toAddressSat: (1n * COIN + 7n).toString(), directSat: (250_000_001n + 5n).toString() };

describe.skipIf(!baseUri)('burned coins with disposable MongoDB', () => {
  const app = express();
  app.use('/api/burn', burnRoutes);
  app.use('/api/richlist', richlistRoutes);
  const burn = async (query: Record<string, unknown> = {}) => {
    const res = await request(app).get('/api/burn').query(query);
    expect(res.status).toBe(200);
    return res.body;
  };

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}bu`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Transaction.init(), Address.init(), Block.init()]);
  });
  beforeEach(async () => {
    vi.spyOn(rpcService, 'getRawMemPool').mockResolvedValue([]);
    vi.spyOn(chainTipService, 'getChainTip').mockResolvedValue({ height: 104, time: NOW, hash: 'tip' });
    await Promise.all([Transaction.deleteMany({}), Address.deleteMany({}), Block.deleteMany({})]);
    await Transaction.insertMany(CHAIN);
    bumpChainEpoch();
    invalidateRichlistCache();
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('adds up what the address got and what was burned directly, and nothing else', async () => {
    const { data, pagination } = await burn();

    expect(data).toMatchObject({ address: BURN.ADDRESS, script: BURN.SCRIPT, addressScript: BURN.ADDRESS_SCRIPT, total: TOTAL, pending: [] });
    expect(data.burns.map(({ txid, height, amountSat, toAddressSat, directSat }: Record<string, unknown>) => [txid, height, amountSat, toAddressSat, directSat])).toEqual([
      [id(3), 102, '12', '7', '5'],
      [id(2), 101, '250000001', '0', '250000001'],
      [id(1), 100, '100000000', '100000000', '0'],
    ]);
    expect(pagination).toEqual({ page: 1, limit: 20, total: 3, pages: 1 });
  });

  it('gives the list page by page, with the sum of all on each', async () => {
    const second = await burn({ page: 2, limit: 2 });
    expect(second.data.burns.map(({ txid }: { txid: string }) => txid)).toEqual([id(1)]);
    expect(second.data.total).toEqual(TOTAL);
    expect(second.pagination).toEqual({ page: 2, limit: 2, total: 3, pages: 2 });
    expect((await request(app).get('/api/burn').query({ limit: 1000 })).status).toBe(400);
  });

  it('says which burns a ChainLock covers, as it is known at that moment', async () => {
    const lockedAt = vi.spyOn(chainLockService, 'lockedAt').mockImplementation((height) => (height <= 101 ? true : false));
    expect((await burn()).data.burns.map(({ chainLocked }: { chainLocked?: boolean }) => chainLocked)).toEqual([false, true, true]);
    lockedAt.mockReturnValue(undefined);
    expect((await burn()).data.burns.some((entry: object) => 'chainLocked' in entry)).toBe(false);
  });

  it('follows the chain when blocks are replaced', async () => {
    expect((await burn()).data.total).toEqual(TOTAL);
    // What a rollback does: the transactions of the replaced blocks go, and a new epoch begins.
    await Transaction.deleteMany({ blockheight: { $gte: 101 } });
    bumpChainEpoch();
    const { data } = await burn();
    expect(data.total).toEqual({ count: 1, amountSat: '100000000', toAddressSat: '100000000', directSat: '0' });
    expect(data.burns).toHaveLength(1);
    await Transaction.deleteMany({});
    bumpChainEpoch();
    expect(await burn()).toMatchObject({ data: { total: { count: 0, amountSat: '0' }, burns: [] }, pagination: { total: 0, pages: 0 } });
  });

  it('finds the burns through indexes, among many other transactions', async () => {
    await Transaction.insertMany(Array.from({ length: 2_000 }, (_, n) => tx(1_000 + n, 200 + n, [change, { sat: 0n, hex: '6a0474657374' }])));
    bumpChainEpoch();
    const db = mongoose.connection.db!;
    await db.command({ profile: 2 });
    try {
      expect((await burn()).data.total).toEqual(TOTAL);
    } finally {
      await db.command({ profile: 0 });
    }
    const reads = await db.collection<{ planSummary?: string; docsExamined?: number }>('system.profile')
      .find({ ns: `${db.databaseName}.transactions`, op: { $in: ['query', 'command'] }, planSummary: { $exists: true } }).toArray();
    expect(reads.length).toBeGreaterThanOrEqual(2);
    // Four transactions pay the address or hold the script; one of them has nothing on it.
    for (const read of reads) expect(read, JSON.stringify(read.planSummary)).toMatchObject({ planSummary: expect.not.stringContaining('COLLSCAN') });
    expect(Math.max(...reads.map(({ docsExamined }) => docsExamined ?? 0))).toBeLessThanOrEqual(6);
  });

  it('lists what waits for a block apart, in no sum, until a stored block holds it', async () => {
    vi.spyOn(PendingBurns.prototype, 'read').mockResolvedValue([
      { txid: id(1), amountSat: '100000000', toAddressSat: '100000000', directSat: '0' },
      { txid: id(77), amountSat: '9', toAddressSat: '9', directSat: '0' },
    ]);
    const { data } = await burn();
    expect(data.pending.map(({ txid }: { txid: string }) => txid)).toEqual([id(77)]);
    expect(data.total).toEqual(TOTAL);
    vi.spyOn(PendingBurns.prototype, 'read').mockResolvedValue(null);
    expect((await burn()).data.pending).toBeNull();
  });

  describe('the supply', () => {
    const BURNED = 1 + 2.50000001 + 0.00000012;
    beforeEach(async () => {
      vi.spyOn(masternodeService, 'fetchRawMasternodes').mockResolvedValue([{ status: 'ENABLED' }] as never);
      vi.spyOn(rpcService, 'getNetworkHashPS').mockResolvedValue(0);
      vi.spyOn(rpcService, 'getNetworkInfo').mockResolvedValue({ connections: 8 });
      vi.spyOn(rpcService, 'getMempoolInfo').mockResolvedValue({ size: 0, bytes: 0 });
      vi.spyOn(rpcService, 'getDifficulty').mockResolvedValue(1);
      vi.spyOn(rpcService, 'getBlockCount').mockResolvedValue(104);
      await Address.insertMany([
        { address: SENDER, balanceSat: dec(1_000n * COIN), txCount: 8 },
        { address: BURN.ADDRESS, balanceSat: dec(1n * COIN + 7n), txCount: 2 },
        { address: OTHER_SCRIPT_ADDRESS, balanceSat: dec(250n * COIN), txCount: 1 },
      ]);
    });

    it('from the node is less by both kinds of burn, because Core counts both as issued', async () => {
      vi.spyOn(rpcService, 'getBlockchainInfo').mockResolvedValue({ moneysupply: 10_000, blocks: 104 });
      const { supply } = await getStatsData(true);
      expect(supply.burned).toBeCloseTo(BURNED, 8);
      expect(supply.circulating).toBeCloseTo(10_000 - BURNED, 8);
      // The shares of the rich list are of the same supply.
      const { data } = (await request(app).get('/api/richlist/distribution')).body;
      expect(data.moneySupply).toBeCloseTo(10_000 - BURNED, 8);
    });

    it('from the balances is less by what the address got only, because a direct burn is in no balance', async () => {
      vi.spyOn(rpcService, 'getBlockchainInfo').mockRejectedValue(new Error('no node'));
      const { supply } = await getStatsData(true);
      expect(supply.circulating).toBeCloseTo(1_250, 8);
      expect(supply.burned).toBeCloseTo(BURNED, 8);
      // The rich list lists no address of a script, but its shares are of the same supply.
      const { data } = (await request(app).get('/api/richlist/distribution')).body;
      expect(data.moneySupply).toBeCloseTo(1_250, 8);
      expect(data.top10.percentage).toBeCloseTo(80, 6);
    });

    it('is as before while nothing is burned', async () => {
      await Transaction.deleteMany({});
      bumpChainEpoch();
      vi.spyOn(rpcService, 'getBlockchainInfo').mockResolvedValue({ moneysupply: 12_987_007_499.102848, blocks: 104 });
      expect((await getStatsData(true)).supply).toEqual({ circulating: 12_987_007_499.102848, max: null, burned: 0 });
    });
  });
});
