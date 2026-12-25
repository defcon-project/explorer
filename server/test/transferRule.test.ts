import { describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { isTransfer } from '../src/utils/transfers';

// Which transactions move coins from someone to someone: what the home page lists under "Transfers".
// The server alone decides it. Each case is given as MongoDB stores it.

const SENDER = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const RECEIVER = 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf';
const STAKER = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const PAYEE = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const COIN = 100_000_000n;

type Script = 'p2pkh' | 'marker' | 'note' | 'multisig';
type Out = { sat: bigint | null; script: Script; addresses?: string[] };
type Case = { coinbase?: boolean; version?: number; txType?: number; vin: Array<string | null>; vout: Out[] };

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
    ...(c.txType != null ? { txType: c.txType } : {}),
    vin: c.coinbase ? [{ coinbase: '03aa0d02' }] : c.vin.map((address) => (address ? { address } : {})),
    vout: c.vout.map((out) => ({
      ...(out.sat != null ? { valueSat: mongoose.Types.Decimal128.fromString(out.sat.toString()) } : {}),
      scriptPubKey: { hex: HEX[out.script], type: TYPE[out.script], ...(out.addresses ? { addresses: out.addresses } : {}) },
    })),
  };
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
  // Where the type was stored it decides, not the version.
  ['a masternode\'s service update', { version: 3, txType: 2, vin: [SENDER], vout: [pay(499n, SENDER)] }, false],
  ['a special transaction stored without its version', { txType: 3, vin: [SENDER], vout: [pay(499n, SENDER)] }, false],
  ['a masternode registration that creates its collateral on another address', { version: 3, txType: 1, vin: [SENDER], vout: [pay(1_000n, RECEIVER), pay(99n, SENDER)] }, true],
  ['a version 3 transaction of the ordinary type, to its sender\'s own address', { version: 3, txType: 0, vin: [SENDER], vout: [pay(49n, SENDER)] }, true],
  ['an ordinary payment to its sender\'s own address, stored with its type', { version: 2, txType: 0, vin: [SENDER], vout: [pay(49n, SENDER)] }, true],
];

describe('which transactions the home page lists under "Transfers"', () => {
  it.each(CASES)('%s %#', (_name, c, expected) => {
    expect(isTransfer(stored(c))).toBe(expected);
  });

  it('leaves out a stake whose staker is unknown, and an output stored without its script', () => {
    // The first input of this stake was stored without its address.
    expect(isTransfer(stored({ version: 2, vin: [null], vout: [marker, pay(25_500n, STAKER)] }))).toBe(false);
    const withoutScript = stored({ version: 2, vin: [SENDER], vout: [pay(9n, RECEIVER)] });
    delete (withoutScript.vout[0].scriptPubKey as { hex?: string }).hex;
    expect(isTransfer(withoutScript)).toBe(false);
  });

  it('reads amounts given as numbers and strings of satoshis too', () => {
    const tx = { isCoinbase: false, version: 3, vin: [{ address: SENDER }], vout: [{ valueSat: '500', scriptPubKey: { hex: HEX.p2pkh, addresses: [SENDER] } }] };
    expect(isTransfer(tx)).toBe(false);
    expect(isTransfer({ ...tx, version: 2 })).toBe(true);
    expect(isTransfer({ ...tx, vout: [{ valueSat: 500, scriptPubKey: { hex: HEX.p2pkh, addresses: [RECEIVER] } }] })).toBe(true);
    expect(isTransfer(null)).toBe(false);
  });
});
