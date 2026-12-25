import { describe, expect, it } from 'vitest';
import type { TxView } from '../../client/src/types/api';
import { buildInputEntries, buildOutputEntries, classifyTransaction } from '../../client/src/components/flow/flowModel';

const ME = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const OTHER = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const input = (valueSat: string | undefined, address = ME) => ({ address, valueSat });
const output = (valueSat: string | undefined, ...addresses: string[]) => ({ valueSat, scriptPubKey: { type: 'pubkeyhash', addresses } });
const transfer = (vin: unknown[], vout: unknown[]) => ({ isCoinbase: false, vin, vout }) as unknown as TxView;
const sat = (value: string | number) => BigInt(value);

describe('what a transfer did to an address, in satoshis', () => {
  it.each(['1', '10', '11'])('%s satoshi in is received, the same amount out is sent', (amount) => {
    expect(classifyTransaction(transfer([input('5000', OTHER)], [output(amount, ME)]), ME))
      .toMatchObject({ label: 'Received', receivedSat: sat(amount), sentSat: sat(0), netSat: sat(amount) });
    expect(classifyTransaction(transfer([input('5000')], [output(String(5000 - Number(amount)), ME), output(amount, OTHER)]), ME))
      .toMatchObject({ label: 'Sent', netSat: -sat(amount) });
  });

  it('keeps every digit of an amount too large for a floating-point number', () => {
    // 2^53 + 1 in, 2^53 back: a floating-point number takes the two for the same.
    const spent = transfer([input('9007199254740993')], [output('9007199254740992', ME)]);
    expect(classifyTransaction(spent, ME)).toMatchObject({ label: 'Self', netSat: -sat(1) });
  });

  it('says transfer when exactly as much came back as was put in beside another payer', () => {
    const tx = transfer([input('700'), input('500', OTHER)], [output('700', ME), output('500', OTHER)]);
    expect(classifyTransaction(tx, ME)).toMatchObject({ label: 'Transfer', tone: 'neutral', netSat: sat(0) });
  });

  it('has no net amount when one of the amounts of the address is missing, and does not guess a direction', () => {
    for (const tx of [
      transfer([input(undefined)], [output('700', ME)]),
      transfer([input('900')], [output(undefined, ME), output('100', OTHER)]),
    ]) {
      expect(classifyTransaction(tx, ME)).toMatchObject({ label: 'Transfer', tone: 'neutral', netSat: null });
    }
    // Somebody else's missing amount takes nothing away from what this address got.
    expect(classifyTransaction(transfer([input(undefined, OTHER)], [output('700', ME), output(undefined, OTHER)]), ME))
      .toMatchObject({ label: 'Received', netSat: sat(700) });
  });

  it('reads the coin amount when the satoshis are not given', () => {
    const tx = { isCoinbase: false, vin: [{ address: OTHER, value: 1 }], vout: [{ value: 0.00000007, scriptPubKey: { addresses: [ME] } }] };
    expect(classifyTransaction(tx as unknown as TxView, ME)).toMatchObject({ label: 'Received', netSat: sat(7) });
  });
});

