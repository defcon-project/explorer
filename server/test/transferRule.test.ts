import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { isTransfer } from '../src/utils/transfers';
import { isTransferTx } from '../../client/src/components/flow/flowModel';
import type { TxView } from '../../client/src/types/api';

// What the home page lists under "Transfers". The server picks the list (isTransfer); the page sorts
// an older server's lists by the same rule (isTransferTx). Each case is given in both shapes: as
// MongoDB stores it, and as the overview carries it to the page.

const SENDER = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const RECEIVER = 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf';
const STAKER = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const PAYEE = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const COIN = 100_000_000n;

type Script = 'p2pkh' | 'marker' | 'note' | 'multisig';
type Out = { sat: bigint | null; script: Script; addresses?: string[] };
type Case = { coinbase?: boolean; version?: number; vin: Array<string | null>; vout: Out[] };

const HEX: Record<Script, string> = { p2pkh: '76a914' + '00'.repeat(20) + '88ac', marker: '', note: '6a0474657374', multisig: '5121' + '02'.repeat(33) + '51ae' };
const TYPE: Record<Script, string> = { p2pkh: 'pubkeyhash', marker: 'nonstandard', note: 'nulldata', multisig: 'multisig' };

const pay = (coins: bigint, address: string): Out => ({ sat: coins * COIN, script: 'p2pkh', addresses: [address] });
const marker: Out = { sat: 0n, script: 'marker' };
const note: Out = { sat: 0n, script: 'note' };

/** As the indexer stores it: amounts in Decimal128 satoshis, every output with its script. */
function stored(c: Case) {
  return {
    isCoinbase: c.coinbase === true,
    ...(c.version != null ? { version: c.version } : {}),
    vin: c.coinbase ? [{ coinbase: '03aa0d02' }] : c.vin.map((address) => (address ? { address } : {})),
    vout: c.vout.map((out) => ({
      ...(out.sat != null ? { valueSat: mongoose.Types.Decimal128.fromString(out.sat.toString()) } : {}),
      scriptPubKey: { hex: HEX[out.script], type: TYPE[out.script], ...(out.addresses ? { addresses: out.addresses } : {}) },
    })),
  };
}

/** As the overview carries it: amounts in DFCN and as satoshi strings, no scripts. */
function listed(c: Case): TxView {
  return {
    isCoinbase: c.coinbase === true,
    ...(c.version != null ? { version: c.version } : {}),
    vin: c.coinbase ? [] : c.vin.map((address) => (address ? { address } : {})),
    vout: c.vout.map((out) => ({
      ...(out.sat != null ? { valueSat: out.sat.toString(), value: Number(out.sat) / 1e8 } : {}),
      scriptPubKey: { type: TYPE[out.script], ...(out.addresses ? { addresses: out.addresses } : {}) },
    })),
  } as unknown as TxView;
}

const CASES: Array<[string, Case, boolean]> = [
  ['a payment to another address, with change', { version: 2, vin: [SENDER], vout: [pay(40n, RECEIVER), pay(59n, SENDER)] }, true],
  ['a payment from a transaction older than version 2', { version: 1, vin: [SENDER], vout: [pay(40n, RECEIVER)] }, true],
  ['a payment stored without a version', { vin: [SENDER], vout: [pay(40n, RECEIVER)] }, true],
  ['a payment that opens with a zero-value note', { version: 2, vin: [SENDER], vout: [note, pay(40n, RECEIVER)] }, true],
  ['an ordinary payment to its sender\'s own address', { version: 2, vin: [SENDER, SENDER], vout: [pay(49n, SENDER)] }, true],
  ['a block reward', { coinbase: true, vin: [], vout: [marker, pay(10_000n, PAYEE)] }, false],
  ['a stake', { version: 2, vin: [STAKER], vout: [marker, pay(25_500n, STAKER)] }, false],
  ['a stake that gathers coins from another address', { version: 2, vin: [STAKER, SENDER], vout: [marker, pay(25_500n, STAKER)] }, false],
  ['a protocol transaction without inputs or outputs', { version: 3, vin: [], vout: [] }, false],
  ['a transaction whose outputs are worth nothing', { version: 2, vin: [SENDER], vout: [note] }, false],
  ['a transaction whose output amounts are unknown', { version: 2, vin: [SENDER], vout: [{ sat: null, script: 'p2pkh', addresses: [RECEIVER] }] }, false],
  ['a provider transaction that pays back only to its own address', { version: 3, vin: [SENDER], vout: [pay(499n, SENDER)] }, false],
  ['a provider transaction with a zero-value note, paying back only to itself', { version: 3, vin: [SENDER], vout: [note, pay(499n, SENDER)] }, false],
  ['a provider transaction that also pays another address', { version: 3, vin: [SENDER], vout: [pay(1_000n, RECEIVER), pay(99n, SENDER)] }, true],
  ['a version 3 transaction to an output without an address', { version: 3, vin: [SENDER], vout: [{ sat: 5n * COIN, script: 'multisig' }] }, true],
  ['a version 3 transaction whose input address is unknown', { version: 3, vin: [null], vout: [pay(5n, SENDER)] }, true],
  ['a version 3 transaction to its own and another address in one output', { version: 3, vin: [SENDER], vout: [{ sat: 5n * COIN, script: 'multisig', addresses: [SENDER, RECEIVER] }] }, true],
];

describe('which transactions the home page lists under "Transfers"', () => {
  it.each(CASES)('%s: the server decides %#', (_name, c, expected) => {
    expect(isTransfer(stored(c))).toBe(expected);
  });

  it.each(CASES)('%s: the page decides the same %#', (_name, c, expected) => {
    expect(isTransferTx(listed(c))).toBe(expected);
  });

  it('the server leaves out a stake whose staker is unknown, and an output stored without its script', () => {
    // The first input of this stake was stored without its address.
    expect(isTransfer(stored({ version: 2, vin: [null], vout: [marker, pay(25_500n, STAKER)] }))).toBe(false);
    const withoutScript = stored({ version: 2, vin: [SENDER], vout: [pay(9n, RECEIVER)] });
    delete (withoutScript.vout[0].scriptPubKey as { hex?: string }).hex;
    expect(isTransfer(withoutScript)).toBe(false);
  });

  it('the server reads amounts given as numbers and strings of satoshis too', () => {
    const tx = { isCoinbase: false, version: 3, vin: [{ address: SENDER }], vout: [{ valueSat: '500', scriptPubKey: { hex: HEX.p2pkh, addresses: [SENDER] } }] };
    expect(isTransfer(tx)).toBe(false);
    expect(isTransfer({ ...tx, version: 2 })).toBe(true);
    expect(isTransfer({ ...tx, vout: [{ valueSat: 500, scriptPubKey: { hex: HEX.p2pkh, addresses: [RECEIVER] } }] })).toBe(true);
    expect(isTransfer(null)).toBe(false);
  });
});
