import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// One label per transaction on both pages, and one compact line per transaction on an address page.

const BLOCK_TIME = 1_788_609_600; // 2026-09-05 12:00:00 UTC
const STAKER = `D${'K'.repeat(33)}`;
const OTHER = `D${'O'.repeat(33)}`;
const STAKE = 'a'.repeat(64);
const REWARD = 'b'.repeat(64);
const SELF = 'c'.repeat(64);
const MEMO = 'd'.repeat(64);
const BURN = 'e'.repeat(64);

const sat = (value: number) => String(Math.round(value * 1e8));
const output = (n: number, value: number, type: string, address?: string) => ({
  n, value, valueSat: sat(value), scriptPubKey: { asm: '', hex: '', type, addresses: address ? [address] : [] },
});
const input = (value: number, address: string) => ({ txid: 'f'.repeat(64), vout: 1, sequence: 0, address, value, valueSat: sat(value) });
const totals = (valueIn: number, valueOut: number, fee: number) => ({
  totalValueIn: valueIn, totalValueOut: valueOut, fee,
  totalValueInSat: sat(valueIn), totalValueOutSat: sat(valueOut), feeSat: sat(fee),
});
const base = (txid: string, height: number) => ({
  txid, blockhash: '9'.repeat(64), blockheight: height, blocktime: BLOCK_TIME - (200 - height) * 60,
  version: 3, size: 200, locktime: 0, confirmations: 201 - height, donationAmount: 0, isDonation: false,
});

// Shaped like the chain, as /api/tx/<txid> returns them.
const TXS = {
  // A stake spends 25,375 DFCN back to the same address with an empty "nonstandard" first output.
  [STAKE]: {
    ...base(STAKE, 200), isCoinbase: false, ...totals(25_375, 25_875, 0),
    vin: [input(25_375, STAKER)],
    vout: [output(0, 0, 'nonstandard'), output(1, 25_875, 'pubkey', STAKER)],
  },
  // A block reward has a coinbase input and the same empty first output.
  [REWARD]: {
    ...base(REWARD, 199), isCoinbase: true, ...totals(0, 10_000, 0),
    vin: [{ coinbase: '03aa0d02', sequence: 0, value: 0, valueSat: '0' }],
    vout: [output(0, 0, 'nonstandard'), output(1, 10_000, 'pubkeyhash', STAKER)],
  },
  // A consolidation pays everything back to the address minus the fee.
  [SELF]: {
    ...base(SELF, 198), isCoinbase: false, ...totals(100, 99.9999, 0.0001),
    vin: [input(100, STAKER)],
    vout: [output(0, 99.9999, 'pubkeyhash', STAKER)],
  },
  // A payment that starts with a zero-value OP_RETURN note: not a stake, though it looks like one.
  [MEMO]: {
    ...base(MEMO, 197), isCoinbase: false, ...totals(50, 49.9999, 0.0001),
    vin: [input(50, STAKER)],
    vout: [output(0, 0, 'nulldata'), output(1, 10, 'pubkeyhash', OTHER), output(2, 39.9999, 'pubkeyhash', STAKER)],
  },
  // 10 DFCN go to an output without an address: the change comes back, but this is not a self transfer.
  [BURN]: {
    ...base(BURN, 196), isCoinbase: false, ...totals(100, 99.9999, 0.0001),
    vin: [input(100, STAKER)],
    vout: [output(0, 89.9999, 'pubkeyhash', STAKER), output(1, 10, 'nulldata')],
  },
};

type FullTx = (typeof TXS)[string];

/**
 * What /api/address/<address>/txs returns for a transaction: only the fields of its projection, and
 * at most 20 addresses per output. `withTypes: false` is a list from before output types were added.
 */
function listShape(tx: FullTx, { withTypes = true } = {}) {
  return {
    txid: tx.txid, blockheight: tx.blockheight, blocktime: tx.blocktime, isCoinbase: tx.isCoinbase,
    totalValueIn: tx.totalValueIn, totalValueOut: tx.totalValueOut, fee: tx.fee,
    totalValueInSat: tx.totalValueInSat, totalValueOutSat: tx.totalValueOutSat, feeSat: tx.feeSat,
    donationAmount: 0, isDonation: false, confirmations: tx.confirmations,
    vin: tx.vin.map((vin) => ({ ...('address' in vin ? { address: vin.address } : {}), valueSat: vin.valueSat, value: vin.value })),
    vout: tx.vout.map((vout) => ({
      valueSat: vout.valueSat, value: vout.value,
      scriptPubKey: { ...(withTypes ? { type: vout.scriptPubKey.type } : {}), addresses: vout.scriptPubKey.addresses.slice(0, 20) },
    })),
  };
}

