import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Address } from '../src/models/Address';
import { Block } from '../src/models/Block';
import { Transaction } from '../src/models/Transaction';
import * as chainTipService from '../src/services/chainTip.service';
import * as masternodeService from '../src/services/masternode.service';
import { rpcService } from '../src/services/rpc.service';
import { getStatsData } from '../src/services/stats.service';

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const baseUri = process.env.TEST_POSE_MONGO_URI;

const DAY = 86_400;
const BLOCKS = 200;
const TXS_PER_BLOCK = 100;
const D_ADDRESSES = 10_000;
const dec = (sat: string) => mongoose.Types.Decimal128.fromString(sat);

// Outputs that pay a bare key, or anything else that is not a D… address, sit in the same
// collection. They have a balance and are recent, so they would show up in every count that
// forgot to leave them out. Strings below "D" and from "E" on, in both orders of case.
const OTHER_ADDRESSES = [
  '21' + '0a'.repeat(34) + 'ac',
  '41' + 'ff'.repeat(33),
  'a9' + '14'.repeat(20),
  'C' + '1'.repeat(33),
  'E' + '1'.repeat(33),
  'XyZ' + '2'.repeat(31),
];

type Fixture = {
  now: number;
  tip: number;
  expected: { totalTransactions: number; txCount24h: number; totalAddresses: number; newAddresses24h: number; newAddresses7d: number };
};

// A chain of 200 blocks, one every ten minutes, each with 100 transactions: about 33 hours, so
// the last 24 hours hold 144 blocks. 10 000 D… addresses: a third without a balance, 50 first
// seen in the last day, 250 more in the last week.
async function seed(): Promise<Fixture> {
  const now = Math.floor(Date.now() / 1000);
  const tip = 5_000;
  const blocks: Array<Record<string, unknown>> = [];
  const txs: Array<Record<string, unknown>> = [];
  let txCount24h = 0;
  for (let n = 0; n < BLOCKS; n++) {
    const height = tip - n;
    // 300 s away from the day boundary, so the few seconds the test takes cannot move a block across it.
    const time = now - 300 - n * 600;
    const hash = height.toString(16).padStart(64, 'b');
    const txids: string[] = [];
    for (let t = 0; t < TXS_PER_BLOCK; t++) {
      const txid = `${height.toString(16)}x${t.toString(16)}`.padStart(64, '0');
      txids.push(txid);
      txs.push({ txid, blockhash: hash, blockheight: height, blocktime: time, isCoinbase: t === 0, vin: [], vout: [] });
    }
    if (time >= now - DAY) txCount24h += TXS_PER_BLOCK;
    blocks.push({
      hash, height, time, nTx: TXS_PER_BLOCK, size: 500, difficulty: 1, version: 1, merkleroot: 'm'.repeat(64),
      nonce: 0, bits: '1d00ffff', rewardSat: dec('1050000000000'), totalValueOutSat: dec('3559900000000'), txids,
    });
  }

  const addresses: Array<Record<string, unknown>> = [];
  const expected = { totalAddresses: 0, newAddresses24h: 0, newAddresses7d: 0 };
  const firstSeenOf = (i: number) => (i < 50 ? now - 3_600 : i < 300 ? now - 3 * DAY : now - 100 * DAY);
  for (let i = 0; i < D_ADDRESSES; i++) {
    const balance = i % 3 === 0 ? '0' : String(1_000 + i);
    const firstSeen = firstSeenOf(i);
    addresses.push({ address: `D${i.toString().padStart(33, '0')}`, balanceSat: dec(balance), txCount: 1, firstSeen, lastSeen: firstSeen });
    if (balance !== '0') expected.totalAddresses += 1;
    if (firstSeen >= now - DAY) expected.newAddresses24h += 1;
    if (firstSeen >= now - 7 * DAY) expected.newAddresses7d += 1;
  }
  for (const address of OTHER_ADDRESSES) {
    addresses.push({ address, balanceSat: dec('500000000'), txCount: 1, firstSeen: now - 60, lastSeen: now - 60 });
  }

  await Promise.all([Block.collection.insertMany(blocks), Transaction.collection.insertMany(txs), Address.collection.insertMany(addresses)]);
  return { now, tip, expected: { ...expected, totalTransactions: txs.length, txCount24h } };
}

// The counts as the statistics computed them until 2026-12, by reading every transaction and
// every D… address. Kept here as the reference the cheaper queries must agree with.
async function countByReadingEverything(now: number) {
  const [[tx], [addr]] = await Promise.all([
    Transaction.aggregate<{ total: Array<{ n: number }>; last24h: Array<{ n: number }> }>([
      { $facet: { total: [{ $count: 'n' }], last24h: [{ $match: { blocktime: { $gte: now - DAY } } }, { $count: 'n' }] } },
    ]),
    Address.aggregate<{ withBalance: Array<{ n: number }>; new24h: Array<{ n: number }>; new7d: Array<{ n: number }> }>([
      { $match: { address: { $gte: 'D', $lt: 'E' } } },
      {
        $facet: {
          withBalance: [{ $match: { balanceSat: { $gt: 0 } } }, { $count: 'n' }],
          new24h: [{ $match: { firstSeen: { $gte: now - DAY } } }, { $count: 'n' }],
          new7d: [{ $match: { firstSeen: { $gte: now - 7 * DAY } } }, { $count: 'n' }],
        },
      },
    ]),
  ]);
  return {
    totalTransactions: tx?.total[0]?.n ?? 0,
    txCount24h: tx?.last24h[0]?.n ?? 0,
    totalAddresses: addr?.withBalance[0]?.n ?? 0,
    newAddresses24h: addr?.new24h[0]?.n ?? 0,
    newAddresses7d: addr?.new7d[0]?.n ?? 0,
  };
}

