import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// When a masternode is paid next: on its page, in the queue and the table of the Masternodes page,
// and in "My masternodes" on the home page. The times are in the visitor's own zone.

const FAVORITES_KEY = 'deftrack-fav-masternodes';
const HEIGHT = 192_000;
const FOUND = Date.UTC(2026, 11, 23, 19, 0, 0); // 20:00 in Budapest, 14:00 in New York
const MINUTE = 60_000;
const LINE = 40;
const ip = (i: number) => `203.0.113.${i}`;
const proTx = (i: number) => i.toString(16).padStart(64, 'a');
const BANNED = 90;
/** The longest IPv4 address and port there is, on the node that is fourth in line. */
const LONGEST = '255.255.255.255:65535';

function node(i: number) {
  const longest = i === 4;
  return {
    id: `node-${i}`, service: longest ? LONGEST : `${ip(i)}:8192`, ip: longest ? '255.255.255.255' : ip(i), port: longest ? 65535 : 8192,
    status: i === BANNED ? 'POSE_BANNED' : 'ENABLED', protocol: 70243, lastSeen: null, activeSeconds: null, isTor: false,
    countryCode: 'DE', countryName: 'Germany', proTxHash: proTx(i), ownerAddress: null, payoutAddress: null, collateralAddress: null,
    registeredHeight: 100, registeredAt: null, poseBanHeight: i === BANNED ? 191_000 : null, poseBanAt: null, collateralAmount: null,
    provider: 'Hetzner', providerSource: 'mmdb', providerTagCidr: null, providerTagSource: null, providerConfidence: null,
    providerEvidenceUrl: null, asn: null, asnOrg: null,
  };
}
const NODES = [...Array.from({ length: LINE }, (_, index) => node(index + 1)), node(BANNED)];

/** Node i is i-th in line: paid by block HEIGHT + i. `passed` blocks later the first ones have been paid and stand at the end. */
function queue(passed = 0, foundMs = FOUND) {
  const height = HEIGHT + passed;
  const line = Array.from({ length: LINE }, (_, index) => {
    const paidNow = index < passed;
    const nextHeight = paidNow ? HEIGHT + index + 1 + LINE : HEIGHT + index + 1;
    const lastPaidHeight = nextHeight - LINE;
    return { proTxHash: proTx(index + 1), state: 'queued', lastPaidHeight, lastPaidAt: foundMs / 1000 - (height - lastPaidHeight) * 150, nextHeight };
  });
  return {
    height, blockTime: foundMs / 1000, observedAt: new Date(foundMs).toISOString(), secondsPerBlock: 150, reward: 5_000, queueLength: LINE,
    entries: [...line, { proTxHash: proTx(BANNED), state: 'banned', lastPaidHeight: 190_900, lastPaidAt: null, nextHeight: null }],
  };
}

type Queue = ReturnType<typeof queue>;

/**
 * Stubs the site as of 5 seconds after block HEIGHT; the returned function changes the payment order it
 * answers with. With `newest` the rest of the site knows that many newer blocks, the last one found just now.
 */
