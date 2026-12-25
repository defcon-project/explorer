/** The kinds the server sorts an address's transactions into; `docs/api.md` says what each one holds. */
export const TX_KINDS = ['received', 'sent', 'stake', 'reward'] as const;
export type TxKindFilter = (typeof TX_KINDS)[number];

/** Which of an address's transactions are listed. A part that is left out filters nothing. */
export interface AddressTxFilter {
  kind?: TxKindFilter;
  /** Days in UTC such as "2026-12-31"; both belong to the period. */
  from?: string;
  to?: string;
}

/** The earliest day a visitor can mean; while a year is being typed, the field gives years like 0202. */
export const FIRST_DAY = '2000-01-01';

/** Whether the text is a day of the calendar, no earlier than any chain. */
export function isDay(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text < FIRST_DAY) return false;
  const time = Date.parse(`${text}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(text);
}

/** Reads the filter from the page's URL. What makes no sense there filters nothing. */
export function readTxFilter(params: URLSearchParams): AddressTxFilter {
  const kind = TX_KINDS.find((value) => value === params.get('kind'));
  const [from, to] = [params.get('from') ?? '', params.get('to') ?? ''];
  return { ...(kind && { kind }), ...(isDay(from) && { from }), ...(isDay(to) && { to }) };
}

/** The URL's parameters with this filter in them; the others stay as they are. */
export function writeTxFilter(params: URLSearchParams, filter: AddressTxFilter): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of ['kind', 'from', 'to'] as const) {
    const value = filter[key];
    if (value) next.set(key, value);
    else next.delete(key);
  }
  return next;
}

export function isFiltered({ kind, from, to }: AddressTxFilter): boolean {
  return Boolean(kind || from || to);
}

/** A period that ends before it starts has no transactions, and the server refuses it. */
export function endsBeforeItStarts({ from, to }: AddressTxFilter): boolean {
  return Boolean(from && to && from > to);
}
