import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// The Blocks and Transactions pages turn pages with a cursor: each answer names where the next page
// starts. While a page is on its way the rows of the page before it stay on screen. These tests hold
// an answer back or fail it, and check that the page number always belongs to the rows on screen.

const PAGE_SIZE = 20;
const TIP = 170_000;
const NOW = 1_788_609_600; // 2026-09-05 12:00:00 UTC
const LAST_PAGE = 3;

/** The height of the first row of a page; both lists show it in that row. */
const topHeight = (pageNumber: number) => TIP - (pageNumber - 1) * PAGE_SIZE;
const topHeightText = (pageNumber: number) => topHeight(pageNumber).toLocaleString('en-US');
/** The last row of page N has this height, and the cursor of page N + 1 carries it. */
const pageOfCursorHeight = (height: number) => (TIP - height + 1) / PAGE_SIZE + 1;

interface ListCase {
  name: string;
  path: string;
  endpoint: string;
  /** The page a request asks for, read from its cursor. */
  pageOf(url: URL): number;
  answer(pageNumber: number): Record<string, unknown>;
  loadingText: string;
  emptyText: string;
  failedTitle: string;
}

const heights = (pageNumber: number) => Array.from({ length: PAGE_SIZE }, (_, n) => topHeight(pageNumber) - n);