type ProfiledOp = { ns: string; op: string; command?: Record<string, unknown>; planSummary?: string; docsExamined?: number; keysExamined?: number };

describe.skipIf(!baseUri)('network statistics counts with disposable MongoDB', () => {
  let fixture: Fixture;

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}st`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Block.init(), Transaction.init(), Address.init()]);
    await Promise.all([Block.deleteMany({}), Transaction.deleteMany({}), Address.deleteMany({})]);
    fixture = await seed();
  }, 60_000);
  beforeEach(() => {
    vi.spyOn(chainTipService, 'getChainTip').mockResolvedValue({ height: fixture.tip, time: fixture.now - 300, hash: 'tip' });
    vi.spyOn(masternodeService, 'fetchRawMasternodes').mockResolvedValue([{ status: 'ENABLED' }] as never);
    vi.spyOn(rpcService, 'getNetworkHashPS').mockResolvedValue(0);
    vi.spyOn(rpcService, 'getNetworkInfo').mockResolvedValue({ connections: 8 });
    vi.spyOn(rpcService, 'getMempoolInfo').mockResolvedValue({ size: 0, bytes: 0 });
    vi.spyOn(rpcService, 'getDifficulty').mockResolvedValue(1);
    vi.spyOn(rpcService, 'getBlockCount').mockResolvedValue(fixture.tip);
    // The daemon reports the supply, so the statistics never fall back to summing balances.
    vi.spyOn(rpcService, 'getBlockchainInfo').mockResolvedValue({ moneysupply: 11_000_000_000, blocks: fixture.tip });
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('counts transactions and addresses exactly as reading every document does', async () => {
    const stats = await getStatsData(true);
    const counts = {
      totalTransactions: stats.totalTransactions,
      txCount24h: stats.txCount24h,
      totalAddresses: stats.totalAddresses,
      newAddresses24h: stats.newAddresses24h,
      newAddresses7d: stats.newAddresses7d,
    };

    expect(counts).toEqual(fixture.expected);
    expect(counts).toEqual(await countByReadingEverything(fixture.now));
    // The fixture really has something to leave out and something to count in each window.
    expect(fixture.expected).toEqual({ totalTransactions: 20_000, txCount24h: 14_400, totalAddresses: 6_666, newAddresses24h: 50, newAddresses7d: 300 });
  });

  it('without the masternode list, asks the node for the count with the calls it has, one after the other', async () => {
    vi.spyOn(masternodeService, 'fetchRawMasternodes').mockRejectedValue(new Error('no list'));
    const call = vi.spyOn(rpcService, 'call').mockRejectedValue(new Error('Method not found'));

    const stats = await getStatsData(true);

    expect(call.mock.calls).toEqual([
      ['masternodelist', ['status']],
      ['masternodelist', ['full']],
      ['masternode', ['count']],
      ['protx', ['list', 'valid']],
      ['protx', ['list', 'registered']],
    ]);
    // Nothing answered: the count is unknown, not 0.
    expect(stats.masternodes).toBeUndefined();

    // `masternode count` as Core gives it: every registered masternode, and those in service.
    call.mockImplementation(async (method: string) => {
      if (method === 'masternode') return { total: 5, enabled: 4 } as never;
      throw new Error('Method not found');
    });
    expect((await getStatsData(true)).masternodes).toBe(4);
  });

  it('does not read through every transaction or every address to count them', async () => {
    const db = mongoose.connection.db!;
    const watched = [Transaction.collection.collectionName, Address.collection.collectionName].map((name) => `${db.databaseName}.${name}`);
    const since = new Date();
    await db.command({ profile: 2 });
    try {
      await getStatsData(true);
    } finally {
      await db.command({ profile: 0 });
    }
    const ops = await db
      .collection<ProfiledOp>('system.profile')
      .find({ ts: { $gte: since }, ns: { $in: watched } })
      .project<ProfiledOp>({ _id: 0, ns: 1, op: 1, planSummary: 1, docsExamined: 1, keysExamined: 1 })
      .toArray();

    expect(ops.length).toBeGreaterThan(0);
    // No query walks a collection, and none fetches more than a small part of one: the last day's
    // coinstakes (144) for the staker count and the recent or non-D… addresses (under 400) are all
    // a query may need to look at. Reading everything means 20 000 transactions or 10 000 addresses.
    const heavy = ops.filter((op) => (op.planSummary ?? '').includes('COLLSCAN') || (op.docsExamined ?? 0) > 1_000);
    expect(heavy, JSON.stringify(ops, null, 1)).toEqual([]);
  });
});
