import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// The visitor's own names for addresses and masternodes: beside the identifier wherever it stands,
// kept in this browser, and never sent to the site.

const LABELS_KEY = 'deftrack-own-labels';
const FAVORITES_KEY = 'deftrack-fav-masternodes';
const ADDRESS = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const OTHER = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const PRO_TX = 'ab'.repeat(32);
const GONE = '12'.repeat(32);
const TXID = 'cd'.repeat(32);
const BLOCK = 'ef'.repeat(32);
const NOW = 1_798_113_600; // 2026-12-24 12:00:00 UTC

const tx = {
  txid: TXID, blockhash: BLOCK, blockheight: 193_000, blocktime: NOW, version: 2, size: 225, locktime: 0, isCoinbase: false, confirmations: 3,
  vin: [{ txid: 'f'.repeat(64), vout: 0, sequence: 0, address: OTHER, value: 5, valueSat: '500000000' }],
  vout: [{ n: 0, value: 4.9999, valueSat: '499990000', scriptPubKey: { asm: '', hex: '76', type: 'pubkeyhash', addresses: [ADDRESS] } }],
  totalValueIn: 5, totalValueOut: 4.9999, fee: 0.0001, totalValueInSat: '500000000', totalValueOutSat: '499990000', feeSat: '10000',
};
const node = {
  id: `${'cd'.repeat(32)}-1`, service: '203.0.113.50:8192', ip: '203.0.113.50', port: 8192, status: 'ENABLED', protocol: 70243, lastSeen: null, activeSeconds: null,
  isTor: false, countryCode: 'DE', countryName: 'Germany', proTxHash: PRO_TX, ownerAddress: OTHER, payoutAddress: ADDRESS, collateralAddress: OTHER,
  registeredHeight: 100, registeredAt: null, poseBanHeight: null, poseBanAt: null, poseRevivedHeight: null, posePenalty: 0, operatorPubkey: '8f'.repeat(48),
  votingAddress: ADDRESS, collateralAmount: null, provider: 'Hetzner', providerSource: 'mmdb', providerTagCidr: null, providerTagSource: null,
  providerConfidence: null, providerEvidenceUrl: null, asn: null, asnOrg: null, uptime: null, queuePosition: null, nextPayoutEta: null,
};
const block = {
  hash: BLOCK, height: 193_000, confirmations: 3, size: 538, version: 1, merkleroot: 'b'.repeat(64), time: NOW, mediantime: NOW, nonce: 0, bits: '190a969d', difficulty: 4,
  chainwork: '0', nTx: 2, rewardSat: 0, totalValueOutSat: 0, txids: [], reward: 5_500, totalValueOut: 10, previousblockhash: 'e'.repeat(64),
  producer: { address: ADDRESS, kind: 'staker' }, masternodePayee: OTHER, chainLocked: true,
};
const summary = (address: string) => ({
  success: true,
  data: { address, balance: 10, totalReceived: 20, totalSent: 10, txCount: 1, balanceSat: '1000000000', totalReceivedSat: '2000000000', totalSentSat: '1000000000' },
});
const paged = (data: unknown[]) => ({ success: true, data, pagination: { page: 1, limit: 20, total: data.length, pages: 1 } });

