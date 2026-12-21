import { expect, test, type Locator, type Page, type WebSocketRoute } from '@playwright/test';
import { stubApi } from './apiStub';

// A transaction that is in no block yet has a page of its own: it says where the explorer's node
// has it (seen, InstantSend lock, block, ChainLock) and follows it without a reload. What the
// server does not say stays "not known", and a transaction the node does not have stays "not found".

const BLOCK_TIME = 1_788_609_600; // 2026-09-05 12:00:00 UTC
const SEEN = BLOCK_TIME - 40;
const TIP = 123_456;
const HASH = 'a'.repeat(64);
const TXID = `d${'e'.repeat(62)}f`;
const OTHER_TXID = `c${'e'.repeat(62)}f`;
const ADDRESS = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const OTHER = `D${'R'.repeat(33)}`;

const notFound = (node?: 'not-known' | 'unavailable') => ({
  status: 404,
  json: { success: false, error: { code: 'NOT_FOUND', message: 'Transaction not found', ...(node ? { node } : {}) } },
});

/** A realtime connection that stays open, and the events the server sends over it. */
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
    /** The node says something new of a followed transaction. */
    status: (txid = TXID) => send('tx:status', { txid }),
    newBlock: () => send('block:new', { hash: HASH, height: TIP, time: BLOCK_TIME, txCount: 2 }),
    lock: () => send('chainlock:new', { height: TIP, hash: HASH }),
  };
}

const output = (n: number, value: number, address: string) => ({
  n, value, valueSat: String(Math.round(value * 1e8)), scriptPubKey: { asm: '', hex: '', type: 'pubkeyhash', addresses: [address] },
});
const body = {
  version: 2, size: 226, locktime: 0, isCoinbase: false, isDonation: false,
  vin: [{ txid: 'f'.repeat(64), vout: 1, sequence: 4294967295, address: ADDRESS, value: 15, valueSat: '1500000000' }],
  vout: [output(0, 10, OTHER), output(1, 4.9999, ADDRESS)],
  totalValueIn: 15, totalValueOut: 14.9999, fee: 0.0001,
  totalValueInSat: '1500000000', totalValueOutSat: '1499990000', feeSat: '10000',
};

/** The server's answer for a transaction that waits for a block. */
function waiting(live: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return {
    txid: TXID, pending: true, confirmations: 0, ...body,
    live: { firstSeenAt: SEEN, instantLock: 'none-seen', state: 'mempool', checkedAt: SEEN + 10, stale: false, ...live },
    ...extra,
  };
}

/** The same transaction once a block holds it. */
function inBlock(extra: Record<string, unknown> = {}) {
  return { txid: TXID, blockhash: HASH, blockheight: TIP, blocktime: BLOCK_TIME, confirmations: 1, ...body, ...extra };
}

/** Serves the transaction; the test changes `answer.is` as the chain moves on. */
async function serve(page: Page, first: unknown) {
  const answer = { is: first };
  await page.route(`**/api/tx/${TXID}`, (route) => {
    const now = answer.is as { status?: number; json?: unknown };
    return now.status === 404 ? route.fulfill(now as never) : route.fulfill({ json: { success: true, data: answer.is } });
  });
  return answer;
}

function countRequests(page: Page, pathname: string) {
  const seen = { count: 0 };
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === pathname) seen.count += 1;
  });
  return seen;
}

/**
 * The page's own content. The footer names the commit the build was made from, in the words of
 * its author: what a test says is not on the page, it says of this.
 */
const content = (page: Page) => page.getByRole('main');
const headline = (page: Page) => page.locator('.tx-confirmations');
const step = (page: Page, key: string) => page.locator(`.tx-step[data-step="${key}"]`);
const detail = (page: Page, key: string) => step(page, key).locator('.tx-step-detail');
const fact = (page: Page, label: string): Locator =>
  page.locator('.tx-fact').filter({ has: page.getByText(label, { exact: true }) }).locator('dd');
