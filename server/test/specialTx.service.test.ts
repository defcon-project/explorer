import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { rpcService } from '../src/services/rpc.service';
import { forgetSpecialTxForTests, readMissingSpecialTx } from '../src/services/specialTx.service';
import { hex64, revoke } from './fixtures/specialTxs';

const BLOCK = hex64('block');
const OLD = { txid: revoke().txid, blockhash: BLOCK, version: 3 };
const MEANING = { txType: 4, special: expect.objectContaining({ kind: 'revoke' }) };

describe('special transactions that were indexed before their type was stored', () => {
  let node: MockInstance<typeof rpcService.getRawTransaction>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T00:00:00Z'));
    forgetSpecialTxForTests();
    node = vi.spyOn(rpcService, 'getRawTransaction').mockResolvedValue(revoke());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('are asked from the node once, by their block, however often they are opened', async () => {
    const together = await Promise.all([readMissingSpecialTx(OLD), readMissingSpecialTx(OLD)]);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    const nextDay = await readMissingSpecialTx(OLD);

    expect([...together, nextDay]).toEqual([MEANING, MEANING, MEANING]);
    expect(node).toHaveBeenCalledTimes(1);
    expect(node).toHaveBeenCalledWith(OLD.txid, true, BLOCK);
  });

  it.each([
    ['its type is stored', { ...OLD, txType: 6 }],
    ['its type is stored as an ordinary one', { ...OLD, txType: 0 }],
    ['its version cannot carry a type', { ...OLD, version: 2 }],
    ['its version is not known', { ...OLD, version: undefined }],
    ['its block is not known', { ...OLD, blockhash: undefined }],
  ])('the node is not asked when %s', async (_name, tx) => {
    expect(await readMissingSpecialTx(tx)).toEqual({});
    expect(node).not.toHaveBeenCalled();
  });

  it('an answer without a payload is kept too: the node will not say more later', async () => {
    node.mockResolvedValue({ txid: OLD.txid, version: 3, type: 0 });
    expect(await readMissingSpecialTx(OLD)).toEqual({ txType: 0 });
    expect(await readMissingSpecialTx(OLD)).toEqual({ txType: 0 });
    expect(node).toHaveBeenCalledTimes(1);
  });

  it('a failed read says nothing, and is tried again only a minute later', async () => {
    node.mockRejectedValue(new Error('RPC getrawtransaction: socket hang up'));
    expect(await readMissingSpecialTx(OLD)).toEqual({});
    await vi.advanceTimersByTimeAsync(59_000);
    expect(await readMissingSpecialTx(OLD)).toEqual({});
    expect(node).toHaveBeenCalledTimes(1);

    node.mockResolvedValue(revoke());
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await readMissingSpecialTx(OLD)).toEqual(MEANING);
  });

  it('an answer that does not name the type is asked for again, like a failed read', async () => {
    node.mockResolvedValue({ txid: OLD.txid, version: 3 });
    expect(await readMissingSpecialTx(OLD)).toEqual({});
    node.mockResolvedValue(revoke());
    expect(await readMissingSpecialTx(OLD)).toEqual({});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await readMissingSpecialTx(OLD)).toEqual(MEANING);
    expect(node).toHaveBeenCalledTimes(2);
  });

  it('a page waits two seconds for a slow node, and the late answer is there for the next one', async () => {
    let answer = (_tx: unknown) => {};
    node.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const first = readMissingSpecialTx(OLD);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await first).toEqual({});

    answer(revoke());
    await vi.advanceTimersByTimeAsync(0);
    expect(await readMissingSpecialTx(OLD)).toEqual(MEANING);
    expect(node).toHaveBeenCalledTimes(1);
  });

  it('no more than four are read at a time', async () => {
    node.mockReturnValue(new Promise(() => {}));
    const pages = Array.from({ length: 10 }, (_, index) => readMissingSpecialTx({ ...OLD, txid: hex64(`old-${index}`) }));
    await vi.advanceTimersByTimeAsync(2_000);

    expect(await Promise.all(pages)).toEqual(Array.from({ length: 10 }, () => ({})));
    expect(node).toHaveBeenCalledTimes(4);
  });

  it('the answers do not pile up without end', async () => {
    node.mockImplementation(async (txid) => ({ ...revoke(), txid }));
    for (let index = 0; index <= 2_000; index += 1) await readMissingSpecialTx({ ...OLD, txid: hex64(`old-${index}`) });
    node.mockClear();
    await readMissingSpecialTx({ ...OLD, txid: hex64('old-2000') });
    expect(node).not.toHaveBeenCalled();
    await readMissingSpecialTx({ ...OLD, txid: hex64('old-0') });
    expect(node).toHaveBeenCalledTimes(1);
  });
});
