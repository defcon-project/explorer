import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { dailyTrendsApiResponseSchema, type DailyTrendContract } from '@defcon/shared/dist/contracts';
import { Address } from '../src/models/Address';
import { Block } from '../src/models/Block';
import { Transaction } from '../src/models/Transaction';
import networkV1Routes from '../src/routes/v1/network.v1.routes';
import { bumpChainEpoch } from '../src/services/chainEpoch.service';
import { invalidateChainTip } from '../src/services/chainTip.service';
import { countDay, DailyTrends, dailyTrends } from '../src/services/dailyTrends.service';

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const baseUri = process.env.TEST_POSE_MONGO_URI;

const DAY = 86_400;
const HOUR = 3_600;
const SAT = 100_000_000n;
const START = Date.parse('2026-12-01T00:00:00Z') / 1000;
const dec = (sat: bigint) => mongoose.Types.Decimal128.fromString(sat.toString());
const dateOf = (time: number) => new Date(time * 1000).toISOString().slice(0, 10);
const address = (name: string) => `D${name}`.padEnd(34, '1');
const pay = (to: string, sat: bigint) => ({ valueSat: dec(sat), scriptPubKey: { type: 'pubkeyhash', hex: '76a9', addresses: [to] } });
const marker = { valueSat: dec(0n), scriptPubKey: { type: 'nonstandard', hex: '', addresses: [] } };

type Row = Record<string, unknown>;
/** What the test itself counts for a day while it makes the blocks. */
interface Expected { blocks: number; longGaps: number; longestGap: number; difficulties: number[]; transfers: number; transferSat: bigint; wins: Record<string, number>; newAddresses: number }

/**
 * Which address wins block `n`, and the wallet it belongs to. Seven wallets win unequal numbers of
 * blocks. Two addresses are one wallet, because now and then one stake spends coins of both.
 */
function stakerOf(n: number): { by: string; wallet: string; inputs: string[] } {
  const turn = n % 20;
  if (turn < 6) return { by: 'Big', wallet: 'Big', inputs: ['Big'] };
  if (turn < 9) return { by: 'TwinA', wallet: 'Twin', inputs: turn === 8 ? ['TwinA', 'TwinB'] : ['TwinA'] };
  if (turn < 11) return { by: 'TwinB', wallet: 'Twin', inputs: ['TwinB'] };
  if (turn < 14) return { by: 'Third', wallet: 'Third', inputs: ['Third'] };
  if (turn < 16) return { by: 'Fourth', wallet: 'Fourth', inputs: ['Fourth'] };
  const name = `Small${turn}`;
  return { by: name, wallet: name, inputs: [name] };
}

