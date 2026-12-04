import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { renderBootData } from '../../server/src/utils/bootData';
import { stubApi } from './apiStub';

for (const [path, endpoint] of [['/blocks', '/api/blocks'], ['/txs', '/api/txs'], ['/mempool', '/api/mempool']]) {
  test(`fallback polling refreshes ${path} without WebSocket @smoke`, async ({ page }) => {
    await page.clock.install();
    await page.routeWebSocket('**/ws', (socket) => socket.close());
    await stubApi(page);
    let requests = 0;
    await page.route(`**${endpoint}?*`, (route) => {
      requests += 1;
      return route.fulfill({ json: { success: true, data: path === '/mempool'
        ? { info: { size: 0, bytes: 0 }, txs: [] } : [], cursor: { hasMore: false } } });
    });
    await page.goto(path);
    await expect.poll(() => requests).toBeGreaterThan(0);
    await page.clock.runFor(100);
    const initial = requests;
    await page.clock.runFor(15000);
    await expect.poll(() => requests).toBeGreaterThan(initial);
  });
}

test('production-style CSP allows inert preload data to seed the real app @smoke', async ({ page }) => {
  await stubApi(page, {
    '/api/coin': { success: true, data: { INITIAL_REWARD: 10, MASTERNODE_COLLATERAL: 1000, BLOCK_TIME_SECONDS: 150 } },
  });
  await page.route('**/mining', async (route) => {
    const response = await route.fetch();
    const boot = renderBootData({ stats: {
      masternodes: 321, blockReward: 12, stakingReward: 2, avgBlockTime: 150,
      supply: { circulating: 1000000 },
      label: '</script><script>window.BOOT_INJECTED=true</script>',
    } });
    await route.fulfill({ response, headers: { ...response.headers(),
      'content-security-policy': "script-src 'self' https://www.googletagmanager.com" },
      body: (await response.text()).replace('</head>', `${boot}</head>`) });
  });
  await page.goto('/mining');
  await expect(page.locator('.rewards-kpi--mn .stat-value')).toHaveText('321');
  await expect(page.locator('#deftrack-boot')).toHaveCount(0);
  expect(await page.evaluate(() => 'BOOT_INJECTED' in window)).toBe(false);
});

test('malformed preload data does not prevent normal API rendering @smoke', async ({ page }) => {
  await stubApi(page, {
    '/api/stats': { success: true, data: { masternodes: 123, blockReward: 12, avgBlockTime: 150 } },
  });
  await page.route('**/mining', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('</head>',
      '<script type="application/json" id="deftrack-boot">{invalid</script></head>') });
  });
  await page.goto('/mining');
  await expect(page.locator('.rewards-kpi--mn .stat-value')).toHaveText('123');
});

const TIP = 170_000;
const NOW = 1_788_609_600; // 2026-09-05 12:00:00 UTC
const homeBlock = (height: number) => ({
  hash: `${height}`.padStart(64, 'b'), height, time: NOW - (TIP - height) * 150, nTx: 1, confirmations: 1, reward: 10_500,
  minedBy: 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ', producer: { address: 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf', kind: 'staker' }, size: 300,
});
const homeOverview = (tip: number) => ({
  success: true, data: { stats: {}, blocks: Array.from({ length: 10 }, (_, n) => homeBlock(tip - n)), txs: [], transfers: [] },
});
const idleAt = (height: number) => ({ state: 'idle', daemonHeight: height, lastSyncedHeight: height, blocksRemaining: 0, progress: 100, message: 'Already at chain tip.' });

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

/** Counts the requests for `endpoint` and lets the other routes answer them. */
async function countRequests(page: Page, endpoint: string) {
  const counter = { requests: 0 };
  await page.route(`**${endpoint}*`, (route) => {
    counter.requests += 1;
    return route.fallback();
  });
  return counter;
}

// A request a timer started reaches the route a moment later; give it that moment before saying none came.
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

test('an unchanged sync status the server repeats does not ask again, a changed one does @smoke', async ({ page }) => {
  await page.clock.install();
  const realtime = await realtimeConnection(page);
  await stubApi(page, { '/api/dashboard/overview': homeOverview(TIP) });
  const overview = await countRequests(page, '/api/dashboard/overview');
  await page.goto('/');
  await expect(page.locator('.latest-height').first()).toHaveText('#170,000');
  await page.clock.runFor(1_000);
  await settle();
  const loaded = overview.requests;

  // The first status after connecting asks again.
  await realtime.send('sync:status', idleAt(TIP));
  await page.clock.runFor(1_000);
  await expect.poll(() => overview.requests).toBeGreaterThan(loaded);
  await settle();
  const afterFirst = overview.requests;

  // The server sends the same status every ten seconds while no block comes.
  for (let n = 0; n < 3; n += 1) {
    await realtime.send('sync:status', idleAt(TIP));
    await page.clock.runFor(10_000);
  }
  await settle();
  expect(overview.requests).toBe(afterFirst);

  await realtime.send('sync:status', idleAt(TIP + 1));
  await page.clock.runFor(1_000);
  await expect.poll(() => overview.requests).toBeGreaterThan(afterFirst);
});

test('over the realtime connection a page still asks again once a minute, and not more often @smoke', async ({ page }) => {
  await page.clock.install();
  await realtimeConnection(page);
  await stubApi(page, { '/api/dashboard/overview': homeOverview(TIP) });
  const overview = await countRequests(page, '/api/dashboard/overview');
  await page.goto('/');
  await expect(page.locator('.latest-height').first()).toHaveText('#170,000');
  await page.clock.runFor(1_000);
  await settle();
  const initial = overview.requests;

  await page.clock.runFor(50_000);
  await settle();
  expect(overview.requests).toBe(initial);

  await page.clock.runFor(10_000);
  await expect.poll(() => overview.requests).toBeGreaterThan(initial);
});

test('a new block announced over the realtime connection is first on the home page @smoke', async ({ page }) => {
  const realtime = await realtimeConnection(page);
  let tip = TIP;
  await stubApi(page);
  await page.route('**/api/dashboard/overview*', (route) => route.fulfill({ json: homeOverview(tip) }));
  await page.goto('/');
  await expect(page.locator('.latest-height').first()).toHaveText('#170,000');

  tip = TIP + 1;
  await realtime.send('block:new', { hash: homeBlock(tip).hash, height: tip, time: homeBlock(tip).time, txCount: 1 });

  await expect(page.locator('.latest-height').first()).toHaveText('#170,001');
});

test('the mempool page keeps asking over the realtime connection, which announces no new unconfirmed transaction @smoke', async ({ page }) => {
  await page.clock.install();
  await realtimeConnection(page);
  await stubApi(page);
  const mempool = { requests: 0 };
  await page.route('**/api/mempool?*', (route) => {
    mempool.requests += 1;
    return route.fulfill({ json: { success: true, data: { info: { size: 0, bytes: 0 }, txs: [] } } });
  });
  await page.goto('/mempool');
  await expect.poll(() => mempool.requests).toBeGreaterThan(0);
  await page.clock.runFor(1_000);
  await settle();
  const initial = mempool.requests;

  await page.clock.runFor(15_000);
  await expect.poll(() => mempool.requests).toBeGreaterThan(initial);
});
