import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config';
import * as dashboard from '../src/routes/dashboard.routes';
import { Address } from '../src/models/Address';
import { Block } from '../src/models/Block';
import { SyncState } from '../src/models/SyncState';
import { Transaction } from '../src/models/Transaction';
import { realtimeService } from '../src/services/realtime.service';
import { rpcService } from '../src/services/rpc.service';
import { syncService } from '../src/services/sync.service';
import { telegramService } from '../src/services/telegram.service';

// The node changes to another chain while the explorer is in the middle of its work: between two blocks of one
// run, after a block that was only half written, or before the run's height was saved. Whatever was stored of the
// old chain, the explorer has to end with the blocks, transactions and balances of the new one alone.
// This suite requires an explicitly supplied disposable localhost database.
const baseUri = process.env.TEST_POSE_MONGO_URI;

const OLD = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const NEW = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const START = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const COIN = 100_000_000;

type Branch = 'a' | 'b';
const hashOf = (height: number, branch: Branch) => `${branch}${height}`.padStart(64, '0');
const txidOf = (height: number, branch: Branch) => `${branch === 'a' ? 'c' : 'd'}${height}`.padStart(64, '0');
/** The blocks up to `shared` are on both chains. */
const chain = (tip: number, branch: Branch, shared = 0) => Array.from({ length: tip + 1 }, (_, height) => {
  const side = (h: number): Branch => (h <= shared ? 'a' : branch);
  return {
    hash: hashOf(height, side(height)), height, size: 200, version: 1, merkleroot: 'm'.repeat(64), time: 1_800_000_000 + height * 150,
    mediantime: 1_800_000_000 + height * 150, nonce: 0, bits: '1d00ffff', difficulty: 1, chainwork: '00', confirmations: 1, nTx: 1,
    ...(height > 0 ? { previousblockhash: hashOf(height - 1, side(height - 1)) } : {}),
    tx: [{
      txid: txidOf(height, side(height)), version: 3, size: 100, locktime: 0, vin: [{ coinbase: '03aa', sequence: 0 }],
      vout: [{ value: 100, valueSat: 100 * COIN, n: 0, scriptPubKey: { asm: '', hex: '76a9', type: 'pubkeyhash', addresses: [height <= shared ? START : side(height) === 'a' ? OLD : NEW] } }],
    }],
  };
});
type Chain = ReturnType<typeof chain>;

/** The node: `blocks` is its chain now; it still finds the blocks of the chains it left. */
function node(first: Chain) {
  const state = { blocks: first, known: [...first] };
  vi.spyOn(rpcService, 'getBlockCount').mockImplementation(async () => state.blocks.length - 1);
  vi.spyOn(rpcService, 'getBlockHash').mockImplementation(async (height: number) => {
    if (!state.blocks[height]) throw new Error('Block height out of range');
    return state.blocks[height].hash;
  });
  vi.spyOn(rpcService, 'getBlock').mockImplementation(async (hash: string) => structuredClone(state.known.find((block) => block.hash === hash)!));
  return { switchTo(blocks: Chain) { state.blocks = blocks; state.known.push(...blocks); } };
}

const stored = async () => ({
  blocks: (await Block.find({}).sort({ height: 1 }).lean<Array<{ hash: string }>>()).map(({ hash }) => hash),
  transactions: (await Transaction.find({}).sort({ blockheight: 1, txid: 1 }).lean<Array<{ txid: string }>>()).map(({ txid }) => txid),
  balances: Object.fromEntries((await Address.find({}).sort({ address: 1 }).lean<Array<{ address: string; balanceSat: unknown }>>())
    .filter(({ balanceSat }) => String(balanceSat) !== '0').map(({ address, balanceSat }) => [address, Number(String(balanceSat)) / COIN])),
});
const allOf = (blocks: Chain) => ({
  blocks: blocks.map(({ hash }) => hash), transactions: blocks.map(({ tx }) => tx[0].txid),
  balances: blocks.reduce<Record<string, number>>((sum, { tx }) => { const [to] = tx[0].vout[0].scriptPubKey.addresses; return { ...sum, [to]: (sum[to] ?? 0) + 100 }; }, {}),
});
const syncError = async () => (await SyncState.findOne({ key: 'main' }).lean<{ error?: string | null }>())?.error ?? null;

