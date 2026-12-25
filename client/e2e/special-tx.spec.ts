import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// The page of a special transaction says what it does: its own name in the heading, a sentence, and
// the masternode, addresses, keys or quorum it names, each with a link. Without that information, or
// for a kind the page does not know, it stays the page it was.

const TXID = '7'.repeat(64);
const PRO_TX = 'a1'.repeat(32);
const OTHER = 'c3'.repeat(32);
const PAYOUT = `D${'P'.repeat(33)}`;
const OWNER = `D${'W'.repeat(33)}`;
const VOTING = `D${'V'.repeat(33)}`;
const OPERATOR_KEY = `8f${'ab'.repeat(47)}`;

const base = {
  txid: TXID, blockhash: 'd'.repeat(64), blockheight: 193_139, blocktime: 1_798_150_602, version: 3, size: 344, locktime: 0,
  isCoinbase: false, confirmations: 9, chainLocked: true, vin: [] as unknown[], vout: [] as unknown[],
  totalValueIn: 0, totalValueOut: 0, fee: 0, totalValueInSat: '0', totalValueOutSat: '0', feeSat: '0',
};
/** A masternode's transaction pays its fee from an ordinary coin and takes the change back. */
const withFee = {
  ...base,
  vin: [{ txid: OTHER, vout: 0, sequence: 0, address: OWNER, value: 1, valueSat: '100000000' }],
  vout: [{ n: 0, value: 0.9999, valueSat: '99990000', scriptPubKey: { asm: '', hex: '76', type: 'pubkeyhash', addresses: [OWNER] } }],
  totalValueIn: 1, totalValueOut: 0.9999, fee: 0.0001, totalValueInSat: '100000000', totalValueOutSat: '99990000', feeSat: '10000',
};

async function open(page: Page, tx: Record<string, unknown>) {
  await stubApi(page, { [`/api/tx/${TXID}`]: { success: true, data: tx } });
  await page.goto(`/tx/${TXID}`);
}
const badge = (page: Page) => page.locator('.tx-head-title .badge');
const section = (page: Page) => page.getByRole('region', { name: 'What this transaction does' });
/** Label, text and link of each line. */
const facts = (page: Page) => section(page).locator('dl > div').evaluateAll((lines) => lines.map((line) => [
  line.querySelector('dt')?.textContent, line.querySelector('dd')?.textContent, line.querySelector('dd a')?.getAttribute('href') ?? null,
]));
const fitsWindow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('a masternode registration names the masternode, its collateral and its addresses @smoke', async ({ page }) => {
  await open(page, {
    ...withFee, txType: 1,
    special: {
      kind: 'register', proTxHash: TXID, service: '203.0.113.7:8192', collateral: { txid: OTHER, vout: 1 },
      ownerAddress: OWNER, votingAddress: VOTING, payoutAddress: PAYOUT, operatorReward: 2.5,
    },
  });

  // Its own name takes the place of "Transfer": the inputs and outputs only pay the fee.
  await expect(badge(page)).toHaveText(['Masternode registration']);
  await expect(section(page)).toContainText('It adds a masternode to the network\'s list.');
  expect(await facts(page)).toEqual([
    ['Masternode', '7777777777...7777777777', `/masternode/${TXID}`],
    ['Network address', '203.0.113.7:8192', null],
    ['Collateral', 'Output #1 of c3c3c3c3c3...c3c3c3c3c3', `/tx/${OTHER}`],
    ['Payout address', 'DPPPPPPPPP...PPPPPPPPPP', `/address/${PAYOUT}`],
    ['Operator\'s share', '2.5% of each payout', null],
    ['Owner address', OWNER, null],
    ['Voting address', VOTING, null],
  ]);
  await expect(section(page).getByRole('link').first()).toHaveAttribute('title', TXID);
  // Every line shows whole: a long one wraps, none is cut off.
  expect(await section(page).locator('dd > *').evaluateAll((items) => items.every((item) => item.scrollWidth <= item.clientWidth || getComputedStyle(item).overflow === 'visible'))).toBe(true);
  // What pays the fee stays on the page.
  await expect(page.locator('.tx-io-table tbody tr')).toHaveCount(2);
  expect(await fitsWindow(page)).toBe(true);
});

