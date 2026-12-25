// Client-side cache of item review scores (loaded from /api/reviews and populated on demand when
// lot details are opened).
import { signal } from '@preact/signals';

import { type ItemReview, reviewKeyForItem, type ReviewsReply } from '../../shared/reviews';
import { lookupReview } from './api';

export const itemReviews = signal(new Map<string, ItemReview>());
export const reviewsEnabled = signal(false);

const triedKeys = new Set<string>();

export function setReviews(reply: ReviewsReply) {
  reviewsEnabled.value = reply.enabled;
  const next = new Map<string, ItemReview>();
  for (const [key, review] of Object.entries(reply.reviews)) {
    next.set(key, review);
  }
  itemReviews.value = next;
}

export function getReview(
  brand: string | null | undefined,
  model: string | null | undefined,
): ItemReview | null {
  const key = reviewKeyForItem(brand, model);
  return key ? (itemReviews.value.get(key) ?? null) : null;
}

/**
 * Look up a lot's review score on demand (only when the item has a valid model number, isn't
 * already cached, and Serper lookup is enabled on the server).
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
  if (!key) {
    return null;
  }
  const cached = itemReviews.peek().get(key);
  if (cached) {
    return cached;
  }
  if (triedKeys.has(key) || !reviewsEnabled.peek()) {
    return null;
  }
  const res = await lookupReview(target, signal);
  if (res.status === 'found' && res.review) {
    triedKeys.add(key);
    const next = new Map(itemReviews.peek());
    next.set(key, res.review);
    itemReviews.value = next;
    return res.review;
  }
  if (res.status === 'none' || res.status === 'ineligible' || res.status === 'unconfigured') {
    triedKeys.add(key);
  }
  return null;
}