async function stub(page: Page) {
  await stubApi(page, {
    [`/api/address/${ADDRESS}`]: summary(ADDRESS), [`/api/address/${ADDRESS}/txs`]: paged([tx]),
    [`/api/address/${OTHER}`]: summary(OTHER), [`/api/address/${OTHER}/txs`]: paged([tx]),
    [`/api/tx/${TXID}`]: { success: true, data: tx },
    '/api/richlist': paged([{ rank: 1, address: ADDRESS, balance: 10, txCount: 1, lastSeen: NOW }, { rank: 2, address: OTHER, balance: 9, txCount: 1, lastSeen: NOW }]),
    '/api/block/193000': { success: true, data: block }, [`/api/block/${BLOCK}/txs`]: paged([]), '/api/block/193000/txs': paged([]),
    '/api/blocks': { success: true, data: [block], pagination: { hasMore: false, nextCursor: null, limit: 25 } },
    '/api/masternodes': { success: true, data: { summary: { enabled: 1, total: 1 }, nodes: [node], observedAt: new Date(NOW * 1000).toISOString() } },
    [`/api/v1/masternodes/${PRO_TX}`]: { success: true, data: node }, [`/api/v1/masternodes/${node.id}/events`]: { success: true, data: [] },
    '/api/v1/node-inventory/active-versions': { success: true, data: { nodes: [] } },
    '/api/dashboard/overview': { success: true, data: { stats: {}, blocks: [block], txs: [], transfers: [] } },
  });
}
const editor = (page: Page) => {
  const root = page.locator('.own-label-editor');
  return {
    root,
    label: root.locator(':scope > .own-label'),
    open: root.locator('.own-label-toggle'),
    field: root.getByRole('textbox', { name: /^Your label for this/ }),
    button: (name: string) => root.getByRole('button', { name, exact: true }),
    notice: root.getByRole('status'),
  };
};
async function name(page: Page, path: string, text: string) {
  await page.goto(path);
  const { open, field, button, label } = editor(page);
  await open.click();
  await field.fill(text);
  await button('Save').click();
  await expect(label).toHaveText(text);
}
const saved = (page: Page) => page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? 'null'), LABELS_KEY);
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('an address can be named, renamed and unnamed, and keeps its name after a reload @smoke', async ({ page }) => {
  await stub(page);
  await page.goto(`/address/${ADDRESS}`);
  const { open, field, button, label, notice, root } = editor(page);
  await expect(open).toHaveText('Add a label');
  await expect(open).toHaveAttribute('aria-expanded', 'false');
  await expect(label).toHaveCount(0);

  await open.click();
  await expect(open).toHaveAttribute('aria-expanded', 'true');
  // It says where the names are kept. There is nothing to take away or to save to a file yet.
  await expect(root).toContainText('Only you see your labels: they are kept in this browser and never sent to the site. 0 of 200 are in use.');
  await expect(button('Remove')).toHaveCount(0);
  await expect(button('Save all to a file')).toHaveCount(0);
  // A region that is not in the page before its first message would not be read out.
  expect(await notice.evaluate((region) => getComputedStyle(region).display)).not.toBe('none');
  // The form is ready to type in, and Enter saves; the keyboard then stays where it was.
  await expect(field).toBeFocused();
  await page.keyboard.type('Cold wallet');
  await page.keyboard.press('Enter');
  await expect(label).toHaveText('Cold wallet');
  await expect(open).toHaveText('Edit label');
  await expect(open).toBeFocused();
  // The address itself stays the title, in full.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(ADDRESS);
  expect(await saved(page)).toEqual({ [ADDRESS]: 'Cold wallet' });

  await page.reload();
  await expect(label).toHaveText('Cold wallet');
  await expect(label).toHaveAttribute('title', 'Your label: Cold wallet. It is kept only in this browser.');
  // Escape, Cancel and the button that opened the form all close it without saving.
  const leaves = [() => page.keyboard.press('Escape'), () => button('Cancel').click(), () => open.click()];
  for (const leave of leaves) {
    await open.click();
    await expect(root).toContainText('1 of 200 are in use.');
    await expect(field).toHaveValue('Cold wallet');
    await field.fill('Savings');
    await leave();
    await expect(field).toHaveCount(0);
    await expect(label).toHaveText('Cold wallet');
  }
  expect(await saved(page)).toEqual({ [ADDRESS]: 'Cold wallet' });

  await open.click();
  await button('Remove').click();
  await expect(label).toHaveCount(0);
  await expect(open).toHaveText('Add a label');
  expect(await saved(page)).toEqual({});
});

