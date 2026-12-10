import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';
import { openHeaderSearch } from './headerSearch';

// Analytics learns the kind of page, never the block, transaction, address or masternode on it,
// and never a search. The tests cannot reach Google (playwright.config.ts), so they read what the
// app hands to the Google tag: its command queue, window.dataLayer.

const TX_A = 'a1'.repeat(32);
const TX_B = 'b2'.repeat(32);
const SEARCH_TERM = 'zzsecretterm';
const FRAGMENT = 'zzfragment';
const SAMPLE_ID = 'cd'.repeat(32);
const SECRETS = [TX_A, TX_B, SEARCH_TERM, FRAGMENT, SAMPLE_ID];

type PageView = { page_location: string; page_title: string; page_referrer: string };

async function queue(page: Page): Promise<unknown[][]> {
  return page.evaluate(() =>
    ((window as Window & { dataLayer?: ArrayLike<unknown>[] }).dataLayer ?? []).map((entry) => Array.from(entry)));
}

async function pageViews(page: Page): Promise<PageView[]> {
  return (await queue(page))
    .filter((command) => command[0] === 'event' && command[1] === 'page_view')
    .map((command) => command[2] as PageView);
}

function expectNoSecrets(commands: unknown[][]) {
  const text = JSON.stringify(commands).toLowerCase();
  for (const secret of SECRETS) expect(text).not.toContain(secret);
  expect(text).not.toContain('page_path');
}

// The tag's form events report a form by its action, which without the attribute is the address
// bar: each form names its page instead.
async function expectFormActions(page: Page, expected: string[]) {
  const actions = await page.locator('form').evaluateAll((forms) => forms.map((form) => (form as HTMLFormElement).action));
  expect(actions.sort()).toEqual([...expected].sort());
}

async function search(page: Page, value: string) {
  const field = await openHeaderSearch(page);
  await field.fill(value);
  await field.press('Enter');
}

test('analytics gets the page type, never the object on the page or a search @smoke', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await stubApi(page);
  // The search finds TX_B as a transaction; any other query falls through to the failing stub.
  await page.route((url) => url.pathname === '/api/search', (route) => {
    if (new URL(route.request().url()).searchParams.get('q') !== TX_B) return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { type: 'transaction', matchedBy: 'txid', result: { txid: TX_B } } }),
    });
  });
  await page.goto(`/tx/${TX_A}?q=${SEARCH_TERM}#${FRAGMENT}`);
  await expect.poll(async () => (await pageViews(page)).length).toBe(1);

  // A txid opens its own page through /search once the search finds it.
  await search(page, TX_B);
  await expect(page).toHaveURL(`/tx/${TX_B}`);
  await search(page, SEARCH_TERM);
  await expect(page).toHaveURL(`/search?q=${SEARCH_TERM}`);
  await expect.poll(async () => (await pageViews(page)).length).toBe(4);

  const tx = 'Transaction Details | DefTrack DeFCoN Explorer';
  const results = 'Search Results | DefTrack DeFCoN Explorer';
  expect(await pageViews(page)).toEqual([
    { page_location: `${origin}/tx/:txid`, page_title: tx, page_referrer: '' },
    { page_location: `${origin}/search`, page_title: results, page_referrer: `${origin}/tx/:txid` },
    { page_location: `${origin}/tx/:txid`, page_title: tx, page_referrer: `${origin}/search` },
    { page_location: `${origin}/search`, page_title: results, page_referrer: `${origin}/tx/:txid` },
  ]);
  await expect(page).toHaveTitle(results);

  // The tag is configured once, with the page type, and the page type is set before each page
  // view: none of the tag's own events (scroll, form, engagement) can fall back to the address bar.
  const commands = await queue(page);
  expect(commands.filter((command) => command[0] === 'set').map((command) => command[1])).toEqual(await pageViews(page));
  const configs = commands.filter((command) => command[0] === 'config');
  expect(configs).toEqual([
    ['config', 'G-M9KRSSN3BB', { page_location: `${origin}/tx/:txid`, page_title: tx, page_referrer: '', send_page_view: false }],
  ]);
  const firstEvent = commands.findIndex((command) => command[0] === 'event');
  expect(commands.findIndex((command) => command[0] === 'config')).toBeLessThan(firstEvent);
  expectNoSecrets(commands);

  // The header search and the search page's own form.
  await expectFormActions(page, [`${origin}/search`, `${origin}/search`]);
});

test('the provider tag forms name their page, not the address bar @smoke', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await stubApi(page);
  await page.goto(`/provider-tags?q=${SEARCH_TERM}#${FRAGMENT}`);
  await page.getByRole('button', { name: 'Submit Provider Tag' }).click();
  await expectFormActions(page, [`${origin}/search`, `${origin}/provider-tags`, `${origin}/provider-tags`]);
});

