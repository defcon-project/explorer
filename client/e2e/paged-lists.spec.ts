import { expect, test, type Locator, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// The Rich List, a block's transactions and an address's transactions are paged by number. While a
// page is on its way the rows of the page before stay on screen under their own page number. A
// request that fails says so instead of showing an empty list, and a refresh that fails keeps the
// rows on screen with their age. These tests hold answers back or fail them.

const NOW = 1_788_609_600; // 2026-09-05 12:00:00 UTC
const LAST_PAGE = 3;
const HEIGHT = 123_456;
const ADDRESS = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const OTHER = `D${'R'.repeat(33)}`;

type Json = Record<string, unknown>;

interface PagedCase {
  name: string;
  path: string;
  /** The pathname of the list requests; the page they ask for is their `page` parameter. */
  endpoint: string;
  pageSize: number;
  /** Answers the page needs besides the list. */
  others: Record<string, Json>;
  row(pageNumber: number, index: number): Json;
  /** Something the first row of a page shows, and no other page's first row. */
  firstRowShows(firstRow: Locator, pageNumber: number): Promise<void>;
  rows(page: Page): Locator;
  rowsBox(page: Page): Locator;
  pagerName: string;
  /** How long the page waits before it asks for the list again, with no realtime connection. */
  refreshMs: number;
  loadingText: string;
  emptyText: string;
  failedTitle: string;
}

const txid = (pageNumber: number, index: number) => `${pageNumber}${String(index).padStart(3, '0')}`.padStart(64, 'a');

const RICH_LIST: PagedCase = {
  name: 'Rich List',
  path: '/richlist',
  endpoint: '/api/richlist',
  pageSize: 100,
  others: {
    '/api/richlist/distribution': {
      success: true,
      data: { totalAddresses: 1234, moneySupply: 1_000_000, top10: { balance: 1, percentage: 40 }, top100: { balance: 1, percentage: 75 } },
    },
  },
  row: (pageNumber, index) => {
    const rank = (pageNumber - 1) * 100 + index + 1;
    return { rank, address: `D${String(rank).padStart(33, 'x')}`, balance: 1000 - rank, txCount: 3, lastSeen: NOW };
  },
  firstRowShows: (firstRow, pageNumber) => expect(firstRow.locator('.badge')).toHaveText(`#${(pageNumber - 1) * 100 + 1}`),
  rows: (page) => page.locator('tbody tr'),
  rowsBox: (page) => page.locator('.table-wrapper'),
  pagerName: 'Rich list pages',
  refreshMs: 90_000,
  loadingText: 'Loading rich list...',
  emptyText: 'No addresses with balance found yet',
  failedTitle: 'The rich list could not be loaded',
};

const BLOCK_TXS: PagedCase = {
  name: 'Block transactions',
  path: `/block/${HEIGHT}`,
  endpoint: `/api/block/${HEIGHT}/txs`,
  pageSize: 20,
  others: {
    [`/api/block/${HEIGHT}`]: {
      success: true,
      data: {
        hash: 'a'.repeat(64), height: HEIGHT, confirmations: 1, size: 538, version: 0x20000000, merkleroot: 'b'.repeat(64),
        time: NOW, mediantime: NOW, nonce: 0, bits: '190a969d', difficulty: 400_000_000, chainwork: '0', nTx: 60,
        rewardSat: 1_050_000_000_000, totalValueOutSat: 0, txids: [], reward: 10_500, totalValueOut: 0,
        previousblockhash: 'e'.repeat(64),
      },
    },
  },
  row: (pageNumber, index) => ({ txid: txid(pageNumber, index), totalValueOut: 12.5, fee: 0.0001, size: 225, isCoinbase: false }),
  firstRowShows: (firstRow, pageNumber) => expect(firstRow.locator(`a[href="/tx/${txid(pageNumber, 0)}"]`)).toHaveCount(1),
  rows: (page) => page.locator('tbody tr'),
  rowsBox: (page) => page.locator('.table-wrapper'),
  pagerName: 'Transaction pages',
  refreshMs: 15_000,
  loadingText: 'Loading transactions...',
  emptyText: 'No transactions found in this block.',
  failedTitle: 'Transactions could not be loaded',
};

function addressTx(id: string) {
  const output = (n: number, value: number, address: string) => ({
    n, value, valueSat: String(Math.round(value * 1e8)), scriptPubKey: { asm: '', hex: '', type: 'pubkeyhash', addresses: [address] },
  });
  return {
    txid: id, blockhash: 'a'.repeat(64), blockheight: HEIGHT, blocktime: NOW, version: 3, size: 225, locktime: 0,
    vin: [{ txid: 'f'.repeat(64), vout: 0, sequence: 0, address: ADDRESS, value: 15, valueSat: '1500000000' }],
    vout: [output(0, 10, OTHER), output(1, 4.9999, ADDRESS)],
    totalValueIn: 15, totalValueOut: 14.9999, fee: 0.0001,
    totalValueInSat: '1500000000', totalValueOutSat: '1499990000', feeSat: '10000',
    isCoinbase: false, confirmations: 3,
  };
}

const ADDRESS_TXS: PagedCase = {
  name: 'Address transactions',
  path: `/address/${ADDRESS}`,
  endpoint: `/api/address/${ADDRESS}/txs`,
  pageSize: 20,
  others: {
    [`/api/address/${ADDRESS}`]: {
      success: true,
      data: {
        address: ADDRESS, balance: 4.9999, totalReceived: 19.9999, totalSent: 15, txCount: 60,
        balanceSat: '499990000', totalReceivedSat: '1999990000', totalSentSat: '1500000000',
      },
    },
  },
  row: (pageNumber, index) => addressTx(txid(pageNumber, index)),
  firstRowShows: (firstRow, pageNumber) => expect(firstRow.locator(`a[href="/tx/${txid(pageNumber, 0)}"]`)).toHaveCount(1),
  rows: (page) => page.locator('.address-tx-rows > li'),
  rowsBox: (page) => page.locator('.address-tx-rows'),
  pagerName: 'Address transaction pages',
  refreshMs: 15_000,
  loadingText: 'Loading transactions for this address...',
  emptyText: 'No transactions found for this address yet.',
  failedTitle: 'Transactions could not be loaded',
};

/** Serves the list page by page. A held page waits for its release; a failing page answers 500. */
async function serveList(page: Page, list: PagedCase, others: Record<string, Json> = list.others) {
  const asked = new Map<number, number>();
  const failing = new Set<number>();
  const held = new Map<number, Promise<void>>();
  let empty = false;

  await stubApi(page, others);
  await page.route((url) => url.pathname === list.endpoint, async (route) => {
    const pageNumber = Number(new URL(route.request().url()).searchParams.get('page') ?? '1');
    asked.set(pageNumber, (asked.get(pageNumber) ?? 0) + 1);
    await held.get(pageNumber);
    if (failing.has(pageNumber)) {
      return route.fulfill({ status: 500, json: { success: false, error: { code: 'INTERNAL', message: 'Paged list test: this page fails' } } });
    }
    if (empty) {
      return route.fulfill({ json: { success: true, data: [], pagination: { page: 1, limit: list.pageSize, total: 0, pages: 0 } } });
    }
    return route.fulfill({ json: {
      success: true,
      data: Array.from({ length: list.pageSize }, (_, index) => list.row(pageNumber, index)),
      pagination: { page: pageNumber, limit: list.pageSize, total: list.pageSize * LAST_PAGE, pages: LAST_PAGE },
    } });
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

function pager(page: Page, list: PagedCase) {
  const nav = page.getByRole('navigation', { name: list.pagerName });
  return {
    nav,
    previous: nav.getByRole('button', { name: 'Previous page' }),
    next: nav.getByRole('button', { name: 'Next page' }),
    label: nav.locator('.pager-label'),
    status: page.getByRole('status').filter({ hasText: 'Loading page' }),
    firstRow: list.rows(page).first(),
  };
}

for (const list of [RICH_LIST, BLOCK_TXS, ADDRESS_TXS]) {
  test(`${list.name}: pressing Next twice on a slow page turns one page, and the page number is that of the rows on screen @smoke`, async ({ page }) => {
    const served = await serveList(page, list);
    const releaseSecondPage = served.hold(2);
    await page.goto(list.path);
    const { next, label, status, firstRow } = pager(page, list);
    await list.firstRowShows(firstRow, 1);
    await expect(label).toHaveText('Page 1 of 3');

    await next.dblclick();

    // The second page is on its way: the rows are still the first page's, and the pager says so.
    await expect.poll(() => served.asked(2)).toBeGreaterThan(0);
    await expect(status).toHaveText('Loading page 2...');
    await expect(label).toHaveText('Page 1 of 3');
    await list.firstRowShows(firstRow, 1);
    await expect(list.rowsBox(page)).toHaveAttribute('aria-busy', 'true');

    releaseSecondPage();
    await expect(label).toHaveText('Page 2 of 3');
    await list.firstRowShows(firstRow, 2);
    await expect(status).toHaveCount(0);
    await expect(list.rowsBox(page)).toHaveAttribute('aria-busy', 'false');
    // The second press asked for the second page again, not for the third.
    await settle();
    expect(served.asked(3)).toBe(0);
  });

  test(`${list.name}: turning back to a page seen a moment ago shows it at once, without asking for it again @smoke`, async ({ page }) => {
    // No realtime connection: the page's own refresh timer is far off for this short test.
    await page.routeWebSocket('**/ws', (socket) => socket.close());
    const served = await serveList(page, list);
    await page.goto(list.path);
    const { next, previous, label, firstRow } = pager(page, list);
    await list.firstRowShows(firstRow, 1);
    await next.click();
    await expect(label).toHaveText('Page 2 of 3');
    await list.firstRowShows(firstRow, 2);

    const before = served.asked(1);
    await previous.click();
    await expect(label).toHaveText('Page 1 of 3');
    await list.firstRowShows(firstRow, 1);
    // The answer of a few seconds ago is fresh enough: the site's usual 45 seconds hold here too.
    await settle();
    expect(served.asked(1)).toBe(before);
  });

  test(`${list.name}: a first page that fails to load says so, not that the list is empty @smoke`, async ({ page }) => {
    const served = await serveList(page, list);
    served.fail(1);
    await page.goto(list.path);

    await expect(page.getByText(list.failedTitle)).toBeVisible();
    await expect(page.getByText(list.emptyText)).toHaveCount(0);
    await expect(list.rows(page)).toHaveCount(0);

    served.mend(1);
    await page.getByRole('button', { name: 'Try again' }).click();
    await list.firstRowShows(pager(page, list).firstRow, 1);
    await expect(page.getByText(list.failedTitle)).toHaveCount(0);
  });

  test(`${list.name}: a later page that fails says so, under its own number, with the way back @smoke`, async ({ page }) => {
    const served = await serveList(page, list);
    served.fail(2);
    await page.goto(list.path);
    const { previous, next, label, firstRow } = pager(page, list);
    await list.firstRowShows(firstRow, 1);

    await next.click();
    await expect(page.getByText(list.failedTitle)).toBeVisible();
    await expect(list.rows(page)).toHaveCount(0);
    await expect(label).toHaveText('Page 2 of 3');

    await previous.click();
    await expect(label).toHaveText('Page 1 of 3');
    await list.firstRowShows(firstRow, 1);
    await expect(page.getByText(list.failedTitle)).toHaveCount(0);
  });

  test(`${list.name}: trying a failed later page again keeps the page number with the rows on screen @smoke`, async ({ page }) => {
    const served = await serveList(page, list);
    served.fail(2);
    await page.goto(list.path);
    const { next, label, status, firstRow } = pager(page, list);
    await list.firstRowShows(firstRow, 1);
    await next.click();
    await expect(page.getByText(list.failedTitle)).toBeVisible();

    served.mend(2);
    const releaseSecondPage = served.hold(2);
    await page.getByRole('button', { name: 'Try again' }).click();
    // While it is on its way the first page's rows stand in for it, under their own number.
    await expect(status).toHaveText('Loading page 2...');
    await expect(label).toHaveText('Page 1 of 3');
    await list.firstRowShows(firstRow, 1);
    await expect(page.getByText(list.failedTitle)).toHaveCount(0);

    releaseSecondPage();
    await expect(label).toHaveText('Page 2 of 3');
    await list.firstRowShows(firstRow, 2);
    await expect(status).toHaveCount(0);
  });

  test(`${list.name}: a refresh that fails keeps the rows on screen and says how old they are @smoke`, async ({ page }) => {
    await page.clock.install();
    // Without the realtime connection the page asks again on its own timer.
    await page.routeWebSocket('**/ws', (socket) => socket.close());
    const served = await serveList(page, list);
    await page.goto(list.path);
    await expect(list.rows(page)).toHaveCount(list.pageSize);
    await page.clock.runFor(1_000);
    await settle();
    await expect(page.getByText('Could not refresh')).toHaveCount(0);

    served.fail(1);
    const before = served.asked(1);
    await page.clock.runFor(list.refreshMs);
    await expect.poll(() => served.asked(1)).toBeGreaterThan(before);
    // A failed request is tried once more, a second later; after that the refresh has failed.
    await page.clock.runFor(2_000);
    await expect.poll(() => served.asked(1)).toBeGreaterThan(before + 1);
    await settle();
    await page.clock.runFor(100);

    await expect(list.rows(page)).toHaveCount(list.pageSize);
    await expect(page.getByText(list.failedTitle)).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'Could not refresh. Showing data from' })).toBeVisible();

    // The next refresh that works takes the note away.
    served.mend(1);
    await page.clock.runFor(list.refreshMs);
    await settle();
    await page.clock.runFor(100);
    await expect(page.getByText('Could not refresh')).toHaveCount(0);
    await expect(list.rows(page)).toHaveCount(list.pageSize);
  });

  test(`${list.name}: an answer without rows is an empty list, not a failure @smoke`, async ({ page }) => {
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
    await expect(pager(page, list).nav).toHaveCount(0);
  });
}

test('Rich List: without the supply and the distribution the shares are N/A, not shares of 1 DFCN @smoke', async ({ page }) => {
  // The stub answers 503 to the statistics and the distribution; only the list arrives.
  await serveList(page, RICH_LIST, {});
  await page.goto('/richlist');
  await RICH_LIST.firstRowShows(pager(page, RICH_LIST).firstRow, 1);

  const card = (label: string) => page.locator('.stat-card').filter({ has: page.locator('.stat-label', { hasText: label }) });
  await expect(card('Total Addresses').locator('.stat-value')).toHaveText('N/A');
  await expect(card('Circulating Supply').locator('.stat-value')).toHaveText('N/A');
  await expect(card('Circulating Supply')).not.toContainText('DFCN');
  await expect(card('Top 10 Hold').locator('.stat-value')).toHaveText('N/A');
  await expect(card('Top 100 Hold').locator('.stat-value')).toHaveText('N/A');
  await expect(page.locator('tbody')).not.toContainText('%');
  await expect(page.locator('tbody .supply-bar')).toHaveCount(0);
  await expect(page.locator('tbody tr').first().locator('td').nth(3)).toHaveText('N/A');
});

test('Rich List: while the supply is on its way the figures wait, and only a failed answer makes them N/A @smoke', async ({ page }) => {
  await serveList(page, RICH_LIST, {});
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => { answer = resolve; });
  // The statistics and the distribution are held back, then fail.
  await page.route((url) => url.pathname === '/api/stats' || url.pathname === '/api/richlist/distribution', async (route) => {
    await answered;
    await route.fulfill({ status: 503, json: { success: false, error: { code: 'UNAVAILABLE', message: 'Paged list test: held, then failed' } } });
  });
  await page.goto('/richlist');
  await RICH_LIST.firstRowShows(pager(page, RICH_LIST).firstRow, 1);

  const card = (label: string) => page.locator('.stat-card').filter({ has: page.locator('.stat-label', { hasText: label }) });
  const labels = ['Total Addresses', 'Circulating Supply', 'Top 10 Hold', 'Top 100 Hold'];
  const share = page.locator('tbody tr').first().locator('td').nth(3);
  for (const label of labels) await expect(card(label).locator('.stat-value')).toHaveText('…');
  await expect(share).toHaveText('…');

  answer();
  for (const label of labels) await expect(card(label).locator('.stat-value')).toHaveText('N/A');
  await expect(share).toHaveText('N/A');
});

