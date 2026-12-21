import type { RequestHandler } from 'express';
import { config } from '../config';

export type CachePolicyProfile = 'no-store' | 'short' | 'medium' | 'long';

type CacheProfileConfig = {
  maxAgeSeconds: number;
  staleWhileRevalidateSeconds: number;
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function resolveProfile(profile: CachePolicyProfile): CacheProfileConfig {
  const baseShort = clamp(Math.floor(config.cache.ttlSeconds), 1, 20);

  if (profile === 'short') {
    return { maxAgeSeconds: baseShort, staleWhileRevalidateSeconds: baseShort };
  }

  if (profile === 'medium') {
    const ttl = clamp(baseShort * 6, 15, 120);
    return { maxAgeSeconds: ttl, staleWhileRevalidateSeconds: ttl };
  }

  if (profile === 'long') {
    const ttl = clamp(baseShort * 30, 60, 900);
    return { maxAgeSeconds: ttl, staleWhileRevalidateSeconds: ttl };
  }

  return { maxAgeSeconds: 0, staleWhileRevalidateSeconds: 0 };
}

export function applyCachePolicyHeaders(
  res: { setHeader: (name: string, value: string) => void },
  profile: CachePolicyProfile
): void {
  res.setHeader('X-Cache-Profile', profile);

  if (profile === 'no-store') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    return;
  }

  const resolved = resolveProfile(profile);
  const browserPolicy = `private, max-age=${resolved.maxAgeSeconds}, stale-while-revalidate=${resolved.staleWhileRevalidateSeconds}`;
  const sharedPolicy = `public, max-age=${resolved.maxAgeSeconds}, stale-while-revalidate=${resolved.staleWhileRevalidateSeconds}`;

  // Browsers get a short private max-age; the CDN caches the same response
  // independently via (Cloudflare-)CDN-Cache-Control. A Cloudflare Browser
  // Cache TTL override replaces this max-age (only no-store/no-cache survive
  // it), so the zone must use "Respect Existing Headers".
  res.setHeader(
    'Cache-Control',
    browserPolicy
  );
  res.setHeader('CDN-Cache-Control', sharedPolicy);
  res.setHeader('Cloudflare-CDN-Cache-Control', sharedPolicy);
}

/**
 * An answer that shows a block as not ChainLocked yet is out of date within seconds, and the page
 * asks again as soon as the lock arrives. No browser or CDN may repeat such an answer, so it leaves
 * with the `no-store` headers in place of the route's own.
 */
export function skipCacheWhileAwaitingChainLock(
  res: { setHeader: (name: string, value: string) => void },
  rows: ReadonlyArray<{ chainLocked?: boolean }>
): void {
  if (rows.some((row) => row.chainLocked === false)) skipCache(res);
}

/** Replaces the route's own cache headers: no browser and no CDN may repeat this answer. */
export function skipCache(res: { setHeader: (name: string, value: string) => void }): void {
  applyCachePolicyHeaders(res, 'no-store');
  // The route's own policy has already set these two, and a CDN reads them before Cache-Control.
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
}

export function withCachePolicy(profile: CachePolicyProfile): RequestHandler {
  return (_req, res, next) => {
    applyCachePolicyHeaders(res, profile);
    next();
  };
}
