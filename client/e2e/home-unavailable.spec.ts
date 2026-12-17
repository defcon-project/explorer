import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { renderBootData } from '../../server/src/utils/bootData';
import { stubApi } from './apiStub';

// The home page when its overview request fails. A request that failed says nothing about the
// chain, so the page must not look like an empty chain; and rows that could not be refreshed must
// say how old they are.

const NOW = 1_788_609_600; // 2026-09-05 12:00:00 UTC
const TIP = 170_000;
const STAKER = 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf';
const PAYEE = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const SENDER = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const RECEIVER = 'D9NofFTND226dT475V33QaHU9LKHK7UwVe';

const block = (n: number) => ({
  hash: `${TIP - n}`.padStart(64, 'b'), height: TIP - n, time: NOW - n * 150, nTx: 1, confirmations: n + 1,
  reward: 10_500, minedBy: PAYEE, producer: { address: STAKER, kind: 'staker' }, size: 300,
});
const transfer = (n: number) => ({
  txid: `${n}`.padStart(64, 'c'), blockheight: TIP - n, blocktime: NOW - n * 150, confirmations: n + 1,
  totalValueOut: 12.5, isCoinbase: false, vin: [{ address: SENDER }],
  vout: [{ value: 12.5, scriptPubKey: { type: 'pubkeyhash', addresses: [RECEIVER] } }],
});
/** The 24 hours up to the test's "now": 25 blocks and 60 transactions an hour. */
const flowOfLastDay = () => {
  const thisHour = Math.floor((NOW * 1000) / 3_600_000) * 3_600_000;
  return Array.from({ length: 24 }, (_, i) => ({
    hour: `${new Date(thisHour - (23 - i) * 3_600_000).toISOString().slice(0, 13)}:00:00Z`, blocks: 25, txs: 60,
  }));
};
const rows = (count: number) => ({
  blocks: Array.from({ length: count }, (_, n) => block(n)),
  txs: Array.from({ length: count }, (_, n) => transfer(n)),
  transfers: Array.from({ length: count }, (_, n) => transfer(n)),
});
const overviewData = (extra: Record<string, unknown> = {}) => ({
  stats: { flow24h: flowOfLastDay(), txCount24h: 1440, blockCount24h: 600 }, ...rows(10), ...extra,
});

/** Serves the overview. It can fail (503), answer 200 with something else, be held back, or carry other data. */
async function serveOverview(page: Page, initial: Record<string, unknown> = overviewData()) {
  const state = {
    asked: 0, failing: false, held: null as Promise<void> | null,
    other: null as { contentType: string; body: string } | null, data: initial,
  };
  await stubApi(page);
  await page.route('**/api/dashboard/overview*', async (route) => {
    state.asked += 1;
    await state.held;
    if (state.failing) {
      return route.fulfill({ status: 503, json: { success: false, error: { message: 'Home test: the overview fails' } } });
    }
    if (state.other) return route.fulfill({ status: 200, contentType: state.other.contentType, body: state.other.body });
    return route.fulfill({ json: { success: true, data: state.data } });
  });
  return {
    asked: () => state.asked,
    /** Answers with this overview from now on. */
    serve: (data: Record<string, unknown>) => { state.data = data; },
    fail: () => { state.failing = true; },
    /** Answers 200 with this body in place of an overview. */
    answerWith: (contentType: string, body: string) => { state.other = { contentType, body }; },
    mend: () => {
      state.failing = false;
      state.other = null;
    },
    /** Holds every answer back until the returned function is called. */
    hold() {
      let release!: () => void;
      state.held = new Promise<void>((resolve) => { release = resolve; });
      return () => {
        state.held = null;
        release();
      };
    },
  };
}

// An answer reaches the page a moment after the route sent it; give it that moment before looking.
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

