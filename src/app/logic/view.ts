import { dequal } from 'dequal';

import { AttrKey, compareAttrValues, extractAttrs, type Attrs } from '../../shared/attrs';
import { DEFAULT_LOT_FEE, preTaxCost, totalCost } from '../../shared/cost';
// Catalog view: filters and sorting applied locally to the cached catalog.
import { buildRegexes, filterMatches } from '../../shared/filters';
import { isLotItemType } from '../../shared/itemtype';
import { type CustomCategory, type HiddenLot } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import { ItemIdentity, type ItemDetails } from '../../shared/names';
import {
  buildVocabulary,
  compileQuery,
  correctQuery,
  prepareDoc,
  type PreparedDoc,
} from '../../shared/search';
import { byCode, collator } from '../../shared/sortKey';
import { ms } from '../../shared/time';
import { hasBidOn } from './bid';
import { pastPrice } from './catalog';
import { groupCategories, groupFacets, type CategoryGroup } from './categories';
import { memoize, memoizeWeak, memoLast } from './util';

/** A lot with everything the grid needs computed once. */
export interface Row {
  lot: Lot;
  category: Lot['category']; // my custom category if one matches the item type, else the site's
  transferFee: number; // fee to get it to my pickup location (0 if already there)
  lotFee: number; // the site's per-lot fee
  pickupOnly: boolean; // at another location and not transferable
  total: number;
  retailPct: number | null;
  pastPct: number | null; // current bid as a share of usual past sold median
  matched: string | null; // regex filter that matched the title
  hidden: boolean;
  others: Row[]; // listings of the same item folded into this card (best condition, then cheapest, first)
  cheaper: Row | null; // the cheapest of `others` in a worse condition that costs less than this lot
  score: number; // search relevance (0 without a search)
}

type Compare = (a: Row, b: Row) => number;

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
  locations: string[];
  reachable: boolean; // only lots available at my pickup location (there already, or transferable)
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

export interface Exclusions {
  words: string[];
  filterTypes?: string[];
  filterOn: boolean;
  removeFiltered: boolean;
  hidden: Record<string, HiddenLot>;
  showHidden: boolean;
  customCategories: CustomCategory[];
  hiddenCategories?: string[];
}

const titleKey = memoizeWeak((lot: Lot) => `${lot.itemType ?? ''}\u0000${lot.title}`);

const attrsCache = new WeakMap<Lot, { description: Nullable<string>; attrs: Attrs }>();

/** Extracted attributes for a lot, using the newest cached description when present. */
function lotAttrs(lot: Lot, details?: ItemDetails): Attrs {
  const description = itemDescription(lot, details);
  const hit = attrsCache.get(lot);
  if (hit && hit.description === description) {
    return hit.attrs;
  }
  const attrs = extractAttrs(lot, description);
  attrsCache.set(lot, { description, attrs });
  return attrs;
}

/**
 * The filter words whose regex matches a lot's title (in filter order), cached by title until the
 * filter words change, so view changes don't re-run every regex on every lot.
 */
const lotMatcher = memoLast((words: string[]) => {
  const compiled = buildRegexes(words);
  const byTitle = memoize((title: string) =>
    compiled.filter(f => filterMatches(f, title)).map(({ word }) => word),
  );
  return (lot: Lot) => byTitle(lot.title);
});

const typeFilterSet = memoLast((types: readonly string[]) =>
  types
    .map(t => t.trim().toLowerCase())
    .filter(Boolean)
    .toSet(),
);

function matchedType(lot: Lot, filterTypes?: string[]): string | null {
  if (!filterTypes?.length || !lot.itemType) {
    return null;
  }
  const key = lot.itemType.trim().toLowerCase();
  return typeFilterSet(filterTypes).has(key) ? lot.itemType : null;
}

/** Prefix that keeps custom category values apart from the site's. */
const CUSTOM_PREFIX = 'custom:';

/** Separator used when formatting a category's ancestor path as a single label. */
export const CATEGORY_PATH_SEP = ' › ';

/** Stable identifier for a custom category (falls back to `name` for legacy entries). */
export const categoryId = (c: Pick<CustomCategory, 'id' | 'name'>) => c.id ?? c.name;

/** Filter value of a custom category (accepts either a category object or an id/name string). */
export const customCategoryValue = (cat: string | Pick<CustomCategory, 'id' | 'name'>) =>
  CUSTOM_PREFIX + (typeof cat === 'string' ? cat : categoryId(cat));

/** Whether a category value is one of my custom categories. */
export const isCustomCategory = (value: string) => value.startsWith(CUSTOM_PREFIX);

/** Full display path for a custom category, e.g. "Tools › Drills › Cordless". */
export function categoryPath(
  cat: CustomCategory,
  cats: readonly CustomCategory[],
  siteLabels?: ReadonlyMap<string, string>,
): string {
  const byValue = new Map(cats.map(c => [customCategoryValue(c), c]));
  const parts = [cat.name.trim()];
  const seen = new Set([customCategoryValue(cat)]);
  let parent = cat.parent;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const p = byValue.get(parent);
    if (p) {
      parts.push(p.name.trim());
      parent = p.parent;
    } else {
      const siteLabel = siteLabels?.get(parent);
      if (siteLabel) {
        parts.push(siteLabel);
      }
      break;
    }
  }
  return parts.toReversed().join(CATEGORY_PATH_SEP);
}

export interface CompiledCategories {
  byType: Map<string, number>; // item type -> original index of the alphabetically first matching category
  byValue: Map<string, CustomCategory>;
}

/** Compare category names in the same order used for display and matching. */
export function compareCategoryNames(a: string, b: string): number {
  const left = a.trim();
  const right = b.trim();
  return collator.compare(left, right) || byCode(left, right);
}

/** Custom categories ready for categoryIndex(). */
export function compileCategories(cats: CustomCategory[]): CompiledCategories {
  const byType = new Map<string, number>();
  const byValue = new Map(cats.map(c => [customCategoryValue(c), c]));
  const ordered = cats
    .map((category, index) => ({ category, index, path: categoryPath(category, cats) }))
    .toSorted((a, b) => compareCategoryNames(a.path, b.path));
  for (const { category: c, index: i } of ordered) {
    for (const t of c.types) {
      byType.getOrInsert(t, i);
    }
  }
  return { byType, byValue };
}

