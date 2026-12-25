import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { masternodePayoutsApiResponseSchema } from '@defcon/shared/dist/contracts';
import { Block } from '../src/models/Block';
import { MasternodePayment } from '../src/models/MasternodePayment';
import { SyncState } from '../src/models/SyncState';
import { Transaction } from '../src/models/Transaction';
import masternodesV1Routes from '../src/routes/v1/masternodes.v1.routes';
import { bumpChainEpoch } from '../src/services/chainEpoch.service';
import { invalidateChainTip } from '../src/services/chainTip.service';
import * as masternodeService from '../src/services/masternode.service';
import { MasternodePayoutRecorder } from '../src/services/masternodePayout.service';
import { ReorgHandler } from '../src/services/reorgHandler';
import { rpcService } from '../src/services/rpc.service';

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const baseUri = process.env.TEST_POSE_MONGO_URI;

// The blocks around DeFCoN Core v23.1's activation: 10,000 DFCN to the masternode up to block
// 191 231, 5,000 from 191 232 on. Two masternodes share one payout address, a third has its own.
const ACTIVATION = 191_232;
const hash = (label: string) => Buffer.from(label).toString('hex').padStart(64, '0');
const [ALPHA, BETA, GAMMA] = ['alpha', 'beta', 'gamma'].map(hash);
const SHARED = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const OWN = 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf';
const OPERATOR = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const script = (address: string) => `76a914${Buffer.from(address.slice(1, 21)).toString('hex')}88ac`;
const NOW = Math.floor(Date.now() / 1000);
const dec = (sat: bigint | number) => mongoose.Types.Decimal128.fromString(String(sat));

type Paid = { proTxHash: string; payees: Array<[address: string, sat: number]> };
/** What the played chain holds at a height: the block's hash, when it came, and whom it paid. */
interface PlayedBlock { height: number; hash: string; time: number; paid: Paid }

const reward = (height: number) => (height >= ACTIVATION ? 500_000_000_000 : 1_000_000_000_000);
const paidTo = (proTxHash: string, address: string, height: number): Paid => ({ proTxHash, payees: [[address, reward(height)]] });
/** Alpha, Beta (both to the shared address) and Gamma take turns; the newest block is a minute old. */
function chain(from: number, to: number, branch = 'a', secondsPerBlock = 150): PlayedBlock[] {
  return Array.from({ length: to - from + 1 }, (_, index) => {
    const height = from + index;
    const [proTxHash, address] = [[ALPHA, SHARED], [BETA, SHARED], [GAMMA, OWN]][height % 3];
    return { height, hash: hash(`${branch}${height}`), time: NOW - 60 - (to - height) * secondsPerBlock, paid: paidTo(proTxHash, address, height) };
  });
}

/** Stores blocks with their coinbase, as the indexer does. */
async function index(blocks: PlayedBlock[]) {
  await Transaction.collection.insertMany(blocks.map(({ height, hash: blockhash, time, paid }) => ({
    txid: hash(`cb${blockhash.slice(-12)}`), blockhash, blockheight: height, blocktime: time, isCoinbase: true, vin: [], version: 3, size: 100, locktime: 0,
    vout: [
      { n: 0, valueSat: dec(0), scriptPubKey: { asm: '', hex: '', type: 'nonstandard', addresses: [] } },
      ...paid.payees.map(([address, sat], n) => ({ n: n + 1, valueSat: dec(sat), scriptPubKey: { asm: '', hex: script(address), type: 'pubkeyhash', addresses: [address] } })),
    ],
    involvedAddresses: paid.payees.map(([address]) => address),
  })));
  await Block.collection.insertMany(blocks.map(({ height, hash: blockhash, time }) => ({
    hash: blockhash, height, time, size: 300, version: 1, merkleroot: 'm', nonce: 0, bits: '1', difficulty: 1, nTx: 1, txids: [], rewardSat: dec(0), totalValueOutSat: dec(0),
  })));
  invalidateChainTip();
}

const answerOf = (blocks: PlayedBlock[]) => blocks.map(({ height, hash: blockhash, paid }) => ({
  height, blockhash, amount: 0,
  masternodes: [{ proTxHash: paid.proTxHash, amount: 0, payees: paid.payees.map(([address, amount]) => ({ address, script: script(address), amount })) }],
}));

