import { expect, test, type Locator, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// The transaction page: one heading with the type and the confirmations, the full TX ID with a copy
// button, a block / block time / fee row, one table of inputs then outputs, and technical details
// that open on demand. The same layout for a transfer, a stake, a block reward and a protocol transaction.

// The stake of the approved design (block 184510): 653,904.07 DFCN in, a marker, 654,404.07 DFCN back.
const STAKE_TXID = '9a1cf69225decb82f1cfe2886f5b3387262dda7cb4e6ea277df53996a5a0c825';
const STAKER = 'DE46Qh1HkJxiozzef8D81kuiV45LuwQW4R';
const STAKE_TIME = 1_796_843_864; // 2026-12-09 19:17:44 UTC
const PREVIOUS = 'b'.repeat(64);

function output(n: number, valueSat: string, type: string, addresses?: string[]) {
  return {
    n, value: Number(valueSat) / 1e8, valueSat,
    scriptPubKey: { asm: '', hex: '', type, ...(addresses ? { addresses } : {}) },
  };
}

function stake(confirmations = 1) {
  return {
    txid: STAKE_TXID, blockhash: 'a'.repeat(64), blockheight: 184_510, blocktime: STAKE_TIME, version: 3, size: 176,
    locktime: 0, isCoinbase: false, confirmations,
    vin: [{ txid: PREVIOUS, vout: 1, sequence: 0, address: STAKER, value: 653_904.07, valueSat: '65390407000000' }],
    vout: [output(0, '0', 'nonstandard'), output(1, '65440407000000', 'pubkey', [STAKER])],
    totalValueIn: 653_904.07, totalValueOut: 654_404.07, fee: 0,
    totalValueInSat: '65390407000000', totalValueOutSat: '65440407000000', feeSat: '0',
  };
}

// A transfer from two addresses to a single address, a two-key output, a note and change; one output is 1 satoshi.
const TRANSFER_TXID = 'c'.repeat(64);
const SENDER_A = `D${'A'.repeat(33)}`;
const SENDER_B = `D${'B'.repeat(33)}`;
const PAYEE = `D${'P'.repeat(33)}`;
const KEY_ONE = `D${'K'.repeat(33)}`;
const KEY_TWO = `D${'L'.repeat(33)}`;

function transfer() {
  return {
    txid: TRANSFER_TXID, blockhash: 'd'.repeat(64), blockheight: 123_456, blocktime: 1_788_609_600, version: 3,
    size: 512, locktime: 0, isCoinbase: false, confirmations: 2,
    vin: [
      { txid: 'e'.repeat(64), vout: 0, sequence: 0, address: SENDER_A, value: 10, valueSat: '1000000000' },
      { txid: 'f'.repeat(64), vout: 3, sequence: 0, address: SENDER_B, value: 5, valueSat: '500000000' },
    ],
    vout: [
      output(0, '1', 'pubkeyhash', [PAYEE]),
      output(1, '700000000', 'multisig', [KEY_ONE, KEY_TWO]),
      output(2, '0', 'nulldata'),
      output(3, '799989999', 'pubkeyhash', [SENDER_A]),
    ],
    totalValueIn: 15, totalValueOut: 14.9999, fee: 0.0001,
    totalValueInSat: '1500000000', totalValueOutSat: '1499990000', feeSat: '10000',
  };
}

// A block reward: new coins, an empty first output that is no stake marker, and the payments.
const REWARD_TXID = '1'.repeat(64);
const MINER = `D${'M'.repeat(33)}`;
const MASTERNODE = `D${'N'.repeat(33)}`;

function reward() {
  return {
    txid: REWARD_TXID, blockhash: 'd'.repeat(64), blockheight: 123_457, blocktime: 1_788_609_750, version: 3,
    size: 230, locktime: 0, isCoinbase: true, confirmations: 0,
    vin: [{ coinbase: '03a1e201', sequence: 4294967295 }],
    vout: [output(0, '0', 'nonstandard'), output(1, '50000000000', 'pubkeyhash', [MINER]), output(2, '1000000000000', 'pubkeyhash', [MASTERNODE])],
    totalValueIn: 0, totalValueOut: 10_500, fee: 0,
    totalValueInSat: '0', totalValueOutSat: '1050000000000', feeSat: '0',
  };
}

// A quorum commitment carries no coins: no inputs, no outputs.
const PROTOCOL_TXID = '2'.repeat(64);
function protocol() {
  return {
    txid: PROTOCOL_TXID, blockhash: 'd'.repeat(64), blockheight: 123_458, blocktime: 1_788_609_900, version: 3,
    size: 330, locktime: 0, isCoinbase: false, confirmations: 7, vin: [], vout: [],
    totalValueIn: 0, totalValueOut: 0, fee: 0, totalValueInSat: '0', totalValueOutSat: '0', feeSat: '0',
  };
}

const found = (data: unknown) => ({ success: true, data });

/** Every row of the inputs-and-outputs table as [entry, address or purpose, amount]. */
async function tableRows(page: Page) {
  return page.locator('.tx-io-table tbody tr').evaluateAll((rows) => rows.map((row) => [
    row.querySelector('.tx-io-entry')?.textContent?.trim() ?? '',
    row.querySelector('.tx-io-target')?.textContent?.trim() ?? '',
    // The unit is shown in the cell only where the column heading is hidden.
    (row.querySelector('.tx-io-amount')?.childNodes[0]?.textContent ?? '').trim(),
  ]));
}

const fact = (page: Page, label: string): Locator =>
  page.locator('.tx-fact').filter({ has: page.getByText(label, { exact: true }) }).locator('dd');

/**
 * Nothing on the transaction page reaches past the window, and the table is not wider than its
 * frame. The document's own width says little here: the main area has `content-visibility: auto`,
 * which keeps an overflowing child from widening the document, so every element is measured.
 */
async function pageFitsWindow(page: Page) {
  return page.locator('.tx-page').evaluate((root) => {
    const limit = window.innerWidth + 1;
    const past = [...root.querySelectorAll('*')].filter((element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && (box.right > limit || box.left < -1);
    });
    const frame = root.querySelector('.tx-io-frame');
    return {
      pastTheWindow: past.slice(0, 5).map((element) => `${element.tagName.toLowerCase()}.${element.className}`),
      tableFitsItsFrame: !frame || frame.scrollWidth <= frame.clientWidth + 1,
    };
  });
}
const FITS = { pastTheWindow: [], tableFitsItsFrame: true };

/** True when the element shows all of its text: nothing is cut off or hidden by its own overflow. */
const showsAllText = (locator: Locator) =>
  locator.evaluate((element) => element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1);

/** For every amount: the right edge of its text (not of its cell) and of its cell's content box. */
async function amountEdges(page: Page) {
  return page.locator('.tx-io-table tbody .tx-io-amount').evaluateAll((cells) => cells.map((cell) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    const style = getComputedStyle(cell);
    return {
      text: range.getBoundingClientRect().right,
      content: cell.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth),
    };
  }));
}

