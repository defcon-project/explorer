import { expect, test } from '@playwright/test';
import { stubApi } from './apiStub';

// The site asks no other host for anything: no analytics or tracking tag, and no script, font or
// image from a third party. Visitor numbers come from the CDN in front of the site, not from the
// page. The resolver rule in playwright.config.ts keeps every test run off the internet as well,
// so a request to another host fails there instead of leaving the machine; this test notices that
// the page tried.
test('a page asks no host but this one and carries no analytics tag @smoke', async ({ page }) => {
  const elsewhere: string[] = [];
  page.on('request', (request) => {
    const { protocol, hostname } = new URL(request.url());
    if (/^https?:$/.test(protocol) && hostname !== '127.0.0.1' && hostname !== 'localhost') elsewhere.push(request.url());
  });
  await stubApi(page);
  await page.goto('/');
  await expect(page.locator('.dashboard-metric-value')).toHaveCount(6);
  // A page change inside the app, where a page-view tag would report again.
  await page.locator('footer').getByRole('link', { name: 'About', exact: true }).click();
  await expect(page).toHaveURL(/\/about$/);
  await expect(page.getByRole('heading', { name: 'About DeFCoN' })).toBeVisible();

  // Soft, so that a failure names every trace of a tag at once.
  expect.soft(elsewhere).toEqual([]);
  expect.soft(await page.evaluate(() => ['gtag', 'dataLayer'].filter((name) => name in window))).toEqual([]);
  expect.soft(await page.locator('script[src^="http"]').evaluateAll((scripts) => scripts.map((s) => (s as HTMLScriptElement).src))).toEqual([]);
});