test('a name stands beside the identifier on every page, and leaves the browser on none @smoke', async ({ page }) => {
  await stub(page);
  const sent: string[] = [];
  page.on('request', (request) => sent.push(`${request.url()} ${request.postData() ?? ''} ${JSON.stringify(request.headers())}`));
  await name(page, `/address/${ADDRESS}`, 'Cold wallet');
  await name(page, `/address/${OTHER}`, 'Exchange');
  await name(page, `/masternode/${PRO_TX}`, 'Node 3');

  await page.goto('/richlist');
  await expect(page.locator('tbody tr').first().locator('td').nth(1)).toHaveText(`${ADDRESS.slice(0, 12)}...${ADDRESS.slice(-12)} Cold wallet`);
  await page.goto(`/tx/${TXID}`);
  await expect(page.locator('.tx-io-table .own-label')).toHaveText(['Exchange', 'Cold wallet']);
  await expect(page.locator('.tx-io-table').getByRole('link', { name: /^DGK3yNxxed/ })).toHaveAttribute('href', `/address/${ADDRESS}`);
  await page.goto('/block/193000');
  await expect(page.locator('.own-label')).toHaveText(['Cold wallet', 'Exchange']);
  await page.goto('/blocks');
  await expect(page.locator('tbody .own-label').first()).toHaveText('Cold wallet');
  // In the flow of a transaction the page's own address is not named again.
  await page.goto(`/address/${ADDRESS}`);
  await page.locator('.address-tx-row-toggle').click();
  await expect(page.locator('.searchv2-flow-card .own-label')).toHaveText(['Exchange']);
  // On a masternode's page its four addresses have theirs; the keys and hashes there have none.
  await page.goto(`/masternode/${PRO_TX}`);
  await expect(page.locator('.mnd-list .own-label')).toHaveText(['Cold wallet', 'Exchange', 'Exchange', 'Cold wallet']);
  // A starred masternode that is not in the list any more keeps its name as well.
  await page.evaluate(([key, stars, labels, gone]) => {
    window.localStorage.setItem(key, stars);
    window.localStorage.setItem(labels, JSON.stringify({ ...JSON.parse(window.localStorage.getItem(labels)!), [gone]: 'Old node' }));
  }, [FAVORITES_KEY, JSON.stringify([PRO_TX, GONE]), LABELS_KEY, GONE] as const);
  await page.goto('/masternodes?mine=1');
  await expect(page.locator('.mn-table .mn-col-service .own-label')).toHaveText(['Node 3']);
  await expect(page.locator('.mn-table .mn-col-payout .own-label')).toHaveText(['Cold wallet']);
  await expect(page.locator('.mn-starred-elsewhere .own-label')).toHaveText(['Old node']);
  expect(await fits(page)).toBe(true);
  // Beside or below: a name never sticks to its identifier, not in the cards of a narrow screen either.
  for (const width of [page.viewportSize()!.width, 800, 1000]) {
    await page.setViewportSize({ width, height: 800 });
    const places = await page.locator('.mn-table tbody td:has(> .own-label)').evaluateAll((cells) => cells.map((cell) => {
      const [identifier, own] = [cell.querySelector('a')!, cell.querySelector('.own-label')!].map((part) => part.getBoundingClientRect());
      return own.top >= identifier.bottom - 1 ? 'below' : own.left - identifier.right > 3 ? 'beside' : 'touching';
    }));
    expect(places, `${width} px`).toHaveLength(2);
    expect(places, `${width} px`).not.toContain('touching');
  }
  await page.evaluate(([key, id]) => window.localStorage.setItem(key, JSON.stringify([id])), [FAVORITES_KEY, PRO_TX] as const);
  await page.goto('/');
  await expect(page.locator('.my-mn-item .own-label')).toHaveText('Node 3');
  await expect(page.locator('.latest-item-secondary .own-label')).toHaveText(['Cold wallet']);

  expect(sent.length).toBeGreaterThan(20);
  expect(sent.filter((request) => /Cold|Exchange|Old|Node(%20|\+| )3/.test(request))).toEqual([]);
});

