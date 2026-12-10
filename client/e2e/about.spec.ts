import { expect, test, type Locator, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

const WHITEPAPER = 'https://www.dfcn.io/whitepaper/';
const WALLET = 'https://github.com/defcon-project/defcon/releases/latest';
const GITHUB = 'https://github.com/defcon-project/defcon';
const WEBSITE = 'https://www.dfcn.io/';
const DISCORD = 'https://discord.gg/WzN5jawYZk';
const X = 'https://x.com/dfcn_io';
const TELEGRAM = 'https://t.me/+-qQf_V3HhM4yZWJi';
const TELEGRAM_NEWS = 'https://t.me/+mqXYED0itwg5OGY0';
const BITCOINTALK = 'https://bitcointalk.org/index.php?topic=5578821.0';

// The mainnet genesis block: 2026-01-11 05:40:00 UTC.
const GENESIS_TIME = 1768110000;

const found = (data: unknown) => ({ success: true, data });

function coin(overrides: Record<string, unknown> = {}) {
  return found({
    NAME: 'DeFCoN', TICKER: 'DFCN', ADDRESS_PREFIX: 'D', DECIMALS: 8, MAX_SUPPLY: null, BLOCK_TIME_SECONDS: 150,
    INITIAL_REWARD: 10000, HALVING_INTERVAL: 0, GENESIS_BLOCK_HASH: '', DEFAULT_RPC_PORT: 8193, DEFAULT_P2P_PORT: 8192,
    MASTERNODE_COLLATERAL: 1000000, ...overrides,
  });
}

const genesis = (time = GENESIS_TIME) => found({ height: 0, hash: '0'.repeat(64), time, confirmations: 1, nTx: 1 });

function market(overrides: Record<string, unknown> = {}) {
  return found({
    available: true, source: 'qutrade', lastUpdatedAt: new Date().toISOString(), freshness: 'fresh', ageSeconds: 10,
    price: { usd: 0.00001011, btc: null, change24h: null, volume24h: null, marketCap: null },
    exchange: 'Qutrade', pair: 'DFCN/USDT', lastTradeAt: '2026-12-08T23:38:10.000Z', fetchedAt: new Date().toISOString(),
    ...overrides,
  });
}

function answers(overrides: Record<string, Record<string, unknown>> = {}) {
  return { '/api/coin': coin(), '/api/block/0': genesis(), '/api/market': market(), ...overrides };
}

const fact = (page: Page, label: string): Locator =>
  page.locator('.about-fact').filter({ has: page.getByText(label, { exact: true }) }).locator('dd');
const maxSupply = (page: Page): Locator => page.locator('.about-supply strong');
const priceSource = (page: Page): Locator => page.locator('.about-price-source');

/**
 * Elements of the page that reach past the window. The document's own width says little here: the
 * main area has `content-visibility: auto`, which keeps an overflowing child from widening it.
 */
async function pastTheWindow(page: Page): Promise<string[]> {
  return page.locator('.about-page').evaluate((root) => {
    const limit = window.innerWidth + 1;
    return [...root.querySelectorAll('*')]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && (box.right > limit || box.left < -1);
      })
      .slice(0, 5)
      .map((element) => `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''}`);
  });
}

/** How many rows and columns the boxes of a group stand in, by their top and left edges. */
async function grid(group: Locator): Promise<{ rows: number; columns: number }> {
  const boxes = await group.evaluateAll((elements) => elements.map((element) => {
    const box = element.getBoundingClientRect();
    return { top: Math.round(box.top), left: Math.round(box.left) };
  }));
  return { rows: new Set(boxes.map((box) => box.top)).size, columns: new Set(boxes.map((box) => box.left)).size };
}

