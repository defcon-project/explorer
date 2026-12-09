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
