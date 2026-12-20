// Pure logic for the unified Filters modal: draft conversion, rule statistics,
// filtering/sorting rules, live matching-lot previews, and field suggestions.

import {
  compileFilterRule,
  filterRuleMatches,
  formatRuleLabel,
  isPureLotIdRule,
  newFilterRuleId,
  normalizeFilterRule,
  normFilterValue,
  ruleError,
  ruleProps,
  ruleSignature,
  type FilterPropEntry,
  type FilterRule,
} from '../../shared/filters';
import type { CustomCategory } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import type { ItemDetails } from '../../shared/names';
import { collator } from '../../shared/sortKey';
import { categoryOf, categoryPath, siteCategoryLabels } from './categoryTree';
import { itemIdentity } from './lotDetails';
import { lotFilterTarget } from './rows';

export type RuleCategoryFilter =
  | 'all'
  | 'multi'
  | 'title'
  | 'description'
  | 'brandModel'
  | 'itemType'
  | 'facets'
  | 'lotId'
  | 'zero'
  | 'invalid';

export type RuleSort = 'matches' | 'fewest' | 'alpha' | 'newest';

export interface RuleDraft {
  title: string;
  description: string;
  brand: string;
  model: string;
  itemType: string;
  condition: string;
  category: string;
  location: string;
  lotId: string;
}

export const EMPTY_DRAFT: RuleDraft = {
  title: '',
  description: '',
  brand: '',
  model: '',
  itemType: '',
  condition: '',
  category: '',
  location: '',
  lotId: '',
};

/** Populate a form draft from a saved FilterRule. */
export function draftFromRule(rule: FilterRule): RuleDraft {
  return {
    title: rule.title ?? '',
    description: rule.description ?? '',
    brand: rule.brand ?? '',
    model: rule.model ?? '',
    itemType: rule.itemType ?? '',
    condition: rule.condition ?? '',
    category: rule.category ?? '',
    location: rule.location ?? '',
    lotId: rule.lotId != null ? String(rule.lotId) : '',
  };
}

/** Seed a new draft from a lot (pre-selecting brand + model when known, else itemType, else lotId). */
export function draftFromLot(
  lot: Lot,
  customCategories: CustomCategory[],
  details?: ItemDetails,
  siteLabels?: ReadonlyMap<string, string>,
): RuleDraft {
  const { brand, model } = itemIdentity(lot, details);
  const b = brand?.trim() ?? '';
  const m = model?.trim() ?? '';
  if (b && m) {
    return { ...EMPTY_DRAFT, brand: b, model: m };
  }
  if (b && lot.itemType) {
    return { ...EMPTY_DRAFT, brand: b, itemType: lot.itemType };
  }
  if (lot.itemType) {
    return { ...EMPTY_DRAFT, itemType: lot.itemType };
  }
  if (b) {
    return { ...EMPTY_DRAFT, brand: b };
  }
  const cat = categoryOf(lot, customCategories, siteLabels);
  return { ...EMPTY_DRAFT, category: cat.label, lotId: String(lot.id) };
}

/** Validate a draft before saving; returns error text or null if valid. */
export function draftError(draft: RuleDraft): string | null {
  const rawLotId = draft.lotId.trim();
  let lotId: number | undefined;
  if (rawLotId) {
    if (!/^\d+$/.test(rawLotId)) {
      return 'Lot ID must be a positive integer';
    }
    const parsed = Number(rawLotId);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      return 'Lot ID must be a positive integer';
    }
    lotId = parsed;
  }
  return ruleError({
    title: draft.title,
    description: draft.description,
    brand: draft.brand,
    model: draft.model,
    itemType: draft.itemType,
    condition: draft.condition,
    category: draft.category,
    location: draft.location,
    lotId,
  });
}

/** Convert a valid draft into a normalized FilterRule (preserving id/createdAt when editing). */
export function draftToRule(
  draft: RuleDraft,
  existing?: Pick<FilterRule, 'id' | 'createdAt'> | null,
  now = Date.now(),
): FilterRule {
  const rawLotId = draft.lotId.trim();
  const lotId = rawLotId && /^\d+$/.test(rawLotId) ? Number(rawLotId) : undefined;
  return normalizeFilterRule({
    id: existing?.id ?? newFilterRuleId(),
    title: draft.title,
    description: draft.description,
    brand: draft.brand,
    model: draft.model,
    itemType: draft.itemType,
    condition: draft.condition,
    category: draft.category,
    location: draft.location,
    lotId,
    createdAt: existing?.createdAt ?? Math.trunc(now),
  });
}

