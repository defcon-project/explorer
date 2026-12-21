import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config';
import blocksRoutes from '../src/routes/blocks.routes';
import dashboardRoutes, * as dashboard from '../src/routes/dashboard.routes';
import migrationRoutes from '../src/routes/migration.routes';
import searchRoutes from '../src/routes/search.routes';
import statsRoutes from '../src/routes/stats.routes';
import transactionsRoutes from '../src/routes/transactions.routes';
import addressV1Routes from '../src/routes/v1/address.v1.routes';
import blocksV1Routes from '../src/routes/v1/blocks.v1.routes';
import rewardsV1Routes from '../src/routes/v1/rewards.v1.routes';
import txsV1Routes from '../src/routes/v1/txs.v1.routes';
import { getChainTip } from '../src/services/chainTip.service';
import { chainLockService } from '../src/services/chainLock.service';
import { syncService } from '../src/services/sync.service';
import { rpcService } from '../src/services/rpc.service';
import { realtimeService } from '../src/services/realtime.service';
import { telegramService } from '../src/services/telegram.service';
import * as masternodeService from '../src/services/masternode.service';
import { Address, AddressRebuild } from '../src/models/Address';
import { Block } from '../src/models/Block';
import { SyncState } from '../src/models/SyncState';
import { Transaction } from '../src/models/Transaction';

// This suite requires an explicitly supplied disposable localhost database.
// The normal unit suite must never connect to an operator's configured MongoDB.
const baseUri = process.env.TEST_POSE_MONGO_URI;

// The daemon replaces the last blocks of the chain by others ("a" blocks by "b" blocks). Every
// answer that was cached before that is for a chain that no longer exists.

const HOT_WALLET = config.migration.hotWalletAddress;
const OLD_STAKER = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const NEW_STAKER = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const MASTERNODE = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const RECIPIENT = 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf';
const COIN = 100_000_000;
const TIP = 6;
const START_TIME = Math.floor(Date.now() / 1000) - 3_600;
/** When the daemon took the old tip's payments back into its mempool. */
const MEMPOOL_TIME = START_TIME + 3_000;

type Branch = 'a' | 'b';
const hashOf = (height: number, branch: Branch) => `${branch}${height.toString(16)}`.padStart(64, '0');
const txidOf = (label: string) => Buffer.from(label).toString('hex').padStart(64, '0');

const marker = { value: 0, valueSat: 0, n: 0, scriptPubKey: { asm: '', hex: '', type: 'nonstandard', addresses: [] as string[] } };
const pay = (n: number, coins: number, address: string) => ({
  value: coins, valueSat: Math.round(coins * COIN), n,
  scriptPubKey: { asm: '', hex: '76a914' + '00'.repeat(20) + '88ac', type: 'pubkeyhash', addresses: [address] },
});
const spend = (label: string, n: number, coins: number, address: string) => ({
  txid: txidOf(label), vout: n, sequence: 0, address, value: coins, valueSat: Math.round(coins * COIN),
});

const STAKE = 1_000;
/** What the stake of a block mints. The new chain's blocks mint another amount, so the two can be told apart. */
const minted = (branch: Branch) => (branch === 'a' ? 500 : 700);

/**
 * The block at `height` on a chain whose blocks above `fork` are "b" blocks: a coinbase and a stake.
 * The old tip also holds a payment from the migration wallet and an ordinary one; the new chain takes
 * the ordinary one in again in the block after the old tip.
 */
