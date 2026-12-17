import { expect, test, type Locator, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// The home page lists: each block names the address that made it (not the masternode it paid), the
// transactions list shows only transfers unless "All" is chosen, where each transaction carries the
// label the transaction page uses, and the two lists show the same number of rows.

const NOW = 1_788_609_600; // 2026-09-05 12:00:00 UTC
const STAKER = 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf';
const PAYEE = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const MINER = 'D9NofFTND226dT475V33QaHU9LKHK7UwVe';
const SENDER = 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d';
const TIP = 170_000;

const block = (n: number, producer: unknown) => ({
  hash: `${n}`.padStart(64, 'b'), height: TIP - n, time: NOW - n * 150, nTx: 3, confirmations: n + 1,
  reward: 10_500, minedBy: PAYEE, producer, size: 900,
});
const BLOCKS = Array.from({ length: 10 }, (_, n) =>
  block(n, n === 8 ? null : n === 9 ? { address: MINER, kind: 'miner' } : { address: STAKER, kind: 'staker' }));

const marker = { value: 0, scriptPubKey: { type: 'nonstandard', addresses: [] } };
const pay = (value: number, address: string) => ({ value, scriptPubKey: { type: 'pubkeyhash', addresses: [address] } });
const txid = (label: string, n: number) => `${label}${n}`.padStart(64, '0');
const reward = (n: number) => ({
  txid: txid('cb', n), blockheight: TIP - n, blocktime: NOW - n * 150, confirmations: n + 1, totalValueOut: 10_000,
  isCoinbase: true, vin: [], vout: [marker, pay(10_000, PAYEE)],
});
const stake = (n: number) => ({
  txid: txid('cs', n), blockheight: TIP - n, blocktime: NOW - n * 150, confirmations: n + 1, totalValueOut: 25_500,
  isCoinbase: false, vin: [{ address: STAKER }], vout: [marker, pay(25_500, STAKER)],
});
const transfer = (n: number) => ({
  txid: txid('tr', n), blockheight: TIP - n, blocktime: NOW - n * 150, confirmations: n + 1, totalValueOut: 99.9,
  isCoinbase: false, vin: [{ address: SENDER }], vout: [pay(40, MINER), pay(59.9, SENDER)],
});
// Fourteen latest transactions: more rows than blocks.
const TXS = [reward(0), stake(0), transfer(0), reward(1), stake(1), reward(2), stake(2), transfer(2), reward(3), stake(3), reward(4), stake(4), reward(5), stake(5)];
// The server's ten latest transfers, about one a day: the oldest is nine days old.
const TRANSFERS = Array.from({ length: 10 }, (_, day) => transfer(day * 576));
// What an older server's transfers list also held: the chain's own transactions and a masternode's provider transaction.
const protocolTx = (n: number) => ({
  txid: txid('qc', n), blockheight: TIP - n, blocktime: NOW - n * 150, confirmations: n + 1, totalValueOut: 0,
  isCoinbase: false, version: 3, vin: [], vout: [],
});
const providerTx = (n: number, to: string) => ({
  txid: txid(`pro${to.slice(1, 4)}`, n), blockheight: TIP - n, blocktime: NOW - n * 150, confirmations: n + 1, totalValueOut: 499,
  isCoinbase: false, version: 3, vin: [{ address: SENDER }], vout: [pay(499, to)],
});

async function openHome(page: Page, overview: Record<string, unknown> = {}) {
  await page.clock.setFixedTime(new Date(NOW * 1000));
  await stubApi(page, {
    '/api/dashboard/overview': { success: true, data: { stats: {}, blocks: BLOCKS, txs: TXS, transfers: TRANSFERS, ...overview } },
  });
  await page.goto('/');
  await expect(page.locator('.latest-card').first().locator('.latest-item-shell')).toHaveCount(10);
}

const blockList = (page: Page) => page.locator('.latest-card').filter({ has: page.getByRole('heading', { name: 'Latest Blocks' }) });
const txList = (page: Page) => page.locator('.latest-card').filter({ has: page.getByRole('heading', { name: 'Latest Transactions' }) });
const viewChoice = (page: Page) => txList(page).getByRole('group', { name: 'Transactions to show' });
const viewButton = (page: Page, name: 'Transfers' | 'All') => viewChoice(page).getByRole('button', { name, exact: true });

test('each latest block names the address that staked or mined it, never the masternode it paid @smoke', async ({ page }) => {
  await openHome(page);
  const rows = blockList(page).locator('.latest-item-shell');

  await expect(rows.nth(0).locator('.latest-producer')).toHaveText(/^Staked by DKgo69/);
  await expect(rows.nth(0).locator('.latest-producer')).toHaveAttribute('title', STAKER);
  await expect(rows.nth(8).locator('.latest-producer')).toHaveText('Producer unknown');
  await expect(rows.nth(9).locator('.latest-producer')).toHaveText(/^Mined by D9NofF/);
  await expect(blockList(page)).not.toContainText('DGK3yN');
});

test('a latest block row shows height, transactions, age and producer; its reward waits in the opened details @smoke', async ({ page }) => {
  await openHome(page);
  const first = blockList(page).locator('.latest-item-shell').first();

  await expect(first.locator('.latest-item-trigger')).not.toContainText('bbbbbb');
  await expect(first.locator('.latest-item-trigger .reward-chip')).toHaveCount(0);
  await expect(first.locator('.latest-item-trigger')).not.toContainText('DFCN');

  await first.locator('.latest-item-trigger').click();
  await expect(first.locator('.latest-block-reward')).toContainText('Block reward 10,500');
});

test('each latest transaction carries the same label as the transaction page @smoke', async ({ page }) => {
  await openHome(page);
  await viewButton(page, 'All').click();
  const rows = txList(page).locator('.latest-item');

  await expect(rows.nth(0).locator('.latest-kind')).toHaveText('Reward');
  await expect(rows.nth(1).locator('.latest-kind')).toHaveText('Stake');
  await expect(rows.nth(2).locator('.latest-kind')).toHaveText('Transfer');
  await expect(txList(page)).not.toContainText('Block Reward');
});

test('the two lists show the same number of rows, in both views @smoke', async ({ page }) => {
  await openHome(page, { transfers: [...TRANSFERS, transfer(7_000), transfer(7_001)] });

  await expect(txList(page).locator('.latest-item')).toHaveCount(10);
  await viewButton(page, 'All').click();
  await expect(txList(page).locator('.latest-item')).toHaveCount(10);
});

test('by default the list shows the latest transfers however old; "All" shows every transaction, and the choice is remembered @smoke', async ({ page }) => {
  await openHome(page);
  const rows = txList(page).locator('.latest-item');
  await expect(viewButton(page, 'Transfers')).toHaveAttribute('aria-pressed', 'true');
  await expect(viewButton(page, 'All')).toHaveAttribute('aria-pressed', 'false');
  await expect(rows).toHaveCount(10);
  await expect(rows.locator('.latest-kind')).toHaveText(Array<string>(10).fill('Transfer'));
  await expect(rows.first().locator('.latest-time')).toHaveText('just now');
  await expect(rows.last().locator('.latest-time')).toHaveText('9d ago');
  await expect(rows.last()).toHaveAttribute('href', `/tx/${txid('tr', 9 * 576)}`);

  await viewButton(page, 'All').click();
  await expect(viewButton(page, 'All')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows.locator('.latest-kind')).toHaveText(['Reward', 'Stake', 'Transfer', 'Reward', 'Stake', 'Reward', 'Stake', 'Transfer', 'Reward', 'Stake']);

  await page.reload();
  await expect(viewButton(page, 'All')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows.first().locator('.latest-kind')).toHaveText('Reward');

  await viewButton(page, 'Transfers').click();
  await page.reload();
  await expect(viewButton(page, 'Transfers')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(10);
  expect(await page.evaluate(() => window.localStorage.getItem('deftrack.latestTxView'))).toBeNull();
});

test('the view can be changed from the keyboard @smoke', async ({ page }) => {
  await openHome(page);

  await viewButton(page, 'All').focus();
  await page.keyboard.press('Enter');
  await expect(viewButton(page, 'All')).toHaveAttribute('aria-pressed', 'true');
  await expect(txList(page).locator('.latest-item').first().locator('.latest-kind')).toHaveText('Reward');
});

test('an earlier "Hide rewards" choice is cleared, and the list opens on transfers @smoke', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('deftrack.hideRewards', '1'));
  await openHome(page);

  await expect(viewButton(page, 'Transfers')).toHaveAttribute('aria-pressed', 'true');
  await expect(txList(page).getByRole('checkbox')).toHaveCount(0);
  expect(await page.evaluate(() => window.localStorage.getItem('deftrack.hideRewards'))).toBeNull();
});

