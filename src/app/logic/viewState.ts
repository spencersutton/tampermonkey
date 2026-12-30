// The catalog view's state: sort and filter settings, their option lists and
// defaults, and normalisation of stored views.

import { AttrKey } from '../../shared/attrs';
import { DEFAULT_NEW_HOURS } from '../../shared/constants';
import { collator } from '../../shared/sortKey';
import { ms } from '../../shared/time';
import { hasBidOn } from './bid';
import type { Row } from './rows';

export type Compare = (a: Row, b: Row) => number;

/** Per-page-load random key per lot, so the random order stays put until the page refreshes. */
const randomKeys = new Map<number, number>();
const randomKey = (id: number) => {
  let k = randomKeys.get(id);
  if (k === undefined) {
    k = Math.random();
    randomKeys.set(id, k);
  }
  return k;
};

/** Sort options. Ties always fall back to ending soonest. */
export const SORTS = {
  relevance: { label: 'Best match', compare: (a, b) => b.score - a.score },
  'ending-soonest': { label: 'Ending soonest', compare: () => 0 },
  'newly-listed': { label: 'Newly listed', compare: (a, b) => b.lot.id - a.lot.id },
  'title-asc': {
    label: 'Title A–Z',
    compare: (a, b) => collator.compare(a.lot.title, b.lot.title),
  },
  'title-desc': {
    label: 'Title Z–A',
    compare: (a, b) => collator.compare(b.lot.title, a.lot.title),
  },
  'item-type-asc': { label: 'Item type A–Z', compare: () => 0 },
  'brand-model-asc': { label: 'Brand + model A–Z', compare: () => 0 },
  'total-asc': { label: 'Total cost: low to high', compare: (a, b) => a.total - b.total },
  'total-desc': { label: 'Total cost: high to low', compare: (a, b) => b.total - a.total },
  'retail-pct-asc': {
    label: 'Best deal (% of retail)',
    compare: (a, b) =>
      (a.retailPct ?? Infinity) - (b.retailPct ?? Infinity) ||
      b.lot.estimated_retail_price - a.lot.estimated_retail_price,
  },
  'retail-savings-desc': {
    label: 'Best deal ($ off retail)',
    compare: (a, b) => {
      if (a.retailSavings == null && b.retailSavings == null) {
        return 0;
      }
      if (a.retailSavings == null) {
        return 1;
      }
      if (b.retailSavings == null) {
        return -1;
      }
      return (
        b.retailSavings - a.retailSavings || (a.retailPct ?? Infinity) - (b.retailPct ?? Infinity)
      );
    },
  },
  'retail-desc': {
    label: 'Retail price: high to low',
    compare: (a, b) => b.lot.estimated_retail_price - a.lot.estimated_retail_price,
  },
  'review-desc': { label: 'Review score: high to low', compare: () => 0 },
  random: { label: 'Random', compare: (a, b) => randomKey(a.lot.id) - randomKey(b.lot.id) },
} satisfies Record<string, { label: string; compare: Compare }>;
type SortId = keyof typeof SORTS;

type Window = [start: number, end: number];

/** The next `h` hours. */
function nextHours(h: number) {
  return (now: number): Window => [now, now + ms(Duration.from({ hours: h }))];
}

/** The calendar day `offset` days from today, minus the part already past. */
function day(offset: number) {
  return (now: number): Window => {
    // Temporal handles DST-length days and the local time zone.
    const start = Instant.fromEpochMilliseconds(now)
      .toZonedDateTimeISO(Temporal.Now.timeZoneId())
      .startOfDay()
      .add({ days: offset });
    const end = start.add({ days: 1 });
    return [Math.max(now, start.epochMilliseconds), end.epochMilliseconds];
  };
}

/** "Ending" filter options, with the closing-time window each allows. */
export const ENDING = {
  '': { label: 'Any time', window: null },
  '1h': { label: 'Within 1 hour', window: nextHours(1) },
  '3h': { label: 'Within 3 hours', window: nextHours(3) },
  today: { label: 'Today', window: day(0) },
  tomorrow: { label: 'Tomorrow', window: day(1) },
} satisfies Record<string, { label: string; window: ((now: number) => Window) | null }>;
type EndingId = keyof typeof ENDING;

/** "My lots" filter options. */
export const MINE = {
  '': { label: 'All lots', test: () => true },
  tracked: { label: 'Watchlist & bids', test: lot => lot.is_watchlisted || hasBidOn(lot) },
  bid: { label: 'Lots I bid on', test: hasBidOn },
  leading: { label: 'I’m winning', test: l => Boolean(l.your_standing?.is_leading) },
  outbid: { label: 'I’m outbid', test: l => hasBidOn(l) && !l.your_standing?.is_leading },
  watch: { label: 'Watchlist', test: l => l.is_watchlisted && !hasBidOn(l) },
} satisfies Record<string, { label: string; test: (lot: Lot) => boolean }>;
type MineId = keyof typeof MINE;

