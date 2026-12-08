import { expect, test } from '@playwright/test';
import { stubApi } from './apiStub';

function fixture(nodes = 100, price = true) {
  return {
    '/api/stats': { success: true, data: { blockReward: 12, stakingReward: 2, avgBlockTime: 150, masternodes: nodes, supply: { circulating: 1000000 } } },
    '/api/coin': { success: true, data: { INITIAL_REWARD: 10, MASTERNODE_COLLATERAL: 1000, BLOCK_TIME_SECONDS: 150 } },
    '/api/masternodes/summary': { success: true, data: { total: nodes + 20, enabled: nodes, poseBanned: 20 } },
    '/api/market': { success: true, data: { available: price, price: price ? { usd: 2 } : null } },
  };
}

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
    const row = (label: string) => page.locator('.detail-row').filter({ has: page.locator('.detail-label', { hasText: label }) }).locator('.detail-value');
    await expect(row('MN Reward / Block')).toHaveText(side.payment);
    await expect(row('Staking Bonus / Block')).toHaveText('500 DFCN');
    await expect(page.locator('.mn-reward-rhythm')).toContainText(`Per reward${side.payment}`);
  });
}

test('missing network data shows no numeric reward projection @smoke', async ({ page }) => {
  await stubApi(page);
  await page.goto('/mining');
  await expect(page.locator('.mn-income-baseline')).toContainText('Active network count unavailable');
  await expect(page.locator('.rewards-income-card--monthly .stat-value')).not.toContainText('DFCN');
});