test('without a transfers list from the server, "Transfers" picks the transfers from the latest transactions @smoke', async ({ page }) => {
  await openHome(page, { transfers: undefined });

  const rows = txList(page).locator('.latest-item');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute('href', `/tx/${txid('tr', 0)}`);
  await expect(rows.nth(1)).toHaveAttribute('href', `/tx/${txid('tr', 2)}`);
});

test('from an older server\'s transfers list, "Transfers" leaves out protocol and masternode transactions @smoke', async ({ page }) => {
  await openHome(page, {
    transfers: [protocolTx(0), providerTx(0, SENDER), transfer(0), protocolTx(1), stake(1), providerTx(2, MINER), transfer(2)],
  });

  const rows = txList(page).locator('.latest-item');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAttribute('href', `/tx/${txid('tr', 0)}`);
  // A provider transaction that also pays another address moves coins.
  await expect(rows.nth(1)).toHaveAttribute('href', `/tx/${txid('pro9No', 2)}`);
  await expect(rows.nth(2)).toHaveAttribute('href', `/tx/${txid('tr', 2)}`);
  await expect(txList(page)).not.toContainText('No coin transfer');
});

test('when no transfer was found the list says so, and "All" still lists the latest transactions @smoke', async ({ page }) => {
  await openHome(page, { transfers: [] });

  await expect(txList(page)).toContainText('No transfers found yet.');
  await expect(txList(page).locator('.latest-item')).toHaveCount(0);
  await viewButton(page, 'All').click();
  await expect(txList(page).locator('.latest-item')).toHaveCount(10);
});

