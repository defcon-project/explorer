import { describe, expect, it } from 'vitest';
import { splitOutputs } from '../../client/src/components/flow/flowModel';
import type { TxView } from '../../client/src/types/api';

// What a home-page row shows for a transfer: the payment, and what the other outputs add up to. The
// chain does not mark change, and a wallet usually sends it to a new address. Its decimals give it away.

const SENDER = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const RECEIVER = 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf';
const CHANGE = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';

const out = (valueSat: string | undefined, address?: string, value?: number) => ({
  ...(valueSat != null ? { valueSat } : {}),
  ...(value != null ? { value } : {}),
  scriptPubKey: { type: address ? 'pubkeyhash' : 'nulldata', addresses: address ? [address] : [] },
});
const tx = (vout: unknown): TxView => ({ txid: 'a'.repeat(64), isCoinbase: false, vin: [{ address: SENDER }], vout }) as unknown as TxView;

describe('the amount of a transfer and the rest', () => {
  it('a payment with change to a new address: the larger output, and the smaller one as the rest', () => {
    // The live transaction a2dba44f…cfe5e3 (block 191,663): 1,000,000 DFCN paid, 110,726.63999696 change.
    expect(splitOutputs(tx([out('11072663999696', CHANGE), out('100000000000000', RECEIVER)]))).toEqual({
      shownSat: 100_000_000_000_000n,
      othersSat: 11_072_663_999_696n,
      otherCount: 1,
    });
  });

  it('shows the payment and not the change when the change is the larger one', () => {
    // Live transactions: e8df5150…b77d98 (1 DFCN to the burn address), and payments of 289.72, 100 and 0.0004 DFCN.
    for (const [paid, change] of [['100000000', '1099999899999777'], ['28972000000', '249999999999583'], ['10000000000', '1281832830642841'], ['40000', '47078209100']]) {
      const expected = { shownSat: BigInt(paid), othersSat: BigInt(change), otherCount: 1 };
      expect(splitOutputs(tx([out(paid, RECEIVER), out(change, CHANGE)]))).toEqual(expected);
      expect(splitOutputs(tx([out(change, CHANGE), out(paid, RECEIVER)]))).toEqual(expected);
    }
    // Several payments and one change: the largest payment.
    expect(splitOutputs(tx([out('10000000000', RECEIVER), out('16189661896929', CHANGE), out('1000010000000', RECEIVER)])))
      .toEqual({ shownSat: 1_000_010_000_000n, othersSat: 16_199_661_896_929n, otherCount: 2 });
  });

  it('shows the largest part of a transaction that prepares a mixing, not what is left over', () => {
    const parts = [...Array.from({ length: 9 }, () => out('1000010000000', SENDER)), out('10000100000', SENDER), out('27079570795344', SENDER)];
    expect(splitOutputs(tx(parts))).toMatchObject({ shownSat: 1_000_010_000_000n, otherCount: 10 });
  });

  it('shows the largest when none has clearly more decimals than all the others', () => {
    // Live: 12,818,428.30643066 and 164,279.99994205. Then one decimal of difference, and two outputs with as many.
    expect(splitOutputs(tx([out('1281842830643066', RECEIVER), out('16427999994205', CHANGE)]))?.shownSat).toBe(1_281_842_830_643_066n);
    expect(splitOutputs(tx([out('5990000000', RECEIVER), out('4000000000', CHANGE)]))?.shownSat).toBe(5_990_000_000n);
    expect(splitOutputs(tx([out('100000000', RECEIVER), out('900000003', CHANGE), out('900000001', CHANGE)]))?.shownSat).toBe(900_000_003n);
    // Whole amounts, however large, are as round as each other.
    expect(splitOutputs(tx([out('100000000', RECEIVER), out('100000000000000', CHANGE)]))?.shownSat).toBe(100_000_000_000_000n);
  });

  it('does not depend on the order of the outputs', () => {
    expect(splitOutputs(tx([out('100000000000000', RECEIVER), out('11072663999696', CHANGE)]))).toEqual({
      shownSat: 100_000_000_000_000n,
      othersSat: 11_072_663_999_696n,
      otherCount: 1,
    });
  });

  it('a single output is the whole amount, with nothing else', () => {
    expect(splitOutputs(tx([out('4000000000', RECEIVER)]))).toEqual({ shownSat: 4_000_000_000n, othersSat: 0n, otherCount: 0 });
  });

  it('adds up every other output and counts them', () => {
    expect(splitOutputs(tx([out('300', RECEIVER), out('900', RECEIVER), out('500', CHANGE), out('200', SENDER)]))).toEqual({
      shownSat: 900n,
      othersSat: 1000n,
      otherCount: 3,
    });
  });

  it('two equal outputs: one is shown, the other is the rest', () => {
    expect(splitOutputs(tx([out('700', RECEIVER), out('700', CHANGE)]))).toEqual({ shownSat: 700n, othersSat: 700n, otherCount: 1 });
  });

  it('leaves out outputs worth nothing, such as a note', () => {
    expect(splitOutputs(tx([out('0'), out('4000000000', RECEIVER)]))).toEqual({ shownSat: 4_000_000_000n, othersSat: 0n, otherCount: 0 });
  });

  it('keeps amounts a floating-point number cannot hold', () => {
    // 10,999,999,999.99999999 and 0.00000001 DFCN: the sum of the two has 19 digits.
    expect(splitOutputs(tx([out('1099999999999999999', RECEIVER), out('1', CHANGE)]))).toEqual({
      shownSat: 1_099_999_999_999_999_999n,
      othersSat: 1n,
      otherCount: 1,
    });
  });

  it('reads the coin amount when the exact string is missing, as an older server sends it', () => {
    expect(splitOutputs(tx([out(undefined, RECEIVER, 40), out(undefined, SENDER, 59.9)]))).toEqual({
      shownSat: 5_990_000_000n,
      othersSat: 4_000_000_000n,
      otherCount: 1,
    });
  });

  it('gives nothing when an output has no known amount: a part of an unknown whole would mislead', () => {
    expect(splitOutputs(tx([out('100000000000000', RECEIVER), out(undefined, CHANGE)]))).toBeNull();
    expect(splitOutputs(tx([out('100000000000000', RECEIVER), null]))).toBeNull();
  });

  it('gives nothing without outputs, or when none is worth anything', () => {
    expect(splitOutputs(tx([]))).toBeNull();
    expect(splitOutputs(tx(undefined))).toBeNull();
    expect(splitOutputs(tx([out('0'), out('0', RECEIVER)]))).toBeNull();
  });
});