test('in the masternode table a name takes no room from the other columns @smoke', async ({ page }) => {
  await stub(page);
  await page.addInitScript(([key, labels]) => window.localStorage.setItem(key, labels), [LABELS_KEY, JSON.stringify({ [ADDRESS]: 'Cold wallet', [PRO_TX]: 'Node 3' })] as const);
  await page.goto('/masternodes');
  await expect(page.locator('.mn-table .own-label')).toHaveText(['Node 3', 'Cold wallet']);
  // Windows wide enough for the table to be a table, not cards.
  for (const width of [1121, 1280, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const [named, unnamed] = await page.locator('.mn-table tbody tr').first().evaluate((row) => {
      const columns = () => Array.from(row.children, (cell) => Math.round(cell.getBoundingClientRect().width));
      const withNames = columns();
      row.querySelectorAll<HTMLElement>('.own-label').forEach((own) => { own.style.display = 'none'; });
      const without = columns();
      row.querySelectorAll<HTMLElement>('.own-label').forEach((own) => { own.style.display = ''; });
      return [withNames, without];
    });
    expect({ width, columns: named }).toEqual({ width, columns: unnamed });
  }
});

test('the tables of weak and banned masternodes and the bubble map show the names too @smoke', async ({ page }) => {
  const at = new Date().toISOString();
  const weak = { nodeId: PRO_TX, proTxHash: PRO_TX, service: node.service, ip: node.ip, port: node.port, countryCode: 'DE', countryName: 'Germany', status: 'ENABLED', posePenalty: 40, payoutAddress: ADDRESS, walletVersion: null, protocolVersion: null, peerCount: null };
  const banned = { ...weak, status: 'banned', previousStatus: 'ENABLED', operatorPubkey: null, atIso: at, detectedAt: at, recoveredAt: null, recoveryTransition: null, poseBanHeight: 192_000, versionObservedAt: null };
  await stubApi(page, {
    '/api/v1/masternodes/health': { success: true, data: {
      generatedAt: at, windowHours: 24, bucket: 'hour', rpcAvailable: true, snapshot: { total: 1, enabled: 1, poseBanned: 0, posePenalty: 1, healthScore: 100, statusCounts: {} },
      timeline: [], recentEvents: [{ nodeId: 'collateral-1', proTxHash: PRO_TX, service: node.service, previousStatus: 'ENABLED', currentStatus: 'POSE_BANNED', detectedAt: at }], statusBreakdown: [], clusters: { operator: [{ key: '8f'.repeat(48), totalNodes: 1, bannedNodes: 0, evidence: 'weak', dominantProvider: null, nodes: [weak] }], ip: [], subnet: [] }, banWaves: [], poseWatchlist: [weak],
      offenders: [{ ...weak, dropCount: 2, poseBannedCount: 1, removedCount: 1, lastDropAt: at, lastService: node.service, currentStatus: 'ENABLED', isCurrentlyDown: false }],
    } },
    '/api/v1/masternodes/ban-waves': { success: true, data: {
      generatedAt: at, rpcAvailable: true, dataStatus: 'fresh', bucket: '15min', registeredTotal: 1, currentValid: 0, currentPoseBanned: 1, currentPosePenalty: 0,
      kpis: { windowWaveCount: 1, windowLargestWave: 1, meanTimeBetweenWavesSec: null }, timeline: [], timelineModes: {}, waveBands: [],
      trackedNodes: [{ nodeId: PRO_TX, proTxHash: PRO_TX, service: node.service, banCount: 1, lastBanAt: at, lastBanHeight: 192_000, recoveredAt: null, currentStatus: 'POSE_BANNED', currentPenalty: 100 }],
      waves: [{ id: 'wave-a', startedAt: at, endedAt: at, durationSeconds: 0, totalNodes: 1, stillBannedCount: 1, recoveredCount: 0, uniqueCountries: 1, uniqueIps: 1, uniqueOperators: 0, countries: [], severity: 'low', severityScore: 1, versions: [], nodes: [banned] }],
    } },
    '/api/v1/masternodes/operator-diagnosis': { success: true, data: {
      generatedAt: at, registeredCount: 1, maxPenalty: 100, historySince: at, historyLimited: true,
      dsl: { status: 'unknown', reason: 'Not asked', coreVersion: null, activationHeight: null, enforcementHeight: null, currentEpoch: null, latestCommittedEpoch: null, rule: null, simulation: null },
      nodes: [{ proTxHash: PRO_TX, service: node.service, operatorDiagnosis: [{ code: 'BAN_NEXT_DKG', level: 'action', evidence: 'chain', since: at, source: 'protx list registered', operatorAction: true, message: 'Another miss bans it.', hint: 'Check it.' }] }],
    } },
    [`/api/v1/address/${ADDRESS}/graph`]: { success: true, data: {
      address: ADDRESS, depth: 2, maxNodes: 120, maxEdges: 200, nodeCount: 2, edgeCount: 1, edges: [{ source: OTHER, target: ADDRESS, txCount: 1, totalAmount: 5, lastBlocktime: NOW }],
      nodes: [ADDRESS, OTHER].map((address, depth) => ({ id: address, address, balance: 9 - depth, txCount: 1, isRoot: depth === 0, depth, group: depth })),
    } },
  });
  await page.addInitScript(([key, labels]) => window.localStorage.setItem(key, labels), [LABELS_KEY, JSON.stringify({ [ADDRESS]: 'Cold wallet', [OTHER]: 'Exchange', [PRO_TX]: 'W'.repeat(40) })] as const);
  const LONGEST = 'W'.repeat(40);
  // Even the longest name stays in its own cell, and does not run into the next column.
  const outOfTheirCells = () => page.locator('td .own-label').evaluateAll((labels) => labels.filter((label) => label.getBoundingClientRect().right > label.closest('td')!.getBoundingClientRect().right).length);

  await page.goto('/mn-health');
  await expect(page.locator('.mnh-table .own-label')).toHaveText([LONGEST, LONGEST, LONGEST, 'Cold wallet']);
  await expect(page.locator('.mnh-cluster-node-pill .own-label')).toHaveText([LONGEST]);
  expect([await fits(page), await outOfTheirCells()]).toEqual([true, 0]);
  await page.goto('/devtools/pose-penalty');
  await expect(page.locator('table .own-label')).toHaveText([LONGEST, 'Cold wallet']);
  expect([await fits(page), await outOfTheirCells()]).toEqual([true, 0]);
  await page.goto('/ban-detection');
  await expect(page.locator('.bd-node-panel .own-label')).toHaveText([LONGEST]);
  await expect(page.locator('.operator-panel .own-label')).toHaveText([LONGEST]);
  await page.locator('.bd-wave-head').click();
  await expect(page.locator('.bd-wave-card .own-label')).toHaveText([LONGEST, 'Cold wallet']);
  await page.getByRole('button', { name: 'Ban evidence', exact: true }).click();
  await expect(page.locator('.banned-by-panel .own-label')).toHaveText([LONGEST]);
  expect([await fits(page), await outOfTheirCells()]).toEqual([true, 0]);
  await page.goto(`/bubblemaps?address=${ADDRESS}`);
  await expect(page.locator('.bubblemaps-list .own-label')).toHaveText(['Cold wallet', 'Exchange']);
  await expect(page.locator('.bubblemaps-selected-address')).toHaveText(`${ADDRESS} Cold wallet`);
  await expect(page.locator('.bubblemaps-transfer-item .own-label')).toHaveText(['Exchange']);
  const inTheList = await page.locator('.bubblemaps-transfer-item').evaluate((item) => {
    const [box, own] = [item, item.querySelector('.own-label')!].map((part) => part.getBoundingClientRect());
    return { inside: own.right <= box.right, inOneLine: own.height < 30 };
  });
  expect(inTheList).toEqual({ inside: true, inOneLine: true });
  expect(await fits(page)).toBe(true);
});

test('the payout queue, the details of a transaction and the history of a masternode show the names too @smoke', async ({ page }) => {
  const LONGEST = 'W'.repeat(40);
  const other = (n: number) => String(n).repeat(64);
  const nodes = [{ ...node, id: 'n1', proTxHash: other(1), service: '203.0.113.51:8192' }, node, { ...node, id: 'n3', proTxHash: other(3), service: '203.0.113.53:8192' }];
  const update = { kind: 'update-registrar', proTxHash: PRO_TX, operatorKey: '8f'.repeat(48), votingAddress: OTHER, payoutAddress: ADDRESS };
  await stubApi(page, {
    '/api/masternodes': { success: true, data: { summary: { enabled: 3, total: 3 }, nodes, observedAt: new Date(NOW * 1000).toISOString() } },
    '/api/v1/masternodes/payment-queue': { success: true, data: {
      height: 193_000, blockTime: NOW, observedAt: new Date(NOW * 1000).toISOString(), secondsPerBlock: 150, reward: 5_000, queueLength: 3,
      entries: nodes.map(({ proTxHash }, n) => ({ proTxHash, state: 'queued', lastPaidHeight: 192_998 + n, lastPaidAt: NOW, nextHeight: 193_001 + n })),
    } },
    [`/api/tx/${TXID}`]: { success: true, data: { ...tx, version: 3, txType: 3, special: update } },
    [`/api/v1/masternodes/${PRO_TX}`]: { success: true, data: node }, [`/api/v1/masternodes/${node.id}/events`]: { success: true, data: [] },
    [`/api/v1/masternodes/${PRO_TX}/history`]: { success: true, data: { proTxHash: PRO_TX, registration: { txid: PRO_TX, height: 100, time: NOW - 86_400, special: null }, changes: [{ txid: TXID, height: 192_990, time: NOW, special: update }], recordedFromHeight: 100 } },
  });
  await page.addInitScript(([labels, stars, value, proTx]) => {
    window.localStorage.setItem(labels, value);
    window.localStorage.setItem(stars, JSON.stringify([proTx]));
  }, [LABELS_KEY, FAVORITES_KEY, JSON.stringify({ [ADDRESS]: 'Cold wallet', [OTHER]: 'Exchange', [PRO_TX]: LONGEST }), PRO_TX] as const);

  await page.goto('/masternodes');
  await expect(page.locator('.payout-mine .own-label')).toHaveText(LONGEST);
  await expect(page.locator('.payout-slots .own-label')).toHaveText([LONGEST]);
  await expect(page.locator('.payout-slot.is-mine .own-label')).toHaveAttribute('title', new RegExp(LONGEST));
  // However long, it stays in its tile on one line, and the lines of all tiles stay level.
  const tiles = await page.locator('.payout-slot a').evaluateAll((links) => links.map((link) => {
    const [tile, time] = [link, link.querySelector('.payout-slot-time')!].map((part) => part.getBoundingClientRect());
    const own = link.querySelector('.own-label')?.getBoundingClientRect();
    return { time: Math.round(time.top - tile.top), height: Math.round(tile.height), inside: !own || (own.right <= tile.right && own.bottom <= tile.bottom && own.height < 30) };
  }));
  expect(tiles).toHaveLength(3);
  expect(tiles.every(({ inside }) => inside)).toBe(true);
  expect(new Set(tiles.map(({ time }) => time)).size).toBe(1);
  expect(new Set(tiles.map(({ height }) => height)).size).toBe(1);
  expect(await fits(page)).toBe(true);

  await page.goto(`/tx/${TXID}`);
  await expect(page.locator('.tx-special .own-label')).toHaveText([LONGEST, 'Cold wallet', 'Exchange']);
  expect(await fits(page)).toBe(true);
  await page.goto(`/masternode/${PRO_TX}`);
  await expect(page.locator('.mnd-events .own-label')).toHaveText(['Cold wallet', 'Exchange']);
  expect(await fits(page)).toBe(true);
});

test('what is not an address or a masternode cannot be named @smoke', async ({ page }) => {
  await stub(page);
  // A name for a mistyped address would be gone after a reload, and a hash is no address.
  for (const path of ['/address/not-an-address', `/address/${ADDRESS}0`, `/address/${PRO_TX}`]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('.own-label-editor')).toHaveCount(0);
  }
});

