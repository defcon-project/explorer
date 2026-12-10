import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

/** The value of one labelled row in the page's detail cards. */
function detailRow(page: Page, label: string) {
  return page.locator('.detail-row').filter({ has: page.locator('.detail-label', { hasText: label }) }).locator('.detail-value');
}

function fixture(nodes = 100, price = true, pair: string | null = null) {
  return {
    '/api/stats': { success: true, data: { blockReward: 12, stakingReward: 2, avgBlockTime: 150, masternodes: nodes, supply: { circulating: 1000000 } } },
    '/api/coin': { success: true, data: { INITIAL_REWARD: 10, MASTERNODE_COLLATERAL: 1000, BLOCK_TIME_SECONDS: 150 } },
    '/api/masternodes/summary': { success: true, data: { total: nodes + 20, enabled: nodes, poseBanned: 20 } },
    '/api/market': { success: true, data: { available: price, price: price ? { usd: 2 } : null, pair } },
  };
}

test('the price row names the market the price comes from, as the home page does @smoke', async ({ page }) => {
  await stubApi(page, fixture(100, true, 'DFCN/USDT'));
  await page.goto('/mining');
  await expect(detailRow(page, 'Price (DFCN / USDT)')).toHaveText('$2.00');
  await expect(page.locator('.detail-label', { hasText: 'Price (USD)' })).toHaveCount(0);

  // An answer without a market (an older server, or CoinGecko) keeps the old label.
  await stubApi(page, fixture());
  await page.reload();
  await expect(detailRow(page, 'Price (USD)')).toHaveText('$2.00');
});

test('monthly DFCN rewards and payment rhythm reflect existing and added nodes @smoke', async ({ page }, testInfo) => {
  await stubApi(page, fixture());
  await page.goto('/mining');
  const monthly = page.locator('.rewards-income-card--monthly');
  await expect(monthly.locator('.stat-value')).toHaveText('1,728.00 DFCN');
  await expect(monthly.locator('.rewards-income-dfcn')).toContainText('$3,456.00');
  await expect(page.locator('.mn-reward-rhythm')).toContainText('4h 10m');
  await page.getByRole('button', { name: '10', exact: true }).click();
  await expect(monthly.locator('.stat-value')).toHaveText('17,280.00 DFCN');
  await page.getByRole('button', { name: 'Add new nodes', exact: true }).click();
  await expect(monthly.locator('.stat-value')).toHaveText('15,709.09 DFCN');
  await expect(page.locator('.mn-income-baseline')).toContainText('110 nodes sharing rewards');
  await expect(page.locator('.mn-reward-rhythm')).toContainText('4h 35m');
  await expect(page.locator('.mn-reward-rhythm')).toContainText('1,570.9');
  await expect(page.getByRole('slider')).toHaveAttribute('max', '10');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: testInfo.outputPath('rewards.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('DFCN estimates remain available without a market price @smoke', async ({ page }) => {
  await stubApi(page, fixture(100, false));
  await page.goto('/mining');
  await expect(page.locator('.rewards-income-card--monthly .stat-value')).toHaveText('1,728.00 DFCN');
  await expect(page.locator('.rewards-income-dfcn')).toHaveCount(0);
});

test('zero active nodes cannot claim the entire reward pool @smoke', async ({ page }) => {
  await stubApi(page, fixture(0));
  await page.goto('/mining');
  await expect(page.locator('.rewards-income-card--monthly .stat-value')).toHaveText('N/A');
  await page.getByRole('button', { name: 'Add new nodes', exact: true }).click();
  await expect(page.locator('.rewards-income-card--monthly .stat-value')).toHaveText('N/A');
  await expect(page.getByRole('slider')).toBeDisabled();
});

// The owner asked for the Dev Tools orange on the middle stripe of the calculator's grip. Computed
// styles do not reach the grip, so the test counts orange pixels in a picture of the slider; the
// track, the grip's border and its halo are blue or grey. The picture is taken with animations
// finished, because the page fades in and a half-transparent stripe is not orange.
test('the calculator slider grip has an orange middle stripe @smoke', async ({ page }) => {
  await stubApi(page, fixture());
  await page.goto('/mining');
  const slider = page.getByRole('slider');
  await expect(slider).toBeEnabled();
  const picture = (await slider.screenshot({ animations: 'disabled' })).toString('base64');
  const orangePixels = await page.evaluate(async (base64) => {
    const probe = document.createElement('span');
    probe.style.color = getComputedStyle(document.documentElement).getPropertyValue('--warning').trim();
    document.body.append(probe);
    const [red, green, blue] = (getComputedStyle(probe).color.match(/\d+/g) ?? []).map(Number);
    probe.remove();
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No 2D canvas context.');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (Math.abs(data[index] - red) <= 12 && Math.abs(data[index + 1] - green) <= 12 && Math.abs(data[index + 2] - blue) <= 12) count += 1;
    }
    return count;
  }, picture);
  expect(orangePixels).toBeGreaterThan(0);
});

