import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// The filters above an address's transactions: one kind of them, and the days they are of. The server
// does the filtering; these tests look at what the page asks for and at what it says of the answer.

// A date field asks for its parts in the order of the browser's language; one test types into it. The
// options of the configuration stay: they keep the tests off the internet.
test.use({
  launchOptions: async ({ launchOptions }, use) => {
    await use({ ...launchOptions, args: [...(launchOptions.args ?? []), '--lang=en-US'] });
  },
});

const ADDRESS = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const OTHER = `D${'R'.repeat(33)}`;
const LIST = `/api/address/${ADDRESS}/txs`;
const NOW = 1_798_113_600; // 2026-12-24 12:00:00 UTC
const TOTAL = 1_234;
const PAGE_SIZE = 20;

/** A payment to the address; `n` tells the rows of one answer from those of another. */
function payment(n: number) {
  return {
    txid: n.toString(16).padStart(64, 'a'), blockheight: 190_000 - n, blocktime: NOW - n * 150, isCoinbase: false, confirmations: 3,
    vin: [{ address: OTHER, value: 5, valueSat: '500000000' }],
    vout: [{ value: 4.9999, valueSat: '499990000', scriptPubKey: { type: 'pubkeyhash', addresses: [ADDRESS] } }],
    totalValueIn: 5, totalValueOut: 4.9999, fee: 0.0001, totalValueInSat: '500000000', totalValueOutSat: '499990000', feeSat: '10000',
  };
}

type Asked = Record<string, string>;

/** Opens the address page; `matching` says how many transactions a request finds, or null for a failure. */
async function open(page: Page, path = '', matching: (asked: Asked) => number | null = ({ kind, from, to }) => (kind || from || to ? 45 : TOTAL)) {
  const asked: Asked[] = [];
  const held = { until: Promise.resolve() };
  await stubApi(page, {
    [`/api/address/${ADDRESS}`]: {
      success: true,
      data: { address: ADDRESS, balance: 10, totalReceived: 20, totalSent: 10, txCount: TOTAL, balanceSat: '1000000000', totalReceivedSat: '2000000000', totalSentSat: '1000000000' },
    },
  });
  await page.route((url) => url.pathname === LIST, async (route) => {
    const { limit: _limit, ...query } = Object.fromEntries(new URL(route.request().url()).searchParams);
    asked.push(query);
    await held.until;
    const total = matching(query);
    if (total == null) return route.fulfill({ status: 500, json: { success: false, error: { code: 'INTERNAL', message: 'Filter test: this list fails' } } });
    const pageNumber = Number(query.page);
    const first = (pageNumber - 1) * PAGE_SIZE + (query.kind ? 1_000 : 0);
    const count = Math.max(0, Math.min(PAGE_SIZE, total - (pageNumber - 1) * PAGE_SIZE));
    return route.fulfill({ json: {
      success: true, data: Array.from({ length: count }, (_, index) => payment(first + index)),
      pagination: { page: pageNumber, limit: PAGE_SIZE, total, pages: Math.ceil(total / PAGE_SIZE) },
    } });
  });
  await page.goto(`/address/${ADDRESS}${path}`);
  return {
    asked,
    /** Holds every later answer back until the returned function is called. */
    hold() {
      let release!: () => void;
      held.until = new Promise<void>((resolve) => { release = resolve; });
      return release;
    },
  };
}

const kind = (page: Page, name: string) => page.getByRole('group', { name: 'Kind of transaction' }).getByRole('button', { name, exact: true });
const day = (page: Page, name: 'From' | 'To') => page.getByLabel(name, { exact: true });
const rows = (page: Page) => page.locator('.address-tx-rows > li');
const found = (page: Page) => page.locator('.address-tx-found');
const pageLabel = (page: Page) => page.getByRole('navigation', { name: 'Address transaction pages' }).locator('.pager-label');
const search = (page: Page) => new URL(page.url()).search;

