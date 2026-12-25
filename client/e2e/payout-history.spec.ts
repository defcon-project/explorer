import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// What the blocks paid to one masternode, on its page: the sum, a column for each day, the list, the
// CSV, and what the figures leave out.

const PRO_TX = 'ab'.repeat(32);
const NODE_ID = `${'cd'.repeat(32)}-1`;
const PAYOUT = 'DPayoutAddress00000000000000000000';
const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
const DAY = 86_400;
const REWARD = '500000000000';

const node = {
  id: NODE_ID, service: '203.0.113.50:8192', ip: '203.0.113.50', port: 8192, status: 'ENABLED', protocol: 70243, lastSeen: null, activeSeconds: null,
  isTor: false, countryCode: 'DE', countryName: 'Germany', proTxHash: PRO_TX, ownerAddress: null, payoutAddress: PAYOUT, collateralAddress: null,
  registeredHeight: 100, registeredAt: null, poseBanHeight: null, poseBanAt: null, poseRevivedHeight: null, posePenalty: 0, operatorPubkey: null,
  votingAddress: null, collateralAmount: null, provider: 'Hetzner', providerSource: 'mmdb', providerTagCidr: null, providerTagSource: null,
  providerConfidence: null, providerEvidenceUrl: null, asn: null, asnOrg: null, uptime: null, queuePosition: null, nextPayoutEta: null,
};

/** Three payouts a day, eight hours apart, the newest one an hour ago. */
function history(days: number, { count = days * 3, ...overrides }: { count?: number } & Record<string, unknown> = {}) {
  const now = NOW / 1000;
  const payouts = Array.from({ length: count }, (_, index) => ({
    height: 193_000 - index * 182, time: now - 3_600 - index * (DAY / 3), txid: index.toString(16).padStart(64, 'e'), amountSat: REWARD,
    outputs: [{ address: PAYOUT, amountSat: REWARD }],
  }));
  return {
    proTxHash: PRO_TX, days, from: now - days * DAY, to: now, recorded: { fromHeight: 120_000, fromTime: now - 200 * DAY, toHeight: 193_010, blocksBehind: 1 },
    total: { count, amountSat: String(BigInt(count) * BigInt(REWARD)) }, payouts,
    unassigned: { address: PAYOUT, sharedBy: 1, count: 0, amountSat: '0' }, ...overrides,
  };
}

/** Opens the masternode's page; `answer` gives the payouts of a period, or null for a failure. */
async function open(page: Page, answer: (days: number) => unknown) {
  const asked: number[] = [];
  await page.clock.install({ time: new Date(NOW) });
  await stubApi(page, {
    [`/api/v1/masternodes/${PRO_TX}`]: { success: true, data: node },
    [`/api/v1/masternodes/${NODE_ID}/events`]: { success: true, data: [] },
    '/api/v1/node-inventory/active-versions': { success: true, data: { nodes: [] } },
  });
  await page.route((url) => url.pathname === `/api/v1/masternodes/${PRO_TX}/payouts`, (route) => {
    const days = Number(new URL(route.request().url()).searchParams.get('days'));
    asked.push(days);
    const data = answer(days);
    return route.fulfill({ status: data ? 200 : 500, contentType: 'application/json', body: JSON.stringify(data ? { success: true, data } : { success: false }) });
  });
  await page.goto(`/masternode/${PRO_TX}`);
  return asked;
}

const card = (page: Page) => page.getByRole('region', { name: 'Payout history' });
const total = (page: Page, label: string) => card(page).locator('.mnp-totals > div').filter({ hasText: label }).locator('dd');
const rows = (page: Page) => card(page).locator('tbody tr');
const fits = (page: Page) => page.evaluate(() => {
  const box = document.querySelector('.mnp-card')!;
  return box.scrollWidth <= box.clientWidth && document.documentElement.scrollWidth <= window.innerWidth;
});