test('existing node selection cannot exceed current active membership @smoke', async ({ page }) => {
  await stubApi(page, fixture(2));
  await page.goto('/mining');
  await page.getByRole('button', { name: 'Add new nodes', exact: true }).click();
  await page.getByRole('button', { name: '10', exact: true }).click();
  await page.getByRole('button', { name: 'Existing nodes', exact: true }).click();
  await expect(page.getByRole('slider')).toHaveValue('2');
  await expect(page.locator('.rewards-income-card--monthly .stat-value')).toHaveText('172,800.00 DFCN');
});

// DeFCoN Core v23.1.1 pays a masternode 10 000 DFCN up to block 191 231 and 5 000 DFCN from block
// 191 232; the stake reward stays 500 DFCN. The page takes the masternode part from the server's
// split of the newest block, not from the coin constant, which stays the pre-v23.1 payment.
for (const side of [
  { name: 'before', blockHeight: 191_231, blockReward: 10_500, payment: '10,000.00 DFCN' },
  { name: 'from', blockHeight: 191_232, blockReward: 5_500, payment: '5,000.00 DFCN' },
]) {
  test(`the masternode payment per block is the chain's ${side.name} v23.1 @smoke`, async ({ page }) => {
    await stubApi(page, {
      ...fixture(),
      '/api/stats': {
        success: true,
        data: { blockHeight: side.blockHeight, blockReward: side.blockReward, stakingReward: 500, avgBlockTime: 150, masternodes: 100, supply: { circulating: 1000000 } },
      },
      '/api/coin': { success: true, data: { INITIAL_REWARD: 10_000, MASTERNODE_COLLATERAL: 1000, BLOCK_TIME_SECONDS: 150 } },
    });
    await page.goto('/mining');
    await expect(detailRow(page, 'MN Reward / Block')).toHaveText(side.payment);
    await expect(detailRow(page, 'Staking Bonus / Block')).toHaveText('500 DFCN');
    await expect(page.locator('.mn-reward-rhythm')).toContainText(`Per reward${side.payment}`);
  });
}

// The masternode payment changes with the chain's rules, so the page takes it only from the server's
// split of the newest block. The coin constant is the payment before v23.1, twice the chain's from
// block 191 232, and must not stand in when the server has no block reward or no split to give.
for (const gap of [
  { name: 'no block reward', rewards: { blockReward: 0, stakingReward: 0 }, blockReward: 'N/A' },
  { name: 'a block reward without its split', rewards: { blockReward: 10_500 }, blockReward: '10,500 DFCN' },
  { name: 'a block reward with a negative stake part', rewards: { blockReward: 10_500, stakingReward: -500 }, blockReward: '10,500 DFCN' },
]) {
  test(`with ${gap.name} from the server the masternode figures show N/A, not the coin constant @smoke`, async ({ page }) => {
    await stubApi(page, {
      ...fixture(),
      '/api/stats': { success: true, data: { ...gap.rewards, avgBlockTime: 150, masternodes: 100, supply: { circulating: 1000000 } } },
      '/api/coin': { success: true, data: { INITIAL_REWARD: 10_000, MASTERNODE_COLLATERAL: 1000, BLOCK_TIME_SECONDS: 150 } },
    });
    await page.goto('/mining');
    // The figures that do not depend on the reward are there, so the page has its data.
    await expect(detailRow(page, 'Masternodes (Online)')).toHaveText('100');
    await expect(detailRow(page, 'AVG Reward Frequency')).toHaveText('Every 4h 10m');
    await expect(page.locator('.rewards-kpi--reward .stat-value')).toHaveText(gap.blockReward);
    await expect(detailRow(page, 'MN Reward / Block')).toHaveText('N/A');
    await expect(detailRow(page, 'Staking Bonus / Block')).toHaveText('N/A');
    await expect(detailRow(page, 'ROI (annual)')).toHaveText('N/A');
    await expect(detailRow(page, 'Payback Period')).toHaveText('N/A');
    await expect(page.locator('.rewards-income-card--monthly .stat-value')).toHaveText('N/A');
    await expect(page.locator('.mn-reward-rhythm')).toContainText('Per rewardN/A');
  });
}