test('a kind and days narrow the list, count what matches, and stay in the URL @smoke', async ({ page }) => {
  const { asked } = await open(page);
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  await expect(kind(page, 'All')).toHaveAttribute('aria-pressed', 'true');
  await expect(found(page)).toHaveText('');
  await expect(page.locator('.searchv2-address-total')).toHaveText('1,234 total transactions');
  await expect(page.getByRole('button', { name: 'Clear filters' })).toHaveCount(0);

  await kind(page, 'Stakes').click();
  await expect(kind(page, 'Stakes')).toHaveAttribute('aria-pressed', 'true');
  await expect(kind(page, 'All')).toHaveAttribute('aria-pressed', 'false');
  await expect(found(page)).toHaveText('45 matching transactions');
  // The address still has as many transactions as before.
  await expect(page.locator('.searchv2-address-total')).toHaveText('1,234 total transactions');
  await expect(pageLabel(page)).toHaveText('Page 1 of 3');
  expect(search(page)).toBe('?kind=stake');

  await day(page, 'From').fill('2026-12-01');
  await expect.poll(() => search(page)).toBe('?kind=stake&from=2026-12-01');
  await day(page, 'To').fill('2026-12-24');
  await expect.poll(() => search(page)).toBe('?kind=stake&from=2026-12-01&to=2026-12-24');
  await expect(found(page)).toHaveText('45 matching transactions');
  expect(asked).toEqual([
    { page: '1' }, { page: '1', kind: 'stake' }, { page: '1', kind: 'stake', from: '2026-12-01' }, { page: '1', kind: 'stake', from: '2026-12-01', to: '2026-12-24' },
  ]);

  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(kind(page, 'All')).toHaveAttribute('aria-pressed', 'true');
  await expect(day(page, 'From')).toHaveValue('');
  await expect(day(page, 'To')).toHaveValue('');
  await expect(found(page)).toHaveText('');
  expect(search(page)).toBe('');
});

test('another filter starts on its first page, with nothing of the list before it @smoke', async ({ page }) => {
  const { asked, hold } = await open(page);
  await expect(pageLabel(page)).toHaveText('Page 1 of 62');
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(pageLabel(page)).toHaveText('Page 2 of 62');

  const release = hold();
  await kind(page, 'Received').click();
  // The rows of the list before are not shown under the new filter, not even while it loads.
  await expect(page.getByText('Loading transactions for this address...')).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await expect(pageLabel(page)).toHaveCount(0);
  release();
  await expect(pageLabel(page)).toHaveText('Page 1 of 3');
  expect(asked.at(-1)).toEqual({ page: '1', kind: 'received' });

  // A page turn inside the filtered list keeps its rows on screen, as in any other list.
  const releasePage = hold();
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.locator('.address-tx-rows')).toHaveAttribute('aria-busy', 'true');
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  releasePage();
  await expect(pageLabel(page)).toHaveText('Page 2 of 3');
  expect(asked.at(-1)).toEqual({ page: '2', kind: 'received' });

  // Back to the whole list: its first page too, not the second that was left.
  await kind(page, 'All').click();
  await expect(pageLabel(page)).toHaveText('Page 1 of 62');
});

test('the filter of a shared link is taken over, and survives a look at one of its transactions @smoke', async ({ page }) => {
  const { asked } = await open(page, '?kind=sent&from=2026-11-01&to=2026-11-30');
  await expect(found(page)).toHaveText('45 matching transactions');
  await expect(kind(page, 'Sent')).toHaveAttribute('aria-pressed', 'true');
  await expect(day(page, 'From')).toHaveValue('2026-11-01');
  await expect(day(page, 'To')).toHaveValue('2026-11-30');
  // Nothing was asked for without the filter first.
  expect(asked).toEqual([{ page: '1', kind: 'sent', from: '2026-11-01', to: '2026-11-30' }]);

  await rows(page).first().getByRole('link').first().click();
  await expect(page).toHaveURL(/\/tx\//);
  await page.goBack();
  await expect(kind(page, 'Sent')).toHaveAttribute('aria-pressed', 'true');
  await expect(day(page, 'To')).toHaveValue('2026-11-30');
});

test('what makes no sense in the URL filters nothing @smoke', async ({ page }) => {
  const { asked } = await open(page, '?kind=spent&from=2026-02-30&to=0202-12-01');
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  await expect(kind(page, 'All')).toHaveAttribute('aria-pressed', 'true');
  await expect(day(page, 'From')).toHaveValue('');
  expect(asked).toEqual([{ page: '1' }]);
});

test('a filter that finds nothing says so, and one that fails is not taken for an empty list @smoke', async ({ page }) => {
  await open(page, '?kind=reward', ({ kind: asked }) => (asked === 'reward' ? 0 : asked === 'sent' ? null : TOTAL));
  await expect(page.getByText('No transaction of this address matches the filters.')).toBeVisible();
  await expect(found(page)).toHaveText('0 matching transactions');
  await expect(page.locator('.searchv2-address-total')).toHaveText('1,234 total transactions');
  // Somebody who stakes would look for the stakes' rewards here.
  const hint = page.getByText('What a stake earned is listed with the stakes.');
  await expect(hint).toBeVisible();

  await kind(page, 'Sent').click();
  await expect(hint).toHaveCount(0);
  await expect(page.getByText('Transactions could not be loaded')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('No transaction of this address matches the filters.')).toHaveCount(0);
  await expect(found(page)).toHaveText('');
  // The way back is there.
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
});

test('a period that ends before it starts is explained, not asked for @smoke', async ({ page }) => {
  const { asked } = await open(page, '?from=2026-12-10');
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  await day(page, 'To').fill('2026-12-01');
  await expect(page.getByText('The period ends before it starts.')).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByText('Loading transactions for this address...')).toHaveCount(0);
  await expect(pageLabel(page)).toHaveCount(0);
  expect(asked).toEqual([{ page: '1', from: '2026-12-10' }]);

  await day(page, 'To').fill('2026-12-20');
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  expect(asked.at(-1)).toEqual({ page: '1', from: '2026-12-10', to: '2026-12-20' });
});

