import type { OutputSplit } from '../flow/flowModel';
import { formatSats } from '../../utils/sats';

const CENT = BigInt(1_000_000); // 0.01 DFCN in satoshis
const HALF_CENT = BigInt(500_000);

/**
 * The amount of the other outputs for the small line of a row: to the cent, because the line has
 * to stay short beside the transaction; the exact amount is in the row's title and on the
 * transaction page. An amount under a cent is given exactly, so it never reads as zero.
 */
function shortAmount(sats: bigint): string {
  if (sats < CENT) return formatSats(sats);
  return formatSats(((sats + HALF_CENT) / CENT) * CENT);
}

function outputs(count: number): string {
  return count === 1 ? '1 other output' : `${count} other outputs`;
}

/** "+110,726.64 in 1 other output"; null when the transaction has no other output worth something. */
export function otherOutputsText(split: OutputSplit): string | null {
  if (split.otherCount === 0) return null;
  return `+${shortAmount(split.othersSat)} in ${outputs(split.otherCount)}`;
}

/** The exact figures behind a transfer row, for its title; null when the row already shows everything. */
export function transferRowTitle(split: OutputSplit): string | null {
  if (split.otherCount === 0) return null;
  return [
    `Amount shown: ${formatSats(split.shownSat)} DFCN.`,
    `${outputs(split.otherCount)}: ${formatSats(split.othersSat)} DFCN.`,
    `All outputs: ${formatSats(split.shownSat + split.othersSat)} DFCN.`,
    'The chain does not mark change. An output with clearly more decimals than the others is taken for it.',
  ].join(' ');
}