const blockList = (page: Page) => page.locator('.latest-card').filter({ has: page.getByRole('heading', { name: 'Latest Blocks' }) });
const txList = (page: Page) => page.locator('.latest-card').filter({ has: page.getByRole('heading', { name: 'Latest Transactions' }) });
const flowCard = (page: Page) => page.locator('.flow-card');
const flowFigure = (page: Page, label: string) => flowCard(page).locator('.flow-kpi').filter({ hasText: label }).locator('strong');
const staleNotice = (page: Page) => page.getByRole('status').filter({ hasText: 'could not be refreshed' });
/** The time the notice gives for the rows on screen, in epoch milliseconds. */
async function noticeTime(page: Page) {
  return Date.parse((await staleNotice(page).locator('time').getAttribute('datetime')) ?? '');
}
/** The page's own clock, in epoch milliseconds. */
const pageNow = (page: Page) => page.evaluate(() => Date.now());

const idleAt = (height: number) => ({
  state: 'idle', daemonHeight: height, lastSyncedHeight: height, blocksRemaining: 0, progress: 100, message: 'Already at chain tip.',
});

/** A realtime connection that stays open; `send` delivers an event with the next sequence number. */
async function realtimeConnection(page: Page) {
  let socket: WebSocketRoute | null = null;
  let seq = 1;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
    ws.send(JSON.stringify({ type: 'hello', ts: new Date().toISOString(), seq: 1, data: {} }));
  });
  return {
    async send(type: string, data: unknown) {
      await expect.poll(() => socket !== null).toBe(true);
      seq += 1;
      socket!.send(JSON.stringify({ type, ts: new Date().toISOString(), seq, data }));
    },
  };
}

const BLOCKS_UNAVAILABLE = 'Blocks are not available right now.';
const TXS_UNAVAILABLE = 'Transactions are not available right now.';
const FLOW_UNAVAILABLE = 'The 24h flow is not available right now.';
const EMPTY_CHAIN_TEXTS = ['No blocks available yet.', 'No transactions available yet.', 'Waiting for 24h flow data...'];

async function expectUnavailable(page: Page) {
  await expect(blockList(page)).toContainText(BLOCKS_UNAVAILABLE);
  await expect(txList(page)).toContainText(TXS_UNAVAILABLE);
  await expect(flowCard(page)).toContainText(FLOW_UNAVAILABLE);
  for (const text of EMPTY_CHAIN_TEXTS) await expect(page.getByText(text)).toHaveCount(0);
  // There are no rows whose age a notice could give.
  await expect(staleNotice(page)).toHaveCount(0);
}

test('an overview that fails to load is not shown as an empty chain, and can be asked for again @smoke', async ({ page }) => {
  const served = await serveOverview(page);
  served.fail();
  await page.goto('/');

  await expectUnavailable(page);
  for (const card of [blockList(page), txList(page), flowCard(page)]) {
    await expect(card.getByRole('button', { name: 'Try again' })).toBeVisible();
  }
  // No figure that could not be counted: not "0 blocks in 24 hours".
  await expect(flowFigure(page, 'Blocks (24h)')).toHaveText('n/a');
  await expect(flowFigure(page, 'Avg tx/block (24h)')).toHaveText('n/a');
  await expect(flowFigure(page, 'Transfer volume (24h)')).toHaveText('n/a');

  served.mend();
  await blockList(page).getByRole('button', { name: 'Try again' }).click();
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  await expect(txList(page).locator('.latest-item')).toHaveCount(10);
  await expect(flowFigure(page, 'Blocks (24h)')).toHaveText('600');
  await expect(page.getByText('not available right now')).toHaveCount(0);
});

