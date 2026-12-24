import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import addressesRoutes from '../src/routes/addresses.routes';
import blocksRoutes from '../src/routes/blocks.routes';
import * as dashboard from '../src/routes/dashboard.routes';
import transactionsRoutes from '../src/routes/transactions.routes';
import { Address } from '../src/models/Address';
import { Block } from '../src/models/Block';
import { SyncState } from '../src/models/SyncState';
import { Transaction } from '../src/models/Transaction';
import * as masternodeService from '../src/services/masternode.service';
import { realtimeService } from '../src/services/realtime.service';
import { rpcService } from '../src/services/rpc.service';
import { syncService } from '../src/services/sync.service';
import { telegramService } from '../src/services/telegram.service';
import { rawAmounts, rawJson, startRawNode, type RawAnswer } from './fixtures/rawNode';

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const baseUri = process.env.TEST_POSE_MONGO_URI;

// Amounts that a JavaScript number cannot hold, from the text of the node's answer to the answer of
// the explorer: a block pays two of them, the next block spends both, and a third transaction that
// spends the result still waits for its block.

const HOLDER = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const RECEIVER = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const MASTERNODE = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
/** 2^53 + 1 satoshis, the first whole amount that is lost in a JavaScript number. */
const PAID = 9_007_199_254_740_993n;
const FEE = 225n;
const SENT = 2n * PAID - FEE;
const PENDING_FEE = 226n;

const START_TIME = Math.floor(Date.now() / 1000) - 3_600;
const hashOf = (height: number) => `a${height}`.padStart(64, '0');
const txidOf = (label: string) => Buffer.from(label).toString('hex').padStart(64, '0');

const pay = (n: number, sat: bigint, address: string) => ({
  ...rawAmounts(sat), n, scriptPubKey: { asm: '', hex: `76a914${'00'.repeat(20)}88ac`, type: 'pubkeyhash', address },
});
// As this node writes an input: without the amount and the address of what it spends.
const spend = (label: string, vout: number) => ({ txid: txidOf(label), vout, scriptSig: { asm: '', hex: '' }, sequence: 0 });
const tx = (label: string, vin: unknown[], vout: unknown[]) => ({ txid: txidOf(label), version: 2, type: 0, size: 225, locktime: 0, vin, vout });
const coinbase = (height: number, extra: unknown[] = []) =>
  tx(`c${height}`, [{ coinbase: '03aa0d02', sequence: 0 }], [pay(0, 500_000_000_000n, MASTERNODE), ...extra]);

const BLOCKS = [
  [coinbase(0)],
  [coinbase(1, [pay(1, PAID, HOLDER), pay(2, PAID, HOLDER)])],
  [coinbase(2), tx('payment', [spend('c1', 1), spend('c1', 2)], [pay(0, SENT, RECEIVER)])],
].map((txs, height, all) => ({
  hash: hashOf(height), confirmations: all.length - height, size: 300, height, version: 1, merkleroot: 'm'.repeat(64),
  time: START_TIME + height * 150, mediantime: START_TIME + height * 150, nonce: 0, bits: '1d00ffff', difficulty: 1,
  chainwork: '00', nTx: txs.length, mint: 5500, tx: txs,
  ...(height > 0 ? { previousblockhash: hashOf(height - 1) } : {}),
}));
const TIP = BLOCKS.length - 1;
const WAITING = tx('waiting', [spend('payment', 0)], [pay(0, SENT - PENDING_FEE, HOLDER)]);