function rpcBlock(height: number, fork: number, tip: number) {
  const branchAt = (h: number): Branch => (h > fork ? 'b' : 'a');
  const branch = branchAt(height);
  const staker = branch === 'a' ? OLD_STAKER : NEW_STAKER;
  const payment = {
    txid: txidOf('payment'), version: 3, size: 225, locktime: 0,
    vin: [spend('c0a', 0, 100, MASTERNODE)], vout: [pay(0, 99, RECIPIENT)],
  };
  const tx = [
    {
      txid: txidOf(`c${height}${branch}`), version: 3, size: 100, locktime: 0,
      vin: [{ coinbase: '03aa0d02', sequence: 0 }], vout: [marker, pay(1, 100, MASTERNODE)],
    },
    {
      txid: txidOf(`s${height}${branch}`), version: 3, size: 200, locktime: 0,
      vin: [spend(`coin${height}`, 0, STAKE, staker)], vout: [marker, pay(1, STAKE + minted(branch), staker)],
    },
    ...(height === TIP && branch === 'a' ? [payment, {
      txid: txidOf('migration'), version: 3, size: 225, locktime: 0,
      vin: [spend('wallet', 0, 50, HOT_WALLET)], vout: [pay(0, 49, RECIPIENT)],
    }] : []),
    ...(height === TIP + 1 && branch === 'b' ? [payment] : []),
  ];
  return {
    hash: hashOf(height, branch), confirmations: tip - height + 1, size: 300, height, version: 1, merkleroot: 'm'.repeat(64),
    time: START_TIME + height * 150, mediantime: START_TIME + height * 150, nonce: 0, bits: '1d00ffff', difficulty: 1,
    chainwork: '00', nTx: tx.length, mint: 100 + minted(branch), tx,
    ...(height > 0 ? { previousblockhash: hashOf(height - 1, branchAt(height - 1)) } : {}),
    ...(height < tip ? { nextblockhash: hashOf(height + 1, branchAt(height + 1)) } : {}),
  };
}

/** What the daemon says of its chain; `daemonLocks` adds its newest ChainLock. */
let daemonInfo: Record<string, unknown> = {};

/**
 * The daemon with `tip` as its best block, on the chain that left the old one after `fork`. It
 * keeps a transaction index, as the explorer's own daemon does: it still finds the transactions of
 * the blocks it replaced. Their coinbase and stake stay in those blocks; the payments are back in
 * its mempool until a block of the new chain takes them in.
 */
function daemonAt(tip: number, fork = Number.POSITIVE_INFINITY) {
  const blocks = Array.from({ length: tip + 1 }, (_, height) => rpcBlock(height, fork, tip));
  vi.spyOn(rpcService, 'getBlockCount').mockResolvedValue(tip);
  vi.spyOn(rpcService, 'getBlockHash').mockImplementation(async (height: number) => blocks[height].hash);
  vi.spyOn(rpcService, 'getBlock').mockImplementation(async (hash: string) => {
    const block = blocks.find((candidate) => candidate.hash === hash);
    if (!block) throw new Error(`unknown block ${hash}`);
    return structuredClone(block);
  });
  daemonInfo = { moneysupply: 11_000_000_000, blocks: tip };
  vi.spyOn(rpcService, 'getBlockchainInfo').mockImplementation(async () => daemonInfo);

  type PlayedTx = ReturnType<typeof rpcBlock>['tx'][number];
  const heightOf = new Map<string, number>();
  for (const block of blocks) for (const tx of block.tx) heightOf.set(tx.txid, block.height);
  const inReplacedBlock = new Map<string, { tx: PlayedTx; blockhash: string }>();
  const inMempool = new Map<string, PlayedTx>();
  if (Number.isFinite(fork)) {
    for (let height = fork + 1; height <= TIP; height += 1) {
      const old = rpcBlock(height, Number.POSITIVE_INFINITY, TIP);
      old.tx.forEach((tx, index) => {
        if (heightOf.has(tx.txid)) return;
        if (index < 2) inReplacedBlock.set(tx.txid, { tx, blockhash: old.hash });
        else inMempool.set(tx.txid, tx);
      });
    }
  }
  // What the explorer asks the daemon directly: the newest ChainLock, and the transactions that
  // open pages follow (DeFCoN Core v23.1.1: `gettxchainlocks`, `getislocks`).
  vi.spyOn(rpcService, 'call').mockImplementation((async (method: string, params: unknown[] = []) => {
    const ids = Array.isArray(params[0]) ? (params[0] as string[]) : [];
    const id = String(params[0]);
    switch (method) {
      case 'getblockchaininfo': return daemonInfo;
      case 'getblockhash': return blocks[params[0] as number].hash;
      case 'getblock': {
        const block = blocks.find((candidate) => candidate.hash === id);
        if (!block) throw new Error(`RPC getblock: unknown block ${id}`);
        return { ...block, tx: block.tx.map((tx) => tx.txid) };
      }
      case 'gettxchainlocks':
        if (ids.includes(blocks[0].tx[0].txid)) throw new Error('RPC gettxchainlocks: The genesis block coinbase is not considered an ordinary transaction and cannot be retrieved');
        // "mempool" is the daemon's word for everything it finds outside the blocks of its chain.
        return ids.map((txid) => (heightOf.has(txid)
          ? { height: heightOf.get(txid), chainlock: false, mempool: false }
          : { height: -1, chainlock: false, mempool: inMempool.has(txid) || inReplacedBlock.has(txid) }));
      case 'getislocks': return ids.map(() => 'None');
      case 'getrawtransaction': {
        const waiting = inMempool.get(id);
        if (waiting) return structuredClone(waiting);
        const replaced = inReplacedBlock.get(id);
        if (replaced) return { ...structuredClone(replaced.tx), blockhash: replaced.blockhash, height: -1, confirmations: 0 };
        throw new Error('RPC getrawtransaction: No such mempool or blockchain transaction');
      }
      case 'getmempoolentry':
        if (!inMempool.has(id)) throw new Error('RPC getmempoolentry: Transaction not in mempool');
        return { time: MEMPOOL_TIME, fees: { base: 1 }, instantlock: 'false' };
      default: throw new Error(`RPC ${method} is not part of this test`);
    }
  }) as never);
}