test('the payouts of a masternode add up over 7, 30 and 90 days, each with its block and transaction @smoke', async ({ page }) => {
  const asked = await open(page, (days) => history(days));
  await expect(total(page, 'Received')).toHaveText('450,000 DFCN');
  await expect(total(page, 'Payouts')).toHaveText('90');
  await expect(rows(page)).toHaveCount(10);
  await expect(rows(page).first()).toContainText('2026-12-24 11:00:00 UTC');
  await expect(rows(page).first()).toContainText('5,000 DFCN');
  await expect(rows(page).first().getByRole('link').first()).toHaveAttribute('href', '/block/193000');
  await expect(rows(page).first().getByRole('link').last()).toHaveAttribute('href', `/tx/${'e'.repeat(63)}0`);

  await card(page).getByRole('button', { name: 'Next page' }).click();
  await expect(rows(page).first()).toContainText('#191,180');

  // Another period starts on its first page, and the file is that of the period.
  await card(page).getByRole('button', { name: '90 days' }).click();
  await expect(total(page, 'Received')).toHaveText('1,350,000 DFCN');
  await expect(rows(page).first()).toContainText('#193,000');
  await expect(card(page).getByRole('link', { name: 'CSV' })).toHaveAttribute('href', new RegExp(`/api/v1/masternodes/${PRO_TX}/payouts\\?days=90&format=csv$`));
  // Also back to a period that is already loaded, from a later page of this one.
  await card(page).getByRole('button', { name: 'Next page' }).click();
  await expect(rows(page).first()).toContainText('#191,180');
  await card(page).getByRole('button', { name: '30 days' }).click();
  await expect(total(page, 'Payouts')).toHaveText('90');
  await expect(rows(page).first()).toContainText('#193,000');
  await card(page).getByRole('button', { name: '7 days' }).click();
  await expect(total(page, 'Payouts')).toHaveText('21');
  expect(asked).toEqual([30, 90, 7]);
  // The record is older than the period and nothing is left out: no note.
  await expect(card(page).locator('.mnp-limits')).toHaveCount(0);
  expect(await fits(page)).toBe(true);
});

test('each day has a column as high as its share, and names its sum under the pointer @smoke', async ({ page }) => {
  // Yesterday one payout, today two.
  const now = NOW / 1000;
  const payout = (height: number, time: number) => ({ height, time, txid: height.toString(16).padStart(64, 'e'), amountSat: REWARD, outputs: [{ address: PAYOUT, amountSat: REWARD }] });
  await open(page, () => history(30, { count: 3, payouts: [payout(3_000, now - 60), payout(2_990, now - 7_200), payout(2_000, now - DAY)], total: { count: 3, amountSat: '1500000000000' } }));
  await card(page).getByRole('button', { name: '30 days' }).click();
  const columns = card(page).locator('.mnp-columns');
  await expect(columns.locator('.mnp-day')).toHaveCount(31);
  await expect(columns.locator('.mnp-column')).toHaveCount(2);
  const heights = await columns.locator('.mnp-column').evaluateAll((items) => items.map((item) => item.getBoundingClientRect().height));
  expect(heights[0] / heights[1]).toBeCloseTo(0.5, 1);

  const readout = card(page).locator('.mnp-readout');
  await expect(readout).toHaveText('Highest day, 2026-12-24: 10,000 DFCN in 2 payouts');
  await columns.locator('.mnp-day').nth(29).hover();
  await expect(readout).toHaveText('2026-12-23: 5,000 DFCN in 1 payout');
  await columns.locator('.mnp-day').nth(5).hover();
  await expect(readout).toHaveText('2026-11-29: no payout');
  await expect(card(page).getByRole('img')).toHaveAccessibleName(/from 2026-11-24 to 2026-12-24\. Highest day, 2026-12-24: 10,000 DFCN in 2 payouts/);
  expect(await fits(page)).toBe(true);
});

