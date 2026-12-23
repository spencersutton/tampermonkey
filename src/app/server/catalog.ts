// The catalog: every live lot, held in memory for the view. The tlx server
// (src/server/) pulls and stores it, and the page fetches what changed (see
// source.ts). Between pulls prices for lots on screen stay current over the
// site's websocket (see live.ts), and opening a lot fetches just that lot
// (cached for DETAIL_TTL).
import { batch, signal, type Signal } from '@preact/signals';

import type { Attrs } from '../../shared/attrs';
import type { BrandRating, brandLabels } from '../../shared/brandRatings';
import { identityKey } from '../../shared/identity';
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

export type LiveState = 'off' | 'connecting' | 'connected' | 'disconnected';
/** Current live-updates websocket connection state, shown in the status bar. */
export const liveState = signal<LiveState>('off');

/** First read from the server finished. */
export const loaded = signal(false);
/**
 * Every live lot, by id. A catalog reply that changes any lots replaces the Map; websocket and lot
 * detail updates change it in place and bump `rev`.
 */
export const lots = signal(new Map<number, Lot>());
export const brandRatings = signal(new Map<string, keyof typeof brandLabels>());
export const brandNotes = signal(new Map<string, string>());
let brandRatingRows: BrandRating[] = [];

export const getBrandRatingRows = () => brandRatingRows;

export function setBrandRatings(rows: BrandRating[]) {
  brandRatingRows = rows;
  const ratings = new Map<string, keyof typeof brandLabels>();
  const notes = new Map<string, string>();
  for (const { name, rating, notes: note } of rows) {
    const key = identityKey(name);
    if (rating != null) {
      ratings.set(key, rating);
    }
    const trimmed = note?.trim();
    if (trimmed) {
      notes.set(key, trimmed);
    }
  }
  brandRatings.value = ratings;
  brandNotes.value = notes;
}

