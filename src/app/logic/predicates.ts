// The view's filters as predicates over grid rows: search scoring, plain
// filters and per-facet filters (kept apart so facet counts can ignore their own).

import { AttrKey } from '../../shared/attrs';
import { DEFAULT_NEW_HOURS } from '../../shared/constants';
import { endsAtMs } from '../../shared/lot';
import type { ItemDetails } from '../../shared/names';
import { compileQuery } from '../../shared/search';
import {
  brandKey,
  brandOf,
  brandRatingOf,
  docOf,
  itemDescription,
  itemIdentity,
  lotAttrs,
  modelKey,
  modelOf,
} from './lotDetails';
import type { Row } from './rows';
import { ENDING, MINE, newWindowSince, type ViewState } from './viewState';

/**
 * Facet dimensions whose counts ignore their own selection (so you can pick several). Each
 * attribute group is one: `attr:hose length`, `attr:size`, etc.
 */
export type Dim =
  | 'category'
  | 'condition'
  | 'location'
  | 'type'
  | 'brand'
  | 'model'
  | 'brandRating'
  | 'price'
  | `attr:${string}`;

/** Predicate for "value is one of the selected", where selecting nothing allows everything. */
function oneOf<T>(selected: T[]): (value: T) => boolean {
  const set = selected.toSet();
  return value => !set.size || set.has(value);
}

/** Whether the lot was first seen strictly after the given instant. */
export function firstSeenAfter(lot: Lot, since: number): boolean {
  return (lot.firstSeenAt ?? 0) > since;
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

export interface Predicates {
  search: (lot: Lot) => number | null;
  base: (row: Row) => boolean; // every filter that isn't a facet
  dims: [Dim, (row: Row) => boolean][]; // facet filters that are on
}

/** The view's filters split into search, plain filters and facet filters. */
export function makePredicates(
  v: ViewState,
  now: number,
  details?: ItemDetails,
  newHours = DEFAULT_NEW_HOURS,
): Predicates {
  const win = ENDING[v.ending].window?.(now);
  const newSince =
    v.newSince === 'recent' ? (newWindowSince(now, newHours) ?? Infinity) : v.newSince;
  const mine: (lot: Lot) => boolean = MINE[v.mine].test;
  const excludedTypes = v.excludedTypes.toSet();
  const dims: Predicates['dims'] = [];
  if (v.categories.length) {
    const category = oneOf(v.categories);
    dims.push(['category', r => category(r.category.value)]);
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
  if (v.brandRatings.length) {
    const rated = oneOf(v.brandRatings);
    dims.push(['brandRating', row => rated(brandRatingOf(row.lot, details))]);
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
  if (v.models.length) {
    const models = v.models.toSet();
    dims.push([
      'model',
      r => {
        const m = modelOf(r.lot, details);
        return m != null && models.has(modelKey(m));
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
    base: ({ lot, total, retailPct, pastPct }) => {
      const qty = details?.quantities?.has(lot.id) ? details.quantities.get(lot.id) : lot.quantity;
      return (
        (!excludedTypes.size || lot.itemType == null || !excludedTypes.has(lot.itemType)) &&
        (newSince == null || firstSeenAfter(lot, newSince)) &&
        (!v.transferable || lot.is_transferable) &&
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
  newHours = DEFAULT_NEW_HOURS,
): (row: Row) => boolean {
  const p = makePredicates(v, now, details, newHours);
  return row => p.search(row.lot) != null && p.base(row) && p.dims.every(([, test]) => test(row));
}
