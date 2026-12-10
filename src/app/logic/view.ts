// Catalog view: filters, combines and sorts the cached catalog locally for the
// grid, with counts for the status line and sidebar.

import { endsAtMs } from '../../shared/lot';
import type { ItemDetails } from '../../shared/names';
import { buildVocabulary, correctQuery } from '../../shared/search';
import { collator } from '../../shared/sortKey';
import { emptyCounts, tallyRow, type FacetCounts } from './facets';
import { combineDuplicates } from './grouping';
import { docOf, itemIdentity } from './lotDetails';
import { makePredicates, type Dim } from './predicates';
import { lotMatcher, makeRow, type Exclusions, type Row } from './rows';
import { activeFilterCount, SORTS, type Compare, type ViewState } from './viewState';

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