test('a name is one line of plain text of at most 40 characters @smoke', async ({ page }) => {
  await stub(page);
  await page.goto(`/address/${ADDRESS}`);
  const { open, field, button, label, root } = editor(page);
  await open.click();
  await field.fill('<b>Bold</b>   & "quoted"');
  await button('Save').click();
  await expect(label).toHaveText('<b>Bold</b> & "quoted"');
  await expect(root.locator('b')).toHaveCount(0);

  // A name from right to left is laid out in its own direction, in the field and beside the address.
  await open.click();
  await field.fill('\u05d0\u05e8\u05e0\u05e7!');
  const direction = (element: Element) => getComputedStyle(element).direction;
  expect(await field.evaluate(direction)).toBe('rtl');
  await button('Save').click();
  expect(await label.evaluate(direction)).toBe('rtl');

  await open.click();
  await field.fill('');
  await field.pressSequentially('W'.repeat(45));
  await expect(field).toHaveValue('W'.repeat(40));
  await button('Save').click();
  await expect(label).toHaveText('W'.repeat(40));
  expect(await fits(page)).toBe(true);
});

test('the longest name takes nothing away from the identifier beside it @smoke', async ({ page }) => {
  await stub(page);
  await page.addInitScript(([labels, stars, address, proTx]) => {
    window.localStorage.setItem(labels, JSON.stringify({ [address]: 'W'.repeat(40), [proTx]: 'W'.repeat(40) }));
    window.localStorage.setItem(stars, JSON.stringify([proTx]));
  }, [LABELS_KEY, FAVORITES_KEY, ADDRESS, PRO_TX] as const);
  for (const [path, identifier] of [
    ['/', '.my-mn-service'], ['/masternodes', '.mn-col-service .mono'], ['/masternodes', '.mn-col-payout .hash'], [`/masternode/${PRO_TX}`, '.mnd-id a'], ['/richlist', 'tbody tr:first-child .hash'],
    [`/tx/${TXID}`, '.tx-io-row.output .hash'], ['/blocks', 'tbody a[href^="/address/"]'], ['/block/193000', `a[href="/address/${ADDRESS}"]`],
  ] as const) {
    await page.goto(path);
    await expect(page.locator('.own-label').first()).toHaveText('W'.repeat(40));
    const shown = await page.locator(identifier).first().evaluate((element) => {
      const label = (element.closest('dd') ?? element.parentElement!).querySelector('.own-label')!.getBoundingClientRect();
      const own = element.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      const text = range.getBoundingClientRect();
      return {
        whole: element.scrollWidth <= element.clientWidth || getComputedStyle(element).display === 'inline',
        // A wide table scrolls sideways on a phone, with or without names.
        inWindow: element.closest('.table-wrapper') != null || (text.left >= 0 && text.right <= window.innerWidth + 1),
        covered: label.left < own.right - 1 && own.left < label.right - 1 && label.top < own.bottom - 1 && own.top < label.bottom - 1,
      };
    });
    expect({ path, ...shown }).toEqual({ path, whole: true, inWindow: true, covered: false });
  }
});

