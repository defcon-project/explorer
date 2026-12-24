import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { rpcService } from '../src/services/rpc.service';
import { normalizeSat } from '../src/services/sync/addressIndexing';
import type { RpcBlock, RpcTransaction } from '../src/types/rpc';
import { logger } from '../src/utils/logger';
import { rawAmounts, rawJson, startRawNode, type RawAnswer } from './fixtures/rawNode';

// A JavaScript number holds whole satoshis only up to 2^53 - 1, that is 90,071,992.54740991 DFCN, and
// one output may hold up to 500,000,000 DFCN (Core's MAX_MONEY). The node writes amounts as JSON
// numbers, so a larger one is exact only in the text of its answer. The node played here is a local
// HTTP server that sends that text; a mocked HTTP client would hide where the digits get lost.

/** 2^53 + 1 satoshis: the first whole amount that a JavaScript number cannot hold. */
const FIRST_LOST = 9_007_199_254_740_993n;
/** The largest amount an output may hold, less one satoshi so that its last digit is not even. */
const LARGEST = 50_000_000_000_000_000n - 1n;

describe('amounts in the answers of the node', () => {
  let node: Awaited<ReturnType<typeof startRawNode>>;
  let answer: RawAnswer;

  const output = (n: number, sat: bigint) => ({
    ...rawAmounts(sat), n, scriptPubKey: { asm: '', hex: '76', type: 'pubkeyhash', address: 'DQk5Nq4rM1Vd2mW8sYt3uJc7hXb6eZpA9L' },
  });
  const result = (value: unknown): RawAnswer => ({ body: rawJson({ result: value, error: null, id: 1 }) });
  const readSats = (tx: RpcTransaction) => tx.vout.map((vout) => normalizeSat(vout.valueSat, vout.value));

  beforeAll(async () => {
    node = await startRawNode(rpcService, () => answer);
  });
  beforeEach(() => {
    vi.spyOn(logger, 'error').mockImplementation(() => logger as never);
  });
  afterAll(() => node.close());

  it('reads every output of a block to the satoshi, however large it is', async () => {
    const amounts = [1n, 550_000_000_000n, FIRST_LOST - 2n, FIRST_LOST - 1n, FIRST_LOST, LARGEST];
    answer = result({ hash: 'b'.repeat(64), tx: [{ txid: 't'.repeat(64), vin: [], vout: amounts.map((sat, n) => output(n, sat)) }] });

    const block = (await rpcService.getBlock('b'.repeat(64))) as RpcBlock;

    expect(readSats(block.tx[0] as RpcTransaction)).toEqual(amounts);
  });

  it('reads the spent amount of an input to the satoshi, from a node that sends it', async () => {
    answer = result({ txid: 't'.repeat(64), vin: [{ txid: 'a'.repeat(64), vout: 0, sequence: 0, ...rawAmounts(FIRST_LOST) }], vout: [] });

    const tx = (await rpcService.getRawTransaction('t'.repeat(64))) as RpcTransaction;

    expect(normalizeSat(tx.vin[0].valueSat, tx.vin[0].value)).toBe(FIRST_LOST);
  });

  it('keeps an amount a JavaScript number holds exactly as a number, and changes nothing else in the answer', async () => {
    // The same characters inside a text are not an amount: a name that a peer chose, for example.
    const text = `{"valueSat":${FIRST_LOST},"valueSat": ${FIRST_LOST}}`;
    answer = {
      body: `{"result":{"valueSat":9007199254740991,"small":{ "valueSat" : 12 },"none":{"valueSat":null},"text":${JSON.stringify(text)},`
        + '"nonce":12345678901234567890,"difficulty":1.5e-7,"valueSatTotal":9007199254740993},"error":null,"id":1}',
    };

    await expect(rpcService.call('getinfo')).resolves.toEqual({
      valueSat: 9_007_199_254_740_991, small: { valueSat: 12 }, none: { valueSat: null }, text,
      nonce: Number('12345678901234567890'), difficulty: 1.5e-7, valueSatTotal: Number('9007199254740993'),
    });
  });

  it('still reports what the node says when it refuses a call', async () => {
    answer = { status: 500, body: '{"result":null,"error":{"code":-5,"message":"Block not found"},"id":1}' };

    await expect(rpcService.getBlock('c'.repeat(64))).rejects.toThrow('RPC getblock: Block not found');
  });

  it.each([
    ['a page instead of JSON', { status: 401, body: '<html>401 Unauthorized</html>' }, 'RPC getblock: Request failed with status code 401'],
    ['a cut-off answer', { body: `{"result":{"tx":[{"vout":[{"valueSat":${FIRST_LOST}` }, 'RPC getblock:'],
    ['an empty answer', { body: '' }, "RPC getblock: response missing 'result' field"],
  ])('fails on %s', async (_name, wrong, message) => {
    answer = wrong;

    await expect(rpcService.getBlock('c'.repeat(64))).rejects.toThrow(message);
  });
});