/** Each step with its state, in the order they are shown. */
const steps = (page: Page) => page.locator('.tx-step').evaluateAll((items) =>
  items.map((item) => `${(item as HTMLElement).dataset.step}: ${item.className.replace('tx-step', '').trim()}`));

test('a transaction that waits for a block is followed to its lock, its block and its ChainLock without a reload @smoke', async ({ page }) => {
  await stubApi(page);
  const live = await realtime(page);
  const answer = await serve(page, waiting());

  await page.goto(`/tx/${TXID}`);
  await expect(headline(page)).toHaveText('Waiting for a block');
  await expect(headline(page)).toHaveClass(/unconfirmed/);
  await expect(page.locator('.tx-head-title .badge')).toHaveText(['Transfer']);
  // Nothing is said of a block, a count or a ChainLock that are not there.
  await expect(page.locator('.chainlock-badge')).toHaveCount(0);
  await expect(content(page).getByText(/\d confirmations?/)).toHaveCount(0);
  await expect(content(page).getByText('Transaction not found')).toHaveCount(0);
  expect(await steps(page)).toEqual(['seen: done', 'instantsend: waiting', 'block: waiting', 'chainlock: later']);
  await expect(step(page, 'seen').locator('time')).toHaveAttribute('datetime', new Date(SEEN * 1000).toISOString());
  await expect(detail(page, 'instantsend')).toHaveText('No lock yet');
  await expect(detail(page, 'block')).toHaveText('Waiting for a block');
  await expect(detail(page, 'chainlock')).toHaveText('After its block');
  await expect(fact(page, 'Block')).toHaveText('Not in a block yet');
  await expect(fact(page, 'Block time (UTC)')).toHaveText('N/A');
  await expect(fact(page, 'Network fee')).toHaveText('0.0001 DFCN');
  await expect(page.locator('.tx-io-table tbody tr')).toHaveCount(3);

  // The InstantSend lock arrives.
  answer.is = waiting({ instantLock: 'locked' });
  await live.status();
  await expect(detail(page, 'instantsend')).toHaveText('Locked');
  expect(await steps(page)).toEqual(['seen: done', 'instantsend: done', 'block: waiting', 'chainlock: later']);

  // A block takes it in; the explorer followed it, so what it saw stays on the page.
  const followed = { firstSeenAt: SEEN, instantLock: 'locked' };
  answer.is = inBlock({ chainLocked: false, live: followed });
  await live.newBlock();
  await expect(headline(page)).toHaveText('1 confirmation');
  await expect(headline(page)).not.toHaveClass(/unconfirmed/);
  await expect(page.locator('.tx-head .chainlock-badge')).toHaveText('Awaiting ChainLock');
  expect(await steps(page)).toEqual(['seen: done', 'instantsend: done', 'block: done', 'chainlock: waiting']);
  await expect(step(page, 'block').getByRole('link', { name: 'Block #123,456' })).toHaveAttribute('href', `/block/${TIP}`);
  await expect(detail(page, 'chainlock')).toHaveText('Awaiting ChainLock');
  await expect(fact(page, 'Block').getByRole('link')).toHaveText('#123,456');

  // The block gets its ChainLock.
  answer.is = inBlock({ chainLocked: true, live: followed });
  await live.lock();
  await expect(page.locator('.tx-head .chainlock-badge')).toHaveText('ChainLocked');
  expect(await steps(page)).toEqual(['seen: done', 'instantsend: done', 'block: done', 'chainlock: done']);
  await expect(detail(page, 'chainlock')).toHaveText('Final');
});

test('a transaction in a block that was never followed has no status steps @smoke', async ({ page }) => {
  await stubApi(page, { [`/api/tx/${TXID}`]: { success: true, data: inBlock({ chainLocked: true }) } });
  await page.goto(`/tx/${TXID}`);

  await expect(headline(page)).toHaveText('1 confirmation');
  await expect(page.locator('.tx-live')).toHaveCount(0);
});

