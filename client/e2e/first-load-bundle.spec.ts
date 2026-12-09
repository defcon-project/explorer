import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// Only a few pages check an API answer against a schema. The library that does it (zod) and the
// schemas are about a fifth of the JavaScript a first visit would otherwise download, so the home
// page must not ask for them. The marker is the name zod gives its error class; it survives
// minification. The masternode page validates its answer, so it proves that the marker still
// finds the library.
const VALIDATION_MARKER = 'ZodError';

/** Watches the scripts the page downloads from the build's assets. */
function watchScripts(page: Page) {
  const bodies = new Map<string, Promise<string>>();
  const pending = new Set<string>();
  const isAssetScript = (url: string) => {
    const { pathname } = new URL(url);
    return pathname.startsWith('/assets/') && pathname.endsWith('.js');
  };
  page.on('request', (request) => {
    if (isAssetScript(request.url())) pending.add(request.url());
  });
  page.on('requestfailed', (request) => pending.delete(request.url()));
  page.on('response', (response) => {
    if (!isAssetScript(response.url())) return;
    pending.delete(response.url());
    // A body that cannot be read (the page moved on) counts as one without the marker.
    if (response.ok()) bodies.set(new URL(response.url()).pathname, response.text().catch(() => ''));
  });
  return {
    pendingCount: () => pending.size,
    async withMarker() {
      const found: string[] = [];
      for (const [pathname, body] of bodies) {
        if ((await body).includes(VALIDATION_MARKER)) found.push(pathname);
      }
      return { downloaded: bodies.size, found };
    },
  };
}

/** The last 24 hours of block and transaction counts, so the home page also loads its chart. */
function flowOfLastDay() {
  const thisHour = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  return Array.from({ length: 24 }, (_, i) => ({
    hour: `${new Date(thisHour - (23 - i) * 3_600_000).toISOString().slice(0, 13)}:00:00Z`,
    blocks: 25,
    txs: 60,
  }));
}

test('the first visit to the home page does not download the validation library @smoke', async ({ page }) => {
  await stubApi(page, {
    '/api/dashboard/overview': { success: true, data: { stats: { flow24h: flowOfLastDay() }, blocks: [], txs: [] } },
  });
  const scripts = watchScripts(page);

  await page.goto('/');
  await expect(page.locator('.dashboard-metric-value')).toHaveCount(6);
  // The chart's code arrives after the rest of the page; wait for it, so it is checked too.
  await expect(page.locator('.flow-chart .recharts-wrapper')).toBeVisible();
  await expect.poll(scripts.pendingCount).toBe(0);
  const home = await scripts.withMarker();
  expect(home.downloaded).toBeGreaterThan(0);
  expect(home.found).toEqual([]);

  // The same watcher on a page that validates: now a script with the marker arrives.
  await page.goto(`/masternode/${'a'.repeat(64)}`);
  await expect.poll(async () => (await scripts.withMarker()).found.length).toBeGreaterThan(0);
});