test('after a failed first load a new try does not put the page back to "loading" @smoke', async ({ page }) => {
  await page.clock.install({ time: new Date(NOW * 1000) });
  // Without the realtime connection the page asks again every 15 seconds.
  await page.routeWebSocket('**/ws', (socket) => socket.close());
  const served = await serveOverview(page);
  served.fail();
  await page.goto('/');
  await page.clock.runFor(2_000);
  await expectUnavailable(page);

  const before = served.asked();
  const release = served.hold();
  await page.clock.runFor(15_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before);
  await settle();

  // The new request is on its way: the page still says what it knows, which is nothing.
  await expectUnavailable(page);
  await expect(page.getByText('Loading blocks...')).toHaveCount(0);
  await expect(page.getByText('Loading transactions...')).toHaveCount(0);
  await expect(flowFigure(page, 'Blocks (24h)')).toHaveText('n/a');
  const supply = page.locator('.dashboard-metric').filter({ has: page.getByText('Circulating supply', { exact: true }) });
  await expect(supply.locator('.dashboard-metric-value')).toHaveText('N/A');
  release();
});

test('a refresh that fails keeps the rows and says from when they are @smoke', async ({ page }) => {
  await page.clock.install({ time: new Date(NOW * 1000) });
  await page.routeWebSocket('**/ws', (socket) => socket.close());
  const served = await serveOverview(page);
  await page.goto('/');
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  await expect(staleNotice(page)).toHaveCount(0);
  await page.clock.runFor(1_000);
  await settle();
  // Every answer so far has arrived by now; the requests after this point fail.
  const shownBy = await pageNow(page);

  served.fail();
  const before = served.asked();
  await page.clock.runFor(15_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before);
  // A failed request is tried once more, a second later; after that the refresh has failed.
  await page.clock.runFor(2_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before + 1);

  await expect(staleNotice(page)).toBeVisible();
  await expect(staleNotice(page)).toContainText('Showing data from 2026-09-05 12:00:');
  // The rows arrived between the test's noon and the moment they were seen on screen.
  const dataAt = await noticeTime(page);
  expect(dataAt).toBeGreaterThanOrEqual(NOW * 1000);
  expect(dataAt).toBeLessThanOrEqual(shownBy);
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  await expect(txList(page).locator('.latest-item')).toHaveCount(10);
  await expect(flowFigure(page, 'Blocks (24h)')).toHaveText('600');
  await expect(page.getByText('not available right now')).toHaveCount(0);

  // Once an answer arrives the notice goes away.
  served.mend();
  await staleNotice(page).getByRole('button', { name: 'Try again' }).click();
  await expect(staleNotice(page)).toHaveCount(0);
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
});

test('rows that came with the page without their age, and could not be refreshed, count from when the page was opened @smoke', async ({ page }) => {
  await page.clock.install({ time: new Date(NOW * 1000) });
  const served = await serveOverview(page);
  served.fail();
  // The production server puts the overview into the page itself; the client then asks for a fresh one.
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await route.fetch();
    const boot = renderBootData({ dashboardOverview: overviewData() });
    await route.fulfill({ response, body: (await response.text()).replace('</head>', `${boot}</head>`) });
  });
  await page.goto('/');
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  const shownBy = await pageNow(page);
  await page.clock.runFor(2_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(1);

  await expect(staleNotice(page)).toBeVisible();
  const dataAt = await noticeTime(page);
  expect(dataAt).toBeGreaterThanOrEqual(NOW * 1000);
  expect(dataAt).toBeLessThanOrEqual(shownBy);
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
});

// The server gives an overview's age, not its time of day: this computer's clock is two hours
// ahead of the server's, and the time shown must still be 90 seconds before the answer.
const SKEWED = NOW + 7_200;

test('rows the server could not rebuild say so at once, with their age, also when this computer\'s clock is off @smoke', async ({ page }) => {
  await page.clock.install({ time: new Date(SKEWED * 1000) });
  await page.routeWebSocket('**/ws', (socket) => socket.close());
  const served = await serveOverview(page, overviewData({ ageSeconds: 90, stale: true }));
  await page.goto('/');
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  const shownBy = await pageNow(page);

  // No request failed: the server answered with the rows it kept, and said they are 90 seconds old.
  await expect(staleNotice(page)).toBeVisible();
  await expect(staleNotice(page)).toContainText('Showing data from 2026-09-05 13:58:');
  const dataAt = await noticeTime(page);
  expect(dataAt).toBeGreaterThanOrEqual(SKEWED * 1000 - 90_000);
  expect(dataAt).toBeLessThanOrEqual(shownBy - 90_000);
  await expect(txList(page).locator('.latest-item')).toHaveCount(10);

  // A rebuilt overview arrives: the notice goes.
  served.serve(overviewData({ ageSeconds: 0 }));
  await staleNotice(page).getByRole('button', { name: 'Try again' }).click();
  await expect(staleNotice(page)).toHaveCount(0);
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
});

