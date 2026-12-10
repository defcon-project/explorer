import type { TxView } from '../../types/api';
import { classifyTransaction } from './flowModel';

const SATS_PER_COIN = BigInt(100_000_000);
const DIGITS_ONLY = /^\d+$/;
const HEX64 = /^[0-9a-fA-F]{64}$/;

/** One row of the transaction page's table of inputs and outputs. */
export interface TxIoRow {
  key: string;
  side: 'input' | 'output';
  /** The row's own place in the transaction: Input #0, Output #1. */
  index: number;
  /** In satoshis; null when the API gave no amount (shown as N/A, never as 0). */
  amountSat: bigint | null;
  /** Every address of the row; an output can pay several. */
  addresses: string[];
  /** What the row is for when it has no address. */
  purpose: string | null;
  /** Outputs: the script type the API gives; null when it gives none. */
  scriptType: string | null;
  /** Inputs: the earlier output this input spends; null for new coins or when the API does not say. */
  spends: { txid: string; vout: number } | null;
}

export type TxIoTable =
  | { state: 'rows'; rows: TxIoRow[] }
  /** Both lists are empty: a special transaction the chain itself carries. */
  | { state: 'protocol' }
  /** The API answer has no input or output list. */
  | { state: 'missing' };

/**
 * An amount in satoshis from the API's exact satoshi string, or from the coin amount when the
 * string is missing. A large output (the premine holds billions of coins) has more digits than a
 * floating-point number keeps, so the string comes first.
 */
export function toSats(valueSat: unknown, value: unknown): bigint | null {
  if (typeof valueSat === 'string' && DIGITS_ONLY.test(valueSat.trim())) return BigInt(valueSat.trim());
  if (typeof valueSat === 'number' && Number.isSafeInteger(valueSat) && valueSat >= 0) return BigInt(valueSat);
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return BigInt(Math.round(value * 1e8));
  return null;
}

/** "653,904.07": whole coins grouped by thousands, then as many of the 8 decimals as are not zero. */
export function formatSats(sats: bigint): string {
  const whole = (sats / SATS_PER_COIN).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = (sats % SATS_PER_COIN).toString().padStart(8, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}

/** "0 DFCN" for a real zero, "N/A" when there is no amount. */
export function formatSatsAmount(sats: bigint | null): string {
  return sats == null ? 'N/A' : `${formatSats(sats)} DFCN`;
}

function outputPurpose(scriptType: string | null, isStakeMarker: boolean): string {
  if (isStakeMarker) return 'Stake marker';
  if (scriptType === 'nulldata') return 'Data (OP_RETURN)';
  if (scriptType) return `${scriptType} output`;
  return 'Unknown output';
}

/** Inputs first, then outputs, each in the transaction's own order. */
export function buildTxIoTable(tx: TxView): TxIoTable {
  const vin = (tx as { vin?: unknown }).vin;
  const vout = (tx as { vout?: unknown }).vout;
  if (!Array.isArray(vin) || !Array.isArray(vout)) return { state: 'missing' };
  if (vin.length === 0 && vout.length === 0) return { state: 'protocol' };

  // Only a transaction recognised as a stake has a proven marker: its first output.
  const isStake = classifyTransaction(tx).kind === 'stake';

  const inputs: TxIoRow[] = vin.map((raw, index) => {
    const input = (raw ?? {}) as Record<string, unknown>;
    const address = typeof input.address === 'string' && input.address ? input.address : null;
    const spendsTxid = typeof input.txid === 'string' && HEX64.test(input.txid) ? input.txid : null;
    const spendsVout = typeof input.vout === 'number' && Number.isInteger(input.vout) && input.vout >= 0 ? input.vout : null;
    const isNewCoins = Boolean(input.coinbase) || (tx.isCoinbase === true && !spendsTxid);
    return {
      key: `in-${index}`,
      side: 'input',
      index,
      amountSat: toSats(input.valueSat, input.value),
      addresses: address ? [address] : [],
      purpose: address ? null : isNewCoins ? 'New coins (block reward)' : 'Unknown input',
      scriptType: null,
      spends: spendsTxid && spendsVout != null ? { txid: spendsTxid, vout: spendsVout } : null,
    };
  });

  const outputs: TxIoRow[] = vout.map((raw, index) => {
    const output = (raw ?? {}) as Record<string, unknown>;
    const script = (output.scriptPubKey ?? {}) as Record<string, unknown>;
    const addresses = Array.isArray(script.addresses)
      ? script.addresses.filter((address): address is string => typeof address === 'string' && address.length > 0)
      : [];
    const scriptType = typeof script.type === 'string' && script.type.trim() ? script.type : null;
    return {
      key: `out-${index}`,
      side: 'output',
      index,
      amountSat: toSats(output.valueSat, output.value),
      addresses,
      purpose: addresses.length > 0 ? null : outputPurpose(scriptType, isStake && index === 0),
      scriptType,
      spends: null,
    };
  });

  return { state: 'rows', rows: [...inputs, ...outputs] };
}

/** "0 confirmations", "1 confirmation", "2 confirmations"; null when the API gave no count. */
export function confirmationsText(confirmations: unknown, format: (value: number) => string): string | null {
  if (typeof confirmations !== 'number' || !Number.isFinite(confirmations) || confirmations < 0) return null;
  const count = Math.floor(confirmations);
  return `${format(count)} confirmation${count === 1 ? '' : 's'}`;
}