test('a record younger than the period says so, and what cannot be tied to the masternode is named apart @smoke', async ({ page }) => {
  const recorded = { fromHeight: 192_900, fromTime: Date.UTC(2026, 11, 23, 18, 0, 0) / 1000, toHeight: 193_010, blocksBehind: 0 };
  await open(page, (days) => history(days, { count: 2, recorded, unassigned: { address: PAYOUT, sharedBy: 12, count: 1_044, amountSat: '522000000000000' } }));
  await expect(total(page, 'Received')).toHaveText('10,000 DFCN');
  const limits = card(page).locator('.mnp-limits p');
  await expect(limits.nth(0)).toHaveText('Earlier history is not loaded: the explorer records which masternode a block paid since block #192,900 (2026-12-23 18:00:00 UTC).');
  await expect(limits.nth(0).getByRole('link')).toHaveAttribute('href', '/block/192900');
  await expect(limits.nth(1)).toHaveText('Blocks whose masternode is not known paid 5,220,000 DFCN in 1,044 payouts to its payout address, which 12 masternodes use today.');
  expect(await fits(page)).toBe(true);
});

test('a record that has stopped says up to which block it goes @smoke', async ({ page }) => {
  const behind = (blocksBehind: number) => open(page, (days) => history(days, { recorded: { fromHeight: 120_000, fromTime: NOW / 1000 - 200 * DAY, toHeight: 193_010, blocksBehind } }));
  await behind(1_035);
  const limits = card(page).locator('.mnp-limits p');
  await expect(limits).toHaveText(['The payouts of the newest 1,035 blocks are not listed yet: the record has reached block #193,010.']);
  await expect(limits.getByRole('link')).toHaveAttribute('href', '/block/193010');
  expect(await fits(page)).toBe(true);

  // Less than 20 blocks is a record that is catching up, not one that has stopped.
  await behind(20);
  await expect(limits).toHaveCount(1);
  await behind(19);
  await expect(total(page, 'Payouts')).toHaveText('90');
  await expect(limits).toHaveCount(0);
});

test('the days are those of the server, also for a visitor whose clock is behind @smoke', async ({ page }) => {
  const to = NOW / 1000 + 2 * DAY;
  const payouts = [{ height: 193_000, time: to - 60, txid: 'e'.repeat(64), amountSat: REWARD, outputs: [{ address: PAYOUT, amountSat: REWARD }] }];
  await open(page, (days) => history(days, { count: 1, payouts, from: to - days * DAY, to }));
  await expect(card(page).locator('.mnp-readout')).toHaveText('Highest day, 2026-12-26: 5,000 DFCN in 1 payout');
  await expect(card(page).locator('.mnp-day').last().locator('.mnp-column')).toHaveCount(1);
});

test('without a payout, without a record and without an answer the card says which it is @smoke', async ({ page }) => {
  await open(page, () => history(30, { count: 0, recorded: null, unassigned: { address: PAYOUT, sharedBy: 1, count: 1, amountSat: REWARD } }));
  await expect(card(page)).toContainText('No recorded payout in this period');
  await expect(card(page).locator('.mnp-limits p')).toHaveText([
    'The explorer has not recorded yet which masternode the blocks paid.',
    'Blocks whose masternode is not known paid 5,000 DFCN in 1 payout to its payout address, which no other masternode uses today.',
  ]);
  await expect(card(page).getByRole('link', { name: 'CSV' })).toHaveCount(0);

  await open(page, () => null);
  await expect(card(page)).toContainText('Payouts could not be loaded', { timeout: 15_000 });
  await expect(page.locator('.mnd-list').first()).toContainText('203.0.113.50:8192');
});

test('a payout with an operator\'s share shows the whole sum and the share @smoke', async ({ page }) => {
  const [first] = history(30, { count: 1 }).payouts;
  const payouts = [{ ...first, outputs: [{ address: PAYOUT, amountSat: '475000000001' }, { address: 'DOperator', amountSat: '24999999999' }] }];
  await open(page, () => history(30, { count: 1, payouts }));
  await expect(rows(page).first().locator('td').nth(2)).toHaveText('5,000 DFCNof it 249.99999999 DFCN to the operator');
});
