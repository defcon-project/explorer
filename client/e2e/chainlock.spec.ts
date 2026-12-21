import { expect, test, type Locator, type Page, type WebSocketRoute } from '@playwright/test';
import { stubApi } from './apiStub';

// A ChainLock makes a block final. The pages say "ChainLocked" or "Awaiting ChainLock" only when
// the server says so, say nothing when it does not, and follow a new lock without a reload.

const BLOCK_TIME = 1_788_609_600; // 2026-09-05 12:00:00 UTC
const TIP = 123_456;
const HASH = 'a'.repeat(64);
const TXID = `d${'e'.repeat(62)}f`;
const ADDRESS = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const OTHER = `D${'R'.repeat(33)}`;
const STAKER = 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf';

const NOT_FOUND = { status: 404, json: { success: false, error: { code: 'NOT_FOUND', message: 'Not found' } } };
const NO_TXS = { success: true, data: [], pagination: { page: 1, limit: 20, total: 0, pages: 1 } };

/** A realtime connection that stays open: `lock()` announces a ChainLock, `newBlock()` a block. */
async function realtime(page: Page) {
  let socket: WebSocketRoute | null = null;
  let seq = 1;
  const send = async (type: string, data: Record<string, unknown>) => {
    await expect.poll(() => socket !== null).toBe(true);
    seq += 1;
    socket!.send(JSON.stringify({ type, ts: new Date().toISOString(), seq, data }));
  };
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
    ws.send(JSON.stringify({ type: 'hello', ts: new Date().toISOString(), seq: 1, data: {} }));
  });
  return {
    lock: () => send('chainlock:new', { height: TIP, hash: HASH }),
    newBlock: () => send('block:new', { hash: 'c'.repeat(64), height: TIP + 1, time: BLOCK_TIME + 150, txCount: 1 }),
  };
}

function block(extra: Record<string, unknown> = {}) {
  return {
    hash: HASH, height: TIP, confirmations: 1, size: 538, version: 0x20000000, merkleroot: 'b'.repeat(64),
    time: BLOCK_TIME, mediantime: BLOCK_TIME, nonce: 0, bits: '190a969d', difficulty: 400_000_000, chainwork: '0', nTx: 0,
    rewardSat: 1_050_000_000_000, totalValueOutSat: 0, txids: [], reward: 10_500, totalValueOut: 0,
    previousblockhash: 'e'.repeat(64), ...extra,
  };
}

function transaction(extra: Record<string, unknown> = {}) {
  const output = (n: number, value: number, address: string) => ({
    n, value, valueSat: String(Math.round(value * 1e8)), scriptPubKey: { asm: '', hex: '', type: 'pubkeyhash', addresses: [address] },
  });
  return {
    txid: TXID, blockhash: HASH, blockheight: TIP, blocktime: BLOCK_TIME, version: 3, size: 225, locktime: 0,
    vin: [{ txid: 'f'.repeat(64), vout: 0, sequence: 0, address: ADDRESS, value: 15, valueSat: '1500000000' }],
    vout: [output(0, 10, OTHER), output(1, 4.9999, ADDRESS)],
    totalValueIn: 15, totalValueOut: 14.9999, fee: 0.0001,
    totalValueInSat: '1500000000', totalValueOutSat: '1499990000', feeSat: '10000',
    isCoinbase: false, confirmations: 1, ...extra,
  };
}

/** The right edge of an element; the page must not hide a badge beyond the edge of its card. */
async function rightEdge(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('not rendered');
  return box.x + box.width;
}