// A stake part of 0 is the server's statement that the block minted no more than the masternode
// payment, not a missing value: the whole block reward is then the masternode's.
// 5,000 DFCN × 576 blocks a day ÷ 100 nodes = 28,800 DFCN a day: 864,000 in 30 days, and
// 10,512,000 a year on a collateral of 1,000 DFCN = 1051200.00%.
test('a block with no stake part pays its whole reward to the masternode @smoke', async ({ page }) => {
  await stubApi(page, {
    ...fixture(),
    '/api/stats': { success: true, data: { blockReward: 5_000, stakingReward: 0, avgBlockTime: 150, masternodes: 100, supply: { circulating: 1000000 } } },
    '/api/coin': { success: true, data: { INITIAL_REWARD: 10_000, MASTERNODE_COLLATERAL: 1000, BLOCK_TIME_SECONDS: 150 } },
  });
  await page.goto('/mining');
  await expect(page.locator('.rewards-kpi--reward .stat-value')).toHaveText('5,000 DFCN');
  await expect(detailRow(page, 'MN Reward / Block')).toHaveText('5,000.00 DFCN');
  await expect(detailRow(page, 'Staking Bonus / Block')).toHaveText('0 DFCN');
  await expect(detailRow(page, 'ROI (annual)')).toContainText('1051200.00%');
  await expect(page.locator('.rewards-income-card--monthly .stat-value')).toHaveText('864,000.00 DFCN');
});

test('missing network data shows no numeric reward projection @smoke', async ({ page }) => {
  await stubApi(page);
  await page.goto('/mining');
  await expect(page.locator('.mn-income-baseline')).toContainText('Active network count unavailable');
  await expect(page.locator('.rewards-income-card--monthly .stat-value')).not.toContainText('DFCN');
  await expect(page.locator('.rewards-kpi--reward .stat-value')).toHaveText('N/A');
});

// A field shows "..." only while an answer it needs is on its way. After that it shows its value,
// or "N/A" when the answer did not come or cannot give one. A zero is shown only when it was counted.
function withoutAnswer(path: string) {
  return Object.fromEntries(Object.entries(fixture()).filter(([key]) => key !== path));
}

function waitingFields(page: Page) {
  return page.locator('.stat-value, .detail-value, .mn-income-metrics strong').filter({ hasText: /^\.\.\.$/ });
}

test('when the statistics request fails, no field keeps waiting or shows a zero it did not count @smoke', async ({ page }) => {
  await stubApi(page, withoutAnswer('/api/stats'));
  await page.goto('/mining');
  // The client asks once more, a second later, before it gives up.
  await expect(detailRow(page, 'ROI (annual)')).toHaveText('N/A', { timeout: 15_000 });
  await expect(waitingFields(page)).toHaveCount(0);
  await expect(page.locator('.rewards-kpi--blocktime .stat-value')).toHaveText('N/A');
  for (const label of ['Payback Period', 'AVG Reward Frequency', 'MN Reward / Block', 'Staking Bonus / Block', 'Total Supply']) {
    await expect(detailRow(page, label)).toHaveText('N/A');
  }
  // What the other answers give is still shown.
  await expect(detailRow(page, 'Required Collateral')).toHaveText('1,000 DFCN');
  await expect(detailRow(page, 'Coins Locked (Online MN)')).toHaveText('100,000 DFCN');
  await expect(detailRow(page, 'Masternodes (Total)')).toHaveText('120');
  await expect(detailRow(page, 'Masternodes (Online)')).toHaveText('100');
  await expect(detailRow(page, 'Masternodes (PoSe Banned)')).toHaveText('20');
  await expect(page.locator('.rewards-kpi--mn .stat-value')).toHaveText('100');
  await expect(page.locator('.mn-income-metrics')).toContainText('Locked collateral: 1,000 DFCN');
});

test('when the coin settings request fails, the fields that need them show N/A and the rest their values @smoke', async ({ page }) => {
  await stubApi(page, withoutAnswer('/api/coin'));
  await page.goto('/mining');
  await expect(detailRow(page, 'Required Collateral')).toHaveText('N/A', { timeout: 15_000 });
  await expect(waitingFields(page)).toHaveCount(0);
  for (const label of ['ROI (annual)', 'Payback Period', 'Max Supply', 'Coins Locked (Online MN)']) {
    await expect(detailRow(page, label)).toHaveText('N/A');
  }
  await expect(page.locator('.mn-income-metrics')).toContainText('Locked collateral: N/A');
  await expect(page.locator('.rewards-income-card--monthly .stat-value')).toHaveText('N/A');
  await expect(detailRow(page, 'AVG Reward Frequency')).toHaveText('Every 4h 10m');
  await expect(detailRow(page, 'MN Reward / Block')).toHaveText('10.00 DFCN');
  await expect(detailRow(page, 'Total Supply')).toHaveText('1,000,000 DFCN');
  await expect(detailRow(page, 'Masternodes (PoSe Banned)')).toHaveText('20');
});

