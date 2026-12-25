// Client-side cache of item review scores (loaded from /api/reviews, populated on demand when
// lot details are opened, and optionally augmented via the browser-assisted Amazon userscript).
import { batch, signal } from '@preact/signals';

import {
  formatReviewSource,
  type ItemReview,
  normalizeReviewKey,
  type ReviewFallback,
  reviewKeyForItem,
  type ReviewsReply,
} from '../../shared/reviews';
import { lookupReview, saveReviewScore } from './api';

export interface BrowserBridgeResult {
  rating?: number | undefined;
  reviewCount?: number | null | undefined;
  title?: string | null | undefined;
  url?: string | undefined;
  error?: string | undefined;
}

export interface BrowserReviewBridge {
  version: number;
  fetchReview: (url: string) => Promise<BrowserBridgeResult | null>;
}

function browserBridge(): BrowserReviewBridge | null {
  if (typeof globalThis === 'undefined' || !('tlxAmazonBridge' in globalThis)) {
    return null;
  }
  const bridge: unknown = Reflect.get(globalThis, 'tlxAmazonBridge');
  if (
    bridge &&
    typeof bridge === 'object' &&
    'fetchReview' in bridge &&
    typeof (bridge as { fetchReview?: unknown }).fetchReview === 'function'
  ) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return bridge as BrowserReviewBridge;
  }
  return null;
}

export const itemReviews = signal(new Map<string, ItemReview>());
export const fallbackReviews = signal(new Map<string, ReviewFallback>());
export const reviewsEnabled = signal(false);
export const reviewBridgeReady = signal(Boolean(browserBridge()));

if (typeof globalThis !== 'undefined' && typeof globalThis.addEventListener === 'function') {
  globalThis.addEventListener('tlx-amazon-bridge-ready', () => {
    reviewBridgeReady.value = Boolean(browserBridge());
  });
}

const triedKeys = new Set<string>();
const triedFallbackKeys = new Set<string>();

export type ReviewStatus = 'idle' | 'checking' | 'checking-fallback' | 'fallback-failed';
export const reviewStatus = signal(new Map<string, ReviewStatus>());

function setKeyStatus(key: string, status: ReviewStatus) {
  const cur = reviewStatus.peek();
  if (cur.get(key) === status) {
    return;
  }
  const next = new Map(cur);
  if (status === 'idle') {
    next.delete(key);
  } else {
    next.set(key, status);
  }
  reviewStatus.value = next;
}

export function setReviews(reply: ReviewsReply) {
  batch(() => {
    reviewsEnabled.value = reply.enabled;
    const next = new Map<string, ItemReview>();
    for (const [key, review] of Object.entries(reply.reviews)) {
      next.set(key, review);
    }
    itemReviews.value = next;
    const nextFallbacks = new Map<string, ReviewFallback>();
    for (const [key, fb] of Object.entries(reply.fallbacks ?? {})) {
      nextFallbacks.set(key, fb);
    }
    fallbackReviews.value = nextFallbacks;
  });
}

export function getReview(
  brand: string | null | undefined,
  model: string | null | undefined,
): ItemReview | null {
  const key = reviewKeyForItem(brand, model);
  return key ? (itemReviews.value.get(key) ?? null) : null;
}

export function getFallback(
  brand: string | null | undefined,
  model: string | null | undefined,
): ReviewFallback | null {
  const key = reviewKeyForItem(brand, model);
  return key ? (fallbackReviews.value.get(key) ?? null) : null;
}

/** Attach normalized brand/model hash params so the passive userscript knows which item to save. */
export function taggedFallbackUrl(
  url: string,
  brand: string | null | undefined,
  model: string | null | undefined,
): string {
  const norm = normalizeReviewKey(brand, model);
  if (!norm) {
    return url;
  }
  const params = new URLSearchParams({ tlx_b: norm.brand, tlx_m: norm.model });
  return `${url.split('#')[0]}#${params.toString()}`;
}

function recordReview(key: string, review: ItemReview) {
  batch(() => {
    const next = new Map(itemReviews.peek());
    next.set(key, review);
    itemReviews.value = next;
    if (fallbackReviews.peek().has(key)) {
      const nextFallbacks = new Map(fallbackReviews.peek());
      nextFallbacks.delete(key);
      fallbackReviews.value = nextFallbacks;
    }
  });
}

function recordFallback(key: string, fallback: ReviewFallback) {
  const cur = fallbackReviews.peek().get(key);
  if (cur && cur.source === fallback.source && cur.url === fallback.url) {
    return;
  }
  const next = new Map(fallbackReviews.peek());
  next.set(key, fallback);
  fallbackReviews.value = next;
}