test('a date is taken over once it is whole, not after each key @smoke', async ({ page }) => {
  const { asked } = await open(page);
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
  // Month, day and year, one key at a time; the year passes through 0002, 0020 and 0202, and the
  // visitor stops to think after its first digit.
  await day(page, 'From').focus();
  await page.keyboard.type('12012', { delay: 30 });
  await page.waitForTimeout(800);
  expect(search(page)).toBe('');
  await page.keyboard.type('026', { delay: 30 });
  await expect.poll(() => search(page)).toBe('?from=2026-12-01');
  expect(asked).toEqual([{ page: '1' }, { page: '1', from: '2026-12-01' }]);

  // The month again, from December to November: January, its first digit, is not asked for.
  await day(page, 'From').blur();
  await day(page, 'From').focus();
  await page.keyboard.type('11', { delay: 30 });
  await expect.poll(() => search(page)).toBe('?from=2026-11-01');
  expect(asked.at(-1)).toEqual({ page: '1', from: '2026-11-01' });
  expect(asked).toHaveLength(3);

  // Taking one part of the date away is no choice yet; leaving the field puts the day back.
  await page.keyboard.press('Backspace');
  await expect(day(page, 'From')).toHaveValue('');
  await page.waitForTimeout(800);
  expect(search(page)).toBe('?from=2026-11-01');
  await day(page, 'From').blur();
  await expect(day(page, 'From')).toHaveValue('2026-11-01');
  expect(search(page)).toBe('?from=2026-11-01');
});

test('clearing the filters also takes back a date that was typed a moment before @smoke', async ({ page }) => {
  const { asked } = await open(page, '?kind=stake');
  await expect(found(page)).toHaveText('45 matching transactions');
  await day(page, 'To').fill('2026-12-24');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(day(page, 'To')).toHaveValue('');
  // Longer than the pause after typing: the date does not come back.
  await page.waitForTimeout(800);
  await expect(day(page, 'To')).toHaveValue('');
  expect(search(page)).toBe('');
  expect(asked.at(-1)).toEqual({ page: '1' });
});

test('the listed transactions can be downloaded as a file, with the same filter @smoke', async ({ page }) => {
  const file = page.getByRole('link', { name: /Download CSV/ });
  const path = `/api/v1/address/${ADDRESS}/export.csv`;
  await open(page, '', ({ kind: asked }) => (asked === 'stake' ? 10_001 : asked === 'sent' ? 10_000 : asked === 'reward' ? 0 : TOTAL));
  await expect(file).toHaveAttribute('href', path);
  await expect(file).toHaveAttribute('download', '');

  await kind(page, 'Sent').click();
  await day(page, 'From').fill('2026-12-01');
  await expect(file).toHaveAttribute('href', `${path}?kind=sent&from=2026-12-01`);
  await expect(file).toHaveText('Download CSV');
  // A file holds 10,000 lines: the link says so before the download, not only the file after it.
  await kind(page, 'Stakes').click();
  await expect(file).toHaveText('Download CSV (newest 10,000)');
  await kind(page, 'Rewards').click();
  await expect(found(page)).toHaveText('0 matching transactions');
  await expect(file).toHaveCount(0);

  // The browser saves the answer and stays on the page.
  await page.getByRole('button', { name: 'Clear filters' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), file.click()]);
  expect(new URL(download.url()).pathname).toBe(path);
  await expect(rows(page)).toHaveCount(PAGE_SIZE);
});

test('the filters fit the page, on a phone too @smoke', async ({ page }) => {
  await open(page, '?kind=received&from=2026-11-01&to=2026-11-30');
  await expect(found(page)).toHaveText('45 matching transactions');
  const problems = await page.locator('.address-tx-filters').evaluate((bar) => {
    const card = bar.closest('.card')!.getBoundingClientRect();
    const parts = Array.from(bar.querySelectorAll('button, input, a, .address-tx-found, .address-tx-days-zone'), (part) => part.getBoundingClientRect());
    const outside = parts.filter((part) => part.left < card.left || part.right > card.right).length;
    const overlapping = parts.flatMap((a, i) => parts.slice(i + 1).filter((b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)).length;
    return { outside, overlapping };
  });
  expect(problems).toEqual({ outside: 0, overlapping: 0 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
