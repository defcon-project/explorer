import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { masternodeHistoryApiResponseSchema } from '@defcon/shared/dist/contracts';
import { readSpecialTx } from '../src/domain/transactions/specialTx';
import { Block } from '../src/models/Block';
import { Transaction } from '../src/models/Transaction';
import masternodesV1Routes from '../src/routes/v1/masternodes.v1.routes';
import { bumpChainEpoch } from '../src/services/chainEpoch.service';
import { invalidateChainTip } from '../src/services/chainTip.service';
import * as masternodeService from '../src/services/masternode.service';
import { newestChanges } from '../src/services/masternodeHistory.service';
import { rpcService } from '../src/services/rpc.service';
import { forgetSpecialTxForTests } from '../src/services/specialTx.service';
import { ADDRESS, PRO_TX, coinbase, hex64, register, revoke, updateRegistrar, updateService } from './fixtures/specialTxs';

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const baseUri = process.env.TEST_POSE_MONGO_URI;

const OTHER = hex64('other-masternode');
const TIME = 1_790_000_000;
const blockHash = (height: number) => hex64(`block-${height}`);

/** A stored transaction; `typed` as this version stores it, otherwise as an older one did. */
const stored = (rawTx: { txid: string; version: number }, height: number, typed = true) => ({
  txid: rawTx.txid, blockhash: blockHash(height), blockheight: height, blocktime: TIME + height * 150, version: rawTx.version, size: 300, locktime: 0,
  vin: [], vout: [], isCoinbase: false, involvedAddresses: [], ...(typed && readSpecialTx(rawTx)),
});

