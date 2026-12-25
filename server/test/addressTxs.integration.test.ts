import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import addressRoutes from '../src/routes/addresses.routes';
import addressV1Routes from '../src/routes/v1/address.v1.routes';
import transactionsRoutes from '../src/routes/transactions.routes';
import { Address } from '../src/models/Address';
import { Transaction } from '../src/models/Transaction';
import * as chainTipService from '../src/services/chainTip.service';
import { base58CheckEncode } from '../src/utils/addressEncoding';

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const baseUri = process.env.TEST_POSE_MONGO_URI;

const STAKER = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const MINER = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const OTHER = 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf';
// Addresses of scripts (P2SH): the burn address, and one that starts with a 9.
const SCRIPT = 'AC2zvtqVV5F3SLuCx8hNXmJupiGkXXefW6';
const SCRIPT_NINE = '9xS824QLL9LCpYBk5r8yThrArLptB8pVYv';
const dec = (sat: string) => mongoose.Types.Decimal128.fromString(sat);
const out = (sat: string, address?: string, type = address ? 'pubkeyhash' : 'nonstandard') => ({
  valueSat: dec(sat),
  scriptPubKey: { type, ...(address ? { addresses: [address] } : {}) },
});

// Shaped like the chain's transactions: a stake spends one output back to the same address
// with an empty first output, a block reward has a coinbase input, a transfer pays a fee.
const TXS = [
  {
    txid: 'a'.repeat(64),
    txType: 0,
    blockheight: 300,
    isCoinbase: false,
    vin: [{ txid: 'f'.repeat(64), vout: 1, address: STAKER, valueSat: dec('2537500000000') }],
    vout: [out('0'), out('2587500000000', STAKER, 'pubkey')],
    totalValueInSat: dec('2537500000000'),
    totalValueOutSat: dec('2587500000000'),
    feeSat: dec('0'),
    involvedAddresses: [STAKER],
  },
  {
    txid: 'b'.repeat(64),
    txType: 5,
    blockheight: 299,
    isCoinbase: true,
    vin: [{ coinbase: '03aa0d02' }],
    vout: [out('0'), out('1000000000000', STAKER)],
    totalValueInSat: dec('0'),
    totalValueOutSat: dec('1000000000000'),
    feeSat: dec('0'),
    involvedAddresses: [STAKER],
  },
  {
    txid: 'c'.repeat(64),
    blockheight: 298,
    isCoinbase: false,
    vin: [{ txid: 'e'.repeat(64), vout: 0, address: STAKER, valueSat: dec('50000000000') }],
    vout: [out('10000000000', OTHER), out('39999990000', STAKER)],
    totalValueInSat: dec('50000000000'),
    totalValueOutSat: dec('49999990000'),
    feeSat: dec('10000'),
    involvedAddresses: [STAKER, OTHER],
  },
];

