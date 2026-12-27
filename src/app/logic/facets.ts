// Sidebar facets: the filter lists (categories, conditions, locations, item
// types, brands, attributes, price ranges) with lot counts, overall and for the
// current results.

import { AttrKey, attrValueComparator } from '../../shared/attrs';
import { brandLabels } from '../../shared/brandRatings';
import type { CustomCategory } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import type { ItemDetails } from '../../shared/names';
import { collator } from '../../shared/sortKey';
import { categoriesByValue, categoryOf } from './categoryTree';
import { brandKey, brandOf, brandRatingOf, lotAttrs, modelKey, modelOf } from './lotDetails';
import type { Dim } from './predicates';
import type { Row } from './rows';
import type { ViewState } from './viewState';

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

/** Lot counts per facet value among the results, each ignoring its own facet's filter. */
export interface FacetCounts {
  total: number; // matching lots (ignoring no dimensions)
  category: Map<string, number>;
  condition: Map<number, number>;
  location: Map<string, number>;
  type: Map<string, number>;
  brand: Map<string, number>;
  model: Map<string, number>;
  brandRating: Map<number, number>;
  price: number[]; // per PRICE_BUCKETS entry
  attr: Map<string, Map<string, { label: string; count: number }>>; // group key -> AttrKey -> count
  attrLabels: Map<string, string>; // group key -> display label (e.g. "hose length" -> "Hose length")
  attrLots: Map<string, number>; // group key -> matching lots having this attribute
  attrExtra: Map<string, number>; // group key -> lots failing only this attribute's filter
}

export const emptyCounts = (): FacetCounts => ({
  total: 0,
  category: new Map(),
  condition: new Map(),
  location: new Map(),
  type: new Map(),
  brand: new Map(),
  model: new Map(),
  brandRating: new Map(),
  price: PRICE_BUCKETS.map(() => 0),
  attr: new Map(),
  attrLabels: new Map(),
  attrLots: new Map(),
  attrExtra: new Map(),
});

const bump = <K>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1);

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

/**
 * Count a row into `counts`: in every dimension when it matches (`only` null), else only in the one
 * dimension whose filter it fails.
 */
