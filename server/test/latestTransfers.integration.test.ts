import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import dashboardRoutes, { invalidateDashboardCache } from '../src/routes/dashboard.routes';
import * as statsService from '../src/services/stats.service';
import * as chainTipService from '../src/services/chainTip.service';
import { rpcService } from '../src/services/rpc.service';
import { Transaction } from '../src/models/Transaction';

// The home page's "Transfers" list: the latest transactions that move coins, however old, found
// without reading the stakes and the chain's own transactions in between.
// This suite requires an explicitly supplied disposable localhost database.
const baseUri = process.env.TEST_POSE_MONGO_URI;

const STAKER = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const PAYEE = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const SENDER = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const RECEIVER = 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf';
const MN_OWNER = 'D9NofFTND226dT475V33QaHU9LKHK7UwVe';
const COLLATERAL = 'DSB3okoqqYbk4MPTX6arUKLTqUAsrpKDSD';
const TIP = 3_000;
const CHAIN_LENGTH = 300;
const COIN = 100_000_000n;
const P2PKH_HEX = '76a914' + '00'.repeat(20) + '88ac';

const dec = (sat: bigint) => mongoose.Types.Decimal128.fromString(sat.toString());
const id = (label: string, height: number) => `${label}${height}`.padStart(64, '0');
// A proof-of-stake coinbase and a coinstake open with an empty marker: worth nothing, no address, empty script.
const marker = () => ({ valueSat: dec(0n), scriptPubKey: { type: 'nonstandard', hex: '' } });
const pay = (coins: bigint, address: string) => ({
  valueSat: dec(coins * COIN), scriptPubKey: { type: 'pubkeyhash', hex: P2PKH_HEX, addresses: [address] },
});
const note = () => ({ valueSat: dec(0n), scriptPubKey: { type: 'nulldata', hex: '6a0474657374' } });
const spend = (label: string, height: number, coins: bigint, address?: string) => ({
  txid: id(label, height), vout: 0, valueSat: dec(coins * COIN), ...(address ? { address } : {}),
});

type Row = Record<string, unknown> & { txid: string; blockheight: number };

// One transaction that moves coins, every 25 blocks from TIP - 3 down: twelve in all, the oldest
// about 280 blocks below the tip. Between two of them lie 25 stakes and 8 or 9 of the chain's own
// transactions, so the tenth lies behind more than 200 other transactions.
const REAL_HEIGHTS = Array.from({ length: 12 }, (_, k) => TIP - 3 - 25 * k);

function realTransfer(k: number, height: number, common: Record<string, unknown>): Row {
  const txid = id(`tr${k}-`, height);
  if (k === 0) {
    // It opens with a zero-value note (OP_RETURN): still a transfer.
    return { ...common, txid, version: 2, isCoinbase: false, vin: [spend('a', height, 100n, SENDER)], vout: [note(), pay(40n, RECEIVER), pay(59n, SENDER)] };
  }
  if (k === 1) {
    // An ordinary payment to the sender's own address (gathering coins): a user's transaction.
    return { ...common, txid, version: 2, isCoinbase: false, vin: [spend('a', height, 30n, SENDER), spend('b', height, 20n, SENDER)], vout: [pay(49n, SENDER)] };
  }
  if (k === 2) {
    // A masternode registration that creates its collateral on another address: coins move.
    return { ...common, txid, version: 3, txType: 1, isCoinbase: false, vin: [spend('a', height, 1_100n, MN_OWNER)], vout: [pay(1_000n, COLLATERAL), pay(99n, MN_OWNER)] };
  }
  if (k === 3) {
    // A special transaction with one output for its own and another address together: only all of the
    // output's addresses tell that it pays somebody else, and the answer gives just the first.
    return {
      ...common, txid, version: 3, txType: 3, isCoinbase: false, vin: [spend('a', height, 100n, MN_OWNER)],
      vout: [{ valueSat: dec(99n * COIN), scriptPubKey: { type: 'multisig', hex: '5121' + '02'.repeat(33) + '51ae', addresses: [MN_OWNER, COLLATERAL] } }],
    };
  }
  return { ...common, txid, version: 2, isCoinbase: false, vin: [spend('a', height, 100n, SENDER)], vout: [pay(40n, RECEIVER), pay(59n, SENDER)] };
}