/** Active property chips for a draft (including unparsed lotId text so the header stays live). */
export function draftProps(draft: RuleDraft): FilterPropEntry[] {
  const rawLotId = draft.lotId.trim();
  const lotId = rawLotId && /^\d+$/.test(rawLotId) ? Number(rawLotId) : undefined;
  const props = ruleProps({
    title: draft.title,
    description: draft.description,
    brand: draft.brand,
    model: draft.model,
    itemType: draft.itemType,
    condition: draft.condition,
    category: draft.category,
    location: draft.location,
    lotId,
  });
  if (rawLotId && lotId === undefined) {
    props.push({ kind: 'lotId', key: 'id', value: rawLotId, raw: rawLotId, mono: true });
  }
  return props;
}

/** Whether `draft` differs from `saved` (or is non-empty when creating a new rule). */
export function isDraftDirty(draft: RuleDraft, saved: FilterRule | null): boolean {
  const base = saved ? draftFromRule(saved) : EMPTY_DRAFT;
  return (
    draft.title.trim() !== base.title.trim() ||
    draft.description.trim() !== base.description.trim() ||
    draft.brand.trim() !== base.brand.trim() ||
    draft.model.trim() !== base.model.trim() ||
    normFilterValue(draft.itemType) !== normFilterValue(base.itemType) ||
    draft.condition.trim() !== base.condition.trim() ||
    draft.category.trim() !== base.category.trim() ||
    draft.location.trim() !== base.location.trim() ||
    draft.lotId.trim() !== base.lotId.trim()
  );
}

/** Find an existing rule with the exact same matching properties as `draft`, ignoring `ignoreId`. */
export function findDuplicateRule(
  draft: RuleDraft,
  rules: readonly FilterRule[],
  ignoreId?: string | null,
): FilterRule | null {
  if (draftError(draft)) {
    return null;
  }
  const sig = ruleSignature(draftToRule(draft, { id: 'tmp' }));
  return rules.find(r => r.id !== ignoreId && ruleSignature(r) === sig) ?? null;
}

export interface FilterRuleEntry {
  rule: FilterRule;
  props: FilterPropEntry[];
  label: string;
  count: number;
  valid: boolean;
  lot: Lot | null; // matching open lot for a pure lotId rule
}

/** Compute live open-lot counts, validity, and linked lot info for every saved filter rule. */
export function buildRuleEntries(
  rules: readonly FilterRule[],
  openLots: readonly Lot[],
  customCategories: CustomCategory[],
  details?: ItemDetails,
  precomputedCounts?: ReadonlyMap<string, number>,
): FilterRuleEntry[] {
  const byLotId = new Map(openLots.map(l => [l.id, l]));
  const siteLabels = precomputedCounts ? undefined : siteCategoryLabels(openLots);
  const targets = precomputedCounts
    ? null
    : openLots.map(lot =>
        lotFilterTarget(
          lot,
          categoryOf(lot, customCategories, siteLabels),
          details,
          customCategories,
          siteLabels,
        ),
      );
  return rules.map((rule, index) => {
    const compiled = compileFilterRule(rule, index);
    let count = precomputedCounts?.get(rule.id);
    if (count === undefined) {
      count = 0;
      if (compiled.valid && targets) {
        for (const target of targets) {
          if (filterRuleMatches(compiled, target)) {
            count++;
          }
        }
      }
    }
    const lot =
      isPureLotIdRule(rule) && rule.lotId != null ? (byLotId.get(rule.lotId) ?? null) : null;
    return {
      rule,
      props: ruleProps(rule),
      label: formatRuleLabel(rule),
      count,
      valid: compiled.valid,
      lot,
    };
  });
}

export interface RuleCategoryCounts {
  all: number;
  multi: number;
  title: number;
  description: number;
  brandModel: number;
  itemType: number;
  facets: number;
  lotId: number;
  zero: number;
  invalid: number;
}

export function countRuleCategories(entries: readonly FilterRuleEntry[]): RuleCategoryCounts {
  const counts: RuleCategoryCounts = {
    all: entries.length,
    multi: 0,
    title: 0,
    description: 0,
    brandModel: 0,
    itemType: 0,
    facets: 0,
    lotId: 0,
    zero: 0,
    invalid: 0,
  };
  for (const e of entries) {
    const { rule } = e;
    if (e.props.length > 1) {
      counts.multi++;
    }
    if (rule.title) {
      counts.title++;
    }
    if (rule.description) {
      counts.description++;
    }
    if (rule.brand || rule.model) {
      counts.brandModel++;
    }
    if (rule.itemType) {
      counts.itemType++;
    }
    if (rule.condition || rule.category || rule.location) {
      counts.facets++;
    }
    if (rule.lotId != null) {
      counts.lotId++;
    }
    if (!e.valid) {
      counts.invalid++;
    } else if (e.count === 0) {
      counts.zero++;
    }
  }
  return counts;
}