export function tallyRow(counts: FacetCounts, row: Row, only: Dim | null, details?: ItemDetails) {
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
  if (only == null || only === 'brandRating') {
    bump(counts.brandRating, brandRatingOf(lot, details));
  }
  if (only == null || only === 'brand') {
    const brand = brandOf(lot, details);
    if (brand) {
      bump(counts.brand, brandKey(brand));
    }
  }
  if (only == null || only === 'model') {
    const model = modelOf(lot, details);
    if (model) {
      bump(counts.model, modelKey(model));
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
  brandRatings: Facet<number>[];
  locations: Facet<string>[];
  types: Facet<string>[]; // item types, most lots first
  brands: Facet<string>[]; // by brandKey, labelled with the most common spelling; most lots first
  models: Facet<string>[]; // by modelKey, labelled with the most common spelling; most lots first
  attrs: AttrFacetGroup[]; // contextual item attributes relevant to the current results
  totalAttrs: number; // total distinct attribute groups available in the current results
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

/** Models among lots, labelled with each model's most common spelling. */
function tallyModels(models: (string | null)[]): Facet<string>[] {
  return tallySpellings(
    models.filter((m): m is string => Boolean(m)).map(m => m.trim().replace(/\s+/g, ' ')),
    modelKey,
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
  const ratings = new Map<number, number>();
  for (const lot of open) {
    bump(ratings, brandRatingOf(lot, details));
  }
  const byValue = categoriesByValue(customCategories);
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
    models: tallyModels(open.map(l => modelOf(l, details))),
    brandRatings: ([5, 4, 3, 2, 1, 0] as const).map(value => ({
      value,
      label: value ? `${value}/5 · ${brandLabels[value]}` : 'Not rated',
      count: ratings.get(value) ?? 0,
    })),
    attrs: [],
    totalAttrs: 0,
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

function buildAttrGroup(groupKey: string, counts: FacetCounts, selected: string[]): AttrFacetGroup {
  const valueMap = counts.attr.get(groupKey);
  const lotCount = counts.attrLots.get(groupKey) ?? 0;
  const label =
    counts.attrLabels.get(groupKey) ?? groupKey.replace(/\b[a-z]/g, c => c.toUpperCase());
  const noneKey = AttrKey.none(groupKey);
  const noneSelected = selected.includes(noneKey);
  const regularSelected = selected.filter(k => k !== noneKey);
  const keys = [...(valueMap?.keys() ?? []), ...regularSelected].toSet();
  const rawFacets = Array.from(keys, key => {
    const entry = valueMap?.get(key);
    return {
      value: key,
      label: entry?.label ?? AttrKey.parse(key)?.value ?? key,
      count: entry?.count ?? 0,
    };
  });
  const compare = attrValueComparator(
    rawFacets.map(f => f.label),
    label,
  );
  const facets = rawFacets.toSorted((a, b) => compare(a.label, b.label));
  const groupTotal = counts.total + (counts.attrExtra.get(groupKey) ?? 0);
  const noneCount = Math.max(0, groupTotal - lotCount);
  if (noneCount > 0 || noneSelected) {
    facets.push({ value: noneKey, label: 'None', count: noneCount });
  }
  return { key: groupKey, label, facets };
}

function selectedAttrsByGroup(attrs: readonly string[]): Map<string, string[]> {
  const selectedByGroup = new Map<string, string[]>();
  for (const key of attrs) {
    const parsed = AttrKey.parse(key);
    if (parsed) {
      selectedByGroup.getOrInsertComputed(parsed.name, () => []).push(key);
    }
  }
  return selectedByGroup;
}

/**
 * Extra attribute facet groups from `counts` (plus any selected or pinned) appended after the
 * default contextual groups, sorted by distinct value count descending, then lot count descending,
 * then label. Pass `limit` to take only the next `limit` extra groups.
 */
export function allAttrFacets(
  counts: FacetCounts,
  view: ViewState,
  defaultAttrs: readonly AttrFacetGroup[],
  pinnedAttrs: readonly string[] = [],
  limit?: number,
): AttrFacetGroup[] {
  if (limit != null && limit <= 0) {
    return [...defaultAttrs];
  }
  const selectedByGroup = selectedAttrsByGroup(view.attrs);
  const shownKeys = defaultAttrs.map(g => g.key).toSet();
  const pinnedSet = pinnedAttrs
    .map(k => k.trim().toLowerCase())
    .filter(Boolean)
    .toSet();
  const extraKeys = [...counts.attr.keys(), ...selectedByGroup.keys(), ...pinnedSet]
    .toSet()
    .values()
    .filter(k => !shownKeys.has(k))
    .map(groupKey => ({
      groupKey,
      valueCount: counts.attr.get(groupKey)?.size ?? 0,
      coverage: counts.attrLots.get(groupKey) ?? 0,
      label: counts.attrLabels.get(groupKey) ?? groupKey.replace(/\b[a-z]/g, c => c.toUpperCase()),
    }))
    .toArray()
    .toSorted(
      (a, b) =>
        b.valueCount - a.valueCount ||
        b.coverage - a.coverage ||
        collator.compare(a.label, b.label),
    );
  const chosen = limit == null ? extraKeys : extraKeys.slice(0, limit);
  const extras = chosen.map(({ groupKey }) =>
    buildAttrGroup(groupKey, counts, selectedByGroup.get(groupKey) ?? []),
  );
  return [...defaultAttrs, ...extras];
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
  const selectedByGroup = selectedAttrsByGroup(view.attrs);
  const pinnedSet = pinnedAttrs
    .map(k => k.trim().toLowerCase())
    .filter(Boolean)
    .toSet();
  const narrowed = Boolean(
    view.search.trim() ||
    view.categories.length ||
    view.types.length ||
    view.brands.length ||
    view.models.length ||
    view.brandRatings.length ||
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
    const group = buildAttrGroup(groupKey, counts, selected);
    attrGroups.push({
      ...group,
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
    models: present(all.models, counts.model, view.models),
    brandRatings: recount(all.brandRatings, counts.brandRating),
    attrs,
    totalAttrs: groupKeys.size,
    prices: all.prices.map(f => ({ ...f, count: counts.price[f.value] ?? 0 })),
  };
}