test('in the band a name has a line of its own, and on the masternode page an address keeps its shape @smoke', async ({ page }) => {
  await stubApi(page, {
    '/api/masternodes': { success: true, data: { summary: { enabled: 1, total: 1 }, nodes: [{ ...node, status: 'POSE_PENALTY' }], observedAt: new Date(NOW * 1000).toISOString() } },
    [`/api/v1/masternodes/${PRO_TX}`]: { success: true, data: node }, [`/api/v1/masternodes/${node.id}/events`]: { success: true, data: [] },
  });
  await page.addInitScript(([labels, stars, address, proTx]) => {
    window.localStorage.setItem(labels, JSON.stringify({ [address]: 'W'.repeat(40), [proTx]: 'W'.repeat(40) }));
    window.localStorage.setItem(stars, JSON.stringify([proTx]));
  }, [LABELS_KEY, FAVORITES_KEY, ADDRESS, PRO_TX] as const);
  for (const width of [1280, 1024, 720, 600, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await expect(page.locator('.my-mn-item .own-label')).toHaveText('W'.repeat(40));
    const shape = await page.locator('.my-mn-item').evaluate((item) => {
      const [service, status, own] = ['.my-mn-service', '.badge', '.own-label'].map((part) => item.querySelector(part)!.getBoundingClientRect());
      return { below: own.top >= Math.max(service.bottom, status.bottom) - 1, inOneLine: Math.abs(service.top + service.bottom - status.top - status.bottom) < 8, readable: own.width > 120 };
    });
    expect({ width, ...shape }).toEqual({ width, below: true, inOneLine: true, readable: true });

    await page.goto(`/masternode/${PRO_TX}`);
    const address = page.locator('.mnd-list dd', { has: page.locator('.own-label') }).first();
    await expect(address.locator('.own-label')).toHaveText('W'.repeat(40));
    const [named, unnamed] = await address.evaluate((cell) => {
      const link = cell.querySelector('a')!;
      const withName = link.getBoundingClientRect().height;
      cell.querySelector<HTMLElement>('.own-label')!.style.display = 'none';
      return [withName, link.getBoundingClientRect().height];
    });
    expect({ width, height: named }).toEqual({ width, height: unnamed });
  }
});

test('on the home page a long name keeps its row as high as it was, level with the list beside it @smoke', async ({ page }) => {
  await stub(page);
  await page.addInitScript(([key, labels]) => window.localStorage.setItem(key, labels), [LABELS_KEY, JSON.stringify({ [ADDRESS]: 'W'.repeat(40) })] as const);
  for (const width of [1121, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    const row = page.locator('.latest-item-shell').first();
    await expect(row.locator('.own-label')).toHaveText('W'.repeat(40));
    const sizes = await row.evaluate((element) => {
      const own = element.querySelector<HTMLElement>('.own-label')!;
      const [named, shown] = [element.getBoundingClientRect().height, own.getBoundingClientRect().width];
      own.style.display = 'none';
      return { grown: named - element.getBoundingClientRect().height, readable: shown > 80 };
    });
    expect({ width, ...sizes }).toEqual({ width, grown: 0, readable: true });
  }
});

test('all names can be saved to a file and loaded in another browser @smoke', async ({ page, browser }) => {
  await stub(page);
  await name(page, `/address/${ADDRESS}`, 'Cold wallet');
  await name(page, `/masternode/${PRO_TX}`, 'Node 3');
  await editor(page).open.click();
  const [download] = await Promise.all([page.waitForEvent('download'), editor(page).button('Save all to a file').click()]);
  expect(download.suggestedFilename()).toBe('deftrack-labels.json');
  const file = await readFile(await download.path(), 'utf8');

  const context = await browser.newContext();
  const elsewhere = await context.newPage();
  await stub(elsewhere);
  await name(elsewhere, `/address/${OTHER}`, 'Mine already');
  await elsewhere.goto(`/address/${ADDRESS}`);
  const { open, field, button, label, notice, root } = editor(elsewhere);
  await open.click();
  const load = (text: string) => root.locator('input[type="file"]').setInputFiles({ name: 'labels.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await load('{"something":"else"}');
  await expect(notice).toHaveText('This is not a file of saved labels. Nothing was changed.');
  await load('not even JSON');
  await expect(notice).toHaveText('This is not a file of saved labels. Nothing was changed.');
  expect(await saved(elsewhere)).toEqual({ [OTHER]: 'Mine already' });

  await load(file);
  await expect(notice).toHaveText('Loaded 2 labels.');
  // The field for the file is empty again: a browser tells of a second choice of the same file only then.
  await expect(root.locator('input[type="file"]')).toHaveValue('');
  await load(file);
  await expect(notice).toHaveText('Every label of this file was here already.');
  await expect(label).toHaveText('Cold wallet');
  // The form follows: saving it now does not take the loaded name away.
  await expect(field).toHaveValue('Cold wallet');
  await button('Save').click();
  const all = { [OTHER]: 'Mine already', [ADDRESS]: 'Cold wallet', [PRO_TX]: 'Node 3' };
  expect(await saved(elsewhere)).toEqual(all);

  // Saved by an editor in another encoding, the letters would come out wrong: nothing is taken over.
  await open.click();
  const accented = JSON.stringify({ kind: 'deftrack-own-labels', version: 1, labels: { [ADDRESS]: 'Hideg t\u00e1rca' } });
  await root.locator('input[type="file"]').setInputFiles({ name: 'labels.json', mimeType: 'application/json', buffer: Buffer.from(accented, 'latin1') });
  await expect(notice).toHaveText('This is not a file of saved labels. Nothing was changed.');
  expect(await saved(elsewhere)).toEqual(all);
  await load(accented);
  await expect(notice).toHaveText('Loaded 1 label.');
  await expect(label).toHaveText('Hideg t\u00e1rca');
  await context.close();
});

test('a file with more names than there is room for says how many were left out; one that is far too large is not read @smoke', async ({ page }) => {
  await stub(page);
  await page.goto(`/address/${ADDRESS}`);
  const { open, field, notice, root } = editor(page);
  await open.click();
  const load = (labels: Record<string, string>) => root.locator('input[type="file"]').setInputFiles({
    name: 'labels.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ kind: 'deftrack-own-labels', version: 1, labels })),
  });
  const nodes = (count: number, text = 'Node') => Object.fromEntries(Array.from({ length: count }, (_, n) => [n.toString(16).padStart(64, '0'), `${text} ${n}`]));

  // A file of 200 labels has about 25 kB. A good one, but blown up to 200,001 bytes, is not looked at.
  const ofSize = (bytes: number) => root.locator('input[type="file"]').setInputFiles({
    name: 'labels.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ kind: 'deftrack-own-labels', version: 1, labels: nodes(1) }).padEnd(bytes)),
  });
  await ofSize(200_001);
  await expect(notice).toHaveText('This is not a file of saved labels. Nothing was changed.');
  expect(await saved(page)).toBeNull();
  await ofSize(200_000);
  await expect(notice).toHaveText('Loaded 1 label.');

  // What was typed and not saved yet stays when the file does not name this address.
  await field.fill('Cold wallet');
  await load(nodes(250));
  await expect(notice).toHaveText('Loaded 199 labels. 50 labels did not fit: at most 200 are kept.');
  expect(Object.keys(await saved(page))).toHaveLength(200);
  await expect(field).toHaveValue('Cold wallet');
  await load(nodes(201));
  await expect(notice).toHaveText('Loaded 0 labels. 1 label did not fit: at most 200 are kept.');
});

test('the 201st name is refused, and says why; a damaged store counts as empty @smoke', async ({ page }) => {
  await stub(page);
  const full = Object.fromEntries(Array.from({ length: 200 }, (_, n) => [n.toString(16).padStart(64, '0'), `Node ${n}`]));
  await page.addInitScript(([key, value]) => { if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value); }, [LABELS_KEY, JSON.stringify(full)] as const);
  await page.goto(`/address/${ADDRESS}`);
  const { open, field, button, label, notice } = editor(page);
  await open.click();
  await field.fill('One more');
  await button('Save').click();
  await expect(notice).toHaveText('All 200 labels are in use. Remove one first.');
  await expect(label).toHaveCount(0);
  expect(Object.keys(await saved(page))).toHaveLength(200);

  await page.evaluate((key) => window.localStorage.setItem(key, '{not json'), LABELS_KEY);
  await page.reload();
  await open.click();
  await field.fill('First');
  await button('Save').click();
  await expect(label).toHaveText('First');
  expect(await saved(page)).toEqual({ [ADDRESS]: 'First' });
});

test('with storage blocked a name works until a reload, and the form says so @smoke', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('storage blocked'); } });
  });
  await stub(page);
  await page.goto(`/address/${ADDRESS}`);
  const { open, field, button, label, root } = editor(page);
  await open.click();
  await expect(root).toContainText('This browser does not allow saving here, so they last only until the page is reloaded or closed.');
  await field.fill('For now');
  await button('Save').click();
  await expect(label).toHaveText('For now');
  await page.reload();
  await expect(open).toHaveText('Add a label');
});

