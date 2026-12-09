import { expect, test, type Page } from '@playwright/test';
import { stubApi } from './apiStub';

// Only a few pages check an API answer against a schema. The library that does it (zod) and the
// schemas are about a fifth of the JavaScript a first visit would otherwise download, so the home
// page must not ask for them. The marker is the name zod gives its error class; it survives
// minification. The masternode page validates its answer, so it proves that the marker still
// finds the library.
const VALIDATION_MARKER = 'ZodError';

// The Bubblemaps page draws its graph with a library of about 190 kB. The home page's chart shares
// a few small modules with that library (the d3 scales) and must not bring the library along.
// The marker is the name of one of the library's options; it survives minification, and the
// Bubblemaps page proves that the marker still finds the library.
const GRAPH_LIBRARY_MARKER = 'd3AlphaDecay';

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
    async withMarker(marker = VALIDATION_MARKER) {
      const found: string[] = [];
      for (const [pathname, body] of bodies) {
        if ((await body).includes(marker)) found.push(pathname);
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
  // The chart's code arrives when the visitor comes near its card; go there, so it is checked too.
  await page.locator('.flow-card').scrollIntoViewIfNeeded();
  await expect(page.locator('.flow-chart .recharts-wrapper')).toBeVisible();
  await expect.poll(scripts.pendingCount).toBe(0);
  const home = await scripts.withMarker();
  expect(home.downloaded).toBeGreaterThan(0);
  expect(home.found).toEqual([]);

  // The same watcher on a page that validates: now a script with the marker arrives.
  await page.goto(`/masternode/${'a'.repeat(64)}`);
  await expect.poll(async () => (await scripts.withMarker()).found.length).toBeGreaterThan(0);
});

test('the home page with its chart does not download the Bubblemaps graph library @smoke', async ({ page }) => {
  await stubApi(page, {
    '/api/dashboard/overview': { success: true, data: { stats: { flow24h: flowOfLastDay() }, blocks: [], txs: [] } },
  });
  const scripts = watchScripts(page);

  await page.goto('/');
  await page.locator('.flow-card').scrollIntoViewIfNeeded();
  await expect(page.locator('.flow-chart .recharts-wrapper')).toBeVisible();
  await expect.poll(scripts.pendingCount).toBe(0);
  const home = await scripts.withMarker(GRAPH_LIBRARY_MARKER);
  expect(home.downloaded).toBeGreaterThan(0);
  expect(home.found).toEqual([]);

  // The same watcher on the page that draws the graph: now a script with the marker arrives.
  await page.goto('/bubblemaps');
  await expect.poll(async () => (await scripts.withMarker(GRAPH_LIBRARY_MARKER)).found.length).toBeGreaterThan(0);
});

// A small graph for the Bubblemaps page: an address and one address it paid.
const GRAPH_ROOT = 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ';
const GRAPH_PEER = 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf';
const GRAPH = {
  address: GRAPH_ROOT, depth: 2, maxNodes: 120, maxEdges: 240, nodeCount: 2, edgeCount: 1,
  nodes: [
    { id: GRAPH_ROOT, address: GRAPH_ROOT, balance: 1_000, txCount: 3, isRoot: true, depth: 0, group: 0 },
    { id: GRAPH_PEER, address: GRAPH_PEER, balance: 250, txCount: 1, isRoot: false, depth: 1, group: 1 },
  ],
  edges: [{ source: GRAPH_ROOT, target: GRAPH_PEER, txCount: 1, totalAmount: 250, lastBlocktime: null }],
};

// The graph library shares modules with the home page's chart; however the build splits them, the
// page that needs the library must still get all of it and draw.
test('the Bubblemaps page draws its graph @smoke', async ({ page }) => {
  await stubApi(page, { [`/api/v1/address/${GRAPH_ROOT}/graph`]: { success: true, data: GRAPH } });

  await page.goto(`/bubblemaps?address=${GRAPH_ROOT}`);
  await expect(page.locator('.bubblemaps-meta')).toContainText('2 nodes');
  const canvas = page.locator('.bubblemaps-graph-wrap canvas').first();
  await expect(canvas).toBeVisible();
  // Something is painted on it: the library ran and placed the two addresses.
  await expect.poll(() => canvas.evaluate((element) => {
    const { width, height } = element as HTMLCanvasElement;
    const pixels = (element as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, width, height).data;
    return pixels.some((value, index) => index % 4 === 3 && value > 0);
  })).toBe(true);
});
