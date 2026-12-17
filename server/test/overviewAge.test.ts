import { describe, expect, it } from 'vitest';
import { keptOverview } from '../../client/src/utils/overviewAnswer';
import type { DashboardOverviewView } from '../../client/src/types/api';

// How the home page dates an overview: by the age the server gives, counted back from when this
// page received it. The visitor's clock may be off from the server's, so no time of day crosses.

const ARRIVED = 1_788_609_600_000; // 2026-09-05 12:00:00 UTC by this page's clock
const answer = (extra: Record<string, unknown> = {}) =>
  ({ stats: {}, sync: {}, blocks: [], txs: [], ...extra }) as unknown as DashboardOverviewView;

describe('keptOverview', () => {
  it('dates the rows by the age the server gave, and keeps when the answer arrived', () => {
    const kept = keptOverview(answer({ ageSeconds: 90 }), ARRIVED);
    expect(kept.dataAt).toBe(ARRIVED - 90_000);
    expect(kept.fetchedAt).toBe(ARRIVED);
  });

  it('keeps the rows and the stale mark of the answer', () => {
    const kept = keptOverview(answer({ ageSeconds: 0, stale: true, blocks: [{ height: 1 }] }), ARRIVED);
    expect(kept.stale).toBe(true);
    expect(kept.blocks).toEqual([{ height: 1 }]);
    expect(kept.dataAt).toBe(ARRIVED);
  });

  // An older server sends no age; anything that is not an age counts the same way: the rows are
  // as old as the answer, as before.
  it.each([
    ['no age', {}],
    ['a negative age', { ageSeconds: -5 }],
    ['an age that is not a number', { ageSeconds: '90' }],
    ['an endless age', { ageSeconds: Number.POSITIVE_INFINITY }],
    ['NaN', { ageSeconds: Number.NaN }],
    ['null', { ageSeconds: null }],
  ])('with %s the rows date from when the answer arrived', (_what, extra) => {
    const kept = keptOverview(answer(extra), ARRIVED);
    expect(kept.dataAt).toBe(ARRIVED);
    expect(kept.fetchedAt).toBe(ARRIVED);
  });
});