/**
 * Index of the lot's custom category, or -1 for none. The alphabetically first category listing the
 * lot's item type wins.
 */
export function categoryIndex(lot: Lot, { byType }: CompiledCategories): number {
  const t = lot.itemType;
  return t != null ? (byType.get(t) ?? -1) : -1;
}

const compiledCategories = memoLast(compileCategories);

/** Whether category `value` or any of its ancestor categories is in `hidden`. */
export function inHiddenCategory(
  value: string,
  byValue: ReadonlyMap<string, CustomCategory>,
  hidden: ReadonlySet<string>,
): boolean {
  let cur: string | undefined = value;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    if (hidden.has(cur)) {
      return true;
    }
    seen.add(cur);
    cur = isCustomCategory(cur) ? byValue.get(cur)?.parent : undefined;
  }
  return false;
}

/** The lot's category: its custom category (see categoryIndex) if any, else the site's. */
export function categoryOf(
  lot: Lot,
  cats: CustomCategory[],
  siteLabels?: ReadonlyMap<string, string>,
): Lot['category'] {
  const compiled = compiledCategories(cats);
  const c = cats[categoryIndex(lot, compiled)];
  if (!c) {
    return lot.category;
  }
  const labels = siteLabels ?? new Map([[lot.category.value, lot.category.label]]);
  return { value: customCategoryValue(c), label: categoryPath(c, cats, labels) };
}

/**
 * Build the grid row for a lot: pickup/transfer cost, total, % of retail, filter match and hidden
 * state.
 */
export function makeRow(lot: Lot, pickup: string, ex: Exclusions): Row {
  const elsewhere = lot.location.name !== pickup;
  const transferFee = elsewhere && lot.is_transferable ? lot.transfer_fee : 0;
  const lotFee = lot.lot_fee ?? DEFAULT_LOT_FEE;
  let retailPct: number | null = null;
  if (lot.estimated_retail_price) {
    retailPct =
      Math.round(
        (preTaxCost(lot.current_price, transferFee, lotFee) / lot.estimated_retail_price) * 100,
      ) / 100;
  }
  const past = pastPrice(lot);
  const pastPct =
    past && past.median > 0 ? Math.round((lot.current_price / past.median) * 100) / 100 : null;
  let matched: string | null = null;
  if (ex.filterOn) {
    matched = lotMatcher(ex.words)(lot)[0] ?? matchedType(lot, ex.filterTypes);
  }
  return {
    lot,
    category: categoryOf(lot, ex.customCategories),
    transferFee,
    lotFee,
    pickupOnly: elsewhere && !lot.is_transferable,
    total: totalCost(lot.current_price, transferFee, lotFee),
    retailPct,
    pastPct,
    matched,
    hidden: Boolean(ex.hidden[lot.id]),
    others: [],
    cheaper: null,
    score: 0,
  };
}

/** Brand facet key: case and spacing ignored, so "DEWALT" and "DeWalt " are one brand. */
const brandKey = (brand: string) => brand.trim().replace(/\s+/g, ' ').toLowerCase();

/** Quick price ranges for the current bid (both ends inclusive; null = open-ended). */
export const PRICE_BUCKETS: { label: string; min: number | null; max: number | null }[] = [
  { label: 'Under $10', min: null, max: 10 },
  { label: '$10 – $25', min: 10, max: 25 },
  { label: '$25 – $50', min: 25, max: 50 },
  { label: '$50 – $100', min: 50, max: 100 },
  { label: '$100 – $250', min: 100, max: 250 },
  { label: '$250 & up', min: 250, max: null },
];

const inBucket = (price: number, b: (typeof PRICE_BUCKETS)[number]) =>
  (b.min == null || price >= b.min) && (b.max == null || price <= b.max);

/**
 * Facet dimensions whose counts ignore their own selection (so you can pick several). Each
 * attribute group is one: `attr:hose length`, `attr:size`, etc.
 */
type Dim = 'category' | 'condition' | 'location' | 'type' | 'brand' | 'price' | `attr:${string}`;

/** Lot counts per facet value among the results, each ignoring its own facet's filter. */
export interface FacetCounts {
  total: number; // matching lots (ignoring no dimensions)
  category: Map<string, number>;
  condition: Map<number, number>;
  location: Map<string, number>;
  type: Map<string, number>;
  brand: Map<string, number>;
  price: number[]; // per PRICE_BUCKETS entry
  attr: Map<string, Map<string, { label: string; count: number }>>; // group key -> AttrKey -> count
  attrLabels: Map<string, string>; // group key -> display label (e.g. "hose length" -> "Hose length")
  attrLots: Map<string, number>; // group key -> matching lots having this attribute
  attrExtra: Map<string, number>; // group key -> lots failing only this attribute's filter
}

const emptyCounts = (): FacetCounts => ({
  total: 0,
  category: new Map(),
  condition: new Map(),
  location: new Map(),
  type: new Map(),
  brand: new Map(),
  price: PRICE_BUCKETS.map(() => 0),
  attr: new Map(),
  attrLabels: new Map(),
  attrLots: new Map(),
  attrExtra: new Map(),
});

const bump = <K>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1);

function itemIdentity(item: ItemIdentity & { id: number }, details?: ItemDetails): ItemIdentity {
  return {
    title: item.title,
    brand: details?.brands.has(item.id) ? details.brands.get(item.id) : item.brand,
    model: details?.models.has(item.id) ? details.models.get(item.id) : item.model,
  };
}

/** The lot's brand, from the newest detail cache when there is one. */
function brandOf(lot: Lot, details?: ItemDetails): string | null {
  const brand = itemIdentity(lot, details).brand?.trim();
  return brand || null;
}

function tallyAttrGroup(counts: FacetCounts, groupKey: string, label: string, values: string[]) {
  counts.attrLabels.set(groupKey, label);
  bump(counts.attrLots, groupKey);
  const group = counts.attr.getOrInsertComputed(groupKey, () => new Map());
  for (const val of values) {
    const key = AttrKey.of(label, val);
    const cur = group.get(key);
    if (cur) {
      cur.count++;
    } else {
      group.set(key, { label: val, count: 1 });
    }
  }
}

