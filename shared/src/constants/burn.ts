/**
 * Where DFCN is burnt. The script holds OP_RETURN and the text "DFCN-BURN-V1": it fails whatever is
 * brought to spend it, so what is paid to it can never be spent.
 *
 * - The address is the hash of that script (P2SH). It was not made from a key, so there is no key.
 *   Coins paid to it stay among the node's unspent outputs.
 * - An output can also hold the script itself, with an amount. The node drops such an output at once.
 *
 * Anyone can check the pair: `decodescript` in any wallet's console gives the address for the script.
 */
export const BURN = {
  ADDRESS: 'AC2zvtqVV5F3SLuCx8hNXmJupiGkXXefW6',
  SCRIPT: '6a0c4446434e2d4255524e2d5631',
  /** The output script of the address: OP_HASH160, the script's hash, OP_EQUAL. */
  ADDRESS_SCRIPT: 'a914d6fbd0c9b807b4ce4dae9711413268d4b27bc42c87',
} as const;
