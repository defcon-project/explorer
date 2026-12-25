import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// The page of the burned coins: the sum, how anybody can check that they are gone, and every burn.

const ADDRESS = 'AC2zvtqVV5F3SLuCx8hNXmJupiGkXXefW6';
const COMMAND = 'decodescript 6a0c4446434e2d4255524e2d5631';
const txid = (n: number) => n.toString(16).padStart(64, 'a');
const amounts = (toAddressSat: number, directSat = 0) => ({ amountSat: String(toAddressSat + directSat), toAddressSat: String(toAddressSat), directSat: String(directSat) });
const burn = (n: number, sats: ReturnType<typeof amounts>, chainLocked?: boolean) => ({ txid: txid(n), height: 193_444 + n, time: 1_798_195_682 + n * 150, ...sats, ...(chainLocked === undefined ? {} : { chainLocked }) });

type Answer = { burns?: unknown[]; pending?: unknown[] | null; total?: unknown; pages?: number };
const page1 = ({ burns = [], pending = [], total = { count: burns.length, ...amounts(0) }, pages = 1 }: Answer) => ({
  success: true,
  data: { address: ADDRESS, script: '6a0c4446434e2d4255524e2d5631', addressScript: 'a914d6fbd0c9b807b4ce4dae9711413268d4b27bc42c87', total, burns, pending },
  pagination: { page: 1, limit: 20, total: burns.length, pages },
});
const rows = (page: Page) => page.locator('.burn-table tbody tr');
const figure = (page: Page, label: string) => page.locator('.stat-card').filter({ has: page.getByText(label, { exact: true }) }).locator('.stat-value');
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth
  && Array.from(document.querySelectorAll('.burn-page .card, .burn-page .stat-card')).every((card) => card.scrollWidth <= card.clientWidth));

test('the burn page gives the sum, the way to check it, and every burn with its block @smoke', async ({ page }) => {
  await stubApi(page, {
    '/api/burn': page1({
      total: { count: 3, ...amounts(100_000_007, 250_000_005) },
      burns: [burn(2, amounts(7, 5), false), burn(1, amounts(0, 250_000_000), true), burn(0, amounts(100_000_000), true)],
      pending: [{ txid: txid(9), ...amounts(1_000_000_000_000) }],
    }),
  });

  await page.goto('/burn');
  await expect(page.getByRole('heading', { name: 'Burned DFCN', level: 1 })).toBeVisible();
  await expect(figure(page, 'Burned')).toHaveText('3.50000012 DFCN');
  await expect(figure(page, 'Burns')).toHaveText('3');
  // What waits is shown apart, and is in no sum.
  await expect(figure(page, 'Pending')).toHaveText('10,000 DFCN');

  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).nth(0)).toContainText('Pending');
  await expect(rows(page).nth(0)).toContainText('Waits for a block');
  await expect(rows(page).locator('td:nth-child(2)')).toHaveText(['10,000 DFCN', '0.00000012 DFCN', '2.5 DFCN', '1 DFCN']);
  await expect(rows(page).locator('td:nth-child(3)')).toHaveText(['To the burn address', 'Both ways', 'Burn script', 'To the burn address']);
  await expect(rows(page).nth(3)).toContainText('2026-12-25 10:48:02 UTC');
  await expect(rows(page).nth(3).getByRole('link', { name: '#193,444' })).toHaveAttribute('href', '/block/193444');
  await expect(rows(page).nth(3).getByRole('link', { name: /^aaaaaaaa/ })).toHaveAttribute('href', `/tx/${txid(0)}`);
  await expect(rows(page).nth(1)).toContainText('Awaiting ChainLock');
  await expect(rows(page).nth(3)).toContainText('ChainLocked');

  const card = page.getByRole('region', { name: 'The burn address' });
  await expect(card.getByRole('link', { name: ADDRESS })).toHaveAttribute('href', `/address/${ADDRESS}`);
  await expect(card).toContainText('This address is the hash of a script that always fails. It was not made from a private key, so there is no key to keep or lose.');
  await expect(card).toContainText('Don\'t trust us. Verify the burn.');
  await expect(card.locator('code').first()).toHaveText(COMMAND);
  await expect(card.getByRole('button', { name: 'Copy command' })).toBeVisible();
  await expect(card).toContainText('Whatever is sent to it is gone for good.');
  for (const width of [360, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    expect({ width, fits: await fits(page) }).toEqual({ width, fits: true });
  }
});

test('the burn page tells nothing burned, a failed request and an unknown mempool apart @smoke', async ({ page }) => {
  let answer: unknown = page1({});
  await stubApi(page);
  await page.route((url) => url.pathname === '/api/burn', (route) => (answer
    ? route.fulfill({ json: answer })
    : route.fulfill({ status: 500, json: { success: false, error: { code: 'INTERNAL', message: 'no' } } })));

  await page.goto('/burn');
  await expect(page.getByText('Nothing has been burned yet')).toBeVisible();
  await expect(figure(page, 'Burned')).toHaveText('0 DFCN');

  answer = page1({ burns: [burn(0, amounts(100_000_000))], total: { count: 1, ...amounts(100_000_000) }, pending: null });
  await page.reload();
  await expect(figure(page, 'Burned')).toHaveText('1 DFCN');
  await expect(figure(page, 'Pending')).toHaveText('N/A');
  await expect(page.getByText('What waits for a block is not known right now.')).toBeVisible();
  // Without a word from the server about its ChainLock, the row says nothing of it.
  await expect(rows(page).first()).not.toContainText('ChainLock');

  answer = null;
  await page.reload();
  await expect(page.getByText('The burns could not be loaded')).toBeVisible();
  await expect(page.getByText('Nothing has been burned yet')).toHaveCount(0);
  await expect(figure(page, 'Burned')).toHaveText('N/A');
  answer = page1({ burns: [burn(0, amounts(100_000_000))], total: { count: 1, ...amounts(100_000_000) } });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(rows(page)).toHaveCount(1);
});