export interface ViewState {
  sort: SortId;
  search: string;
  searchRegex: boolean; // the search box holds a case-insensitive regex rather than words
  searchDescriptions: boolean; // also match lot descriptions
  categories: string[];
  types: string[]; // item types (lowercase)
  excludedTypes: string[]; // item types to exclude (lowercase)
  brands: string[]; // brand keys (see brandKey)
  models: string[]; // model keys (see modelKey)
  brandRatings: number[];
  attrs: string[]; // attribute keys (e.g. "hose length:50 ft", lowercase)
  conditions: number[];
  locations: string[];
  transferable: boolean; // only lots the site can transfer to another location
  priceMin: number | null;
  priceMax: number | null;
  totalMax: number | null;
  retailMin: number | null;
  retailPctMax: number | null; // percentage 1..100 (e.g. 25 = <= 25% of retail)
  noBids: boolean; // only lots with 0 bids
  hasPastSales: boolean; // only lots with matching past sold closes
  multiUnit: boolean; // only lots with quantity > 1
  excludeWatchlisted: boolean; // exclude lots on your watchlist
  ending: EndingId;
  mine: MineId;
  newSince: number | 'recent' | null; // 'recent' = rolling new-lot window from settings; number = epoch ms (saved search); not saved with searches
}

const HOUR_MS = ms(Duration.from({ hours: 1 }));

/** Default window for how long a newly listed lot stays marked as "New" outside a saved search. */
export const NEW_WINDOW = Duration.from({ hours: DEFAULT_NEW_HOURS });

/** Rolling "New" cutoff in epoch ms, or null when the configured window is 0 (disabled). */
export function newWindowSince(now: number, hours = DEFAULT_NEW_HOURS): number | null {
  const clean = Number.isFinite(hours) ? Math.max(0, hours) : DEFAULT_NEW_HOURS;
  return clean > 0 ? now - clean * HOUR_MS : null;
}

function normalizeNewSince(value: unknown): ViewState['newSince'] {
  if (typeof value === 'number') {
    return value;
  }
  if (value === 'recent' || value === '12h') {
    return 'recent';
  }
  return null;
}

/** View with no filters, sorted by ending soonest. */
export const DEFAULT_VIEW: ViewState = {
  sort: 'relevance',
  search: '',
  searchRegex: false,
  searchDescriptions: false,
  categories: [],
  types: [],
  excludedTypes: [],
  brands: [],
  models: [],
  brandRatings: [],
  attrs: [],
  conditions: [],
  locations: [],
  transferable: false,
  priceMin: null,
  priceMax: null,
  totalMax: null,
  retailMin: null,
  retailPctMax: null,
  noBids: false,
  hasPastSales: false,
  multiUnit: false,
  excludeWatchlisted: false,
  ending: '',
  mine: '',
  newSince: null,
};

/** Turn a stored (possibly old or invalid) view into a complete ViewState. */
export function normalizeView(v: unknown): ViewState {
  const view = {
    ...DEFAULT_VIEW,
    ...(v && typeof v === 'object' ? (v as Partial<ViewState>) : {}),
  };
  const strings = (a: unknown): string[] =>
    Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : [];
  return {
    ...view,
    types: strings(view.types),
    brands: strings(view.brands),
    models: strings(view.models),
    brandRatings: Array.isArray(view.brandRatings)
      ? view.brandRatings
          .filter(score => Number.isInteger(score) && score >= 0 && score <= 5)
          .toUnique()
      : [],
    attrs: strings(view.attrs)
      .map(s => AttrKey.parse(s))
      .filter(p => p != null)
      .map(p => AttrKey.of(p.name, p.value))
      .toUnique(),
    newSince: normalizeNewSince(view.newSince),
    retailPctMax:
      typeof view.retailPctMax === 'number' &&
      Number.isFinite(view.retailPctMax) &&
      view.retailPctMax > 0
        ? view.retailPctMax
        : null,
    sort: Object.hasOwn(SORTS, view.sort) ? view.sort : DEFAULT_VIEW.sort,
    ending: Object.hasOwn(ENDING, view.ending) ? view.ending : DEFAULT_VIEW.ending,
    mine: Object.hasOwn(MINE, view.mine) ? view.mine : DEFAULT_VIEW.mine,
    locations: strings(view.locations),
    // Older views had "available at my pickup location" (`reachable`) instead.
    transferable: view.transferable || Reflect.get(view, 'reachable') === true,
  };
}

/** Use saved defaults only when the browser has no view of its own. */
export function initialView(stored: unknown): ViewState {
  return normalizeView(stored);
}

/** How many filters the view has turned on (shown on the "Clear" button). */
export const activeFilterCount = (v: ViewState) =>
  [
    v.search.trim(),
    v.categories.length,
    v.types.length,
    v.excludedTypes.length,
    v.brands.length,
    v.models.length,
    v.brandRatings.length,
    v.attrs.length,
    v.conditions.length,
    v.locations.length,
    v.transferable,
    v.priceMin != null || v.priceMax != null,
    v.totalMax != null,
    v.retailMin != null,
    v.retailPctMax != null,
    v.noBids,
    v.hasPastSales,
    v.multiUnit,
    v.excludeWatchlisted,
    v.ending,
    v.mine,
    v.newSince != null,
  ].filter(Boolean).length;

/** The search box's regex in regex mode, or null when it's blank or invalid. */
export function searchRegexOf(v: ViewState): RegExp | null {
  const pattern = v.search.trim();
  if (!v.searchRegex || !pattern) {
    return null;
  }
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}