async function open(
  page: Page,
  path: string,
  { order = queue(), stars = [] as number[], nowMs = FOUND + 5_000, newest = 0 }: { order?: Queue | null; stars?: number[]; nowMs?: number; newest?: number } = {},
) {
  await page.clock.install({ time: new Date(nowMs) });
  await page.addInitScript(([key, value]) => window.localStorage.setItem(key, value), [FAVORITES_KEY, JSON.stringify(stars.map(proTx))]);
  let current = order;
  await stubApi(page, {
    '/api/masternodes': { success: true, data: { snapshotId: 's1', observedAt: new Date(FOUND).toISOString(), total: NODES.length, nodes: NODES } },
    '/api/masternodes/summary': { success: true, data: { total: NODES.length, enabled: LINE, poseBanned: 1, posePenalty: 0, countries: 1 } },
    '/api/masternodes/distribution': { success: true, data: { total: LINE, countries: [], providers: [] } },
    '/api/v1/node-inventory/active-versions': { success: true, data: { nodes: [] } },
    '/api/dashboard/overview': { success: true, data: { stats: {}, blocks: [], txs: [] } },
    ...(newest > 0 && {
      '/api/stats': { success: true, data: { blockHeight: HEIGHT + newest, lastBlockTime: nowMs / 1000, avgBlockTime: 150 } },
      '/api/sync': { success: true, data: { isRunning: false, lastSyncedHeight: HEIGHT + newest, daemonHeight: HEIGHT + newest, blocksRemaining: 0, progress: 100, error: null } },
    }),
    ...Object.fromEntries(NODES.map((item) => [`/api/v1/masternodes/${item.proTxHash}`, { success: true, data: item }])),
    ...Object.fromEntries(NODES.map((item) => [`/api/v1/masternodes/${item.id}/events`, { success: true, data: [] }])),
  });
  await page.route('**/api/v1/masternodes/payment-queue', (route) => route.fulfill({
    status: current ? 200 : 503, contentType: 'application/json', body: JSON.stringify(current ? { success: true, data: current } : { success: false }),
  }));
  await page.goto(path);
  return (next: Queue | null) => { current = next; };
}

