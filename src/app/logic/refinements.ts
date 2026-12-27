import { AttrKey } from '../../shared/attrs';
import * as format from '../../shared/format';
import type { CustomCategory } from '../../shared/keys';
import { groupCategories, groupFacets, type CategoryGroup } from './categories';
import { categoriesByValue, isCustomCategory } from './categoryTree';
import type { Facets } from './facets';
import { ENDING, MINE, type ViewState } from './viewState';

export interface Chip {
  key: string;
  label: string;
  remove: Partial<ViewState>;
}

export interface BreadcrumbStep {
  key: string;
  label: string;
  /** View patch selecting this ancestor category, or null for the current step. */
  select: Partial<ViewState> | null;
}

export interface CategoryBreadcrumb {
  key: string;
  steps: BreadcrumbStep[];
  remove: Partial<ViewState>;
}

/**
 * Active category selections as breadcrumb trails, where each ancestor step selects that
 * intermediate category branch and the final step is the active selection.
 */
export function categoryBreadcrumbs(
  v: ViewState,
  facets: Facets,
  customCategories: readonly CustomCategory[] = [],
): CategoryBreadcrumb[] {
  if (!v.categories.length) {
    return [];
  }
  const groups = groupCategories(facets);
  const groupByValue = new Map<string, CategoryGroup>();
  const indexGroups = (list: readonly CategoryGroup[]) => {
    for (const g of list) {
      groupByValue.set(g.facet.value, g);
      indexGroups(g.subs);
    }
  };
  indexGroups(groups);

  // A parent category gets one breadcrumb only when all its subcategories are selected;
  // otherwise each selected subcategory gets its own trail.
  const pending = v.categories.toSet();
  const breadcrumbs: CategoryBreadcrumb[] = [];
  const addGroup = (g: CategoryGroup, ancestors: BreadcrumbStep[] = []) => {
    const { value, label } = g.facet;
    const values = groupFacets(g).map(f => f.value);
    const selfStep: BreadcrumbStep = {
      key: `cat:${value}`,
      label,
      select: { categories: values },
    };
    if (!g.subs.length || values.every(x => pending.has(x))) {
      if (pending.has(value)) {
        for (const x of values) {
          pending.delete(x);
        }
        breadcrumbs.push({
          key: `cat:${value}`,
          steps: [...ancestors, { key: `cat:${value}`, label, select: null }],
          remove: { categories: v.categories.filter(x => !values.includes(x)) },
        });
      }
      return;
    }
    const nextAncestors = [...ancestors, selfStep];
    if (pending.has(value)) {
      pending.delete(value);
      breadcrumbs.push({
        key: `cat:${value}`,
        steps: [...nextAncestors, { key: `cat:${value}:other`, label: 'Other', select: null }],
        remove: { categories: v.categories.filter(x => x !== value) },
      });
    }
    for (const sub of g.subs) {
      addGroup(sub, nextAncestors);
    }
  };
  for (const g of groups) {
    addGroup(g);
  }

  // Selections with no open lots right now: recover names and clickable ancestors from
  // customCategories / siteCategories when possible.
  if (pending.size > 0) {
    const byCustom = categoriesByValue(customCategories);
    const allFacets = [...facets.categories, ...facets.siteCategories];
    const siteLabels = new Map(facets.siteCategories.map(f => [f.value, f.label]));
    const hasPendingAncestor = (value: string) => {
      const seen = new Set([value]);
      let parent = isCustomCategory(value) ? byCustom.get(value)?.parent : undefined;
      while (parent && !seen.has(parent)) {
        if (pending.has(parent)) {
          return true;
        }
        seen.add(parent);
        parent = isCustomCategory(parent) ? byCustom.get(parent)?.parent : undefined;
      }
      return false;
    };
    const descendantsInPending = (root: string): string[] => {
      const drop = [root];
      for (const candidate of pending) {
        if (candidate === root || !isCustomCategory(candidate)) {
          continue;
        }
        const seen = new Set([candidate]);
        let parent = byCustom.get(candidate)?.parent;
        while (parent && !seen.has(parent)) {
          if (parent === root) {
            drop.push(candidate);
            break;
          }
          seen.add(parent);
          parent = isCustomCategory(parent) ? byCustom.get(parent)?.parent : undefined;
        }
      }
      return drop;
    };

    for (const c of pending) {
      if (hasPendingAncestor(c)) {
        continue;
      }
      const custom = isCustomCategory(c) ? byCustom.get(c) : undefined;
      if (!custom) {
        const label = allFacets.find(f => f.value === c)?.label ?? c;
        breadcrumbs.push({
          key: `cat:${c}`,
          steps: [{ key: `cat:${c}`, label, select: null }],
          remove: { categories: v.categories.filter(x => x !== c) },
        });
        continue;
      }
      const chain: { value: string; label: string }[] = [];
      const seen = new Set([c]);
      let parent = custom.parent;
      while (parent && !seen.has(parent)) {
        seen.add(parent);
        const pCustom = isCustomCategory(parent) ? byCustom.get(parent) : undefined;
        if (pCustom) {
          chain.push({ value: parent, label: pCustom.name.trim() });
          parent = pCustom.parent;
        } else {
          const g = groupByValue.get(parent);
          const label = g?.facet.label ?? siteLabels.get(parent);
          if (label) {
            chain.push({ value: parent, label });
          }
          break;
        }
      }
      const drop = descendantsInPending(c);
      const steps: BreadcrumbStep[] = [
        ...chain.toReversed().map(({ value, label }) => {
          const g = groupByValue.get(value);
          return {
            key: `cat:${value}`,
            label,
            select: { categories: g ? groupFacets(g).map(f => f.value) : [value] },
          };
        }),
        { key: `cat:${c}`, label: custom.name.trim(), select: null },
      ];
      breadcrumbs.push({
        key: `cat:${c}`,
        steps,
        remove: { categories: v.categories.filter(x => !drop.includes(x)) },
      });
    }
  }

  return breadcrumbs;
}

