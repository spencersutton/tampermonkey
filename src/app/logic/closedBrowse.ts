import type { ClosedBrowseItem, ClosedSort, SoldFilter } from '../../shared/closed';
import { TRANSFER_FEE } from '../../shared/constants';

export const CLOSED_BROWSE_PATH = '/closed';

export const isClosedBrowsePath = (pathname: string): boolean =>
  pathname === '/closed' || pathname === '/closed/';

export const CLOSED_SORTS: Record<ClosedSort, string> = {
  ended_desc: 'Recently closed',
  ended_asc: 'Oldest closed',
  price_asc: 'Price: low to high',
  price_desc: 'Price: high to low',
  retail_desc: 'Highest retail',
  pct_asc: 'Lowest % of retail',
  bids_desc: 'Most bids',
  brand_model_asc: 'Brand + model A–Z',
};

export const CLOSED_DATE_RANGES = [
  { value: '', label: 'All time' },
  { value: '1', label: 'Last 24 hours' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: '365', label: 'Last year' },
] as const;

export type ClosedDateRange = (typeof CLOSED_DATE_RANGES)[number]['value'];

export interface ClosedBrowseFilters {
  q: string;
  searchDescriptions: boolean;
  categories: string[];
  conditions: string[];
  locations: string[];
  brands: string[];
  sold: SoldFilter;
  includeUnconfirmed: boolean;
  priceMin: number | null;
  priceMax: number | null;
  retailMin: number | null;
  retailPctMax: number | null;
  minBids: number | null;
  days: ClosedDateRange;
  sort: ClosedSort;
}

export const DEFAULT_CLOSED_FILTERS: ClosedBrowseFilters = {
  q: '',
  searchDescriptions: false,
  categories: [],
  conditions: [],
  locations: [],
  brands: [],
  sold: 'all',
  includeUnconfirmed: false,
  priceMin: null,
  priceMax: null,
  retailMin: null,
  retailPctMax: null,
  minBids: null,
  days: '',
  sort: 'ended_desc',
};

export interface ClosedBrowseNav {
  filters: ClosedBrowseFilters;
  page: number;
  openId: number | null;
}

export interface ClosedHistoryEntry {
  tlxClosed: true;
  kind: 'lot' | 'search' | 'other';
  openId: number | null;
  scrollY?: number | undefined;
}

export const isClosedHistoryEntry = (s: unknown): s is ClosedHistoryEntry =>
  s !== null && typeof s === 'object' && 'tlxClosed' in s && s.tlxClosed === true;

/** Decide whether a /closed history transition should push or replace, and what entry to store. */
export function nextClosedHistoryAction(
  prev: unknown,
  next: Pick<ClosedBrowseNav, 'openId'>,
  intent: 'init' | 'lot' | 'search' | 'other',
): { mode: 'push' | 'replace'; entry: ClosedHistoryEntry } {
  if (!isClosedHistoryEntry(prev) || intent === 'init') {
    return {
      mode: 'replace',
      entry: { tlxClosed: true, kind: 'other', openId: next.openId },
    };
  }
  if (intent === 'lot') {
    if (prev.openId != null && next.openId != null) {
      // Moving between lots inside the modal: one entry for the whole visit.
      return {
        mode: 'replace',
        entry: { tlxClosed: true, kind: prev.kind, openId: next.openId, scrollY: prev.scrollY },
      };
    }
    if (prev.openId == null && next.openId != null) {
      return {
        mode: 'push',
        entry: { tlxClosed: true, kind: 'lot', openId: next.openId },
      };
    }
    return {
      mode: 'push',
      entry: { tlxClosed: true, kind: 'other', openId: next.openId },
    };
  }
  if (intent === 'search') {
    const entry: ClosedHistoryEntry = { tlxClosed: true, kind: 'search', openId: next.openId };
    if (prev.kind === 'search') {
      return { mode: 'replace', entry: { ...entry, scrollY: prev.scrollY } };
    }
    return { mode: 'push', entry };
  }
  return {
    mode: 'push',
    entry: { tlxClosed: true, kind: 'other', openId: next.openId },
  };
}