describe('a masternode\'s own transaction', () => {
  const special = (txType: number | undefined, vin: unknown[], vout: unknown[]) =>
    ({ isCoinbase: false, version: 3, txType, vin, vout }) as unknown as TxView;

  it.each([
    [1, 'MN registration'],
    [2, 'MN update'],
    [3, 'MN update'],
    [4, 'MN revocation'],
  ])('of type %i goes by its name in the lists, and stays among the transfers', (txType, label) => {
    // Its fee was paid from the address, and the rest came back.
    const update = special(txType, [input('5000')], [output('4000', ME)]);
    expect(classifyTransaction(update, ME)).toMatchObject({ kind: 'transfer', label, tone: 'neutral', netSat: -sat(1000) });
    expect(classifyTransaction(update)).toMatchObject({ kind: 'transfer', label, tone: 'neutral' });
    // Also when it paid somebody else, and when the amount it spent is not known.
    expect(classifyTransaction(special(txType, [input('5000')], [output('4000', OTHER)]), ME)).toMatchObject({ label, netSat: -sat(5000) });
    expect(classifyTransaction(special(txType, [input(undefined)], [output('4000', ME)]), ME)).toMatchObject({ label, netSat: null });
  });

  it('is a payment like any other to an address that only gets coins from it', () => {
    const registration = special(1, [input('5000', OTHER)], [output('4000', ME), output('900', OTHER)]);
    expect(classifyTransaction(registration, ME)).toMatchObject({ label: 'Received', netSat: sat(4000) });
    expect(classifyTransaction(registration, OTHER)).toMatchObject({ label: 'MN registration', netSat: -sat(4100) });
  });

  it('keeps its earlier label when its type is ordinary, has no name here, or was not stored', () => {
    for (const txType of [0, 8, undefined]) {
      const tx = special(txType, [input('5000')], [output('4000', ME)]);
      expect(classifyTransaction(tx, ME)).toMatchObject({ kind: 'transfer', label: 'Self' });
      expect(classifyTransaction(tx)).toMatchObject({ kind: 'transfer', label: 'Transfer' });
    }
  });
});

describe('a stake', () => {
  const opening = (scriptPubKey: Record<string, unknown>) =>
    transfer([input('5000')], [{ valueSat: '0', scriptPubKey }, output('5500', ME)]);

  it('opens with an empty script; one that is not empty is no stake marker, whatever its type is called', () => {
    expect(classifyTransaction(opening({ type: 'nonstandard', hex: '' }), ME).kind).toBe('stake');
    // Lists that do not carry the scripts: the type has to do.
    expect(classifyTransaction(opening({ type: 'nonstandard' }), ME).kind).toBe('stake');
    expect(classifyTransaction(opening({ type: 'nonstandard', hex: '51' }), ME).kind).toBe('transfer');
  });
});

describe('an output of several addresses', () => {
  const tx = transfer([input('900', OTHER)], [output('700', OTHER, ME), output('100', OTHER)]);

  it('counts in full for each of them, and says how many share it', () => {
    expect(classifyTransaction(tx, ME)).toMatchObject({ label: 'Received', netSat: sat(700), sharedBy: 2 });
    expect(classifyTransaction(tx, OTHER)).toMatchObject({ label: 'Sent', netSat: -sat(100), sharedBy: 2 });
  });

  it('is marked only where the address has a part in it', () => {
    const third = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
    const mixed = transfer([input('900', third)], [output('700', OTHER, ME), output('100', third)]);
    expect(classifyTransaction(mixed, third).sharedBy).toBe(0);
    // The same address named twice is one address.
    const twice = transfer([input('900')], [output('800', ME, ME)]);
    expect(classifyTransaction(twice, ME)).toMatchObject({ label: 'Self', netSat: -sat(100), sharedBy: 0 });
  });

  it('is received, not "Self", when others put in more than the fee', () => {
    // Everything goes to this address, but most of it was somebody else's.
    const joined = transfer([input('300'), input('700', OTHER)], [output('990', ME)]);
    expect(classifyTransaction(joined, ME)).toMatchObject({ label: 'Received', netSat: sat(690) });
    // Its own coins alone, or no more than it put in: "Self".
    expect(classifyTransaction(transfer([input('1000')], [output('990', ME)]), ME)).toMatchObject({ label: 'Self' });
    expect(classifyTransaction(transfer([input('990'), input('10', OTHER)], [output('990', ME)]), ME)).toMatchObject({ label: 'Self', netSat: 0n });
  });

  it('shows the address whose page it is on, not the first of the output', () => {
    const [shared, change] = buildOutputEntries(tx, ME);
    expect(shared).toMatchObject({ address: ME, isFocus: true, sharedBy: 2, amountSat: sat(700) });
    expect(change).toMatchObject({ address: OTHER, isFocus: false, sharedBy: 0, amountSat: sat(100) });
    expect(buildOutputEntries(tx)[0]).toMatchObject({ address: OTHER, isFocus: false, sharedBy: 2 });
    expect(buildInputEntries(transfer([input(undefined)], []), ME)[0]).toMatchObject({ address: ME, isFocus: true, amountSat: null });
  });
});
