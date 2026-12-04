import { expect, test } from '@playwright/test';
import { stubApi } from './apiStub';

const wavesPath = '/api/v1/masternodes/ban-waves';
const archivePath = '/api/v1/masternodes/ban-archive';
const CSV_SHA = '1'.repeat(64);
const JSON_SHA = '2'.repeat(64);

function waves(era: 'q60' | 'v231') {
  const now = new Date();
  const activation = new Date(now.getTime() - 3_600_000);
  const point = { bucket: activation.toISOString(), timestamp: Math.floor(activation.getTime() / 1000), waveBans: 0, isolatedBans: 1, recovered: 0, stillBanned: 1, total: 1, cumulative: 1 };
  return {
    generatedAt: now.toISOString(), rpcAvailable: true, dataStatus: 'fresh', bucket: '15min',
    analysisScope: era === 'v231'
      ? { kind: 'v231', era: 'v231', from: activation.toISOString(), activatedAt: activation.toISOString(), activationHeight: 187200, historyLimited: false, unclassifiedEvents: 0 }
      : { kind: 'q60', era: 'q60', from: activation.toISOString(), activatedAt: activation.toISOString(), activationHeight: 144888, historyLimited: false, unclassifiedEvents: 0 },
    registeredTotal: 217, currentValid: 170, currentPoseBanned: 45, currentPoseBannedBeforeEra: era === 'v231' ? 44 : null, currentPosePenalty: 1,
    kpis: { windowWaveCount: 0, windowLargestWave: 0, meanTimeBetweenWavesSec: null },
    timeline: [point], timelineModes: { fresh: [point], recovered: [point], still: [point], all: [point] }, waveBands: [], waves: [],
    trackedNodes: [{ nodeId: 'n', proTxHash: 'protx-n', service: '198.51.100.3:8192', banCount: 1, lastBanAt: now.toISOString(), lastBanHeight: era === 'v231' ? 187230 : 150000, recoveredAt: null, currentStatus: 'POSE_BANNED', currentPenalty: 300 }],
  };
}

function frozenArchive() {
  return {
    generatedAt: new Date().toISOString(),
    era: { current: 'v231', v231Height: 187200, v231ActivatedAt: '2026-12-14T13:00:00.000Z', tipHeight: 187400 },
    archive: {
      status: 'frozen', cutoffHeight: 187200, cutoffBlockHash: 'a'.repeat(64), cutoffAt: '2026-12-14T13:00:00.000Z',
      frozenAt: '2026-12-14T13:40:00.000Z', rows: 1234, csvSha256: CSV_SHA, jsonSha256: JSON_SHA, waveWindowMinutes: 30, waveMinNodes: 3,
      eras: [
        { era: 'pre-q60', fromHeight: null, toHeight: 144887, events: 0, confirmedEvents: 0, uniqueNodes: 0, waves: 0, largestWave: 0, firstAt: null, lastAt: null },
        { era: 'q60', fromHeight: 144888, toHeight: 187199, events: 1200, confirmedEvents: 1180, uniqueNodes: 96, waves: 41, largestWave: 37, firstAt: '2026-10-01T09:00:00.000Z', lastAt: '2026-12-13T22:00:00.000Z' },
        { era: 'unknown', fromHeight: null, toHeight: null, events: 34, confirmedEvents: 30, uniqueNodes: 12, waves: 1, largestWave: 4, firstAt: '2026-10-02T09:00:00.000Z', lastAt: '2026-11-02T09:00:00.000Z' },
      ],
    },
  };
}

