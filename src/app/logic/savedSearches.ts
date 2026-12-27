// Saved searches: which parts of a view they store, comparing them with the
// current view, default names, and match counts for the sidebar.

import { dequal } from 'dequal';

import { evaluateFilterRules } from '../../shared/filters';
import { endsAtMs } from '../../shared/lot';
import type { ItemDetails } from '../../shared/names';
import { groupCategories, groupFacets, type CategoryGroup } from './categories';
import { CATEGORY_PATH_SEP } from './categoryTree';
import type { Facets } from './facets';
import { firstSeenAfter, makeMatcher } from './predicates';
import { makeRow, type Exclusions } from './rows';
import { normalizeView, type ViewState } from './viewState';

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
    ...v.models.map(m => facets.models.find(f => f.value === m)?.label ?? m),
    ...v.brandRatings.map(score => (score ? `Brand ${score}/5` : 'Unrated brand')),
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
  if (!searches.length) {
    return new Map();
  }
  const matchers = searches.map(s => ({
    s,
    since: s.lastViewedAt,
    matches: makeMatcher(normalizeView(s.view), now, details),
    stats: { total: 0, fresh: 0 },
  }));
  const filterIndex = ex.filterOn && ex.filters.length ? ex.filterIndex : undefined;
  const matchedLotIds = filterIndex
    ? evaluateFilterRules(filterIndex, ex.filters).matchedLotIds
    : null;
  const noMatch = { rule: null } as const;

  for (const lot of lots) {
    if (endsAtMs(lot) <= now) {
      continue;
    }
    let row: ReturnType<typeof makeRow>;
    if (filterIndex && matchedLotIds && filterIndex.byLotId.has(lot.id)) {
      if (matchedLotIds.has(lot.id)) {
        continue;
      }
      row = makeRow(lot, pickup, ex, details, noMatch);
    } else {
      row = makeRow(lot, pickup, ex, details);
      if (row.matched) {
        continue;
      }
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