const card = (page: Page) => page.locator('.payout-card');
const fact = (page: Page, label: string) => card(page).locator('.payout-fact').filter({ has: page.locator('dt', { hasText: new RegExp(`^${label}$`) }) }).locator('dd');
const fitsWindow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test.describe('for a visitor in Budapest', () => {
  test.use({ timezoneId: 'Europe/Budapest', locale: 'hu-HU' });

  test('a masternode\'s page counts down to its next reward in the visitor\'s own time @smoke', async ({ page }) => {
    await open(page, `/masternode/${proTx(30)}`);

    // Block 192 030 is 30 blocks of 2.5 minutes after 20:00.
    await expect(card(page).locator('.payout-time')).toHaveText('≈ Today 21:15');
    await expect(card(page).locator('.payout-time time')).toHaveAttribute('datetime', '2026-12-23T20:15:00.000Z');
    await expect(card(page).locator('.payout-ahead')).toHaveText('In about 1 h 15 min5,000 DFCN');
    await expect(card(page).locator('.payout-window')).toHaveText('Most likely 20:55 – 21:45');
    await expect(card(page).locator('.payout-ring-text')).toHaveText('30blocks to go');
    await expect(fact(page, 'Paid by block')).toHaveText('#192,030');
    await expect(fact(page, 'Place in line')).toHaveText('30 of 40');
    await expect(fact(page, 'Last paid').getByRole('link')).toHaveAttribute('href', '/block/191990');
    await expect(fact(page, 'Last paid')).toContainText('Today 19:35');
    await expect(card(page)).toHaveAttribute('data-state', 'waiting');
    await expect(card(page).locator('.payout-banner')).toHaveCount(0);
    expect(await fitsWindow(page)).toBe(true);
  });

  test('the button names the zone and switches the times to UTC and back @smoke', async ({ page }) => {
    await open(page, `/masternode/${proTx(30)}`);
    const zone = card(page).getByRole('button');
    await expect(zone).toHaveText('Your time: Europe/Budapest');
    await zone.click();
    await expect(zone).toHaveText('UTC');
    await expect(card(page).locator('.payout-time')).toHaveText('≈ Today 20:15');
    await expect(card(page).locator('.payout-window')).toHaveText('Most likely 19:55 – 20:45');
    await zone.click();
    await expect(card(page).locator('.payout-time')).toHaveText('≈ Today 21:15');
    if (test.info().project.name.includes('mobile')) expect((await zone.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  });

  test('the card follows the blocks: soon, next in line, paid, and the next round @smoke', async ({ page }) => {
    const answer = await open(page, `/masternode/${proTx(3)}`);
    await expect(card(page)).toHaveAttribute('data-state', 'soon');
    await expect(card(page).locator('.payout-ahead')).toContainText('In about 7 min');

    // Time alone moves the countdown.
    await page.clock.runFor(2 * MINUTE);
    await expect(card(page).locator('.payout-ahead')).toContainText('In about 5 min');

    answer(queue(2, FOUND + 5 * MINUTE));
    await page.clock.runFor(3 * MINUTE);
    await expect(card(page).locator('.payout-banner')).toHaveText('Next in line: the coming block pays this masternode.');
    await expect(card(page).locator('.payout-ring-text')).toHaveText('1block to go');

    answer(queue(3, FOUND + 7 * MINUTE));
    await page.clock.runFor(2 * MINUTE);
    await expect(card(page)).toHaveAttribute('data-state', 'paid');
    await expect(card(page).locator('.payout-banner')).toHaveText('Paid just now in block #192,003. The next round has started.');
    await expect(fact(page, 'Place in line')).toHaveText('40 of 40');
  });

  test('a late block moves the times along, and after half an hour the card says so @smoke', async ({ page }) => {
    await open(page, `/masternode/${proTx(1)}`, { nowMs: FOUND + 20 * MINUTE });
    await expect(card(page).locator('.payout-ahead')).toContainText('Any moment now');
    await expect(card(page).locator('.payout-time')).toHaveText('≈ Today 20:20');
    await expect(card(page).locator('.payout-late')).toHaveCount(0);
    await page.clock.runFor(15 * MINUTE);
    await expect(card(page).locator('.payout-late')).toContainText('The newest block known here is 35 min old.');
  });

  test('an order older than the site\'s newest block says so and claims nothing about the coming block @smoke', async ({ page }) => {
    // The order was read at block 192 000 and not since; the site has three more blocks, the last one at 20:08.
    const late = { nowMs: FOUND + 8 * MINUTE, newest: 3, stars: [2, 4, 30] };
    await open(page, `/masternode/${proTx(1)}`, late);
    await expect(page.locator('.status-chip-height').first()).toContainText('192,003');
    // The block of the first one has come: neither a place nor a time is given for it any more.
    await expect(fact(page, 'Last paid')).toContainText('#191,961');
    await expect(card(page)).not.toContainText('Next in line');
    await expect(card(page)).toContainText('Its block has come');
    await expect(card(page)).toContainText('Block #192,001 was this masternode\'s turn.');
    await expect(card(page).locator('time')).toHaveCount(0);

    await page.goto(`/masternode/${proTx(4)}`);
    await expect(card(page).locator('.payout-outdated')).toContainText('This payment order is from block #192,000, 3 blocks ago');
    await expect(card(page).locator('.payout-ring-text')).toHaveText('1block to go');
    await expect(card(page).locator('.payout-banner')).toHaveCount(0);
    await expect(card(page)).toHaveAttribute('data-state', 'waiting');
    // Its block is counted from the newest one: 27 blocks of 2.5 minutes after 20:08.
    await page.goto(`/masternode/${proTx(30)}`);
    await expect(card(page).locator('.payout-time')).toHaveText('≈ Today 21:15');
    await expect(card(page).locator('.payout-ring-text')).toHaveText('27blocks to go');

    await page.goto('/masternodes');
    const section = page.locator('.payout-queue');
    const slots = section.getByRole('list', { name: 'Next payouts' }).getByRole('listitem');
    await expect(section.locator('.payout-outdated')).toContainText('from block #192,000');
    await expect(slots.first().locator('.payout-slot-block')).toContainText('#192,004');
    await expect(section).not.toContainText('Next block');
    await expect(section.locator('.payout-slot.is-next')).toHaveCount(0);
    await expect(section.locator('.payout-mine')).toContainText('block #192,004');
    const rows = page.locator('.mn-table tbody tr');
    await expect(rows.filter({ hasText: `${ip(2)}:8192` }).locator('.mn-col-next')).toHaveText('unknown');

    await page.goto('/');
    const items = page.getByRole('list', { name: 'Starred masternodes' }).getByRole('listitem');
    await expect(items.filter({ hasText: `${ip(30)}:8192` }).locator('.my-mn-next')).toHaveAttribute('title', /by the payment order of block #192,000$/);
    await expect(items.filter({ hasText: `${ip(2)}:8192` }).locator('.my-mn-next')).toHaveCount(0);
  });

  test('a new block moves the countdown before the new order arrives, without a warning @smoke', async ({ page }) => {
    await open(page, `/masternode/${proTx(2)}`, { newest: 1 });
    await expect(card(page).locator('.payout-ring-text')).toHaveText('1block to go');
    await expect(card(page).locator('.payout-banner')).toHaveText('Next in line: the coming block pays this masternode.');
    await expect(card(page).locator('.payout-outdated')).toHaveCount(0);
  });

  test('a masternode whose reward is suspended reads that, on its page and in the table @smoke', async ({ page }) => {
    const order = queue();
    const suspended = { ...order, entries: order.entries.map((entry) => (entry.proTxHash === proTx(7) ? { ...entry, state: 'suspended', nextHeight: null } : entry)) };
    await open(page, `/masternode/${proTx(7)}`, { order: suspended as unknown as Queue });
    await expect(card(page)).toContainText('Reward suspended');
    await expect(card(page).locator('time')).toHaveCount(0);

    await page.goto('/masternodes');
    await expect(page.locator('.mn-table tbody tr').filter({ hasText: `${ip(7)}:8192` }).locator('.mn-col-next')).toHaveText('suspended');
  });

  test('a banned masternode reads why it has no time, and an unreadable order is not guessed @smoke', async ({ page }) => {
    await open(page, `/masternode/${proTx(BANNED)}`);
    await expect(card(page)).toContainText('No reward while banned');
    await expect(card(page)).toContainText('That is about 1 h 43 min of waiting.');
    await expect(card(page).locator('time')).toHaveCount(0);
    await expect(fact(page, 'Last paid').getByRole('link')).toHaveText('#190,900');

    const unknown = queue();
    await page.route('**/api/v1/masternodes/payment-queue', (route) => route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { ...unknown, queueLength: null, entries: unknown.entries.map((entry) => ({ ...entry, state: entry.state === 'banned' ? 'banned' : 'unknown', nextHeight: null })) } }),
    }));
    await page.goto(`/masternode/${proTx(5)}`);
    await expect(card(page)).toContainText('Next reward unknown right now');
    await expect(card(page).locator('time')).toHaveCount(0);
    await expect(fact(page, 'Last paid').getByRole('link')).toHaveText('#191,965');
  });

  test('the Masternodes page shows the next 20 payouts and the visitor\'s own next one @smoke', async ({ page }) => {
    await open(page, '/masternodes', { stars: [25, 4, BANNED] });
    const section = page.locator('.payout-queue');
    const slots = section.getByRole('list', { name: 'Next payouts' }).getByRole('listitem');

    await expect(slots).toHaveCount(20);
    await expect(section).toContainText('Every block pays one masternode 5,000 DFCN. With 40 in line, each one is paid about every 1 h 40 min.');
    await expect(slots.nth(0)).toContainText('Next block');
    await expect(slots.nth(0)).toContainText(`${ip(1)}:8192`);
    await expect(slots.nth(1).locator('.payout-slot-block')).toHaveText('#192,002');
    await expect(slots.nth(1).locator('.payout-slot-time')).toHaveText('≈ 20:05');
    await expect(slots.nth(1).getByRole('link')).toHaveAttribute('href', `/masternode/${proTx(2)}`);
    await expect(section.locator('.payout-slot.is-mine')).toHaveCount(1);
    await expect(slots.nth(3).getByRole('link')).toHaveAccessibleName(/One of your masternodes/);
    await expect(slots.nth(3).locator('.payout-slot-block svg')).toBeVisible();
    // The longest address there is shows whole.
    expect(await slots.nth(3).locator('.payout-slot-node').evaluate((text) => text.scrollWidth <= text.clientWidth)).toBe(true);
    await expect(section.locator('.payout-mine')).toHaveText(`Your next reward: ${LONGEST} ≈ Today 20:10 (in 10 min, block #192,004)`);
    expect(await fitsWindow(page)).toBe(true);
  });

  test('the table shows the last and next payment of each node and sorts by them @smoke', async ({ page }) => {
    await open(page, '/masternodes');
    const rows = page.locator('.mn-table tbody tr');
    await expect(rows).toHaveCount(LINE);
    await page.getByRole('columnheader', { name: 'Next reward' }).getByRole('button').click();
    await expect(page).toHaveURL(/[?&]sort=next(&|$)/);
    await expect(rows.first()).toContainText(`${ip(1)}:8192`);
    await expect(rows.nth(29).locator('.mn-next-time')).toHaveText('≈ 21:15');
    await expect(rows.nth(29).locator('.mn-col-next .mn-next-ahead')).toHaveText('1 h 15 min');
    await expect(rows.nth(29).locator('.mn-col-next .mn-next')).toHaveAttribute('title', 'Block #192,030, most likely 20:55 – 21:45 your time (Europe/Budapest). Expected 2026-12-23 20:15:00 UTC.');
    await expect(rows.nth(29).locator('.mn-col-paid')).toContainText('25m ago');
    await expect(rows.nth(29).locator('.mn-col-paid a')).toHaveText('#191,990');
    await expect(rows.nth(29).locator('.mn-col-paid a')).toHaveAttribute('href', '/block/191990');

    await page.getByRole('columnheader', { name: 'Last paid' }).getByRole('button').click();
    await page.getByRole('columnheader', { name: 'Last paid' }).getByRole('button').click();
    await expect(page).toHaveURL(/[?&]sort=-paid(&|$)/);
    await expect(rows.first()).toContainText(`${ip(40)}:8192`);
    expect(await fitsWindow(page)).toBe(true);
  });

  test('the home page shows the starred nodes\' next rewards, the soonest first @smoke', async ({ page }) => {
    await open(page, '/', { stars: [30, 12, BANNED, 4] });
    const items = page.getByRole('list', { name: 'Starred masternodes' }).getByRole('listitem');
    await expect(items.locator('.my-mn-service')).toHaveText([`${ip(BANNED)}:8192`, LONGEST, `${ip(12)}:8192`, `${ip(30)}:8192`]);
    await expect(items.nth(0).locator('.my-mn-next')).toHaveCount(0);
    await expect(items.nth(1).locator('.my-mn-next')).toHaveText('Next reward ≈ Today 20:10in 10 min');
    await expect(items.nth(1).locator('.my-mn-next')).toHaveClass(/is-soon/);
    await expect(items.nth(3).locator('.my-mn-next')).toHaveText('Next reward ≈ Today 21:15in 1 h 15 min');
    expect(await fitsWindow(page)).toBe(true);
  });

  test('without the payment order every page keeps the rest and invents no time @smoke', async ({ page }) => {
    await open(page, '/masternodes', { order: null, stars: [4] });
    await expect(page.locator('.payout-queue')).toContainText('Payout order unavailable right now', { timeout: 15_000 });
    const rows = page.locator('.mn-table tbody tr');
    await expect(rows).toHaveCount(LINE);
    await expect(rows.first().locator('.mn-col-next')).toHaveText('unknown');
    await expect(rows.first().locator('.mn-col-paid')).toHaveText('unknown');

    await page.goto('/');
    const items = page.getByRole('list', { name: 'Starred masternodes' }).getByRole('listitem');
    await expect(items).toHaveCount(1);
    await expect(items.first().locator('.badge')).toHaveText('Enabled');
    await expect(items.first().locator('.my-mn-next')).toHaveCount(0);
  });
});

test.describe('for a visitor in New York', () => {
  test.use({ timezoneId: 'America/New_York', locale: 'en-US' });

  test('the same reward is shown in New York time, with the 12-hour clock @smoke', async ({ page }) => {
    await open(page, `/masternode/${proTx(30)}`);
    await expect(card(page).locator('.payout-time')).toHaveText(/^≈ Today 3:15\sPM$/);
    await expect(card(page).getByRole('button')).toHaveText('Your time: America/New York');
    await expect(card(page).locator('.payout-time time')).toHaveAttribute('datetime', '2026-12-23T20:15:00.000Z');
  });
});
