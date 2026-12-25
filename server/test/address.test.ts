import crypto from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { ADDRESS_VERSIONS, checkAddress, isAddress, sha256OfOneBlock } from '../../shared/src/address';
import { config } from '../src/config';
import { addressVersions } from '../src/utils/address';
import { base58CheckEncode, base58Decode, base58Encode } from '../src/utils/addressEncoding';
import { addressParamSchema } from '../src/utils/validation';

// What counts as an address, by its version byte and checksum, not by its first letter.

const BURN = 'AC2zvtqVV5F3SLuCx8hNXmJupiGkXXefW6';
const NINE = '9xS824QLL9LCpYBk5r8yThrArLptB8pVYv';
const KEY = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const address = (version: number, fill: number) => base58CheckEncode(Buffer.concat([Buffer.from([version]), Buffer.alloc(20, fill)]));

describe('an address', () => {
  it('is of a key or of a script, whatever letter it starts with', () => {
    expect(checkAddress(KEY)).toEqual({ kind: 'p2pkh' });
    expect(checkAddress(BURN)).toEqual({ kind: 'p2sh' });
    expect(checkAddress(NINE)).toEqual({ kind: 'p2sh' });
    // The lowest and the highest hash there can be, which give the first and the last address of each kind.
    for (const fill of [0x00, 0xff]) {
      expect(checkAddress(address(30, fill))).toEqual({ kind: 'p2pkh' });
      expect(checkAddress(address(22, fill))).toEqual({ kind: 'p2sh' });
    }
    expect([0x00, 0xff].map((fill) => address(22, fill)[0])).toEqual(['9', 'A']);
  });

  it('is refused with one letter changed, two swapped, or one in the other case', () => {
    for (const good of [KEY, BURN, NINE]) {
      const changed = good.slice(0, 10) + (good[10] === 'a' ? 'b' : 'a') + good.slice(11);
      const swapped = good.slice(0, 4) + good[5] + good[4] + good.slice(6);
      const lowered = good.slice(0, -2) + good.at(-2)!.toLowerCase() + good.at(-1);
      for (const wrong of new Set([changed, swapped, lowered])) if (wrong !== good) expect({ wrong, ...checkAddress(wrong) }).toEqual({ wrong, problem: 'checksum' });
    }
  });

  it('says what is wrong with a text that is none', () => {
    expect(checkAddress('')).toEqual({ problem: 'too-short' });
    expect(checkAddress(KEY.slice(0, 25))).toEqual({ problem: 'too-short' });
    expect(checkAddress(`${KEY}DD`)).toEqual({ problem: 'too-long' });
    for (const letter of ['0', 'O', 'I', 'l', ' ', 'é']) expect(checkAddress(`${KEY.slice(0, 33)}${letter}`)).toEqual({ problem: 'characters' });
    // More than 25 bytes, and fewer, that is with a version of 0.
    expect(checkAddress('z'.repeat(35))).toEqual({ problem: 'checksum' });
    expect(checkAddress('1'.repeat(34))).toEqual({ problem: 'checksum' });
    // A good address with a byte before it: read only to 25 bytes, it would be another way to write the same one.
    const longer = base58Encode(Buffer.concat([Buffer.from([1]), base58Decode(KEY)]));
    expect([longer.length, checkAddress(longer)]).toEqual([35, { problem: 'checksum' }]);
    // The same with bytes of 0, which a 1 at the front stands for: they add nothing to the number, but they are there.
    for (const good of [KEY, BURN, NINE]) expect({ good, ...checkAddress(`1${good}`) }).toEqual({ good, problem: 'checksum' });
    expect(checkAddress(`11${KEY.slice(0, 33)}`)).toEqual({ problem: 'checksum' });
    // Good addresses of other chains: Bitcoin, Dash.
    expect(checkAddress('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')).toEqual({ problem: 'version' });
    expect(checkAddress(address(76, 7))).toEqual({ problem: 'version' });
  });

  it('belongs to one network', () => {
    const [key, script] = [address(55, 7), address(10, 7)];
    expect([key, script].map((text) => checkAddress(text, ADDRESS_VERSIONS.devnet))).toEqual([{ kind: 'p2pkh' }, { kind: 'p2sh' }]);
    expect([key, script].map((text) => checkAddress(text))).toEqual([{ problem: 'version' }, { problem: 'version' }]);
    expect([KEY, BURN].some((text) => isAddress(text, ADDRESS_VERSIONS.devnet))).toBe(false);
  });

  it('has the checksum that node\'s own SHA-256 gives', () => {
    for (let length = 0; length <= 55; length += 1) {
      const message = crypto.createHash('sha512').update(`${length}`).digest().subarray(0, length);
      expect(Buffer.from(sha256OfOneBlock(message)).toString('hex')).toBe(crypto.createHash('sha256').update(message).digest('hex'));
    }
    expect(() => sha256OfOneBlock(new Uint8Array(56))).toThrow(RangeError);
  });
});

describe('the address in a request', () => {
  const configured = config.address.p2pkhVersionByte;
  afterEach(() => {
    config.address.p2pkhVersionByte = configured;
  });
  const said = (text: string) => {
    const parsed = addressParamSchema.safeParse({ address: text });
    return parsed.success ? parsed.data.address : parsed.error.issues.map(({ message }) => message);
  };

  it('is taken without the spaces around it, or refused with one plain reason', () => {
    expect([KEY, ` ${BURN} `, NINE].map(said)).toEqual([KEY, BURN, NINE]);
    expect(said('not-an-address')).toEqual(['Address is too short']);
    expect(said(`${KEY}DD`)).toEqual(['Address is too long']);
    expect(said(`${KEY.slice(0, 33)}0`)).toEqual(['Invalid address characters']);
    expect(said(`${BURN.slice(0, 33)}7`)).toEqual(['Invalid address checksum']);
    expect(said('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')).toEqual(['Invalid address prefix']);
  });

  it('is one of the network the server is set to', () => {
    config.address.p2pkhVersionByte = 55;
    expect(addressVersions()).toEqual({ p2pkh: 55, p2sh: 10 });
    expect(said(KEY)).toEqual(['Invalid address prefix']);
    expect(said(address(10, 7))).toBe(address(10, 7));
    config.address.p2pkhVersionByte = undefined;
    expect(addressVersions()).toEqual({ p2pkh: 30, p2sh: 22 });
  });
});