test('the About page tells a new visitor what DeFCoN is, in five parts @smoke', async ({ page }) => {
  await stubApi(page, answers());
  await page.goto('/about');
  await expect(page.getByRole('heading', { name: 'Official resources' })).toBeVisible();

  const headings = await page.locator('.about-page :is(h1, h2)').allTextContents();
  expect(headings.map((heading) => heading.trim())).toEqual([
    'About DeFCoN', 'Network facts', 'Using DefTrack', 'Where the data comes from', 'Official resources',
  ]);
  await expect(page.locator('.about-lead')).toHaveText(
    'DeFCoN (DFCN) is a proof-of-stake blockchain with a masternode network. DefTrack lets you look up transactions, inspect block rewards, and follow masternode activity.'
  );
  await expect(page.getByRole('link', { name: 'Explore blocks' })).toHaveAttribute('href', '/blocks');
  await expect(page.getByRole('link', { name: 'Read the whitepaper' })).toHaveAttribute('href', WHITEPAPER);

  // Three things to do here, each with a link that goes straight to it.
  const tasks = page.locator('.about-tasks li');
  await expect(tasks).toHaveCount(3);
  expect(await tasks.locator('a').evaluateAll((links) => links.map((link) => [link.textContent, link.getAttribute('href')]))).toEqual([
    ['Find a transaction', '/txs'], ['Understand block rewards', '/mining'], ['Check a masternode', '/masternodes'],
  ]);
  for (const task of await tasks.all()) expect((await task.locator('p').innerText()).trim().length).toBeGreaterThan(20);

  // Nothing about the consensus beyond what is certain, and no word on a per-block emission.
  await expect(page.locator('.about-page')).not.toContainText(/Proof-of-Resources|PoS2|\bPoR\b|Uncapped|per-block/);
});

test('the network facts come from the API, and the genesis date opens block 0 @smoke', async ({ page }) => {
  await stubApi(page, answers());
  await page.goto('/about');
  await expect(fact(page, 'Ticker')).toHaveText('DFCN');
  await expect(fact(page, 'Target block time')).toHaveText('2 min 30 s');
  await expect(fact(page, 'Masternode collateral')).toHaveText('1,000,000 DFCN');
  const genesisLink = fact(page, 'Genesis block').getByRole('link');
  await expect(genesisLink).toHaveText('2026-01-11');
  await expect(genesisLink).toHaveAttribute('href', '/block/0');
  await expect(page.locator('.about-fact')).toHaveCount(4);

  // Other answers give other facts: none of the four is written into the page.
  await stubApi(page, answers({
    '/api/coin': coin({ TICKER: 'TST', BLOCK_TIME_SECONDS: 90, MASTERNODE_COLLATERAL: 250000 }),
    '/api/block/0': genesis(1700000000),
  }));
  await page.reload();
  await expect(fact(page, 'Ticker')).toHaveText('TST');
  await expect(fact(page, 'Target block time')).toHaveText('1 min 30 s');
  await expect(fact(page, 'Masternode collateral')).toHaveText('250,000 TST');
  await expect(fact(page, 'Genesis block').getByRole('link')).toHaveText('2023-11-14');

  // Whole minutes and less than a minute read as they are.
  await stubApi(page, answers({ '/api/coin': coin({ BLOCK_TIME_SECONDS: 120 }) }));
  await page.reload();
  await expect(fact(page, 'Target block time')).toHaveText('2 min');
  await stubApi(page, answers({ '/api/coin': coin({ BLOCK_TIME_SECONDS: 45 }) }));
  await page.reload();
  await expect(fact(page, 'Target block time')).toHaveText('45 s');

  await fact(page, 'Genesis block').getByRole('link').click();
  await expect(page).toHaveURL(/\/block\/0$/);
});

