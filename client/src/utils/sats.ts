const SATS_PER_COIN = BigInt(100_000_000);
const DIGITS_ONLY = /^\d+$/;

/**
 * An amount in satoshis from the API's exact satoshi string, or from the coin amount when the
 * string is missing; null when there is neither. A large output (the premine holds billions of
 * coins) has more digits than a floating-point number keeps, so the string comes first.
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

/** The same with a sign: "+0.5 DFCN", "-0.0001 DFCN", "0 DFCN". */
export function formatSatsChange(sats: bigint | null): string {
  if (sats == null || sats === BigInt(0)) return formatSatsAmount(sats);
  return sats > 0 ? `+${formatSatsAmount(sats)}` : `-${formatSatsAmount(-sats)}`;
}