test('Rich List: with the supply from the distribution the shares are shown @smoke', async ({ page }) => {
  // The statistics fail; the distribution's supply of 1,000,000 DFCN stands in for theirs.
  await serveList(page, RICH_LIST);
  await page.goto('/richlist');
  await RICH_LIST.firstRowShows(pager(page, RICH_LIST).firstRow, 1);

  const card = (label: string) => page.locator('.stat-card').filter({ has: page.locator('.stat-label', { hasText: label }) });
  await expect(card('Total Addresses').locator('.stat-value')).toHaveText('1,234');
  await expect(card('Circulating Supply').locator('.stat-value')).toHaveText('1,000,000');
  await expect(card('Top 10 Hold').locator('.stat-value')).toHaveText('40.0%');
  // Rank 1 holds 999 DFCN of 1,000,000.
  await expect(page.locator('tbody tr').first().locator('td').nth(3)).toHaveText('0.10%');
  await expect(page.locator('tbody tr').first().locator('.supply-bar')).toHaveCount(1);
});

// The mempool page is one list without pages, asked again every 15 seconds.

function mempoolTx(index: number) {
  return { txid: txid(9, index), totalValueOut: 3.5, fee: 0.0001, size: 225, time: NOW - 30 };
}

async function serveMempool(page: Page) {
  let asked = 0;
  let failing = false;
  let held: Promise<void> | null = null;
  await stubApi(page);
  await page.route((url) => url.pathname === '/api/mempool', async (route) => {
    asked += 1;
    if (held) await held;
    if (failing) return route.fulfill({ status: 500, json: { success: false, error: { code: 'INTERNAL', message: 'Mempool test: failing' } } });
    return route.fulfill({ json: { success: true, data: {
      info: { size: 3, bytes: 675, usage: 2000, maxmempool: 300_000_000, mempoolminfee: 0.00001, minrelaytxfee: 0.00001 },
      txs: [mempoolTx(0), mempoolTx(1), mempoolTx(2)],
    } } });
  });
  return {
    asked: () => asked,
    fail: () => { failing = true; },
    mend: () => { failing = false; },
    hold() {
      let release!: () => void;
      held = new Promise<void>((resolve) => { release = resolve; });
      return () => {
        held = null;
        release();
      };
    },
  };
}

