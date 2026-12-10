// The catalog view's state: sort and filter settings, their option lists and
// defaults, and normalisation of stored views.

import { AttrKey } from '../../shared/attrs';
import { collator } from '../../shared/sortKey';
import { ms } from '../../shared/time';
import { hasBidOn } from './bid';
import type { Row } from './rows';
import { memoizeWeak } from './util';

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

const titleKey = memoizeWeak((lot: Lot) => `${lot.itemType ?? ''}\u0000${lot.title}`);

/** Sort options. Ties always fall back to ending soonest. */
export const SORTS = {
  relevance: { label: 'Best match', compare: (a, b) => b.score - a.score },
  'ending-soonest': { label: 'Ending soonest', compare: () => 0 },
  'newly-listed': { label: 'Newly listed', compare: (a, b) => b.lot.id - a.lot.id },
  'title-asc': {
    label: 'Title A–Z',
    compare: (a, b) => collator.compare(titleKey(a.lot), titleKey(b.lot)),
  },
  'title-desc': {
    label: 'Title Z–A',
    compare: (a, b) => collator.compare(titleKey(b.lot), titleKey(a.lot)),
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
  'past-pct-asc': {
    label: 'Best deal (% of usual)',
    compare: (a, b) =>
      (a.pastPct ?? Infinity) - (b.pastPct ?? Infinity) ||
      b.lot.estimated_retail_price - a.lot.estimated_retail_price,
  },
  'retail-desc': {
    label: 'Retail price: high to low',
    compare: (a, b) => b.lot.estimated_retail_price - a.lot.estimated_retail_price,
  },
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
  attrs: string[]; // attribute keys (e.g. "hose length:50 ft", lowercase)
  conditions: number[];
  // Where I can collect a lot, as one choice: anywhere (neither set), available at my pickup
  // location (there already, or transferable to it), or at one location only.
  locations: string[]; // at most one location name
  reachable: boolean; // available at my pickup location (locations is then empty)
  pickupOnly: boolean; // with a location: only its lots that can't be transferred to my pickup location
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
  newSince: number | '12h' | null; // '12h' = rolling 12h window; number = epoch ms (saved search); not saved with searches
}

/** How long a newly listed lot stays marked as "New" outside a saved search. */
export const NEW_WINDOW = Duration.from({ hours: 12 });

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
  attrs: [],
  conditions: [],
  locations: [],
  reachable: false,
  pickupOnly: false,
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
    attrs: strings(view.attrs)
      .map(s => AttrKey.parse(s))
      .filter(p => p != null)
      .map(p => AttrKey.of(p.name, p.value))
      .toUnique(),
    newSince: typeof view.newSince === 'number' || view.newSince === '12h' ? view.newSince : null,
    retailPctMax:
      typeof view.retailPctMax === 'number' &&
      Number.isFinite(view.retailPctMax) &&
      view.retailPctMax > 0
        ? view.retailPctMax
        : null,
    sort: Object.hasOwn(SORTS, view.sort) ? view.sort : DEFAULT_VIEW.sort,
    ending: Object.hasOwn(ENDING, view.ending) ? view.ending : DEFAULT_VIEW.ending,
    mine: Object.hasOwn(MINE, view.mine) ? view.mine : DEFAULT_VIEW.mine,
    ...pickupChoice(view.reachable, strings(view.locations), view.pickupOnly),
  };
}

/**
 * The single location choice for possibly older views (URLs and saved searches from when several
 * locations and "available at my pickup location" could be combined): reachable wins, one location
 * stays, and several locations mean anywhere.
 */
function pickupChoice(reachable: unknown, locations: string[], pickupOnly: unknown) {
  if (reachable === true) {
    return { reachable: true, locations: [], pickupOnly: false };
  }
  const one = locations.length === 1;
  return {
    reachable: false,
    locations: one ? locations : [],
    pickupOnly: one && pickupOnly === true,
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
    v.attrs.length,
    v.conditions.length,
    v.locations.length,
    v.reachable,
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
