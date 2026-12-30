// Catalog view: filters and sorts the cached catalog locally for the grid, with
// counts for the status line and sidebar.

import { DEFAULT_NEW_HOURS } from '../../shared/constants';
import {
  evaluateFilterRules,
  formatRuleLabel,
  matchingTargetIndices,
  type FilterRule,
} from '../../shared/filters';
import { endsAtMs, isLotOpen, SOFT_CLOSE_GRACE_MS } from '../../shared/lot';
import type { ItemDetails } from '../../shared/names';
import { reviewKeyForItem } from '../../shared/reviews';
import { buildVocabulary, correctQuery } from '../../shared/search';
import { collator } from '../../shared/sortKey';
import { siteCategoryLabels } from './categoryTree';
import { emptyCounts, tallyRow, type FacetCounts } from './facets';
import { docOf, itemIdentity } from './lotDetails';
import { makePredicates, type Dim } from './predicates';
import { buildLotFilterIndex, makeRow, type Exclusions, type Row } from './rows';
import { memoize } from './util';
import { activeFilterCount, SORTS, type Compare, type ViewState } from './viewState';

export interface ViewResult {
  rows: Row[]; // after all filters, sorted
  open: number; // lots still open
  removed: number; // open lots dropped by remove-filtered
  excludedMatches: number; // filtered lots matching the current view filters
  filteredOut: number; // open lots dropped by the view's own filters
  matchCounts: Map<string, number>; // open lots each filter rule matches (by rule id)
  matchedTotal: number; // unique open lots matched by at least one filter rule
  facetCounts: FacetCounts;
  correctedSearch: string | null; // the search actually run when the typed one matched nothing
}