test('only the page of the transaction that changed asks again @smoke', async ({ page }) => {
  await stubApi(page);
  const live = await realtime(page);
  const answer = await serve(page, waiting());
  const requests = countRequests(page, `/api/tx/${TXID}`);

  await page.goto(`/tx/${TXID}`);
  await expect(headline(page)).toHaveText('Waiting for a block');
  await page.waitForLoadState('networkidle');
  const before = requests.count;

  // The node reports on another transaction. A page that took it for its own would ask within a
  // quarter of a second.
  await live.status(OTHER_TXID);
  await page.waitForTimeout(1_000);
  expect(requests.count).toBe(before);

  // Then on this one.
  answer.is = waiting({ instantLock: 'locked' });
  await live.status(TXID);
  await expect(detail(page, 'instantsend')).toHaveText('Locked');
  expect(requests.count).toBe(before + 1);
});

test('the page of a transaction the node does not have says so, and shows it as soon as the node has it @smoke', async ({ page }) => {
  await stubApi(page);
  const live = await realtime(page);
  const answer = await serve(page, notFound('not-known'));

  await page.goto(`/tx/${TXID}`);
  await expect(page.getByText('Transaction not found')).toBeVisible();
  await expect(page.getByText(/our node does not have it waiting/)).toBeVisible();
  await expect(page.locator('.tx-id-value')).toHaveText(TXID);
  await expect(page.locator('.tx-live')).toHaveCount(0);

  answer.is = waiting();
  await live.status();
  await expect(headline(page)).toHaveText('Waiting for a block');
  await expect(content(page).getByText('Transaction not found')).toHaveCount(0);
  expect(await steps(page)).toEqual(['seen: done', 'instantsend: waiting', 'block: waiting', 'chainlock: later']);
});

test('without the realtime connection the page of a transaction the node does not have keeps asking, and shows it when the node has it @smoke', async ({ page }) => {
  await stubApi(page);
  await page.routeWebSocket('**/ws', (socket) => socket.close());
  const answer = await serve(page, notFound('not-known'));

  await page.goto(`/tx/${TXID}`);
  await expect(page.getByText(/our node does not have it waiting/)).toBeVisible();

  // No event announces the transaction. The page's general refresh without a connection comes
  // every 15 seconds; this page asks sooner.
  answer.is = waiting();
  await expect(headline(page)).toHaveText('Waiting for a block', { timeout: 9_000 });
});

test('a page that says "not found" keeps saying so while it asks again @smoke', async ({ page }) => {
  await stubApi(page);
  const live = await realtime(page);
  // The test can hold an answer back: the page then shows what it shows while it waits for one.
  let held: Promise<void> | null = null;
  let asked = 0;
  await page.route(`**/api/tx/${TXID}`, async (route) => {
    asked += 1;
    await held;
    await route.fulfill(notFound('not-known') as never);
  });

  await page.goto(`/tx/${TXID}`);
  await expect(page.getByText('Transaction not found')).toBeVisible();
  await page.waitForLoadState('networkidle');
  const before = asked;

  let release = () => {};
  held = new Promise<void>((resolve) => { release = resolve; });
  await live.status();
  await expect.poll(() => asked).toBe(before + 1);
  await page.waitForTimeout(300);
  await expect(content(page).getByText('Loading transaction...')).toHaveCount(0);
  await expect(page.getByText(/our node does not have it waiting/)).toBeVisible();

  release();
  await expect(page.getByText(/our node does not have it waiting/)).toBeVisible();
});

test('"not found" does not claim the node was asked when it could not be, or when the server does not say @smoke', async ({ page }) => {
  await stubApi(page);
  const answer = await serve(page, notFound('unavailable'));

  await page.goto(`/tx/${TXID}`);
  await expect(page.getByText('Transaction not found')).toBeVisible();
  await expect(page.getByText(/Our node cannot be asked right now, so it may still be waiting for a block/)).toBeVisible();
  await expect(content(page).getByText(/does not have it waiting/)).toHaveCount(0);

  // A server from before this feature says nothing of the node.
  answer.is = notFound();
  await page.reload();
  await expect(page.getByText("This transaction is not in the explorer's index. It may not be synced yet.")).toBeVisible();
  await expect(content(page).getByText(/our node/i)).toHaveCount(0);
});

