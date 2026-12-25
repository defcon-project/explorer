import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// The history of one masternode on its page: its registration and what transactions changed since,
// among the status changes, bans and recoveries the explorer recorded.

const PRO_TX = 'ab'.repeat(32);
const NODE_ID = `${'cd'.repeat(32)}-1`;
const PAYOUT = `D${'P'.repeat(33)}`;
const NEW_PAYOUT = `D${'N'.repeat(33)}`;
const VOTING = `D${'V'.repeat(33)}`;
const KEY = `8f${'ab'.repeat(47)}`;
const at = (iso: string) => Date.parse(iso) / 1000;
const txid = (n: number) => n.toString(16).padStart(64, 'e');

const node = {
  id: NODE_ID, service: '203.0.113.50:8192', ip: '203.0.113.50', port: 8192, status: 'ENABLED', protocol: 70243, lastSeen: null, activeSeconds: null,
  isTor: false, countryCode: 'DE', countryName: 'Germany', proTxHash: PRO_TX, ownerAddress: null, payoutAddress: PAYOUT, collateralAddress: null,
  registeredHeight: 190_000, registeredAt: at('2026-12-18T10:00:00Z'), poseBanHeight: null, poseBanAt: null, poseRevivedHeight: null, posePenalty: 0,
  operatorPubkey: null, votingAddress: null, collateralAmount: null, provider: 'Hetzner', providerSource: 'mmdb', providerTagCidr: null,
  providerTagSource: null, providerConfidence: null, providerEvidenceUrl: null, asn: null, asnOrg: null, uptime: null, queuePosition: null, nextPayoutEta: null,
};
const registration = {
  txid: PRO_TX, height: 190_000, time: at('2026-12-18T10:00:00Z'),
  special: { kind: 'register', proTxHash: PRO_TX, service: '203.0.113.50:8192', collateral: { txid: 'cd'.repeat(32), vout: 1 }, operatorKey: KEY, ownerAddress: PAYOUT, votingAddress: VOTING, payoutAddress: PAYOUT, operatorReward: 0 },
};
const change = (n: number, height: number, iso: string, special: Record<string, unknown>) => ({ txid: txid(n), height, time: at(iso), special: { proTxHash: PRO_TX, ...special } });
const newPayout = change(1, 190_600, '2026-12-19T11:00:00Z', { kind: 'update-registrar', operatorKey: KEY, votingAddress: VOTING, payoutAddress: NEW_PAYOUT });
const back = change(2, 191_700, '2026-12-21T09:00:00Z', { kind: 'update-service', service: '203.0.113.50:8192', operatorPayoutAddress: null });
const ban = {
  _id: 'e1', nodeId: NODE_ID, service: node.service, previousStatus: 'POSE_BAN_HEIGHT', currentStatus: 'POSE_BANNED', detectedAt: '2026-12-20T08:00:00.000Z', eventType: 'ban',
  eventStatus: 'recovered', proTxHash: PRO_TX, poseBanHeight: 191_100, detectedHeight: 191_100, recoveredAt: '2026-12-21T09:00:00.000Z', recoveredHeight: 191_700,
};

function history(overrides: Record<string, unknown> = {}) {
  return { success: true, data: { proTxHash: PRO_TX, registration, changes: [back, newPayout], recordedFromHeight: 180_000, ...overrides } };
}
/** Opens the page; an answer that is left out fails. */
async function open(page: Page, answers: { history?: Record<string, unknown>; events?: unknown[] }) {
  await stubApi(page, {
    [`/api/v1/masternodes/${PRO_TX}`]: { success: true, data: node },
    ...(answers.history && { [`/api/v1/masternodes/${PRO_TX}/history`]: answers.history }),
    ...(answers.events && { [`/api/v1/masternodes/${NODE_ID}/events`]: { success: true, data: answers.events } }),
  });
  await page.goto(`/masternode/${PRO_TX}`);
}
const card = (page: Page) => page.getByRole('region', { name: 'History', exact: true });
const rows = (page: Page) => card(page).locator('tbody tr');
const events = (page: Page) => rows(page).locator('td:nth-child(2)');
const fits = (page: Page) => page.evaluate(() => {
  const root = document.querySelector('.mnd-page')!;
  return root.scrollWidth <= root.clientWidth && document.documentElement.scrollWidth <= window.innerWidth;
});

