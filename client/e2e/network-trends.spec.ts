import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// The Trends section of the Network page: a small chart for each figure of the finished days, the
// same numbers as a table and as a file, and what is said while the server is still counting them.

const LAST = Date.UTC(2026, 11, 23);
const DAY_MS = 86_400_000;
const dateOf = (daysAgo: number) => new Date(LAST - daysAgo * DAY_MS).toISOString().slice(0, 10);

type Day = Record<string, unknown>;
/** The day `daysAgo` before the last one; its figures follow from its place, so a mix-up shows. */
const day = (daysAgo: number, overrides: Day = {}): Day => ({
  date: dateOf(daysAgo), blocks: 576 - (daysAgo % 7) * 10, longGaps: daysAgo % 5 === 0 ? 1 : 0, longestGapSeconds: 900, difficulty: 400 + (daysAgo % 11), transfers: 100 + daysAgo,
  transferSat: String((1_000 + daysAgo) * 1e8), stakingWallets: 50 + (daysAgo % 6), topFourShare: 40 + (daysAgo % 8), newAddresses: daysAgo % 4, ...overrides,
});
const daily = (days: number, { pending = 0, change = (one: Day) => one }: { pending?: number; change?: (one: Day, daysAgo: number) => Day } = {}) => ({
  success: true,
  data: { from: dateOf(days - 1), to: dateOf(0), pending, series: Array.from({ length: days - pending }, (_, index) => days - pending - 1 - index).map((daysAgo) => change(day(daysAgo), daysAgo)) },
});

/** Opens the Network page; `answer` gives the days of a period, or null for a failure. */
async function open(page: Page, answer: (days: number) => unknown = (days) => daily(days)) {
  const asked: number[] = [];
  await stubApi(page);
  await page.route((url) => url.pathname === '/api/v1/network/daily', (route) => {
    const days = Number(new URL(route.request().url()).searchParams.get('days'));
    asked.push(days);
    const body = answer(days);
    return route.fulfill(body ? { json: body } : { status: 500, json: { success: false } });
  });
  await page.goto('/network');
  await section(page).scrollIntoViewIfNeeded();
  return asked;
}
const section = (page: Page) => page.getByRole('region', { name: 'Trends' });
const chart = (page: Page, title: string) => section(page).locator('.trend').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
const readout = (page: Page, title: string) => chart(page, title).locator('.trend-readout');
const period = (page: Page, name: string) => section(page).getByRole('button', { name, exact: true });

