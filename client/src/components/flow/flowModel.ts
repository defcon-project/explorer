import type { TxView } from '../../types/api';
import { toSats } from '../../utils/sats';

const ZERO = BigInt(0);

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
    hex?: unknown;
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
 * output but spends nothing. A null-data output (`nulldata`) is not that marker, nor is one whose
 * script is given and not empty, and an output whose type is unknown proves nothing, so without it
 * the transaction stays a transfer.
 */
function isStakeTx(tx: TxView): boolean {
  const vin = getVinList(tx);
  const vout = getVoutList(tx);
  const spendsFromAddress = vin.some((input) => typeof input.address === 'string' && input.address.length > 0);
  if (!spendsFromAddress || vout.length < 2) return false;
  const marker = vout[0];
  const isEmptyScript = getVoutScriptType(marker) === 'nonstandard' && !marker.scriptPubKey?.hex;
  return (getSats(marker) ?? ZERO) === ZERO && getVoutAddresses(marker).length === 0 && isEmptyScript;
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
 * A masternode's own transactions by DeFCoN Core's type, named short enough for a list on a phone. The
 * transaction's page says which update it is, and what it changed (specialTxModel.ts).
 */
const MASTERNODE_TX: Partial<Record<number, string>> = {
  1: 'MN registration',
  2: 'MN update',
  3: 'MN update',
  4: 'MN revocation',
};

/** The name of a masternode's own transaction; undefined for every other type, and where the type was not stored. */
export const masternodeTxName = (txType: number | undefined): string | undefined => (txType == null ? undefined : MASTERNODE_TX[txType]);

/**
 * Sorts a transaction into reward, stake, protocol or transfer from its own fields only. A
 * masternode's own transaction goes by its name; any other transfer seen from an address is
 * received, sent or self. Anything it cannot place stays "Transfer".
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
  // To an address that only gets coins from it, it is a payment like any other.
  const ownName = !focusAddress || ownInputs.length > 0 ? masternodeTxName(tx.txType) : undefined;
  if (ownName) return { kind, label: ownName, tone: 'neutral', ...amounts };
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
  // With more coming in than it put in, others paid it in the same transaction.
  if (sentSat > ZERO && receivedSat > ZERO && netSat <= ZERO && onlyToSelf) return { kind, label: 'Self', tone: 'warning', ...amounts };
  if (netSat < ZERO) return { kind, label: 'Sent', tone: 'error', ...amounts };
  if (netSat > ZERO) return { kind, label: 'Received', tone: 'success', ...amounts };
  return unplaced;
}

/** The output a list shows for a transfer, and what the other outputs add up to. */
export interface OutputSplit {
  shownSat: bigint;
  /** The other outputs worth something, added up; zero when there is none. */
  othersSat: bigint;
  otherCount: number;
}

const DECIMALS = 8;
/** How many more decimals than any other output the change has to have. By chance one more is common, two are rare. */
const CHANGE_DECIMALS = 2;

/** The decimals it takes to write an amount in DFCN: 0 for 1 DFCN, 4 for 0.0004, 8 for 0.00000001. */
function decimalsOf(sats: bigint): number {
  let decimals = DECIMALS;
  for (let rest = sats; decimals > 0 && rest % BigInt(10) === ZERO; rest /= BigInt(10)) decimals -= 1;
  return decimals;
}

/**
 * What a list row shows for a transfer: the payment, and how much the other outputs are, instead of
 * the sum of all of them. The chain does not mark change, and a wallet usually sends it to a new
 * address. But people send round amounts, and the change is what the fee has left of a coin, so it
 * has more decimals. An output with clearly more than every other one is taken for the change, and
 * the largest of the rest is shown; without such an output, the largest of all. Outputs worth
 * nothing (a note, a marker) are not counted.
 *
 * Null without outputs, when none is worth anything, or when one has no known amount: a part of an
 * unknown whole would mislead.
 */
export function splitOutputs(tx: TxView): OutputSplit | null {
  const paid: bigint[] = [];
  for (const amount of getVoutList(tx).map(getSats)) {
    if (amount == null) return null;
    if (amount > ZERO) paid.push(amount);
  }
  if (paid.length === 0) return null;
  const decimals = paid.map(decimalsOf);
  const [most, next = most] = [...decimals].sort((a, b) => b - a);
  const change = most - next >= CHANGE_DECIMALS ? decimals.indexOf(most) : -1;
  const shownSat = paid.reduce((shown, amount, at) => (at !== change && amount > shown ? amount : shown), ZERO);
  const totalSat = paid.reduce((sum, amount) => sum + amount, ZERO);
  return { shownSat, othersSat: totalSat - shownSat, otherCount: paid.length - 1 };
}

/** Which way an address's balance went; "flat" also when that is not known. */
export function netDirection(netSat: bigint | null): 'positive' | 'negative' | 'flat' {
  if (netSat == null || netSat === ZERO) return 'flat';
  return netSat > ZERO ? 'positive' : 'negative';
}