/** Filter and sort the catalog for the grid, with counts for the status line and sidebar. */
export function computeView(
  lots: Iterable<Lot>,
  view: ViewState,
  pickup: string,
  ex: Exclusions,
  now: number,
  details?: ItemDetails,
  filteredOnly = false,
  filteredRuleId: string | null = null,
  includeExcluded = false,
  newHours = DEFAULT_NEW_HOURS,
): ViewResult {
  const lotList = Array.isArray(lots) ? lots : [...lots];
  const openLots = lotList.every(l => isLotOpen(l, now, SOFT_CLOSE_GRACE_MS))
    ? lotList
    : lotList.filter(l => isLotOpen(l, now, SOFT_CLOSE_GRACE_MS));
  const open = openLots.length;
  const siteLabels = ex.siteLabels ?? siteCategoryLabels(openLots);
  const exWithLabels = ex.siteLabels ? ex : { ...ex, siteLabels };
  const rowRules = filteredOnly ? { ...exWithLabels, filterOn: true } : exWithLabels;
  const hasSearch = Boolean(view.search.trim());
  const hasFilters = activeFilterCount(view) > 0;
  const hasScope = hasFilters || filteredOnly;
  const showExcluded = includeExcluded && hasScope;
  const isExcluded = (row: Row) => !filteredOnly && Boolean(row.matched) && ex.removeFiltered;

  // Evaluate all exclusion rules once via the memoized inverted index + cached evaluation.
  let firstMatch: readonly (FilterRule | null)[] = [];
  let focusedMask: Uint8Array | null = null;
  let focusedRule: FilterRule | null = null;
  let matchCounts: Map<string, number>;
  let matchedTotal = 0;

  if (ex.filters.length && open > 0) {
    const filterIndex =
      ex.filterIndex && ex.filterIndex.targets.length === open
        ? ex.filterIndex
        : buildLotFilterIndex(openLots, ex.customCategories, details, siteLabels);
    const evaluation = evaluateFilterRules(filterIndex, ex.filters);
    firstMatch = evaluation.firstMatch;
    matchCounts = evaluation.matchCounts;
    matchedTotal = evaluation.matchedTotal;
    if (filteredOnly && filteredRuleId != null) {
      const target = ex.filters.find(r => r.id === filteredRuleId) ?? null;
      if (target) {
        focusedRule = target;
        focusedMask = new Uint8Array(open);
        for (const idx of matchingTargetIndices(filterIndex, target)) {
          focusedMask[idx] = 1;
        }
      }
    }
  } else {
    matchCounts = new Map();
    for (const rule of ex.filters) {
      matchCounts.set(rule.id, 0);
    }
  }

  // Rows that the exclusion rules leave in, before the view's own filters.
  const candidates: Row[] = [];
  const excludedRows: Row[] = [];
  let removed = 0;
  for (let i = 0; i < open; i++) {
    const lot = openLots[i]!;
    const hit = firstMatch[i] ?? null;
    if (filteredOnly) {
      if (!hit) {
        continue;
      }
      if (filteredRuleId != null && !focusedMask?.[i]) {
        continue;
      }
    }
    let effectiveRule: FilterRule | null = null;
    if (rowRules.filterOn) {
      effectiveRule = filteredOnly && filteredRuleId != null ? focusedRule : hit;
    }
    const row = makeRow(lot, pickup, rowRules, details, { rule: effectiveRule });
    if (filteredOnly && filteredRuleId != null && focusedRule) {
      row.matchedRule = focusedRule;
      row.matched = formatRuleLabel(focusedRule);
    }
    if (isExcluded(row)) {
      if (showExcluded) {
        candidates.push(row);
      } else {
        removed++;
        if (hasScope) {
          excludedRows.push(row);
        }
      }
    } else {
      candidates.push(row);
    }
  }

  const run = (v: ViewState) => {
    const p = makePredicates(v, now, details, newHours);
    const counts = emptyCounts();
    const rows: Row[] = [];
    let excludedMatches = 0;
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
          excludedMatches++;
        }
      } else if (nFailed === 1) {
        tallyRow(counts, row, failed, details);
      }
    }
    if (!showExcluded && excludedRows.length) {
      for (const row of excludedRows) {
        if (p.search(row.lot) != null && p.base(row) && p.dims.every(([, test]) => test(row))) {
          excludedMatches++;
        }
      }
    }
    return {
      rows,
      counts,
      excludedMatches,
    };
  };

  let correctedSearch: string | null = null;
  let { rows, counts, excludedMatches } = run(view);
  if (!rows.length && !excludedMatches && !view.searchRegex && hasSearch && candidates.length) {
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

  let compare: Compare;
  if (view.sort === 'review-desc') {
    const reviews = details?.reviews;
    const sortReview = memoize((lot: Lot) => {
      if (!reviews) {
        return null;
      }
      const { brand, model } = itemIdentity(lot, details);
      const key = reviewKeyForItem(brand, model);
      return key ? (reviews.get(key) ?? null) : null;
    });

    compare = (a, b) => {
      const left = sortReview(a.lot);
      const right = sortReview(b.lot);
      if (!left && !right) {
        return 0;
      }
      if (!left) {
        return 1;
      }
      if (!right) {
        return -1;
      }
      return right.rating - left.rating || (right.reviewCount ?? -1) - (left.reviewCount ?? -1);
    };
  } else if (view.sort === 'brand-model-asc' || view.sort === 'item-type-asc') {
    const tidy = (s: Nullable<string>) => (s ?? '').trim().replace(/\s+/g, ' ');
    const compareOpt = (a: string, b: string) => +!a - +!b || collator.compare(a, b);
    if (view.sort === 'brand-model-asc') {
      const sortIdentity = memoize((lot: Lot) => {
        const { brand, model } = itemIdentity(lot, details);
        const name = tidy(brand);
        const number = tidy(model);
        return name && number ? [name, number] : [lot.title, ''];
      });

      compare = (a, b) => {
        const left = sortIdentity(a.lot);
        const right = sortIdentity(b.lot);
        return collator.compare(left[0]!, right[0]!) || collator.compare(left[1]!, right[1]!);
      };
    } else {
      const sortItemType = memoize((lot: Lot) => {
        const { brand, model } = itemIdentity(lot, details);
        return [tidy(lot.itemType), tidy(brand), tidy(model)] as const;
      });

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

  rows.sort((a, b) => compare(a, b) || endsAtMs(a.lot) - endsAtMs(b.lot) || a.lot.id - b.lot.id);
  return {
    rows,
    open,
    removed,
    excludedMatches,
    filteredOut: candidates.length - rows.length,
    matchCounts,
    matchedTotal,
    facetCounts: counts,
    correctedSearch,
  };
}