test('what waits stands on the first page only, and a new block brings the page up to date @smoke', async ({ page }) => {
  let announce: ((height: number) => void) | null = null;
  await page.routeWebSocket('**/ws', (ws) => {
    ws.send(JSON.stringify({ type: 'hello', ts: new Date().toISOString(), seq: 1, data: {} }));
    announce = (height) => ws.send(JSON.stringify({
      type: 'block:new', ts: new Date().toISOString(), seq: 2, data: { hash: 'c'.repeat(64), height, time: 1_798_196_000, txCount: 2 },
    }));
  });
  const waiting = [{ txid: txid(9), ...amounts(700_000_000) }];
  let mined = false;
  await stubApi(page);
  await page.route((url) => url.pathname === '/api/burn', (route) => {
    const second = new URL(route.request().url()).searchParams.get('page') === '2';
    const total = { count: 21, ...amounts(mined ? 2_800_000_000 : 2_100_000_000) };
    const burns = [burn(second ? 1 : 5, amounts(100_000_000)), ...(mined && !second ? [burn(9, amounts(700_000_000))] : [])];
    return route.fulfill({ json: page1({ burns, pending: mined ? [] : waiting, total, pages: 2 }) });
  });

  await page.goto('/burn');
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first()).toContainText('Pending');
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('#193,445');
  await expect(figure(page, 'Pending')).toHaveText('7 DFCN');

  await page.getByRole('button', { name: 'Previous page' }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect.poll(() => announce !== null).toBe(true);
  mined = true;
  announce!(193_460);
  await expect(figure(page, 'Burned')).toHaveText('28 DFCN');
  await expect(figure(page, 'Pending')).toHaveText('0 DFCN');
  await expect(rows(page).filter({ hasText: 'Pending' })).toHaveCount(0);
});

for (const [what, pending] of [['nothing waiting', []], ['a burn waiting', [{ txid: txid(9), ...amounts(5) }]], ['an unknown mempool', null]] as const) {
  test(`a page that replaced blocks have emptied does not say that nothing was burned, with ${what} @smoke`, async ({ page }) => {
    await stubApi(page);
    await page.route((url) => url.pathname === '/api/burn', (route) => {
      const second = new URL(route.request().url()).searchParams.get('page') === '2';
      const total = { count: second ? 20 : 21, ...amounts(2_000_000_000) };
      return route.fulfill({ json: page1({ burns: second ? [] : [burn(5, amounts(100_000_000))], pending: pending && [...pending], total, pages: second ? 1 : 2 }) });
    });

    await page.goto('/burn');
    await page.getByRole('button', { name: 'Next page' }).click();
    await expect(page.getByText('No burns on this page')).toBeVisible();
    await expect(page.getByText('Nothing has been burned yet')).toHaveCount(0);
    await expect(page.locator('.burn-table')).toHaveCount(0);
    await expect(figure(page, 'Burned')).toHaveText('20 DFCN');

    await page.getByRole('button', { name: 'Back to the first page' }).click();
    await expect(rows(page)).toHaveCount(1 + (pending?.length ?? 0));
  });
}

test('a sum and a list that are seconds apart do not contradict each other @smoke', async ({ page }) => {
  let answer = page1({ burns: [burn(0, amounts(100_000_000))], total: { count: 0, ...amounts(0) } });
  await stubApi(page);
  await page.route((url) => url.pathname === '/api/burn', (route) => route.fulfill({ json: answer }));

  // The first burn ever is in the list already, and not yet in the sum.
  await page.goto('/burn');
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByText('Nothing has been burned yet')).toHaveCount(0);

  // Replaced blocks: the list is empty, the sum is still the old one. On the first page there is nowhere to go back to.
  answer = page1({ total: { count: 1, ...amounts(100_000_000) } });
  await page.reload();
  await expect(page.getByText('No burns on this page')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back to the first page' })).toHaveCount(0);
});

test('the page of the burn address says what it is and leads to the burn page, which is in the menu @smoke', async ({ page }, testInfo) => {
  const summary = (address: string) => ({ success: true, data: { address, balance: 1, totalReceived: 1, totalSent: 0, txCount: 1, balanceSat: '100000000', totalReceivedSat: '100000000', totalSentSat: '0' } });
  const none = { success: true, data: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 } };
  const other = '9xS824QLL9LCpYBk5r8yThrArLptB8pVYv';
  await stubApi(page, {
    '/api/burn': page1({}),
    [`/api/address/${ADDRESS}`]: summary(ADDRESS), [`/api/address/${ADDRESS}/txs`]: none,
    [`/api/address/${other}`]: summary(other), [`/api/address/${other}/txs`]: none,
  });

  await page.goto(`/address/${ADDRESS}`);
  await expect(page.getByText('Burn address', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'See what was burned, and how to check it' }).click();
  await expect(page).toHaveURL(/\/burn$/);
  await expect(page).toHaveTitle(/^Burned DFCN/);

  await page.goto(`/address/${other}`);
  await expect(page.getByRole('heading', { name: other, level: 1 })).toBeVisible();
  await expect(page.getByText('Burn address', { exact: true })).toHaveCount(0);

  if (testInfo.project.name.startsWith('desktop')) {
    const navigation = page.getByRole('navigation', { name: 'Primary navigation' });
    await navigation.getByRole('button', { name: 'Explorer', exact: true }).click();
    await navigation.getByRole('menuitem', { name: 'Burned Coins', exact: true }).click();
    await expect(page).toHaveURL(/\/burn$/);
  }
});