describe.skipIf(!baseUri)('the node changes to another chain in the middle of the work, with disposable MongoDB', () => {
  beforeAll(async () => {
    if (!baseUri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/deftrack_pose_test_[a-f0-9]+$/.test(baseUri)) {
      throw new Error('TEST_POSE_MONGO_URI must name an isolated localhost test database');
    }
    // Own database, so it cannot collide with other integration suites that may run at the same time.
    await mongoose.connect(`${baseUri}cs`, { serverSelectionTimeoutMS: 5000 });
    await Promise.all([Address.init(), Block.init(), Transaction.init(), SyncState.init()]);
  });
  beforeEach(async () => {
    vi.spyOn(realtimeService, 'publishNewBlock').mockImplementation(() => undefined);
    vi.spyOn(realtimeService, 'publishNewTx').mockImplementation(() => undefined);
    vi.spyOn(realtimeService, 'publishSyncStatus').mockImplementation(() => undefined);
    vi.spyOn(telegramService, 'notifyNewBlock').mockImplementation(() => undefined);
    vi.spyOn(dashboard, 'prewarmDashboardOverviewCache').mockResolvedValue(undefined);
    await Promise.all([Address.deleteMany({}), Block.deleteMany({}), Transaction.deleteMany({}), SyncState.deleteMany({})]);
    await SyncState.create({ key: 'main', lastSyncedHeight: -1, lastSyncedHash: '', addressIndexVersion: 3, satoshiDataVersion: 3 });
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  it('between two blocks of one run', async () => {
    const [before, after] = [chain(3, 'a', 1), chain(3, 'b', 1)];
    const daemon = node(before);
    const read = Block.findOneAndUpdate.bind(Block);
    // The node changes right after block 2 of the old chain is stored; the run goes on with block 3.
    vi.spyOn(Block, 'findOneAndUpdate').mockImplementation(((...args: Parameters<typeof read>) => {
      if ((args[1] as { height?: number })?.height === 2) daemon.switchTo(after);
      return read(...args);
    }) as never);
    for (let run = 0; run < 3; run += 1) await syncService.sync();
    expect({ ...(await stored()), error: await syncError() }).toEqual({ ...allOf(after), error: null });
  });

  it('after a block that was only half written', async () => {
    const [before, after] = [chain(2, 'a', 1), chain(3, 'b', 1)];
    const daemon = node(before);
    const write = Block.findOneAndUpdate.bind(Block);
    let failed = false;
    vi.spyOn(Block, 'findOneAndUpdate').mockImplementation(((...args: Parameters<typeof write>) => {
      if (!failed && (args[1] as { height?: number })?.height === 2) { failed = true; throw new Error('the database went away'); }
      return write(...args);
    }) as never);
    await syncService.sync();
    expect(failed).toBe(true);
    daemon.switchTo(after);
    for (let run = 0; run < 3; run += 1) await syncService.sync();
    expect({ ...(await stored()), error: await syncError() }).toEqual({ ...allOf(after), error: null });
  });

  it('before the height that was reached is saved', async () => {
    const [before, after] = [chain(3, 'a', 1), chain(4, 'b', 1)];
    const daemon = node(before);
    await syncService.sync();
    // As after a crash: blocks 2 and 3 are stored, and the saved height is still that of block 1.
    await SyncState.updateOne({ key: 'main' }, { lastSyncedHeight: 1, lastSyncedHash: hashOf(1, 'a') });
    daemon.switchTo(after);
    for (let run = 0; run < 3; run += 1) await syncService.sync();
    expect({ ...(await stored()), error: await syncError() }).toEqual({ ...allOf(after), error: null });
  });

  it('and the rollback stopped before it deleted the blocks', async () => {
    const [before, after] = [chain(3, 'a', 1), chain(4, 'b', 1)];
    const daemon = node(before);
    await syncService.sync();
    // A rollback deletes the transactions first. Then its connection went away, and the index was built again.
    await Transaction.deleteMany({ blockheight: { $gt: 1 } });
    await Address.deleteMany({ address: OLD });
    await SyncState.updateOne({ key: 'main' }, { lastSyncedHeight: 1, lastSyncedHash: hashOf(1, 'a') });
    daemon.switchTo(after);
    for (let run = 0; run < 2; run += 1) await syncService.sync();
    expect({ ...(await stored()), error: await syncError() }).toEqual({ ...allOf(after), error: null });
  });

  it('twice in one run', async () => {
    const [first, second, third] = [chain(3, 'a', 1), chain(3, 'b', 1), chain(4, 'a', 1)];
    const daemon = node(first);
    const write = Block.findOneAndUpdate.bind(Block);
    const next = [second, third];
    vi.spyOn(Block, 'findOneAndUpdate').mockImplementation(((...args: Parameters<typeof write>) => {
      if ((args[1] as { height?: number })?.height === 2 && next.length > 0) daemon.switchTo(next.shift()!);
      return write(...args);
    }) as never);
    for (let run = 0; run < 2; run += 1) await syncService.sync();
    expect({ ...(await stored()), error: await syncError() }).toEqual({ ...allOf(third), error: null });
  });

  it('but never deletes more than the configured depth, nor the blocks above a gap', async () => {
    const [before, after] = [chain(6, 'a', 1), chain(7, 'b', 1)];
    const daemon = node(before);
    await syncService.sync();
    const all = await stored();
    const depth = config.sync.reorgMaxDepth;
    config.sync.reorgMaxDepth = 3;
    try {
      // The saved height is far behind, and five stored blocks above it are of the old chain.
      await SyncState.updateOne({ key: 'main' }, { lastSyncedHeight: 1, lastSyncedHash: hashOf(1, 'a') });
      daemon.switchTo(after);
      await syncService.sync();
      expect(await stored()).toEqual(all);
      expect(await syncError()).toContain('Manual intervention required');
    } finally {
      config.sync.reorgMaxDepth = depth;
    }

    // The same chain with block 3 missing: it is read again, and nothing else is touched.
    daemon.switchTo(before);
    await Block.deleteOne({ height: 3 });
    await SyncState.updateOne({ key: 'main' }, { lastSyncedHeight: 2, lastSyncedHash: hashOf(2, 'a'), error: null });
    const deleted = vi.spyOn(Block, 'deleteMany');
    await syncService.sync();
    expect(deleted).not.toHaveBeenCalled();
    expect({ ...(await stored()), error: await syncError() }).toEqual({ ...all, error: null });
  });

  it('counts what is stored above the saved height into that depth', async () => {
    const [before, after] = [chain(8, 'a', 3), chain(9, 'b', 3)];
    const daemon = node(before);
    await syncService.sync();
    const all = await stored();
    // The saved height is behind; the node changes while the run passes over the blocks it already has.
    await SyncState.updateOne({ key: 'main' }, { lastSyncedHeight: 1, lastSyncedHash: hashOf(1, 'a') });
    const count = vi.spyOn(rpcService, 'getBlockHash');
    const ask = count.getMockImplementation()!;
    count.mockImplementation(async (height: number) => { if (height === 5) daemon.switchTo(after); return ask(height); });
    const depth = config.sync.reorgMaxDepth;
    try {
      // Block 5 of the new chain stands on another block 4: the last common one is 3, and five are stored above it.
      config.sync.reorgMaxDepth = 4;
      await syncService.sync();
      expect(await stored()).toEqual(all);
      expect(await syncError()).toContain('Manual intervention required');
      config.sync.reorgMaxDepth = 5;
      daemon.switchTo(before);
      await SyncState.updateOne({ key: 'main' }, { lastSyncedHeight: 1, lastSyncedHash: hashOf(1, 'a') });
      await syncService.sync();
      expect({ ...(await stored()), error: await syncError() }).toEqual({ ...allOf(after), error: null });
    } finally {
      config.sync.reorgMaxDepth = depth;
    }
  });

  it('to a chain of fewer blocks', async () => {
    const [before, after] = [chain(5, 'a', 1), chain(3, 'b', 1)];
    const daemon = node(before);
    const write = Block.findOneAndUpdate.bind(Block);
    vi.spyOn(Block, 'findOneAndUpdate').mockImplementation(((...args: Parameters<typeof write>) => {
      if ((args[1] as { height?: number })?.height === 2 && (args[0] as { hash?: string }).hash === hashOf(2, 'a')) daemon.switchTo(after);
      return write(...args);
    }) as never);
    await syncService.sync();
    expect({ ...(await stored()), error: await syncError() }).toEqual({ ...allOf(after), error: null });
  });

  it('a spent transaction that the node cannot give for a moment holds the block back, one it does not have does not', async () => {
    const blocks = chain(2, 'a', 0);
    const spent = 'f'.repeat(64);
    const spending = {
      txid: 'e'.repeat(64), version: 3, size: 200, locktime: 0, vin: [{ txid: spent, vout: 0, sequence: 0 }],
      vout: [{ value: 39, valueSat: 39 * COIN, n: 0, scriptPubKey: { asm: '', hex: '76a9', type: 'pubkeyhash', addresses: [NEW] } }],
    };
    (blocks[2].tx as unknown[]).push(spending);
    node(blocks);
    let answer: () => unknown = () => { throw new Error('RPC getrawtransaction: connect ECONNREFUSED'); };
    vi.spyOn(rpcService, 'getRawTransaction').mockImplementation(async () => answer());

    await syncService.sync();
    expect(await syncError()).toContain('ECONNREFUSED');
    expect((await stored()).blocks).toHaveLength(2);
    answer = () => { throw new Error('RPC getrawtransaction: No such mempool transaction. Blockchain transactions are still in the process of being indexed.'); };
    await syncService.sync();
    expect((await stored()).blocks).toHaveLength(2);

    answer = () => ({ txid: spent, vin: [], vout: [{ value: 40, valueSat: 40 * COIN, n: 0, scriptPubKey: { asm: '', hex: '76a9', type: 'pubkeyhash', addresses: [START] } }] });
    await syncService.sync();
    expect(await syncError()).toBeNull();
    expect((await stored()).balances).toEqual({ [START]: 60, [OLD]: 200, [NEW]: 39 });

    // The node's final word: the block is stored, without a change of balance from this transaction.
    await Promise.all([Address.deleteMany({}), Block.deleteMany({}), Transaction.deleteMany({})]);
    await SyncState.updateOne({ key: 'main' }, { lastSyncedHeight: -1, lastSyncedHash: '' });
    answer = () => { throw new Error('RPC getrawtransaction: No such mempool or blockchain transaction. Use gettransaction for wallet transactions.'); };
    await syncService.sync();
    expect(await syncError()).toBeNull();
    expect((await stored()).balances).toEqual({ [START]: 100, [OLD]: 200 });
  });
});
