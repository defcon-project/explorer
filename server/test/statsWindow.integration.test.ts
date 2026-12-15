import mongoose from 'mongoose';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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
const SAT = 100_000_000n;
const REWARD = 10_000n * SAT;
const STAKE = 500_000n * SAT;
const dec = (sat: bigint) => mongoose.Types.Decimal128.fromString(sat.toString());
const pay = (address: string, sat: bigint) => ({ valueSat: dec(sat), scriptPubKey: { type: 'pubkeyhash', hex: '76a9', addresses: [address] } });
// The empty first output of a proof-of-stake coinbase and of a coinstake.
const marker = { valueSat: dec(0n), scriptPubKey: { type: 'nonstandard', hex: '', addresses: [] } };

type Row = Record<string, unknown>;
type Chain = { blocks: Row[]; txs: Row[]; expected: { blockCount24h: number; txCount24h: number; transferSat: bigint; avg30d: number } };

/**
 * A chain as seen at `now`: one block a minute over the last 26 hours, and one an hour before that,
 * back to the 31st day. Each block has a coinbase, a coinstake and a payment; every fifth one of the
 * dense part has a second payment, and the sparse blocks of the oldest day have twenty, so a window
 * that is off by an hour or a day gives another figure. Blocks sit at half past the minute, away
 * from every edge.
 */
function chainAt(now: number): Chain {
  const times: number[] = [];
  const dense = 26 * 60;
  for (let n = 0; n < dense; n++) times.push(now - 30 - n * 60);
  for (let time = now - 30 - dense * 60; time > now - 31 * DAY; time -= 3_600) times.push(time);

  const blocks: Row[] = [];
  const txs: Row[] = [];
  const dayKey = (time: number) => new Date(time * 1000).toISOString().slice(0, 10);
  // The days of the 30-day trend: today and the 29 before it, by calendar day (UTC).
  const trendDays = new Set(Array.from({ length: 30 }, (_, i) => dayKey(now - i * DAY)));
  const expected = { blockCount24h: 0, txCount24h: 0, transferSat: 0n, avg30d: 0 };
  let trendBlocks = 0;
  let trendTxs = 0;

  times.forEach((time, n) => {
    const height = 100_000 - n;
    const hash = height.toString(16).padStart(64, 'b');
    const payments = n < dense ? (n % 5 === 0 ? 2 : 1) : trendDays.has(dayKey(time)) ? 1 : 20;
    const bodies: Array<{ isCoinbase: boolean; vin: Row[]; vout: Row[]; out: bigint }> = [
      { isCoinbase: true, vin: [{ coinbase: '00' }], vout: [marker, pay('DMasternode', REWARD)], out: REWARD },
      { isCoinbase: false, vin: [{ address: `DStaker${n % 3}` }], vout: [marker, pay(`DStaker${n % 3}`, STAKE)], out: STAKE },
      // Amounts that differ by block and end in single satoshis.
      ...Array.from({ length: payments }, (_, i) => {
        const value = 1_000n * SAT + BigInt(n * 7 + i + 1);
        return { isCoinbase: false, vin: [{ address: 'DPayer' }], vout: [pay('DPayee', value), pay('DPayer', 5n * SAT)], out: value + 5n * SAT };
      }),
    ];
    const txids = bodies.map((_, i) => `${height.toString(16)}e${i.toString(16)}`.padStart(64, '0'));
    bodies.forEach(({ out, ...body }, i) => {
      txs.push({ txid: txids[i], blockhash: hash, blockheight: height, blocktime: time, totalValueOutSat: dec(out), ...body });
    });
    blocks.push({
      hash, height, time, nTx: txids.length, size: 500, difficulty: 1, version: 1, merkleroot: 'm'.repeat(64), nonce: 0, bits: '1d00ffff',
      rewardSat: dec(REWARD), totalValueOutSat: dec(bodies.reduce((sum, body) => sum + body.out, 0n)), txids,
    });

    if (time >= now - DAY) {
      expected.blockCount24h += 1;
      expected.txCount24h += txids.length;
      expected.transferSat += bodies.slice(2).reduce((sum, body) => sum + body.out, 0n);
    }
    if (trendDays.has(dayKey(time))) {
      trendBlocks += 1;
      trendTxs += txids.length;
    }
  });
  expected.avg30d = Math.round((trendTxs / trendBlocks) * 100) / 100;
  return { blocks, txs, expected };
}

