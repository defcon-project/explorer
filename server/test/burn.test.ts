import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BURN, checkAddress } from '@defcon/shared';
import { burnedBy, PendingBurns } from '../src/services/burn.service';
import { rpcService } from '../src/services/rpc.service';
import { base58CheckEncode } from '../src/utils/addressEncoding';

const id = (n: number) => n.toString(16).padStart(64, '0');

describe('the burn address', () => {
  it('is the hash of the burn script, which begins with OP_RETURN and holds one text', () => {
    const script = Buffer.from(BURN.SCRIPT, 'hex');
    expect([script[0], script[1], script.subarray(2).toString()]).toEqual([0x6a, script.length - 2, 'DFCN-BURN-V1']);
    const hash = crypto.createHash('ripemd160').update(crypto.createHash('sha256').update(script).digest()).digest();
    expect(base58CheckEncode(Buffer.concat([Buffer.from([22]), hash]))).toBe(BURN.ADDRESS);
    expect(`a914${hash.toString('hex')}87`).toBe(BURN.ADDRESS_SCRIPT);
    expect(checkAddress(BURN.ADDRESS)).toEqual({ kind: 'p2sh' });
  });
});

describe('what a transaction burned', () => {
  const out = (hex: string | undefined, sat: bigint | null) => ({ sat, scriptPubKey: { hex } });
  const of = (...outs: Array<ReturnType<typeof out>>) => burnedBy(outs, (output) => output.sat);

  it('is told by the whole script and the amount', () => {
    expect(of(out(BURN.ADDRESS_SCRIPT, 5n), out(BURN.SCRIPT, 7n), out('76a914', 100n))).toEqual({ toAddressSat: 5n, directSat: 7n });
    expect(of(out(BURN.SCRIPT, 0n))).toBeNull();
    expect(of(out(BURN.ADDRESS_SCRIPT, null))).toBeNull();
    expect(of(out(`${BURN.SCRIPT}00`, 7n), out(BURN.SCRIPT.slice(0, -2), 7n), out('', 7n), out(undefined, 7n))).toBeNull();
    expect(burnedBy(undefined, () => 1n)).toBeNull();
  });
});

describe('the burns that wait in the mempool', () => {
  const raw = (hex: string, valueSat: unknown) => ({ vout: [{ value: 1, valueSat, scriptPubKey: { hex } }] });
  let now = 1_000_000;
  let mempool: string[] = [];
  let node: Record<string, unknown> = {};
  const asked: string[][] = [];

  beforeEach(() => {
    now = 1_000_000;
    asked.length = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.spyOn(rpcService, 'getRawMemPool').mockImplementation(async () => mempool);
    vi.spyOn(rpcService, 'getRawTransactionMulti').mockImplementation(async (txids) => {
      asked.push(txids);
      return Object.fromEntries(txids.map((txid) => [txid, node[txid] ?? 'None']));
    });
  });

  it('are found among the others, each transaction read once while it waits', async () => {
    mempool = [id(1), id(2), id(3)];
    node = { [id(1)]: raw('76a914', 5), [id(2)]: raw(BURN.ADDRESS_SCRIPT, 100_000_000), [id(3)]: raw(BURN.SCRIPT, '9007199254740993') };
    const pending = new PendingBurns();
    const found = [
      { txid: id(2), amountSat: '100000000', toAddressSat: '100000000', directSat: '0' },
      { txid: id(3), amountSat: '9007199254740993', toAddressSat: '0', directSat: '9007199254740993' },
    ];
    expect(await Promise.all([pending.read(), pending.read()])).toEqual([found, found]);
    expect(asked).toEqual([[id(1), id(2), id(3)]]);

    // One was mined, one came: only the new one is read.
    now += 5_000;
    mempool = [id(1), id(3), id(4)];
    node[id(4)] = raw('76a914', 5);
    expect(await pending.read()).toEqual([found[1]]);
    expect(asked.slice(1)).toEqual([[id(4)]]);
  });

  it('are asked for by the hundred, and one that has just left is asked for again', async () => {
    mempool = Array.from({ length: 230 }, (_, n) => id(n));
    node = Object.fromEntries(mempool.slice(1).map((txid) => [txid, raw('76a914', 5)]));
    const pending = new PendingBurns();
    expect(await pending.read()).toEqual([]);
    expect(asked.map((txids) => txids.length)).toEqual([100, 100, 30]);
    now += 5_000;
    node[id(0)] = raw(BURN.ADDRESS_SCRIPT, 3);
    expect((await pending.read())?.map(({ txid }) => txid)).toEqual([id(0)]);
    expect(asked.at(-1)).toEqual([id(0)]);
  });

  it('are unknown, not none, until a long mempool is looked through', async () => {
    mempool = Array.from({ length: 1_001 }, (_, n) => id(n));
    node = Object.fromEntries(mempool.map((txid) => [txid, raw('76a914', 5)]));
    node[id(1_000)] = raw(BURN.ADDRESS_SCRIPT, 3);
    const pending = new PendingBurns();
    expect(await pending.read()).toBeNull();
    now += 5_000;
    expect(await pending.read()).toBeNull();
    now += 5_000;
    expect((await pending.read())?.map(({ txid }) => txid)).toEqual([id(1_000)]);
    expect(asked.flat()).toHaveLength(1_001);
  });

  it('are unknown, not none, while the node does not answer', async () => {
    const pending = new PendingBurns();
    vi.spyOn(rpcService, 'getRawMemPool').mockRejectedValueOnce(new Error('no node'));
    expect(await pending.read()).toBeNull();
    now += 5_000;
    mempool = [];
    expect(await pending.read()).toEqual([]);
  });
});