async function tryBrowserBridge(
  key: string,
  brand: string | null,
  model: string,
  fallback: ReviewFallback,
  signal?: AbortSignal,
  force = false,
): Promise<ItemReview | null> {
  if (!force && triedFallbackKeys.has(key)) {
    return null;
  }
  const sourceLabel = formatReviewSource(fallback.source);
  const bridge = browserBridge();
  if (!bridge) {
    console.warn(
      `[TLX reviews] ${sourceLabel} fallback available but Tampermonkey bridge not detected on page`,
      { brand, model, url: fallback.url },
    );
    return null;
  }
  reviewBridgeReady.value = true;
  triedFallbackKeys.add(key);
  setKeyStatus(key, 'checking-fallback');
  let fetched: BrowserBridgeResult | null;
  try {
    fetched = await bridge.fetchReview(fallback.url);
  } catch (e) {
    console.warn(`[TLX reviews] ${sourceLabel} bridge threw an error`, {
      brand,
      model,
      url: fallback.url,
      reason: String(e),
    });
    setKeyStatus(key, 'fallback-failed');
    return null;
  }
  if (signal?.aborted) {
    setKeyStatus(key, 'idle');
    return null;
  }
  if (!fetched || typeof fetched.rating !== 'number') {
    console.warn(`[TLX reviews] ${sourceLabel} lookup failed`, {
      brand,
      model,
      url: fallback.url,
      reason: fetched?.error ?? `No rating returned from ${sourceLabel} page`,
    });
    setKeyStatus(key, 'fallback-failed');
    return null;
  }
  try {
    const { review } = await saveReviewScore(
      {
        brand,
        model,
        rating: fetched.rating,
        reviewCount: fetched.reviewCount ?? null,
        url: fetched.url || fallback.url,
        matchedTitle: fetched.title ?? null,
      },
      signal,
    );
    recordReview(key, review);
    setKeyStatus(key, 'idle');
    return review;
  } catch (e) {
    console.warn(`[TLX reviews] Failed to save ${sourceLabel} review to server`, {
      brand,
      model,
      url: fallback.url,
      reason: String(e),
    });
    setKeyStatus(key, 'fallback-failed');
    return null;
  }
}

/** Retry fetching a Home Depot / Amazon fallback URL through the browser userscript bridge. */
export async function retryFallbackReview(
  target: { brand: string | null; model: string | null },
  fallback: ReviewFallback,
  signal?: AbortSignal,
): Promise<ItemReview | null> {
  const key = reviewKeyForItem(target.brand, target.model);
  if (!key || !target.model) {
    return null;
  }
  return await tryBrowserBridge(key, target.brand, target.model, fallback, signal, true);
}

/**
 * Look up a lot's review score on demand (only when the item has a valid model number, isn't
 * already cached, and Serper lookup or the browser-assisted fallback bridge is available).
 */
export async function ensureLotReview(
  target: {
    lotId?: number | undefined;
    brand: string | null;
    model: string | null;
    title?: string | null | undefined;
  },
  signal?: AbortSignal,
): Promise<ItemReview | null> {
  const key = reviewKeyForItem(target.brand, target.model);
  if (!key || !target.model) {
    return null;
  }
  const cached = itemReviews.peek().get(key);
  if (cached) {
    return cached;
  }
  let fallback = fallbackReviews.peek().get(key) ?? null;
  if (!fallback && !triedKeys.has(key) && reviewsEnabled.peek()) {
    setKeyStatus(key, 'checking');
    try {
      const res = await lookupReview(target, signal);
      if (res.status === 'found' && res.review) {
        triedKeys.add(key);
        recordReview(key, res.review);
        return res.review;
      }
      if (res.status === 'none' || res.status === 'ineligible' || res.status === 'unconfigured') {
        triedKeys.add(key);
      }
      if (res.fallback) {
        fallback = res.fallback;
        recordFallback(key, fallback);
      } else if (res.status === 'none') {
        console.warn('[TLX reviews] Lookup returned no review', {
          brand: target.brand,
          model: target.model,
          reason:
            'No matching rated major retailer, tool distributor, Home Depot, or Amazon product page found',
        });
      } else if (res.status === 'unconfigured') {
        console.warn('[TLX reviews] Lookup skipped', {
          brand: target.brand,
          model: target.model,
          reason: 'SERPER_API_KEY is not configured on the server',
        });
      }
    } catch (e) {
      if (!signal?.aborted) {
        console.warn('[TLX reviews] Server lookup request failed', {
          brand: target.brand,
          model: target.model,
          reason: String(e),
        });
      }
      throw e;
    } finally {
      if (reviewStatus.peek().get(key) === 'checking') {
        setKeyStatus(key, 'idle');
      }
    }
  }
  if (fallback && !signal?.aborted) {
    return await tryBrowserBridge(key, target.brand, target.model, fallback, signal);
  }
  return null;
}