test('service, registration and revocation updates say what the operator or the owner sets @smoke', async ({ page }) => {
  await open(page, { ...withFee, txType: 2, special: { kind: 'update-service', proTxHash: PRO_TX, service: '203.0.113.8:8192', operatorPayoutAddress: null } });
  await expect(badge(page)).toHaveText(['Masternode service update']);
  expect(await facts(page)).toEqual([
    ['Masternode', 'a1a1a1a1a1...a1a1a1a1a1', `/masternode/${PRO_TX}`],
    ['Network address', '203.0.113.8:8192', null],
    ['Operator\'s payout address', 'None', null],
  ]);

  await open(page, { ...withFee, txType: 3, special: { kind: 'update-registrar', proTxHash: PRO_TX, operatorKey: OPERATOR_KEY, votingAddress: VOTING, payoutAddress: PAYOUT } });
  await expect(badge(page)).toHaveText(['Masternode registration update']);
  await expect(section(page).getByTitle(OPERATOR_KEY)).toHaveText('8fabababab...ababababab');
  await expect(section(page).getByRole('button', { name: /operator key/i })).toBeVisible();
  expect((await facts(page)).map(([label]) => label)).toEqual(['Masternode', 'Payout address', 'Voting address', 'Operator key']);

  await open(page, { ...withFee, txType: 4, special: { kind: 'revoke', proTxHash: PRO_TX, reason: 'end-of-service' } });
  await expect(badge(page)).toHaveText(['Masternode revocation']);
  expect((await facts(page))[1]).toEqual(['Reason', 'End of service', null]);
  expect(await fitsWindow(page)).toBe(true);
});

test('a quorum commitment counts its members, and an empty one does not claim a failure @smoke', async ({ page }) => {
  const quorum = { kind: 'quorum-commitment', quorumType: 7, quorumHash: OTHER, members: 60, validMembers: 57, signers: 55 };
  await open(page, { ...base, txType: 6, special: quorum });
  await expect(badge(page)).toHaveText(['Quorum commitment']);
  expect(await facts(page)).toEqual([
    ['Quorum', 'Q60/41', null],
    ['Members chosen at block', 'c3c3c3c3c3...c3c3c3c3c3', `/block/${OTHER}`],
    ['Members that took part', '57 of 60', null],
    ['Signed by', '55 of 60', null],
  ]);
  // It is named above, so the note below only says why there are no inputs and outputs.
  await expect(page.locator('.tx-io-note')).toHaveText('It moves no coins, so it has no inputs or outputs.');

  await open(page, { ...base, txType: 6, special: { ...quorum, validMembers: 0, signers: 0 } });
  await expect(section(page)).toContainText('the key was not ready for this block. A later block can still bring it.');
  expect((await facts(page)).map(([label]) => label)).toEqual(['Quorum', 'Members chosen at block']);
});

test('a block reward keeps its label and links the ChainLock it carries @smoke', async ({ page }) => {
  await open(page, {
    ...base, isCoinbase: true, vin: [{ coinbase: '6a', sequence: 4294967295 }],
    vout: [{ n: 0, value: 5000, valueSat: '500000000000', scriptPubKey: { asm: '', hex: '76', type: 'pubkeyhash', addresses: [PAYOUT] } }],
    txType: 5, special: { kind: 'coinbase', height: 193_139, chainLockHeight: 193_138 },
  });
  await expect(badge(page)).toHaveText(['Reward']);
  expect(await facts(page)).toEqual([['ChainLock it carries', 'Block #193,138', '/block/193138']]);
});

test('without the information, or with a kind it does not know, the page stays as it was @smoke', async ({ page }) => {
  for (const extra of [{}, { txType: 10 }, { txType: 8, special: { kind: 'asset-lock', amount: 5 } }]) {
    await open(page, { ...base, ...extra });
    await expect(badge(page)).toHaveText(['Protocol']);
    await expect(section(page)).toHaveCount(0);
    await expect(page.locator('.tx-io-note')).toHaveText('This is a special transaction that the chain itself carries, such as a quorum commitment. It moves no coins, so it has no inputs or outputs.');
  }
  await open(page, withFee);
  await expect(badge(page)).toHaveText(['Transfer']);
  await expect(section(page)).toHaveCount(0);
  // The type alone still says that it is a masternode's own transaction: it goes by its name in the lists.
  await open(page, { ...withFee, txType: 2 });
  await expect(badge(page)).toHaveText(['MN update']);
  await expect(section(page)).toHaveCount(0);
});

test('a special transaction that waits for a block is explained too @smoke', async ({ page }) => {
  const { blockhash: _hash, blockheight: _height, blocktime: _time, chainLocked: _lock, ...waiting } = withFee;
  await open(page, {
    ...waiting, pending: true, confirmations: 0, txType: 4, special: { kind: 'revoke', proTxHash: PRO_TX, reason: 'not-given' },
    live: { firstSeenAt: 1_798_150_000, instantLock: 'none-seen', state: 'mempool', checkedAt: 1_798_150_600, stale: false },
  });
  await expect(badge(page)).toHaveText(['Masternode revocation']);
  await expect(section(page)).toContainText('The operator gives the masternode up.');
  expect((await facts(page))[1]).toEqual(['Reason', 'Not given', null]);
});