describe.skipIf(!baseUri)('address transaction list with disposable MongoDB', () => {
  const app = express();
  app.use('/api/address', addressRoutes);
  app.use('/api/tx', transactionsRoutes);
  app.use('/api/v1/address', addressV1Routes);

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with the PoSe suites that may run at the same time.
    await mongoose.connect(`${baseUri}ad`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Transaction.init(), Address.init()]);
  });
  beforeEach(async () => {
    vi.spyOn(chainTipService, 'getChainTip').mockResolvedValue({ height: 310, time: 1_800_000_000, hash: 'tip' });
    await Promise.all([Transaction.deleteMany({}), Address.deleteMany({})]);
    await Transaction.insertMany(TXS.map((tx) => ({ ...tx, blockhash: tx.txid.replace(/./g, '9'), blocktime: 1_800_000_000 - (310 - tx.blockheight) * 60 })));
    await Address.create({ address: STAKER, txCount: TXS.length });
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('gives each listed transaction the same input total, fee, reward flag, type and output types as the transaction page', async () => {
    const list = await request(app).get(`/api/address/${STAKER}/txs`).query({ limit: 10 });
    expect(list.status).toBe(200);
    expect(list.body.data.map((tx: { txid: string }) => tx.txid)).toEqual(TXS.map((tx) => tx.txid));
    const outputTypes = (tx: { vout: Array<{ scriptPubKey?: { type?: string } }> }) =>
      tx.vout.map((output) => output.scriptPubKey?.type);

    for (const listed of list.body.data) {
      const detail = await request(app).get(`/api/tx/${listed.txid}`);
      expect(detail.status).toBe(200);
      for (const field of ['isCoinbase', 'txType', 'totalValueInSat', 'totalValueIn', 'totalValueOut', 'feeSat', 'fee']) {
        expect({ txid: listed.txid, field, value: listed[field] })
          .toEqual({ txid: listed.txid, field, value: detail.body.data[field] });
      }
      expect({ txid: listed.txid, types: outputTypes(listed) })
        .toEqual({ txid: listed.txid, types: outputTypes(detail.body.data) });
    }

    const [stake, reward, transfer] = list.body.data;
    // The third was indexed before the type was stored.
    expect([stake.txType, reward.txType, transfer.txType]).toEqual([0, 5, undefined]);
    // The empty first output of a stake or reward is "nonstandard" on both pages, not unknown.
    expect(outputTypes(stake)).toEqual(['nonstandard', 'pubkey']);
    expect(outputTypes(reward)).toEqual(['nonstandard', 'pubkeyhash']);
    expect(stake).toMatchObject({ isCoinbase: false, totalValueIn: 25375, totalValueOut: 25875, fee: 0 });
    expect(reward).toMatchObject({ isCoinbase: true, totalValueIn: 0, totalValueOut: 10000 });
    expect(transfer).toMatchObject({ isCoinbase: false, totalValueIn: 500, feeSat: '10000', fee: 0.0001 });
  });

  it('shows an address of a script like any other, on every endpoint', async () => {
    await Transaction.create({
      txid: 'd'.repeat(64), blockhash: '9'.repeat(64), blockheight: 306, blocktime: 1_800_000_000, isCoinbase: false,
      vin: [{ txid: 'f'.repeat(64), vout: 0, address: OTHER, valueSat: dec('300000000') }],
      vout: [
        { valueSat: dec('100000000'), scriptPubKey: { type: 'scripthash', hex: 'a914d6fbd0c9b807b4ce4dae9711413268d4b27bc42c87', addresses: [SCRIPT] } },
        { valueSat: dec('199999777'), scriptPubKey: { type: 'pubkeyhash', hex: '76a914', addresses: [OTHER] } },
      ],
      totalValueInSat: dec('300000000'), totalValueOutSat: dec('299999777'), feeSat: dec('223'), involvedAddresses: [OTHER, SCRIPT],
    });
    await Address.create({ address: SCRIPT, balanceSat: dec('100000000'), totalReceivedSat: dec('100000000'), txCount: 1 });
    const get = (path: string) => request(app).get(path);

    expect((await get(`/api/address/${SCRIPT}`)).body.data).toMatchObject({ address: SCRIPT, balance: 1, txCount: 1 });
    expect((await get(`/api/address/${SCRIPT}/balance`)).body.data).toMatchObject({ balanceSat: '100000000', totalSentSat: '0' });
    expect((await get(`/api/address/${SCRIPT}/txs`)).body.data.map((tx: { txid: string }) => tx.txid)).toEqual(['d'.repeat(64)]);
    expect((await get(`/api/address/${SCRIPT}/txs?kind=received`)).body.pagination.total).toBe(1);
    expect((await get(`/api/v1/address/${SCRIPT}/export.csv`)).text).toContain('d'.repeat(64));
    const graph = (await get(`/api/v1/address/${OTHER}/graph`)).body.data;
    expect(graph.nodes.map((node: { address: string }) => node.address)).toContain(SCRIPT);
    // What an output pays to a bare key has the key in the place of an address, and no place in the graph.
    const key = `02${'ab'.repeat(32)}`;
    await Transaction.updateOne({ txid: 'd'.repeat(64) }, { $push: { vout: { valueSat: dec('5'), scriptPubKey: { type: 'pubkey', hex: '21', addresses: [key] } }, involvedAddresses: key } });
    const again = (await get(`/api/v1/address/${OTHER}/graph?maxNodes=80&depth=2`)).body.data;
    expect(again.nodes.map((node: { address: string }) => node.address)).not.toContain(key);
    // One that the chain has not seen is unknown, not wrong.
    expect((await get(`/api/address/${SCRIPT_NINE}`)).status).toBe(404);
    expect((await get(`/api/address/${SCRIPT_NINE}/txs`)).body).toMatchObject({ success: true, data: [] });
  });

  it('refuses an address with a wrong checksum on every endpoint', async () => {
    for (const address of ['AC2zvtqVV5F3SLuCx8hNXmJupiGkXXefW7', 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rk']) {
      for (const path of [`/api/address/${address}`, `/api/address/${address}/balance`, `/api/address/${address}/txs`, `/api/v1/address/${address}/graph`, `/api/v1/address/${address}/rewards`, `/api/v1/address/${address}/export.csv`]) {
        const res = await request(app).get(path);
        expect({ path, status: res.status, message: res.body.error?.message }).toEqual({ path, status: 400, message: 'Invalid address checksum' });
      }
    }
  });

  it('lists every address of a shared output, at most 20, and nothing more for an output of one address', async () => {
    const keys = Array.from({ length: 21 }, (_, n) => base58CheckEncode(Buffer.concat([Buffer.from([30]), Buffer.alloc(20, n)])));
    const shared = (txid: string, addresses: string[]) => ({
      txid: txid.repeat(64), blockhash: '9'.repeat(64), blockheight: 305, blocktime: 1_800_000_000, isCoinbase: false,
      vin: [{ txid: 'f'.repeat(64), vout: 0, address: OTHER, valueSat: dec('500') }],
      vout: [{ valueSat: dec('500'), scriptPubKey: { type: 'multisig', addresses } }],
      involvedAddresses: [OTHER, ...addresses],
    });
    await Transaction.insertMany([shared('1', [MINER, STAKER]), shared('2', keys)]);

    const addressesOf = async (address: string, txid: string) => {
      const list = await request(app).get(`/api/address/${address}/txs`).query({ limit: 10 });
      expect(list.status).toBe(200);
      const tx = list.body.data.find((listed: { txid: string }) => listed.txid === txid.repeat(64));
      return tx.vout.map((output: { scriptPubKey: { addresses: string[] } }) => output.scriptPubKey.addresses);
    };
    expect(await addressesOf(STAKER, '1')).toEqual([[MINER, STAKER]]);
    expect(await addressesOf(MINER, '1')).toEqual([[MINER, STAKER]]);
    // Consensus allows 20 keys in one output; more can only be damaged data.
    expect(await addressesOf(keys[19], '2')).toEqual([keys.slice(0, 20)]);
    expect(await addressesOf(STAKER, 'c')).toEqual([[OTHER], [STAKER]]);
  });
});
