// The catalog: every live lot, held in memory for the view. The tlx server
// (src/server/) pulls and stores it, and the page fetches what changed (see
// source.ts). Between pulls prices for lots on screen stay current over the
// site's websocket (see live.ts), and opening a lot fetches just that lot
// (cached for DETAIL_TTL).
import { batch, signal } from '@preact/signals';

import type { Attrs } from '../../shared/attrs';
import { parseLotDescription, type LotMetadata } from '../../shared/lot';
import { within } from '../../shared/time';
import type { LotDetail } from '../types';
import { fetchLotDetail, fetchLotMetadata } from './api';
import { onAuthChange } from './auth';

/** How long a fetched lot detail is reused. */
const DETAIL_TTL = Duration.from({ minutes: 2 });

export interface SyncProgress {
  done: number;
  total: number | null;
}

/** First read from the server finished. */
export const loaded = signal(false);
/**
 * Every live lot, by id. A catalog reply that changes any lots replaces the Map; websocket and lot
 * detail updates change it in place and bump `rev`.
 */
export const lots = signal(new Map<number, Lot>());
/** Bumps on every in-place lot update; read it (or getLot) to follow live prices. */
export const rev = signal(0);
/** When the last complete pull finished. */
export const fetchedAt = signal<number | null>(null);
/** A pull running. */
export const progress = signal<SyncProgress | null>(null);
export const error = signal<string | null>(null);

/** Look up a lot by id, following its live updates. */
export function getLot(id: number): Lot | undefined {
  void rev.value; // subscribe to in-place lot updates
  return lots.value.get(id);
}

// ---------------------------------------------------------------------------
// Incremental updates (websocket, lot detail)
// ---------------------------------------------------------------------------
/** Apply a partial update if it is newer than what we have (by `version`). */
export function updateLot(id: number, patch: Partial<Lot>, opts: { force?: boolean } = {}) {
  const cur = lots.peek().get(id);
  if (!cur || (!opts.force && patch.version != null && patch.version <= cur.version)) {
    return;
  }
  lots.peek().set(id, { ...cur, ...patch });
  rev.value = rev.peek() + 1;
}

/** Apply a saved item type to the listings the server says it covers. */
export function updateItemType(ids: Iterable<number>, itemType: string) {
  const next = new Map(lots.peek());
  for (const id of ids) {
    const lot = next.get(id);
    if (lot) {
      next.set(id, { ...lot, itemType });
    }
  }
  lots.value = next;
}

/** Apply updated manual attributes to the open lots the server says they cover. */
export function updateManualAttrs(updates: Iterable<{ id: number; manualAttrs: Attrs | null }>) {
  const next = new Map(lots.peek());
  for (const { id, manualAttrs } of updates) {
    const lot = next.get(id);
    if (!lot) {
      continue;
    }
    if (manualAttrs) {
      next.set(id, { ...lot, manualAttrs });
    } else {
      const { manualAttrs: _removed, ...rest } = lot;
      next.set(id, rest);
    }
  }
  lots.value = next;
}

/** Lot detail cache (or the in-flight request), by lot id. */
const details = new Map<
  number,
  {
    at: Instant;
    data?: LotDetail;
    promise?: Promise<LotDetail>;
  }
>();
const metadata = new Map<number, LotMetadata>();
const metadataRequests = new Map<number, Promise<LotMetadata | null>>();

onAuthChange(() => details.clear());

export const cachedMetadata = (id: number) => metadata.get(id);

/** Reuse the server's item metadata even after the price cache expires or a bid invalidates it. */
export function loadMetadata(lot: Pick<Lot, 'id'>): Promise<LotMetadata | null> {
  const hit = metadata.get(lot.id);
  if (hit) {
    return Promise.resolve(hit);
  }
  const pending = metadataRequests.get(lot.id);
  if (pending) {
    return pending;
  }
  const promise = fetchLotMetadata(lot.id)
    .then(saved => {
      // A concurrent live response is newer than the saved copy.
      const current = metadata.get(lot.id);
      if (current) {
        return current;
      }
      if (saved) {
        metadata.set(lot.id, saved);
      }
      return saved;
    })
    .finally(() => metadataRequests.delete(lot.id));
  metadataRequests.set(lot.id, promise);
  return promise;
}

/** Details from server-cached or newly fetched lot pages; null means the site supplied none. */
export const lotBrands = signal<ReadonlyMap<number, string | null>>(new Map());
export const lotModels = signal<ReadonlyMap<number, string | null>>(new Map());
export const lotDescriptions = signal<ReadonlyMap<number, string | null>>(new Map());
export const lotQuantities = signal<ReadonlyMap<number, number | null>>(new Map());

function updateDetailMap<T>(
  sig: { peek: () => ReadonlyMap<number, T>; value: ReadonlyMap<number, T> },
  id: number,
  next: T,
) {
  const cur = sig.peek();
  if (!cur.has(id) || cur.get(id) !== next) {
    sig.value = new Map(cur).set(id, next);
  }
}

/** Reject only this caller's promise if `signal` aborts, leaving the shared promise untouched. */
function withAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(
      signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'),
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () =>
      reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      v => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      err => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/** Fetch one lot's detail page data, cached for DETAIL_TTL; also refreshes the catalog entry. */
export function loadDetail(
  lot: Pick<Lot, 'id' | 'auction_period'>,
  signal?: AbortSignal,
): Promise<LotDetail> {
  const hit = details.get(lot.id);
  if (hit?.promise) {
    return withAbort(hit.promise, signal);
  }
  const cached = cachedDetail(lot.id);
  if (cached) {
    return withAbort(Promise.resolve(cached), signal);
  }
  // Never pass one caller's AbortSignal to the shared cached fetch.
  const promise = fetchLotDetail(lot.auction_period, lot.id).then(
    d => {
      if (details.get(lot.id)?.promise !== promise) {
        return d;
      }
      const { description: cleanedDesc, quantity } = parseLotDescription(d.description);
      metadata.set(lot.id, {
        description: d.description,
        quantity,
        brand: d.brand,
        model: d.model,
      });
      details.set(lot.id, { at: Temporal.Now.instant(), data: d });
      batch(() => {
        updateDetailMap(lotBrands, lot.id, d.brand?.trim() || null);
        updateDetailMap(lotModels, lot.id, d.model?.trim() || null);
        updateDetailMap(lotDescriptions, lot.id, cleanedDesc?.trim() || null);
        updateDetailMap(lotQuantities, lot.id, quantity);
      });
      // oxlint-disable-next-line no-unused-vars
      const { description, brand, model, lot_fee, bid_history, similar, ...base } = d;
      const cur = lots.peek().get(lot.id);
      // Detail responses are authoritative for account fields even at equal versions.
      if (cur && base.version >= cur.version) {
        updateLot(lot.id, base, { force: true });
      }
      return d;
    },
    err => {
      if (details.get(lot.id)?.promise === promise) {
        details.delete(lot.id);
      }
      throw err;
    },
  );
  details.set(lot.id, { at: Temporal.Now.instant(), promise });
  return withAbort(promise, signal);
}

/** Drop a lot's cached detail (e.g. after bidding, so bid history is refetched). */
export const invalidateDetail = (id: number) => void details.delete(id);

/** A lot's cached detail if it's still fresh, without fetching. */
export function cachedDetail(id: number): LotDetail | undefined {
  const hit = details.get(id);
  const current = lots.peek().get(id);
  if (
    hit?.data &&
    within(hit.at, DETAIL_TTL) &&
    (!current || hit.data.version >= current.version)
  ) {
    return hit.data;
  }
  return undefined;
}