const CLOSED_SORT_KEYS: readonly ClosedSort[] = [
  'ended_desc',
  'ended_asc',
  'price_asc',
  'price_desc',
  'retail_desc',
  'pct_asc',
  'bids_desc',
  'brand_model_asc',
];

function parseNumParam(raw: string | null): number | null {
  if (raw === null || raw.trim() === '') {
    return null;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parseIntParam(raw: string | null): number | null {
  const n = parseNumParam(raw);
  return n !== null && Number.isInteger(n) ? n : null;
}

/** A brand as the /closed brand filter has it. */
export const closedBrandKey = (brand: string) => brand.trim().replace(/\s+/g, ' ').toLowerCase();

function uniqueStrings(list: string[]): string[] {
  return [...new Set(list.map(s => s.trim()).filter(Boolean))];
}

/** Parse /closed URL query parameters into browse filters, page, and open modal id. */
export function closedNavFromUrl(search: string): ClosedBrowseNav {
  const q = new URLSearchParams(search);
  const rawSort = q.get('sort') ?? '';
  const sort: ClosedSort = CLOSED_SORT_KEYS.find(k => k === rawSort) ?? DEFAULT_CLOSED_FILTERS.sort;
  const rawDays = q.get('days') ?? '';
  const days: ClosedDateRange = CLOSED_DATE_RANGES.find(r => r.value === rawDays)?.value ?? '';
  const rawSold = q.get('sold') ?? 'all';
  const sold: SoldFilter = rawSold === 'sold' || rawSold === 'unsold' ? rawSold : 'all';
  const rawPage = parseIntParam(q.get('page'));
  const rawLot = parseIntParam(q.get('lot'));
  const rawMinBids = parseIntParam(q.get('minBids'));

  return {
    filters: {
      q: q.get('q') ?? '',
      searchDescriptions: q.get('desc') === '1',
      categories: uniqueStrings(q.getAll('category')),
      conditions: uniqueStrings(q.getAll('condition')),
      locations: uniqueStrings(q.getAll('location')),
      brands: uniqueStrings(q.getAll('brand').map(closedBrandKey)),
      sold,
      includeUnconfirmed: q.get('includeUnconfirmed') === '1',
      priceMin: parseNumParam(q.get('priceMin')),
      priceMax: parseNumParam(q.get('priceMax')),
      retailMin: parseNumParam(q.get('retailMin')),
      retailPctMax: parseNumParam(q.get('retailPctMax')),
      minBids: rawMinBids !== null && rawMinBids >= 0 ? rawMinBids : null,
      days,
      sort,
    },
    page: rawPage !== null && rawPage >= 1 ? rawPage : 1,
    openId: rawLot !== null && rawLot > 0 ? rawLot : null,
  };
}

/** Build URLSearchParams shared by the browser URL and /api/closed-lots requests. */
export function closedFiltersToParams(
  filters: ClosedBrowseFilters,
  page: number,
  extra?: { openId?: number | null; includeFacets?: boolean },
): URLSearchParams {
  const p = new URLSearchParams();
  const put = (k: string, v: Nullable<string | number>, def?: unknown) => {
    if (v != null && v !== '' && v !== def) {
      p.append(k, String(v));
    }
  };
  put('q', filters.q.trim());
  put('desc', filters.searchDescriptions ? 1 : null);
  put('sort', filters.sort, DEFAULT_CLOSED_FILTERS.sort);
  for (const c of filters.categories) {
    put('category', c);
  }
  for (const c of filters.conditions) {
    put('condition', c);
  }
  for (const l of filters.locations) {
    put('location', l);
  }
  for (const b of filters.brands) {
    put('brand', b);
  }
  put('sold', filters.sold, 'all');
  put('includeUnconfirmed', filters.includeUnconfirmed ? 1 : null);
  put('priceMin', filters.priceMin);
  put('priceMax', filters.priceMax);
  put('retailMin', filters.retailMin);
  put('retailPctMax', filters.retailPctMax);
  put('minBids', filters.minBids);
  put('days', filters.days);
  put('page', page, 1);
  if (extra?.openId != null && extra.openId > 0) {
    put('lot', extra.openId);
  }
  if (extra?.includeFacets === false) {
    put('facets', 0);
  }
  return p;
}

/** Encode browse state as a /closed URL. */
export function closedNavToUrl(nav: ClosedBrowseNav, pathname = CLOSED_BROWSE_PATH): string {
  const qs = closedFiltersToParams(nav.filters, nav.page, { openId: nav.openId }).toString();
  return pathname + (qs ? `?${qs}` : '');
}

/** Count active filters (excluding sort and pagination). */
export function activeClosedFilterCount(f: ClosedBrowseFilters): number {
  return (
    (f.q.trim() ? 1 : 0) +
    f.categories.length +
    f.conditions.length +
    f.locations.length +
    f.brands.length +
    (f.sold !== 'all' ? 1 : 0) +
    (f.includeUnconfirmed ? 1 : 0) +
    (f.priceMin != null ? 1 : 0) +
    (f.priceMax != null ? 1 : 0) +
    (f.retailMin != null ? 1 : 0) +
    (f.retailPctMax != null ? 1 : 0) +
    (f.minBids != null ? 1 : 0) +
    (f.days ? 1 : 0)
  );
}

/** Whether a closed lot at `location` would incur a transfer fee to `pickup`. */
export const closedItemTransferFee = (location: string | null, pickup: string): number =>
  location && location !== pickup ? TRANSFER_FEE : 0;

/** Final price as a fraction of retail (e.g. 0.35), or null when retail is missing/zero. */
export function closedRetailPct(price: number | null, retail: number | null): number | null {
  if (price == null || retail == null || retail <= 0) {
    return null;
  }
  return price / retail;
}

export type ClosedItemBadge = 'removed' | 'pending' | null;

/**
 * Classify an unconfirmed closed-lot row as either `'removed'` (404'd or disappeared before its
 * scheduled end time) or `'pending'` (ended and awaiting final-price confirmation).
 */
export function closedItemBadge(
  item: Pick<ClosedBrowseItem, 'finalStatus' | 'endsAt'>,
  nowMs: number,
): ClosedItemBadge {
  if (item.finalStatus === 'final') {
    return null;
  }
  if (item.finalStatus === 'removed' || (item.endsAt != null && item.endsAt > nowMs)) {
    return 'removed';
  }
  return 'pending';
}

const AUCTION_PERIOD_YM = /^(\d{4})-(\d{2})\b/;

/** CDN path for a closed lot's thumbnail: stored path first, else derived from auctionPeriod + id. */
export function closedThumbPath(
  item: Pick<ClosedBrowseItem, 'id' | 'auctionPeriod' | 'thumb'>,
): string | null {
  if (item.thumb) {
    return item.thumb;
  }
  const m = item.auctionPeriod ? AUCTION_PERIOD_YM.exec(item.auctionPeriod) : null;
  return m ? `lots/${m[1]}/${m[2]}/${item.id}/1_thumb.webp` : null;
}

const closedImagePath = (
  item: Pick<ClosedBrowseItem, 'id' | 'auctionPeriod' | 'thumb'>,
  size: 'card' | 'large',
): string | null => closedThumbPath(item)?.replace(/_thumb\.webp$/, `_${size}.webp`) ?? null;

/** CDN path for a closed lot's card-sized hero image (its grid card). */
export const closedCardImagePath = (
  item: Pick<ClosedBrowseItem, 'id' | 'auctionPeriod' | 'thumb'>,
) => closedImagePath(item, 'card');

/** CDN path for a closed lot's large hero image (used as modal fallback when site detail 404s). */
export const closedLargeImagePath = (
  item: Pick<ClosedBrowseItem, 'id' | 'auctionPeriod' | 'thumb'>,
) => closedImagePath(item, 'large');

const TERMS_RE = /(?:type:)?(?:"([^"]+)"|(\S+))/gi;

/** Extract highlighted search terms from a closed-lots query string. */
export function closedSearchTerms(q: string): string[] {
  const out: string[] = [];
  for (const m of q.matchAll(TERMS_RE)) {
    const t = (m[1] ?? m[2] ?? '').trim();
    if (t) {
      out.push(t);
    }
  }
  return out;
}

/** Build a `type:` search query for an item type (quoting multi-word types). */
export const closedTypeQuery = (type: string): string =>
  /\s/.test(type) ? `type:"${type.replace(/["\\]/g, '\\$&')}"` : `type:${type}`;
