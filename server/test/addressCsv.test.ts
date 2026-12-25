import { describe, expect, it } from 'vitest';
import { addressCsvRow } from '../src/services/addressCsv.service';
import { csvCoins, csvText } from '../src/utils/csv';

const ME = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const OTHER = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const TXID = 'ab'.repeat(32);

const put = (address: string, valueSat?: string) => ({ address, valueSat });
const pay = (valueSat: string | undefined, ...addresses: string[]) => ({ valueSat, scriptPubKey: { hex: '76a9', addresses } });
const EMPTY = { valueSat: '0', scriptPubKey: { hex: '', addresses: [] } };
const row = (tx: Record<string, unknown>) => addressCsvRow({ txid: TXID, blockheight: 193_000, blocktime: Date.parse('2026-12-24T12:00:00Z') / 1000, isCoinbase: false, ...tx }, ME);

describe('a line of the CSV file of an address', () => {
  it('names the time, the block and the transaction, and what it did to the address', () => {
    expect(row({ vin: [put(OTHER, '900')], vout: [pay('700', ME), pay('190', OTHER)] }))
      .toBe(`2026-12-24T12:00:00.000Z,193000,${TXID},received,0.00000700,0.00000000,0.00000700`);
    expect(row({ vin: [put(ME, '90000000000')], vout: [pay('25000000000', OTHER), pay('64999990000', ME)] }))
      .toBe(`2026-12-24T12:00:00.000Z,193000,${TXID},sent,649.99990000,900.00000000,-250.00010000`);
  });

  it('gives a stake what it earned, and a block reward what it paid', () => {
    expect(row({ vin: [put(ME, '2500000000000')], vout: [EMPTY, pay('2550000000000', ME)] })).toContain(',stake,25500.00000000,25000.00000000,500.00000000');
    expect(row({ isCoinbase: true, vin: [{ coinbase: '03aa' }], vout: [EMPTY, pay('500000000000', ME)] })).toContain(',reward,5000.00000000,0.00000000,5000.00000000');
  });

  it('adds up several inputs and outputs of the address, and counts a shared output in full', () => {
    expect(row({ vin: [put(ME, '100'), put(OTHER, '900'), put(ME, '50')], vout: [pay('300', ME), pay('400', OTHER, ME), pay('340', OTHER)] }))
      .toContain(',received,0.00000700,0.00000150,0.00000550');
  });

  it('keeps every digit of an amount too large for a floating-point number', () => {
    expect(row({ vin: [put(OTHER, '9007199254740995')], vout: [pay('9007199254740993', ME)] })).toContain(',received,90071992.54740993,0.00000000,90071992.54740993');
  });

  it('leaves the cells of an unknown amount empty, and the difference with them', () => {
    expect(row({ vin: [put(ME, undefined)], vout: [pay('700', ME)] })).toMatch(/,0\.00000700,,$/);
    expect(row({ vin: [put(ME, '900')], vout: [pay(undefined, ME), pay('100', OTHER)] })).toMatch(/,,0\.00000900,$/);
    // An unknown amount of somebody else takes nothing away.
    expect(row({ vin: [put(OTHER, undefined)], vout: [pay('700', ME)] })).toMatch(/,0\.00000700,0\.00000000,0\.00000700$/);
  });

  it('reads damaged parts as nothing of the address, without failing', () => {
    expect(row({ vin: [null], vout: [null, { valueSat: '5', scriptPubKey: null }] })).toMatch(/,0\.00000000,0\.00000000,0\.00000000$/);
    expect(row({ vin: null, vout: null })).toMatch(/,0\.00000000,0\.00000000,0\.00000000$/);
  });
});

describe('cells of a CSV file', () => {
  it('keeps a spreadsheet from running a text that starts like a formula', () => {
    expect(['=1+1', '+1', '-1', '@sum', '\tx', 'a=1'].map(csvText)).toEqual(["'=1+1", "'+1", "'-1", "'@sum", "'\tx", 'a=1']);
    expect(csvText('=A1,"B"')).toBe('"\'=A1,""B"""');
    expect(csvText('two\r\nlines')).toBe('"two\r\nlines"');
  });

  it('writes satoshis as coins with eight decimals', () => {
    expect([0n, 1n, -1n, 100_000_000n, -123_456_789_012n].map(csvCoins)).toEqual(['0.00000000', '0.00000001', '-0.00000001', '1.00000000', '-1234.56789012']);
    expect(csvCoins(null)).toBe('');
  });
});