const ORDER = [STAKE, REWARD, SELF, MEMO, BURN];

function stubAddress({ withTypes = true } = {}) {
  return {
    [`/api/address/${STAKER}`]: {
      success: true,
      data: { address: STAKER, balance: 35_904.9998, totalReceived: 36_154.9997, totalSent: 250, txCount: ORDER.length,
        balanceSat: sat(35_904.9998), totalReceivedSat: sat(36_154.9997), totalSentSat: sat(250) },
    },
    [`/api/address/${STAKER}/txs`]: {
      success: true,
      data: ORDER.map((txid) => listShape(TXS[txid], { withTypes })),
      pagination: { page: 1, limit: 20, total: ORDER.length, pages: 1 },
    },
    ...Object.fromEntries(Object.entries(TXS).map(([txid, tx]) => [`/api/tx/${txid}`, { success: true, data: tx }])),
  };
}

test('a stake and a block reward carry the same label on both pages, and a transfer reads from the address side @smoke', async ({ page }) => {
  await stubApi(page, stubAddress());

  await page.goto(`/address/${STAKER}`);
  const rows = page.locator('.address-tx-row');
  await expect(rows).toHaveCount(ORDER.length);
  // The OP_RETURN payment is no stake, and change coming back does not make a payment a self transfer.
  await expect(rows.locator('.address-tx-row-kind')).toHaveText(['Stake', 'Reward', 'Self', 'Sent', 'Sent']);
  await expect(rows.locator('.address-tx-row-amount'))
    .toHaveText(['+500 DFCN', '+10,000 DFCN', '-0.0001 DFCN', '-10.0001 DFCN', '-10.0001 DFCN']);
  await expect(rows.first().locator('.address-tx-row-time time')).toHaveText('2026-09-05 12:00:00 UTC');

  // Without an address to look from, the payments are plain transfers.
  for (const [txid, label] of [[STAKE, 'Stake'], [REWARD, 'Reward'], [SELF, 'Transfer'], [MEMO, 'Transfer'], [BURN, 'Transfer']] as const) {
    await page.goto(`/tx/${txid}`);
    // The type is said once, beside the heading.
    await expect(page.locator('.tx-head-title .badge')).toHaveText([label]);
  }

  // The stake's empty first output: the transaction page names it a stake marker and keeps its
  // script type in the technical details; the address page's flow shows the script type.
  await page.goto(`/tx/${STAKE}`);
  await expect(page.locator('.tx-io-table tbody tr').nth(1).locator('.tx-io-target')).toHaveText('Stake marker');
  await page.getByText('Technical details').click();
  await expect(page.locator('.tx-technical-items').first().locator('li').first()).toHaveText('Output #0 nonstandard');
  await page.goto(`/address/${STAKER}`);
  const stakeRow = page.locator('.address-tx-row').first();
  await stakeRow.getByRole('button', { name: /^Show the flow of transaction/ }).click();
  const rowOutputs = stakeRow.locator('.searchv2-flow-column').nth(1);
  await expect(rowOutputs.locator('.searchv2-flow-node').first()).toContainText('nonstandard');
});

test('a masternode\'s own transaction goes by its name for the address that paid for it, also on a phone @smoke', async ({ page }) => {
  // The longest of the names, on the page of the address whose coins paid the collateral.
  const COLLATERAL: FullTx = {
    ...TXS[MEMO], ...totals(1_100_000, 1_099_999.9999, 0.0001),
    vin: [input(1_100_000, STAKER)], vout: [output(0, 1_000_000, 'pubkeyhash', OTHER), output(1, 99_999.9999, 'pubkeyhash', STAKER)],
  };
  const registration = { ...listShape(COLLATERAL), txType: 1 };
  await page.setViewportSize({ width: 360, height: 780 });
  await stubApi(page, {
    ...stubAddress(),
    [`/api/address/${STAKER}/txs`]: {
      success: true,
      data: [registration, { ...listShape(TXS[SELF]), txType: 2 }, { ...listShape(TXS[BURN]), txType: 0 }],
      pagination: { page: 1, limit: 20, total: 3, pages: 1 },
    },
  });

  await page.goto(`/address/${STAKER}`);
  const rows = page.locator('.address-tx-row');
  await expect(rows.locator('.address-tx-row-kind')).toHaveText(['MN registration', 'MN update', 'Sent']);
  await expect(rows.locator('.address-tx-row-amount')).toHaveText(['-1,000,000.0001 DFCN', '-0.0001 DFCN', '-10.0001 DFCN']);
  // Everything stays inside the row, and the transaction's ID can still be read and followed.
  for (const row of await rows.all()) {
    const line = await row.boundingBox();
    for (const part of ['kind', 'txid', 'amount', 'time', 'toggle']) {
      const box = await row.locator(`.address-tx-row-${part}`).boundingBox();
      expect(box && line && box.x >= line.x && box.x + box.width <= line.x + line.width + 0.5, part).toBe(true);
    }
    expect((await row.locator('.address-tx-row-txid').boundingBox())?.width).toBeGreaterThan(100);
  }
});