test('when the node cannot be asked, the page says since when and keeps what it last reported @smoke', async ({ page }) => {
  await stubApi(page);
  await realtime(page);
  await serve(page, waiting({ stale: true, instantLock: 'locked' }));

  await page.goto(`/tx/${TXID}`);
  const note = page.locator('.tx-live-note.warning');
  await expect(note).toContainText('Live status unavailable since');
  await expect(note.locator('time')).toHaveAttribute('datetime', new Date((SEEN + 10) * 1000).toISOString());
  await expect(headline(page)).toHaveText('Waiting for a block');
  expect(await steps(page)).toEqual(['seen: done', 'instantsend: done', 'block: waiting', 'chainlock: later']);
});

test('a transaction our node no longer has waiting is not shown as waiting, and not as left out of the chain @smoke', async ({ page }) => {
  await stubApi(page);
  await realtime(page);
  await serve(page, waiting({ state: 'left-mempool' }));

  await page.goto(`/tx/${TXID}`);
  await expect(headline(page)).toHaveText("Not in our node's mempool");
  // The node reports no block for it, as a node without a transaction index does for a transaction
  // a block holds: the block step and the "Block" fact stay open.
  expect(await steps(page)).toEqual(['seen: done', 'instantsend: unknown', 'block: unknown', 'chainlock: unknown']);
  await expect(detail(page, 'block')).toHaveText('Not waiting in our node any more');
  await expect(fact(page, 'Block')).toHaveText('Not known');
  await expect(page.locator('.tx-live-note')).toHaveText(
    'Our node no longer has this transaction waiting. It may have been replaced or dropped, or a block may already hold it: '
    + 'this page shows it as soon as the explorer has read that block.',
  );
  await expect(page.locator('.tx-live-note.warning')).toHaveCount(0);
});

test('a block the node has and the explorer has not read yet is named without a link @smoke', async ({ page }) => {
  await stubApi(page);
  await realtime(page);
  await serve(page, waiting({ state: 'mined', minedHeight: TIP }));

  await page.goto(`/tx/${TXID}`);
  await expect(headline(page)).toHaveText('In block #123,456');
  await expect(detail(page, 'block')).toHaveText('Block #123,456, not read by the explorer yet');
  await expect(step(page, 'block').getByRole('link')).toHaveCount(0);
  // The "Block" fact names the same block, also without a link: the explorer has no page for it yet.
  await expect(fact(page, 'Block')).toHaveText('#123,456, not read by the explorer yet');
  await expect(fact(page, 'Block').getByRole('link')).toHaveCount(0);
  await expect(detail(page, 'chainlock')).toHaveText('After the explorer reads its block');
  expect(await steps(page)).toEqual(['seen: done', 'instantsend: unknown', 'block: done', 'chainlock: later']);
});

for (const [node, text] of [
  ['not-known', "Not in our node's mempool"],
  ['unavailable', 'Waiting for a block'],
] as const) {
  test(`a waiting transaction the server answers "not found" for (${node}) is not called replaced @smoke`, async ({ page }) => {
    await stubApi(page);
    const live = await realtime(page);
    const answer = await serve(page, waiting());

    await page.goto(`/tx/${TXID}`);
    await expect(headline(page)).toHaveText('Waiting for a block');

    answer.is = notFound(node);
    await live.status();
    if (node === 'not-known') {
      await expect(headline(page)).toHaveText(text);
      await expect(detail(page, 'block')).toHaveText('Not waiting in our node any more');
      await expect(fact(page, 'Block')).toHaveText('Not known');
    } else {
      await expect(page.locator('.tx-live-note.warning')).toContainText('Live status unavailable');
      await expect(headline(page)).toHaveText(text);
    }
    // It was in no block: nothing was replaced, and the page keeps the transaction.
    await expect(page.locator('.replaced-note')).toHaveCount(0);
    await expect(content(page).getByText('Not in the current chain')).toHaveCount(0);
    await expect(content(page).getByText('Transaction not found')).toHaveCount(0);
    await expect(page.locator('.tx-io-table tbody tr')).toHaveCount(3);
  });
}