test('the maximum supply says loading, unavailable, no fixed maximum or an amount, never a guess @smoke', async ({ page }) => {
  // Still loading: the coin answer is held back.
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await stubApi(page, answers());
  await page.route('**/api/coin', async (route) => {
    await held;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(coin()) });
  });
  await page.goto('/about');
  await expect(page.getByRole('heading', { name: 'About DeFCoN' })).toBeVisible();
  await expect(maxSupply(page)).toHaveText('…');
  await expect(fact(page, 'Target block time')).toHaveText('…');
  await expect(fact(page, 'Masternode collateral')).toHaveText('…');
  release();
  // A coin with no upper limit says so.
  await expect(maxSupply(page)).toHaveText('No fixed maximum');
  await page.unroute('**/api/coin');

  // A coin with a limit shows it.
  await stubApi(page, answers({ '/api/coin': coin({ MAX_SUPPLY: 21000000 }) }));
  await page.reload();
  await expect(maxSupply(page)).toHaveText('21,000,000 DFCN');

  // No answer at all: every request fails. The page keeps its text and links and guesses nothing.
  await stubApi(page);
  await page.reload();
  await expect(maxSupply(page)).toHaveText('Unavailable');
  await expect(fact(page, 'Ticker')).toHaveText('Unavailable');
  await expect(fact(page, 'Target block time')).toHaveText('Unavailable');
  await expect(fact(page, 'Masternode collateral')).toHaveText('Unavailable');
  await expect(fact(page, 'Genesis block')).toHaveText('Unavailable');
  await expect(fact(page, 'Genesis block').getByRole('link')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Official resources' })).toBeVisible();
  await expect(page.locator('.about-page')).not.toContainText(/Uncapped|No fixed maximum/);

  // An answer without the field is no answer about the supply either.
  await stubApi(page, answers({ '/api/coin': coin({ MAX_SUPPLY: undefined }) }));
  await page.reload();
  await expect(fact(page, 'Ticker')).toHaveText('DFCN');
  await expect(maxSupply(page)).toHaveText('Unavailable');
});

test('the data sources name the exchange, its market and the last trade @smoke', async ({ page }) => {
  await stubApi(page, answers());
  await page.goto('/about');
  await expect(page.locator('.about-source').first()).toContainText('a DeFCoN node that DefTrack runs itself');
  await expect(priceSource(page)).toHaveText('Qutrade · DFCN/USDT');
  const lastTrade = page.locator('.about-source time');
  await expect(lastTrade).toHaveText('2026-12-08 23:38:10 UTC');
  await expect(lastTrade).toHaveAttribute('datetime', '2026-12-08T23:38:10.000Z');

  // Another exchange, market and trade are named as the API gives them.
  await stubApi(page, answers({ '/api/market': market({ exchange: 'Other Exchange', pair: 'DFCN/BTC', lastTradeAt: '2026-11-30T08:05:00.000Z' }) }));
  await page.reload();
  await expect(priceSource(page)).toHaveText('Other Exchange · DFCN/BTC');
  await expect(lastTrade).toHaveText('2026-11-30 08:05:00 UTC');

  // A price averaged over markets names no exchange and has no last trade.
  await stubApi(page, answers({ '/api/market': market({ source: 'coingecko', exchange: null, pair: 'DFCN/USD', lastTradeAt: null }) }));
  await page.reload();
  await expect(priceSource(page)).toHaveText('An average across several markets');
  await expect(lastTrade).toHaveCount(0);

  // No price source configured, or none answering.
  await stubApi(page, answers({ '/api/market': market({ available: false, price: null, exchange: null, pair: null, lastTradeAt: '2026-12-08T23:38:10.000Z' }) }));
  await page.reload();
  await expect(priceSource(page)).toHaveText('No price source is available right now');
  await expect(lastTrade).toHaveCount(0);

  await stubApi(page, { '/api/coin': coin(), '/api/block/0': genesis() });
  await page.reload();
  await expect(priceSource(page)).toHaveText('Unavailable');
  await expect(fact(page, 'Ticker')).toHaveText('DFCN');
});

