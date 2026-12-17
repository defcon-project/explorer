import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import dashboardRoutes, * as dashboard from '../src/routes/dashboard.routes';
import statsRoutes, * as statsRoute from '../src/routes/stats.routes';
import { buildBootScript } from '../src/services/spaBoot.service';
import { syncService } from '../src/services/sync.service';
import { rpcService } from '../src/services/rpc.service';
import { realtimeService } from '../src/services/realtime.service';
import { telegramService } from '../src/services/telegram.service';
import * as masternodeService from '../src/services/masternode.service';
import * as statsService from '../src/services/stats.service';
import { Address } from '../src/models/Address';
import { Block } from '../src/models/Block';
import { SyncState } from '../src/models/SyncState';
import { Transaction } from '../src/models/Transaction';

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const baseUri = process.env.TEST_POSE_MONGO_URI;

const MINER = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const COIN = 100_000_000;
const START_TIME = Math.floor(Date.now() / 1000) - 3_600;
const hashOf = (height: number) => height.toString(16).padStart(64, 'b');

/** The daemon's verbose block at `height` while `tip` is the best block: one coinbase transaction. */
function rpcBlock(height: number, tip: number) {
  return {
    hash: hashOf(height), confirmations: tip - height + 1, size: 300, height, version: 1, merkleroot: 'm'.repeat(64),
    time: START_TIME + height * 150, mediantime: START_TIME + height * 150, nonce: 0, bits: '1d00ffff', difficulty: 1,
    chainwork: '00', nTx: 1,
    tx: [{
      txid: `c${height}`.padStart(64, '0'), version: 3, size: 100, locktime: 0,
      vin: [{ coinbase: '03aa0d02', sequence: 0 }],
      vout: [{ value: 1000, valueSat: 1000 * COIN, n: 0, scriptPubKey: { asm: '', hex: '76a914' + '00'.repeat(20) + '88ac', type: 'pubkeyhash', addresses: [MINER] } }],
    }],
    ...(height > 0 ? { previousblockhash: hashOf(height - 1) } : {}),
    ...(height < tip ? { nextblockhash: hashOf(height + 1) } : {}),
  };
}

/** The daemon with `tip` as its best block, for the indexer and for the statistics. */
function daemonAt(tip: number) {
  vi.spyOn(rpcService, 'getBlockCount').mockResolvedValue(tip);
  vi.spyOn(rpcService, 'getBlockHash').mockImplementation(async (height: number) => hashOf(height));
  vi.spyOn(rpcService, 'getBlock').mockImplementation(async (hash: string) => {
    const height = Array.from({ length: tip + 1 }, (_, h) => h).find((h) => hashOf(h) === hash);
    if (height === undefined) throw new Error(`unknown block ${hash}`);
    return rpcBlock(height, tip);
  });
  vi.spyOn(rpcService, 'getBlockchainInfo').mockResolvedValue({ moneysupply: 11_000_000_000, blocks: tip });
}

const overview = async (app: express.Express) => {
  const res = await request(app).get('/api/dashboard/overview');
  expect(res.status).toBe(200);
  return res.body.data as {
    blocks: Array<{ height: number }>; stats: { blockHeight: number }; ageSeconds?: unknown; stale?: unknown;
  };
};

const statsHeight = async (app: express.Express) => {
  const res = await request(app).get('/api/stats');
  expect(res.status).toBe(200);
  return (res.body.data as { blockHeight: number }).blockHeight;
};

// A block list query that fails the way an unreachable database does: when it is awaited.
type FailingQuery = {
  sort(): FailingQuery;
  limit(): FailingQuery;
  select(): FailingQuery;
  lean(): FailingQuery;
  then(onFulfilled?: (value: never) => unknown, onRejected?: (reason: unknown) => unknown): Promise<unknown>;
};
const unavailable: FailingQuery = {
  sort: () => unavailable,
  limit: () => unavailable,
  select: () => unavailable,
  lean: () => unavailable,
  then: (onFulfilled, onRejected) => Promise.reject(new Error('database unavailable')).then(onFulfilled, onRejected),
};