async function fitsThePage(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

for (const [answer, label, tone] of [[true, 'ChainLocked', /success/], [false, 'Awaiting ChainLock', /warning/]] as const) {
  test(`a block page says "${label}" beside the confirmations @smoke`, async ({ page }) => {
    await stubApi(page, {
      [`/api/block/${TIP}`]: { success: true, data: block({ chainLocked: answer }) },
      [`/api/block/${TIP}/txs`]: NO_TXS,
    });
    await page.goto(`/block/${TIP}`);

    const header = page.locator('.card-header').filter({ hasText: 'Block Details' });
    const badge = header.locator('.chainlock-badge');
    await expect(badge).toHaveText(label);
    await expect(badge).toHaveClass(tone);
    await expect(header.getByText('1 Confirmations')).toBeVisible();
    // On a phone the two badges may take two lines, but they stay inside the card, and the title
    // beside them keeps its one line.
    const title = await header.getByRole('heading', { name: 'Block Details' }).boundingBox();
    expect(title?.height).toBeLessThan(36);
    expect(await rightEdge(badge)).toBeLessThanOrEqual(await rightEdge(header) + 0.5);
    expect(await rightEdge(header.getByText('1 Confirmations'))).toBeLessThanOrEqual(await rightEdge(header) + 0.5);
    await fitsThePage(page);
  });
}

for (const [name, extra] of [
  ['no ChainLock state', {}],
  ['a ChainLock state that is not yes or no', { chainLocked: 'true' }],
  ['an empty ChainLock state', { chainLocked: null }],
] as const) {
  test(`a block page claims nothing about a ChainLock when the server sends ${name} @smoke`, async ({ page }) => {
    await stubApi(page, {
      [`/api/block/${TIP}`]: { success: true, data: block(extra) },
      [`/api/block/${TIP}/txs`]: NO_TXS,
    });
    await page.goto(`/block/${TIP}`);

    await expect(page.getByText('1 Confirmations')).toBeVisible();
    await expect(page.locator('.chainlock-badge')).toHaveCount(0);
    // Of the page's own content: the footer names the commit the build was made from, in the
    // words of its author, and those can be about ChainLocks.
    await expect(page.getByRole('main').getByText(/ChainLock/)).toHaveCount(0);
  });
}

test('an open block page turns from "Awaiting ChainLock" to "ChainLocked" when the lock is announced @smoke', async ({ page }) => {
  await stubApi(page, { [`/api/block/${TIP}/txs`]: NO_TXS });
  const live = await realtime(page);
  let locked = false;
  await page.route(`**/api/block/${TIP}`, (route) =>
    route.fulfill({ json: { success: true, data: block({ chainLocked: locked }) } }));

  await page.goto(`/block/${TIP}`);
  const badge = page.locator('.chainlock-badge');
  await expect(badge).toHaveText('Awaiting ChainLock');

  locked = true;
  await live.lock();
  await expect(badge).toHaveText('ChainLocked');
  await expect(badge).toHaveClass(/success/);
});

test('an answer that left the server just before the lock does not keep the page on "Awaiting ChainLock" @smoke', async ({ page }) => {
  await stubApi(page, { [`/api/block/${TIP}/txs`]: NO_TXS });
  const live = await realtime(page);
  let announced = false;
  let askedSince = 0;
  // The first answer after the announcement still says "not yet"; only a later one has the lock.
  await page.route(`**/api/block/${TIP}`, (route) => {
    if (announced) askedSince += 1;
    return route.fulfill({ json: { success: true, data: block({ chainLocked: announced && askedSince >= 2 }) } });
  });

  await page.goto(`/block/${TIP}`);
  const badge = page.locator('.chainlock-badge');
  await expect(badge).toHaveText('Awaiting ChainLock');

  announced = true;
  await live.lock();
  await expect(badge).toHaveText('ChainLocked');
});

test('a page that shows only locked blocks does not ask again when a lock is announced @smoke', async ({ page }) => {
  await stubApi(page, { [`/api/block/${TIP}/txs`]: NO_TXS });
  const live = await realtime(page);
  let asked = 0;
  await page.route(`**/api/block/${TIP}`, (route) => {
    asked += 1;
    return route.fulfill({ json: { success: true, data: block({ chainLocked: true, confirmations: asked }) } });
  });

  await page.goto(`/block/${TIP}`);
  await expect(page.locator('.chainlock-badge')).toHaveText('ChainLocked');
  await expect(page.getByText('1 Confirmations')).toBeVisible();

  await live.lock();
  // Longer than the second look the page takes after a lock.
  await page.waitForTimeout(2_600);
  expect(asked).toBe(1);
  // The connection was open all along: a new block does make the page ask again.
  await live.newBlock();
  await expect(page.getByText('2 Confirmations')).toBeVisible();
});

test('a block page opened by hash drops its ChainLock state when the block is replaced @smoke', async ({ page }) => {
  await stubApi(page);
  const live = await realtime(page);
  let replaced = false;
  await page.route(`**/api/block/${HASH}`, (route) =>
    replaced ? route.fulfill(NOT_FOUND) : route.fulfill({ json: { success: true, data: block({ chainLocked: false }) } }));
  await page.route(`**/api/block/${HASH}/txs?*`, (route) => route.fulfill({ json: NO_TXS }));

  await page.goto(`/block/${HASH}`);
  await expect(page.locator('.chainlock-badge')).toHaveText('Awaiting ChainLock');

  replaced = true;
  await live.newBlock();
  await expect(page.getByText('Not in the current chain')).toBeVisible();
  await expect(page.locator('.chainlock-badge')).toHaveCount(0);
});

test('a transaction page shows the ChainLock of its block beside the confirmations, and follows the lock @smoke', async ({ page }) => {
  await stubApi(page);
  const live = await realtime(page);
  let locked = false;
  await page.route(`**/api/tx/${TXID}`, (route) =>
    route.fulfill({ json: { success: true, data: transaction({ chainLocked: locked }) } }));

  await page.goto(`/tx/${TXID}`);
  const heading = page.locator('.tx-head');
  const badge = heading.locator('.chainlock-badge');
  await expect(badge).toHaveText('Awaiting ChainLock');
  await expect(badge).toHaveClass(/warning/);
  // The confirmations and the type of the transaction read as before.
  await expect(page.locator('.tx-confirmations')).toHaveText('1 confirmation');
  await expect(page.locator('.tx-head-title .badge')).toHaveText(['Transfer']);
  expect(await rightEdge(badge)).toBeLessThanOrEqual(await rightEdge(heading) + 0.5);
  await fitsThePage(page);

  locked = true;
  await live.lock();
  await expect(badge).toHaveText('ChainLocked');
  await expect(badge).toHaveClass(/success/);
  await expect(page.locator('.tx-confirmations')).toHaveText('1 confirmation');
});

test('a transaction page claims nothing about a ChainLock when the server does not say @smoke', async ({ page }) => {
  await stubApi(page, { [`/api/tx/${TXID}`]: { success: true, data: transaction() } });
  await page.goto(`/tx/${TXID}`);

  await expect(page.locator('.tx-confirmations')).toHaveText('1 confirmation');
  await expect(page.locator('.chainlock-badge')).toHaveCount(0);
  await expect(page.locator('.tx-head').getByText(/ChainLock/)).toHaveCount(0);
});

test('a transaction page drops the ChainLock state when its block is replaced @smoke', async ({ page }) => {
  await stubApi(page);
  const live = await realtime(page);
  let replaced = false;
  await page.route(`**/api/tx/${TXID}`, (route) =>
    replaced ? route.fulfill(NOT_FOUND) : route.fulfill({ json: { success: true, data: transaction({ chainLocked: false }) } }));

  await page.goto(`/tx/${TXID}`);
  await expect(page.locator('.chainlock-badge')).toHaveText('Awaiting ChainLock');

  replaced = true;
  await live.newBlock();
  await expect(page.locator('.tx-confirmations')).toHaveText('Not in the current chain');
  await expect(page.locator('.chainlock-badge')).toHaveCount(0);
});

const listRow = (n: number, extra: Record<string, unknown>) => ({
  hash: `${n}`.padStart(64, 'b'), height: TIP - n, time: BLOCK_TIME - n * 150, nTx: 3, confirmations: n + 1,
  reward: 10_500, minedBy: ADDRESS, producer: { address: STAKER, kind: 'staker' }, size: 900,
  difficulty: 1, totalValueOut: 0, ...extra,
});
/** The newest block waits for its lock, the ones below are locked, and the server said nothing of the last two. */
const listRows = (newestLocked: boolean) => Array.from({ length: 10 }, (_, n) =>
  listRow(n, n >= 8 ? {} : { chainLocked: n === 0 ? newestLocked : true }));

test('the blocks page has a ChainLock column that says locked, awaiting or unknown, and follows the lock @smoke', async ({ page }) => {
  await page.clock.setFixedTime(new Date(BLOCK_TIME * 1000));
  await stubApi(page);
  const live = await realtime(page);
  let locked = false;
  await page.route('**/api/blocks?*', (route) => route.fulfill({ json: {
    success: true, data: listRows(locked), cursor: { mode: 'cursor', hasMore: false, next: null },
  } }));

  await page.goto('/blocks');
  const table = page.locator('table');
  await expect(table.getByRole('columnheader', { name: 'ChainLock' })).toBeVisible();
  const cell = (row: number) => table.locator('tbody tr').nth(row).locator('td').last();
  await expect(cell(0)).toHaveText('Awaiting ChainLock');
  await expect(cell(1)).toHaveText('ChainLocked');
  await expect(cell(7)).toHaveText('ChainLocked');
  // No answer is not "not locked".
  await expect(cell(8)).toHaveText('Unknown');
  await expect(cell(8).locator('.chainlock-badge')).toHaveCount(0);

  locked = true;
  await live.lock();
  await expect(cell(0)).toHaveText('ChainLocked');
  await expect(cell(8)).toHaveText('Unknown');
});

test('each latest block on the home page carries its ChainLock mark, the row stays as tall, and the mark follows the lock @smoke', async ({ page }) => {
  await page.clock.setFixedTime(new Date(BLOCK_TIME * 1000));
  await stubApi(page);
  const live = await realtime(page);
  let locked = false;
  await page.route('**/api/dashboard/overview?*', (route) => route.fulfill({ json: {
    success: true, data: { stats: {}, blocks: listRows(locked), txs: [], transfers: [] },
  } }));

  await page.goto('/');
  const rows = page.locator('.latest-card')
    .filter({ has: page.getByRole('heading', { name: 'Latest Blocks' }) })
    .locator('.latest-item-shell');
  await expect(rows).toHaveCount(10);
  const mark = (row: number) => rows.nth(row).locator('.chainlock-mark');
  // The words are there for a screen reader and in the tooltip; the row shows the icon.
  await expect(mark(0)).toHaveText('Awaiting ChainLock');
  await expect(mark(0)).toHaveClass(/awaiting/);
  await expect(mark(0)).toHaveAttribute('title', /No ChainLock covers this block yet/);
  await expect(mark(1)).toHaveText('ChainLocked');
  await expect(mark(1)).toHaveClass(/locked/);
  await expect(mark(1)).toHaveAttribute('title', /it is final/);
  await expect(mark(8)).toHaveCount(0);
  await expect(mark(0).locator('svg')).toBeVisible();

  // A row with a mark is exactly as tall as one without. The ninth row has no mark; the tenth has
  // none either, but as the last of the list it has no line under it.
  await page.evaluate(() => document.fonts.ready);
  const heights = await rows.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
  for (const height of heights.slice(0, 8)) expect(Math.abs(height - heights[8])).toBeLessThanOrEqual(0.1);

  locked = true;
  await live.lock();
  await expect(mark(0)).toHaveText('ChainLocked');
  await expect(mark(0)).toHaveClass(/locked/);
});

const peers = [{ addr: '203.0.113.1:8192', subver: '/DeFCoN:23.1.1/', synced_blocks: TIP, synced_headers: TIP, inbound: false }];
const networkAnswer = (chainLock?: unknown) => ({
  success: true,
  data: { connections: 1, protocolversion: 70243, blockHeight: TIP, peers, ...(chainLock === undefined ? {} : { chainLock }) },
});
const lastChainLock = (page: Page) =>
  page.locator('.stat-card').filter({ has: page.locator('.stat-label', { hasText: 'Last ChainLock' }) });

test('the Network page names the newest ChainLock and how far the chain is past it @smoke', async ({ page }) => {
  let chainLock: unknown = { enabled: true, height: TIP - 1, hash: HASH, blocksBehind: 1 };
  await stubApi(page);
  await page.route('**/api/network', (route) => route.fulfill({ json: networkAnswer(chainLock) }));

  await page.goto('/network');
  const tile = lastChainLock(page);
  await expect(tile.locator('.stat-value')).toHaveText('#123,455');
  await expect(tile.getByRole('link', { name: '#123,455' })).toHaveAttribute('href', `/block/${TIP - 1}`);
  await expect(tile.locator('.stat-meta')).toHaveText('1 block above it is not locked yet');
  await fitsThePage(page);
  // The six tiles fill their rows: none is left alone on a line.
  const tops = await page.locator('.network-stats .stat-card')
    .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  expect(tops).toHaveLength(6);
  for (const top of tops) expect(tops.filter((other) => other === top).length).toBeGreaterThanOrEqual(2);

  for (const [answer, value, note] of [
    [{ enabled: true, height: TIP, hash: HASH, blocksBehind: 0 }, '#123,456', 'The newest block is locked'],
    [{ enabled: true, height: TIP - 3, hash: HASH, blocksBehind: 3 }, '#123,453', '3 blocks above it are not locked yet'],
    [{ enabled: true, height: null, hash: null, blocksBehind: null }, 'None yet', 'The node has not seen a ChainLock'],
    [{ enabled: false, height: null, hash: null, blocksBehind: null }, 'Switched off', 'The node is not enforcing ChainLocks'],
    // The server has no current reading, or is an older one that does not send the field.
    [null, 'Unknown', 'No current reading from the node'],
    [undefined, 'Unknown', 'No current reading from the node'],
  ] as const) {
    chainLock = answer;
    await page.goto('/network');
    await expect(tile.locator('.stat-value')).toHaveText(value);
    await expect(tile.locator('.stat-meta')).toHaveText(note);
    if (!value.startsWith('#')) await expect(tile.getByRole('link')).toHaveCount(0);
  }
});

test('after a failed refresh the Network page no longer shows the old ChainLock as the current one @smoke', async ({ page }) => {
  await page.clock.install();
  await stubApi(page);
  let failing = false;
  await page.route('**/api/network', (route) => failing
    ? route.fulfill({ status: 503, json: { success: false, error: { code: 'UNAVAILABLE', message: 'Could not fetch network info' } } })
    : route.fulfill({ json: networkAnswer({ enabled: true, height: TIP, hash: HASH, blocksBehind: 0 }) }));

  await page.goto('/network');
  const tile = lastChainLock(page);
  await expect(tile.locator('.stat-value')).toHaveText('#123,456');

  failing = true;
  await page.clock.fastForward(31_000);
  await page.clock.resume();
  await expect(tile.locator('.stat-value')).toHaveText('Unknown');
  await expect(tile.getByRole('link')).toHaveCount(0);
  await expect(tile.locator('.stat-meta')).toHaveText('No current reading from the node');
});