/** Transactions that carry no coins from anyone to anyone else; none of them may be listed. */
function notTransfers(height: number, common: Record<string, unknown>): Row[] {
  const rows: Row[] = [];
  if (height === TIP - 1 || height === TIP - 50 || height === TIP - 120) {
    // A masternode's provider transaction: its wallet pays the fee and sends the rest back (Core's FundSpecialTx).
    // The oldest was indexed before the type was stored: its version alone tells.
    const type = height === TIP - 120 ? {} : { txType: 2 };
    rows.push({ ...common, txid: id('pro', height), version: 3, ...type, isCoinbase: false, vin: [spend('m', height, 500n, MN_OWNER)], vout: [pay(499n, MN_OWNER)] });
  }
  if (height === TIP - 10) {
    // A coinstake whose first input was stored without its address: still a stake, its staker unknown.
    rows.push({ ...common, txid: id('csx', height), version: 2, isCoinbase: false, vin: [spend('k', height, 25_000n)], vout: [marker(), pay(25_500n, STAKER)] });
  }
  if (height === TIP - 15) {
    // Its first output was stored without a script, so nothing tells it apart from a stake.
    rows.push({ ...common, txid: id('nos', height), version: 2, isCoinbase: false, vin: [spend('n', height, 10n, SENDER)], vout: [{ valueSat: dec(9n * COIN), scriptPubKey: { type: 'pubkeyhash', addresses: [RECEIVER] } }] });
  }
  if (height === TIP - 20) {
    // Spends coins into a note alone: all of it went to the fee, to nobody.
    rows.push({ ...common, txid: id('burn', height), version: 2, isCoinbase: false, vin: [spend('b', height, 1n, SENDER)], vout: [note()] });
  }
  return rows;
}

function chain(): Row[] {
  const txs: Row[] = [];
  for (let n = 0; n < CHAIN_LENGTH; n++) {
    const height = TIP - n;
    const common = { blockhash: height.toString(16).padStart(64, 'a'), blockheight: height, blocktime: 1_800_000_000 + height * 150 };
    txs.push({ ...common, txid: id('cb', height), isCoinbase: true, vin: [{ coinbase: '03aa0d02' }], vout: [marker(), pay(10_000n, PAYEE)] });
    txs.push({
      ...common, txid: id('cs', height), version: 2, isCoinbase: false,
      vin: n % 2 === 0
        ? [spend('p', height, 25_000n, STAKER)]
        : [spend('p', height, 24_000n, STAKER), spend('g', height, 1_000n, COLLATERAL)],
      vout: [marker(), pay(25_500n, STAKER)],
    });
    // The chain's own transactions without inputs or outputs, such as quorum commitments.
    if (n % 3 === 0) txs.push({ ...common, txid: id('qc', height), version: 3, txType: 6, isCoinbase: false, vin: [], vout: [] });
    txs.push(...notTransfers(height, common));
    const k = REAL_HEIGHTS.indexOf(height);
    if (k >= 0) txs.push(realTransfer(k, height, common));
  }
  return txs;
}

const EXPECTED = REAL_HEIGHTS.slice(0, 10).map((height, k) => id(`tr${k}-`, height));

type ProfileEntry = { op: string; docsExamined?: number; planSummary?: string; command?: { filter?: Record<string, unknown> }; originatingCommand?: { filter?: Record<string, unknown> } };