function answer(method: string, params: unknown[]): RawAnswer {
  const result = (value: unknown): RawAnswer => ({ body: rawJson({ result: value, error: null, id: 1 }) });
  const refuse = (message: string): RawAnswer => ({ status: 500, body: JSON.stringify({ result: null, error: { code: -5, message }, id: 1 }) });
  const ids = Array.isArray(params[0]) ? (params[0] as string[]) : [];
  switch (method) {
    case 'getblockcount': return result(TIP);
    case 'getblockhash': return result(hashOf(params[0] as number));
    case 'getblock': {
      const block = BLOCKS.find((candidate) => candidate.hash === params[0]);
      if (!block) return refuse('Block not found');
      return result(params[1] === 1 ? { ...block, tx: block.tx.map((entry) => entry.txid) } : block);
    }
    case 'getblockchaininfo': return result({ blocks: TIP, moneysupply: 11_000_000_000, mint: 5500 });
    case 'gettxchainlocks': return result(ids.map((id) => ({ height: -1, chainlock: false, mempool: id === WAITING.txid })));
    case 'getislocks': return result(ids.map(() => 'None'));
    case 'getrawtransaction': return params[0] === WAITING.txid ? result(WAITING) : refuse('No such mempool or blockchain transaction');
    case 'getmempoolentry':
      return params[0] === WAITING.txid
        ? result({ time: START_TIME + 600, fees: { base: 0.00000226 }, instantlock: 'false' })
        : refuse('Transaction not in mempool');
    default: return refuse(`${method} is not part of this test`);
  }
}

describe.skipIf(!baseUri)('large amounts from the node to the API, with disposable MongoDB', () => {
  const app = express();
  app.use('/api/address', addressesRoutes);
  app.use('/api/block', blocksRoutes);
  app.use('/api/tx', transactionsRoutes);
  const read = async (path: string) => {
    const response = await request(app).get(path);
    expect(response.status, path).toBe(200);
    return response.body.data;
  };
  let node: Awaited<ReturnType<typeof startRawNode>>;

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    node = await startRawNode(rpcService, answer);
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}ra`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Block.init(), Transaction.init(), Address.init(), SyncState.init()]);
  }, 60_000);
  beforeEach(async () => {
    vi.spyOn(realtimeService, 'publishNewBlock').mockImplementation(() => undefined);
    vi.spyOn(realtimeService, 'publishNewTx').mockImplementation(() => undefined);
    vi.spyOn(realtimeService, 'publishSyncStatus').mockImplementation(() => undefined);
    vi.spyOn(telegramService, 'notifyNewBlock').mockImplementation(() => undefined);
    vi.spyOn(masternodeService, 'fetchRawMasternodes').mockResolvedValue([] as never);
    // Near the tip the sync starts a home page refresh and does not wait for it.
    vi.spyOn(dashboard, 'prewarmDashboardOverviewCache').mockResolvedValue(undefined);
    await Promise.all([Block.deleteMany({}), Transaction.deleteMany({}), Address.deleteMany({}), SyncState.deleteMany({})]);
    await SyncState.create({ key: 'main', lastSyncedHeight: -1, lastSyncedHash: '', addressIndexVersion: 3, satoshiDataVersion: 3 });
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    await node?.close();
  });

  it('keeps every satoshi in transactions, fees, blocks and address balances', async () => {
    await syncService.sync();

    const paid = await read(`/api/tx/${txidOf('c1')}`);
    expect(paid.vout.map((output: { valueSat: string }) => output.valueSat)).toEqual(['500000000000', String(PAID), String(PAID)]);

    const payment = await read(`/api/tx/${txidOf('payment')}`);
    expect(payment.vin.map((input: { valueSat: string }) => input.valueSat)).toEqual([String(PAID), String(PAID)]);
    expect(payment).toMatchObject({
      totalValueInSat: String(2n * PAID), totalValueOutSat: String(SENT), feeSat: String(FEE), vout: [{ valueSat: String(SENT) }],
    });

    expect(await read(`/api/block/${hashOf(1)}`)).toMatchObject({ totalValueOutSat: String(500_000_000_000n + 2n * PAID) });
    expect(await read(`/api/address/${HOLDER}/balance`)).toMatchObject({
      totalReceivedSat: String(2n * PAID), totalSentSat: String(2n * PAID), balanceSat: '0',
    });
    expect(await read(`/api/address/${RECEIVER}/balance`)).toMatchObject({ balanceSat: String(SENT) });

    const waiting = await read(`/api/tx/${WAITING.txid}`);
    expect(waiting).toMatchObject({
      pending: true, totalValueInSat: String(SENT), totalValueOutSat: String(SENT - PENDING_FEE), feeSat: String(PENDING_FEE),
      vin: [{ valueSat: String(SENT), address: RECEIVER }], vout: [{ valueSat: String(SENT - PENDING_FEE) }],
    });
  }, 60_000);
});
