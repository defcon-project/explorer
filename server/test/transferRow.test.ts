import { describe, expect, it } from 'vitest';
import { otherOutputsText, transferRowTitle } from '../../client/src/components/dashboard/transferRowModel';

// The small line and the title of a transfer's row on the home page.

const COIN = 100_000_000n;
const split = (shownSat: bigint, othersSat: bigint, otherCount: number) => ({ shownSat, othersSat, otherCount });

describe('the line under a transfer\'s amount', () => {
  it('says how much the other output is, to the cent', () => {
    // The live transaction a2dba44f…cfe5e3: 1,000,000 DFCN and 110,726.63999696 DFCN.
    expect(otherOutputsText(split(1_000_000n * COIN, 11_072_663_999_696n, 1))).toBe('+110,726.64 in 1 other output');
  });

  it('counts several other outputs', () => {
    expect(otherOutputsText(split(1_000_000n * COIN, 2_110_726n * COIN, 3))).toBe('+2,110,726 in 3 other outputs');
  });

  it('rounds half a cent up and keeps a whole cent as it is', () => {
    expect(otherOutputsText(split(COIN, 12_500_000n, 1))).toBe('+0.13 in 1 other output');
    expect(otherOutputsText(split(COIN, 12_499_999n, 1))).toBe('+0.12 in 1 other output');
    expect(otherOutputsText(split(COIN, 28_972_000_000n, 1))).toBe('+289.72 in 1 other output');
  });

  it('gives an amount under a cent exactly, never as zero', () => {
    expect(otherOutputsText(split(COIN, 300n, 1))).toBe('+0.000003 in 1 other output');
    expect(otherOutputsText(split(COIN, 999_999n, 2))).toBe('+0.00999999 in 2 other outputs');
  });

  it('keeps amounts a floating-point number cannot hold', () => {
    expect(otherOutputsText(split(COIN, 1_099_999_999_999_999_999n, 1))).toBe('+11,000,000,000 in 1 other output');
    expect(otherOutputsText(split(COIN, 1_099_999_999_912_345_678n, 1))).toBe('+10,999,999,999.12 in 1 other output');
  });

  it('is absent when the transaction has one output worth something', () => {
    expect(otherOutputsText(split(40n * COIN, 0n, 0))).toBeNull();
  });
});

describe('the title of a transfer\'s row', () => {
  it('gives the exact amounts and says why the row does not show their sum', () => {
    expect(transferRowTitle(split(1_000_000n * COIN, 11_072_663_999_696n, 1))).toBe(
      'Amount shown: 1,000,000 DFCN. 1 other output: 110,726.63999696 DFCN. All outputs: 1,110,726.63999696 DFCN. ' +
        'The chain does not mark change. An output with clearly more decimals than the others is taken for it.'
    );
    expect(transferRowTitle(split(900n, 1000n, 3))).toContain('3 other outputs: 0.00001 DFCN. All outputs: 0.000019 DFCN.');
  });

  it('is absent when the row already shows the only output', () => {
    expect(transferRowTitle(split(40n * COIN, 0n, 0))).toBeNull();
  });
});