/** Bumps on every in-place lot update; read it (or getLot) to follow live prices. */
export const rev = signal(0);
/** Bumps only when an in-place update changes a lot's `ends_at` or `status`. */
export const lifecycleRev = signal(0);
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
/** Apply a partial update if it is at least as new as what we have (by `version`). */
export function updateLot(id: number, patch: Partial<Lot>, opts: { force?: boolean } = {}) {
  const cur = lots.peek().get(id);
  if (!cur || (!opts.force && patch.version != null && patch.version < cur.version)) {
    return;
  }
  const next = { ...cur, ...patch };
  if (
    !opts.force &&
    patch.version != null &&
    patch.version === cur.version &&
    next.current_price === cur.current_price &&
    next.bid_count === cur.bid_count &&
    next.next_min_increment === cur.next_min_increment &&
    next.ends_at === cur.ends_at &&
    next.status === cur.status
  ) {
    return;
  }
  lots.peek().set(id, next);
  const lifecycleChanged = next.ends_at !== cur.ends_at || next.status !== cur.status;
  batch(() => {
    rev.value = rev.peek() + 1;
    if (lifecycleChanged) {
      lifecycleRev.value = lifecycleRev.peek() + 1;
    }
  });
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
export function updateManualAttrs(
  next: Map<number, Lot>,
  updates: Iterable<{ id: number; manualAttrs: Attrs | null }>,
) {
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
const metadata = new Map<number, Signal<LotMetadata | undefined>>();
const metadataFor = (id: number) => metadata.getOrInsertComputed(id, () => signal<LotMetadata>());
const metadataRequests = new Map<number, Promise<LotMetadata | null>>();

onAuthChange(() => details.clear());

export const cachedMetadata = (id: number) => metadataFor(id).value;

type DetailFields = Pick<Lot, 'id' | 'brand' | 'model' | 'description' | 'quantity'>;

function mergeFields<Value>(
  cache: Signal<ReadonlyMap<number, Value | null>>,
  incoming: readonly DetailFields[],
  read: (lot: DetailFields) => Value | null | undefined,
  fillOnly: boolean,
) {
  const current = cache.peek();
  let next: Map<number, Value | null> | undefined;
  for (const lot of incoming) {
    const value = read(lot);
    const previous = next ?? current;
    if (
      value !== undefined &&
      !(fillOnly && previous.has(lot.id)) &&
      previous.get(lot.id) !== value
    ) {
      (next ??= new Map(current)).set(lot.id, value);
    }
  }
  if (next) {
    cache.value = next;
  }
}

const cleanField = (value: string | null | undefined) =>
  value === undefined ? undefined : value?.trim() || null;

function mergeDetails(incoming: readonly DetailFields[], fillOnly = false) {
  batch(() => {
    mergeFields(lotBrands, incoming, lot => cleanField(lot.brand), fillOnly);
    mergeFields(lotModels, incoming, lot => cleanField(lot.model), fillOnly);
    mergeFields(lotDescriptions, incoming, lot => cleanField(lot.description), fillOnly);
    mergeFields(lotQuantities, incoming, lot => lot.quantity, fillOnly);
  });
}

export function syncMetadataFromCatalog(incoming: readonly Lot[]) {
  for (const { id, brand, model, description, quantity } of incoming) {
    const saved = metadata.get(id)?.peek();
    if (
      saved &&
      (brand !== undefined ||
        model !== undefined ||
        description !== undefined ||
        quantity !== undefined)
    ) {
      metadataFor(id).value = {
        brand: brand === undefined ? saved.brand : brand,
        model: model === undefined ? saved.model : model,
        description: description === undefined ? saved.description : (description ?? ''),
        quantity: quantity === undefined ? saved.quantity : quantity,
      };
    }
  }
  mergeDetails(incoming);
}

/** Reuse the server's item metadata even after the price cache expires or a bid invalidates it. */
export function loadMetadata(lot: Pick<Lot, 'id'>): Promise<LotMetadata | null> {
  const cached = metadataFor(lot.id);
  const hit = cached.peek();
  if (hit) {
    return Promise.resolve(hit);
  }
  return metadataRequests.getOrInsertComputed(lot.id, id =>
    fetchLotMetadata(id)
      .then(saved => {
        if (saved) {
          batch(() => {
            cached.value = saved;
            mergeDetails([{ id, ...saved }]);
          });
        }
        return cached.peek() ?? null;
      })
      .finally(() => metadataRequests.delete(id)),
  );
}

/** Details from server-cached or newly fetched lot pages; null means the site supplied none. */
export const lotBrands = signal<ReadonlyMap<number, string | null>>(new Map());
export const lotModels = signal<ReadonlyMap<number, string | null>>(new Map());
export const lotDescriptions = signal<ReadonlyMap<number, string | null>>(new Map());
export const lotQuantities = signal<ReadonlyMap<number, number | null>>(new Map());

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
      const { description: cleanedDesc, quantity: parsedQty } = parseLotDescription(d.description);
      const quantity = d.quantity !== undefined ? d.quantity : parsedQty;
      const cached = metadataFor(lot.id);
      details.set(lot.id, { at: Temporal.Now.instant(), data: d });
      batch(() => {
        cached.value ??= {
          description: cleanedDesc ?? d.description,
          quantity,
          brand: d.brand,
          model: d.model,
        };
        mergeDetails(
          [{ id: lot.id, brand: d.brand, model: d.model, description: cleanedDesc, quantity }],
          true,
        );
      });
      const cur = lots.peek().get(lot.id);
      // Detail responses are authoritative for live & account fields even at equal versions,
      // but never overwrite static DB-owned fields (title, category, condition, location, etc.).
      if (cur && d.version >= cur.version) {
        updateLot(
          lot.id,
          {
            version: d.version,
            current_price: d.current_price,
            bid_count: d.bid_count,
            next_min_increment: d.next_min_increment,
            ends_at: d.ends_at,
            status: d.status,
            your_standing: d.your_standing,
            is_watchlisted: d.is_watchlisted,
            has_bid: d.has_bid,
          },
          { force: true },
        );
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
