import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TxView } from '../../client/src/types/api';
import { classifyTransaction } from '../../client/src/components/flow/flowModel';
import addressRoutes from '../src/routes/addresses.routes';
import { Address } from '../src/models/Address';
import { Transaction } from '../src/models/Transaction';
import * as chainTipService from '../src/services/chainTip.service';
import { syncService } from '../src/services/sync.service';
import { collectAddressDeltas, collectInvolvedAddresses, mergeAddressDeltas, type AddressDelta } from '../src/services/sync/addressIndexing';

// What the rows of an address page add up to, against the address index that gives its balance: the
// stored transactions go through the real rebuild, the real endpoint and the code that draws a row.

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const baseUri = process.env.TEST_POSE_MONGO_URI;

const A = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const B = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const C = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
/** One satoshi more than a floating-point number can tell apart from its neighbour. */
const LARGE = '9007199254740993';

const dec = (sat: string) => mongoose.Types.Decimal128.fromString(sat);
const coins = (sat: string, address: string) => ({ txid: 'f'.repeat(64), vout: 0, address, valueSat: dec(sat) });
const pay = (sat: string, ...addresses: string[]) => ({
  valueSat: dec(sat),
  scriptPubKey: { type: addresses.length > 1 ? 'multisig' : addresses.length === 1 ? 'pubkeyhash' : 'nonstandard', addresses },
});

const TXS = [
  { isCoinbase: true, vin: [{ coinbase: '03aa0d02' }], vout: [pay('0'), pay(LARGE, A)] },
  { isCoinbase: true, vin: [{ coinbase: '03aa0d02' }], vout: [pay('0'), pay('1000000000000', C)] },
  // 1, 10 and 11 satoshi for A.
  { isCoinbase: false, vin: [coins('1000000000000', C)], vout: [pay('1', A), pay('10', A), pay('999999990000', C)] },
  { isCoinbase: false, vin: [coins('999999990000', C)], vout: [pay('11', A), pay('999999980000', C)] },
  // One output for B and A together; A is not the first of the two.
  { isCoinbase: false, vin: [coins('999999980000', C)], vout: [pay('700000001', B, A), pay('999299970000', C)] },
  // A spends the large output and gets all but 1,001 satoshi of it back.
  { isCoinbase: false, vin: [coins(LARGE, A)], vout: [pay('1', B), pay('9007199254739992', A)] },
  // A stake: an empty first output, the coins back with the reward.
  { isCoinbase: false, vin: [coins('999299970000', C)], vout: [pay('0'), pay('1049299970000', C)] },
].map((tx, height) => ({
  ...tx,
  txid: String(height + 1).repeat(64),
  blockhash: '9'.repeat(64),
  blockheight: height,
  blocktime: 1_800_000_000 + height * 150,
  involvedAddresses: collectInvolvedAddresses(tx.vin, tx.vout),
}));

const internals = syncService as unknown as { rebuildAddressIndexFromTransactions: () => Promise<void> };

describe.skipIf(!baseUri)('the rows of an address page and the address index, with disposable MongoDB', () => {
  const app = express();
  app.use('/api/address', addressRoutes);

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}ar`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Transaction.init(), Address.init()]);
  });
  beforeEach(async () => {
    vi.spyOn(chainTipService, 'getChainTip').mockResolvedValue({ height: 10, time: 1_800_001_500, hash: 'tip' });
    await Promise.all([Transaction.deleteMany({}), Address.deleteMany({})]);
    await Transaction.insertMany(TXS);
    await internals.rebuildAddressIndexFromTransactions();
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  /** What the rows of every page of an address add up to. */
  async function rowTotals(address: string) {
    let receivedSat = BigInt(0);
    let sentSat = BigInt(0);
    let netSat = BigInt(0);
    for (let page = 1, pages = 1; page <= pages; page++) {
      const answer = await request(app).get(`/api/address/${address}/txs`).query({ page, limit: 2 });
      expect(answer.status).toBe(200);
      pages = answer.body.pagination.pages;
      for (const tx of answer.body.data as TxView[]) {
        const row = classifyTransaction(tx, address);
        receivedSat += row.receivedSat!;
        sentSat += row.sentSat!;
        netSat += row.netSat!;
      }
    }
    return { receivedSat: String(receivedSat), sentSat: String(sentSat), balanceSat: String(netSat) };
  }

  it('add up to the balance, to the satoshi, for small, very large and shared outputs', async () => {
    const live = new Map<string, AddressDelta>();
    for (const tx of TXS) mergeAddressDeltas(live, collectAddressDeltas(tx.vin, tx.vout, tx.isCoinbase));

    for (const address of [A, B, C]) {
      const stored = await request(app).get(`/api/address/${address}/balance`);
      expect(stored.status).toBe(200);
      const index = {
        receivedSat: stored.body.data.totalReceivedSat,
        sentSat: stored.body.data.totalSentSat,
        balanceSat: stored.body.data.balanceSat,
      };
      expect({ address, ...(await rowTotals(address)) }).toEqual({ address, ...index });
      // The index itself is the same from a rebuild and from block by block.
      const delta = live.get(address)!;
      expect({ receivedSat: String(delta.receivedSat), sentSat: String(delta.sentSat) })
        .toEqual({ receivedSat: index.receivedSat, sentSat: index.sentSat });
    }
    // A got the two-address output in full, though it is not the first of its addresses.
    expect((await rowTotals(A)).receivedSat).toBe(String(BigInt(LARGE) + BigInt('9007199254739992') + BigInt(1 + 10 + 11 + 700000001)));
  });
});
