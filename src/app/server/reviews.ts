// Client-side cache of item review scores (loaded from /api/reviews, populated on demand when
// lot details are opened, and optionally augmented via the browser-assisted Amazon userscript).
import { batch, signal } from '@preact/signals';

import {
  type ItemReview,
  normalizeReviewKey,
  reviewKeyForItem,
  type ReviewsReply,
} from '../../shared/reviews';
import { lookupReview, saveReviewScore } from './api';

export interface AmazonBridgeResult {
  rating?: number | undefined;
  reviewCount?: number | null | undefined;
  title?: string | null | undefined;
  url?: string | undefined;
  error?: string | undefined;
}

export interface AmazonReviewBridge {
  version: number;
  fetchReview: (url: string) => Promise<AmazonBridgeResult | null>;
}

function amazonBridge(): AmazonReviewBridge | null {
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
    return bridge as AmazonReviewBridge;
  }
  return null;
}

export const itemReviews = signal(new Map<string, ItemReview>());
export const amazonUrls = signal(new Map<string, string>());
export const reviewsEnabled = signal(false);
export const amazonBridgeReady = signal(Boolean(amazonBridge()));

if (typeof globalThis !== 'undefined' && typeof globalThis.addEventListener === 'function') {
  globalThis.addEventListener('tlx-amazon-bridge-ready', () => {
    amazonBridgeReady.value = Boolean(amazonBridge());
  });
}

const triedKeys = new Set<string>();
const triedAmazonKeys = new Set<string>();

export type ReviewStatus = 'idle' | 'checking' | 'checking-amazon' | 'amazon-failed';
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
    const nextAmazon = new Map<string, string>();
    for (const [key, url] of Object.entries(reply.amazonUrls ?? {})) {
      nextAmazon.set(key, url);
    }
    amazonUrls.value = nextAmazon;
  });
}

export function getReview(
  brand: string | null | undefined,
  model: string | null | undefined,
): ItemReview | null {
  const key = reviewKeyForItem(brand, model);
  return key ? (itemReviews.value.get(key) ?? null) : null;
}

export function getAmazonUrl(
  brand: string | null | undefined,
  model: string | null | undefined,
): string | null {
  const key = reviewKeyForItem(brand, model);
  return key ? (amazonUrls.value.get(key) ?? null) : null;
}

/**
 * Attach normalized brand/model hash params so the passive Amazon userscript knows which item to
 * save.
 */
export function taggedAmazonUrl(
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
    if (amazonUrls.peek().has(key)) {
      const nextAmazon = new Map(amazonUrls.peek());
      nextAmazon.delete(key);
      amazonUrls.value = nextAmazon;
    }
  });
}

function recordAmazonUrl(key: string, url: string) {
  if (amazonUrls.peek().get(key) === url) {
    return;
  }
  const next = new Map(amazonUrls.peek());
  next.set(key, url);
  amazonUrls.value = next;
}

async function tryAmazonBridge(
  key: string,
  brand: string | null,
  model: string,
  amazonUrl: string,
  signal?: AbortSignal,
  force = false,
): Promise<ItemReview | null> {
  if (!force && triedAmazonKeys.has(key)) {
    return null;
  }
  const bridge = amazonBridge();
  if (!bridge) {
    console.warn(
      '[TLX reviews] Amazon fallback available but Tampermonkey bridge not detected on page',
      {
        brand,
        model,
        amazonUrl,
      },
    );
    return null;
  }
  amazonBridgeReady.value = true;
  triedAmazonKeys.add(key);
  setKeyStatus(key, 'checking-amazon');
  let fetched: AmazonBridgeResult | null;
  try {
    fetched = await bridge.fetchReview(amazonUrl);
  } catch (e) {
    console.warn('[TLX reviews] Amazon bridge threw an error', {
      brand,
      model,
      amazonUrl,
      reason: String(e),
    });
    setKeyStatus(key, 'amazon-failed');
    return null;
  }
  if (signal?.aborted) {
    setKeyStatus(key, 'idle');
    return null;
  }
  if (!fetched || typeof fetched.rating !== 'number') {
    console.warn('[TLX reviews] Amazon lookup failed', {
      brand,
      model,
      amazonUrl,
      reason: fetched?.error ?? 'No rating returned from Amazon page',
    });
    setKeyStatus(key, 'amazon-failed');
    return null;
  }
  try {
    const { review } = await saveReviewScore(
      {
        brand,
        model,
        rating: fetched.rating,
        reviewCount: fetched.reviewCount ?? null,
        url: fetched.url || amazonUrl,
        matchedTitle: fetched.title ?? null,
      },
      signal,
    );
    recordReview(key, review);
    setKeyStatus(key, 'idle');
    return review;
  } catch (e) {
    console.warn('[TLX reviews] Failed to save Amazon review to server', {
      brand,
      model,
      amazonUrl,
      reason: String(e),
    });
    setKeyStatus(key, 'amazon-failed');
    return null;
  }
}

/** Retry fetching an Amazon fallback URL through the browser userscript bridge. */
export async function retryAmazonReview(
  target: { brand: string | null; model: string | null },
  amazonUrl: string,
  signal?: AbortSignal,
): Promise<ItemReview | null> {
  const key = reviewKeyForItem(target.brand, target.model);
  if (!key || !target.model) {
    return null;
  }
  return await tryAmazonBridge(key, target.brand, target.model, amazonUrl, signal, true);
}

/**
 * Look up a lot's review score on demand (only when the item has a valid model number, isn't
 * already cached, and Serper lookup or the browser-assisted Amazon bridge is available).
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
  let fallbackUrl = amazonUrls.peek().get(key) ?? null;
  if (!fallbackUrl && !triedKeys.has(key) && reviewsEnabled.peek()) {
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
      if (res.amazonUrl) {
        fallbackUrl = res.amazonUrl;
        recordAmazonUrl(key, fallbackUrl);
      } else if (res.status === 'none') {
        console.warn('[TLX reviews] Lookup returned no review', {
          brand: target.brand,
          model: target.model,
          reason:
            'No matching rated major retailer, tool distributor, or Amazon product page found',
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
  if (fallbackUrl && !signal?.aborted) {
    return await tryAmazonBridge(key, target.brand, target.model, fallbackUrl, signal);
  }
  return null;
}
