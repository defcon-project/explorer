import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Address } from '../src/models/Address';
import { Transaction } from '../src/models/Transaction';
import addressRoutes from '../src/routes/addresses.routes';
import addressV1Routes from '../src/routes/v1/address.v1.routes';
import { addressCsv } from '../src/services/addressCsv.service';
import * as chainTipService from '../src/services/chainTip.service';
import { syncService } from '../src/services/sync.service';
import { logger } from '../src/utils/logger';
import { KINDS, ME, NAMES, OTHER, SHAPES, THIRD, at, nameOf, pay, stored } from './fixtures/addressTxs';

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const baseUri = process.env.TEST_POSE_MONGO_URI;

const HEADER = 'time_utc,block,txid,kind,received_dfcn,sent_dfcn,net_dfcn';
const index = syncService as unknown as { rebuildAddressIndexFromTransactions(): Promise<void> };
/** "-12.50000000" in satoshis. */
const sats = (cell: string) => BigInt(cell.replace('.', ''));

describe.skipIf(!baseUri)('the transactions of an address as a CSV file, with disposable MongoDB', () => {
  const app = express();
  app.use('/api/address', addressRoutes);
  app.use('/api/v1/address', addressV1Routes);
  let visitors = 0;
  // A visitor may ask for ten files a minute: each request here is another visitor's.
  const ask = (query: Record<string, unknown> = {}, address = ME) => {
    visitors += 1;
    return request(app).get(`/api/v1/address/${address}/export.csv`).query(query).set('x-real-ip', `203.0.113.${visitors}`);
  };
  const file = async (query: Record<string, unknown> = {}, address = ME) => {
    const answer = await ask(query, address);
    expect(answer.status, answer.text).toBe(200);
    const lines = answer.text.split('\r\n');
    expect([lines[0], lines.at(-1)]).toEqual([HEADER, '']);
    return { headers: answer.headers as Record<string, string>, lines: lines.slice(1, -1), cells: lines.slice(1, -1).map((line) => line.split(',')) };
  };
  const listed = async (query: Record<string, unknown> = {}, address = ME) =>
    ((await request(app).get(`/api/address/${address}/txs`).query({ limit: 100, ...query })).body.data as Array<{ txid: string }>).map(({ txid }) => txid);

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}ac`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Transaction.init(), Address.init()]);
  }, 60_000);
  beforeEach(async () => {
    vi.spyOn(chainTipService, 'getChainTip').mockResolvedValue({ height: 1_100, time: at('2026-12-24T16:00:00Z'), hash: 'tip' });
    await Promise.all([Transaction.deleteMany({}), Address.deleteMany({})]);
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('has a line for each transaction of the list, and its differences add up to the balance the explorer gives', async () => {
    await Transaction.insertMany(NAMES.map(stored));
    await index.rebuildAddressIndexFromTransactions();

    for (const address of [ME, OTHER, THIRD]) {
      const { cells, headers } = await file({}, address);
      expect(cells.map(([, , txid]) => txid)).toEqual(await listed({}, address));
      const total = (column: number) => cells.reduce((sum, line) => sum + sats(line[column]), 0n);
      const known = await Address.findOne({ address }).lean<{ balanceSat: unknown; totalReceivedSat: unknown; totalSentSat: unknown; txCount: number }>();
      expect([total(4), total(5), total(6), cells.length].map(String))
        .toEqual([known!.totalReceivedSat, known!.totalSentSat, known!.balanceSat, known!.txCount].map(String));
      expect(headers).toMatchObject({ 'x-total-count': String(cells.length), 'x-truncated': 'false' });
    }
    expect((await file()).cells.map(([, , txid, kind]) => [nameOf(txid), kind])).toEqual([...NAMES].reverse().map((name) => [name, SHAPES[name].is]));
  });

  it('is a download that no cache keeps, named after the address and the filter', async () => {
    await Transaction.insertMany(NAMES.map(stored));
    const { headers } = await file();
    expect(headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(headers['content-disposition']).toBe(`attachment; filename="defcon-${ME}.csv"`);
    // A CDN keeps files that end in .csv unless it is told not to.
    expect(headers['cache-control']).toContain('no-store');
    expect((await file({ kind: 'sent', from: '2026-12-01', to: '2026-12-31' })).headers['content-disposition'])
      .toBe(`attachment; filename="defcon-${ME}-sent-from-2026-12-01-to-2026-12-31.csv"`);
  });

  it('takes the filters of the list, to the second at midnight', async () => {
    await Transaction.insertMany(NAMES.map(stored));
    for (const kind of KINDS) expect((await file({ kind })).cells.map(([, , txid]) => txid), kind).toEqual(await listed({ kind }));

    await Transaction.deleteMany({});
    const times = ['2026-12-22T23:59:59Z', '2026-12-23T00:00:00Z', '2026-12-23T23:59:59Z', '2026-12-24T00:00:00Z'];
    await Transaction.insertMany(times.map((time, n) => ({ ...stored(NAMES[n], n), blocktime: at(time) })));
    expect((await file({ from: '2026-12-23', to: '2026-12-23' })).cells.map(([time]) => time)).toEqual(['2026-12-23T23:59:59.000Z', '2026-12-23T00:00:00.000Z']);
    expect((await file({ to: '2020-01-01' })).lines).toEqual([]);

    for (const query of [{ kind: 'spent' }, { from: '2026-02-30' }, { from: '2026-12-24', to: '2026-12-23' }]) expect((await ask(query)).status).toBe(400);
    expect((await ask({}, 'not-an-address')).status).toBe(400);
  });

  it('finds transactions that were stored before their addresses were listed on them', async () => {
    await Transaction.insertMany(NAMES.map(stored));
    await Transaction.updateMany({}, { $unset: { involvedAddresses: 1 } });
    expect((await file()).lines).toHaveLength(NAMES.length);
    expect((await file({ kind: 'reward' })).cells.map(([, , txid]) => nameOf(txid))).toEqual(['a mined block', 'a masternode payment']);
  });

  describe('of an address with more transactions than one file holds', () => {
    const TOTAL = 10_003;
    beforeEach(async () => {
      const [payment] = [stored(NAMES[0], 0)];
      await Transaction.collection.insertMany(Array.from({ length: TOTAL }, (_, n) => ({ ...payment, txid: n.toString(16).padStart(64, '0'), blockheight: n, blocktime: at('2026-12-01T00:00:00Z') + n })) as never[]);
    });

    it('holds the newest 10 000, and says so in a header and in its last line', async () => {
      const { headers, lines, cells } = await file();
      expect(headers).toMatchObject({ 'x-total-count': '10003', 'x-truncated': 'true' });
      expect(lines).toHaveLength(10_001);
      expect([cells[0][1], cells[9_999][1]]).toEqual(['10002', '3']);
      expect(new Set(cells.slice(0, 10_000).map(([, , txid]) => txid)).size).toBe(10_000);
      expect(lines.at(-1)).toBe('"Only the newest 10,000 of 10,003 transactions are in this file. Choose a shorter period for the others.",,,,,,');
      // One line less than the limit, or just as many, is a whole file.
      await Transaction.deleteMany({ blockheight: { $lt: 3 } });
      const whole = await file();
      expect([whole.headers['x-truncated'], whole.lines.length, whole.cells.at(-1)![1]]).toEqual(['false', 10_000, '3']);
    });

    it('reads no further once nobody takes the lines any more', async () => {
      const cursors = vi.spyOn(mongoose.Query.prototype, 'cursor');
      const { chunks } = await addressCsv(ME, {});
      await chunks.next();
      expect(cursors).not.toHaveBeenCalled();
      expect((await chunks.next()).value!.split('\r\n')).toHaveLength(501);
      await chunks.return(undefined);
      const { cursor } = cursors.mock.results[0].value as unknown as { cursor: { closed: boolean } };
      expect(cursor.closed).toBe(true);
      expect(await chunks.next()).toEqual({ value: undefined, done: true });
    });

    it('ends quietly when the visitor stops the download', async () => {
      const cursors = vi.spyOn(mongoose.Query.prototype, 'cursor');
      const error = vi.spyOn(logger, 'error');
      const server = app.listen(0, '127.0.0.1');
      await new Promise((resolve) => server.once('listening', resolve));
      try {
        await new Promise<void>((resolve, reject) => {
          http.get({ port: (server.address() as AddressInfo).port, path: `/api/v1/address/${ME}/export.csv`, headers: { 'x-real-ip': '198.51.100.1' } }, (answer) => {
            answer.once('data', () => { answer.destroy(); resolve(); });
            answer.once('error', () => undefined);
          }).once('error', reject);
        });
        await vi.waitFor(() => expect((cursors.mock.results[0].value as unknown as { cursor: { closed: boolean } }).cursor.closed).toBe(true));
        await new Promise((resolve) => server.close(resolve));
        expect(error).not.toHaveBeenCalled();
      } finally {
        server.closeAllConnections();
      }
    });
  });

  it('ends quietly also when the visitor leaves before the first line', async () => {
    await Transaction.insertMany(NAMES.map(stored));
    const error = vi.spyOn(logger, 'error').mockImplementation((() => logger) as never);
    let counted!: (total: number) => void;
    const counting = vi.spyOn(Transaction, 'countDocuments').mockReturnValue(new Promise<number>((resolve) => { counted = resolve; }) as never);
    const answers: http.ServerResponse[] = [];
    const server = http.createServer((req, res) => { answers.push(res); app(req, res); }).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const visitor = http.get({ port: (server.address() as AddressInfo).port, path: `/api/v1/address/${ME}/export.csv`, headers: { 'x-real-ip': '198.51.100.2' } });
      visitor.once('error', () => undefined);
      await vi.waitFor(() => expect(counting).toHaveBeenCalled());
      visitor.destroy();
      await vi.waitFor(() => expect(answers[0].destroyed).toBe(true));
      counted(NAMES.length);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(error).not.toHaveBeenCalled();
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('cuts the connection when the database fails in the middle, so that a part is not taken for the whole', async () => {
    await Transaction.insertMany(NAMES.map(stored));
    const error = vi.spyOn(logger, 'error').mockImplementation((() => logger) as never);
    const line = { ...stored(NAMES[0], 0), vout: [pay('700', ME)] };
    let read = 0;
    vi.spyOn(mongoose.Query.prototype, 'cursor').mockReturnValue({
      next: async () => { read += 1; if (read > 600) throw new Error('connection to the database lost'); return line; },
      close: async () => undefined,
    } as never);
    await expect(ask()).rejects.toThrow(/aborted|socket hang up|ECONNRESET/);
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect(error.mock.calls[0][0]).toContain('could not be exported in full');
  });

  it('answers 500 when the database fails before the first line', async () => {
    vi.spyOn(logger, 'error').mockImplementation((() => logger) as never);
    vi.spyOn(Transaction, 'countDocuments').mockRejectedValue(new Error('no database') as never);
    const answer = await ask();
    expect([answer.status, answer.body.error.code]).toEqual([500, 'INTERNAL']);
    expect(answer.headers['content-disposition']).toBeUndefined();
  });

  it('gives one visitor ten files a minute', async () => {
    const same = () => request(app).get('/api/v1/address/not-an-address/export.csv').set('x-real-ip', '198.51.100.9');
    const answers = await Promise.all(Array.from({ length: 11 }, same));
    expect(answers.map(({ status }) => status).sort()).toEqual([...Array(10).fill(400), 429]);
    expect((await same()).status).toBe(429);
  });
});