test('when the masternode list fails, the banned count is unknown, not zero @smoke', async ({ page }) => {
  await stubApi(page, withoutAnswer('/api/masternodes/summary'));
  await page.goto('/mining');
  await expect(detailRow(page, 'Masternodes (PoSe Banned)')).toHaveText('N/A', { timeout: 15_000 });
  await expect(waitingFields(page)).toHaveCount(0);
  // The total is in the list only; the active count still comes from the statistics.
  await expect(detailRow(page, 'Masternodes (Total)')).toHaveText('N/A');
  await expect(detailRow(page, 'Masternodes (Online)')).toHaveText('100');
  await expect(page.locator('.rewards-kpi--mn .stat-value')).toHaveText('100');
  await expect(page.locator('.rewards-kpi--mn .rewards-kpi-meta')).toHaveCount(0);
  await expect(detailRow(page, 'ROI (annual)')).toContainText('2102.40%');
});

test('a supply the server does not report is N/A, and the locked share is left out @smoke', async ({ page }) => {
  await stubApi(page, {
    ...fixture(),
    '/api/stats': { success: true, data: { blockReward: 12, stakingReward: 2, avgBlockTime: 0, masternodes: 100, supply: { circulating: 0 } } },
  });
  await page.goto('/mining');
  await expect(detailRow(page, 'Total Supply')).toHaveText('N/A');
  await expect(detailRow(page, 'Coins Locked (Online MN)')).toHaveText('100,000 DFCN');
  await expect(page.locator('.rewards-kpi--blocktime .stat-value')).toHaveText('N/A');
});

// While one answer is on its way, the fields that need it show "...", and the others their values.
const ROWS_OF_ALL_ANSWERS = ['ROI (annual)', 'Payback Period', 'Coins Locked (Online MN)'];
for (const held of [
  {
    name: 'statistics',
    path: '/api/stats',
    waiting: [...ROWS_OF_ALL_ANSWERS, 'AVG Reward Frequency', 'MN Reward / Block', 'Staking Bonus / Block', 'Total Supply', 'Masternodes (Online)'],
    shown: { 'Required Collateral': '1,000 DFCN', 'Masternodes (Total)': '120', 'Masternodes (PoSe Banned)': '20' },
    blockTime: '...',
    onlineNodes: '...',
    lockedCollateral: '1,000 DFCN',
  },
  {
    name: 'coin settings',
    path: '/api/coin',
    waiting: [...ROWS_OF_ALL_ANSWERS, 'Max Supply', 'Required Collateral'],
    shown: {
      'AVG Reward Frequency': 'Every 4h 10m', 'MN Reward / Block': '10.00 DFCN', 'Total Supply': '1,000,000 DFCN',
      'Masternodes (Total)': '120', 'Masternodes (Online)': '100', 'Masternodes (PoSe Banned)': '20',
    },
    blockTime: '150s',
    onlineNodes: '100',
    lockedCollateral: '...',
  },
  {
    name: 'masternode list',
    path: '/api/masternodes/summary',
    waiting: [...ROWS_OF_ALL_ANSWERS, 'AVG Reward Frequency', 'Masternodes (Total)', 'Masternodes (Online)', 'Masternodes (PoSe Banned)'],
    shown: { 'MN Reward / Block': '10.00 DFCN', 'Staking Bonus / Block': '2 DFCN', 'Total Supply': '1,000,000 DFCN', 'Required Collateral': '1,000 DFCN' },
    blockTime: '150s',
    onlineNodes: '...',
    lockedCollateral: '1,000 DFCN',
  },
] as const) {
  test(`while the answer with the ${held.name} is on its way, the fields that need it wait and the others show @smoke`, async ({ page }) => {
    await stubApi(page, fixture());
    let release: () => void = () => {};
    const answerHeld = new Promise<void>((resolve) => { release = resolve; });
    // Registered after stubApi, so it answers this request first, and only when released.
    await page.route(`**${held.path}`, async (route) => {
      await answerHeld;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture()[held.path]) });
    });
    await page.goto('/mining');
    for (const [label, value] of Object.entries(held.shown)) {
      await expect(detailRow(page, label), label).toHaveText(value);
    }
    for (const label of held.waiting) {
      await expect(detailRow(page, label), label).toHaveText('...');
    }
    await expect(page.locator('.rewards-kpi--blocktime .stat-value')).toHaveText(held.blockTime);
    await expect(page.locator('.rewards-kpi--mn .stat-value')).toHaveText(held.onlineNodes);
    await expect(page.locator('.mn-income-metrics')).toContainText(`Locked collateral: ${held.lockedCollateral}`);

    release();
    await expect(detailRow(page, 'ROI (annual)')).toContainText('2102.40%');
    await expect(waitingFields(page)).toHaveCount(0);
    await expect(detailRow(page, 'Required Collateral')).toHaveText('1,000 DFCN');
    await expect(detailRow(page, 'Masternodes (Total)')).toHaveText('120');
    await expect(page.locator('.rewards-kpi--mn .stat-value')).toHaveText('100');
  });
}