function tallyRow(counts: FacetCounts, row: Row, only: Dim | null, details?: ItemDetails) {
  const { lot } = row;
  if (only == null) {
    counts.total++;
  }
  if (only == null || only === 'category') {
    bump(counts.category, row.category.value);
  }
  if (only == null || only === 'condition') {
    bump(counts.condition, lot.condition.value);
  }
  if (only == null || only === 'location') {
    bump(counts.location, lot.location.name);
  }
  if ((only == null || only === 'type') && lot.itemType) {
    bump(counts.type, lot.itemType);
  }
  if (only == null || only === 'brand') {
    const brand = brandOf(lot, details);
    if (brand) {
      bump(counts.brand, brandKey(brand));
    }
  }
  if (only == null || only === 'price') {
    PRICE_BUCKETS.forEach((b, i) => {
      if (inBucket(lot.current_price, b)) {
        counts.price[i]!++;
      }
    });
  }
  if (only == null) {
    for (const [label, values] of Object.entries(lotAttrs(lot, details))) {
      tallyAttrGroup(counts, label.toLowerCase(), label, values);
    }
  } else if (only.startsWith('attr:')) {
    const target = only.slice(5);
    bump(counts.attrExtra, target);
    for (const [label, values] of Object.entries(lotAttrs(lot, details))) {
      if (label.toLowerCase() === target) {
        tallyAttrGroup(counts, target, label, values);
      }
    }
  }
}

export interface ExcludedMatches {
  total: number; // unique excluded (filtered/hidden) lots matching the current filters
  filtered: number; // of those, how many matched a filter rule (regex or item type)
  hidden: number; // of those, how many were manually hidden
}

export interface ViewResult {
  rows: Row[]; // after all filters, sorted
  open: number; // lots still open
  removed: number; // open lots dropped by hide / remove-filtered
  excludedMatches: ExcludedMatches;
  filteredOut: number; // open lots dropped by the view's own filters
  matchCounts: Map<string, number>; // open lots each regex filter matches
  typeMatchCounts: Map<string, number>; // open lots each item type filter matches
  combined: number; // listings folded into another card as duplicates
  groups: Map<number, Row[]>; // lot id -> every listing in its group (cheapest first)
  facetCounts: FacetCounts;
  correctedSearch: string | null; // the search actually run when the typed one matched nothing
}

/** Filter, combine and sort the catalog for the grid, with counts for the status line and sidebar. */
export function computeView(
  lots: Iterable<Lot>,
  view: ViewState,
  pickup: string,
  ex: Exclusions,
  now: number,
  details?: ItemDetails,
  filteredOnly = false,
  filteredPattern: string | null = null,
  includeExcluded = false,
): ViewResult {
  const matchCounts = new Map(ex.words.map(w => [w, 0]));
  const filterTypes = ex.filterTypes ?? [];
  const typeMatchCounts = new Map(filterTypes.map(t => [t, 0]));
  const typeKeyMap = new Map(filterTypes.map(t => [t.trim().toLowerCase(), t]));
  const lotMatches = lotMatcher(ex.words);
  const rowRules = filteredOnly ? { ...ex, filterOn: true } : ex;
  const hasSearch = Boolean(view.search.trim());
  const hasFilters = activeFilterCount(view) > 0;
  const showExcluded = includeExcluded && hasFilters && !filteredOnly && !view.mine;
  const isHiddenExcluded = (row: Row) => row.hidden && !ex.showHidden;
  const isFilteredExcluded = (row: Row) => Boolean(row.matched) && ex.removeFiltered;
  const isExcluded = (row: Row) =>
    !filteredOnly && !view.mine && (isHiddenExcluded(row) || isFilteredExcluded(row));

  // Rows that the hide / regex rules leave in, before the view's own filters.
  const candidates: Row[] = [];
  const excludedRows: Row[] = [];
  let open = 0;
  let removed = 0;
  for (const lot of lots) {
    if (endsAtMs(lot) <= now) {
      continue;
    }
    open++;
    const matches = lotMatches(lot);
    for (const word of matches) {
      matchCounts.set(word, matchCounts.get(word)! + 1);
    }
    const typeKey = lot.itemType?.trim().toLowerCase();
    const matchedFilterType = typeKey ? typeKeyMap.get(typeKey) : undefined;
    if (matchedFilterType !== undefined) {
      typeMatchCounts.set(matchedFilterType, typeMatchCounts.get(matchedFilterType)! + 1);
    }
    const row = makeRow(lot, pickup, rowRules);
    if (filteredOnly && !row.matched) {
      continue;
    }
    if (filteredOnly && filteredPattern != null) {
      if (!matches.includes(filteredPattern)) {
        continue;
      }
      row.matched = filteredPattern;
    }
    // My lots views show every lot of mine, hidden or regex-filtered included.
    if (isExcluded(row)) {
      if (showExcluded) {
        candidates.push(row);
      } else {
        removed++;
        if (hasFilters) {
          excludedRows.push(row);
        }
      }
    } else {
      candidates.push(row);
    }
  }

  const hiddenCats = filteredOnly ? undefined : ex.hiddenCategories;
  const run = (v: ViewState) => {
    const p = makePredicates(v, now, details, hiddenCats, ex.customCategories);
    const counts = emptyCounts();
    const rows: Row[] = [];
    let excludedTotal = 0;
    let excludedFiltered = 0;
    let excludedHidden = 0;
    for (const row of candidates) {
      const score = p.search(row.lot);
      if (score == null || !p.base(row)) {
        continue;
      }
      let failed: Dim | null = null;
      let nFailed = 0;
      for (const [dim, test] of p.dims) {
        if (!test(row)) {
          failed = dim;
          if (++nFailed > 1) {
            break;
          }
        }
      }
      if (nFailed === 0) {
        rows.push({ ...row, score });
        tallyRow(counts, row, null, details);
        if (showExcluded && isExcluded(row)) {
          excludedTotal++;
          if (isFilteredExcluded(row)) {
            excludedFiltered++;
          }
          if (isHiddenExcluded(row)) {
            excludedHidden++;
          }
        }
      } else if (nFailed === 1) {
        tallyRow(counts, row, failed, details);
      }
    }
    if (!showExcluded && excludedRows.length) {
      for (const row of excludedRows) {
        if (p.search(row.lot) != null && p.base(row) && p.dims.every(([, test]) => test(row))) {
          excludedTotal++;
          if (isFilteredExcluded(row)) {
            excludedFiltered++;
          }
          if (isHiddenExcluded(row)) {
            excludedHidden++;
          }
        }
      }
    }
    return {
      rows,
      counts,
      excludedMatches: { total: excludedTotal, filtered: excludedFiltered, hidden: excludedHidden },
    };
  };

  let correctedSearch: string | null = null;
  let { rows, counts, excludedMatches } = run(view);
  if (
    !rows.length &&
    !excludedMatches.total &&
    !view.searchRegex &&
    hasSearch &&
    candidates.length
  ) {
    const docs = candidates.map(r => docOf(r.lot, details));
    const searchOpts = { includeDescription: view.searchDescriptions };
    const fixed = correctQuery(view.search, docs, buildVocabulary(docs, searchOpts), searchOpts);
    if (fixed) {
      const retry = run({ ...view, search: fixed });
      if (retry.rows.length) {
        ({ rows, counts, excludedMatches } = retry);
        correctedSearch = fixed;
      }
    }
  }

  const { cards, groups } = combineDuplicates(rows);

  let compare: Compare;
  if (view.sort === 'brand-model-asc' || view.sort === 'item-type-asc') {
    const tidy = (s: Nullable<string>) => (s ?? '').trim().replace(/\s+/g, ' ');
    const compareOpt = (a: string, b: string) => +!a - +!b || collator.compare(a, b);
    if (view.sort === 'brand-model-asc') {
      const sortIdentity = (lot: Lot) => {
        const { brand, model } = itemIdentity(lot, details);
        return tidy(brand) && tidy(model) ? [tidy(brand), tidy(model)] : [lot.title, ''];
      };

      compare = (a, b) => {
        const left = sortIdentity(a.lot);
        const right = sortIdentity(b.lot);
        return collator.compare(left[0]!, right[0]!) || collator.compare(left[1]!, right[1]!);
      };
    } else {
      const sortItemType = (lot: Lot) => {
        const { brand, model } = itemIdentity(lot, details);
        return [tidy(lot.itemType), tidy(brand), tidy(model)] as const;
      };

      compare = (a, b) => {
        const left = sortItemType(a.lot);
        const right = sortItemType(b.lot);
        return (
          compareOpt(left[0], right[0]) ||
          compareOpt(left[1], right[1]) ||
          compareOpt(left[2], right[2])
        );
      };
    }
  } else {
    compare = SORTS[view.sort].compare;
  }

  cards.sort((a, b) => compare(a, b) || endsAtMs(a.lot) - endsAtMs(b.lot) || a.lot.id - b.lot.id);
  return {
    rows: cards,
    open,
    removed,
    excludedMatches,
    filteredOut: candidates.length - rows.length,
    matchCounts,
    typeMatchCounts,
    combined: rows.length - cards.length,
    groups,
    facetCounts: counts,
    correctedSearch,
  };
}

