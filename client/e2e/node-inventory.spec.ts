import { expect, test } from '@playwright/test';
import { stubApi } from './apiStub';

function inventoryNode(ip: string, overrides: Record<string, unknown>) {
  const listedAt = new Date(Date.now() - 60_000).toISOString();
  return {
    nodeKey: `${ip}:8192`, ip, port: 8192, sources: ['masternode_rpc'], labels: [], walletVersion: null,
    protocolVersion: null, blockHeight: null, bestBlockHash: null, connections: null, syncProgress: null,
    nodeStatus: 'ENABLED', chainStatus: 'unknown', blocksDelta: null, masternodeProTxHash: null, masternodeStatus: 'ENABLED',
    firstSeenAt: listedAt, lastSeenAt: null, lastObservedAt: listedAt, isDeprecated: false, isStale: false,
    ...overrides,
  };
}

test('a listed node without a reported contact is not shown as recently seen @smoke', async ({ page }) => {
  const nodes = [
    inventoryNode('192.0.2.4', { nodeStatus: 'POSE_BANNED', masternodeStatus: 'POSE_BANNED' }),
    inventoryNode('192.0.2.6', { lastSeenAt: new Date(Date.now() - 5 * 60_000).toISOString() }),
  ];
  await stubApi(page, { '/api/v1/node-inventory': { success: true, data: {
    generatedAt: new Date().toISOString(), requiredVersion: '23.0.0', staleAfterSeconds: 1800,
    summary: { observed: 2, knownVersion: 0, recommended: 0, deprecated: 0, mainChain: 0, chainRisk: 0, stale: 0 },
    versions: [], total: 2, nodes,
  } } });

  await page.goto('/devtools/node-inventory');

  await expect(page.getByRole('columnheader', { name: 'Last listed' })).toBeVisible();
  const banned = page.getByRole('row').filter({ hasText: '192.0.2.4' });
  await expect(banned).toContainText('1m ago');
  await expect(banned).toContainText('no sighting reported');
  await expect(banned).not.toContainText('seen 1m ago');
  await expect(page.getByRole('row').filter({ hasText: '192.0.2.6' })).toContainText('seen 5m ago');
});
