import { ADDRESS_VERSIONS, checkAddress, isAddress, type AddressKind, type AddressProblem, type AddressVersions } from '@defcon/shared';
import { config } from '../config';

const MESSAGES: Record<AddressProblem, string> = {
  'too-short': 'Address is too short',
  'too-long': 'Address is too long',
  characters: 'Invalid address characters',
  checksum: 'Invalid address checksum',
  version: 'Invalid address prefix',
};

/** The version bytes of the network this server shows: P2PKH_VERSION names it, the mainnet without it. */
export function addressVersions(): AddressVersions {
  const p2pkh = config.address.p2pkhVersionByte ?? ADDRESS_VERSIONS.mainnet.p2pkh;
  return Object.values(ADDRESS_VERSIONS).find((network) => network.p2pkh === p2pkh) ?? { p2pkh, p2sh: ADDRESS_VERSIONS.mainnet.p2sh };
}

/** Whether the text is an address of that network, of a key or of a script. */
export const isNetworkAddress = (text: string): boolean => isAddress(text, addressVersions());

/** Of what the address is, or a sentence that says what is wrong with it. */
export function readAddress(text: string): { kind: AddressKind; message?: undefined } | { kind?: undefined; message: string } {
  const { kind, problem } = checkAddress(text, addressVersions());
  return problem ? { message: MESSAGES[problem] } : { kind: kind! };
}