/**
 * The daemon reports its newest ChainLock on that block, and the explorer's background task reads
 * it once. Call it after `daemonAt`, which sets the daemon's answer without a lock.
 */
async function daemonLocks(height: number, branch: Branch, tip: number) {
  const info = {
    moneysupply: 11_000_000_000, blocks: tip,
    chainlock: { enabled: true, height, blockhash: hashOf(height, branch), time: START_TIME + height * 150, age_blocks: tip - height },
  };
  // The background task asks the daemon itself, not the answer kept for other readers.
  daemonInfo = info;
  await chainLockService.refresh();
}

/** A gate that holds whoever waits on it until `open()`, and says when somebody has arrived. */
function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  const state = { reached: false, open: () => open(), async pass() { state.reached = true; await opened; } };
  return state;
}

/** Holds the address rebuild of a rollback: the replaced blocks are gone, the new ones are not read yet. */
function holdRebuild() {
  const held = gate();
  const original = AddressRebuild.createCollection.bind(AddressRebuild);
  vi.spyOn(AddressRebuild, 'createCollection').mockImplementation((async () => {
    await held.pass();
    return original();
  }) as never);
  return held;
}

// A query that fails the way an unreachable database does: when it is awaited, or read row by row.
type FailingQuery = Record<'sort' | 'skip' | 'limit' | 'select' | 'lean', () => FailingQuery> & {
  cursor(): AsyncIterable<never>;
  then: Promise<never>['then'];
};
const offline = () => Promise.reject(new Error('database unavailable'));
const unavailable: FailingQuery = {
  sort: () => unavailable,
  skip: () => unavailable,
  limit: () => unavailable,
  select: () => unavailable,
  lean: () => unavailable,
  cursor: () => ({ [Symbol.asyncIterator]: () => ({ next: offline }) }),
  then: (onFulfilled, onRejected) => offline().then(onFulfilled, onRejected),
};

const DB_WAIT = { timeout: 15_000 };
const DB_TEST_TIMEOUT = 30_000;