test('every outside link goes to an address of the project, the wallet and the documents first @smoke', async ({ page }) => {
  await stubApi(page, answers());
  await page.goto('/about');
  // The lists are read once, so the last link has to be there first.
  await expect(page.getByRole('link', { name: 'Bitcointalk', exact: true })).toBeVisible();

  const outside = await page.locator('.about-page a[href^="http"]').evaluateAll((links) => links.map((link) => ({
    text: (link.textContent ?? '').trim(), href: link.getAttribute('href'), target: link.getAttribute('target'), rel: link.getAttribute('rel'),
  })));
  const opensApart = { target: '_blank', rel: 'noopener noreferrer' };
  expect(outside).toEqual([
    { text: 'Read the whitepaper', href: WHITEPAPER, ...opensApart },
    { text: 'Wallet', href: WALLET, ...opensApart },
    { text: 'Whitepaper', href: WHITEPAPER, ...opensApart },
    { text: 'GitHub', href: GITHUB, ...opensApart },
    { text: 'Website', href: WEBSITE, ...opensApart },
    { text: 'Discord', href: DISCORD, ...opensApart },
    { text: 'X', href: X, ...opensApart },
    { text: 'Telegram', href: TELEGRAM, ...opensApart },
    { text: 'Telegram news', href: TELEGRAM_NEWS, ...opensApart },
    { text: 'Bitcointalk', href: BITCOINTALK, ...opensApart },
  ]);

  const groups = page.locator('.about-resources .card');
  await expect(groups).toHaveCount(2);
  expect(await groups.nth(0).locator('.about-resource-link').allInnerTexts()).toEqual(['Wallet', 'Whitepaper', 'GitHub', 'API documentation']);
  expect(await groups.nth(1).locator('.about-resource-link').allInnerTexts()).toEqual(['Website', 'Discord', 'X', 'Telegram', 'Telegram news', 'Bitcointalk']);
  // The API documentation is a page of this site.
  const api = page.getByRole('link', { name: 'API documentation' });
  await expect(api).toHaveAttribute('href', '/api');
  await expect(api).not.toHaveAttribute('target', '_blank');
});

test('the facts stand four in a row on a wide screen and two by two on a phone @smoke', async ({ page }, testInfo) => {
  await stubApi(page, answers());
  await page.goto('/about');
  await expect(fact(page, 'Genesis block').getByRole('link')).toBeVisible();
  await expect(priceSource(page)).toHaveText('Qutrade · DFCN/USDT');

  // The project's own screen first: a desktop window or a phone.
  const narrow = (page.viewportSize()?.width ?? 0) <= 768;
  expect(await grid(page.locator('.about-fact'))).toEqual(narrow ? { rows: 2, columns: 2 } : { rows: 1, columns: 4 });
  expect(await grid(page.locator('.about-columns > .card'))).toEqual(narrow ? { rows: 2, columns: 1 } : { rows: 1, columns: 2 });
  expect(await grid(page.locator('.about-resources > .card'))).toEqual(narrow ? { rows: 2, columns: 1 } : { rows: 1, columns: 2 });
  expect(await pastTheWindow(page)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('about.png'), fullPage: true });
});

test('from a small phone to a wide window the layout holds and nothing reaches past the window @smoke', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'One run of the width sweep is enough.');
  await stubApi(page, answers());
  await page.goto('/about');
  await expect(fact(page, 'Genesis block').getByRole('link')).toBeVisible();
  await expect(priceSource(page)).toHaveText('Qutrade · DFCN/USDT');
  // Two phone widths, each side of the 768 px layout change, and two desktop widths.
  for (const width of [320, 390, 768, 769, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator('.about-fact')).toHaveCount(4);
    const phone = width <= 768;
    expect(await grid(page.locator('.about-fact')), `${width} px`).toEqual(phone ? { rows: 2, columns: 2 } : { rows: 1, columns: 4 });
    expect(await grid(page.locator('.about-columns > .card')), `${width} px`).toEqual(phone ? { rows: 2, columns: 1 } : { rows: 1, columns: 2 });
    expect(await grid(page.locator('.about-resources > .card')), `${width} px`).toEqual(phone ? { rows: 2, columns: 1 } : { rows: 1, columns: 2 });
    expect(await pastTheWindow(page), `${width} px`).toEqual([]);
    if (width === 320 || width === 390) await page.screenshot({ path: testInfo.outputPath(`about-${width}.png`), fullPage: true });
  }
});
