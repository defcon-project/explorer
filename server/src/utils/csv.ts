/**
 * A text as one cell of a CSV file. A spreadsheet runs a cell that starts like a formula, so such a
 * text gets a leading quote, which keeps it text. Numbers do not come here: a minus sign is theirs.
 */
export function csvText(text: string): string {
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Satoshis as DFCN with all eight decimals, such as "-12.50000000"; nothing for an unknown amount. */
export function csvCoins(sats: bigint | null): string {
  if (sats == null) return '';
  const digits = (sats < 0n ? -sats : sats).toString().padStart(9, '0');
  return `${sats < 0n ? '-' : ''}${digits.slice(0, -8)}.${digits.slice(-8)}`;
}