/** Filter and sort rule entries for the modal's left-hand list. */
export function filterAndSortRules(
  entries: readonly FilterRuleEntry[],
  query: string,
  sort: RuleSort,
  category: RuleCategoryFilter = 'all',
): FilterRuleEntry[] {
  const q = query.trim().toLowerCase();
  const filtered = entries.filter(e => {
    const { rule } = e;
    if (category === 'multi' && e.props.length < 2) {
      return false;
    }
    if (category === 'title' && !rule.title) {
      return false;
    }
    if (category === 'description' && !rule.description) {
      return false;
    }
    if (category === 'brandModel' && !rule.brand && !rule.model) {
      return false;
    }
    if (category === 'itemType' && !rule.itemType) {
      return false;
    }
    if (category === 'facets' && !rule.condition && !rule.category && !rule.location) {
      return false;
    }
    if (category === 'lotId' && rule.lotId == null) {
      return false;
    }
    if (category === 'zero' && (!e.valid || e.count !== 0)) {
      return false;
    }
    if (category === 'invalid' && e.valid) {
      return false;
    }
    if (!q) {
      return true;
    }
    return (
      e.label.toLowerCase().includes(q) ||
      (e.lot?.title.toLowerCase().includes(q) ?? false) ||
      (e.lot?.brand?.toLowerCase().includes(q) ?? false) ||
      (e.lot?.model?.toLowerCase().includes(q) ?? false) ||
      (e.lot?.lot_number.toLowerCase().includes(q) ?? false)
    );
  });

  return filtered.toSorted((a, b) => {
    if (sort === 'fewest') {
      return a.count - b.count || collator.compare(a.label, b.label);
    }
    if (sort === 'alpha') {
      return collator.compare(a.label, b.label);
    }
    if (sort === 'newest') {
      return (
        (b.rule.createdAt ?? 0) - (a.rule.createdAt ?? 0) || collator.compare(a.label, b.label)
      );
    }
    return b.count - a.count || collator.compare(a.label, b.label);
  });
}

/** Open lots matched by `draft`, sorted ending soonest first, or null if draft has an error. */
export function matchingLotsForDraft(
  draft: RuleDraft,
  openLots: readonly Lot[],
  customCategories: CustomCategory[],
  details?: ItemDetails,
): Lot[] | null {
  if (!draftProps(draft).length) {
    return [];
  }
  if (draftError(draft)) {
    return null;
  }
  const compiled = compileFilterRule(draftToRule(draft, { id: 'preview' }), 0);
  if (!compiled.valid) {
    return null;
  }
  const siteLabels = siteCategoryLabels(openLots);
  return openLots
    .filter(lot =>
      filterRuleMatches(
        compiled,
        lotFilterTarget(
          lot,
          categoryOf(lot, customCategories, siteLabels),
          details,
          customCategories,
          siteLabels,
        ),
      ),
    )
    .toSorted((a, b) => endsAtMs(a) - endsAtMs(b) || a.id - b.id);
}

export interface FilterSuggestions {
  brands: string[];
  models: string[];
  itemTypes: string[];
  conditions: string[];
  categories: string[];
  locations: string[];
}

/** Collect autocomplete/dropdown values from open lots (scoping models to `selectedBrand` when set). */
export function collectFilterSuggestions(
  openLots: readonly Lot[],
  customCategories: readonly CustomCategory[],
  details?: ItemDetails,
  selectedBrand = '',
): FilterSuggestions {
  const brandByKey = new Map<string, string>();
  const modelByKey = new Map<string, string>();
  const itemTypes = new Set<string>();
  const conditions = new Set<string>();
  const categories = new Set<string>();
  const locations = new Set<string>();
  const wantBrand = normFilterValue(selectedBrand);
  const siteLabels = siteCategoryLabels(openLots);

  for (const cat of customCategories) {
    const path = categoryPath(cat, customCategories, siteLabels);
    if (path) {
      categories.add(path);
    }
  }

  for (const lot of openLots) {
    const { brand, model } = itemIdentity(lot, details);
    const cleanBrand = brand?.trim();
    if (cleanBrand) {
      const k = normFilterValue(cleanBrand);
      if (!brandByKey.has(k)) {
        brandByKey.set(k, cleanBrand);
      }
    }
    const cleanModel = model?.trim();
    if (cleanModel && (!wantBrand || normFilterValue(cleanBrand) === wantBrand)) {
      const k = normFilterValue(cleanModel);
      if (!modelByKey.has(k)) {
        modelByKey.set(k, cleanModel);
      }
    }
    if (lot.itemType?.trim()) {
      itemTypes.add(lot.itemType.trim());
    }
    if (lot.condition.display_name.trim()) {
      conditions.add(lot.condition.display_name.trim());
    }
    if (lot.category.label.trim()) {
      categories.add(lot.category.label.trim());
    }
    if (lot.location.name.trim()) {
      locations.add(lot.location.name.trim());
    }
  }

  return {
    brands: [...brandByKey.values()].toSorted(collator.compare),
    models: [...modelByKey.values()].toSorted(collator.compare),
    itemTypes: [...itemTypes].toSorted(collator.compare),
    conditions: [...conditions].toSorted(collator.compare),
    categories: [...categories].toSorted(collator.compare),
    locations: [...locations].toSorted(collator.compare),
  };
}