test('a transaction that was in a block and now waits again shows no block, count or ChainLock of the old chain @smoke', async ({ page }) => {
  await stubApi(page);
  const live = await realtime(page);
  const answer = await serve(page, inBlock({ chainLocked: false }));

  await page.goto(`/tx/${TXID}`);
  await expect(headline(page)).toHaveText('1 confirmation');
  await expect(page.locator('.chainlock-badge')).toHaveText('Awaiting ChainLock');

  // Its block was replaced, and the node has the transaction back in its mempool.
  answer.is = waiting();
  await live.newBlock();
  await expect(headline(page)).toHaveText('Waiting for a block');
  await expect(page.locator('.chainlock-badge')).toHaveCount(0);
  await expect(fact(page, 'Block')).toHaveText('Not in a block yet');
  await expect(page.locator('.replaced-note')).toHaveCount(0);
});

test('without the realtime connection the page of a waiting transaction asks again every few seconds @smoke', async ({ page }) => {
  await stubApi(page);
  await page.routeWebSocket('**/ws', (socket) => socket.close());
  const answer = await serve(page, waiting());

  await page.goto(`/tx/${TXID}`);
  await expect(headline(page)).toHaveText('Waiting for a block');

  // No event announces the block. The page's general refresh without a connection comes every 15
  // seconds; the waiting transaction is asked for sooner.
  answer.is = inBlock({ chainLocked: false, live: { firstSeenAt: SEEN, instantLock: 'none-seen' } });
  await expect(headline(page)).toHaveText('1 confirmation', { timeout: 9_000 });
  await expect(detail(page, 'instantsend')).toHaveText('No lock seen');
});

test('a waiting transaction that arrives without its inputs and outputs claims no type and no amounts @smoke', async ({ page }) => {
  await stubApi(page);
  await realtime(page);
  await serve(page, {
    txid: TXID, pending: true, confirmations: 0,
    live: { firstSeenAt: null, instantLock: 'unknown', state: 'mempool', checkedAt: SEEN + 10, stale: false },
  });

  await page.goto(`/tx/${TXID}`);
  await expect(headline(page)).toHaveText('Waiting for a block');
  await expect(page.locator('.tx-head-title .badge')).toHaveCount(0);
  await expect(detail(page, 'seen')).toHaveText('Time not recorded');
  await expect(detail(page, 'instantsend')).toHaveText('Not known');
  await expect(fact(page, 'Network fee')).toHaveText('N/A');
  await expect(page.getByText('The inputs and outputs of this transaction are not available right now.')).toBeVisible();
});

test('an input the explorer cannot resolve has no amount, and the transaction no input total @smoke', async ({ page }) => {
  await stubApi(page);
  await realtime(page);
  const { totalValueIn: _in, totalValueInSat: _inSat, ...withoutTotal } = waiting();
  await serve(page, { ...withoutTotal, vin: [...body.vin, { txid: 'b'.repeat(64), vout: 0, sequence: 4294967295 }] });

  await page.goto(`/tx/${TXID}`);
  await expect(page.locator('.tx-io-table tbody tr')).toHaveCount(4);
  const unknownInput = page.locator('.tx-io-table tbody tr').nth(1);
  await expect(unknownInput.locator('.tx-io-target')).toHaveText('Unknown input');
  await expect(unknownInput.locator('.tx-io-amount')).toHaveText('N/A');
  await page.locator('details.tx-technical summary').click();
  await expect(page.locator('.tx-technical-list div').filter({ hasText: 'Total input' }).locator('dd')).toHaveText('N/A');
  await expect(page.locator('.tx-technical-list div').filter({ hasText: 'Total output' }).locator('dd')).toHaveText('14.9999 DFCN');
});