/** One chip per active non-category filter, each removing just that selection. */
export function chipsFor(v: ViewState, facets: Facets): Chip[] {
  const labelOf = <T>(list: { value: T; label: string }[], value: T) =>
    list.find(f => f.value === value)?.label ?? String(value);
  const without = <T>(list: T[], value: T) => list.filter(x => x !== value);
  const money = (n: number) => `$${format.num(n)}`;
  const chips: Chip[] = [];
  if (v.search.trim()) {
    chips.push({ key: 'search', label: `“${v.search.trim()}”`, remove: { search: '' } });
  }
  for (const t of v.types) {
    chips.push({ key: `type:${t}`, label: t, remove: { types: without(v.types, t) } });
  }
  for (const t of v.excludedTypes) {
    chips.push({
      key: `exType:${t}`,
      label: `Hide: ${t}`,
      remove: { excludedTypes: without(v.excludedTypes, t) },
    });
  }
  for (const b of v.brands) {
    chips.push({
      key: `brand:${b}`,
      label: labelOf(facets.brands, b),
      remove: { brands: without(v.brands, b) },
    });
  }
  for (const m of v.models) {
    chips.push({
      key: `model:${m}`,
      label: `Model: ${labelOf(facets.models, m)}`,
      remove: { models: without(v.models, m) },
    });
  }
  for (const rating of v.brandRatings) {
    chips.push({
      key: `brandRating:${rating}`,
      label: `Brand: ${labelOf(facets.brandRatings, rating)}`,
      remove: { brandRatings: without(v.brandRatings, rating) },
    });
  }
  for (const a of v.attrs) {
    const group = facets.attrs.find(g => g.facets.some(f => f.value === a));
    const item = group?.facets.find(f => f.value === a);
    let label = a;
    if (group && item) {
      label = `${group.label}: ${item.label}`;
    } else if (AttrKey.isNone(a)) {
      const parsed = AttrKey.parse(a);
      if (parsed) {
        label = `${parsed.name}: None`;
      }
    }
    chips.push({
      key: `attr:${a}`,
      label,
      remove: { attrs: without(v.attrs, a) },
    });
  }
  for (const c of v.conditions) {
    chips.push({
      key: `cond:${c}`,
      label: labelOf(facets.conditions, c),
      remove: { conditions: without(v.conditions, c) },
    });
  }
  for (const l of v.locations) {
    chips.push({
      key: `loc:${l}`,
      label: l,
      remove: { locations: without(v.locations, l) },
    });
  }
  if (v.transferable) {
    chips.push({
      key: 'transferable',
      label: 'Transferable only',
      remove: { transferable: false },
    });
  }
  if (v.priceMin != null || v.priceMax != null) {
    let label = `Bid ${money(v.priceMin ?? 0)} – ${money(v.priceMax ?? 0)}`;
    if (v.priceMin == null) {
      label = `Bid ≤ ${money(v.priceMax ?? 0)}`;
    } else if (v.priceMax == null) {
      label = `Bid ≥ ${money(v.priceMin)}`;
    }
    chips.push({ key: 'price', label, remove: { priceMin: null, priceMax: null } });
  }
  if (v.totalMax != null) {
    chips.push({ key: 'total', label: `Total ≤ ${money(v.totalMax)}`, remove: { totalMax: null } });
  }
  if (v.retailMin != null) {
    chips.push({
      key: 'retail',
      label: `Retail ≥ ${money(v.retailMin)}`,
      remove: { retailMin: null },
    });
  }
  if (v.retailPctMax != null) {
    chips.push({
      key: 'retailPctMax',
      label: `≤ ${format.num(v.retailPctMax)}% of retail`,
      remove: { retailPctMax: null },
    });
  }
  if (v.noBids) {
    chips.push({ key: 'noBids', label: 'No bids', remove: { noBids: false } });
  }
  if (v.hasPastSales) {
    chips.push({ key: 'hasPastSales', label: 'Has past sales', remove: { hasPastSales: false } });
  }
  if (v.multiUnit) {
    chips.push({ key: 'multiUnit', label: 'Multi-unit (Qty > 1)', remove: { multiUnit: false } });
  }
  if (v.excludeWatchlisted) {
    chips.push({
      key: 'excludeWatchlisted',
      label: 'Exclude watchlisted',
      remove: { excludeWatchlisted: false },
    });
  }
  if (v.ending) {
    chips.push({
      key: 'ending',
      label: `Ending ${ENDING[v.ending].label.toLowerCase()}`,
      remove: { ending: '' },
    });
  }
  if (v.mine) {
    chips.push({ key: 'mine', label: MINE[v.mine].label, remove: { mine: '' } });
  }
  return chips;
}
