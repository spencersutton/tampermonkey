// Fetching and caching the site's "Closed Auctions" sections (Won / Lost).
import { within } from '../../shared/time';
import { errorMessage } from '../logic/util';
import type { ClosedLot } from '../types';
import { fetchClosed, type ClosedSection } from './api';
import { onAuthChange } from './auth';

/** A fetched section is shown again without refetching for this long. */
const FRESH = Duration.from({ minutes: 2 });

export interface ClosedCache {
  lots: ClosedLot[];
  count: number; // what the site reports, while pages are still arriving
  done: boolean;
  at: Instant;
  error?: string;
}

/** Last fetch of each section, kept while the app is open. */
const cache = new Map<ClosedSection, ClosedCache>();

onAuthChange(() => cache.clear());

export const getCachedClosed = (section: ClosedSection) => cache.get(section) ?? null;

/**
 * Load a closed-lots section when not already fresh in cache, calling `onUpdate` as pages arrive.
 * Returns a cleanup function that aborts the request.
 */
export function loadClosedSection(
  section: ClosedSection,
  authed: boolean,
  onUpdate: (data: ClosedCache) => void,
): () => void {
  const hit = cache.get(section);
  if (!authed || (hit && hit.done && !hit.error && within(hit.at, FRESH))) {
    return () => {};
  }
  const ac = new AbortController();
  const put = (d: ClosedCache) => {
    if (ac.signal.aborted) {
      return;
    }
    cache.set(section, d);
    onUpdate(d);
  };
  fetchClosed(
    section,
    (lots, count) => put({ lots, count, done: false, at: Temporal.Now.instant() }),
    ac.signal,
  ).then(
    lots => put({ lots, count: lots.length, done: true, at: Temporal.Now.instant() }),
    e =>
      !ac.signal.aborted &&
      put({
        lots: hit?.lots ?? [],
        count: 0,
        done: true,
        at: Temporal.Now.instant(),
        error: errorMessage(e) || String(e),
      }),
  );
  return () => ac.abort();
}