async function store(chain: Chain): Promise<void> {
  await Promise.all([Block.deleteMany({}), Transaction.deleteMany({})]);
  await Promise.all([Block.collection.insertMany(chain.blocks), Transaction.collection.insertMany(chain.txs)]);
}

describe.skipIf(!baseUri)('24-hour and 30-day figures with disposable MongoDB', () => {
  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}sw`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Block.init(), Transaction.init(), Address.init()]);
  }, 60_000);
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  /** The statistics as computed at that moment. */
  async function statsAt(now: number) {
    vi.spyOn(Date, 'now').mockReturnValue(now * 1000);
    vi.spyOn(chainTipService, 'getChainTip').mockResolvedValue({ height: 100_000, time: now - 30, hash: 'tip' });
    vi.spyOn(masternodeService, 'fetchRawMasternodes').mockResolvedValue([{ status: 'ENABLED' }] as never);
    vi.spyOn(rpcService, 'getNetworkHashPS').mockResolvedValue(0);
    vi.spyOn(rpcService, 'getNetworkInfo').mockResolvedValue({ connections: 8 });
    vi.spyOn(rpcService, 'getMempoolInfo').mockResolvedValue({ size: 0, bytes: 0 });
    vi.spyOn(rpcService, 'getDifficulty').mockResolvedValue(1);
    vi.spyOn(rpcService, 'getBlockCount').mockResolvedValue(100_000);
    vi.spyOn(rpcService, 'getBlockchainInfo').mockResolvedValue({ moneysupply: 11_000_000_000, blocks: 100_000 });
    return getStatsData(true);
  }

  it.each(['14:00', '14:05', '14:30', '14:59'])('are exact at %s, whatever part of the hour has passed', async (clock) => {
    const now = Date.parse(`2026-12-01T${clock}:00Z`) / 1000;
    const chain = chainAt(now);
    await store(chain);

    const stats = await statsAt(now);

    expect(chain.expected.blockCount24h).toBe(1_440);
    expect(stats.blockCount24h).toBe(1_440);
    expect(stats.txCount24h).toBe(chain.expected.txCount24h);
    expect(stats.avgTxPerBlock30d).toBe(chain.expected.avg30d);
    // Payments only, change included: no reward, and no staked coins on their way back to the staker.
    expect(stats.transferValue24h).toBe(Number(chain.expected.transferSat) / 1e8);
    // The field that counts every output keeps its meaning.
    expect(stats.totalValueTransferred24h).toBe(Number(chain.expected.transferSat + 1_440n * (REWARD + STAKE)) / 1e8);
    expect(stats.stakingWallets).toBe(3);
  });

  it('leaves the transfer volume out, rather than understating it, when a stake of the day is not indexed', async () => {
    const now = Date.parse('2026-12-01T14:30:00Z') / 1000;
    const chain = chainAt(now);
    await store(chain);
    const coinstakeId = (chain.blocks[700].txids as string[])[1];
    await Transaction.deleteOne({ txid: coinstakeId });

    const stats = await statsAt(now);

    expect(stats).not.toHaveProperty('transferValue24h', expect.anything());
    expect(stats.blockCount24h).toBe(1_440);
    expect(stats.stakingWallets).toBe(3);
  });

  it('reports no blocks and no transfers when nothing was indexed in the last day', async () => {
    const now = Date.parse('2026-12-01T14:30:00Z') / 1000;
    await store(chainAt(now - 3 * DAY));

    const stats = await statsAt(now);

    expect(stats.blockCount24h).toBe(0);
    expect(stats.transferValue24h).toBe(0);
    expect(stats.txCount24h).toBe(0);
  });
});