test('on a phone the amount of each latest transaction stays visible, and both cards fit the screen @smoke', async ({ page }) => {
  const width = 390;
  await page.setViewportSize({ width, height: 844 });
  await openHome(page);
  await blockList(page).locator('.latest-item-trigger').first().click();
  const amount = txList(page).locator('.latest-item').first().locator('.latest-amount');
  await expect(amount).toBeVisible();
  await expect(amount).toHaveText('99.9 DFCN');

  // Element geometry, not page scroll width: the list section clips what overflows it.
  const right = async (locator: ReturnType<Page['locator']>) => {
    const box = await locator.boundingBox();
    return box ? box.x + box.width : Number.POSITIVE_INFINITY;
  };
  for (const card of [blockList(page), txList(page)]) {
    expect(await right(card)).toBeLessThanOrEqual(width);
  }
  const txCardRight = await right(txList(page));
  for (const element of [
    amount,
    txList(page).getByRole('link', { name: 'View all' }),
    viewButton(page, 'Transfers'),
    viewButton(page, 'All'),
  ]) {
    expect(await right(element)).toBeLessThanOrEqual(txCardRight);
  }
  expect(await right(blockList(page).getByRole('link', { name: 'Open block' }))).toBeLessThanOrEqual(await right(blockList(page)));
});

for (const width of [360, 390]) {
  test(`on a ${width} px phone a long amount takes its own line, and the transaction id keeps its room @smoke`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    // Transfers of millions, to the satoshi, are common; a short amount stays beside its transaction.
    const long = { ...transfer(0), totalValueOut: 1_070_236.58999809 };
    await openHome(page, { transfers: [long, ...TRANSFERS.slice(1)] });
    const rows = txList(page).locator('.latest-item');
    const box = async (locator: Locator) => {
      const found = await locator.boundingBox();
      if (!found) throw new Error('not rendered');
      return found;
    };

    const first = rows.first();
    await expect(first.locator('.latest-amount')).toHaveText('1,070,236.58999809 DFCN');
    const [hash, amount, info, card] = await Promise.all([
      box(first.locator('.hash')), box(first.locator('.latest-amount')), box(first.locator('.latest-item-info')), box(txList(page)),
    ]);
    expect(hash.width).toBeGreaterThanOrEqual(40);
    expect(amount.y).toBeGreaterThanOrEqual(info.y + info.height - 1);
    expect(amount.x + amount.width).toBeLessThanOrEqual(card.x + card.width);
    // "Block #…" stays on one line.
    const block = await box(first.locator('.latest-item-secondary span').first());
    expect(block.height).toBeLessThan(24);

    const short = rows.nth(1);
    await expect(short.locator('.latest-amount')).toHaveText('99.9 DFCN');
    const [shortAmount, shortInfo] = await Promise.all([box(short.locator('.latest-amount')), box(short.locator('.latest-item-info'))]);
    expect(shortAmount.y).toBeLessThan(shortInfo.y + shortInfo.height);
  });
}