test('rows that came with the page and could not be refreshed are dated by the age the server gave @smoke', async ({ page }) => {
  await page.clock.install({ time: new Date(SKEWED * 1000) });
  const served = await serveOverview(page);
  served.fail();
  // The server kept this overview for 90 seconds before it put it into the page.
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await route.fetch();
    const boot = renderBootData({ dashboardOverview: overviewData({ ageSeconds: 90 }) });
    await route.fulfill({ response, body: (await response.text()).replace('</head>', `${boot}</head>`) });
  });
  await page.goto('/');
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  const shownBy = await pageNow(page);
  await page.clock.runFor(2_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(1);

  await expect(staleNotice(page)).toBeVisible();
  const dataAt = await noticeTime(page);
  expect(dataAt).toBeGreaterThanOrEqual(SKEWED * 1000 - 90_000);
  expect(dataAt).toBeLessThanOrEqual(shownBy - 90_000);
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
});

test('a refresh that brings an overview the server kept for a while ends the notice @smoke', async ({ page }) => {
  await page.clock.install({ time: new Date(NOW * 1000) });
  await page.routeWebSocket('**/ws', (socket) => socket.close());
  const served = await serveOverview(page);
  await page.goto('/');
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  await page.clock.runFor(1_000);
  await settle();

  served.fail();
  const before = served.asked();
  await page.clock.runFor(15_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before);
  await page.clock.runFor(2_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before + 1);
  await expect(staleNotice(page)).toBeVisible();

  // The answer is an overview the server built 15 seconds ago, before the request that failed. It
  // is still a refresh that succeeded and no fallback, so the notice goes.
  served.mend();
  served.serve(overviewData({ ageSeconds: 15 }));
  await staleNotice(page).getByRole('button', { name: 'Try again' }).click();
  await expect(staleNotice(page)).toHaveCount(0);
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
});

