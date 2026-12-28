// Grid rows: a lot with its costs, deal percentages, category and filter-rule
// match computed once for the view.

import { DEFAULT_LOT_FEE, preTaxCost, retailWithTax, totalCost } from '../../shared/cost';
import {
  compileFilters,
  createFilterTargetIndex,
  firstMatchingFilterRule,
  formatRuleLabel,
  matchingFilterRules,
  normFilterValue,
  type CompiledFilterSet,
  type FilterRule,
  type FilterTarget,
  type FilterTargetIndex,
  type PreparedFilterTarget,
} from '../../shared/filters';
import type { CustomCategory } from '../../shared/keys';
import type { ItemDetails } from '../../shared/names';
import { pastPrice } from './catalog';
import {
  categoryMatchKeys,
  categoryNormalizedKeySet,
  categoryOf,
  siteCategoryLabels,
} from './categoryTree';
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
  retailSavings: number | null; // retail with tax minus estimated total cost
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
  filterIndex?: FilterTargetIndex | undefined;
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

/** Build a pre-normalized target for fast filter evaluation. */
export function prepareLotFilterTarget(
  lot: Lot,
  customCategories: CustomCategory[],
  siteLabels?: ReadonlyMap<string, string>,
  details?: ItemDetails,
): PreparedFilterTarget {
  const { brand, model } = itemIdentity(lot, details);
  const desc = itemDescription(lot, details);
  return {
    id: lot.id,
    title: lot.title,
    description: desc ? desc.trim() : '',
    brand: normFilterValue(brand),
    model: normFilterValue(model),
    itemType: normFilterValue(lot.itemType),
    condition: normFilterValue(lot.condition.display_name),
    location: normFilterValue(lot.location.name),
    categoryKeys: categoryNormalizedKeySet(lot, customCategories, siteLabels),
  };
}

/**
 * Memoized inverted index + per-rule match cache for a snapshot of open lots. Reused across filter
 * rule edits/deletions so unchanged rules hit the cache in O(1).
 */
export const buildLotFilterIndex = memoLast(
  (
    openLots: readonly Lot[],
    customCategories: CustomCategory[],
    details: ItemDetails | undefined,
    siteLabels: ReadonlyMap<string, string> | undefined,
  ): FilterTargetIndex => {
    const labels = siteLabels ?? siteCategoryLabels(openLots);
    const targets = openLots.map(lot =>
      prepareLotFilterTarget(lot, customCategories, labels, details),
    );
    return createFilterTargetIndex(targets);
  },
);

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
export function makeRow(
  lot: Lot,
  pickup: string,
  ex: Exclusions,
  details?: ItemDetails,
  precomputedMatch?: { rule: FilterRule | null },
): Row {
  const elsewhere = lot.location.name !== pickup;
  const transferFee = elsewhere && lot.is_transferable ? lot.transfer_fee : 0;
  const lotFee = lot.lot_fee ?? DEFAULT_LOT_FEE;
  const total = totalCost(lot.current_price, transferFee, lotFee);
  let retailPct: number | null = null;
  let retailSavings: number | null = null;
  if (lot.estimated_retail_price) {
    retailPct =
      Math.round(
        (preTaxCost(lot.current_price, transferFee, lotFee) / lot.estimated_retail_price) * 100,
      ) / 100;
    retailSavings = Math.round((retailWithTax(lot.estimated_retail_price) - total) * 100) / 100;
  }
  const past = pastPrice(lot);
  const pastPct =
    past && past.median > 0 ? Math.round((lot.current_price / past.median) * 100) / 100 : null;
  const category = categoryOf(lot, ex.customCategories, ex.siteLabels);
  let matchedRule: FilterRule | null = null;
  if (precomputedMatch !== undefined) {
    matchedRule = precomputedMatch.rule;
  } else if (ex.filterOn && ex.filters.length) {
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
    total,
    retailPct,
    retailSavings,
    pastPct,
    matchedRule,
    matched: matchedRule ? formatRuleLabel(matchedRule) : null,
    score: 0,
  };
}
