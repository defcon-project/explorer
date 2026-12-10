import { matchPath } from 'react-router-dom';
import { routeTitle } from '../seo/routeSeo';

/** The Google Analytics 4 property of deftrack.xyz (a fork replaces it, see docs/configuration.md). */
const GA_MEASUREMENT_ID = 'G-M9KRSSN3BB';

/**
 * Analytics learns which kind of page was opened, never which block, transaction, address or
 * masternode it shows, and never what was searched. A page is reported by its route pattern
 * (`/tx/:txid`), with no query string or fragment. Two enhanced measurement settings of the
 * property read the address bar themselves and must stay off (docs/configuration.md).
 */
interface AnalyticsPage {
  path: string;
  title: string;
}

// The pages of App.tsx. Keep in step with its routes: a path that matches none of them is reported
// as NOT_FOUND_PATH.
const PAGE_PATTERNS = [
  '/',
  '/blocks',
  '/txs',
  '/block/:hashOrHeight',
  '/tx/:txid',
  '/address/:address',
  '/richlist',
  '/mining',
  '/bubblemaps',
  '/network',
  '/chain-health',
  '/masternodes',
  '/masternode/:proTxHash',
  '/provider-tags',
  '/devtools/pose-penalty',
  '/devtools/node-inventory',
  '/devtools/network-noise',
  '/mn-health',
  '/ban-detection',
  '/mempool',
  '/api',
  '/test',
  '/about',
  '/search',
];

// Old addresses that only forward to a page: the page they open is counted, they are not.
const REDIRECTS: Record<string, string> = {
  '/wallets': '/richlist',
  '/crawler': '/chain-health',
  '/devtools/provider-tags': '/provider-tags',
  '/searchv2': '/search',
};

const NOT_FOUND_PATH = '/not-found';

function matches(pattern: string, pathname: string): boolean {
  return matchPath({ path: pattern, caseSensitive: false, end: true }, pathname) !== null;
}

function redirectTarget(pathname: string): string | null {
  const from = Object.keys(REDIRECTS).find((pattern) => matches(pattern, pathname));
  return from ? REDIRECTS[from] : null;
}

function pageOf(path: string): AnalyticsPage {
  return { path, title: routeTitle(path) };
}

/** The page type of a pathname, or null for an address that only forwards to another page. */
function analyticsPage(pathname: string): AnalyticsPage | null {
  if (redirectTarget(pathname)) return null;
  return pageOf(PAGE_PATTERNS.find((pattern) => matches(pattern, pathname)) ?? NOT_FOUND_PATH);
}

/**
 * The referrer as analytics may see it: a page of this site by its page type, another site or app
 * by its host only, so that neither an identifier nor a search on either side reaches the
 * measurement.
 */
function analyticsReferrer(referrer: string, siteOrigin: string): string {
  let url: URL;
  try {
    url = new URL(referrer);
  } catch {
    return '';
  }
  if (url.origin === siteOrigin) {
    const page = analyticsPage(redirectTarget(url.pathname) ?? url.pathname);
    return `${siteOrigin}${page?.path ?? NOT_FOUND_PATH}`;
  }
  return url.host ? `${url.protocol}//${url.host}/` : '';
}

type Gtag = (...args: unknown[]) => void;

let configured = false;
let previousLocation: string | null = null;
let previousPathname: string | null = null;

/**
 * Sends one page view for the page at `pathname`. A change of the query string or fragment alone
 * (a filter typed on PoSe Watch) is not a new page, nor is React's development double effect.
 * The same values are set for every later event of the tag (scroll, form, engagement), so none
 * of them carries the address bar either.
 */
export function trackPageView(pathname: string): void {
  const gtag = (window as Window & { gtag?: Gtag }).gtag;
  if (typeof gtag !== 'function') return;
  if (pathname === previousPathname) return;
  previousPathname = pathname;
  const page = analyticsPage(pathname);
  if (!page) return;

  const origin = window.location.origin;
  const params = {
    page_location: `${origin}${page.path}`,
    page_title: page.title,
    page_referrer: previousLocation ?? analyticsReferrer(document.referrer, origin),
  };
  gtag('set', params);
  if (!configured) {
    // The tag is configured only here, with these values, so its own events never fall back to
    // the address bar.
    gtag('config', GA_MEASUREMENT_ID, { ...params, send_page_view: false });
    configured = true;
  }
  gtag('event', 'page_view', params);
  previousLocation = params.page_location;
}