// A wait for work that goes through the database. Vitest's default is one second, which a busy
// CI runner has exceeded; how long the work takes depends on the machine, so the wait gets room,
// and so does the test that contains it.
const DB_WAIT = { timeout: 15_000 };
const DB_TEST_TIMEOUT = 30_000;

/** Resolves to 'still waiting' when the promise has not settled within `ms`. */
const within = <T,>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, new Promise<'still waiting'>((resolve) => setTimeout(() => resolve('still waiting'), ms))]);

/** The home page overview a page's HTML carries. */
const bootOverview = (script: string) =>
  JSON.parse(/<script type="application\/json" id="deftrack-boot">([\s\S]*)<\/script>/.exec(script)![1]).dashboardOverview;

/** A block list query that waits for the database until `release()`, and then fails. */
function heldBlockQuery() {
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  const query: FailingQuery = {
    sort: () => query,
    limit: () => query,
    select: () => query,
    lean: () => query,
    then: (onFulfilled, onRejected) =>
      released.then(() => Promise.reject(new Error('database unavailable'))).then(onFulfilled, onRejected),
  };
  return { query, release };
}

describe.skipIf(!baseUri)('home page after a new block, with disposable MongoDB', () => {
  const app = express();
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/stats', statsRoutes);
  let prewarms: MockInstance<typeof dashboard.prewarmDashboardOverviewCache>;

  // Each test waits for the refreshes it started (the prewarm after each block at the tip, and the
  // statistics a home page build asked for), so none of them outlives the test or the suite.
  const refreshesDone = async () => {
    await Promise.allSettled(prewarms.mock.results.map((result) => result.value));
    await statsService.getStatsData().catch(() => undefined);
  };

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}df`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Block.init(), Transaction.init(), Address.init(), SyncState.init()]);
  });
  beforeEach(async () => {
    vi.spyOn(realtimeService, 'publishNewBlock').mockImplementation(() => undefined);
    vi.spyOn(realtimeService, 'publishNewTx').mockImplementation(() => undefined);
    vi.spyOn(realtimeService, 'publishSyncStatus').mockImplementation(() => undefined);
    vi.spyOn(telegramService, 'notifyNewBlock').mockImplementation(() => undefined);
    vi.spyOn(masternodeService, 'fetchRawMasternodes').mockResolvedValue([{ status: 'ENABLED' }] as never);
    vi.spyOn(rpcService, 'getNetworkHashPS').mockResolvedValue(0);
    vi.spyOn(rpcService, 'getNetworkInfo').mockResolvedValue({ connections: 8 });
    vi.spyOn(rpcService, 'getMempoolInfo').mockResolvedValue({ size: 0, bytes: 0 });
    vi.spyOn(rpcService, 'getDifficulty').mockResolvedValue(1);
    prewarms = vi.spyOn(dashboard, 'prewarmDashboardOverviewCache');
    await Promise.all([Block.deleteMany({}), Transaction.deleteMany({}), Address.deleteMany({}), SyncState.deleteMany({})]);
    await SyncState.create({ key: 'main', lastSyncedHeight: -1, lastSyncedHash: '', addressIndexVersion: 3, satoshiDataVersion: 3 });
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('catching up refreshes the home page and the statistics only for the blocks at the chain tip, not for every block', async () => {
    const homePage = vi.spyOn(dashboard, 'invalidateDashboardCache');
    const statistics = vi.spyOn(statsService, 'markStatsStale');
    daemonAt(9);

    await syncService.sync();
    await refreshesDone();

    expect(await Block.countDocuments()).toBe(10);
    // Heights 7, 8 and 9 are within two blocks of the tip the sync run started for.
    expect(homePage).toHaveBeenCalledTimes(3);
    expect(statistics).toHaveBeenCalledTimes(3);
    expect(prewarms).toHaveBeenCalledTimes(3);
  });

  it('a block indexed at the chain tip is first on the home page at once, and the statistics reach its height', async () => {
    daemonAt(9);
    await syncService.sync();
    const before = await overview(app);
    expect(before.blocks[0].height).toBe(9);
    expect(before.stats.blockHeight).toBe(9);
    expect(await statsHeight(app)).toBe(9);

    daemonAt(10);
    await syncService.sync();
    const after = await overview(app);

    expect(after.blocks[0].height).toBe(10);
    expect(after.stats.blockHeight).toBeGreaterThanOrEqual(10);
    // The statistics endpoint keeps its own short cache; it does not answer with the figures from before the block.
    expect(await statsHeight(app)).toBeGreaterThanOrEqual(10);
    await refreshesDone();
  });

  it('a refresh that started before the new block does not keep the old list', async () => {
    daemonAt(9);
    await syncService.sync();
    await overview(app);
    dashboard.invalidateDashboardCache();

    // A home page build is under way when block 10 is indexed: it has read the block list (still
    // ending at 9), and the answer is held back until block 10 is in.
    const find = Block.find.bind(Block);
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let held = false;
    vi.spyOn(Block, 'find').mockImplementation(((...args: Parameters<typeof Block.find>) => {
      if (held) return find(...args);
      held = true;
      const query = find(...args);
      const chain = {
        sort: (...a: Parameters<typeof query.sort>) => { query.sort(...a); return chain; },
        limit: (...a: Parameters<typeof query.limit>) => { query.limit(...a); return chain; },
        select: (...a: Parameters<typeof query.select>) => { query.select(...a); return chain; },
        lean: () => { query.lean(); return chain; },
        then: (onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) => {
          const result = query.exec();
          return gate.then(() => result).then(onFulfilled, onRejected);
        },
      };
      return chain as never;
    }) as never);
    const early = overview(app);
    await expect.poll(() => held, DB_WAIT).toBe(true);

    daemonAt(10);
    await syncService.sync();
    // Asked on the block event while the earlier build is still held: answered without waiting
    // for that build (joining it would not answer at all until it is released).
    const answer = await Promise.race([overview(app), new Promise<null>((resolve) => setTimeout(() => resolve(null), 3_000))]);
    release();
    expect(answer?.blocks[0].height).toBe(10);
    expect(answer?.stats.blockHeight).toBeGreaterThanOrEqual(10);

    // The earlier build finishes last, and its old list does not become the cached answer.
    expect((await early).blocks[0].height).toBe(9);
    const after = await overview(app);
    expect(after.blocks[0].height).toBe(10);
    expect(after.stats.blockHeight).toBeGreaterThanOrEqual(10);
    await refreshesDone();
  }, DB_TEST_TIMEOUT);

  it('when the refresh after a block fails, the home page keeps answering with the previous content', async () => {
    daemonAt(9);
    await syncService.sync();
    expect((await overview(app)).blocks[0].height).toBe(9);

    dashboard.invalidateDashboardCache();
    statsService.markStatsStale();
    vi.spyOn(Block, 'find').mockReturnValue(unavailable as never);
    const after = await overview(app);

    expect(after.blocks[0].height).toBe(9);
    await refreshesDone();
  });

  it('every answer says how old its overview is by the server clock, and only the fallback for a failed rebuild says it is stale', async () => {
    daemonAt(9);
    await syncService.sync();
    await refreshesDone();
    // A new block: the next answer is built for it.
    dashboard.invalidateDashboardCache();
    const before = Date.now();
    const fresh = await overview(app);
    const built = Date.now(); // the overview was built between `before` and now
    const slack = Math.ceil((built - before) / 1000);
    expect(fresh.blocks[0].height).toBe(9);
    expect(fresh.ageSeconds).toBeGreaterThanOrEqual(0);
    expect(fresh.ageSeconds).toBeLessThanOrEqual(slack);
    expect(fresh).not.toHaveProperty('stale');

    // Within its lifetime the same overview answers again, ten seconds older.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(built + 10_000);
    const kept = await overview(app);
    expect(kept.ageSeconds).toBeGreaterThanOrEqual(10);
    expect(kept.ageSeconds).toBeLessThanOrEqual(10 + slack);
    expect(kept).not.toHaveProperty('stale');

    // Past its lifetime the rebuild fails: the same rows answer as the fallback, and say so.
    const blockQueries = vi.spyOn(Block, 'find').mockReturnValue(unavailable as never);
    clock.mockReturnValue(built + 90_000);
    const fallback = await overview(app);
    expect(blockQueries).toHaveBeenCalled();
    expect(fallback.blocks[0].height).toBe(9);
    expect(fallback.stale).toBe(true);
    expect(fallback.ageSeconds).toBeGreaterThanOrEqual(90);
    expect(fallback.ageSeconds).toBeLessThanOrEqual(90 + slack);

    // The mark belongs to that answer, not to the kept overview: an ordinary answer from it has none.
    clock.mockReturnValue(built + 10_000);
    const again = await overview(app);
    expect(again).not.toHaveProperty('stale');
    expect(again.ageSeconds).toBeLessThanOrEqual(10 + slack);

    // Older than two minutes the kept overview is no fallback any more: the request fails.
    clock.mockReturnValue(built + 200_000);
    const late = await request(app).get('/api/dashboard/overview');
    expect(late.status).toBe(500);
    expect(late.body.data).toBeUndefined();
    clock.mockRestore();
    await refreshesDone();
  }, DB_TEST_TIMEOUT);

  it('the home page HTML gets the kept overview at once while it is rebuilt, and waits only for one too old to use', async () => {
    const testStart = Date.now();
    daemonAt(9);
    await syncService.sync();
    await refreshesDone();
    expect((await overview(app)).blocks[0].height).toBe(9);
    // The statistics in the page are not what this test is about.
    vi.spyOn(statsRoute, 'getStatsPayload').mockResolvedValue({ success: true, data: { blockHeight: 9 } } as never);

    // A rebuild waits for the database until the test lets it go, and then fails.
    const { query, release } = heldBlockQuery();
    const blockQueries = vi.spyOn(Block, 'find').mockReturnValue(query as never);

    // Past the snapshot's lifetime (30 seconds at most), well within the two minutes it may serve the page.
    const startedAt = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(startedAt + 40_000);
    const script = await within(buildBootScript('/'), 2_000);
    expect(script).not.toBe('still waiting');
    const boot = bootOverview(script as string);
    expect(boot.blocks[0].height).toBe(9);
    // It carries its age by the server clock (it was built in this test, before `startedAt`), and
    // no stale mark: nothing has failed yet.
    expect(boot.ageSeconds).toBeGreaterThanOrEqual(40);
    expect(boot.ageSeconds).toBeLessThanOrEqual(40 + Math.ceil((startedAt - testStart) / 1000));
    expect(boot).not.toHaveProperty('stale');
    // The rebuild has started behind it, and an ordinary request waits for it, as before.
    expect(blockQueries).toHaveBeenCalled();
    const ordinary = dashboard.getDashboardPayload();
    ordinary.catch(() => undefined); // it fails once the database is let go
    expect(await within(ordinary, 300)).toBe('still waiting');

    // A snapshot older than the two minutes is not put into a page: the page waits for the rebuild.
    clock.mockReturnValue(startedAt + 200_000);
    const late = buildBootScript('/');
    expect(await within(late, 300)).toBe('still waiting');
    release();
    // The rebuild failed, so the page goes out without the overview (as it did before).
    expect(await late).not.toContain('dashboardOverview');
    clock.mockRestore();
    await refreshesDone();
  }, DB_TEST_TIMEOUT);

  it('after a new block the page HTML still gets the kept overview at once, and the overview is rebuilt behind it', async () => {
    daemonAt(9);
    await syncService.sync();
    await refreshesDone();
    expect((await overview(app)).blocks[0].height).toBe(9);
    vi.spyOn(statsRoute, 'getStatsPayload').mockResolvedValue({ success: true, data: { blockHeight: 9 } } as never);

    // A new block at the tip: the snapshot is young (within its lifetime) but from before that block.
    dashboard.invalidateDashboardCache();
    const { query, release } = heldBlockQuery();
    const blockQueries = vi.spyOn(Block, 'find').mockReturnValue(query as never);

    const script = await within(buildBootScript('/'), 2_000);
    expect(script).not.toBe('still waiting');
    expect(bootOverview(script as string).blocks[0].height).toBe(9);
    // The page did not wait, but the overview for the new block is being built.
    expect(blockQueries).toHaveBeenCalled();

    release();
    // That rebuild fails (the database is "unavailable"); let it settle before the next test.
    await dashboard.getDashboardPayload().catch(() => undefined);
    await refreshesDone();
  }, DB_TEST_TIMEOUT);
});
