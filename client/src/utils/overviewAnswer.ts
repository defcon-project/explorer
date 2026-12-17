import type { DashboardOverviewView } from '../types/api';

/**
 * Whether a value is an overview the home page can show: it carries the two lists. Anything else
 * that arrives with a 200 (a page from a proxy in front of the API, an answer without data) is
 * not an overview. Taking it for one would show an empty chain.
 */
export function isOverview(value: unknown): value is DashboardOverviewView {
  const lists = (value ?? {}) as { blocks?: unknown; txs?: unknown };
  return Array.isArray(lists.blocks) && Array.isArray(lists.txs);
}

/**
 * The overview as the home page keeps it, with two times by this page's clock: `fetchedAt`, when
 * the answer arrived (or the page read the overview the server put into it), and `dataAt`, when the
 * server built it. The times travel with the rows, so they stay theirs when the realtime connection
 * updates other parts of the kept overview.
 */
export type KeptOverview = DashboardOverviewView & { fetchedAt?: number; dataAt?: number };

/**
 * The overview with its times. The server gives an age, not a time of day, because this page's
 * clock may be off from the server's; anything that is not an age (an older server sends none)
 * dates the rows from when the answer arrived.
 */
export function keptOverview(overview: DashboardOverviewView, arrivedAt: number): KeptOverview {
  const age: unknown = overview.ageSeconds;
  const ageMs = typeof age === 'number' && Number.isFinite(age) && age > 0 ? age * 1000 : 0;
  return { ...overview, fetchedAt: arrivedAt, dataAt: arrivedAt - ageMs };
}