test('when the browser refuses to save a name, the form stays open and says what that means @smoke', async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); };
  });
  await stub(page);
  await page.goto(`/address/${ADDRESS}`);
  const { open, field, button, label, notice, root } = editor(page);
  await open.click();
  await expect(root).toContainText('they are kept in this browser');
  await field.fill('For now');
  await button('Save').click();
  await expect(label).toHaveText('For now');
  await expect(notice).toHaveText('The browser did not save this change: it lasts only until the page is reloaded or closed.');
  await expect(root).toContainText('This browser does not allow saving here');
  // From now on it is known, and saving closes the form as usual.
  await button('Save').click();
  await expect(field).toHaveCount(0);
});

test('a form left open does not undo what was changed in another tab @smoke', async ({ page, context }) => {
  await stub(page);
  const second = await context.newPage();
  await stub(second);
  await second.goto(`/address/${ADDRESS}`);
  const waiting = editor(second);
  await waiting.open.click();
  // Nothing typed: the field takes over the name given elsewhere, and saving it changes nothing.
  await name(page, `/address/${ADDRESS}`, 'Cold wallet');
  await expect(waiting.field).toHaveValue('Cold wallet');
  await waiting.button('Save').click();
  expect(await saved(page)).toEqual({ [ADDRESS]: 'Cold wallet' });
  // Something typed: that is what the visitor wants, and it stays.
  await waiting.open.click();
  await waiting.field.fill('Savings');
  await name(page, `/address/${ADDRESS}`, 'Spending');
  await expect(waiting.label).toHaveText('Spending');
  await expect(waiting.field).toHaveValue('Savings');
  await waiting.button('Save').click();
  await expect(waiting.label).toHaveText('Savings');
  // Everything cleared in one tab is gone in the other.
  await page.evaluate(() => window.localStorage.clear());
  await expect(waiting.label).toHaveCount(0);
});

test('a name given in one tab shows in another tab of the same site @smoke', async ({ page, context }) => {
  await stub(page);
  const second = await context.newPage();
  await stub(second);
  await second.goto(`/address/${ADDRESS}`);
  await expect(editor(second).open).toHaveText('Add a label');
  await name(page, `/address/${ADDRESS}`, 'Cold wallet');
  await expect(editor(second).label).toHaveText('Cold wallet');
});