/**
 * Cheapest total cost first (so a transfer fee counts against a lot at another location); ties go
 * to the one ending soonest. Lots you can't get to your pickup location come last.
 */
const byCost = (a: Row, b: Row) =>
  +a.pickupOnly - +b.pickupOnly ||
  a.total - b.total ||
  endsAtMs(a.lot) - endsAtMs(b.lot) ||
  a.lot.id - b.lot.id;

const CONDITION_RANK: Record<string, number> = { new: 0, 'like new': 1, used: 2, 'as-is': 3 };

/** How good a lot's condition is: New 0, Like New 1, Used 2, As-is 3; unknown ones last. */
function conditionRank(lot: Lot): number {
  return CONDITION_RANK[lot.condition.display_name.trim().toLowerCase()] ?? 4;
}

/**
 * Best condition first, then cheapest (see byCost). Lots you can't get to your pickup location
 * still come last.
 */
const byConditionThenCost = (a: Row, b: Row) =>
  +a.pickupOnly - +b.pickupOnly || conditionRank(a.lot) - conditionRank(b.lot) || byCost(a, b);

/**
 * Fold the shown lots the server grouped as the same item (at any location; any condition when the
 * brand and model match) into one card showing the best condition, cheapest by total cost within it
 * (ties: ending soonest). The card notes the cheapest listing in a worse condition that costs less.
 * Lots you've bid on, hidden lots, regex-filtered lots and "[x] lot" item types keep their own
 * card. The card keeps the best search score in its group.
 */
function combineDuplicates(rows: Row[]): { cards: Row[]; groups: Map<number, Row[]> } {
  const ownCard = (row: Row) =>
    hasBidOn(row.lot) || row.hidden || Boolean(row.matched) || isLotItemType(row.lot.itemType);
  const cards = rows.filter(ownCard);
  const groups = new Map<number, Row[]>();
  const candidates = rows.filter(row => !ownCard(row));
  const buckets = Map.groupBy(candidates, ({ lot }) => lot.groupId ?? lot.id);
  for (const bucket of buckets.values()) {
    if (bucket.length === 1) {
      cards.push(bucket[0]!);
      continue;
    }
    bucket.sort(byConditionThenCost);
    const lead = bucket[0]!;
    const others = bucket.slice(1);
    const score = Math.max(...bucket.map(r => r.score));
    const cheaper =
      others
        .filter(
          r =>
            conditionRank(r.lot) > conditionRank(lead.lot) &&
            r.total < lead.total &&
            (lead.pickupOnly || !r.pickupOnly),
        )
        .toSorted(byCost)[0] ?? null;
    cards.push({ ...lead, others, cheaper, score });
    bucket.forEach(r => groups.set(r.lot.id, bucket));
  }
  return { cards, groups };
}

/** Maximum cards shown per multi-lot group before requiring an explicit expand click. */
export const GROUP_PREVIEW_LIMIT = 3;

export type GroupExpandState = 'collapsed' | 'expanded';

/** Visual and interaction metadata for a card that belongs to a multi-lot group. */
export interface CardGroupInfo {
  id: number;
  index: number;
  total: number;
  visible: number;
  hidden: number;
  collapsed: boolean;
  alt: boolean;
  hiddenRows: Row[];
}

