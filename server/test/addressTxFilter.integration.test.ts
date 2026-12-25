import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyTransaction } from '../../client/src/components/flow/flowModel';
import type { TxView } from '../../client/src/types/api';
import { addressTxConditions } from '../src/domain/transactions/addressTxFilter';
import { Address } from '../src/models/Address';
import { ADDRESS_TX_INDEX, Transaction } from '../src/models/Transaction';
import addressRoutes from '../src/routes/addresses.routes';
import * as chainTipService from '../src/services/chainTip.service';
import { KINDS, ME, NAMES, OTHER, SHAPES, at, nameOf, pay, stored } from './fixtures/addressTxs';

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const baseUri = process.env.TEST_POSE_MONGO_URI;

describe.skipIf(!baseUri)('the filters of an address\'s transactions, with disposable MongoDB', () => {
  const app = express();
  app.use('/api/address', addressRoutes);
  const ask = (query: Record<string, unknown>, address = ME) => request(app).get(`/api/address/${address}/txs`).query({ limit: 100, ...query });
  const rows = async (query: Record<string, unknown>, address = ME) => {
    const answer = await ask(query, address);
    expect(answer.status, answer.text).toBe(200);
    return answer.body as { data: TxView[]; pagination: { total: number; pages: number; page: number } };
  };
  const names = async (query: Record<string, unknown>) => (await rows(query)).data.map(({ txid }) => nameOf(txid));

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}af`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Transaction.init(), Address.init()]);
  }, 60_000);
  beforeEach(async () => {
    vi.spyOn(chainTipService, 'getChainTip').mockResolvedValue({ height: 1_100, time: at('2026-12-24T16:00:00Z'), hash: 'tip' });
    await Promise.all([Transaction.deleteMany({}), Address.deleteMany({})]);
    await Transaction.insertMany(NAMES.map(stored));
    await Address.create({ address: ME, txCount: NAMES.length });
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('puts every transaction in the one kind its label on the page says, newest first', async () => {
    const all = await rows({});
    expect(all.pagination.total).toBe(NAMES.length);
    const newestFirst = [...NAMES].reverse();

    for (const kind of KINDS) {
      const found = await rows({ kind });
      expect(found.data.map(({ txid }) => nameOf(txid)), kind).toEqual(newestFirst.filter((name) => SHAPES[name].is === kind));
      expect(found.pagination.total, kind).toBe(found.data.length);
    }
    // The page labels the same rows by its own rule: the two must not drift apart.
    for (const row of all.data) {
      const label = classifyTransaction(row, ME);
      const kind = label.kind !== 'transfer' ? label.kind : label.netSat! > 0n || label.sentSat === 0n ? 'received' : 'sent';
      expect([nameOf(row.txid), kind]).toEqual([nameOf(row.txid), SHAPES[nameOf(row.txid)].is]);
    }
  });

  it('keeps to whole days in UTC, both of them included', async () => {
    await Transaction.deleteMany({});
    const times = ['2026-12-22T23:59:59Z', '2026-12-23T00:00:00Z', '2026-12-23T23:59:59Z', '2026-12-24T00:00:00Z'];
    await Transaction.insertMany(times.map((time, index) => ({ ...stored(NAMES[index], index), blocktime: at(time) })));
    const found = async (query: Record<string, unknown>) => (await rows(query)).data.map(({ blocktime }) => new Date(blocktime * 1000).toISOString().replace('.000', '')).reverse();

    expect(await found({ from: '2026-12-23', to: '2026-12-23' })).toEqual(times.slice(1, 3));
    expect(await found({ from: '2026-12-23' })).toEqual(times.slice(1));
    expect(await found({ to: '2026-12-23' })).toEqual(times.slice(0, 3));
    expect(await found({ from: '', to: '' })).toEqual(times);
    expect(await found({ from: '2026-12-25' })).toEqual([]);
    // Together with a kind: of the two on the 23rd the first is sent.
    expect(await names({ kind: 'sent', from: '2026-12-23', to: '2026-12-23' })).toEqual(['coins moved to itself', 'a payment to somebody else, with change']);
  });

  it('pages and counts what matches, not the whole list', async () => {
    const all = await names({ kind: 'sent' });
    expect(all.length).toBeGreaterThan(4);
    const second = await rows({ kind: 'sent', limit: 2, page: 2 });
    expect(second.data.map(({ txid }) => nameOf(txid))).toEqual(all.slice(2, 4));
    expect(second.pagination).toMatchObject({ page: 2, total: all.length, pages: Math.ceil(all.length / 2) });
  });

  it('refuses a kind, a day or a period that makes no sense, before it reads anything', async () => {
    const find = vi.spyOn(Transaction, 'find');
    for (const [query, message] of [
      [{ kind: 'spent' }, 'kind must be received, sent, stake or reward'],
      [{ kind: ['sent', 'stake'] }, 'kind must be received, sent, stake or reward'],
      [{ from: '2026-02-30' }, 'from and to must be days, such as 2026-12-31'],
      [{ to: '24.12.2026' }, 'from and to must be days, such as 2026-12-31'],
      [{ to: '1798113600' }, 'from and to must be days, such as 2026-12-31'],
      [{ from: ['2026-12-01', '2026-12-02'] }, 'from and to must be days, such as 2026-12-31'],
      [{ from: '2026-12-24', to: '2026-12-23' }, 'from must not be after to'],
    ] as const) {
      const answer = await ask(query);
      expect([answer.status, answer.body.error?.message]).toEqual([400, message]);
    }
    expect(find).not.toHaveBeenCalled();
  });

  it('looks among the address\'s own transactions, also when nothing there matches', async () => {
    await Transaction.deleteMany({ isCoinbase: true });
    const find = vi.spyOn(Transaction, 'find');
    expect(await rows({ kind: 'reward' })).toMatchObject({ data: [], pagination: { total: 0, pages: 0 } });
    await rows({});
    expect(find.mock.calls).toEqual([
      [{ $and: [{ involvedAddresses: ME }, { isCoinbase: true }] }, null, { hint: ADDRESS_TX_INDEX }],
      [{ involvedAddresses: ME }, null, {}],
    ]);
  });

  it('filters transactions that were stored before their addresses were listed on them', async () => {
    // Another address keeps the field, so the database as a whole has it.
    await Transaction.updateMany({ involvedAddresses: ME }, { $unset: { involvedAddresses: 1 } });
    await Transaction.create({ ...stored(NAMES[0], 50), txid: 'e'.repeat(64), vout: [pay('890', OTHER)], involvedAddresses: [OTHER] });
    expect(await names({ kind: 'reward' })).toEqual(['a mined block', 'a masternode payment']);
    expect(await names({ kind: 'received', to: '2026-12-24' })).toContain('coins of two addresses gathered here');
    expect((await rows({})).pagination.total).toBe(NAMES.length);
  });

  it('looks for what was received or sent only among the ordinary transactions of the address', async () => {
    const ordinary = NAMES.filter((name) => SHAPES[name].is === 'received' || SHAPES[name].is === 'sent').length;
    for (const kind of ['received', 'sent'] as const) {
      // MongoDB refuses this hint when the index might not hold every transaction the query asks for.
      const { executionStats } = (await Transaction.find({ $and: [{ involvedAddresses: ME }, addressTxConditions(ME, { kind })!] })
        .sort({ blockheight: -1, _id: -1 }).hint('address_transfers').explain('executionStats')) as unknown as { executionStats: { totalDocsExamined: number; nReturned: number } };
      expect(executionStats.nReturned).toBe(NAMES.filter((name) => SHAPES[name].is === kind).length);
      expect(executionStats.totalDocsExamined).toBeLessThanOrEqual(ordinary);
    }
  });

  it('lets one visitor ask for 120 filtered lists a minute, and leaves the plain list alone', async () => {
    const visitor = (query: Record<string, unknown>, ip: string) => request(app).get('/api/address/not-an-address/txs').query(query).set('x-real-ip', ip);
    const answers = await Promise.all(Array.from({ length: 121 }, () => visitor({ kind: 'sent' }, '203.0.113.9')));
    expect(answers.filter(({ status }) => status === 429)).toHaveLength(1);
    expect((await visitor({ from: '2026-12-01' }, '203.0.113.9')).status).toBe(429);
    expect((await visitor({}, '203.0.113.9')).status).toBe(400);
    expect((await visitor({ kind: 'sent' }, '203.0.113.10')).status).toBe(400);
  });
});
