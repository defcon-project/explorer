import type { TxView } from '../../types/api';
import { toSats } from '../../utils/sats';

const ZERO = BigInt(0);
const BASE58_RE = /^[123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz]+$/;

type ApiErrorShape = {
  response?: {
    status?: number;
    data?: {
      error?: {
        message?: string;
      };
    };
  };
};

export interface FlowEntry {
  key: string;
  /** In satoshis; null when the API gave no amount (shown as N/A, never as 0). */
  amountSat: bigint | null;
  address: string | null;
  href?: string | null;
  label: string;
  /** The output's script type (pubkeyhash, pubkey, ...); null for inputs. */
  scriptType: string | null;
  isFocus: boolean;
  /** How many addresses an output belongs to together; 0 when it is not shared. */
  sharedBy: number;
}

type RuntimeVin = {
  address?: unknown;
  coinbase?: unknown;
  valueSat?: unknown;
  value?: unknown;
};

type RuntimeVout = {
  valueSat?: unknown;
  value?: unknown;
  scriptPubKey?: {
    addresses?: unknown;
    type?: unknown;
  };
};

export function getErrorMessage(error: unknown, fallback: string): string {
  const apiError = error as ApiErrorShape;
  const apiMessage = apiError?.response?.data?.error?.message;
  if (typeof apiMessage === 'string' && apiMessage.trim()) {
    return apiMessage;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return fallback;
}

/** The HTTP status the API answered with; undefined when no answer arrived. */
export function errorStatus(error: unknown): number | undefined {
  return (error as ApiErrorShape)?.response?.status;
}

/** True only when the API answered that the object does not exist, not for a failed request. */
export function isNotFoundError(error: unknown): boolean {
  return errorStatus(error) === 404;
}

/**
 * React Query retry rule: a failed request is tried once more, but an answer about the request
 * itself (400 invalid, 404 not found) will not change on a retry.
 */
export function retryFailedRequestOnce(failureCount: number, error: unknown): boolean {
  const status = errorStatus(error);
  const answeredAboutRequest = status !== undefined && status >= 400 && status < 500;
  return !answeredAboutRequest && failureCount < 1;
}

export function looksLikeDfcnAddress(value: string): boolean {
  return value.length >= 26 && value.length <= 35 && value.startsWith('D') && BASE58_RE.test(value);
}

function getVinList(tx: TxView): RuntimeVin[] {
  const vin = (tx as { vin?: unknown }).vin;
  // An entry that is not an object (null in damaged data) is still an input: an unknown one.
  return Array.isArray(vin) ? vin.map((entry) => (entry && typeof entry === 'object' ? (entry as RuntimeVin) : {})) : [];
}

function getVoutList(tx: TxView): RuntimeVout[] {
  const vout = (tx as { vout?: unknown }).vout;
  return Array.isArray(vout) ? vout.map((entry) => (entry && typeof entry === 'object' ? (entry as RuntimeVout) : {})) : [];
}

/** The addresses of an output, each of them once. */
function getVoutAddresses(vout: RuntimeVout): string[] {
  const addresses = vout?.scriptPubKey?.addresses;
  if (!Array.isArray(addresses)) return [];
  return Array.from(new Set(addresses.filter((address): address is string => typeof address === 'string')));
}

/** How many addresses an output belongs to together; 0 when it has one address or none. */
function getSharedBy(vout: RuntimeVout): number {
  const count = getVoutAddresses(vout).length;
  return count > 1 ? count : 0;
}

function getSats(entry: RuntimeVin | RuntimeVout): bigint | null {
  return toSats(entry.valueSat, entry.value);
}

/** Null when one of the amounts is missing: a sum without it would be wrong. */
function sumSats(amounts: Array<bigint | null>): bigint | null {
  return amounts.reduce<bigint | null>((sum, amount) => (sum == null || amount == null ? null : sum + amount), ZERO);
}

function getVoutScriptType(vout: RuntimeVout): string | null {
  const type = vout?.scriptPubKey?.type;
  return typeof type === 'string' && type.trim() ? type : null;
}

function getVoutLabel(vout: RuntimeVout, address: string | null): string {
  if (address) return address;
  return getVoutScriptType(vout) ?? 'Unknown output';
}

export function buildInputEntries(tx: TxView, focusAddress?: string): FlowEntry[] {
  return getVinList(tx).map((vin, index) => {
    const amountSat = getSats(vin);
    const hasAddress = typeof vin.address === 'string' && vin.address.length > 0;
    const isCoinbase = Boolean(vin.coinbase) || tx.isCoinbase;

    if (hasAddress) {
      const address = vin.address as string;
      return {
        key: `in-${index}-${address}`,
        amountSat,
        address,
        label: address,
        scriptType: null,
        isFocus: Boolean(focusAddress && focusAddress === address),
        sharedBy: 0,
      };
    }

    return {
      key: `in-${index}-coinbase`,
      amountSat,
      address: null,
      label: isCoinbase ? 'Coinbase / Block reward' : 'Unknown input',
      scriptType: null,
      isFocus: false,
      sharedBy: 0,
    };
  });
}

export function buildOutputEntries(tx: TxView, focusAddress?: string): FlowEntry[] {
  return getVoutList(tx).map((vout, index) => {
    const addresses = getVoutAddresses(vout);
    const isFocus = Boolean(focusAddress && addresses.includes(focusAddress));
    // A shared output on the page of one of its addresses names that address, not the first one.
    const address = isFocus && focusAddress ? focusAddress : (addresses[0] ?? null);
    const label = getVoutLabel(vout, address);

    return {
      key: `out-${index}-${label}`,
      amountSat: getSats(vout),
      address,
      label,
      scriptType: getVoutScriptType(vout),
      isFocus,
      sharedBy: getSharedBy(vout),
    };
  });
}

export type TxKind = 'reward' | 'stake' | 'protocol' | 'transfer';
export type TxTone = 'success' | 'warning' | 'error' | 'neutral';

export interface TxClassification {
  kind: TxKind;
  /** The one label both the transaction page and an address page show for this transaction. */
  label: string;
  tone: TxTone;
  /**
   * Only with an address: what that address put in and got back, in satoshis, and the difference.
   * Null when one of its amounts is missing. An output of several addresses counts in full for each
   * of them, as it does in the balance the API gives.
   */
  sentSat: bigint | null;
  receivedSat: bigint | null;
  netSat: bigint | null;
  /** Only with an address: how many addresses share an output of its own (the most, if several do); 0 when none is shared. */
  sharedBy: number;
}

function isCoinbaseTx(tx: TxView): boolean {
  return tx.isCoinbase === true || getVinList(tx).some((vin) => Boolean(vin.coinbase));
}

/**
 * A proof-of-stake transaction spends coins from an address and starts with an empty, zero-value
 * output that has no address and the `nonstandard` type. A block reward has the same empty first
 * output but spends nothing. A null-data output (`nulldata`) is not that marker, and an output whose
 * type is unknown proves nothing, so without it the transaction stays a transfer.
 */
function isStakeTx(tx: TxView): boolean {
  const vin = getVinList(tx);
  const vout = getVoutList(tx);
  const spendsFromAddress = vin.some((input) => typeof input.address === 'string' && input.address.length > 0);
  if (!spendsFromAddress || vout.length < 2) return false;
  const marker = vout[0];
  const type = getVoutScriptType(marker);
  return (getSats(marker) ?? ZERO) === ZERO && getVoutAddresses(marker).length === 0 && type === 'nonstandard';
}

/** No inputs and no outputs at all: a special transaction the chain itself carries (for example a quorum commitment). */
function isProtocolTx(tx: TxView): boolean {
  const vin = (tx as { vin?: unknown }).vin;
  const vout = (tx as { vout?: unknown }).vout;
  return Array.isArray(vin) && vin.length === 0 && Array.isArray(vout) && vout.length === 0;
}

const KIND_LABEL: Record<Exclude<TxKind, 'transfer'>, { label: string; tone: TxTone }> = {
  reward: { label: 'Reward', tone: 'success' },
  stake: { label: 'Stake', tone: 'success' },
  protocol: { label: 'Protocol', tone: 'neutral' },
};

/**
 * Sorts a transaction into reward, stake, protocol or transfer from its own fields only, and, for a
 * transfer seen from an address, into received, sent or self. Anything it cannot place stays "Transfer".
 */
export function classifyTransaction(tx: TxView, focusAddress?: string): TxClassification {
  const ownInputs = focusAddress ? getVinList(tx).filter((vin) => vin.address === focusAddress) : [];
  const ownOutputs = focusAddress ? getVoutList(tx).filter((vout) => getVoutAddresses(vout).includes(focusAddress)) : [];
  const sentSat = sumSats(ownInputs.map(getSats));
  const receivedSat = sumSats(ownOutputs.map(getSats));
  const netSat = sentSat == null || receivedSat == null ? null : receivedSat - sentSat;
  const amounts = { sentSat, receivedSat, netSat, sharedBy: Math.max(0, ...ownOutputs.map(getSharedBy)) };

  const kind: TxKind = isCoinbaseTx(tx) ? 'reward' : isStakeTx(tx) ? 'stake' : isProtocolTx(tx) ? 'protocol' : 'transfer';
  if (kind !== 'transfer') return { kind, ...KIND_LABEL[kind], ...amounts };
  const unplaced: TxClassification = { kind, label: 'Transfer', tone: 'neutral', ...amounts };
  if (!focusAddress || sentSat == null || receivedSat == null || netSat == null) return unplaced;

  // Every output that carries value goes to this address alone: nothing left it except the fee.
  // Only an output worth exactly nothing (a stake marker, an OP_RETURN note) may go elsewhere; even
  // one satoshi to an output without an address, or to one shared with another address, is not that.
  const onlyToSelf = getVoutList(tx).every((vout) => {
    if (getSats(vout) === ZERO) return true;
    const addresses = getVoutAddresses(vout);
    return addresses.length === 1 && addresses[0] === focusAddress;
  });
  if (sentSat > ZERO && receivedSat > ZERO && onlyToSelf) return { kind, label: 'Self', tone: 'warning', ...amounts };
  if (netSat < ZERO) return { kind, label: 'Sent', tone: 'error', ...amounts };
  if (netSat > ZERO) return { kind, label: 'Received', tone: 'success', ...amounts };
  return unplaced;
}

/** Version 3 marks DeFCoN's special transactions, a masternode's provider transactions among them. */
const SPECIAL_TX_VERSION = 3;

/**
 * Whether a transaction moves coins from someone to someone: what the home page lists under
 * "Transfers". The server chooses that list by the same rule (server/src/utils/transfers.ts); this
 * one also sorts the lists of an older server, which held other transactions too.
 *
 * Not a transfer: a block reward, a stake, a transaction without inputs or without an output worth
 * something, and a provider transaction (version 3) that pays only the addresses it spent from:
 * DeFCoN Core's wallet sends such a transaction's change back to the address that paid its fee.
 */
export function isTransferTx(tx: TxView): boolean {
  if (classifyTransaction(tx).kind !== 'transfer') return false;
  const vin = getVinList(tx);
  const vout = getVoutList(tx);
  if (vin.length === 0) return false;
  if (!vout.some((output) => (getSats(output) ?? ZERO) > ZERO)) return false;
  if (tx.version !== SPECIAL_TX_VERSION) return true;

  const inputs = new Set(vin.map((input) => input.address).filter((address): address is string => typeof address === 'string' && address !== ''));
  // An output of unknown value counts as worth something, one without an address as paying someone else.
  const paysOnlyItsInputs = vout.every((output) => {
    if (getSats(output) === ZERO) return true;
    const addresses = getVoutAddresses(output);
    return addresses.length > 0 && addresses.every((address) => inputs.has(address));
  });
  return !paysOnlyItsInputs;
}

/** The largest output of a transaction, and what its other outputs add up to. */
export interface OutputSplit {
  largestSat: bigint;
  /** The other outputs worth something, added up; zero when there is none. */
  othersSat: bigint;
  otherCount: number;
}

/**
 * What a list row shows for a transfer. The chain does not mark change, and a wallet usually sends
 * it to a new address, so no rule tells which output paid someone else: the row shows the largest
 * output and says how much the others are, instead of the sum of all of them. Outputs worth nothing
 * (a note, a marker) are not counted.
 *
 * Null without outputs, when none is worth anything, or when one has no known amount: a part of an
 * unknown whole would mislead.
 */
export function splitOutputs(tx: TxView): OutputSplit | null {
  const amounts = getVoutList(tx).map(getSats);
  let largestSat = ZERO;
  let totalSat = ZERO;
  let paid = 0;
  for (const amount of amounts) {
    if (amount == null) return null;
    if (amount === ZERO) continue;
    paid += 1;
    totalSat += amount;
    if (amount > largestSat) largestSat = amount;
  }
  if (paid === 0) return null;
  return { largestSat, othersSat: totalSat - largestSat, otherCount: paid - 1 };
}

/** Which way an address's balance went; "flat" also when that is not known. */
export function netDirection(netSat: bigint | null): 'positive' | 'negative' | 'flat' {
  if (netSat == null || netSat === ZERO) return 'flat';
  return netSat > ZERO ? 'positive' : 'negative';
}