/** One rendered card in the catalog grid, with optional multi-lot group metadata. */
export interface GridCard {
  row: Row;
  group: CardGroupInfo | null;
}

/**
 * Unfold sorted group-lead rows into contiguous grid cards, keeping siblings adjacent in their
 * lead's sorted slot. Small groups (up to GROUP_PREVIEW_LIMIT) show all lots by default; larger
 * groups preview the first GROUP_PREVIEW_LIMIT unless expanded. Consecutive unfolded groups
 * alternate `alt` so their boundary stays visually clear.
 */
export function flattenGridCards(
  rows: readonly Row[],
  overrides: ReadonlyMap<number, GroupExpandState>,
  defaultCollapsed = false,
): GridCard[] {
  const cards: GridCard[] = [];
  let alt = false;
  let prevUnfolded = false;
  for (const lead of rows) {
    if (lead.others.length === 0) {
      prevUnfolded = false;
      cards.push({ row: lead, group: null });
      continue;
    }
    const all = [lead, ...lead.others];
    const id = lead.lot.groupId ?? lead.lot.id;
    const state = overrides.get(id);
    let visible: number;
    if (state === 'collapsed') {
      visible = 1;
    } else if (state === 'expanded') {
      visible = all.length;
    } else if (defaultCollapsed) {
      visible = 1;
    } else {
      visible = Math.min(all.length, GROUP_PREVIEW_LIMIT);
    }
    const collapsed = visible === 1;
    const hidden = all.length - visible;
    const hiddenRows = all.slice(visible);
    if (collapsed) {
      prevUnfolded = false;
    } else {
      alt = prevUnfolded ? !alt : false;
      prevUnfolded = true;
    }
    for (let i = 0; i < visible; i++) {
      cards.push({
        row: all[i]!,
        group: {
          id,
          index: i,
          total: all.length,
          visible,
          hidden,
          collapsed,
          alt,
          hiddenRows,
        },
      });
    }
  }
  return cards;
}

/** Slice flattened grid cards for pagination without splitting an unfolded group across pages. */
export function sliceGridCards(cards: readonly GridCard[], limit: number): GridCard[] {
  if (cards.length <= limit) {
    return cards.slice();
  }
  let end = limit;
  while (
    end < cards.length &&
    cards[end]!.group != null &&
    cards[end - 1]!.group?.id === cards[end]!.group!.id
  ) {
    end++;
  }
  return cards.slice(0, end);
}

/** Predicate for "value is one of the selected", where selecting nothing allows everything. */
function oneOf<T>(selected: T[]): (value: T) => boolean {
  const set = selected.toSet();
  return value => !set.size || set.has(value);
}

/** Whether the lot was first seen strictly after the given instant. */
export function firstSeenAfter(lot: Lot, since: number): boolean {
  return (lot.firstSeenAt ?? 0) > since;
}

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

/** Prepared search text per lot, reused until the lot or its cached details change. */
const docCache = new WeakMap<
  Lot,
  {
    brand: Nullable<string>;
    model: Nullable<string>;
    description: Nullable<string>;
    doc: PreparedDoc;
  }
>();

/** A lot's description, preferring the newest client detail cache when present. */
function itemDescription(
  item: { id: number; description?: Nullable<string> },
  details?: ItemDetails,
): Nullable<string> {
  return details?.descriptions?.has(item.id) ? details.descriptions.get(item.id) : item.description;
}

/** A lot's searchable fields, with brand, model and description from the newest detail cache. */
function docOf(lot: Lot, details?: ItemDetails): PreparedDoc {
  const { brand, model } = itemIdentity(lot, details);
  const description = itemDescription(lot, details);
  const hit = docCache.get(lot);
  if (hit && hit.brand === brand && hit.model === model && hit.description === description) {
    return hit.doc;
  }
  const doc = prepareDoc({
    title: lot.title,
    lotNumber: lot.lot_number,
    brand,
    model,
    itemType: lot.itemType,
    description,
  });
  docCache.set(lot, { brand, model, description, doc });
  return doc;
}

/**
 * The view's search as a scorer: a relevance score for a matching lot (0 with no search), or null
 * when it doesn't match.
 */
export function makeSearch(
  v: Pick<ViewState, 'search' | 'searchRegex'> & { searchDescriptions?: boolean },
  details?: ItemDetails,
): (lot: Lot) => number | null {
  const includeDescription = Boolean(v.searchDescriptions);
  if (v.searchRegex) {
    if (!v.search.trim()) {
      return () => 0;
    }
    // An invalid regex matches nothing, so the mistake is obvious.
    let re: RegExp = /$^/;
    try {
      re = new RegExp(v.search.trim(), 'i');
    } catch {
      // keep the never-matching pattern
    }
    return lot => {
      const { brand, model } = itemIdentity(lot, details);
      const description = includeDescription ? itemDescription(lot, details) : null;
      const hay = [`${lot.title} ${lot.lot_number}`, brand, model, lot.itemType, description]
        .filter(Boolean)
        .join(' ');
      return re.test(hay) ? 1 : null;
    };
  }
  const query = compileQuery(v.search, { includeDescription });
  if (query.empty) {
    return () => 0;
  }
  return lot => query.score(docOf(lot, details));
}

interface Predicates {
  search: (lot: Lot) => number | null;
  base: (row: Row) => boolean; // every filter that isn't a facet
  dims: [Dim, (row: Row) => boolean][]; // facet filters that are on
}

