import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// On a narrow screen a wide table scrolls inside its card, and no card is wider than the screen. The
// page does not scroll sideways, so what lies beyond the right edge of the screen cannot be seen at all.

const ADDRESS = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const PRO_TX = 'ab'.repeat(32);

async function stub(page: Page) {
  const at = new Date().toISOString();
  await stubApi(page, {
    '/api/v1/masternodes/health': { success: true, data: {
      poseWatchlist: [{
        nodeId: PRO_TX, proTxHash: PRO_TX, service: '203.0.113.50:8192', ip: '203.0.113.50', port: 8192, countryCode: 'DE', countryName: 'Germany',
        status: 'ENABLED', posePenalty: 40, payoutAddress: ADDRESS, walletVersion: '23.1.1', protocolVersion: 70243, peerCount: 12,
      }],
    } },
    '/api/v1/node-inventory': { success: true, data: {
      generatedAt: at, requiredVersion: '23.1.1', staleAfterSeconds: 1800, versions: [], total: 1,
      summary: { observed: 1, knownVersion: 1, recommended: 1, deprecated: 0, mainChain: 1, chainRisk: 0, stale: 0 },
      nodes: [{
        nodeKey: '203.0.113.50:8192', ip: '203.0.113.50', port: 8192, sources: ['masternode_rpc'], labels: [], walletVersion: '23.1.1', protocolVersion: 70243,
        blockHeight: 193_000, bestBlockHash: 'ef'.repeat(32), connections: 12, syncProgress: null, nodeStatus: 'ENABLED', chainStatus: 'main', blocksDelta: 0,
        masternodeProTxHash: PRO_TX, masternodeStatus: 'ENABLED', firstSeenAt: at, lastSeenAt: at, lastObservedAt: at, isDeprecated: false, isStale: false,
      }],
    } },
    '/api/v1/network-noise/summary': { success: true, data: {
      generatedAt: at, windowHours: 24, staleAfterSeconds: 180, recentSignals: [],
      summary: { currentScore: 0, currentLevel: 'quiet', knownNodes: 1, reportingNodes: 1, staleNodes: 0, activeSignals: 0, chainAlerts: 0 },
      nodes: [{
        nodeId: 'observer-a', nodeRole: 'fullnode', walletVersion: '23.1.1', agentVersion: '2.0.0', lastReportedAt: at, blockHeight: 193_000, bestBlockHash: 'ef'.repeat(32), chainLockHeight: 193_000,
        chainLockHash: 'ef'.repeat(32), connections: 12, inbound: 4, outbound: 8, syncing: false, noiseScore: 0, signalCount: 0, activeSignalTypes: [], lastCleanAt: at, isStale: false,
      }],
      timeline: Array.from({ length: 96 }, (_, n) => ({ bucket: new Date(Date.now() - n * 900_000).toISOString(), signalType: 'peer_churn', count: 1, nodes: ['observer-a'] })),
    } },
    [`/api/v1/address/${ADDRESS}/graph`]: { success: true, data: {
      address: ADDRESS, depth: 2, maxNodes: 120, maxEdges: 200, nodeCount: 1, edgeCount: 0, edges: [],
      nodes: [{ id: ADDRESS, address: ADDRESS, balance: 9, txCount: 1, isRoot: true, depth: 0, group: 0 }],
    } },
  });
}

/** The cards of the page that go beyond the right edge of the screen. */
const beyondTheScreen = (page: Page) => page.locator('main .card, main section').evaluateAll((cards) =>
  cards.filter((card) => card.getBoundingClientRect().right > window.innerWidth).map((card) => card.className));

test('a wide table scrolls inside its card on a narrow screen @smoke', async ({ page }) => {
  await stub(page);
  await page.setViewportSize({ width: 360, height: 800 });
  for (const [path, boxes] of [
    ['/devtools/pose-penalty', ['.ppw-table-wrap']],
    ['/devtools/node-inventory', ['.ni-table-wrap']],
    ['/devtools/network-noise', ['.nn-table-wrap', '.nn-timeline-wrap']],
  ] as const) {
    await page.goto(path);
    // The whole table is there, a swipe away.
    for (const box of boxes) await expect.poll(() => page.locator(box).evaluate((element) => element.scrollWidth > element.clientWidth), box).toBe(true);
    expect(await beyondTheScreen(page), path).toEqual([]);
  }
});

test('the bubble map fills its box, on a narrow screen and on a wide one @smoke', async ({ page }) => {
  await stub(page);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`/bubblemaps?address=${ADDRESS}`);
  await expect(page.locator('.bubblemaps-selected-address')).toHaveText(ADDRESS);
  const sizes = () => page.locator('.bubblemaps-graph-wrap').evaluate((box) => {
    const map = box.querySelector('canvas')!.getBoundingClientRect();
    return { across: Math.abs(map.width - box.clientWidth) <= 1, down: Math.abs(map.height - box.clientHeight) <= 1 };
  });
  for (const width of [360, 820, 1400]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(sizes, `${width} px`).toEqual({ across: true, down: true });
    expect(await beyondTheScreen(page), `${width} px`).toEqual([]);
  }
});
