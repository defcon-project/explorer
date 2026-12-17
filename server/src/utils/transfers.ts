import { exactSat, type RoleTx } from './blockRoles';

/**
 * What the home page lists under "Transfers": transactions that move coins from someone to someone.
 *
 * Left out:
 * - a block reward (coinbase) and a stake (coinstake), also one whose staker is unknown: a coinstake
 *   opens with the stake marker, an output with an empty script (see blockRoles.ts);
 * - a transaction whose first output was stored without its script: nothing tells it from a stake;
 * - the chain's own transactions without inputs or outputs, such as quorum commitments;
 * - a transaction whose outputs are all worth nothing: only a fee left it, to nobody;
 * - a masternode's provider transaction (version 3) that pays back only to the addresses it spent
 *   from. DeFCoN Core's wallet funds a provider transaction from one address and sends the change
 *   back to that address (FundSpecialTx in src/rpc/evo.cpp), so only the fee left. One that also
 *   pays another address, as a registration that creates its collateral there does, moves coins.
 *
 * An ordinary transaction to its sender's own address stays: a user made it. Ordinary transactions
 * are version 2 in Core (CTransaction::CURRENT_VERSION); version 3 is the special transactions'.
 *
 * The first two rules are also the transfers index's (transferCandidateFilter in models/Transaction.ts).
 */
export interface TransferTx extends RoleTx {
  version?: unknown;
}

const SPECIAL_TX_VERSION = 3;

export function isTransfer(tx: TransferTx | null | undefined): boolean {
  if (!tx || tx.isCoinbase === true) return false;
  const vin = Array.isArray(tx.vin) ? tx.vin : [];
  const vout = Array.isArray(tx.vout) ? tx.vout : [];
  const firstScript = vout[0]?.scriptPubKey?.hex;
  if (typeof firstScript !== 'string' || firstScript === '') return false;
  if (vin.length === 0) return false;
  const paysSomething = vout.some((output) => {
    const value = exactSat(output?.valueSat);
    return value != null && value > 0n;
  });
  if (!paysSomething) return false;
  return !(tx.version === SPECIAL_TX_VERSION && paysOnlyItsInputs(tx));
}

/**
 * Every output worth something pays only addresses the transaction spent from. An output of unknown
 * value counts as worth something, and one without an address as paying someone else.
 */
function paysOnlyItsInputs(tx: TransferTx): boolean {
  const vin = Array.isArray(tx.vin) ? tx.vin : [];
  const vout = Array.isArray(tx.vout) ? tx.vout : [];
  const inputs = new Set(
    vin.map((input) => input?.address).filter((address): address is string => typeof address === 'string' && address !== '')
  );
  return vout.every((output) => {
    if (exactSat(output?.valueSat) === 0n) return true;
    const addresses = output?.scriptPubKey?.addresses;
    return (
      Array.isArray(addresses) &&
      addresses.length > 0 &&
      addresses.every((address) => typeof address === 'string' && inputs.has(address))
    );
  });
}