test('a referrer reaches analytics without its path: another site by origin, this site by page type @smoke', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await stubApi(page);
  await page.goto('/blocks', { referer: `https://forum.example/t/${SEARCH_TERM}?ref=${TX_A}` });
  await expect.poll(() => pageViews(page)).toEqual([
    { page_location: `${origin}/blocks`, page_title: 'Latest Blocks | DefTrack DeFCoN Explorer', page_referrer: 'https://forum.example/' },
  ]);

  await page.goto('/mempool', { referer: `${origin}/address/${SAMPLE_ID}?tab=${SEARCH_TERM}` });
  await expect.poll(() => pageViews(page)).toEqual([
    { page_location: `${origin}/mempool`, page_title: 'Mempool | DefTrack DeFCoN Explorer', page_referrer: `${origin}/address/:address` },
  ]);
  expectNoSecrets(await queue(page));
});

test('a masternode opened with capitals is counted once, though its page corrects the address @smoke', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await stubApi(page);
  await page.goto('/about');
  await expect.poll(async () => (await pageViews(page)).length).toBe(1);

  const upper = SAMPLE_ID.toUpperCase();
  await page.evaluate((target) => {
    window.history.pushState({ usr: null, key: 'mn', idx: window.history.length }, '', target);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, `/masternode/${upper}`);
  // The page puts the lower-case address in place of the one it was opened with.
  await expect(page).toHaveURL(new RegExp(`/masternode/${SAMPLE_ID}$`));
  await page.waitForTimeout(500);

  const views = await pageViews(page);
  expect(views.map((view) => view.page_location)).toEqual([`${origin}/about`, `${origin}/masternode/:proTxHash`]);
  expect(views[1].page_referrer).toBe(`${origin}/about`);
  expectNoSecrets(await queue(page));
});

// Every route of App.tsx, as written there: a page added without its page type would be counted
// as "not found".
function appRoutes(): string[] {
  const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const paths = [...source.matchAll(/<Route\s+path="([^"]+)"/g)].map((match) => match[1]).filter((path) => path !== '*' && path !== '/');
  return ['', ...paths];
}

test('each page of the app is counted once, as its own page type @smoke', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await stubApi(page);
  await page.goto('/about');
  await expect.poll(async () => (await pageViews(page)).length).toBe(1);

  // In-app navigation without links: what the router does on Back and Forward.
  const visit = async (path: string) => {
    const before = (await pageViews(page)).length;
    await page.evaluate((target) => {
      window.history.pushState({ usr: null, key: Math.random().toString(36).slice(2), idx: window.history.length }, '', target);
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
    }, path);
    await expect.poll(async () => (await pageViews(page)).length).toBe(before + 1);
    const views = await pageViews(page);
    return { counted: new URL(views[views.length - 1].page_location).pathname, landed: await page.evaluate(() => window.location.pathname) };
  };

  const routes = appRoutes();
  expect(routes).toContain('tx/:txid');
  expect(routes).toContain('test');
  for (const route of routes) {
    const path = `/${route.replace(/:[A-Za-z]+/g, SAMPLE_ID)}`;
    const { counted, landed } = await visit(path);
    // Every form names its page: without an action the tag would report the address bar.
    expect(await page.locator('form:not([action])').count(), path).toBe(0);
    if (route === 'test') {
      // This build has the test page switched off, so /test is a page that does not exist.
      expect(counted, path).toBe('/not-found');
      continue;
    }
    // An old address that forwards is counted as the page it opens.
    expect(counted, path).toBe(landed === path ? `/${route}` : landed);
    expect(counted, path).not.toBe('/not-found');
  }

  expect((await visit('/BLOCKS/')).counted).toBe('/blocks');
  expect((await visit(`/tx/${SAMPLE_ID}/${SEARCH_TERM}`)).counted).toBe('/not-found');
  expect((await visit(`/${SEARCH_TERM}`)).counted).toBe('/not-found');

  // A new query string or fragment on the same page (a typed filter) is not another page view.
  const count = (await pageViews(page)).length;
  await page.evaluate(() => {
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?node=zzfilter#zzfragment`);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  });
  await expect(page).toHaveURL(/\?node=zzfilter#zzfragment$/);
  await page.waitForTimeout(300);
  expect(await pageViews(page)).toHaveLength(count);

  const commands = await queue(page);
  expectNoSecrets(commands);
  expect(JSON.stringify(commands)).not.toContain('zzfilter');
  for (const view of await pageViews(page)) expect(new URL(view.page_location).origin).toBe(origin);
});
