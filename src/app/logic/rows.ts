// Grid rows: a lot with its costs, deal percentages, category and filter-rule
// match computed once for the view.

import { DEFAULT_LOT_FEE, preTaxCost, totalCost } from '../../shared/cost';
import { buildRegexes, filterMatches } from '../../shared/filters';
import type { CustomCategory, HiddenLot } from '../../shared/keys';
import { pastPrice } from './catalog';
import { categoryOf } from './categoryTree';
import { memoize, memoLast } from './util';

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
  matched: string | null; // regex filter that matched the title or brand
  hidden: boolean;
  others: Row[]; // listings of the same item folded into this card (best condition, then cheapest, first)
  cheaper: Row | null; // the cheapest of `others` in a worse condition that costs less than this lot
  score: number; // search relevance (0 without a search)
}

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

/**
 * The filter words whose regex matches a lot's title or brand (in filter order), cached by title
 * and brand until the filter words change, so view changes don't re-run every regex on every lot.
 */
export const lotMatcher = memoLast((words: string[]) => {
  const compiled = buildRegexes(words);
  const byKey = memoize((key: string) => {
    const cut = key.indexOf('\n');
    const brand = key.slice(0, cut);
    const title = key.slice(cut + 1);
    return compiled.filter(f => filterMatches(f, { title, brand })).map(({ word }) => word);
  });
  return (lot: Lot) => byKey(`${lot.brand?.trim() ?? ''}\n${lot.title}`);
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