test('an address list without output types never shows a stake @smoke', async ({ page }) => {
  // A list from before output types were sent: the empty first output's type is unknown.
  await stubApi(page, stubAddress({ withTypes: false }));

  await page.goto(`/address/${STAKER}`);
  const rows = page.locator('.address-tx-row');
  await expect(rows).toHaveCount(ORDER.length);
  await expect(rows.locator('.address-tx-row-kind')).toHaveText(['Received', 'Reward', 'Self', 'Sent', 'Sent']);
});

test('any value sent to an output without an address, down to one satoshi, makes a transfer a send @smoke', async ({ page }) => {
  // 100 DFCN in, a 0.0001 DFCN fee, and 0, 1, 10 or 11 satoshi to an OP_RETURN output; the rest comes back.
  const DUSTER = `D${'U'.repeat(33)}`;
  const dust = (sats: number, n: number) => {
    const txid = String(n).repeat(64);
    const note = sats / 1e8;
    return {
      ...base(txid, 190 - n), isCoinbase: false, ...totals(100, 99.9999, 0.0001),
      vin: [input(100, DUSTER)],
      vout: [output(0, 99.9999 - note, 'pubkeyhash', DUSTER), output(1, note, 'nulldata')],
    };
  };
  const txs = [dust(0, 1), dust(1, 2), dust(10, 3), dust(11, 4)];
  await stubApi(page, {
    [`/api/address/${DUSTER}/txs`]: {
      success: true,
      data: txs.map((tx) => listShape(tx)),
      pagination: { page: 1, limit: 20, total: txs.length, pages: 1 },
    },
  });

  await page.goto(`/address/${DUSTER}`);
  const rows = page.locator('.address-tx-row');
  await expect(rows).toHaveCount(txs.length);
  await expect(rows.locator('.address-tx-row-kind')).toHaveText(['Self', 'Sent', 'Sent', 'Sent']);
  await expect(rows.locator('.address-tx-row-amount'))
    .toHaveText(['-0.0001 DFCN', '-0.00010001 DFCN', '-0.0001001 DFCN', '-0.00010011 DFCN']);
});