describe.skipIf(!baseUri)('answers after the daemon replaced the last blocks, with disposable MongoDB', () => {
  const app = express();
  app.use('/api/blocks', blocksRoutes);
  app.use('/api/block', blocksRoutes);
  app.use('/api/txs', transactionsRoutes);
  app.use('/api/tx', transactionsRoutes);
  app.use('/api/search', searchRoutes);
  app.use('/api/stats', statsRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/migration', migrationRoutes);
  app.use('/api/v1/blocks', blocksV1Routes);
  app.use('/api/v1/txs', txsV1Routes);
  app.use('/api/v1/rewards', rewardsV1Routes);
  app.use('/api/v1/address', addressV1Routes);

  const ask = async (path: string) => {
    const res = await request(app).get(path);
    return { status: res.status, text: JSON.stringify(res.body), body: res.body };
  };

  // Every cached endpoint that answers with chain data. `sees` is what its answer says of the old tip.
  const OLD_TIP = hashOf(TIP, 'a');
  const OLD_STAKE = txidOf(`s${TIP}a`);
  const PAYMENT = `/api/tx/${txidOf('payment')}`;
  const DETAILS = [`/api/tx/${OLD_STAKE}`, PAYMENT, `/api/block/${OLD_TIP}`, `/api/search?q=${OLD_STAKE}`, `/api/search?q=${OLD_TIP}`];
  // What the old tip alone held. Its ordinary payment is not among them: the daemon has it back in its mempool.
  const GONE = DETAILS.filter((path) => path !== PAYMENT);
  /** The old tip's payment is answered as one that waits for a block, with nothing of the old block. */
  async function paymentWaits() {
    const { status, body, text } = await ask(PAYMENT);
    expect(status).toBe(200);
    expect(body.data).toMatchObject({
      txid: txidOf('payment'), pending: true, confirmations: 0, totalValueOutSat: String(99 * COIN),
      live: { state: 'mempool', firstSeenAt: MEMPOOL_TIME, instantLock: 'none-seen', stale: false },
    });
    for (const field of ['blockhash', 'blockheight', 'blocktime', 'chainLocked']) expect(body.data).not.toHaveProperty(field);
    expect(text).not.toContain(OLD_TIP);
  }
  const LISTS: Array<[string, string]> = [
    [`/api/block/${TIP}`, OLD_TIP],
    [`/api/block/${TIP}/txs`, OLD_STAKE],
    [`/api/block/${OLD_TIP}/txs`, OLD_STAKE],
    ['/api/blocks/latest?count=5', OLD_TIP],
    ['/api/txs/latest?count=10', OLD_STAKE],
    [`/api/search?q=${TIP}`, OLD_TIP],
    ['/api/v1/blocks/latest?count=5', OLD_TIP],
    ['/api/v1/txs/latest?count=10', OLD_STAKE],
    [`/api/v1/address/${RECIPIENT}/graph`, HOT_WALLET],
    ['/api/migration/transparency?count=10', txidOf('migration')],
    ['/api/dashboard/overview', OLD_TIP],
  ];
  const TOTALS = ['/api/blocks?page=1&limit=5', '/api/txs?page=1&limit=5'];

  /** Fills every cache from the old chain. */
  async function openEveryPage() {
    for (const path of DETAILS) expect((await ask(path)).status, path).toBe(200);
    for (const [path, old] of LISTS) expect((await ask(path)).text, path).toContain(old);
    expect((await ask(TOTALS[0])).body.pagination.total).toBe(TIP + 1);
    expect((await ask(TOTALS[1])).body.pagination.total).toBe(2 * (TIP + 1) + 2);
    expect((await ask(`/api/v1/address/${OLD_STAKER}/rewards`)).body.data.stakeTxCount).toBe(TIP + 1);
    expect((await ask('/api/v1/rewards/current')).body.data.blockRewardTotal).toBe(600);
    expect((await ask('/api/stats')).body.data.totalTransactions).toBe(2 * (TIP + 1) + 2);
    expect((await getChainTip()).hash).toBe(OLD_TIP);
  }

  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    // Mongoose takes a connection for lost when its last heartbeat is twenty seconds (two heartbeat
    // intervals) old by the clock, and then holds back the calls that wait for a connection (the
    // address rebuild's createCollection) until they time out. The first heartbeat comes ten
    // seconds after connecting, so a run that ends sooner never sees this. The clock of these tests
    // jumps a day at a time, so nothing here may wait for a connection that is already there.
    await mongoose.connect(`${baseUri}cr`, { serverSelectionTimeoutMS: 5000, bufferCommands: false });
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
    // Near the tip the sync starts a home page refresh and does not wait for it; here the test asks.
    vi.spyOn(dashboard, 'prewarmDashboardOverviewCache').mockResolvedValue(undefined);
    await Promise.all([Block.deleteMany({}), Transaction.deleteMany({}), Address.deleteMany({}), SyncState.deleteMany({})]);
    await SyncState.create({ key: 'main', lastSyncedHeight: -1, lastSyncedHash: '', addressIndexVersion: 3, satoshiDataVersion: 3 });
    // Each test starts from caches that hold nothing: the one before left its chain behind. A clock
    // one day further on is past every cache's age limit; it only moves forward between tests.
    clockOffsetMs += 86_400_000;
    const now = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => now() + clockOffsetMs);
  });
  let clockOffsetMs = 0;
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it.each([1, 3])('the first answers after %i replaced block(s) are from the new chain, also while the address index is rebuilt', async (depth) => {
    daemonAt(TIP);
    await syncService.sync();
    await openEveryPage();

    const fork = TIP - depth;
    daemonAt(TIP, fork);
    const rebuild = holdRebuild();
    const resync = syncService.sync();
    try {
      await vi.waitFor(() => expect(rebuild.reached).toBe(true), DB_WAIT);

      // The old blocks are deleted and the new ones are not read yet.
      for (const path of GONE) expect((await ask(path)).status, path).toBe(404);
      await paymentWaits();
      // The daemon already has the new tip: its stake is in a block, which the explorer does not hold yet.
      expect((await ask(`/api/tx/${txidOf(`s${TIP}b`)}`)).body.data).toMatchObject({ pending: true, confirmations: 0, live: { state: 'mined', minedHeight: TIP } });
      for (const [path, old] of LISTS) expect((await ask(path)).text, path).not.toContain(old);
      expect((await ask(TOTALS[0])).body.pagination.total).toBe(fork + 1);
      expect((await ask(TOTALS[1])).body.pagination.total).toBe(2 * (fork + 1));
      expect((await ask(`/api/v1/address/${OLD_STAKER}/rewards`)).body.data.stakeTxCount).toBe(fork + 1);
      expect((await ask('/api/stats')).body.data.totalTransactions).toBe(2 * (fork + 1));
      expect((await getChainTip()).hash).toBe(hashOf(fork, 'a'));
      // What is below the replaced blocks keeps its place, and its confirmations follow the shorter chain.
      expect((await ask(`/api/tx/${txidOf(`s${fork}a`)}`)).body.data.confirmations).toBe(1);
      // The address index still is the old one, so an address that only the old tip paid is found.
      expect((await ask(`/api/search?q=${RECIPIENT}`)).status).toBe(200);
    } finally {
      rebuild.open();
      await resync;
    }

    expect(await SyncState.findOne({ key: 'main' }).lean()).toMatchObject({ lastSyncedHeight: TIP, addressRebuildRequired: false, error: null });
    for (const path of [...GONE, `/api/search?q=${RECIPIENT}`]) expect((await ask(path)).status, path).toBe(404);
    await paymentWaits();
    expect((await ask(`/api/tx/${txidOf(`s${TIP}b`)}`)).body.data).toMatchObject({ blockhash: hashOf(TIP, 'b'), confirmations: 1 });
    expect((await ask(`/api/block/${hashOf(TIP, 'b')}`)).body.data.confirmations).toBe(1);
    expect((await getChainTip()).hash).toBe(hashOf(TIP, 'b'));
    expect((await ask('/api/dashboard/overview')).text).toContain(hashOf(TIP, 'b'));
  }, DB_TEST_TIMEOUT);

  it('a ChainLock read before the rollback does not make the replacing blocks look locked', async () => {
    daemonAt(TIP);
    await syncService.sync();
    await daemonLocks(TIP, 'a', TIP);
    const lockOf = async (path: string) => (await ask(path)).body.data.chainLocked;
    const heights = [TIP - 2, TIP - 1, TIP];
    const stake = (height: number, branch: Branch) => `/api/tx/${txidOf(`s${height}${branch}`)}`;

    for (const height of heights) expect(await lockOf(`/api/block/${height}`), `block ${height}`).toBe(true);
    expect(await lockOf(stake(TIP, 'a'))).toBe(true);
    expect((await ask('/api/blocks/latest?count=3')).body.data.map((block: { chainLocked?: boolean }) => block.chainLocked)).toEqual([true, true, true]);
    expect((await ask('/api/dashboard/overview')).body.data.blocks[0].chainLocked).toBe(true);

    // The explorer's blocks above the fork are replaced. Its last read of the lock is seconds old
    // and names the old tip.
    daemonAt(TIP, TIP - 2);
    await syncService.sync();

    expect((await ask(`/api/block/${TIP}`)).body.data.hash).toBe(hashOf(TIP, 'b'));
    for (const height of heights) expect(await lockOf(`/api/block/${height}`), `block ${height}`).toBeUndefined();
    expect(await lockOf(stake(TIP, 'b'))).toBeUndefined();
    for (const block of (await ask('/api/blocks/latest?count=3')).body.data) expect(block).not.toHaveProperty('chainLocked');
    for (const block of (await ask('/api/dashboard/overview')).body.data.blocks) expect(block).not.toHaveProperty('chainLocked');

    // Read again, the lock still names a block the explorer no longer has: nothing is said.
    await daemonLocks(TIP, 'a', TIP);
    for (const height of heights) expect(await lockOf(`/api/block/${height}`), `block ${height}`).toBeUndefined();

    // Once the daemon's lock is on a block the explorer holds, the blocks below it are locked again.
    await daemonLocks(TIP - 1, 'b', TIP);
    expect(await lockOf(`/api/block/${TIP - 2}`)).toBe(true);
    expect(await lockOf(`/api/block/${TIP - 1}`)).toBe(true);
    expect(await lockOf(`/api/block/${TIP}`)).toBe(false);
    expect(await lockOf(stake(TIP, 'b'))).toBe(false);
  }, DB_TEST_TIMEOUT);

  it('a block the daemon locked before the indexer stored it is locked from its first answer', async () => {
    daemonAt(TIP);
    await syncService.sync();
    await daemonLocks(TIP, 'a', TIP);

    // The daemon has the next block and its lock; the explorer reads the lock first.
    daemonAt(TIP + 1);
    await daemonLocks(TIP + 1, 'a', TIP + 1);
    expect((await ask(`/api/block/${TIP}`)).body.data.chainLocked).toBe(true);

    // What the answer for the new block says at the moment its block event goes out.
    const atBlockEvent: Array<boolean | undefined> = [];
    vi.mocked(realtimeService.publishNewBlock).mockImplementation((block) => {
      atBlockEvent.push(chainLockService.lockedAt(block.height));
    });
    const announced = vi.spyOn(realtimeService, 'publishChainLock');
    await syncService.sync();

    expect(atBlockEvent).toEqual([true]);
    expect(announced).toHaveBeenCalledExactlyOnceWith({ height: TIP + 1, hash: hashOf(TIP + 1, 'a') });
    expect((await ask(`/api/block/${TIP + 1}`)).body.data).toMatchObject({ height: TIP + 1, chainLocked: true });
  }, DB_TEST_TIMEOUT);

  it('a payment that the new chain takes in again waits in between, and is confirmed by its new block', async () => {
    daemonAt(TIP);
    await syncService.sync();
    expect((await ask(PAYMENT)).body.data).toMatchObject({ blockhash: OLD_TIP, confirmations: 1 });

    daemonAt(TIP, TIP - 1);
    await syncService.sync();
    await paymentWaits();

    daemonAt(TIP + 1, TIP - 1);
    await syncService.sync();
    const confirmed = (await ask(PAYMENT)).body.data;
    expect(confirmed).toMatchObject({ blockhash: hashOf(TIP + 1, 'b'), blockheight: TIP + 1, confirmations: 1 });
    // What was seen of it while it waited stays with it.
    expect(confirmed.live).toEqual({ firstSeenAt: MEMPOOL_TIME, instantLock: 'none-seen' });
    expect(confirmed).not.toHaveProperty('pending');
  }, DB_TEST_TIMEOUT);

  it('a read that began before the rollback is neither joined nor kept', async () => {
    daemonAt(TIP);
    await syncService.sync();

    // The first read of the stake finds it, but its answer arrives only after the rollback.
    const read = gate();
    const original = Transaction.findOne.bind(Transaction);
    vi.spyOn(Transaction, 'findOne').mockImplementation(((filter: { txid?: string }, ...rest: never[]) => {
      if (read.reached || filter?.txid !== OLD_STAKE) return original(filter, ...rest);
      read.reached = true;
      return { lean: async () => { const found = await original(filter).lean(); await read.pass(); return found; } };
    }) as never);
    const early = ask(`/api/tx/${OLD_STAKE}`);
    await vi.waitFor(() => expect(read.reached).toBe(true), DB_WAIT);

    daemonAt(TIP, TIP - 1);
    await syncService.sync();
    const late = ask(`/api/tx/${OLD_STAKE}`);
    const joined = await Promise.race([late.then((res) => res.status), new Promise((resolve) => setTimeout(() => resolve('joined the old read'), 3_000))]);
    read.open();
    await Promise.all([early, late]);

    expect(joined).toBe(404);
    expect((await ask(`/api/tx/${OLD_STAKE}`)).status).toBe(404);
  }, DB_TEST_TIMEOUT);

  it('when the database fails after the rollback, an answer from the old chain does not stand in', async () => {
    daemonAt(TIP);
    await syncService.sync();
    await openEveryPage();
    expect(JSON.stringify(await dashboard.getDashboardBootPayload())).toContain(OLD_TIP);

    daemonAt(TIP, TIP - 1);
    await syncService.sync();

    for (const model of [Block, Transaction]) {
      for (const method of ['find', 'findOne', 'aggregate', 'countDocuments'] as const) {
        vi.spyOn(model, method as 'find').mockImplementation((() => unavailable) as never);
      }
    }
    for (const path of [...DETAILS, ...LISTS.map(([list]) => list), ...TOTALS, '/api/stats', '/api/v1/rewards/current', `/api/v1/address/${OLD_STAKER}/rewards`]) {
      expect((await ask(path)).status, path).toBe(500);
    }
    await expect(dashboard.getDashboardBootPayload()).rejects.toThrow('database unavailable');
  }, DB_TEST_TIMEOUT);

  it('a rollback that fails after removing some of the old data is finished by the next sync', async () => {
    daemonAt(TIP);
    await syncService.sync();

    daemonAt(TIP, TIP - 1);
    const original = Transaction.deleteMany.bind(Transaction);
    const deletion = vi.spyOn(Transaction, 'deleteMany').mockImplementationOnce((() => Promise.reject(new Error('database unavailable'))) as never);
    await syncService.sync();
    expect(await SyncState.findOne({ key: 'main' }).lean()).toMatchObject({ error: 'database unavailable' });

    deletion.mockImplementation(original as never);
    await syncService.sync();
    expect(await SyncState.findOne({ key: 'main' }).lean()).toMatchObject({ lastSyncedHeight: TIP, error: null });
    // No transaction of a replaced block stays behind under the new chain.
    expect(await Transaction.countDocuments({ blockhash: OLD_TIP })).toBe(0);
    expect(await Transaction.countDocuments()).toBe(2 * (TIP + 1));
    expect((await ask(`/api/tx/${OLD_STAKE}`)).status).toBe(404);
  }, DB_TEST_TIMEOUT);

  it('a rollback that fails halfway stops serving what it has already removed', async () => {
    daemonAt(TIP);
    await syncService.sync();
    await openEveryPage();

    // The transactions are deleted, then the database fails before the blocks are.
    daemonAt(TIP, TIP - 1);
    vi.spyOn(Block, 'deleteMany').mockImplementationOnce((() => Promise.reject(new Error('database unavailable'))) as never);
    await syncService.sync();
    expect(await SyncState.findOne({ key: 'main' }).lean()).toMatchObject({ error: 'database unavailable' });
    expect((await ask(`/api/tx/${OLD_STAKE}`)).status).toBe(404);
    expect((await ask('/api/txs/latest?count=10')).text).not.toContain(OLD_STAKE);

    await syncService.sync();
    expect((await getChainTip()).hash).toBe(hashOf(TIP, 'b'));
    expect(await Block.countDocuments({ hash: OLD_TIP })).toBe(0);
  }, DB_TEST_TIMEOUT);
});