describe.skipIf(!baseUri)('the history of a masternode, with disposable MongoDB', () => {
  const app = express();
  app.use('/api/v1/masternodes', masternodesV1Routes);
  let node: MockInstance<typeof rpcService.getRawTransaction>;

  /** A chain up to `tip` whose blocks from `typedFrom` on were stored with the types of their transactions. */
  async function index(tip: number, typedFrom: number, txs: ReturnType<typeof stored>[] = []) {
    const heights = Array.from({ length: tip + 1 }, (_, height) => height);
    await Block.collection.insertMany(heights.map((height) => ({
      hash: blockHash(height), height, time: TIME + height * 150, size: 300, version: 1, merkleroot: 'm', nonce: 0, bits: '1', difficulty: 1, nTx: 1, txids: [],
    })));
    await Transaction.collection.insertMany([
      ...heights.map((height) => ({ ...stored({ ...coinbase({ height }), txid: hex64(`cb-${height}`) }, height, height >= typedFrom), isCoinbase: true })),
      ...txs,
    ] as never[]);
    invalidateChainTip();
  }
  const history = async (id = PRO_TX) => {
    const response = await request(app).get(`/api/v1/masternodes/${id}/history`);
    expect(response.status, response.text).toBe(200);
    expect(masternodeHistoryApiResponseSchema.safeParse(response.body).success).toBe(true);
    return response.body.data;
  };

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}mh`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Block.init(), Transaction.init()]);
  }, 60_000);
  beforeEach(async () => {
    await Promise.all([Block.deleteMany({}), Transaction.deleteMany({})]);
    forgetSpecialTxForTests();
    invalidateChainTip();
    bumpChainEpoch(); // no answer from an earlier test
    node = vi.spyOn(rpcService, 'getRawTransaction').mockRejectedValue(new Error('RPC getrawtransaction: not expected'));
    vi.spyOn(masternodeService, 'getEnrichedNodes').mockResolvedValue([
      { id: 'collateral-1', proTxHash: PRO_TX.toUpperCase(), registeredHeight: 10 }, { id: 'collateral-2', proTxHash: OTHER, registeredHeight: 12 },
    ] as never);
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('gives the registration and every change since, newest first, and nothing of another masternode', async () => {
    await index(40, 0, [
      stored(register(), 10),
      stored(updateRegistrar({ payoutAddress: ADDRESS.operator }), 20),
      stored({ ...updateService(), txid: hex64('service-other'), proUpServTx: { ...updateService().proUpServTx, proTxHash: OTHER } } as never, 21),
      stored(updateService(), 22),
      stored(revoke(), 30),
    ]);
    const data = await history();
    expect(data).toMatchObject({ proTxHash: PRO_TX, recordedFromHeight: 0, registration: { txid: PRO_TX, height: 10, time: TIME + 1_500, special: { kind: 'register' } } });
    expect(data.changes.map((change: { height: number; time: number; special: { kind: string } }) => [change.height, change.time, change.special.kind])).toEqual([
      [30, TIME + 4_500, 'revoke'], [22, TIME + 3_300, 'update-service'], [20, TIME + 3_000, 'update-registrar'],
    ]);
    expect(node).not.toHaveBeenCalled();
    // The collateral names the same masternode.
    expect((await history('collateral-1')).changes).toHaveLength(3);
    expect((await history(OTHER)).changes).toHaveLength(1);
  });

  it('gives two changes of one block in the order of the block, the later one first', async () => {
    await index(20, 0, [
      stored(register(), 10),
      // The second one has the smaller txid: an order by txid would turn them round.
      stored({ ...updateService(), txid: hex64('change-b') }, 15),
      stored({ ...revoke(), txid: hex64('change-a') }, 15),
    ]);
    expect((await history()).changes.map((change: { txid: string }) => change.txid)).toEqual([hex64('change-a'), hex64('change-b')]);
  });

  it('lists the newest 200 changes, and says from which block on the list is complete', async () => {
    const updates = Array.from({ length: 202 }, (_, n) => stored({ ...updateService(), txid: hex64(`update-${n}`) }, 11 + n));
    await index(220, 0, [stored(register(), 10), ...updates.slice(2)]);
    expect(await history()).toMatchObject({ recordedFromHeight: 0, changes: { length: 200 } });

    await Transaction.collection.insertMany(updates.slice(0, 2) as never[]);
    bumpChainEpoch();
    const cut = await history();
    expect(cut.changes).toHaveLength(200);
    // The oldest in the list is of block 13; those of blocks 11 and 12 are left out.
    expect([cut.changes[199].height, cut.recordedFromHeight]).toEqual([13, 14]);
  });

  it('finds where the types begin in a few reads, and says it', async () => {
    await index(1_000, 737);
    const reads = vi.spyOn(Transaction, 'findOne');
    expect((await history()).recordedFromHeight).toBe(737);
    // Ten halvings of a thousand blocks, the newest block, and the registration.
    expect(reads.mock.calls.length).toBeLessThanOrEqual(13);
    reads.mockClear();
    await history(OTHER);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('keeps no "nothing yet": the first block with types counts as soon as it is there', async () => {
    await index(5, 6);
    expect((await history()).recordedFromHeight).toBeNull();
    await Transaction.updateOne({ blockheight: 5, isCoinbase: true }, { $set: { txType: 5 } });
    expect((await history(OTHER)).recordedFromHeight).toBe(5);
  });

  it('reads a registration from before the types from the node, once, and goes on without it when the node cannot say', async () => {
    await index(20, 15, [stored(register(), 10, false)]);
    node.mockResolvedValue(register());
    expect((await history()).registration).toMatchObject({ height: 10, special: { kind: 'register', payoutAddress: ADDRESS.payout } });
    bumpChainEpoch();
    await history();
    expect(node).toHaveBeenCalledTimes(1);

    forgetSpecialTxForTests();
    bumpChainEpoch();
    node.mockRejectedValue(new Error('RPC getrawtransaction: socket hang up'));
    expect((await history()).registration).toEqual({ txid: PRO_TX, height: 10, time: TIME + 1_500, special: null });
  });

  it('takes the height from the node when the registration is not in the database', async () => {
    await index(20, 0);
    expect((await history(OTHER)).registration).toEqual({ txid: OTHER, height: 12, time: TIME + 1_800, special: null });
  });

  it('answers 404 for an unknown masternode and 503 when the list cannot be read', async () => {
    expect((await request(app).get(`/api/v1/masternodes/${hex64('nobody')}/history`)).status).toBe(404);
    vi.mocked(masternodeService.getEnrichedNodes).mockRejectedValue(new Error('rpc down'));
    expect((await request(app).get(`/api/v1/masternodes/${PRO_TX}/history`)).status).toBe(503);
  });

  it('reads the changes from an index that holds only transactions about a masternode', async () => {
    await index(320, 0, [stored(register(), 1), ...Array.from({ length: 300 }, (_, n) => stored({ ...updateService(), txid: hex64(`update-${n}`) }, 2 + n))]);
    const { queryPlanner, executionStats } = await newestChanges(PRO_TX).explain('executionStats') as unknown as
      { queryPlanner: { winningPlan: unknown }; executionStats: { totalKeysExamined: number } };
    const plan = JSON.stringify(queryPlanner.winningPlan);
    expect(plan).toContain('"indexName":"masternode_changes"');
    // The order comes from the index too: of the 300 changes no more are read than are listed, and one.
    expect(plan).not.toContain('"stage":"SORT"');
    expect(executionStats.totalKeysExamined).toBe(201);
  });
});
