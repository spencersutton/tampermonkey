// Category filter tree: nesting category facets under their parents, selecting
// a branch, and the tree's collapse state.

import { collator } from '../../shared/sortKey';
import { isAncestorOrSelf, isCustomCategory } from './categoryTree';
import type { Facet, Facets } from './facets';

/** Unique site categories present in `lots`, sorted A–Z by label. */
export function siteCategoriesFromLots(lots: readonly Lot[]): { value: string; label: string }[] {
  const byValue = new Map<string, string>();
  for (const lot of lots) {
    if (!byValue.has(lot.category.value)) {
      byValue.set(lot.category.value, lot.category.label);
    }
  }
  return Array.from(byValue, ([value, label]) => ({ value, label })).toSorted((a, b) =>
    collator.compare(a.label, b.label),
  );
}

// ---------------------------------------------------------------------------
// Category tree grouping
// ---------------------------------------------------------------------------

/** A category filter row, with its child custom categories nested under it. */
export interface CategoryGroup {
  facet: Facet<string>;
  subs: CategoryGroup[];
}

/** Nest custom categories under their declared parent site or custom category. */
export function groupCategories({ categories, siteCategories }: Facets): CategoryGroup[] {
  const all = new Map(
    [...siteCategories.map(f => ({ ...f, count: 0 })), ...categories].map(f => [f.value, f]),
  );
  const groups = new Map(
    all.entries().map(([value, facet]): [string, CategoryGroup] => [value, { facet, subs: [] }]),
  );
  const parentOf = (v: string) => all.get(v)?.parent;
  const top: CategoryGroup[] = [];
  for (const f of categories) {
    const group = groups.get(f.value)!;
    if (
      isCustomCategory(f.value) &&
      f.parent &&
      groups.has(f.parent) &&
      !isAncestorOrSelf(f.parent, f.value, parentOf)
    ) {
      groups.get(f.parent)!.subs.push(group);
    } else {
      top.push(group);
    }
  }
  // A site category whose lots all moved into subcategories still heads them.
  for (const p of siteCategories) {
    const group = groups.get(p.value)!;
    if (group.subs.length && !top.includes(group)) {
      top.push(group);
    }
  }
  const sort = (rows: CategoryGroup[]): CategoryGroup[] =>
    rows
      .toSorted((a, b) => collator.compare(a.facet.label, b.facet.label))
      .map(g => ({ ...g, subs: sort(g.subs) }));
  return sort(top);
}

/** A group's own category and all its subcategories, nested ones included. */
export const groupFacets = (g: CategoryGroup): Facet<string>[] => [
  g.facet,
  ...g.subs.flatMap(groupFacets),
];

/** Filter values for selecting a category: itself plus any nested subcategories. */
export function categorySelection(value: string, facets: Facets): string[] {
  const find = (groups: readonly CategoryGroup[]): CategoryGroup | null => {
    for (const g of groups) {
      if (g.facet.value === value) {
        return g;
      }
      const sub = find(g.subs);
      if (sub) {
        return sub;
      }
    }
    return null;
  };
  const group = find(groupCategories(facets));
  return group ? groupFacets(group).map(f => f.value) : [value];
}

const CATEGORY_COLLAPSE_PREFIX = 'cat:';
export const CATEGORY_MENU_COLLAPSE_ID = 'f-category';

export const categoryCollapseId = (value: string) => `${CATEGORY_COLLAPSE_PREFIX}${value}`;

/** Collapse ids of a group and all its expandable descendants. */
const expandableCategories = (g: CategoryGroup): string[] =>
  g.subs.length ? [categoryCollapseId(g.facet.value), ...g.subs.flatMap(expandableCategories)] : [];

/** Return `current` with every expandable category collapsed (`value = true`) or expanded (`false`). */
export function collapsedCategoriesUpdate(
  current: Record<string, boolean>,
  facets: Facets,
  value: boolean,
): Record<string, boolean> {
  const next = { ...current };
  for (const id of groupCategories(facets).flatMap(expandableCategories)) {
    next[id] = value;
  }
  if (!value) {
    next[CATEGORY_MENU_COLLAPSE_ID] = false;
  }
  return next;
}

/** Collapse ids of categories that are currently focused (active, or ancestors of an active one). */
export function focusedCategoryCollapseIds(
  groups: readonly CategoryGroup[],
  selected: readonly string[],
): Set<string> {
  const focused = new Set<string>();
  if (selected.length === 0) {
    return focused;
  }
  const selectedSet = selected.toSet();
  const walk = (list: readonly CategoryGroup[]) => {
    for (const g of list) {
      if (g.subs.length === 0) {
        continue;
      }
      const values = groupFacets(g).map(f => f.value);
      const exact = values.length === selectedSet.size && values.every(v => selectedSet.has(v));
      if (exact) {
        focused.add(categoryCollapseId(g.facet.value));
      } else if (values.some(v => selectedSet.has(v))) {
        focused.add(categoryCollapseId(g.facet.value));
        walk(g.subs);
      }
    }
  };
  walk(groups);
  return focused;
}

/**
 * Sync category tree collapse state with the current selection: collapse unfocused categories and
 * expand focused ones so the active filter is visible. Leaves state untouched while the Category
 * menu itself is collapsed, and returns `collapsed` itself if nothing changed.
 */
export function syncCategoryCollapse(
  collapsed: Record<string, boolean>,
  groups: readonly CategoryGroup[],
  selected: readonly string[],
): Record<string, boolean> {
  if (collapsed[CATEGORY_MENU_COLLAPSE_ID]) {
    return collapsed;
  }
  const focused = focusedCategoryCollapseIds(groups, selected);
  let changed = false;
  const next: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(collapsed)) {
    if (key.startsWith(CATEGORY_COLLAPSE_PREFIX) && !focused.has(key)) {
      if (!value) {
        changed = true;
      }
      continue;
    }
    next[key] = value;
  }
  for (const id of focused) {
    if (next[id] !== false) {
      next[id] = false;
      changed = true;
    }
  }
  return changed ? next : collapsed;
}
