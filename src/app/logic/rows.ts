// Grid rows: a lot with its costs, deal percentages, category and filter-rule
// match computed once for the view.

import { DEFAULT_LOT_FEE, preTaxCost, totalCost } from '../../shared/cost';
import {
  compileFilters,
  firstMatchingFilterRule,
  formatRuleLabel,
  matchingFilterRules,
  type CompiledFilterSet,
  type FilterRule,
  type FilterTarget,
} from '../../shared/filters';
import type { CustomCategory } from '../../shared/keys';
import type { ItemDetails } from '../../shared/names';
import { pastPrice } from './catalog';
import { categoryMatchKeys, categoryOf } from './categoryTree';
import { itemDescription, itemIdentity } from './lotDetails';
import { memoLast } from './util';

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
  matchedRule: FilterRule | null; // first unified filter rule that matched
  matched: string | null; // formatted summary of matchedRule
  score: number; // search relevance (0 without a search)
}

export interface Exclusions {
  filters: FilterRule[];
  filterOn: boolean;
  removeFiltered: boolean;
  customCategories: CustomCategory[];
  siteLabels?: ReadonlyMap<string, string> | undefined;
}

/** Build the unified filter target for a lot, respecting detail caches and custom categories. */
export function lotFilterTarget(
  lot: Lot,
  category: Lot['category'],
  details?: ItemDetails,
  customCategories: CustomCategory[] = [],
  siteLabels?: ReadonlyMap<string, string>,
): FilterTarget {
  const { brand, model } = itemIdentity(lot, details);
  return {
    id: lot.id,
    title: lot.title,
    description: itemDescription(lot, details),
    brand,
    model,
    itemType: lot.itemType,
    condition: lot.condition.display_name,
    categoryValue: category.value,
    categoryLabel: category.label,
    categories: categoryMatchKeys(lot, customCategories, siteLabels),
    siteCategoryValue: lot.category.value,
    siteCategoryLabel: lot.category.label,
    location: lot.location.name,
  };
}

/** Compiled unified filter set, memoized by array reference so view changes don't recompile regexes. */
export const compiledFilters = memoLast((filters: readonly FilterRule[]): CompiledFilterSet =>
  compileFilters(filters),
);

/** All rules matching a lot, in rule order. */
export function matchedRulesForLot(
  lot: Lot,
  category: Lot['category'],
  filters: readonly FilterRule[],
  details?: ItemDetails,
  customCategories: CustomCategory[] = [],
  siteLabels?: ReadonlyMap<string, string>,
): FilterRule[] {
  if (!filters.length) {
    return [];
  }
  return matchingFilterRules(
    compiledFilters(filters),
    lotFilterTarget(lot, category, details, customCategories, siteLabels),
  );
}

/** Build the grid row for a lot: pickup/transfer cost, total, % of retail, and unified filter match. */
export function makeRow(lot: Lot, pickup: string, ex: Exclusions, details?: ItemDetails): Row {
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
  const category = categoryOf(lot, ex.customCategories, ex.siteLabels);
  let matchedRule: FilterRule | null = null;
  if (ex.filterOn && ex.filters.length) {
    matchedRule = firstMatchingFilterRule(
      compiledFilters(ex.filters),
      lotFilterTarget(lot, category, details, ex.customCategories, ex.siteLabels),
    );
  }
  return {
    lot,
    category,
    transferFee,
    lotFee,
    pickupOnly: elsewhere && !lot.is_transferable,
    total: totalCost(lot.current_price, transferFee, lotFee),
    retailPct,
    pastPct,
    matchedRule,
    matched: matchedRule ? formatRuleLabel(matchedRule) : null,
    score: 0,
  };
}