test('the history tells the registration, the changes on the chain and the bans in one line of time @smoke', async ({ page }) => {
  await open(page, { history: history(), events: [ban] });

  await expect(events(page)).toHaveText(['Service update, same network address', 'PoSe ban, later recovered', 'Payout address changed', 'Registered']);
  // Only the changed setting is named, with its page, and the transaction that changed it.
  const changed = rows(page).nth(2);
  await expect(changed.locator('td').first()).toHaveText('2026-12-19 11:00:00 UTC');
  await expect(changed.locator('td').nth(2).getByRole('link')).toHaveAttribute('href', '/block/190600');
  await expect(changed.locator('.mnd-detail')).toHaveText(['Payout address DNNNNNNNNN...NNNNNNNNNN', 'Transaction eeeeeeee...eeeeeee1']);
  await expect(changed.locator('.mnd-detail').getByRole('link').first()).toHaveAttribute('href', `/address/${NEW_PAYOUT}`);
  await expect(changed.locator('.mnd-detail').getByRole('link').last()).toHaveAttribute('href', `/tx/${txid(1)}`);
  // A ban has no transaction: it names its block, and when and where it ended.
  await expect(rows(page).nth(1).locator('.mnd-detail')).toHaveText(['Recovered 2026-12-21 09:00:00 UTC · 191,700']);
  await expect(rows(page).nth(1).getByRole('link', { name: '191,100' })).toHaveAttribute('href', '/block/191100');
  await expect(rows(page).nth(3).getByRole('link', { name: /^abababab/ })).toHaveAttribute('href', `/tx/${PRO_TX}`);
  await expect(card(page)).not.toContainText('Earlier history is not loaded');
  expect(await fits(page)).toBe(true);
});

test('a history that begins after the registration says so, and does not claim to know what changed @smoke', async ({ page }) => {
  await open(page, { history: history({ recordedFromHeight: 190_500, registration: { ...registration, special: null } }), events: [] });
  await expect(events(page)).toHaveText(['Network address set', 'Registration update', 'Registered']);
  await expect(rows(page).nth(1).locator('.mnd-detail')).toHaveText([
    'Payout address DNNNNNNNNN...NNNNNNNNNN', 'Voting address DVVVVVVVVV...VVVVVVVVVV', 'Operator key 8fabababab...ababababab', 'Transaction eeeeeeee...eeeeeee1',
  ]);
  await expect(card(page).locator('.mnd-note')).toHaveText('Earlier history is not loaded: a change made by a transaction before block 190,500 is not listed.');
  await expect(card(page).locator('.mnd-note').getByRole('link')).toHaveAttribute('href', '/block/190500');

  await open(page, { history: history({ recordedFromHeight: null, changes: [] }), events: [] });
  await expect(events(page)).toHaveText(['Registered']);
  await expect(card(page).locator('.mnd-note')).toHaveText('Earlier history is not loaded: the explorer does not keep yet what the transactions of a masternode change.');
  expect(await fits(page)).toBe(true);
});

test('the history of another masternode is not shown as this one\'s @smoke', async ({ page }) => {
  await open(page, { history: history({ proTxHash: 'ba'.repeat(32) }), events: [ban] });
  await expect(card(page)).toContainText('The changes made by transactions could not be loaded', { timeout: 15_000 });
  await expect(events(page)).toHaveText(['PoSe ban, later recovered']);
});

test('one half of the history stays when the other cannot be loaded @smoke', async ({ page }) => {
  await open(page, { events: [ban] });
  await expect(events(page)).toHaveText(['PoSe ban, later recovered'], { timeout: 15_000 });
  await expect(card(page)).toContainText('The changes made by transactions could not be loaded');
  await expect(card(page)).not.toContainText('Earlier history is not loaded');

  await open(page, { history: history() });
  await expect(events(page)).toHaveText(['Service update, same network address', 'Payout address changed', 'Registered'], { timeout: 15_000 });
  await expect(card(page)).toContainText('PoSe history could not be loaded');
});