/** Every amount ends at one right edge: the texts line up, each at the right end of its cell. */
async function expectAmountsRightAligned(page: Page) {
  const edges = await amountEdges(page);
  expect(edges.length).toBeGreaterThan(1);
  const texts = edges.map((edge) => edge.text);
  expect(Math.max(...texts) - Math.min(...texts)).toBeLessThanOrEqual(1);
  for (const edge of edges) expect(Math.abs(edge.content - edge.text)).toBeLessThanOrEqual(1.5);
}

// The largest amounts on the chain are premine outputs of billions of coins.
function premineStake() {
  const big = stake();
  big.vin[0] = { ...big.vin[0], value: 11_000_000_000.12345678, valueSat: '1100000000012345678' };
  big.vout[1] = output(1, '1100000000062345678', 'pubkey', [STAKER]);
  return big;
}

test('a stake reads as the approved design: heading, block row, one table and closed technical details @smoke', async ({ page }) => {
  await stubApi(page, { [`/api/tx/${STAKE_TXID}`]: found(stake()) });
  await page.goto(`/tx/${STAKE_TXID}`);

  await expect(page.getByRole('heading', { name: 'Transaction', exact: true, level: 1 })).toBeVisible();
  await expect(page.locator('.tx-head-title .badge')).toHaveText(['Stake']);
  await expect(page.locator('.tx-confirmations')).toHaveText('1 confirmation');
  // The whole id, once, selectable as text.
  await expect(page.locator('.tx-id-value')).toHaveText(STAKE_TXID);
  expect(await showsAllText(page.locator('.tx-id-value'))).toBe(true);
  await expect(page.getByText(STAKE_TXID, { exact: true })).toHaveCount(1);

  await expect(fact(page, 'Block')).toHaveText('#184,510');
  await expect(fact(page, 'Block').getByRole('link')).toHaveAttribute('href', '/block/184510');
  await expect(fact(page, 'Block time (UTC)')).toHaveText('2026-12-09 19:17:44 UTC');
  await expect(fact(page, 'Network fee')).toHaveText('0 DFCN');
  await expect(page.getByText('Received')).toHaveCount(0);

  await expect(page.getByRole('columnheader')).toHaveText(['Entry', 'Address or purpose', 'Amount (DFCN)']);
  expect(await tableRows(page)).toEqual([
    ['Input #0', 'DE46Qh1HkJ...V45LuwQW4R', '653,904.07'],
    ['Output #0', 'Stake marker', '0'],
    ['Output #1', 'DE46Qh1HkJ...V45LuwQW4R', '654,404.07'],
  ]);
  // Both address links lead to the same full address page.
  const links = page.locator('.tx-io-table a');
  await expect(links).toHaveCount(2);
  for (const link of await links.all()) await expect(link).toHaveAttribute('href', `/address/${STAKER}`);

  // The details stay closed until asked for, also from the keyboard.
  const details = page.locator('details.tx-technical');
  await expect(details).not.toHaveAttribute('open', '');
  await expect(page.getByText('Total output')).toBeHidden();
  await page.locator('details.tx-technical summary').focus();
  await page.keyboard.press('Enter');
  await expect(details).toHaveAttribute('open', '');
  const technical = page.locator('.tx-technical-list');
  await expect(technical.locator('div').filter({ hasText: 'Size' }).locator('dd')).toHaveText('176 B');
  await expect(technical.locator('div').filter({ hasText: 'Total input' }).locator('dd')).toHaveText('653,904.07 DFCN');
  await expect(technical.locator('div').filter({ hasText: 'Total output' }).locator('dd')).toHaveText('654,404.07 DFCN');
  await expect(page.locator('.tx-technical-items').first().locator('li')).toHaveText(['Output #0 nonstandard', 'Output #1 pubkey']);
  // An input's own number and the earlier output it spends are two different things.
  await expect(page.locator('.tx-technical-items').nth(1).locator('li')).toHaveText([/^Input #0 spends output #1 of bbbbbbbbbb\.\.\.bbbbbbbbbb$/]);
  await expect(page.locator('.tx-technical-items').nth(1).getByRole('link')).toHaveAttribute('href', `/tx/${PREVIOUS}`);
  // Not a donation: no donation line, no badge for it.
  await expect(technical.getByText('Donation')).toHaveCount(0);
  await expect(page.locator('.badge.donate')).toHaveCount(0);
  await expectAmountsRightAligned(page);
  expect(await pageFitsWindow(page)).toEqual(FITS);
});

test('a donation shows its badge beside the type and its amount in the technical details @smoke', async ({ page }) => {
  await stubApi(page, { [`/api/tx/${TRANSFER_TXID}`]: found({ ...transfer(), isDonation: true, donationAmount: 2.5 }) });
  await page.goto(`/tx/${TRANSFER_TXID}`);

  await expect(page.locator('.tx-head-title .badge')).toHaveText(['Transfer', 'Donate']);
  await page.getByText('Technical details').click();
  await expect(page.locator('.tx-technical-list div').filter({ hasText: 'Donation' }).locator('dd')).toHaveText('2.5 DFCN');
});

test('a transfer lists every input and output, a two-key output once with both addresses, and 1 satoshi @smoke', async ({ page }) => {
  await stubApi(page, { [`/api/tx/${TRANSFER_TXID}`]: found(transfer()) });
  await page.goto(`/tx/${TRANSFER_TXID}`);

  await expect(page.locator('.tx-head-title .badge')).toHaveText(['Transfer']);
  await expect(page.locator('.tx-confirmations')).toHaveText('2 confirmations');
  await expect(fact(page, 'Network fee')).toHaveText('0.0001 DFCN');
  expect(await tableRows(page)).toEqual([
    ['Input #0', 'DAAAAAAAAA...AAAAAAAAAA', '10'],
    ['Input #1', 'DBBBBBBBBB...BBBBBBBBBB', '5'],
    ['Output #0', 'DPPPPPPPPP...PPPPPPPPPP', '0.00000001'],
    ['Output #1', 'DKKKKKKKKK...KKKKKKKKKKDLLLLLLLLL...LLLLLLLLLL', '7'],
    ['Output #2', 'Data (OP_RETURN)', '0'],
    ['Output #3', 'DAAAAAAAAA...AAAAAAAAAA', '7.99989999'],
  ]);
  const twoKeys = page.locator('.tx-io-table tbody tr').nth(3).getByRole('link');
  await expect(twoKeys).toHaveCount(2);
  await expect(twoKeys.nth(0)).toHaveAttribute('href', `/address/${KEY_ONE}`);
  await expect(twoKeys.nth(1)).toHaveAttribute('href', `/address/${KEY_TWO}`);
  // Without a proven stake the zero-value note is no stake marker.
  await expect(page.getByText('Stake marker')).toHaveCount(0);
  // Amounts of different lengths end at one right edge.
  await expectAmountsRightAligned(page);
});

test('a block reward and a protocol transaction use the same page, with words for what has no address @smoke', async ({ page }) => {
  await stubApi(page, { [`/api/tx/${REWARD_TXID}`]: found(reward()), [`/api/tx/${PROTOCOL_TXID}`]: found(protocol()) });

  await page.goto(`/tx/${REWARD_TXID}`);
  await expect(page.locator('.tx-head-title .badge')).toHaveText(['Reward']);
  await expect(page.locator('.tx-confirmations')).toHaveText('0 confirmations');
  expect(await tableRows(page)).toEqual([
    ['Input #0', 'New coins (block reward)', 'N/A'],
    ['Output #0', 'nonstandard output', '0'],
    ['Output #1', 'DMMMMMMMMM...MMMMMMMMMM', '500'],
    ['Output #2', 'DNNNNNNNNN...NNNNNNNNNN', '10,000'],
  ]);

  await page.goto(`/tx/${PROTOCOL_TXID}`);
  await expect(page.locator('.tx-head-title .badge')).toHaveText(['Protocol']);
  await expect(page.locator('.tx-io-table')).toHaveCount(0);
  await expect(page.getByText(/special transaction that the chain itself carries/)).toBeVisible();
  await expect(page.locator('.tx-confirmations')).toHaveText('7 confirmations');
});

test('a transaction with many outputs lists every one of them, the last one included @smoke', async ({ page }) => {
  // A pool payout: one input, 150 outputs of 1 DFCN each to different addresses.
  const payout = {
    ...transfer(),
    vin: [transfer().vin[0]],
    vout: Array.from({ length: 150 }, (_, n) => output(n, '100000000', 'pubkeyhash', [`D${String(n).padStart(33, '9')}`])),
  };
  await stubApi(page, { [`/api/tx/${TRANSFER_TXID}`]: found(payout) });
  await page.goto(`/tx/${TRANSFER_TXID}`);

  const rows = page.locator('.tx-io-table tbody tr');
  await expect(rows).toHaveCount(151);
  await expect(page.getByText(/more outputs/)).toHaveCount(0);
  const last = rows.last();
  await last.scrollIntoViewIfNeeded();
  await expect(last.locator('.tx-io-entry')).toHaveText('Output #149');
  await expect(last.getByRole('link')).toHaveAttribute('href', `/address/D${'149'.padStart(33, '9')}`);
});

test('missing amounts and lists say N/A or "not available", never a made-up zero @smoke', async ({ page }) => {
  const partial = transfer();
  const withoutAmounts = {
    ...partial,
    fee: undefined, feeSat: undefined,
    vin: [{ ...partial.vin[0], value: undefined, valueSat: undefined }, partial.vin[1]],
  };
  const withoutOutputs = { ...stake(), txid: STAKE_TXID, vout: undefined };
  const withoutBlock = { ...protocol(), blockheight: undefined, blocktime: undefined, confirmations: undefined };
  await stubApi(page, {
    [`/api/tx/${TRANSFER_TXID}`]: found(withoutAmounts),
    [`/api/tx/${STAKE_TXID}`]: found(withoutOutputs),
    [`/api/tx/${PROTOCOL_TXID}`]: found(withoutBlock),
  });

  await page.goto(`/tx/${TRANSFER_TXID}`);
  await expect(fact(page, 'Network fee')).toHaveText('N/A');
  expect((await tableRows(page))[0]).toEqual(['Input #0', 'DAAAAAAAAA...AAAAAAAAAA', 'N/A']);

  await page.goto(`/tx/${PROTOCOL_TXID}`);
  await expect(fact(page, 'Block')).toHaveText('N/A');
  await expect(fact(page, 'Block time (UTC)')).toHaveText('N/A');
  await expect(page.locator('.tx-confirmations')).toHaveCount(0);
  await expect(page.locator('.tx-id-value')).toHaveText(PROTOCOL_TXID);

  await page.goto(`/tx/${STAKE_TXID}`);
  await expect(page.getByText('The inputs and outputs of this transaction are not available right now.')).toBeVisible();
  await expect(page.locator('.tx-io-table')).toHaveCount(0);
});

test('on a phone each entry is a block with its amount and DFCN, and nothing scrolls sideways @smoke', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'The stacked rows are the narrow-screen layout.');
  await stubApi(page, { [`/api/tx/${STAKE_TXID}`]: found(premineStake()) });

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/tx/${STAKE_TXID}`);
    await page.locator('details.tx-technical summary').click();
    await expect(page.locator('.tx-technical-list')).toBeVisible();
    // Satoshi-exact, however large.
    await expect(page.locator('.tx-io-table tbody tr').first().locator('.tx-io-amount')).toHaveText('11,000,000,000.12345678 DFCN');
    // The column headings are out of sight (kept for screen readers); each amount names its unit.
    const first = page.locator('.tx-io-table tbody tr').first();
    await expect(first.locator('.tx-io-unit')).toBeVisible();
    const [entry, amount, target] = await Promise.all([
      first.locator('.tx-io-entry').boundingBox(),
      first.locator('.tx-io-amount').boundingBox(),
      first.locator('.tx-io-target').boundingBox(),
    ]);
    if (!entry || !amount || !target) throw new Error('A table row was not laid out.');
    expect(Math.abs(entry.y - amount.y)).toBeLessThan(entry.height);
    expect(target.y).toBeGreaterThanOrEqual(entry.y + entry.height - 1);
    // A long amount wraps; it is never cut off by the table's frame, and the amounts stay right-aligned.
    for (const cell of await page.locator('.tx-io-table tbody .tx-io-amount').all()) {
      expect(await showsAllText(cell)).toBe(true);
    }
    await expectAmountsRightAligned(page);
    // The whole TX ID stays on screen, wrapped, not cut off.
    expect(await showsAllText(page.locator('.tx-id-value'))).toBe(true);
    expect(await pageFitsWindow(page)).toEqual(FITS);
  }
});

test('from a phone to a wide window, the largest amounts fit their table and nothing reaches past the window @smoke', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'One run of the width sweep is enough.');
  await stubApi(page, { [`/api/tx/${STAKE_TXID}`]: found(premineStake()) });
  // Each side of the 640 px and 760 px layout changes, and two common widths.
  for (const width of [641, 700, 760, 761, 800, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/tx/${STAKE_TXID}`);
    await expect(page.locator('.tx-io-table tbody tr')).toHaveCount(3);
    await page.locator('details.tx-technical summary').click();
    for (const cell of await page.locator('.tx-io-table tbody .tx-io-amount').all()) {
      expect(await showsAllText(cell), `${width} px: an amount is cut off`).toBe(true);
    }
    await expectAmountsRightAligned(page);
    expect(await showsAllText(page.locator('.tx-id-value')), `${width} px: the TX ID is cut off`).toBe(true);
    expect(await pageFitsWindow(page), `${width} px`).toEqual(FITS);
  }
});
