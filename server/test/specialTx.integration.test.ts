import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import * as dashboard from '../src/routes/dashboard.routes';
import transactionsRoutes from '../src/routes/transactions.routes';
import { Address } from '../src/models/Address';
import { Block } from '../src/models/Block';
import { SyncState } from '../src/models/SyncState';
import { Transaction } from '../src/models/Transaction';
import * as masternodeService from '../src/services/masternode.service';
import { realtimeService } from '../src/services/realtime.service';
import { rpcService } from '../src/services/rpc.service';
import { forgetSpecialTxForTests } from '../src/services/specialTx.service';
import { syncService } from '../src/services/sync.service';
import { telegramService } from '../src/services/telegram.service';
import { coinbase, hex64, quorumCommitment, register, revoke, updateRegistrar, updateService } from './fixtures/specialTxs';

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const baseUri = process.env.TEST_POSE_MONGO_URI;

// One block with a transaction of each special type, one of a type the explorer does not explain, and
// an ordinary one: from the node's block, through the database, to the answer of the API.

const BLOCK = hex64('block-0');
const ordinary = {
  txid: hex64('ordinary'), version: 2, type: 0, size: 100, locktime: 0, vin: [],
  vout: [{ value: 1, valueSat: 100_000_000, n: 0, scriptPubKey: { asm: '', hex: '76', type: 'pubkeyhash', address: 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj' } }],
};
const unexplained = { ...ordinary, txid: hex64('unexplained'), version: 3, type: 10, poseServiceTx: { version: 1 } };
const SPECIAL = [coinbase(), register(), updateService(), updateRegistrar(), revoke(), quorumCommitment()];
const TXS = [...SPECIAL, ordinary, unexplained];
const TIME = Math.floor(Date.now() / 1000) - 600;

describe.skipIf(!baseUri)('special transactions from the block to the API, with disposable MongoDB', () => {
  const app = express();
  app.use('/api/tx', transactionsRoutes);
  const open = async (txid: string) => {
    const response = await request(app).get(`/api/tx/${txid}`);
    expect(response.status).toBe(200);
    return response.body.data;
  };
  let node: MockInstance<typeof rpcService.getRawTransaction>;

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}st`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Block.init(), Transaction.init(), Address.init(), SyncState.init()]);
  }, 60_000);
  beforeEach(async () => {
    vi.spyOn(realtimeService, 'publishNewBlock').mockImplementation(() => undefined);
    vi.spyOn(realtimeService, 'publishNewTx').mockImplementation(() => undefined);
    vi.spyOn(realtimeService, 'publishSyncStatus').mockImplementation(() => undefined);
    vi.spyOn(telegramService, 'notifyNewBlock').mockImplementation(() => undefined);
    vi.spyOn(masternodeService, 'fetchRawMasternodes').mockResolvedValue([] as never);
    vi.spyOn(dashboard, 'prewarmDashboardOverviewCache').mockResolvedValue(undefined);
    vi.spyOn(rpcService, 'getBlockCount').mockResolvedValue(0);
    vi.spyOn(rpcService, 'getBlockHash').mockResolvedValue(BLOCK);
    vi.spyOn(rpcService, 'getBlockchainInfo').mockResolvedValue({ blocks: 0 });
    vi.spyOn(rpcService, 'getBlock').mockResolvedValue({
      hash: BLOCK, confirmations: 1, size: 300, height: 0, version: 1, merkleroot: 'm'.repeat(64), time: TIME, mediantime: TIME,
      nonce: 0, bits: '1d00ffff', difficulty: 1, chainwork: '00', nTx: TXS.length, mint: 5500, tx: TXS,
    });
    node = vi.spyOn(rpcService, 'getRawTransaction').mockRejectedValue(new Error('RPC getrawtransaction: not expected'));
    forgetSpecialTxForTests();
    await Promise.all([Block.deleteMany({}), Transaction.deleteMany({}), Address.deleteMany({}), SyncState.deleteMany({})]);
    await SyncState.create({ key: 'main', lastSyncedHeight: -1, lastSyncedHash: '', addressIndexVersion: 3, satoshiDataVersion: 3 });
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('stores the type of every transaction and the meaning of the special ones, and reads old ones from the node when they are opened', async () => {
    await syncService.sync();

    const stored = await Transaction.find().select({ txid: 1, txType: 1, 'special.kind': 1, _id: 0 }).lean<Array<{ txid: string; txType: number; special?: { kind: string } }>>();
    expect(Object.fromEntries(stored.map((tx) => [tx.txid, [tx.txType, tx.special?.kind]]))).toEqual({
      [coinbase().txid]: [5, 'coinbase'], [register().txid]: [1, 'register'], [updateService().txid]: [2, 'update-service'],
      [updateRegistrar().txid]: [3, 'update-registrar'], [revoke().txid]: [4, 'revoke'], [quorumCommitment().txid]: [6, 'quorum-commitment'],
      [ordinary.txid]: [0, undefined], [unexplained.txid]: [10, undefined],
    });

    // A stored one is answered from the database alone.
    expect(await open(quorumCommitment().txid)).toMatchObject({ txType: 6, special: { kind: 'quorum-commitment', quorumType: 7, signers: 55 } });
    expect(await open(ordinary.txid)).not.toHaveProperty('special');
    expect(node).not.toHaveBeenCalled();

    // As the transactions indexed by an older version are: without a type.
    await Transaction.collection.updateMany({}, { $unset: { txType: 1, special: 1 } });
    node.mockResolvedValue(revoke());
    expect(await open(revoke().txid)).toMatchObject({ txType: 4, special: { kind: 'revoke', reason: 'compromised-keys' } });
    expect(node).toHaveBeenCalledTimes(1);
    expect(node).toHaveBeenCalledWith(revoke().txid, true, BLOCK);
    // Opening it does not write into the database.
    expect(await Transaction.countDocuments({ txType: { $exists: true } })).toBe(0);

    // When the node cannot say, the transaction is answered as before, without its meaning.
    node.mockRejectedValue(new Error('RPC getrawtransaction: socket hang up'));
    const unread = await open(register().txid);
    expect(unread).toMatchObject({ txid: register().txid, version: 3, blockheight: 0 });
    expect(unread).not.toHaveProperty('special');
    expect(unread).not.toHaveProperty('txType');
  }, 60_000);
});
