/**
 * What counts as an address: one check for every endpoint, the search and the pages.
 *
 * An address is Base58Check: a version byte, the 20-byte hash of a key or of a script, and the first
 * four bytes of a double SHA-256 over both. The version, not the first letter, tells what it is: on the
 * mainnet a script's address (P2SH) starts with an A or a 9, a key's (P2PKH) always with a D.
 */

/** The version bytes, as in Core's chainparams.cpp (PUBKEY_ADDRESS and SCRIPT_ADDRESS). */
export interface AddressVersions {
  p2pkh: number;
  p2sh: number;
}
export const ADDRESS_VERSIONS = {
  mainnet: { p2pkh: 30, p2sh: 22 },
  devnet: { p2pkh: 55, p2sh: 10 },
} as const satisfies Record<string, AddressVersions>;

export type AddressKind = 'p2pkh' | 'p2sh';
export type AddressProblem = 'too-short' | 'too-long' | 'characters' | 'checksum' | 'version';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MIN_LENGTH = 26;
const MAX_LENGTH = 35;
const PAYLOAD_BYTES = 21;
const CHECKSUM_BYTES = 4;

/** The 25 bytes of an address, or null when the text stands for another number of bytes. */
function decode(text: string): Uint8Array | null {
  const bytes = new Uint8Array(PAYLOAD_BYTES + CHECKSUM_BYTES);
  for (const letter of text) {
    let carry = ALPHABET.indexOf(letter);
    for (let at = bytes.length - 1; at >= 0; at -= 1) {
      carry += bytes[at] * 58;
      bytes[at] = carry & 0xff;
      carry >>= 8;
    }
    if (carry > 0) return null;
  }
  // Each 1 at the front stands for one byte of 0, and only that does. A good address with a 1 before it would
  // otherwise be the same number, so another way to write the same address.
  return text.search(/[^1]/) === bytes.findIndex((byte) => byte > 0) ? bytes : null;
}

const ROUND_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const FIRST_STATE = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];

/**
 * SHA-256 of a message of at most 55 bytes, which is one block: here only a checksum, so that a page can
 * tell a mistyped address at once. (The browser's own crypto.subtle answers later, and not on every page.)
 */
export function sha256OfOneBlock(message: Uint8Array): Uint8Array {
  if (message.length > 55) throw new RangeError('Only messages of one block');
  const block = new DataView(new ArrayBuffer(64));
  message.forEach((byte, at) => block.setUint8(at, byte));
  block.setUint8(message.length, 0x80);
  block.setUint32(60, message.length * 8);

  const words = new Uint32Array(64);
  const turn = (value: number, by: number) => (value >>> by) | (value << (32 - by));
  for (let at = 0; at < 64; at += 1) {
    if (at < 16) {
      words[at] = block.getUint32(at * 4);
      continue;
    }
    const [early, late] = [words[at - 15], words[at - 2]];
    words[at] = words[at - 16] + (turn(early, 7) ^ turn(early, 18) ^ (early >>> 3))
      + words[at - 7] + (turn(late, 17) ^ turn(late, 19) ^ (late >>> 10));
  }

  let [a, b, c, d, e, f, g, h] = FIRST_STATE;
  for (let at = 0; at < 64; at += 1) {
    const first = (h + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + ROUND_CONSTANTS[at] + words[at]) | 0;
    const second = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    [h, g, f, e, d, c, b, a] = [g, f, e, (d + first) | 0, c, b, a, (first + second) | 0];
  }

  const digest = new DataView(new ArrayBuffer(32));
  [a, b, c, d, e, f, g, h].forEach((value, at) => digest.setUint32(at * 4, value + FIRST_STATE[at]));
  return new Uint8Array(digest.buffer);
}

/** What kind of address the text is, or what is wrong with it. */
export function checkAddress(
  text: string,
  versions: AddressVersions = ADDRESS_VERSIONS.mainnet
): { kind: AddressKind; problem?: undefined } | { kind?: undefined; problem: AddressProblem } {
  if (text.length < MIN_LENGTH) return { problem: 'too-short' };
  if (text.length > MAX_LENGTH) return { problem: 'too-long' };
  for (const letter of text) if (!ALPHABET.includes(letter)) return { problem: 'characters' };
  const bytes = decode(text);
  if (!bytes) return { problem: 'checksum' };
  const expected = sha256OfOneBlock(sha256OfOneBlock(bytes.subarray(0, PAYLOAD_BYTES)));
  for (let at = 0; at < CHECKSUM_BYTES; at += 1) {
    if (bytes[PAYLOAD_BYTES + at] !== expected[at]) return { problem: 'checksum' };
  }
  if (bytes[0] === versions.p2pkh) return { kind: 'p2pkh' };
  if (bytes[0] === versions.p2sh) return { kind: 'p2sh' };
  return { problem: 'version' };
}

/** Whether the text is an address of this network. */
export const isAddress = (text: string, versions?: AddressVersions): boolean => checkAddress(text, versions).kind !== undefined;