test('the blocks page names each block\'s producer, not the masternode it paid @smoke', async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW * 1000));
  await stubApi(page, {
    '/api/blocks': { success: true, data: BLOCKS.map((row) => ({ ...row, difficulty: 1, totalValueOut: 0 })), cursor: { mode: 'cursor', hasMore: false, next: null } },
  });
  await page.goto('/blocks');

  const table = page.locator('table');
  await expect(table.getByRole('columnheader', { name: 'Producer' })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Extracted by' })).toHaveCount(0);
  const firstRow = table.locator('tbody tr').first();
  await expect(firstRow.getByRole('link', { name: /DKgo69/ })).toHaveAttribute('href', `/address/${STAKER}`);
  await expect(table.locator('tbody tr').nth(8)).toContainText('Unknown');
  await expect(table).not.toContainText('DGK3yN');
});

// A transaction row is naturally taller than a block row, because of its badge, and a long donation
// is the widest thing it can carry.
const DONATION = { ...transfer(6), isDonation: true, donationAmount: 123_456_789.12, totalValueOut: 123_456_889.02 };

const measure = (rows: Locator) => rows.evaluateAll((els) => els.map((el) => {
  const { left, top, bottom } = el.getBoundingClientRect();
  return { left, top, bottom, height: bottom - top, line: getComputedStyle(el).borderBottomWidth };
}));

for (const [width, view] of [[1121, 'Transfers'], [1280, 'Transfers'], [1280, 'All'], [1920, 'Transfers']] as const) {
  test(`side by side at ${width} px, the two latest lists are level from the header to the last row, with ${view} @smoke`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openHome(page, { txs: [...TXS.slice(0, 8), DONATION, TXS[9]], transfers: [...TRANSFERS.slice(0, 8), DONATION, TRANSFERS[9]] });
    if (view === 'All') await viewButton(page, 'All').click();
    await page.evaluate(() => document.fonts.ready);
    const blockRows = blockList(page).locator('.latest-item-shell');
    const txRows = txList(page).locator('.latest-item');
    await expect(txRows).toHaveCount(10);
    await expect(txRows.nth(8)).toContainText('Donated 123,456,789.12 DFCN');
    await blockList(page).scrollIntoViewIfNeeded();

    const blocks = [...(await measure(blockList(page).locator('.card-header'))), ...(await measure(blockRows))];
    const txs = [...(await measure(txList(page).locator('.card-header'))), ...(await measure(txRows))];
    expect(blocks[0].left).toBeLessThan(txs[0].left);
    blocks.forEach((row, index) => {
      const name = index === 0 ? 'header' : `row ${index}`;
      expect(Math.abs(row.top - txs[index].top), `top of ${name}`).toBeLessThanOrEqual(1);
      expect(Math.abs(row.bottom - txs[index].bottom), `bottom of ${name}`).toBeLessThanOrEqual(1);
    });

    // The button fills its row, and opening a block changes the height of no button.
    const buttons = blockRows.locator('.latest-item-trigger');
    const closed = (await measure(buttons)).map((button) => button.height);
    closed.forEach((height, index) => expect(Math.abs(height - blocks[index + 1].height)).toBeLessThanOrEqual(1));
    await buttons.first().click();
    await expect(blockRows.first().locator('.latest-block-reward')).toBeVisible();
    expect((await measure(buttons)).map((button) => button.height)).toEqual(closed);
  });
}

for (const width of [390, 800, 1120]) {
  test(`at ${width} px the latest transactions come under the latest blocks @smoke`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openHome(page);
    const [blocks] = await measure(blockList(page));
    const [txs] = await measure(txList(page));
    expect(txs.left).toBe(blocks.left);
    expect(txs.top).toBeGreaterThanOrEqual(blocks.bottom);
  });
}

test('a line separates the rows of both latest lists @smoke', async ({ page }) => {
  await openHome(page);
  const lines = [...Array<string>(9).fill('1px'), '0px'];
  expect((await measure(blockList(page).locator('.latest-item-shell'))).map((row) => row.line)).toEqual(lines);
  await expect(txList(page).locator('.latest-item')).toHaveCount(10);
  expect((await measure(txList(page).locator('.latest-item'))).map((row) => row.line)).toEqual(lines);
});