/** The view's filters split into search, plain filters and facet filters. */
function makePredicates(
  v: ViewState,
  now: number,
  details?: ItemDetails,
  hiddenCategories?: string[],
  customCategories?: CustomCategory[],
): Predicates {
  const win = ENDING[v.ending].window?.(now);
  const newSince = v.newSince === '12h' ? now - ms(NEW_WINDOW) : v.newSince;
  const mine: (lot: Lot) => boolean = MINE[v.mine].test;
  const excludedTypes = v.excludedTypes.toSet();
  const dims: Predicates['dims'] = [];
  if (v.categories.length) {
    const category = oneOf(v.categories);
    dims.push(['category', r => category(r.category.value)]);
  } else if (!v.mine && hiddenCategories?.length) {
    const hiddenSet = hiddenCategories.toSet();
    const { byValue } = compiledCategories(customCategories ?? []);
    dims.push(['category', r => !inHiddenCategory(r.category.value, byValue, hiddenSet)]);
  }
  if (v.conditions.length) {
    const condition = oneOf(v.conditions);
    dims.push(['condition', r => condition(r.lot.condition.value)]);
  }
  if (v.locations.length) {
    const location = oneOf(v.locations);
    dims.push(['location', r => location(r.lot.location.name)]);
  }
  if (v.types.length) {
    const types = v.types.toSet();
    dims.push(['type', r => r.lot.itemType != null && types.has(r.lot.itemType)]);
  }
  if (v.brands.length) {
    const brands = v.brands.toSet();
    dims.push([
      'brand',
      r => {
        const b = brandOf(r.lot, details);
        return b != null && brands.has(brandKey(b));
      },
    ]);
  }
  if (v.priceMin != null || v.priceMax != null) {
    dims.push([
      'price',
      r =>
        (v.priceMin == null || r.lot.current_price >= v.priceMin) &&
        (v.priceMax == null || r.lot.current_price <= v.priceMax),
    ]);
  }
  if (v.attrs.length) {
    const byGroup = new Map<string, Set<string>>();
    for (const key of v.attrs) {
      const parsed = AttrKey.parse(key);
      if (parsed) {
        byGroup.getOrInsertComputed(parsed.name, () => new Set()).add(key);
      }
    }
    for (const [groupKey, wanted] of byGroup) {
      const wantNone = wanted.has(AttrKey.none(groupKey));
      dims.push([
        `attr:${groupKey}`,
        r => {
          for (const [label, values] of Object.entries(lotAttrs(r.lot, details))) {
            if (label.toLowerCase() === groupKey) {
              return values.some(val => wanted.has(AttrKey.of(label, val)));
            }
          }
          return wantNone;
        },
      ]);
    }
  }
  return {
    search: makeSearch(v, details),
    dims,
    base: ({ lot, total, pickupOnly, retailPct, pastPct }) => {
      const qty = details?.quantities?.has(lot.id) ? details.quantities.get(lot.id) : lot.quantity;
      return (
        (!excludedTypes.size || lot.itemType == null || !excludedTypes.has(lot.itemType)) &&
        (newSince == null || firstSeenAfter(lot, newSince)) &&
        !(v.reachable && pickupOnly) &&
        (v.totalMax == null || total <= v.totalMax) &&
        (v.retailMin == null || lot.estimated_retail_price >= v.retailMin) &&
        (v.retailPctMax == null || (retailPct != null && retailPct <= v.retailPctMax / 100)) &&
        (!v.noBids || lot.bid_count === 0) &&
        (!v.hasPastSales || pastPct != null) &&
        (!v.multiUnit || (qty != null && qty > 1)) &&
        (!v.excludeWatchlisted || !lot.is_watchlisted) &&
        (!win || (endsAtMs(lot) >= win[0] && endsAtMs(lot) < win[1])) &&
        mine(lot)
      );
    },
  };
}

/** Predicate for the view's own filters (not hide / regex exclusions). */
export function makeMatcher(
  v: ViewState,
  now: number,
  details?: ItemDetails,
  hiddenCategories?: string[],
  customCategories?: CustomCategory[],
): (row: Row) => boolean {
  const p = makePredicates(v, now, details, hiddenCategories, customCategories);
  return row => p.search(row.lot) != null && p.base(row) && p.dims.every(([, test]) => test(row));
}

export interface Facet<T> {
  value: T;
  label: string;
  count: number;
  parent?: string;
}

export interface AttrFacetGroup {
  key: string; // lowercase attribute name, e.g. "hose length"
  label: string; // display name, e.g. "Hose length"
  facets: Facet<string>[]; // value is AttrKey ("hose length:50 ft"), label is "50 ft"
}

export interface Facets {
  categories: Facet<string>[];
  siteCategories: Facet<string>[];
  conditions: Facet<number>[];
  locations: Facet<string>[];
  types: Facet<string>[]; // item types, most lots first
  brands: Facet<string>[]; // by brandKey, labelled with the most common spelling; most lots first
  attrs: AttrFacetGroup[]; // contextual item attributes relevant to the current results
  prices: Facet<number>[]; // index into PRICE_BUCKETS
}

/** Distinct values with how often each occurs (the first label seen wins). */
function tally<T>(items: ({ value: T; label: string } | null)[]): Facet<T>[] {
  const groups = Map.groupBy(
    items.filter(i => i != null),
    i => i.value,
  );
  return Array.from(groups.values(), g => ({
    value: g[0]!.value,
    label: g[0]!.label,
    count: g.length,
  }));
}

const byCountThenLabel = <T>(a: Facet<T>, b: Facet<T>) =>
  b.count - a.count || collator.compare(a.label, b.label);

/** Values grouped by key, each labelled with its most common spelling, most lots first. */
function tallySpellings(values: string[], keyOf: (v: string) => string): Facet<string>[] {
  const spellings = new Map<string, Map<string, number>>();
  for (const v of values) {
    bump(
      spellings.getOrInsertComputed(keyOf(v), () => new Map()),
      v,
    );
  }
  return Array.from(spellings, ([value, m]) => {
    const [label] = m.entries().reduce((best, cur) => (cur[1] > best[1] ? cur : best));
    return { value, label, count: m.values().sum() };
  }).toSorted(byCountThenLabel);
}

/** Brands among lots, labelled with each brand's most common spelling. */
function tallyBrands(brands: (string | null)[]): Facet<string>[] {
  return tallySpellings(
    brands.filter((b): b is string => Boolean(b)).map(b => b.trim().replace(/\s+/g, ' ')),
    brandKey,
  );
}

/**
 * Categories (custom ones included), conditions, locations, item types, brands and price ranges
 * among open lots, with counts, for the filter lists.
 */