describe.skipIf(!baseUri)('the record of masternode payments, with disposable MongoDB', () => {
  const app = express();
  app.use('/api/v1/masternodes', masternodesV1Routes);
  let node: MockInstance<typeof rpcService.call>;
  /** The node's chain; `masternode payments` answers from it. */
  let nodeChain: PlayedBlock[];
  let recorder: MasternodePayoutRecorder;

  const rows = () => MasternodePayment.find().sort({ height: 1 }).select({ _id: 0, height: 1, proTxHash: 1 }).lean<Array<{ height: number; proTxHash: string | null }>>();
  const payouts = async (proTxHash: string, query = '') => {
    bumpChainEpoch(); // no answer from an earlier read
    const response = await request(app).get(`/api/v1/masternodes/${proTxHash}/payouts${query}`);
    expect(response.status, response.text).toBe(200);
    expect(masternodePayoutsApiResponseSchema.safeParse(response.body).success).toBe(true);
    return response.body.data;
  };

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}mp`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Block.init(), Transaction.init(), MasternodePayment.init(), SyncState.init()]);
  }, 60_000);
  beforeEach(async () => {
    await Promise.all([Block.deleteMany({}), Transaction.deleteMany({}), MasternodePayment.deleteMany({}), SyncState.deleteMany({})]);
    invalidateChainTip();
    recorder = new MasternodePayoutRecorder();
    node = vi.spyOn(rpcService, 'call').mockImplementation((async (method: string, params: unknown[]) => {
      expect([method, params[0]]).toEqual(['masternode', 'payments']);
      const start = nodeChain.findIndex((block) => block.hash === params[1]);
      if (start < 0) throw new Error('RPC masternode: Block not found');
      return answerOf(nodeChain.slice(start, start + Number(params[2])));
    }) as never);
    vi.spyOn(masternodeService, 'getEnrichedNodes').mockResolvedValue([
      { id: 'a-1', proTxHash: ALPHA.toUpperCase(), payoutAddress: SHARED }, { id: 'b-1', proTxHash: BETA, payoutAddress: SHARED }, { id: 'c-1', proTxHash: GAMMA, payoutAddress: OWN },
    ] as never);
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('starts at the newest block, follows the chain in batches, and ties each payment to its masternode', async () => {
    nodeChain = chain(ACTIVATION - 3, ACTIVATION + 130);
    await index(nodeChain.slice(0, 4));
    await recorder.record();
    expect(await rows()).toEqual([{ height: ACTIVATION, proTxHash: ALPHA }]);

    // 130 blocks later: three calls, and nothing is asked twice.
    await index(nodeChain.slice(4));
    node.mockClear();
    await recorder.record();
    expect(await MasternodePayment.countDocuments()).toBe(131);
    expect(node.mock.calls.map(([, params]) => (params as unknown[])[2])).toEqual([50, 50, 30]);
    node.mockClear();
    await recorder.record();
    expect(node).not.toHaveBeenCalled();

    // Two masternodes with one payout address are told apart.
    const [alpha, beta] = [await payouts(ALPHA), await payouts(BETA)];
    expect([alpha.total.count, beta.total.count]).toEqual([44, 44]);
    expect(alpha.total.amountSat).toBe(String(44n * 500_000_000_000n));
    expect(alpha.payouts[0]).toMatchObject({ height: ACTIVATION + 129, amountSat: '500000000000', outputs: [{ address: SHARED, amountSat: '500000000000' }] });
    expect(alpha.payouts.every((payout: { height: number }) => payout.height % 3 === 0)).toBe(true);
  });

  it('takes the amounts from the blocks, on both sides of the v23.1 activation', async () => {
    nodeChain = chain(ACTIVATION - 6, ACTIVATION + 5);
    await index(nodeChain.slice(0, 1));
    await recorder.record();
    await index(nodeChain.slice(1));
    await recorder.record();

    const alpha = await payouts(ALPHA, '?days=7');
    expect(alpha.payouts.map((payout: { height: number; amountSat: string }) => [payout.height, payout.amountSat])).toEqual([
      [ACTIVATION + 3, '500000000000'], [ACTIVATION, '500000000000'], [ACTIVATION - 3, '1000000000000'], [ACTIVATION - 6, '1000000000000'],
    ]);
    expect(alpha.total).toEqual({ count: 4, amountSat: '3000000000000' });
  });

  it('keeps what it cannot prove as a payment to the address: blocks before the record, and an answer the coinbase does not bear out', async () => {
    nodeChain = chain(ACTIVATION, ACTIVATION + 11);
    // The node names nobody for one of Beta's blocks, and an amount the coinbase does not have for another.
    const [unnamed, unlike] = [nodeChain[7], nodeChain[10]];
    expect([unnamed.paid.proTxHash, unlike.paid.proTxHash]).toEqual([BETA, BETA]);
    const honest = node.getMockImplementation()!;
    node.mockImplementation((async (method: string, params: unknown[]) => ((await honest(method, params)) as ReturnType<typeof answerOf>).map((block) => ({
      ...block,
      masternodes: block.masternodes.map((entry) => ({
        ...entry,
        ...(block.blockhash === unnamed.hash && { proTxHash: '' }),
        ...(block.blockhash === unlike.hash && { payees: entry.payees.map((payee) => ({ ...payee, amount: payee.amount + 1 })) }),
      })),
    }))) as never);

    await index(nodeChain.slice(0, 6)); // the first five are older than the record
    await recorder.record();
    await index(nodeChain.slice(6));
    await recorder.record();

    const beta = await payouts(BETA);
    expect(beta.recorded).toEqual({ fromHeight: ACTIVATION + 5, fromTime: nodeChain[5].time, toHeight: ACTIVATION + 11, blocksBehind: 0 });
    expect(beta.payouts).toEqual([]);
    // To the shared address: Alpha's and Beta's four blocks before the record, and the two unproven ones.
    expect(beta.unassigned).toEqual({ address: SHARED, sharedBy: 2, count: 6, amountSat: String(6n * 500_000_000_000n) });
    // Nothing is lost and nothing counts twice: the address got eight payments in all.
    expect((await payouts(ALPHA)).total.count).toBe(2);
  });

  it('counts the operator\'s share with the payment, and gives the CSV one line per output', async () => {
    const [block] = chain(ACTIVATION, ACTIVATION);
    nodeChain = [{ ...block, paid: { proTxHash: GAMMA, payees: [[OWN, 475_000_000_001], [OPERATOR, 24_999_999_999]] } }];
    await index(nodeChain);
    await recorder.record();

    expect((await payouts(GAMMA)).payouts[0]).toMatchObject({ amountSat: '500000000000', outputs: [{ address: OWN }, { address: OPERATOR }] });
    const csv = await request(app).get(`/api/v1/masternodes/${GAMMA}/payouts?days=90&format=csv`);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain(`defcon-payouts-${GAMMA.slice(0, 12)}-90d.csv`);
    const time = new Date(block.time * 1000).toISOString();
    const txid = hash(`cb${block.hash.slice(-12)}`);
    expect(csv.text).toBe([
      'time_utc,block,txid,address,amount_dfcn,protx_hash',
      `${time},${ACTIVATION},${txid},${OWN},4750.00000001,${GAMMA}`,
      `${time},${ACTIVATION},${txid},${OPERATOR},249.99999999,${GAMMA}`,
      `"Earlier payouts are not in this file: the explorer records which masternode a block paid since block 191,232 (${time}).",,,,,`,
      '',
    ].join('\r\n'));
  });

  it('says at the end of the file what the file leaves out, and nothing when it is whole', async () => {
    // Two hours a block: the record covers eleven days, and goes on for a while without the newest blocks.
    nodeChain = chain(ACTIVATION, ACTIVATION + 150, 'a', 7_200).map((block) => ({ ...block, time: block.time + 20 * 7_200 }));
    const reached = ACTIVATION + 130;
    const blocks = (from: number, to: number) => nodeChain.slice(from - ACTIVATION, to - ACTIVATION + 1).map((block) => ({ ...block, time: Math.min(block.time, NOW - 60) }));
    const notes = async (query: string, id = GAMMA) => {
      bumpChainEpoch();
      const { text } = await request(app).get(`/api/v1/masternodes/${id}/payouts?${query}&format=csv`);
      return text.split('\r\n').filter((line) => line.startsWith('"'));
    };
    // Nothing recorded at all.
    await index(blocks(ACTIVATION, ACTIVATION));
    expect(await notes('days=7')).toEqual(['The explorer has not recorded yet which masternode the blocks paid.'].map((line) => `"${line}",,,,,`));

    await recorder.record();
    await index(blocks(ACTIVATION + 1, reached));
    await recorder.record();
    expect(await notes('days=7')).toEqual([]);
    const since = new Date(nodeChain[0].time * 1000).toISOString();
    expect(await notes('days=30')).toEqual([`"Earlier payouts are not in this file: the explorer records which masternode a block paid since block 191,232 (${since}).",,,,,`]);

    // The record stops; the page and the file speak of it from the twentieth block on.
    await index(blocks(reached + 1, reached + 19));
    expect(await notes('days=7')).toEqual([]);
    await index(blocks(reached + 20, reached + 20));
    expect(await notes('days=7')).toEqual(['"The payouts of the newest 20 blocks are not in this file yet: the record has reached block 191,362.",,,,,']);

    // A block without a proven masternode paid the address that two of them share.
    const alphas = await MasternodePayment.findOne({ proTxHash: ALPHA }).sort({ height: -1 });
    await MasternodePayment.updateOne({ _id: alphas!._id }, { $set: { proTxHash: null, outputs: [] } });
    expect((await notes('days=7', BETA)).at(-1)).toBe(`"Blocks whose masternode is not known paid 5000.00000000 DFCN in 1 payout to its payout address ${SHARED}, which 2 masternodes use today.",,,,,`);
  });

  it('forgets the payments of replaced blocks, and records those of the new ones', async () => {
    const old = chain(ACTIVATION, ACTIVATION + 6);
    nodeChain = old;
    await index(old.slice(0, 1));
    await recorder.record();
    await index(old.slice(1));
    await recorder.record();

    // The node replaces the last two blocks; in the new ones another masternode is paid.
    const fork = ACTIVATION + 4;
    const fresh = chain(fork + 1, fork + 2, 'b').map((block) => ({ ...block, paid: paidTo(GAMMA, OWN, block.height) }));
    nodeChain = [...old.slice(0, 5), ...fresh];
    vi.spyOn(rpcService, 'getBlockHash').mockImplementation(async (height: number) => nodeChain.find((block) => block.height === height)!.hash);
    await new ReorgHandler(async () => undefined).checkForReorg(ACTIVATION + 6);
    expect((await rows()).map((row) => row.height)).toEqual([0, 1, 2, 3, 4].map((n) => ACTIVATION + n));

    await index(fresh);
    await recorder.record();
    expect((await rows()).slice(-2)).toEqual([{ height: fork + 1, proTxHash: GAMMA }, { height: fork + 2, proTxHash: GAMMA }]);
  });

  it('drops a row that was written for a block just being replaced, and waits while the block is missing', async () => {
    nodeChain = chain(ACTIVATION, ACTIVATION + 1);
    await index(nodeChain.slice(0, 1));
    await recorder.record();
    await MasternodePayment.create({ height: ACTIVATION + 1, hash: hash('gone'), time: NOW, proTxHash: BETA, txid: hash('gone-tx'), outputs: [] });

    // The new block is not indexed yet: nothing is asked and nothing is thrown away.
    node.mockClear();
    await recorder.record();
    expect(node).not.toHaveBeenCalled();
    expect(await MasternodePayment.countDocuments()).toBe(2);

    await index(nodeChain.slice(1));
    await recorder.record();
    expect(await MasternodePayment.findOne({ height: ACTIVATION + 1 }).lean()).toMatchObject({ hash: nodeChain[1].hash });
  });

  it('waits for the indexer while the node is on other blocks, and goes on after a failed call', async () => {
    const ours = chain(ACTIVATION, ACTIVATION + 4);
    nodeChain = ours;
    await index(ours.slice(0, 1));
    await recorder.record();
    await index(ours.slice(1));

    // The node has already replaced block +3 and +4, which are still ours.
    nodeChain = [...ours.slice(0, 3), ...chain(ACTIVATION + 3, ACTIVATION + 4, 'b')];
    await recorder.record();
    expect(await MasternodePayment.countDocuments()).toBe(3);

    nodeChain = ours;
    const working = node.getMockImplementation()!;
    node.mockRejectedValue(new Error('RPC masternode: socket hang up'));
    await expect(recorder.record()).rejects.toThrow('socket hang up');
    expect(await MasternodePayment.countDocuments()).toBe(3);
    node.mockImplementation(working);
    await recorder.record();
    expect(await MasternodePayment.countDocuments()).toBe(5);
  });

  it('waits while the node cannot answer, says how far behind it is, and loses no payment', async () => {
    nodeChain = chain(ACTIVATION, ACTIVATION + 5);
    await index(nodeChain.slice(0, 1));
    await recorder.record();
    await index(nodeChain.slice(1));
    const working = node.getMockImplementation()!;
    // The transaction index is still being built: a block with an ordinary transaction has no answer yet.
    const later = nodeChain[2].hash;
    node.mockImplementation((async (method: string, params: unknown[]) => {
      const answer = (await working(method, params)) as ReturnType<typeof answerOf>;
      if (answer.some((block) => block.blockhash === later)) throw new Error('RPC masternode: Transaction x, spent in block y, was not found: masternode payments needs -txindex for this block');
      return answer;
    }) as never);
    await expect(recorder.record()).rejects.toThrow('needs -txindex');
    expect((await rows()).map((row) => row.proTxHash)).toEqual([ALPHA, BETA]);
    expect((await payouts(GAMMA)).recorded).toMatchObject({ toHeight: ACTIVATION + 1, blocksBehind: 4 });

    node.mockImplementation(working);
    await recorder.record();
    expect((await rows()).map((row) => row.proTxHash)).toEqual([ALPHA, BETA, GAMMA, ALPHA, BETA, GAMMA]);
    expect((await payouts(GAMMA)).recorded).toMatchObject({ toHeight: ACTIVATION + 5, blocksBehind: 0 });
  });

  it('starts at the first block of a new chain, which pays nobody', async () => {
    nodeChain = chain(0, 3);
    const working = node.getMockImplementation()!;
    // Core says nothing at all when it is asked from the first block on.
    node.mockImplementation((async (method: string, params: unknown[]) => (params[1] === nodeChain[0].hash ? [] : working(method, params))) as never);
    await index(nodeChain.slice(0, 1));
    await recorder.record();
    await index(nodeChain.slice(1));
    await recorder.record();
    expect((await rows()).map((row) => row.proTxHash)).toEqual([null, BETA, GAMMA, ALPHA]);
  });

  it('is not stopped by one block the node cannot answer for', async () => {
    nodeChain = chain(ACTIVATION, ACTIVATION + 5);
    await index(nodeChain.slice(0, 1));
    await recorder.record();
    await index(nodeChain.slice(1));
    const working = node.getMockImplementation()!;
    const bad = nodeChain[2].hash;
    node.mockImplementation((async (method: string, params: unknown[]) => {
      const answer = (await working(method, params)) as ReturnType<typeof answerOf>;
      if (answer.some((block) => block.blockhash === bad)) throw new Error('RPC masternode: Block y is not valid: its fees are out of range');
      return answer;
    }) as never);
    await recorder.record();

    expect((await rows()).map((row) => row.proTxHash)).toEqual([ALPHA, BETA, null, ALPHA, BETA, GAMMA]);
  });

  it('keeps to the period, answers for an empty record, and refuses other periods and unknown masternodes', async () => {
    // One block a day for 40 days, none recorded yet.
    nodeChain = chain(ACTIVATION, ACTIVATION + 39, 'a', 86_400);
    await index(nodeChain.slice(0, 39));
    expect(await payouts(GAMMA, '?days=30')).toMatchObject({ recorded: null, total: { count: 0, amountSat: '0' }, unassigned: { address: OWN, sharedBy: 1, count: 10 } });

    await recorder.record();
    await index(nodeChain.slice(39));
    await recorder.record();
    expect((await payouts(GAMMA, '?days=7')).unassigned.count + (await payouts(GAMMA, '?days=7')).total.count).toBe(2);

    // A recorded payment eight days old belongs to the 30 days, not to the 7.
    await MasternodePayment.deleteMany({});
    const old = nodeChain[31];
    await MasternodePayment.create({ height: old.height, hash: old.hash, time: old.time, proTxHash: GAMMA, txid: hash('old-tx'), outputs: [{ n: 1, address: OWN, amountSat: '500000000000' }] });
    expect([(await payouts(GAMMA, '?days=7')).total.count, (await payouts(GAMMA)).total.count]).toEqual([0, 1]);

    // The period ends now, by the server's clock.
    const { from, to } = await payouts(GAMMA, '?days=90');
    expect(to - from).toBe(90 * 86_400);
    expect(Math.abs(to - Date.now() / 1000)).toBeLessThan(30);

    expect((await request(app).get(`/api/v1/masternodes/${GAMMA}/payouts?days=365`)).status).toBe(400);
    expect((await request(app).get(`/api/v1/masternodes/${GAMMA}/payouts?format=xml`)).status).toBe(400);
    expect((await request(app).get(`/api/v1/masternodes/${hash('nobody')}/payouts`)).status).toBe(404);
    vi.spyOn(masternodeService, 'getEnrichedNodes').mockRejectedValue(new Error('RPC protx: connect ECONNREFUSED'));
    expect((await request(app).get(`/api/v1/masternodes/${GAMMA}/payouts`)).status).toBe(503);
  });

  it('reads by index, not by going through every block', async () => {
    nodeChain = chain(ACTIVATION, ACTIVATION + 40);
    await index(nodeChain);
    const plan = JSON.stringify(await Transaction.find({ 'vout.scriptPubKey.addresses': OWN, blockheight: { $gte: ACTIVATION }, isCoinbase: true }).explain('queryPlanner'));
    expect(plan).toContain('IXSCAN');
    expect(plan).not.toContain('COLLSCAN');
    expect(JSON.stringify(await MasternodePayment.find({ proTxHash: ALPHA }).sort({ height: -1 }).explain('queryPlanner'))).not.toContain('COLLSCAN');
  });
});