test('each figure has a chart with its latest day and its average, over 30, 90 or 365 days @smoke', async ({ page }) => {
  const asked = await open(page);
  await expect(section(page).locator('.trend')).toHaveCount(8);
  await expect(readout(page, 'Transfers')).toHaveText('100 transfers on 2026-12-23Average 144.5 transfers');
  await expect(readout(page, 'Time between blocks')).toContainText('2.50 minutes on 2026-12-23');
  await expect(chart(page, 'Transfers').locator('.trend-axis')).toHaveText('2026-09-252026-12-23');
  await expect(chart(page, 'Transfers').locator('.trend-note')).toHaveText('Transactions that are neither a stake nor a block reward.');
  await expect(chart(page, 'Transfers').getByRole('img')).toHaveAccessibleName(/^Transfers, each day from 2026-09-25 to 2026-12-23\. Lowest 100 transfers on 2026-12-23, highest 189 transfers on 2026-09-25\./);
  await expect(section(page).getByRole('link', { name: 'CSV' })).toHaveAttribute('href', '/api/v1/network/daily?days=90&format=csv');

  await period(page, '365 days').click();
  await expect(chart(page, 'Transfers').locator('.trend-axis')).toHaveText('2025-12-242026-12-23');
  await expect(readout(page, 'Transfers')).toHaveText('100 transfers on 2026-12-23Average 282 transfers');
  await expect(section(page).getByRole('link', { name: 'CSV' })).toHaveAttribute('href', '/api/v1/network/daily?days=365&format=csv');
  await period(page, '30 days').click();
  await expect(chart(page, 'Transfers').locator('.trend-axis')).toHaveText('2026-11-242026-12-23');
  expect(asked).toEqual([90, 365, 30]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('the day under the pointer is named, and marked at its height @smoke', async ({ page }) => {
  // On December 20 what the transfers moved is not known.
  await open(page, (days) => daily(days, { change: (one, daysAgo) => (daysAgo === 3 ? { ...one, transferSat: null } : one) }));
  await period(page, '30 days').click();
  const transfers = chart(page, 'Transfers');
  const plot = transfers.locator('.trend-plot');
  await plot.scrollIntoViewIfNeeded();
  const over = async (which: typeof plot, share: number) => {
    const box = (await which.boundingBox())!;
    await page.mouse.move(box.x + box.width * share, box.y + box.height / 2);
  };
  await over(plot, 0);
  await expect(readout(page, 'Transfers')).toHaveText('129 transfers on 2026-11-24Average 114.5 transfers');
  await over(plot, 26 / 29);
  await expect(readout(page, 'Transfers')).toHaveText('103 transfers on 2026-12-20Average 114.5 transfers');
  // 103 of a drawing that ends at 200: the mark stands a little above the middle.
  const [mark, area] = [(await transfers.locator('.trend-cursor i').boundingBox())!, (await plot.boundingBox())!];
  expect((area.y + area.height - (mark.y + mark.height / 2)) / area.height).toBeCloseTo(103 / 200, 1);
  expect((mark.x + mark.width / 2 - area.x) / area.width).toBeCloseTo(26 / 29, 1);

  const volume = chart(page, 'Moved by transfers');
  await volume.locator('.trend-plot').scrollIntoViewIfNeeded();
  await over(volume.locator('.trend-plot'), 26 / 29);
  await expect(readout(page, 'Moved by transfers')).toHaveText('Not known on 2026-12-20Average 1,015 DFCN');
  await expect(volume.locator('.trend-cursor i')).toHaveCount(0);
  // The unknown day is a gap in the line, not a zero.
  await expect(volume.locator('path')).toHaveCount(2);
  await expect(transfers.locator('path')).toHaveCount(1);
  // Pauses are few: each day that had one has a column of its own.
  await expect(chart(page, 'Long pauses').locator('path')).toHaveCount(6);
  await page.mouse.move(0, 0);
  await expect(readout(page, 'Moved by transfers')).toHaveText('1,000 DFCN on 2026-12-23Average 1,015 DFCN');
});

test('the numbers are there as a table, newest first, once it is opened @smoke', async ({ page }) => {
  await open(page, (days) => daily(days, { change: (one, daysAgo) => (daysAgo === 1 ? { ...one, difficulty: null } : one) }));
  await expect(section(page).locator('table')).toHaveCount(0);
  await section(page).getByText('Show the numbers').click();
  await expect(section(page).locator('tbody tr')).toHaveCount(90);
  await expect(section(page).locator('tbody tr').first().locator('th, td')).toHaveText(['2026-12-23', '2.50 minutes', '1 pause', '400', '100 transfers', '1,000 DFCN', '50 wallets', '40.0%', '0 addresses']);
  await expect(section(page).locator('tbody tr').nth(1).locator('td').nth(2)).toHaveText('not known');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('while the server is still counting the section says so, and the days come by themselves @smoke', async ({ page }) => {
  await page.clock.install();
  let pending = 90;
  await open(page, (days) => daily(days, { pending: Math.min(pending, days) }));
  await expect(section(page).getByRole('status')).toHaveText('90 days of this period are still being counted. They appear here as they are ready.');
  await expect(section(page).locator('.trend')).toHaveCount(0);
  await expect(section(page)).not.toContainText('No finished day yet');

  pending = 60;
  await page.clock.runFor(6_000);
  await expect(section(page).getByRole('status')).toContainText('60 days of this period');
  await expect(section(page).locator('.trend')).toHaveCount(8);
  // A file made now would lack the days that are still to come.
  await expect(section(page).getByRole('link', { name: 'CSV' })).toHaveCount(0);
  // Yesterday, a little after it is over.
  pending = 1;
  await page.clock.runFor(6_000);
  await expect(section(page).getByRole('status')).toHaveText('1 day of this period is still being counted. It appears here as it is ready.');
  pending = 0;
  await page.clock.runFor(6_000);
  await expect(section(page).getByRole('status')).toHaveCount(0);
  await expect(section(page).getByRole('link', { name: 'CSV' })).toHaveCount(1);
  await expect(chart(page, 'Transfers').locator('.trend-axis')).toHaveText('2026-09-252026-12-23');
});

test('a failure and a chain without a finished day are two different answers @smoke', async ({ page }) => {
  let failing = true;
  await open(page, () => (failing ? null : { success: true, data: { from: null, to: null, pending: 0, series: [] } }));
  await expect(section(page)).toContainText('The daily figures could not be loaded', { timeout: 15_000 });
  await expect(section(page)).not.toContainText('No finished day yet');
  await expect(section(page).getByRole('link', { name: 'CSV' })).toHaveCount(0);
  failing = false;
  await section(page).getByRole('button', { name: 'Try again' }).click();
  await expect(section(page)).toContainText('No finished day yet');
});
