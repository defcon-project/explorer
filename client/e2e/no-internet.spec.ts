import { expect, test } from '@playwright/test';
import { stubApi } from './apiStub';

// The browser tests must not reach the internet. The page loads Google Analytics; without the
// resolver rule in playwright.config.ts every test run would send hits to the live property and
// depend on a third party. A page may ask another host, but it must not get an answer.
test('a page under test gets no answer from any host but this machine @smoke', async ({ page }) => {
  const answered: string[] = [];
  page.on('response', (response) => {
    const { protocol, hostname } = new URL(response.url());
    if (/^https?:$/.test(protocol) && hostname !== '127.0.0.1' && hostname !== 'localhost') answered.push(response.url());
  });
  await stubApi(page);
  // The load event waits for the analytics script, so by then its request has ended one way or the other.
  await page.goto('/');
  await expect(page.locator('.dashboard-metric-value')).toHaveCount(6);
  expect(answered).toEqual([]);
});
