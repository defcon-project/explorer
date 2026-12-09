import { expect, test } from '@playwright/test';
import { stubApi } from './apiStub';

// The browser tab and a phone's home screen get small icon files of their own. The large logo
// (1.5 MB) stays what link previews show, where a large picture is wanted.

const TAB_ICON_MAX_BYTES = 8 * 1024;
const HOME_SCREEN_ICON_MAX_BYTES = 40 * 1024;
const LARGE_LOGO = '/defcon.png';

/** Width and height from a PNG file's header. */
function pngSize(body: Buffer): { width: number; height: number } | null {
  if (body.subarray(1, 4).toString('latin1') !== 'PNG') return null;
  return { width: body.readUInt32BE(16), height: body.readUInt32BE(20) };
}

test('the tab icon and the home-screen icon are small files of the size they declare @smoke', async ({ page, request }) => {
  await stubApi(page);
  await page.goto('/about');
  await expect(page.getByRole('heading', { name: 'About DeFCoN' })).toBeVisible();

  // rel~="icon" also finds an old-style "shortcut icon".
  const links = await page.locator('link[rel~="icon"], link[rel="apple-touch-icon"]').evaluateAll((elements) =>
    elements.map((element) => ({
      rel: element.getAttribute('rel') ?? '',
      href: element.getAttribute('href') ?? '',
      sizes: element.getAttribute('sizes') ?? '',
    })));
  expect(links.filter((link) => link.rel === 'icon').length).toBeGreaterThan(0);
  expect(links.filter((link) => link.rel === 'apple-touch-icon')).toHaveLength(1);
  expect(links.filter((link) => link.rel !== 'icon' && link.rel !== 'apple-touch-icon')).toEqual([]);

  for (const link of links) {
    expect(link.href, `${link.rel} must not be the large logo`).not.toContain(LARGE_LOGO);
    const response = await request.get(link.href);
    expect(response.status(), link.href).toBe(200);
    expect(response.headers()['content-type'], link.href).toBe('image/png');
    const body = await response.body();
    const [width, height] = link.sizes.split('x').map(Number);
    expect(pngSize(body), `${link.href} is as large as its sizes attribute says`).toEqual({ width, height });
    expect(body.length, link.href).toBeLessThan(link.rel === 'icon' ? TAB_ICON_MAX_BYTES : HOME_SCREEN_ICON_MAX_BYTES);
  }
  expect(links.find((link) => link.rel === 'apple-touch-icon')?.sizes).toBe('180x180');
});

test('link previews still point at the large logo @smoke', async ({ request }) => {
  // A preview is made from the page as it is served: the crawler does not run the page's scripts.
  const html = await (await request.get('/')).text();
  for (const tag of [/<meta[^>]*property="og:image"[^>]*>/, /<meta[^>]*name="twitter:image"[^>]*>/]) {
    expect(html.match(tag)?.[0]).toContain('content="https://deftrack.xyz/defcon.png"');
  }
  const logo = await request.get(LARGE_LOGO);
  expect(logo.status()).toBe(200);
  expect(pngSize(await logo.body())).toEqual({ width: 1024, height: 1024 });
});