const mempoolStat = (page: Page, label: string) =>
  page.locator('.mempool-stat').filter({ has: page.locator('.mempool-stat-label', { hasText: label }) }).locator('.mempool-stat-value');

test('Mempool: the rows stay on screen while a refresh is on its way @smoke', async ({ page }) => {
  await page.clock.install();
  await page.routeWebSocket('**/ws', (socket) => socket.close());
  const served = await serveMempool(page);
  await page.goto('/mempool');
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await page.clock.runFor(1_000);
  await settle();

  const release = served.hold();
  const before = served.asked();
  await page.clock.runFor(15_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before);
  await settle();
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await expect(page.getByText('Loading mempool…')).toHaveCount(0);
  await expect(mempoolStat(page, 'Pending TXs')).toHaveText('3');
  release();
});

test('Mempool: a first load that fails shows N/A, not an empty mempool, and a way to try again @smoke', async ({ page }) => {
  const served = await serveMempool(page);
  served.fail();
  await page.goto('/mempool');

  await expect(page.getByText('The mempool could not be loaded')).toBeVisible();
  await expect(page.getByText('Mempool is currently empty')).toHaveCount(0);
  await expect(mempoolStat(page, 'Pending TXs')).toHaveText('N/A');
  await expect(mempoolStat(page, 'Mempool Size')).toHaveText('N/A');

  served.mend();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await expect(mempoolStat(page, 'Pending TXs')).toHaveText('3');
});

test('Mempool: a refresh that fails keeps the rows on screen and says how old they are @smoke', async ({ page }) => {
  await page.clock.install();
  await page.routeWebSocket('**/ws', (socket) => socket.close());
  const served = await serveMempool(page);
  await page.goto('/mempool');
  await expect(page.locator('tbody tr')).toHaveCount(3);
  await page.clock.runFor(1_000);
  await settle();

  served.fail();
  const before = served.asked();
  await page.clock.runFor(15_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before);
  await page.clock.runFor(2_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before + 1);
  await settle();
  await page.clock.runFor(100);

  await expect(page.locator('tbody tr')).toHaveCount(3);
  await expect(page.getByText('The mempool could not be loaded')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Could not refresh. Showing data from' })).toBeVisible();
  await expect(mempoolStat(page, 'Pending TXs')).toHaveText('3');
});
