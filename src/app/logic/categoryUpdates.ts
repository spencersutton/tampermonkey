// Propagating custom category renames, deletes and reparenting across saved
// settings (last category, current view, saved searches, hidden categories).

import type { CustomCategory } from '../../shared/keys';
import { categorySelection } from './categories';
import {
  categoriesByValue,
  customCategoryValue,
  isAncestorOrSelf,
  isCustomCategory,
} from './categoryTree';
import type { Facets } from './facets';
import type { SavedSearch } from './savedSearches';
import { normalizeView, type ViewState } from './viewState';

export interface CategorySettingsSnapshot {
  customCategories: CustomCategory[];
  lastCategory: string | null;
  view: unknown;
  savedSearches: SavedSearch[];
  hiddenCategories?: string[];
}

export interface CategorySettingsUpdates {
  lastCategory?: string | null;
  view?: ViewState;
  savedSearches?: SavedSearch[];
  hiddenCategories?: string[];
}

const toFilterValue = (v: string) => (isCustomCategory(v) ? v : customCategoryValue(v));

/** Compute setting updates needed when custom categories are renamed, removed or reparented. */
export function computeCategoryUpdates(
  categories: CustomCategory[],
  renames: ReadonlyMap<string, string | null>,
  snapshot: CategorySettingsSnapshot,
  facets?: Facets,
): CategorySettingsUpdates {
  const values = categories.map(customCategoryValue).toSet();
  const byValue = new Map<string, string | null>(
    snapshot.customCategories
      .map(customCategoryValue)
      .filter(v => !values.has(v))
      .map(v => [v, null] as const),
  );
  for (const [from, to] of renames) {
    const fromVal = toFilterValue(from);
    const toVal = to == null ? null : toFilterValue(to);
    if (fromVal !== toVal) {
      byValue.set(fromVal, toVal);
    }
  }

  const fix = (cats: string[]) =>
    cats.flatMap(v => {
      const next = byValue.get(v);
      if (next === undefined) {
        return [v];
      }
      return next === null ? [] : [next];
    });

  const updates: CategorySettingsUpdates = {};
  let nextHidden = snapshot.hiddenCategories;
  if (snapshot.hiddenCategories?.length) {
    const cleaned = fix(snapshot.hiddenCategories).toUnique();
    if (
      cleaned.length !== snapshot.hiddenCategories.length ||
      cleaned.some((v, i) => v !== snapshot.hiddenCategories![i])
    ) {
      updates.hiddenCategories = cleaned;
      nextHidden = cleaned;
    }
  }

  if (byValue.size) {
    if (snapshot.lastCategory != null) {
      const lastVal = toFilterValue(snapshot.lastCategory);
      if (byValue.has(lastVal)) {
        updates.lastCategory = byValue.get(lastVal) ?? null;
      }
    }

    if (snapshot.view != null) {
      const view = normalizeView(snapshot.view);
      const deletedInView = view.categories.filter(v => byValue.get(v) === null);
      let nextCategories = fix(view.categories);
      if (deletedInView.length) {
        const oldByValue = categoriesByValue(snapshot.customCategories);
        const oldParentOf = (v: string) => oldByValue.get(v)?.parent;
        const deletedSet = deletedInView.toSet();
        // Only fall back to the parent when the whole active selection lived inside the deleted
        // category (or its descendants), not when an ancestor or unrelated category stays selected.
        const allInsideDeleted = view.categories.every(
          v => deletedSet.has(v) || deletedInView.some(d => isAncestorOrSelf(v, d, oldParentOf)),
        );
        if (allInsideDeleted) {
          const survivingParent = (v: string): string | null => {
            const seen = new Set([v]);
            let cur = oldParentOf(v);
            while (cur && !seen.has(cur)) {
              seen.add(cur);
              if (!isCustomCategory(cur)) {
                return cur;
              }
              if (isAncestorOrSelf(cur, v, oldParentOf)) {
                return null;
              }
              const mapped = byValue.get(cur);
              if (mapped === undefined) {
                return oldByValue.has(cur) ? cur : null;
              }
              if (mapped !== null) {
                return mapped;
              }
              cur = oldParentOf(cur);
            }
            return null;
          };
          const parents = deletedInView
            .map(survivingParent)
            .filter((p): p is string => p != null)
            .toUnique();
          if (parents.length) {
            nextCategories = parents
              .flatMap(p => (facets ? categorySelection(p, facets, nextHidden) : [p]))
              .toUnique();
          }
        }
      }
      updates.view = { ...view, categories: nextCategories };
    }

    updates.savedSearches = snapshot.savedSearches.map(s => ({
      ...s,
      view: { ...s.view, categories: fix(normalizeView(s.view).categories) },
    }));
  }

  return updates;
}