/** One row of an address page for each of `txs`, on the page of `address`. */
const stubList = (address: string, txs: unknown[]) => ({
  [`/api/address/${address}/txs`]: { success: true, data: txs, pagination: { page: 1, limit: 20, total: txs.length, pages: 1 } },
});
/** An amount as the API gives it: the exact satoshis, and the same as a floating-point number of coins. */
const exact = (sats: string) => ({ valueSat: sats, value: Number(sats) / 1e8 });
/** Every part of every row lies inside the row, and no two parts of a row cover each other. */
async function expectRowPartsApart(page: Page) {
  const problems = await page.locator('.address-tx-row-line').evaluateAll((lines) => lines.flatMap((line, row) => {
    const outer = line.getBoundingClientRect();
    const parts = Array.from(line.children, (part) => {
      // The text's own box: a part of the grid can be narrower than what it shows.
      const range = document.createRange();
      range.selectNodeContents(part);
      const text = range.getBoundingClientRect();
      const clipped = getComputedStyle(part).overflow === 'hidden' ? part.getBoundingClientRect() : text;
      return { name: part.className, left: clipped.left, right: clipped.right, top: text.top, bottom: text.bottom };
    });
    const outside = parts.filter((part) => part.left < outer.left - 1 || part.right > outer.right + 1).map((part) => `row ${row}: ${part.name} is outside`);
    const covered = parts.flatMap((a, i) => parts.slice(i + 1)
      .filter((b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)
      .map((b) => `row ${row}: ${a.name} and ${b.name} overlap`));
    return [...outside, ...covered];
  }));
  expect(problems).toEqual([]);
}
const exactOutput = (n: number, sats: string, type: string, addresses: string[]) => ({ n, ...exact(sats), scriptPubKey: { type, addresses } });

test('an address row gives a few satoshis and a very large amount exactly, with their direction @smoke', async ({ page }) => {
  const receipt = (n: number, sats: string) => ({
    ...base(String(n).repeat(64), 190 - n), isCoinbase: false, ...totals(100, 99.9999, 0.0001),
    vin: [{ address: OTHER, ...exact('10000000000') }],
    vout: [exactOutput(0, sats, 'pubkeyhash', [STAKER]), exactOutput(1, '5000000000', 'pubkeyhash', [OTHER])],
  });
  // 1.5 billion DFCN and 1 satoshi; a floating-point number has no room for the last digit.
  await stubApi(page, stubList(STAKER, [receipt(1, '1'), receipt(2, '10'), receipt(3, '11'), receipt(4, '150000000000000001')]));

  await page.goto(`/address/${STAKER}`);
  const rows = page.locator('.address-tx-row');
  await expect(rows.locator('.address-tx-row-kind')).toHaveText(['Received', 'Received', 'Received', 'Received']);
  await expect(rows.locator('.address-tx-row-amount'))
    .toHaveText(['+0.00000001 DFCN', '+0.0000001 DFCN', '+0.00000011 DFCN', '+1,500,000,000.00000001 DFCN']);
  const received = /\bpositive\b/;
  await expect(rows.locator('.address-tx-row-amount')).toHaveClass([received, received, received, received]);
  await rows.last().locator('.address-tx-row-toggle').click();
  const flow = rows.last().locator('.searchv2-flow-card');
  await expect(flow.locator('.searchv2-flow-column').nth(1).locator('.searchv2-flow-node-amount').first()).toHaveText('1,500,000,000.00000001 DFCN');
  await expect(flow.locator('.searchv2-flow-net')).toHaveText('Net on this address: +1,500,000,000.00000001 DFCN');
  // The longest amount stays inside its row, on a phone too.
  await expectRowPartsApart(page);
});

test('an output shared by two addresses shows its whole amount on the page of each, and says it is shared @smoke', async ({ page }) => {
  const PAYER = `D${'P'.repeat(33)}`;
  const shared = {
    ...base('7'.repeat(64), 190), isCoinbase: false, ...totals(20, 19.9999, 0.0001),
    vin: [{ address: PAYER, ...exact('2000000000') }],
    vout: [exactOutput(0, '700000001', 'multisig', [OTHER, STAKER]), exactOutput(1, '1299989999', 'pubkeyhash', [PAYER])],
  };
  await stubApi(page, { ...stubList(STAKER, [shared]), ...stubList(OTHER, [shared]), ...stubList(PAYER, [shared]) });

  for (const address of [OTHER, STAKER]) {
    await page.goto(`/address/${address}`);
    const row = page.locator('.address-tx-row');
    await expect(row.locator('.address-tx-row-amount')).toHaveText('+7.00000001 DFCN');
    await expect(row.locator('.address-tx-row-kind')).toHaveText('Received');
    // The badge has a line of its own: beside the kind it would squeeze the txid out of a phone's row.
    expect((await row.locator('.address-tx-row-txid').boundingBox())?.width).toBeGreaterThan(48);
    await expectRowPartsApart(page);
    await expect(row.getByText('Shared output', { exact: true })).toHaveAttribute('title', 'Paid to 2 addresses together. The page of each of them shows the whole amount.');
    await row.locator('.address-tx-row-toggle').click();
    // The flow names the address this page is about, not whichever comes first in the output.
    const node = row.locator('.searchv2-flow-column').nth(1).locator('.searchv2-flow-node').first();
    await expect(node.locator('.searchv2-flow-node-address')).toHaveText(`${address.slice(0, 14)}...${address.slice(-14)}`);
    await expect(node.locator('.searchv2-flow-node-tag')).toHaveText('matched address · shared by 2 addresses');
  }

  // Whoever paid it has no part in the shared output.
  await page.goto(`/address/${PAYER}`);
  await expect(page.locator('.address-tx-row .badge')).toHaveText(['Sent']);
  await expect(page.locator('.address-tx-row-amount')).toHaveText('-7.00010001 DFCN');
  await expect(page.locator('.address-tx-row-amount')).toHaveClass(/\bnegative\b/);
});

test('an address row says N/A when an amount of the address is missing, never a made-up number @smoke', async ({ page }) => {
  const unknown = {
    ...base('8'.repeat(64), 190), isCoinbase: false, ...totals(20, 19.9999, 0.0001),
    vin: [{ address: STAKER }],
    vout: [exactOutput(0, '1999990000', 'pubkeyhash', [STAKER])],
  };
  await stubApi(page, stubList(STAKER, [unknown]));
  await page.goto(`/address/${STAKER}`);
  const row = page.locator('.address-tx-row');
  await expect(row.locator('.address-tx-row-kind')).toHaveText('Transfer');
  await expect(row.locator('.address-tx-row-amount')).toHaveText('N/A');
  await expect(row.locator('.address-tx-row-amount')).toHaveClass(/\bflat\b/);
  await row.locator('.address-tx-row-toggle').click();
  await expect(row.locator('.searchv2-flow-node-amount').first()).toHaveText('N/A');
  await expect(row.locator('.searchv2-flow-net')).toHaveText('Net on this address: N/A');
});

test('an address row opens its flow from the keyboard and shows the real input total @smoke', async ({ page }) => {
  await stubApi(page, stubAddress());
  await page.goto(`/address/${STAKER}`);

  const row = page.locator('.address-tx-row').first();
  // Its name says what it will do next, so find it by its place, not by its name.
  const toggle = row.locator('.address-tx-row-toggle');
  await expect(toggle).toHaveAccessibleName(/^Show the flow of transaction aaaaaaaa/);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  const flowId = await toggle.getAttribute('aria-controls');
  expect(flowId).toBeTruthy();
  const flow = page.locator(`[id="${flowId}"]`);
  await expect(flow).toBeHidden();

  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toHaveAccessibleName(/^Hide the flow of transaction/);
  await expect(flow).toBeVisible();
  // The stake spent one 25,375 DFCN output; the footer adds up the same.
  const metric = (label: string) => flow.locator('.searchv2-flow-metric').filter({ hasText: label });
  await expect(metric('Total in')).toHaveText('Total in: 25,375 DFCN');
  await expect(metric('Net on this address')).toHaveText('Net on this address: +500 DFCN');
  // The row already names the transaction and its block, so the opened flow does not repeat them,
  // but it keeps the confirmations.
  await expect(flow.locator('a[href^="/block/"]')).toHaveCount(0);
  await expect(metric('Confirmations')).toHaveText('Confirmations: 1');

  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(flow).toBeHidden();
});

test('an address row keeps its amount on screen at every width @smoke', async ({ page }, testInfo) => {
  await stubApi(page, stubAddress());
  await page.goto(`/address/${STAKER}`);

  const row = page.locator('.address-tx-row').first();
  const amount = row.locator('.address-tx-row-amount');
  await expect(amount).toBeVisible();
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('No viewport');
  const [amountBox, blockBox] = await Promise.all([amount.boundingBox(), row.locator('.address-tx-row-block').boundingBox()]);
  if (!amountBox || !blockBox) throw new Error('Row parts were not rendered');
  expect(amountBox.x + amountBox.width).toBeLessThanOrEqual(viewport.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  if (testInfo.project.name === 'mobile-chromium') {
    // On a phone the row breaks in two: label, txid and amount first, block and time below.
    expect(blockBox.y).toBeGreaterThan(amountBox.y + amountBox.height / 2);
  } else {
    // On a desktop it is one line.
    expect(Math.abs(blockBox.y + blockBox.height / 2 - (amountBox.y + amountBox.height / 2))).toBeLessThan(4);
  }
});

test('an input or output the list gives as null shows as unknown, and the address page still works @smoke', async ({ page }) => {
  const stub = stubAddress();
  const listed = (stub[`/api/address/${STAKER}/txs`] as unknown as { data: Array<{ txid: string; vin: unknown[]; vout: unknown[] }> }).data;
  const damaged = listed.find((tx) => tx.txid === SELF)!;
  damaged.vin = [...damaged.vin, null];
  damaged.vout = [...damaged.vout, null];
  await stubApi(page, stub);
  await page.goto(`/address/${STAKER}`);

  await expect(page.locator('.address-tx-row')).toHaveCount(ORDER.length);
  const row = page.locator('.address-tx-row').filter({ has: page.locator(`a.address-tx-row-txid[href="/tx/${SELF}"]`) });
  await row.locator('.address-tx-row-toggle').click();
  const flow = row.locator('.searchv2-flow-card');
  await expect(flow).toContainText('2 inputs consumed');
  await expect(flow).toContainText('Unknown input');
  await expect(flow).toContainText('2 outputs created');
});