export function computeFacets(
  lots: Iterable<Lot>,
  now: number,
  customCategories: CustomCategory[] = [],
  details?: ItemDetails,
): Facets {
  const open = Array.from(lots).filter(l => endsAtMs(l) > now);
  const byValue = new Map(customCategories.map(c => [customCategoryValue(c), c]));
  const categories = tally(
    open.map(l => {
      const cat = categoryOf(l, customCategories);
      const custom = byValue.get(cat.value);
      return custom ? { value: cat.value, label: custom.name } : cat;
    }),
  ).map(f => {
    const custom = byValue.get(f.value);
    return custom?.parent ? { ...f, parent: custom.parent } : f;
  });
  // Keep custom parents visible when all their open lots moved into descendants.
  const present = new Set(categories.map(f => f.value));
  for (const f of categories.slice()) {
    let parent = byValue.get(f.value)?.parent;
    const seen = new Set([f.value]);
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      const ancestor = byValue.get(parent);
      if (!ancestor) {
        break;
      }
      if (!present.has(parent)) {
        present.add(parent);
        categories.push({
          value: parent,
          label: ancestor.name,
          count: 0,
          ...(ancestor.parent ? { parent: ancestor.parent } : {}),
        });
      }
      parent = ancestor.parent;
    }
  }
  return {
    categories: categories.toSorted((a, b) => a.label.localeCompare(b.label)),
    siteCategories: tally(open.map(l => l.category)),
    conditions: tally(
      open.map(l => ({ value: l.condition.value, label: l.condition.display_name })),
    ).sortBy(c => c.value),
    locations: tally(open.map(l => ({ value: l.location.name, label: l.location.name })))
      .sortBy(l => l.count)
      .toReversed(),
    types: tally(
      open.map(l => (l.itemType ? { value: l.itemType, label: l.itemType } : null)),
    ).toSorted(byCountThenLabel),
    brands: tallyBrands(open.map(l => brandOf(l, details))),
    attrs: [],
    prices: PRICE_BUCKETS.map((b, i) => ({
      value: i,
      label: b.label,
      count: open.filter(l => inBucket(l.current_price, b)).length,
    })),
  };
}

/** Attribute groups present among `lots`, sorted by lot count descending then label. */
export function attrGroupsFromLots(
  lots: readonly Lot[],
  descriptions?: ReadonlyMap<number, string | null>,
): { key: string; label: string; count: number }[] {
  const details: ItemDetails | undefined = descriptions
    ? { brands: new Map(), models: new Map(), descriptions }
    : undefined;
  const counts = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const lot of lots) {
    const seen = new Set<string>();
    for (const [label] of Object.entries(lotAttrs(lot, details))) {
      const key = label.toLowerCase();
      if (!key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      if (!labels.has(key)) {
        labels.set(key, label);
      }
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([key, count]) => ({
      key,
      label: labels.get(key) ?? key.replace(/\b[a-z]/g, c => c.toUpperCase()),
      count,
    }))
    .toSorted((a, b) => b.count - a.count || collator.compare(a.label, b.label));
}

/**
 * Canonical lowercase attribute group keys pinned for the currently selected categories.
 *
 * When a parent category is selected (so `selected` includes it and its descendants), only the
 * top-level selected categories and their ancestors contribute pinned attributes — descendant-only
 * pins don't leak upward, while parent pins are inherited downward when a subcategory is selected.
 */
export function pinnedAttrsForCategories(
  selected: readonly string[],
  customCategories: readonly CustomCategory[],
): string[] {
  if (!selected.length || !customCategories.length) {
    return [];
  }
  const byValue = new Map(customCategories.map(c => [customCategoryValue(c), c]));
  const selectedSet = new Set(selected);
  const pinned = new Set<string>();
  for (const val of selected) {
    const parent = isCustomCategory(val) ? byValue.get(val)?.parent : undefined;
    if (parent && selectedSet.has(parent)) {
      continue;
    }
    let cur: string | undefined = val;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const cat: CustomCategory | undefined = isCustomCategory(cur) ? byValue.get(cur) : undefined;
      if (cat?.pinnedAttrs) {
        for (const attr of cat.pinnedAttrs) {
          const clean = attr.trim().toLowerCase();
          if (clean) {
            pinned.add(clean);
          }
        }
      }
      cur = cat?.parent;
    }
  }
  return [...pinned];
}

/**
 * The filter lists with counts from the current results (each facet ignoring its own selection),
 * like a shop's sidebar. Every category, condition and location stays listed; item types and brands
 * list only those with results, plus any selected.
 */