test('the search finds a waiting transaction and opens its page @smoke', async ({ page }) => {
  await stubApi(page, {
    '/api/search': { success: true, data: { type: 'transaction', matchedBy: 'txid', result: { txid: TXID } } },
  });
  await realtime(page);
  await serve(page, waiting());

  await page.goto(`/search?q=${TXID}`);
  await expect(page).toHaveURL(new RegExp(`/tx/${TXID}$`));
  await expect(headline(page)).toHaveText('Waiting for a block');
});

test('a search without a match offers to follow what looks like a transaction ID, and nothing else @smoke', async ({ page }) => {
  await stubApi(page);
  await realtime(page);
  await page.route((url) => url.pathname === '/api/search', (route) => route.fulfill({
    status: 404, json: { success: false, error: { code: 'NOT_FOUND', message: 'No results found' } },
  }));
  const answer = await serve(page, notFound('not-known'));

  await page.goto('/search?q=nothing-here');
  await expect(page.getByText('No results found')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Follow this transaction' })).toHaveCount(0);

  // Typed in capitals: the transaction's page has the ID as the chain writes it.
  await page.goto(`/search?q=${TXID.toUpperCase()}`);
  await expect(page.getByText('No results found')).toBeVisible();
  await expect(page.getByText(/its page shows it as soon as our node has it/)).toBeVisible();
  const follow = page.getByRole('link', { name: 'Follow this transaction' });
  await expect(follow).toHaveAttribute('href', `/tx/${TXID}`);

  await follow.click();
  await expect(page).toHaveURL(new RegExp(`/tx/${TXID}$`));
  await expect(page.getByText('Transaction not found')).toBeVisible();
  answer.is = waiting();
  await page.reload();
  await expect(headline(page)).toHaveText('Waiting for a block');
});

// With the shortest and with the longest words the steps and the "Block" fact can carry.
for (const [name, live] of [
  ['while the node cannot be asked', { stale: true }],
  ['with a block the explorer has not read yet', { state: 'mined', minedHeight: TIP }],
] as const) test(`the steps stand in one row on a wide window and under each other on a phone, and nothing reaches past the window (${name}) @smoke`, async ({ page }, testInfo) => {
  await stubApi(page);
  await realtime(page);
  await serve(page, waiting(live));

  await page.goto(`/tx/${TXID}`);
  await expect(page.locator('.tx-step')).toHaveCount(4);
  const boxes = await page.locator('.tx-step').evaluateAll((items) => items.map((item) => {
    const box = item.getBoundingClientRect();
    return { top: Math.round(box.top), left: Math.round(box.left), right: box.right, bottom: box.bottom };
  }));
  if (testInfo.project.name === 'mobile-chromium') {
    expect(new Set(boxes.map((box) => box.left)).size).toBe(1);
    for (let index = 1; index < boxes.length; index += 1) expect(boxes[index].top).toBeGreaterThanOrEqual(boxes[index - 1].bottom);
  } else {
    expect(new Set(boxes.map((box) => box.top)).size).toBe(1);
    for (let index = 1; index < boxes.length; index += 1) expect(boxes[index].left).toBeGreaterThanOrEqual(boxes[index - 1].right);
  }
  // No text of a step is cut off or pushed out of its box.
  const clipped = await page.locator('.tx-step-label, .tx-step-detail').evaluateAll((items) =>
    items.filter((item) => item.scrollWidth > item.clientWidth + 1).map((item) => item.textContent));
  expect(clipped).toEqual([]);
  const past = await page.locator('.tx-page').evaluate((root) => {
    const limit = window.innerWidth + 1;
    return [...root.querySelectorAll('*')].filter((element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && (box.right > limit || box.left < -1);
    }).map((element) => element.className);
  });
  expect(past).toEqual([]);
});