test('over the realtime connection the notice stays, with the time of the rows, until a refresh succeeds @smoke', async ({ page }) => {
  await page.clock.install({ time: new Date(NOW * 1000) });
  const realtime = await realtimeConnection(page);
  const served = await serveOverview(page);
  await page.goto('/');
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  await page.clock.runFor(1_000);
  await settle();
  // Every answer so far has arrived by now; the requests after this point fail.
  const shownBy = await pageNow(page);

  // The first status after connecting asks for a fresh overview; that request fails.
  served.fail();
  const before = served.asked();
  await realtime.send('sync:status', idleAt(TIP));
  await page.clock.runFor(3_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before + 1);
  await expect(staleNotice(page)).toBeVisible();
  const dataAt = await noticeTime(page);
  expect(dataAt).toBeGreaterThanOrEqual(NOW * 1000);
  expect(dataAt).toBeLessThanOrEqual(shownBy);

  // The server repeats its unchanged status every few seconds. The page writes it into the overview
  // it keeps, without asking again: the rows are as old as before, and the notice still says so.
  await page.clock.runFor(90_000);
  await realtime.send('sync:status', idleAt(TIP));
  await page.clock.runFor(1_000);
  await settle();
  await expect(staleNotice(page)).toBeVisible();
  expect(await noticeTime(page)).toBe(dataAt);

  // A new block is announced and the request for it fails too: still the old rows, and their time.
  const beforeBlock = served.asked();
  await realtime.send('block:new', { hash: `${TIP + 1}`.padStart(64, 'b'), height: TIP + 1, time: NOW + 95, txCount: 1 });
  await page.clock.runFor(4_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(beforeBlock + 1);
  await settle();
  await expect(staleNotice(page)).toBeVisible();
  expect(await noticeTime(page)).toBe(dataAt);
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  await expect(blockList(page).locator('.latest-height').first()).toHaveText('#170,000');

  // An answer arrives: the notice goes, and the next repeated status does not bring it back.
  served.mend();
  await staleNotice(page).getByRole('button', { name: 'Try again' }).click();
  await expect(staleNotice(page)).toHaveCount(0);
  await realtime.send('sync:status', idleAt(TIP));
  await page.clock.runFor(1_000);
  await settle();
  await expect(staleNotice(page)).toHaveCount(0);
});

test('over the realtime connection a page without an overview stays "not available" until an answer arrives @smoke', async ({ page }) => {
  await page.clock.install({ time: new Date(NOW * 1000) });
  const realtime = await realtimeConnection(page);
  const served = await serveOverview(page);
  served.fail();
  await page.goto('/');
  await page.clock.runFor(2_000);
  await expectUnavailable(page);

  // Status and block messages find no overview to write into, and the requests they start fail.
  let before = served.asked();
  await realtime.send('sync:status', idleAt(TIP));
  await page.clock.runFor(3_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before + 1);
  await settle();
  await expectUnavailable(page);

  before = served.asked();
  await realtime.send('block:new', { hash: `${TIP + 1}`.padStart(64, 'b'), height: TIP + 1, time: NOW + 5, txCount: 1 });
  await page.clock.runFor(4_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before + 1);
  await settle();
  await expectUnavailable(page);

  // The request the next block starts is answered: the rows appear without a press of a button.
  served.mend();
  await realtime.send('block:new', { hash: `${TIP + 2}`.padStart(64, 'b'), height: TIP + 2, time: NOW + 10, txCount: 1 });
  await page.clock.runFor(4_000);
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  await expect(page.getByText('not available right now')).toHaveCount(0);
});

// A 200 does not have to be an overview: a proxy in front of the API can answer with a page of its
// own, and an answer can come without data or without the lists.
const NOT_AN_OVERVIEW: Array<[string, string, string]> = [
  ['an answer without data', 'application/json', JSON.stringify({ success: false })],
  ['a web page', 'text/html', '<!doctype html><title>Just a moment...</title><p>Checking your browser.</p>'],
  ['an answer without the two lists', 'application/json', JSON.stringify({ success: true, data: { stats: {} } })],
];

for (const [what, contentType, body] of NOT_AN_OVERVIEW) {
  test(`${what} with status 200 is a failed request, not an empty chain @smoke`, async ({ page }) => {
    const served = await serveOverview(page);
    served.answerWith(contentType, body);
    await page.goto('/');

    await expectUnavailable(page);
    await expect(flowFigure(page, 'Blocks (24h)')).toHaveText('n/a');

    served.mend();
    await blockList(page).getByRole('button', { name: 'Try again' }).click();
    await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
    await expect(page.getByText('not available right now')).toHaveCount(0);
  });
}

test('an answer that is not an overview does not replace the rows on screen @smoke', async ({ page }) => {
  await page.clock.install({ time: new Date(NOW * 1000) });
  await page.routeWebSocket('**/ws', (socket) => socket.close());
  const served = await serveOverview(page);
  await page.goto('/');
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  await page.clock.runFor(1_000);
  await settle();

  served.answerWith('application/json', JSON.stringify({ success: false }));
  const before = served.asked();
  await page.clock.runFor(15_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before);
  await page.clock.runFor(2_000);
  await expect.poll(() => served.asked()).toBeGreaterThan(before + 1);

  await expect(staleNotice(page)).toBeVisible();
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  await expect(txList(page).locator('.latest-item')).toHaveCount(10);
  await expect(flowFigure(page, 'Blocks (24h)')).toHaveText('600');
  for (const text of EMPTY_CHAIN_TEXTS) await expect(page.getByText(text)).toHaveCount(0);
});

test('data put into the page that is not an overview is not shown as an empty chain @smoke', async ({ page }) => {
  const served = await serveOverview(page);
  served.fail();
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await route.fetch();
    const boot = renderBootData({ dashboardOverview: { stats: {} } });
    await route.fulfill({ response, body: (await response.text()).replace('</head>', `${boot}</head>`) });
  });
  await page.goto('/');

  await expectUnavailable(page);
  await expect(flowFigure(page, 'Blocks (24h)')).toHaveText('n/a');
});