export function contextualFacets(
  all: Facets,
  counts: FacetCounts,
  view: ViewState,
  pinnedAttrs: readonly string[] = [],
): Facets {
  const recount = <T>(facets: Facet<T>[], m: Map<T, number>) =>
    facets.map(f => ({ ...f, count: m.get(f.value) ?? 0 }));
  const present = (facets: Facet<string>[], m: Map<string, number>, selected: string[]) => {
    const known = new Map(facets.map(f => [f.value, f.label]));
    const values = [...m.keys(), ...selected].toSet();
    return Array.from(values, value => ({
      value,
      label: known.get(value) ?? value,
      count: m.get(value) ?? 0,
    })).toSorted(byCountThenLabel);
  };

  // Show contextual attribute facets only when narrowed (search, category, type, brand, or an
  // active attribute) and when an attribute covers >= 25% of matching lots with >= 2 values,
  // unless the attribute is actively selected or pinned by the user.
  const selectedByGroup = new Map<string, string[]>();
  for (const key of view.attrs) {
    const parsed = AttrKey.parse(key);
    if (parsed) {
      selectedByGroup.getOrInsertComputed(parsed.name, () => []).push(key);
    }
  }
  const pinnedSet = pinnedAttrs
    .map(k => k.trim().toLowerCase())
    .filter(Boolean)
    .toSet();
  const narrowed = Boolean(
    view.search.trim() ||
    view.categories.length ||
    view.types.length ||
    view.brands.length ||
    view.attrs.length,
  );
  const groupKeys = [...counts.attr.keys(), ...selectedByGroup.keys(), ...pinnedSet].toSet();
  const attrGroups: (AttrFacetGroup & { selected: boolean; pinned: boolean; coverage: number })[] =
    [];
  for (const groupKey of groupKeys) {
    const selected = selectedByGroup.get(groupKey) ?? [];
    const pinned = pinnedSet.has(groupKey);
    const valueMap = counts.attr.get(groupKey);
    const lotCount = counts.attrLots.get(groupKey) ?? 0;
    const distinct = valueMap ? valueMap.size : 0;
    const relevant =
      narrowed &&
      lotCount >= 2 &&
      counts.total > 0 &&
      lotCount / counts.total >= 0.25 &&
      distinct >= 2;
    if (!selected.length && !pinned && !relevant) {
      continue;
    }
    const label =
      counts.attrLabels.get(groupKey) ?? groupKey.replace(/\b[a-z]/g, c => c.toUpperCase());
    const noneKey = AttrKey.none(groupKey);
    const noneSelected = selected.includes(noneKey);
    const regularSelected = selected.filter(k => k !== noneKey);
    const keys = [...(valueMap?.keys() ?? []), ...regularSelected].toSet();
    const facets = Array.from(keys, key => {
      const entry = valueMap?.get(key);
      return {
        value: key,
        label: entry?.label ?? AttrKey.parse(key)?.value ?? key,
        count: entry?.count ?? 0,
      };
    }).toSorted((a, b) => compareAttrValues(a.label, b.label));
    const groupTotal = counts.total + (counts.attrExtra.get(groupKey) ?? 0);
    const noneCount = Math.max(0, groupTotal - lotCount);
    if (noneCount > 0 || noneSelected) {
      facets.push({ value: noneKey, label: 'None', count: noneCount });
    }
    attrGroups.push({
      key: groupKey,
      label,
      facets,
      selected: selected.length > 0,
      pinned,
      coverage: lotCount,
    });
  }
  const mustShow = attrGroups.filter(g => g.selected || g.pinned);
  const autoOnly = attrGroups
    .filter(g => !g.selected && !g.pinned)
    .toSorted((a, b) => b.coverage - a.coverage || collator.compare(a.label, b.label));
  const attrs: AttrFacetGroup[] = [
    ...mustShow,
    ...autoOnly.slice(0, Math.max(0, 4 - mustShow.length)),
  ]
    .toSorted(
      (a, b) =>
        Number(b.selected) - Number(a.selected) ||
        b.coverage - a.coverage ||
        collator.compare(a.label, b.label),
    )
    .map(({ key, label, facets }) => ({ key, label, facets }));

  return {
    categories: recount(all.categories, counts.category),
    siteCategories: all.siteCategories,
    conditions: recount(all.conditions, counts.condition),
    locations: recount(all.locations, counts.location)
      .sortBy(l => l.count)
      .toReversed(),
    types: present(all.types, counts.type, view.types),
    brands: present(all.brands, counts.brand, view.brands),
    attrs,
    prices: all.prices.map(f => ({ ...f, count: counts.price[f.value] ?? 0 })),
  };
}

// ---------------------------------------------------------------------------
// Saved searches
// ---------------------------------------------------------------------------
export interface SavedSearch {
  id: string;
  name: string;
  view: Omit<ViewState, 'newSince'>;
  lastViewedAt: number; // epoch ms; lots first seen after this count as new
}

/** The parts of a view that a saved search stores. */
export const savedFilters = ({
  newSince: _newSince,
  ...rest
}: ViewState): Omit<ViewState, 'newSince'> => rest;

/** Same filters (ignoring sort and the "new only" toggle)? */
export function sameFilters(a: ViewState, b: Omit<ViewState, 'newSince'>): boolean {
  const strip = ({ sort: _sort, ...rest }: Omit<ViewState, 'newSince'>) => rest;
  return dequal(strip(savedFilters(a)), strip(savedFilters(normalizeView(b))));
}

/** Default name for a new saved search, built from its filters. */
export function suggestName(v: ViewState, facets: Facets): string {
  const allCats = [...facets.categories, ...facets.siteCategories];
  const catLabel = (value: string) => allCats.find(f => f.value === value)?.label ?? value;
  const pending = v.categories.toSet();
  const catLabels: string[] = [];
  const collectGroup = (g: CategoryGroup, ancestors: string[] = []) => {
    const path = [...ancestors, g.facet.label];
    const vals = groupFacets(g).map(f => f.value);
    if (vals.length > 0 && vals.every(x => pending.has(x))) {
      for (const x of vals) {
        pending.delete(x);
      }
      catLabels.push(path.join(CATEGORY_PATH_SEP));
      return;
    }
    g.subs.forEach(sub => collectGroup(sub, path));
  };
  groupCategories(facets).forEach(g => collectGroup(g));
  for (const c of pending) {
    catLabels.push(catLabel(c));
  }
  const parts = [
    v.search.trim(),
    ...catLabels,
    ...v.types,
    ...v.brands.map(b => facets.brands.find(f => f.value === b)?.label ?? b),
    v.locations.join('/'),
    v.priceMax != null && `≤ $${v.priceMax}`,
    v.totalMax != null && `total ≤ $${v.totalMax}`,
    v.retailPctMax != null && `≤ ${v.retailPctMax}% retail`,
    v.noBids && '0 bids',
    v.hasPastSales && 'has past sales',
    v.multiUnit && 'multi-unit',
    v.excludeWatchlisted && 'not watchlisted',
  ];
  return parts.filter(Boolean).join(' · ') || 'Saved search';
}

export interface SavedSearchStats {
  total: number;
  fresh: number; // matches first seen since lastViewedAt
}

/** Counts for each saved search; hidden lots and regex-filtered lots never count. */
export function savedSearchStats(
  lots: Iterable<Lot>,
  searches: SavedSearch[],
  pickup: string,
  ex: Exclusions,
  now: number,
  details?: ItemDetails,
): Map<string, SavedSearchStats> {
  const matchers = searches.map(s => ({
    s,
    since: s.lastViewedAt,
    matches: makeMatcher(
      normalizeView(s.view),
      now,
      details,
      ex.hiddenCategories,
      ex.customCategories,
    ),
    stats: { total: 0, fresh: 0 },
  }));
  for (const lot of lots) {
    if (endsAtMs(lot) <= now) {
      continue;
    }
    const row = makeRow(lot, pickup, ex);
    if (row.hidden || row.matched) {
      continue;
    }
    for (const { since, matches, stats } of matchers) {
      if (matches(row)) {
        stats.total++;
        if (firstSeenAfter(lot, since)) {
          stats.fresh++;
        }
      }
    }
  }
  return new Map(matchers.map(({ s, stats }) => [s.id, stats]));
}