/** A chain from noon of December 1 to three o'clock on December 7, with a pause over a midnight. */
function chain() {
  const times: number[] = [];
  for (let time = START + 12 * HOUR + 7; time <= START + 6 * DAY + 3 * HOUR; time += 300) {
    // From 23:40 on December 3 to 00:22 on December 4 there is no block.
    if (time > START + 2 * DAY + 23 * HOUR + 40 * 60 && time < START + 3 * DAY + 22 * 60) continue;
    times.push(time);
  }
  const blocks: Row[] = [];
  const txs: Row[] = [];
  const expected = new Map<string, Expected>();
  let before: number | null = null;
  times.forEach((time, n) => {
    const height = n + 1;
    const hash = `b${height.toString(16).padStart(63, '0')}`;
    const staker = stakerOf(n);
    const day = expected.get(dateOf(time)) ?? { blocks: 0, longGaps: 0, longestGap: 0, difficulties: [], transfers: 0, transferSat: 0n, wins: {}, newAddresses: 0 };
    expected.set(dateOf(time), day);
    const stake = 25_000n * SAT;
    const bodies: Array<{ isCoinbase: boolean; vin: Row[]; vout: Row[]; out: bigint; transfer?: boolean }> = [
      { isCoinbase: true, vin: [{ coinbase: '00' }], vout: [marker, pay(address('Masternode'), 5_000n * SAT)], out: 5_000n * SAT },
      { isCoinbase: false, vin: staker.inputs.map((name) => ({ address: address(name) })), vout: [marker, pay(address(staker.by), stake)], out: stake },
      ...Array.from({ length: n % 7 === 0 ? 2 : n % 3 === 0 ? 1 : 0 }, (_, i) => {
        const value = 100n * SAT + BigInt(n * 11 + i);
        return { isCoinbase: false, vin: [{ address: address('Payer') }], vout: [pay(address('Payee'), value), pay(address('Payer'), 5n * SAT)], out: value + 5n * SAT, transfer: true };
      }),
      // A quorum commitment moves nothing and has no output.
      ...(n % 24 === 5 ? [{ isCoinbase: false, vin: [], vout: [], out: 0n }] : []),
    ];
    const txids = bodies.map((_, i) => `${height.toString(16)}e${i.toString(16)}`.padStart(64, '0'));
    bodies.forEach(({ out, transfer, ...body }, i) => {
      txs.push({ txid: txids[i], blockhash: hash, blockheight: height, blocktime: time, totalValueOutSat: dec(out), ...body });
      if (transfer) { day.transfers += 1; day.transferSat += out; }
    });
    const difficulty = 400 + (n % 9);
    blocks.push({
      hash, height, time, nTx: txids.length, size: 500, difficulty, version: 1, merkleroot: 'm'.repeat(64), nonce: 0, bits: '1d00ffff',
      rewardSat: dec(5_500n * SAT), totalValueOutSat: dec(bodies.reduce((sum, body) => sum + body.out, 0n)), txids,
    });
    day.blocks += 1;
    day.difficulties.push(difficulty);
    day.wins[staker.wallet] = (day.wins[staker.wallet] ?? 0) + 1;
    const gap = before == null ? 0 : time - before;
    day.longestGap = Math.max(day.longestGap, gap);
    if (gap > 1_200) day.longGaps += 1;
    before = time;
  });
  // First seen to the second at both ends of December 3, and one output that is no address.
  const seen = [START + 2 * DAY, START + 3 * DAY - 1, START + 3 * DAY, START + 2 * DAY + 100, START + DAY + 5];
  const addresses = seen.map((firstSeen, n) => ({ address: address(`New${n}`), balanceSat: dec(1n), firstSeen, txCount: 1 }));
  for (const firstSeen of seen) expected.get(dateOf(firstSeen))!.newAddresses += 1;
  addresses.push({ address: 'a key without an address', balanceSat: dec(1n), firstSeen: START + 2 * DAY + 50, txCount: 1 });
  return { blocks, txs, addresses, expected };
}

function asTrend(date: string, day: Expected): DailyTrendContract {
  const wins = Object.values(day.wins).sort((a, b) => b - a);
  const sum = (list: number[]) => list.reduce((total, part) => total + part, 0);
  return {
    date, blocks: day.blocks, longGaps: day.longGaps, longestGapSeconds: day.longestGap, difficulty: sum(day.difficulties) / day.difficulties.length,
    transfers: day.transfers, transferSat: day.transferSat.toString(), stakingWallets: wins.length, topFourShare: Math.round((sum(wins.slice(0, 4)) / sum(wins)) * 10_000) / 100,
    newAddresses: day.newAddresses,
  };
}