describe.skipIf(!baseUri)('the home page transfers list with disposable MongoDB', () => {
  const app = express();
  app.use('/api/dashboard', dashboardRoutes);

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}lt`, { serverSelectionTimeoutMS: 5000 });
    await Transaction.init();
    await Transaction.deleteMany({});
    await Transaction.insertMany(chain());
  });
  beforeEach(() => {
    invalidateDashboardCache();
    vi.spyOn(statsService, 'getStatsData').mockResolvedValue({} as never);
    vi.spyOn(chainTipService, 'getChainTip').mockResolvedValue({ height: TIP, time: 1_800_000_000 + TIP * 150, hash: 'tip' });
    vi.spyOn(rpcService, 'getBlockCount').mockResolvedValue(TIP);
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('lists the ten latest transactions that move coins, however many stakes and protocol transactions lie between them', async () => {
    const res = await request(app).get('/api/dashboard/overview');

    expect(res.status).toBe(200);
    const transfers = res.body.data.transfers as Array<{ txid: string }>;
    expect(transfers.map((tx) => tx.txid)).toEqual(EXPECTED);
  });

  it('says of each of the latest transactions whether it moves coins, and of what type it is', async () => {
    const res = await request(app).get('/api/dashboard/overview');

    const txs = res.body.data.txs as Array<{ txid: string; transfer: boolean; txType?: number }>;
    // Block rewards, stakes and the transfer were stored without a type here.
    expect(txs.map(({ txid, transfer, txType }) => [txid, transfer, txType])).toEqual([
      [id('qc', TIP), false, 6], [id('cs', TIP), false, undefined], [id('cb', TIP), false, undefined],
      [id('pro', TIP - 1), false, 2], [id('cs', TIP - 1), false, undefined], [id('cb', TIP - 1), false, undefined],
      [id('cs', TIP - 2), false, undefined], [id('cb', TIP - 2), false, undefined],
      [id('tr0-', TIP - 3), true, undefined], [id('qc', TIP - 3), false, 6],
    ]);
    const transfers = res.body.data.transfers as Array<{ transfer: boolean; txType?: number }>;
    expect(transfers.map((tx) => tx.transfer)).toEqual(Array(10).fill(true));
    expect(transfers[2].txType).toBe(1);
  });

  it('finds them through the transfers index, reading about as many transactions as it lists', async () => {
    const db = mongoose.connection.db!;
    await db.command({ profile: 0 });
    await db.collection('system.profile').drop().catch(() => undefined);
    await db.command({ profile: 2 });
    try {
      const res = await request(app).get('/api/dashboard/overview');
      expect(res.status).toBe(200);
    } finally {
      await db.command({ profile: 0 });
    }

    const entries = await db.collection<ProfileEntry>('system.profile')
      .find({ ns: `${db.databaseName}.transactions`, op: { $in: ['query', 'getmore'] } })
      .toArray();
    // The overview's only read of transactions that leaves out the block rewards.
    const transferReads = entries.filter((entry) => {
      const filter = entry.command?.filter ?? entry.originatingCommand?.filter ?? {};
      return filter.isCoinbase === false;
    });
    expect(transferReads.length).toBeGreaterThan(0);
    const examined = transferReads.reduce((sum, entry) => sum + (entry.docsExamined ?? 0), 0);
    // The chain holds 418 transactions that are not block rewards: 300 stakes, 100 protocol
    // transactions and 18 others, of which 16 can be transfers (the twelve transfers, three provider
    // transactions and one that pays nothing). A scan along the height index reads hundreds of them
    // to reach the tenth transfer; the transfers index at most those 16.
    expect(await Transaction.countDocuments({ isCoinbase: false })).toBe(418);
    expect(examined).toBeGreaterThanOrEqual(10);
    expect(examined).toBeLessThanOrEqual(16);
    expect(transferReads.every((entry) => entry.planSummary?.startsWith('IXSCAN'))).toBe(true);
  });

  it('after the blocks of a transfer are replaced, it is no longer listed and the next older one is', async () => {
    // What a rollback leaves behind: the transactions above the fork point are gone.
    await Transaction.deleteMany({ blockheight: { $gte: REAL_HEIGHTS[0] } });
    invalidateDashboardCache();

    const res = await request(app).get('/api/dashboard/overview');

    const transfers = res.body.data.transfers as Array<{ txid: string }>;
    expect(transfers.map((tx) => tx.txid)).toEqual(REAL_HEIGHTS.slice(1, 11).map((height, k) => id(`tr${k + 1}-`, height)));
  });
});
