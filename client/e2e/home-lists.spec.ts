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
/** An output as the current server sends it: with the exact amount in satoshis. */
const paySat = (valueSat: string, address: string) => ({ ...pay(Number(valueSat) / 1e8, address), valueSat });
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
/** The chain's own transaction, without inputs or outputs: a quorum commitment. */
const protocolTx = (n: number) => ({
  txid: txid('qc', n), blockheight: TIP - n, blocktime: NOW - n * 150, confirmations: n + 1, totalValueOut: 0,
  isCoinbase: false, version: 3, txType: 6, transfer: false, vin: [], vout: [],
});
/** A masternode's own transaction, by Core's type; `to` is where its largest output goes. */
const masternodeTx = (n: number, txType: number, to: string, value = '49900000000') => ({
  txid: txid(`mn${txType}`, n), blockheight: TIP - n, blocktime: NOW - n * 150, confirmations: n + 1, totalValueOut: Number(value) / 1e8,
  isCoinbase: false, version: 3, txType, transfer: to !== SENDER, vin: [{ address: SENDER }], vout: [paySat(value, to)],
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

test('a transfer shows what was paid and what its other outputs add up to, not their sum @smoke', async ({ page }) => {
  // The live transaction a2dba44f…cfe5e3 (block 191,663): 1,000,000 DFCN to one address, the change of
  // 110,726.63999696 DFCN to a new one. The row used to show the sum, 1,110,726.63999696 DFCN.
  const payment = {
    ...transfer(0), txid: txid('pay', 0), totalValueOut: 1_110_726.63999696,
    vout: [paySat('11072663999696', MINER), paySat('100000000000000', PAYEE)],
  };
  const single = { ...transfer(1), txid: txid('one', 1), totalValueOut: 40, vout: [paySat('4000000000', MINER)] };
  // The live transaction e8df5150…b77d98: 1 DFCN from a coin of 11 million. The row used to show the change.
  const small = { ...transfer(3), txid: txid('sml', 3), totalValueOut: 10_999_999.99999777, vout: [paySat('100000000', PAYEE), paySat('1099999899999777', MINER)] };
  // An output without an amount: the row cannot tell which was paid, so it shows the total the server sent.
  const unknown = { ...transfer(2), txid: txid('unk', 2), totalValueOut: 77.5, vout: [paySat('4000000000', MINER), { scriptPubKey: { type: 'pubkeyhash', addresses: [PAYEE] } }] };
  // A reward and a stake that pay two outputs each: their rows keep the sum.
  const rewardOfTwo = { ...reward(0), vout: [marker, pay(5_500, PAYEE), pay(4_500, STAKER)] };
  const stakeOfTwo = { ...stake(0), vout: [marker, pay(15_000, STAKER), pay(10_500, STAKER)] };
  await page.clock.setFixedTime(new Date(NOW * 1000));
  await stubApi(page, {
    '/api/dashboard/overview': { success: true, data: { stats: {}, blocks: BLOCKS, txs: [payment, rewardOfTwo, stakeOfTwo, ...TXS.slice(2)], transfers: [payment, single, unknown, small, ...TRANSFERS.slice(4)] } },
    '/api/market': { success: true, data: { available: true, source: 'qutrade', freshness: 'fresh', ageSeconds: 30, price: { usd: 0.000008052, btc: null, change24h: null, volume24h: null, marketCap: null }, exchange: 'Qutrade', pair: 'DFCN/USDT' } },
  });
  await page.goto('/');
  const rows = txList(page).locator('.latest-item');
  await expect(rows).toHaveCount(10);

  const first = rows.nth(0);
  await expect(first.locator('.latest-amount')).toHaveText('1,000,000 DFCN');
  await expect(first.locator('.latest-other-outputs')).toHaveText('+110,726.64 in 1 other output');
  await expect(first.locator('.latest-item-value')).toHaveAttribute('title', /^Amount shown: 1,000,000 DFCN\. 1 other output: 110,726\.63999696 DFCN\. All outputs: 1,110,726\.63999696 DFCN\. /);
  await expect(first).not.toContainText('1,110,726');
  // That line takes the place of the value in dollars: the row keeps its two lines.
  await expect(first.locator('.latest-size')).toHaveCount(1);
  await expect(first).not.toContainText('$');

  // One output: the amount, and its value in dollars where the other outputs would be.
  const second = rows.nth(1);
  await expect(second.locator('.latest-amount')).toHaveText('40 DFCN');
  await expect(second.locator('.latest-other-outputs')).toHaveCount(0);
  await expect(second.locator('.latest-size')).toHaveText('~ $0.0003221');
  await expect(second.locator('.latest-item-value')).not.toHaveAttribute('title');

  const third = rows.nth(2);
  await expect(third.locator('.latest-amount')).toHaveText('77.5 DFCN');
  await expect(third.locator('.latest-other-outputs')).toHaveCount(0);

  const fourth = rows.nth(3);
  await expect(fourth.locator('.latest-amount')).toHaveText('1 DFCN');
  await expect(fourth.locator('.latest-other-outputs')).toHaveText('+10,999,999 in 1 other output');

  // The same row among all transactions.
  await viewButton(page, 'All').click();
  await expect(rows.nth(0).locator('.latest-kind')).toHaveText('Transfer');
  await expect(rows.nth(0).locator('.latest-amount')).toHaveText('1,000,000 DFCN');
  await expect(rows.nth(0).locator('.latest-other-outputs')).toHaveText('+110,726.64 in 1 other output');
  // A reward and a stake keep their total.
  await expect(rows.nth(1).locator('.latest-kind')).toHaveText('Reward');
  await expect(rows.nth(1).locator('.latest-amount')).toHaveText('10,000 DFCN');
  await expect(rows.nth(2).locator('.latest-kind')).toHaveText('Stake');
  await expect(rows.nth(2).locator('.latest-amount')).toHaveText('25,500 DFCN');
  // Three transfers are among the ten rows: only those carry the line about other outputs.
  await expect(txList(page).locator('.latest-other-outputs')).toHaveCount(3);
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

test('"Transfers" lists what the server says moves coins, all of it @smoke', async ({ page }) => {
  // Its first output is worth nothing, has no address and is of no known kind, like a stake's marker.
  // Its script is not empty, so it is none: the server lists the transaction, and the page keeps it.
  const oddNote = {
    ...transfer(1), txid: txid('odd', 1),
    vout: [{ value: 0, scriptPubKey: { type: 'nonstandard', hex: '51', addresses: [] } }, pay(40, MINER)],
  };
  await openHome(page, { transfers: [TRANSFERS[0], oddNote, ...TRANSFERS.slice(2)] });

  const rows = txList(page).locator('.latest-item');
  await expect(rows).toHaveCount(10);
  await expect(rows.nth(1)).toHaveAttribute('href', `/tx/${txid('odd', 1)}`);
  await expect(rows.locator('.latest-kind')).toHaveText(Array<string>(10).fill('Transfer'));
});

test('a masternode\'s own transaction goes by its name, and shows an amount only when it paid somebody @smoke', async ({ page }) => {
  const registration = masternodeTx(3, 1, MINER, '100000000000000');
  const inTwoParts = { ...masternodeTx(1, 3, SENDER), vout: [paySat('30000000000', SENDER), paySat('19900000000', SENDER)] };
  await openHome(page, {
    txs: [masternodeTx(0, 2, SENDER), inTwoParts, masternodeTx(2, 4, SENDER), registration, protocolTx(4), transfer(5)],
    transfers: [registration, ...TRANSFERS.slice(1)],
  });
  const rows = txList(page).locator('.latest-item');
  // A registration that creates its collateral moves coins: it is among the transfers, by its name.
  await expect(rows.nth(0).locator('.latest-kind')).toHaveText('MN registration');
  await expect(rows.nth(0).locator('.latest-amount')).toHaveText('1,000,000 DFCN');

  await viewButton(page, 'All').click();
  await expect(rows.locator('.latest-kind')).toHaveText(['MN update', 'MN update', 'MN revocation', 'MN registration', 'Protocol', 'Transfer']);
  // The rest of the fee's coins only came back to where they were: that is no amount to show.
  for (const n of [0, 1, 2]) {
    await expect(rows.nth(n).locator('.latest-item-value')).toHaveText('Masternode TXNo coin transfer');
    await expect(rows.nth(n).locator('.latest-item-value')).not.toHaveAttribute('title');
  }
  await expect(rows.nth(3).locator('.latest-amount')).toHaveText('1,000,000 DFCN');
  await expect(rows.nth(4).locator('.latest-item-value')).toHaveText('Protocol TXNo coin transfer');
  await expect(rows.nth(5).locator('.latest-amount')).toHaveText('59.9 DFCN');
});

test('the transactions of an opened block are called what they are @smoke', async ({ page }) => {
  const inBlock = (label: string, totalValueIn: number, totalValueOut: number, more: Record<string, unknown> = {}) => ({
    txid: txid(label, 0), blockheight: TIP, blocktime: NOW, confirmations: 1, isCoinbase: false, totalValueIn, totalValueOut, fee: 0, ...more,
  });
  await page.clock.setFixedTime(new Date(NOW * 1000));
  await stubApi(page, {
    '/api/dashboard/overview': { success: true, data: { stats: { stakingReward: 500 }, blocks: BLOCKS, txs: TXS, transfers: TRANSFERS } },
    [`/api/block/${TIP}/txs`]: {
      success: true,
      data: [
        inBlock('cb', 0, 10_000, { isCoinbase: true, txType: 5 }), inBlock('cs', 25_000, 25_500, { txType: 0 }), inBlock('qc', 0, 0, { txType: 6 }),
        inBlock('up', 500, 499.9999, { txType: 2 }), inBlock('re', 1_001_000, 1_000_999.9999, { txType: 1 }), inBlock('tr', 100, 99.9, { txType: 0 }),
        // Indexed before the type was stored.
        inBlock('old', 500, 499.9999),
      ],
      pagination: { page: 1, limit: 12, total: 7, pages: 1 },
    },
  });
  await page.goto('/');
  const first = blockList(page).locator('.latest-item-shell').first();
  await first.locator('.latest-item-trigger').click();

  await expect(first.locator('.latest-inline-badge')).toHaveText([
    'MN Reward', 'Stake Reward', 'Protocol', 'MN update', 'MN registration', 'Transfer', 'Transfer',
  ]);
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
  await expect(amount).toHaveText('59.9 DFCN');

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
    // Its other outputs make the longest line a row is likely to carry under the amount.
    const long = { ...transfer(0), totalValueOut: 13_070_224.71000021, vout: [pay(1_070_236.58999809, MINER), ...Array.from({ length: 12 }, () => pay(999_999.01000001, SENDER))] };
    const single = { ...transfer(576), totalValueOut: 59.9, vout: [pay(59.9, MINER)] };
    await openHome(page, { transfers: [long, single, ...TRANSFERS.slice(2)] });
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
    // So does the line about the other outputs, inside the card.
    await expect(first.locator('.latest-other-outputs')).toHaveText('+11,999,988.12 in 12 other outputs');
    const others = await box(first.locator('.latest-other-outputs'));
    expect(others.height).toBeLessThan(24);
    expect(others.x).toBeGreaterThanOrEqual(card.x);
    expect(others.x + others.width).toBeLessThanOrEqual(card.x + card.width);

    const short = rows.nth(1);
    await expect(short.locator('.latest-amount')).toHaveText('59.9 DFCN');
    await expect(short.locator('.latest-other-outputs')).toHaveCount(0);
    const [shortAmount, shortInfo] = await Promise.all([box(short.locator('.latest-amount')), box(short.locator('.latest-item-info'))]);
    expect(shortAmount.y).toBeLessThan(shortInfo.y + shortInfo.height);

    // A short amount with another output: that line is longer than the amount, and on the narrowest
    // phone it takes the amount under the transaction with it. It stays one line inside the card.
    const two = rows.nth(2);
    await expect(two.locator('.latest-amount')).toHaveText('59.9 DFCN');
    await expect(two.locator('.latest-other-outputs')).toHaveText('+40 in 1 other output');
    const [twoOthers, twoHash] = await Promise.all([box(two.locator('.latest-other-outputs')), box(two.locator('.hash'))]);
    expect(twoOthers.height).toBeLessThan(24);
    expect(twoOthers.x).toBeGreaterThanOrEqual(card.x);
    expect(twoOthers.x + twoOthers.width).toBeLessThanOrEqual(card.x + card.width);
    expect(twoHash.width).toBeGreaterThanOrEqual(40);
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
// A transfer with a long amount and the longest line a row is likely to carry under it.
const WIDE = {
  ...transfer(2), txid: txid('wide', 2), totalValueOut: 135_456_777.24345678,
  vout: [paySat('12345678912345678', MINER), ...Array.from({ length: 12 }, () => paySat('99999901000001', SENDER))],
};

const measure = (rows: Locator) => rows.evaluateAll((els) => els.map((el) => {
  const { left, top, bottom } = el.getBoundingClientRect();
  return { left, top, bottom, height: bottom - top, line: getComputedStyle(el).borderBottomWidth };
}));

for (const [width, view] of [[1121, 'Transfers'], [1280, 'Transfers'], [1280, 'All'], [1920, 'Transfers']] as const) {
  test(`side by side at ${width} px, the two latest lists are level from the header to the last row, with ${view} @smoke`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openHome(page, {
      txs: [...TXS.slice(0, 2), WIDE, ...TXS.slice(3, 8), DONATION, TXS[9]],
      transfers: [...TRANSFERS.slice(0, 2), WIDE, ...TRANSFERS.slice(3, 8), DONATION, TRANSFERS[9]],
    });
    if (view === 'All') await viewButton(page, 'All').click();
    await page.evaluate(() => document.fonts.ready);
    const blockRows = blockList(page).locator('.latest-item-shell');
    const txRows = txList(page).locator('.latest-item');
    await expect(txRows).toHaveCount(10);
    await expect(txRows.nth(8)).toContainText('Donated 123,456,789.12 DFCN');
    await expect(txRows.nth(2).locator('.latest-amount')).toHaveText('123,456,789.12345678 DFCN');
    await expect(txRows.nth(2).locator('.latest-other-outputs')).toHaveText('+11,999,988.12 in 12 other outputs');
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