describe.skipIf(!baseUri)('the daily figures of the chain, with disposable MongoDB', () => {
  const played = chain();
  const dates = ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'];
  const counted = () => dates.map((date) => asTrend(date, played.expected.get(date)!));

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}dt`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Block.init(), Transaction.init(), Address.init()]);
  }, 60_000);
  beforeEach(async () => {
    await Promise.all([Block.deleteMany({}), Transaction.deleteMany({}), Address.deleteMany({})]);
    await Promise.all([Block.collection.insertMany(played.blocks as never[]), Transaction.collection.insertMany(played.txs as never[]), Address.collection.insertMany(played.addresses as never[])]);
    invalidateChainTip();
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('counts each finished day as the chain has it, from midnight to midnight in UTC', async () => {
    const trends = new DailyTrends();
    await trends.fill();
    const read = await trends.read(365);
    // December 1 was not a whole day, and December 7 is not over.
    expect(read).toMatchObject({ from: '2026-12-02', to: '2026-12-06', pending: 0 });
    expect(read.series).toEqual(counted());
    expect(dailyTrendsApiResponseSchema.safeParse({ success: true, data: read }).success).toBe(true);
    // The pause over midnight belongs to the day it ended on.
    expect(read.series.map(({ date, longGaps, longestGapSeconds }) => [date, longGaps, longestGapSeconds]).slice(1, 3)).toEqual([['2026-12-03', 0, 300], ['2026-12-04', 1, 3_000]]);
    // Two addresses that staked together are one wallet, and it is the second busiest.
    expect(read.series[0]).toMatchObject({ blocks: 288, stakingWallets: 8, topFourShare: 80.56 });
  });

  it('takes a day for finished only when the chain is two hours into the next one', async () => {
    const trends = new DailyTrends();
    const upTo = async (time: number) => {
      await Block.deleteMany({ time: { $gt: time } });
      invalidateChainTip();
      return (await trends.read(30)).to;
    };
    expect(await upTo(START + 6 * DAY + 3 * HOUR)).toBe('2026-12-06');
    expect(await upTo(START + 6 * DAY + 2 * HOUR - 60)).toBe('2026-12-05');
  });

  it('gives what is counted so far, the newest days first, and says how many are left', async () => {
    const trends = new DailyTrends();
    expect(await trends.read(30)).toEqual({ from: '2026-12-02', to: '2026-12-06', pending: 5, series: [] });
    // The database fails at the third day: two are kept, and the next round goes on from there.
    const find = vi.spyOn(Block, 'find');
    const working = find.getMockImplementation();
    let days = 0;
    find.mockImplementation(((...args: unknown[]) => {
      days += 1;
      if (days === 3) throw new Error('connection lost');
      return (working ?? mongoose.Model.find).apply(Block, args as never);
    }) as never);
    await expect(trends.fill()).rejects.toThrow('connection lost');
    expect(await trends.read(30)).toMatchObject({ pending: 3, series: [{ date: '2026-12-05' }, { date: '2026-12-06' }] });
    await trends.fill();
    expect((await trends.read(30)).series).toEqual(counted());
    expect(days).toBe(6);
    // A shorter period is the end of a longer one.
    expect((await trends.read(2)).series).toEqual(counted().slice(-2));
  });

  it('counts a day once, and after a rollback only the days that lost blocks', async () => {
    const trends = new DailyTrends();
    const find = vi.spyOn(Block, 'find');
    await trends.fill();
    expect(find).toHaveBeenCalledTimes(5);
    await trends.fill();
    expect(find).toHaveBeenCalledTimes(5);

    let chains = 0;
    /** The chain from the last block before `time` on is another one: other blocks, more difficult ones. */
    const replaceFrom = async (time: number) => {
      chains += 1;
      const last = await Block.findOne({ time: { $lt: time } }).sort({ height: -1 }).lean<{ height: number }>();
      const lost = await Block.find({ height: { $gte: last!.height } }).select({ hash: 1 }).lean<Array<{ _id: unknown; hash: string }>>();
      await Block.bulkWrite(lost.map(({ _id, hash }) => ({ updateOne: { filter: { _id }, update: { $set: { hash: `${chains}${hash.slice(1)}`, difficulty: 9_999 } } } })) as never[]);
      bumpChainEpoch();
      find.mockClear();
    };
    // The newest blocks, of a day that is not over: every finished day stands, and is never away.
    await replaceFrom(START + 6 * DAY + 3 * HOUR);
    expect(await trends.read(30)).toMatchObject({ pending: 0, series: counted() });
    await trends.fill();
    expect(find).not.toHaveBeenCalled();

    // The last block of December 6, and the ones after it.
    await replaceFrom(START + 6 * DAY);
    expect(await trends.read(30)).toMatchObject({ pending: 1, series: counted().slice(0, 4) });
    await trends.fill();
    expect(find).toHaveBeenCalledTimes(1);
    const difficulties = [...played.expected.get('2026-12-06')!.difficulties.slice(0, -1), 9_999];
    expect((await trends.read(30)).series.at(-1)).toMatchObject({ date: '2026-12-06', difficulty: difficulties.reduce((sum, value) => sum + value, 0) / difficulties.length });

    // The last block of December 4: three days have lost blocks, the two before them have not.
    await replaceFrom(START + 4 * DAY);
    expect(await trends.read(30)).toMatchObject({ pending: 3, series: counted().slice(0, 2) });
    await trends.fill();
    expect(find).toHaveBeenCalledTimes(3);
    expect(await trends.read(30)).toMatchObject({ pending: 0, series: [{}, {}, { date: '2026-12-04' }, { difficulty: 9_999 }, { difficulty: 9_999 }] });
  });

  it('begins again when blocks are replaced while it counts them', async () => {
    const trends = new DailyTrends();
    const find = vi.spyOn(Block, 'find');
    const working = find.getMockImplementation();
    find.mockImplementation(((...args: unknown[]) => {
      if (find.mock.calls.length === 2) bumpChainEpoch();
      return (working ?? mongoose.Model.find).apply(Block, args as never);
    }) as never);
    await trends.fill();
    // The day that was being counted, a second time.
    expect(find).toHaveBeenCalledTimes(6);
    expect(await trends.read(30)).toMatchObject({ pending: 0, series: counted() });
  });

  it('says nothing of a chain without a finished day, and null where a figure is not known', async () => {
    const trends = new DailyTrends();
    // A block whose reward is not stored: what the day transferred is unknown, not zero.
    await Transaction.deleteOne({ blockheight: 200, isCoinbase: true });
    const [day] = await Block.find({ height: 200 }).lean<Array<{ time: number }>>();
    const start = Math.floor(day.time / DAY) * DAY;
    expect((await countDay(start)).trend).toEqual({ ...asTrend(dateOf(day.time), played.expected.get(dateOf(day.time))!), transferSat: null });
    // A day without a block.
    expect((await countDay(START + 60 * DAY)).trend).toEqual({
      date: '2027-01-30', blocks: 0, longGaps: 0, longestGapSeconds: null, difficulty: null, transfers: 0, transferSat: '0', stakingWallets: null, topFourShare: null, newAddresses: 0,
    });
    await Block.deleteMany({});
    invalidateChainTip();
    await trends.fill();
    expect(await trends.read(365)).toEqual({ from: null, to: null, pending: 0, series: [] });
  });

  it('takes a pause for long only when it is over twenty minutes', async () => {
    const day = START + 40 * DAY;
    const [block] = played.blocks;
    await Block.collection.insertMany([0, 1_200, 2_401].map((after, n) => ({ ...block, _id: new mongoose.Types.ObjectId(), hash: `c${n}`.padEnd(64, '0'), height: 90_000 + n, time: day + after })) as never[]);
    expect((await countDay(day)).trend).toMatchObject({ blocks: 3, longGaps: 1, longestGapSeconds: 1_201 });
  });

  it('answers with a period of 30, 90 or 365 days, as JSON or as a file', async () => {
    const app = express();
    app.use('/api/v1/network', networkV1Routes);
    // While days are missing, no browser and no CDN may repeat the answer, and the file says how many.
    const early = await request(app).get('/api/v1/network/daily?days=30');
    expect([early.status, early.body.data.pending, early.headers['cdn-cache-control']]).toEqual([200, 5, 'no-store']);
    expect(early.headers['cache-control']).toContain('no-store');
    expect((await request(app).get('/api/v1/network/daily?format=csv')).headers['x-pending-days']).toBe('5');

    await dailyTrends.fill();
    const json = await request(app).get('/api/v1/network/daily?days=30');
    expect([json.status, json.body.data.series]).toEqual([200, counted()]);
    expect(json.headers['cache-control']).toContain('max-age=');
    expect(json.headers['cache-control']).not.toContain('no-store');
    expect((await request(app).get('/api/v1/network/daily')).body.data.series).toHaveLength(5);

    const csv = await request(app).get('/api/v1/network/daily?days=365&format=csv');
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('defcon-daily-365d.csv');
    expect(csv.headers['x-pending-days']).toBe('0');
    const lines = csv.text.split('\r\n');
    const [first] = counted();
    expect(lines).toHaveLength(7);
    expect(lines[0]).toBe('date_utc,blocks,average_block_seconds,gaps_over_20_minutes,longest_gap_seconds,average_difficulty,transfers,transferred_dfcn,staking_wallets,top_four_share_percent,new_addresses');
    expect(lines[1]).toBe(`2026-12-02,288,300.0,0,300,${first.difficulty},${first.transfers},${first.transferSat!.slice(0, -8)}.${first.transferSat!.slice(-8)},8,80.56,1`);

    for (const query of ['days=7', 'days=30&format=xml', 'days=abc']) expect((await request(app).get(`/api/v1/network/daily?${query}`)).status, query).toBe(400);
  });

  it('reads a day by index, not by going through the chain', async () => {
    const during = { $gte: START + 2 * DAY, $lt: START + 3 * DAY };
    for (const plan of [
      await Block.find({ time: during }).explain('queryPlanner'),
      await Transaction.find({ isCoinbase: false, 'vout.0.scriptPubKey.hex': { $gt: '' }, blocktime: during }).explain('queryPlanner'),
      await Address.find({ firstSeen: during }).explain('queryPlanner'),
    ]) {
      expect(JSON.stringify(plan)).toContain('IXSCAN');
      expect(JSON.stringify(plan)).not.toContain('COLLSCAN');
    }
  });
});