test('a page that is offline and has no rows says the data is not available @smoke', async ({ page }) => {
  await page.clock.install({ time: new Date(NOW * 1000) });
  await page.routeWebSocket('**/ws', (socket) => socket.close());
  await serveOverview(page);
  await page.goto('/');
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);

  // The visitor reads another page for more than five minutes: the overview is no longer kept.
  await page.getByRole('navigation', { name: 'Footer links' }).getByRole('link', { name: 'About' }).click();
  await expect(page).toHaveURL(/\/about$/);
  // The address changes at once, but the home page stays on screen until the other page's code has
  // arrived, and a home page on screen would ask for its overview again when the clock jumps.
  await expect(page.getByRole('heading', { name: 'About DeFCoN' })).toBeVisible();
  await expect(page.locator('.dashboard')).toHaveCount(0);
  await page.clock.fastForward('06:00');
  // The browser reports that it went offline. (Taking the test browser's network away would not do:
  // the stubbed API answers without a network.)
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.getByRole('navigation', { name: 'Footer links' }).getByRole('link', { name: 'Dashboard' }).click();
  await expect(page).toHaveURL(/\/$/);

  await expectUnavailable(page);
  await expect(flowFigure(page, 'Blocks (24h)')).toHaveText('n/a');

  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  await expect(page.getByText('not available right now')).toHaveCount(0);
});

test('an overview without rows is an empty chain view, not a failure @smoke', async ({ page }) => {
  await serveOverview(page, { stats: { flow24h: [], txCount24h: 0, blockCount24h: 0 }, ...rows(0) });
  await page.goto('/');

  await expect(blockList(page)).toContainText('No blocks available yet.');
  await expect(txList(page)).toContainText('No transactions available yet.');
  await expect(flowCard(page)).toContainText('Waiting for 24h flow data...');
  // The server counted and found no block: that is a figure.
  await expect(flowFigure(page, 'Blocks (24h)')).toHaveText('0');
  await expect(page.getByText('not available right now')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  await expect(staleNotice(page)).toHaveCount(0);
});

test('24h figures an older server does not send are n/a, not 0 and not another figure @smoke', async ({ page }) => {
  // Before 2026-12 the server sent the hourly flow and the total of all outputs, stakes included.
  const stats = { flow24h: flowOfLastDay(), txCount24h: 1440, totalValueTransferred24h: 302_311_539.98 };
  await serveOverview(page, { stats, ...rows(10) });
  await page.goto('/');

  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
  await expect(flowFigure(page, 'Blocks (24h)')).toHaveText('n/a');
  await expect(flowFigure(page, 'Avg tx/block (24h)')).toHaveText('n/a');
  await expect(flowFigure(page, 'Transfer volume (24h)')).toHaveText('n/a');
});

test('while the first overview is on its way the page says it is loading @smoke', async ({ page }) => {
  const served = await serveOverview(page);
  const release = served.hold();
  await page.goto('/');

  await expect(blockList(page)).toContainText('Loading blocks...');
  await expect(txList(page)).toContainText('Loading transactions...');
  await expect(flowFigure(page, 'Blocks (24h)')).toHaveText('...');
  await expect(page.getByText('not available right now')).toHaveCount(0);
  for (const text of EMPTY_CHAIN_TEXTS.slice(0, 2)) await expect(page.getByText(text)).toHaveCount(0);

  release();
  await expect(blockList(page).locator('.latest-item-shell')).toHaveCount(10);
});
