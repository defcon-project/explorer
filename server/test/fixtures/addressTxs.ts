import mongoose from 'mongoose';

/**
 * One transaction of every shape an address has on this chain, and some that only look like another
 * one, with the kind each of them is of (domain/transactions/addressTxFilter.ts).
 */
export const ME = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
export const OTHER = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
export const THIRD = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
export const KINDS = ['received', 'sent', 'stake', 'reward'] as const;
type Kind = (typeof KINDS)[number];

const dec = (sat: string) => mongoose.Types.Decimal128.fromString(sat);
const put = (address: string, sat: string) => ({ txid: 'f'.repeat(64), vout: 1, address, valueSat: dec(sat) });
export const pay = (sat: string, ...addresses: string[]) => ({ valueSat: dec(sat), scriptPubKey: { type: 'pubkeyhash', hex: '76a9', addresses } });
/** The empty first output of a stake or a block reward, and a note that carries no value. */
const EMPTY = { valueSat: dec('0'), scriptPubKey: { type: 'nonstandard', hex: '', addresses: [] } };
const NOTE = { valueSat: dec('0'), scriptPubKey: { type: 'nulldata', hex: '6a04', addresses: [] } };

type Shape = { is: Kind; vin: unknown[]; vout: unknown[]; coinbase?: boolean };
export const SHAPES: Record<string, Shape> = {
  'a payment from somebody else': { is: 'received', vin: [put(OTHER, '900')], vout: [pay('700', ME), pay('190', OTHER)] },
  'a payment to somebody else, with change': { is: 'sent', vin: [put(ME, '900')], vout: [pay('700', OTHER), pay('190', ME)] },
  'coins moved to itself': { is: 'sent', vin: [put(ME, '900')], vout: [pay('890', ME)] },
  'coins of two addresses gathered here': { is: 'received', vin: [put(ME, '500'), put(OTHER, '700')], vout: [pay('1190', ME)] },
  'coins of two addresses gathered elsewhere': { is: 'sent', vin: [put(ME, '500'), put(OTHER, '700')], vout: [pay('1190', OTHER)] },
  'exactly as much back as put in': { is: 'sent', vin: [put(ME, '700'), put(OTHER, '510')], vout: [pay('700', ME), pay('500', OTHER)] },
  'one satoshi more than put in, beyond what a floating-point number can tell': {
    is: 'received', vin: [put(ME, '9007199254740992'), put(OTHER, '500')], vout: [pay('9007199254740993', ME), pay('9', OTHER)],
  },
  'one satoshi less than put in, as large': { is: 'sent', vin: [put(ME, '9007199254740993')], vout: [pay('9007199254740992', ME)] },
  'an output shared with another address': { is: 'received', vin: [put(OTHER, '900')], vout: [pay('700', THIRD, ME)] },
  'coins of two addresses gathered in an output shared with a third': { is: 'received', vin: [put(ME, '500'), put(OTHER, '700')], vout: [pay('1190', THIRD, ME)] },
  'only a worthless output here': { is: 'received', vin: [put(OTHER, '900')], vout: [pay('890', OTHER), pay('0', ME)] },
  'a payment that opens with a note': { is: 'sent', vin: [put(ME, '900')], vout: [NOTE, pay('890', OTHER)] },
  'a stake': { is: 'stake', vin: [put(ME, '900')], vout: [EMPTY, pay('950', ME)] },
  'a stake of somebody else that gathered coins from here': { is: 'stake', vin: [put(OTHER, '900'), put(ME, '100')], vout: [EMPTY, pay('1050', OTHER)] },
  'a stake that pays this address too': { is: 'stake', vin: [put(OTHER, '900')], vout: [EMPTY, pay('900', OTHER), pay('50', ME)] },
  'a masternode payment': { is: 'reward', coinbase: true, vin: [{ coinbase: '03aa0d02' }], vout: [EMPTY, pay('500', ME)] },
  'a mined block': { is: 'reward', coinbase: true, vin: [{ coinbase: '01' }], vout: [pay('500', ME)] },
};
export const NAMES = Object.keys(SHAPES);
const idOf = (name: string) => Buffer.from(name).toString('hex').slice(0, 60).padEnd(60, '0') + String(NAMES.indexOf(name)).padStart(4, '0');
export const nameOf = (txid: string) => NAMES[Number(txid.slice(-4))];
const involved = ({ vin, vout }: Pick<Shape, 'vin' | 'vout'>) => [...new Set([
  ...(vin as Array<{ address?: string }>).flatMap(({ address }) => (address ? [address] : [])),
  ...(vout as Array<{ scriptPubKey: { addresses: string[] } }>).flatMap(({ scriptPubKey }) => scriptPubKey.addresses),
])];

export const at = (iso: string) => Date.parse(iso) / 1000;
/** The first shape is in the oldest block; blocks come every 150 seconds. */
export const stored = (name: string, index: number) => {
  const { coinbase = false, vin, vout } = SHAPES[name];
  return {
    txid: idOf(name), blockhash: '9'.repeat(64), blockheight: 1_000 + index, blocktime: at('2026-12-24T12:00:00Z') + index * 150,
    isCoinbase: coinbase, vin, vout, involvedAddresses: involved(SHAPES[name]),
  };
};