test('after v23.1 the page starts at its activation and offers the earlier ban waves as files @smoke', async ({ page }, testInfo) => {
  const requests: URL[] = [];
  page.on('request', (request) => { if (request.url().includes(wavesPath)) requests.push(new URL(request.url())); });
  await stubApi(page, {
    [wavesPath]: { success: true, data: waves('v231') },
    [archivePath]: { success: true, data: frozenArchive() },
  });
  await page.goto('/ban-detection');

  await expect(page.getByRole('tab', { name: 'Since v23.1' })).toHaveAttribute('aria-selected', 'true');
  expect(requests[0].searchParams.get('scope')).toBe('era');
  await expect(page.locator('.page-subtitle')).toContainText('since the v23.1 upgrade at block 187200');
  await expect(page.getByText('44 of them banned before v23.1')).toBeVisible();
  // The Q400_60 share only describes the Q60 era.
  await expect(page.getByRole('article', { name: 'Ban attribution by quorum type' })).toHaveCount(0);

  await page.getByRole('navigation', { name: 'Page sections' }).getByRole('link', { name: 'Archive' }).click();
  const archive = page.locator('#archive');
  await expect(archive).toBeInViewport();
  const q60 = archive.locator('li[data-era="q60"]');
  await expect(q60).toContainText('Q60 era');
  await expect(q60).toContainText('blocks 144,888–187,199');
  await expect(q60).toContainText('1,180 confirmed bans on 96 nodes');
  await expect(q60).toContainText('41 waves, largest 37 nodes');
  await expect(q60).toContainText('2026-10-01 – 2026-12-13');
  await expect(q60).toContainText('20 more events seen only as already banned');
  await expect(archive.locator('li[data-era="unknown"]')).toContainText('Ban block unknown');
  await expect(archive.locator('li[data-era="unknown"]')).toContainText('1 wave, largest 4 nodes');
  await expect(archive.locator('li[data-era="pre-q60"]')).toHaveCount(0);
  await expect(archive.getByRole('link', { name: 'Download CSV' })).toHaveAttribute('href', '/api/v1/masternodes/ban-archive/download?format=csv');
  await expect(archive.getByRole('link', { name: 'Download JSON' })).toHaveAttribute('href', '/api/v1/masternodes/ban-archive/download?format=json');
  await expect(archive).toContainText(CSV_SHA);
  await expect(archive).toContainText('1,234 ban events');
  await page.screenshot({ path: testInfo.outputPath('ban-archive-frozen.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.getByRole('tab', { name: '7 days', exact: true }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get('scope')).toBe('rolling');
  expect(requests.at(-1)?.searchParams.get('fromEra')).toBe('1');
  await expect(page.getByRole('tab', { name: 'Since v23.1' })).toHaveAttribute('aria-selected', 'false');
});

test('before v23.1 the Q60 view stays and the archive says when it will be frozen @smoke', async ({ page }) => {
  await stubApi(page, {
    [wavesPath]: { success: true, data: waves('q60') },
    [archivePath]: { success: true, data: {
      generatedAt: new Date().toISOString(),
      era: { current: 'q60', v231Height: 187200, v231ActivatedAt: null, tipHeight: 181477 },
      archive: { status: 'pending', freezesAtHeight: 187212 },
    } },
  });
  await page.goto('/ban-detection');
  await expect(page.getByRole('tab', { name: 'Since Q60' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.page-subtitle')).toContainText('Q60 consensus activation at block 144888');
  await expect(page.getByText('Includes bans from earlier periods')).toBeVisible();
  await expect(page.getByRole('article', { name: 'Ban attribution by quorum type' })).toHaveCount(1);
  const archive = page.locator('#archive');
  await expect(archive).toContainText('activates at block 187,200');
  await expect(archive).toContainText('at block 187,212');
  await expect(archive.getByRole('link', { name: /Download/ })).toHaveCount(0);
});

test('a node without the v23.1 height leaves the archive explained, not broken @smoke', async ({ page }) => {
  await stubApi(page, {
    [wavesPath]: { success: true, data: waves('q60') },
    [archivePath]: { success: true, data: {
      generatedAt: new Date().toISOString(),
      era: { current: 'unknown', v231Height: null, v231ActivatedAt: null, tipHeight: null },
      archive: { status: 'unavailable' },
    } },
  });
  await page.goto('/ban-detection');
  await expect(page.getByRole('tab', { name: 'Since Q60' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#archive')).toContainText('does not report the activation block yet');
});