const BLOCKS: ListCase = {
  name: 'Blocks',
  path: '/blocks',
  endpoint: '/api/blocks',
  pageOf: (url) => {
    const cursor = url.searchParams.get('cursorHeight');
    return cursor == null ? 1 : pageOfCursorHeight(Number(cursor));
  },
  answer: (pageNumber) => ({
    success: true,
    data: heights(pageNumber).map((height) => ({
      hash: `${height}`.padStart(64, 'b'), height, time: NOW - (TIP - height) * 150, nTx: 2, difficulty: 1,
      totalValueOut: 10_500, producer: { address: 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf', kind: 'staker' },
    })),
    cursor: {
      mode: 'cursor',
      hasMore: pageNumber < LAST_PAGE,
      next: pageNumber < LAST_PAGE ? { cursorHeight: topHeight(pageNumber) - PAGE_SIZE + 1 } : null,
    },
  }),
  loadingText: 'Loading blocks...',
  emptyText: 'No blocks available yet.',
  failedTitle: 'Blocks could not be loaded',
};

const TRANSACTIONS: ListCase = {
  name: 'Transactions',
  path: '/txs',
  endpoint: '/api/txs',
  pageOf: (url) => {
    const cursor = url.searchParams.get('cursorBlockheight');
    return cursor == null ? 1 : pageOfCursorHeight(Number(cursor));
  },
  answer: (pageNumber) => ({
    success: true,
    data: heights(pageNumber).map((height) => ({
      txid: `${height}`.padStart(64, 'a'), blockheight: height, blocktime: NOW - (TIP - height) * 150,
      totalValueOut: 12.5, fee: 0.0001, isCoinbase: false,
    })),
    cursor: {
      mode: 'cursor',
      hasMore: pageNumber < LAST_PAGE,
      next: pageNumber < LAST_PAGE
        ? { cursorBlockheight: topHeight(pageNumber) - PAGE_SIZE + 1, cursorId: `${pageNumber}`.padStart(24, '0') }
        : null,
    },
  }),
  loadingText: 'Loading transactions...',
  emptyText: 'No transactions found yet.',
  failedTitle: 'Transactions could not be loaded',
};

/** Serves the list page by page. A held page waits for `release`; a failing page answers 503. */
async function serveList(page: Page, list: ListCase) {
  const asked = new Map<number, number>();
  const failing = new Set<number>();
  const held = new Map<number, Promise<void>>();
  let empty = false;

  await stubApi(page);
  await page.route(`**${list.endpoint}?*`, async (route) => {
    const pageNumber = list.pageOf(new URL(route.request().url()));
    asked.set(pageNumber, (asked.get(pageNumber) ?? 0) + 1);
    await held.get(pageNumber);
    if (failing.has(pageNumber)) {
      return route.fulfill({ status: 503, json: { success: false, error: { message: 'List test: this page fails' } } });
    }
    if (empty) return route.fulfill({ json: { success: true, data: [], cursor: { mode: 'cursor', hasMore: false, next: null } } });
    return route.fulfill({ json: list.answer(pageNumber) });
  });

  return {
    asked: (pageNumber: number) => asked.get(pageNumber) ?? 0,
    fail: (pageNumber: number) => failing.add(pageNumber),
    mend: (pageNumber: number) => failing.delete(pageNumber),
    serveNoRows: () => { empty = true; },
    /** Holds the answers for this page back until the returned function is called. */
    hold(pageNumber: number) {
      let release!: () => void;
      held.set(pageNumber, new Promise<void>((resolve) => { release = resolve; }));
      return () => {
        held.delete(pageNumber);
        release();
      };
    },
  };
}

// An answer reaches the page a moment after the route sent it; give it that moment before looking.
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

function pager(page: Page) {
  const buttons = page.locator('.pagination button');
  return {
    previous: buttons.first(),
    next: buttons.last(),
    label: page.locator('.pagination span').first(),
    firstRow: page.locator('tbody tr').first(),
    rows: page.locator('tbody tr'),
  };
}

for (const list of [BLOCKS, TRANSACTIONS]) {
  test(`${list.name}: pressing Next twice on a slow answer turns one page, and the page number is that of the rows on screen @smoke`, async ({ page }) => {
    const served = await serveList(page, list);
    const releaseSecondPage = served.hold(2);
    await page.goto(list.path);
    const { previous, next, label, firstRow } = pager(page);
    await expect(firstRow).toContainText(topHeightText(1));
    await expect(label).toHaveText('Page 1');

    await next.dblclick();

    // The second page is on its way: the rows are still the first page's, and the pager says so.
    await expect.poll(() => served.asked(2)).toBeGreaterThan(0);
    await expect(label).toHaveText('Page 1');
    await expect(page.getByRole('status').filter({ hasText: 'Loading page 2' })).toBeVisible();
    await expect(firstRow).toContainText(topHeightText(1));
    await expect(page.locator('.table-wrapper')).toHaveAttribute('aria-busy', 'true');
    await expect(next).toBeDisabled();
    await expect(previous).toBeDisabled();
    // A press that still reaches a button during the load is not a step, in either direction.
    await next.dispatchEvent('click');
    await previous.dispatchEvent('click');

    releaseSecondPage();
    await expect(label).toHaveText('Page 2');
    await expect(firstRow).toContainText(topHeightText(2));
    await expect(page.getByRole('status').filter({ hasText: 'Loading page' })).toHaveCount(0);
    await expect(page.locator('.table-wrapper')).toHaveAttribute('aria-busy', 'false');
    await expect(next).toBeEnabled();
    // The button was inactive, not disabled: the keyboard focus is still on it.
    await expect(next).toBeFocused();
    // The second press did not ask for a third page.
    expect(served.asked(3)).toBe(0);

    // The next turn starts from the second page: while the third loads, the number is the second page's.
    const releaseThirdPage = served.hold(3);
    await next.click();
    await expect(page.getByRole('status').filter({ hasText: 'Loading page 3' })).toBeVisible();
    await expect(label).toHaveText('Page 2');
    await expect(firstRow).toContainText(topHeightText(2));
    releaseThirdPage();
    await expect(label).toHaveText('Page 3');
    await expect(firstRow).toContainText(topHeightText(3));
    await expect(next).toBeDisabled();

    // Two steps forward were taken, so two steps back end on the first page.
    await previous.click();
    await expect(label).toHaveText('Page 2');
    await expect(firstRow).toContainText(topHeightText(2));
    await previous.click();
    await expect(label).toHaveText('Page 1');
    await expect(firstRow).toContainText(topHeightText(1));
    await expect(previous).toBeDisabled();
  });

  test(`${list.name}: a step back to a page that has to be loaded again keeps the pager and the page number @smoke`, async ({ page }) => {
    await page.clock.install();
    await page.routeWebSocket('**/ws', (socket) => socket.close());
    const served = await serveList(page, list);
    await page.goto(list.path);
    const { previous, next, label, firstRow } = pager(page);
    await expect(firstRow).toContainText(topHeightText(1));
    await next.click();
    await expect(label).toHaveText('Page 2');
    await expect(firstRow).toContainText(topHeightText(2));

    // An answer that is not on screen is dropped after five minutes; six pass on the second page.
    await page.clock.fastForward('06:00');
    await settle();
    const askedBefore = served.asked(1);
    const releaseFirstPage = served.hold(1);
    await previous.click();

    // The first page is asked for again; until it arrives the second page's rows stand in for it.
    await expect.poll(() => served.asked(1)).toBeGreaterThan(askedBefore);
    await expect(label).toHaveText('Page 2');
    await expect(page.getByRole('status').filter({ hasText: 'Loading page 1' })).toBeVisible();
    await expect(firstRow).toContainText(topHeightText(2));
    await expect(page.locator('.table-wrapper')).toHaveAttribute('aria-busy', 'true');
    await expect(next).toBeDisabled();
    await expect(previous).toBeDisabled();

    releaseFirstPage();
    await expect(label).toHaveText('Page 1');
    await expect(firstRow).toContainText(topHeightText(1));
    await expect(page.getByRole('status').filter({ hasText: 'Loading page' })).toHaveCount(0);
    await expect(previous).toBeDisabled();
    await expect(next).toBeEnabled();
  });

  test(`${list.name}: a refresh that fails keeps the rows on screen @smoke`, async ({ page }) => {
    await page.clock.install();
    // Without the realtime connection the page asks again every 15 seconds.
    await page.routeWebSocket('**/ws', (socket) => socket.close());
    const served = await serveList(page, list);
    await page.goto(list.path);
    const { rows } = pager(page);
    await expect(rows).toHaveCount(PAGE_SIZE);
    await page.clock.runFor(1_000);
    await settle();

    served.fail(1);
    const before = served.asked(1);
    await page.clock.runFor(15_000);
    await expect.poll(() => served.asked(1)).toBeGreaterThan(before);
    // A failed request is tried once more, a second later; after that the refresh has failed.
    await page.clock.runFor(2_000);
    await expect.poll(() => served.asked(1)).toBeGreaterThan(before + 1);
    await settle();
    await page.clock.runFor(100);

    await expect(rows).toHaveCount(PAGE_SIZE);
    await expect(page.getByText(list.failedTitle)).toHaveCount(0);
  });

  test(`${list.name}: a page that fails to load says so, with another try and the way back @smoke`, async ({ page }) => {
    const served = await serveList(page, list);
    served.fail(2);
    await page.goto(list.path);
    const { previous, next, label, firstRow, rows } = pager(page);
    await expect(firstRow).toContainText(topHeightText(1));

    await next.click();
    await expect(page.getByText(list.failedTitle)).toBeVisible();
    await expect(page.getByText(list.emptyText)).toHaveCount(0);
    await expect(rows).toHaveCount(0);
    await expect(label).toHaveText('Page 2');
    await expect(next).toBeDisabled();

    // Another try, which the server now answers.
    served.mend(2);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(firstRow).toContainText(topHeightText(2));
    await expect(label).toHaveText('Page 2');
    await expect(page.getByText(list.failedTitle)).toHaveCount(0);

    // The way back from a page that failed.
    served.fail(3);
    await next.click();
    await expect(page.getByText(list.failedTitle)).toBeVisible();
    await expect(label).toHaveText('Page 3');
    await previous.click();
    await expect(label).toHaveText('Page 2');
    await expect(firstRow).toContainText(topHeightText(2));
  });

  test(`${list.name}: a first page that fails to load is not shown as an empty chain @smoke`, async ({ page }) => {
    const served = await serveList(page, list);
    served.fail(1);
    await page.goto(list.path);

    await expect(page.getByText(list.failedTitle)).toBeVisible();
    await expect(page.getByText(list.emptyText)).toHaveCount(0);

    served.mend(1);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(pager(page).firstRow).toContainText(topHeightText(1));
    await expect(page.getByText(list.failedTitle)).toHaveCount(0);
  });

  test(`${list.name}: an answer without rows is still an empty list, not a failure @smoke`, async ({ page }) => {
    const served = await serveList(page, list);
    served.serveNoRows();
    const releaseFirstPage = served.hold(1);
    await page.goto(list.path);

    // Until the first answer arrives the list is loading, not empty.
    await expect(page.getByText(list.loadingText)).toBeVisible();
    await expect(page.getByText(list.emptyText)).toHaveCount(0);

    releaseFirstPage();
    await expect(page.getByText(list.emptyText)).toBeVisible();
    await expect(page.getByText(list.loadingText)).toHaveCount(0);
    await expect(page.getByText(list.failedTitle)).toHaveCount(0);
    await expect(page.locator('.pagination')).toHaveCount(0);
  });
}
