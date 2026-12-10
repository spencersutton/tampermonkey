import { KEYS, type CustomCategory } from '../../shared/keys';
import { computeCategoryUpdates } from '../logic/categoryUpdates';
import { computeFacets } from '../logic/facets';
import { lots } from './catalog';
import { getSetting, setSetting } from './settings';

/** Save categories and update filters for renamed or removed categories. */
export function saveCustomCategories(
  categories: CustomCategory[],
  renames: ReadonlyMap<string, string | null> = new Map(),
) {
  const openLots = lots.peek();
  const facets = openLots.size
    ? computeFacets(openLots.values(), Temporal.Now.instant().epochMilliseconds, categories)
    : undefined;
  const updates = computeCategoryUpdates(
    categories,
    renames,
    {
      customCategories: getSetting(KEYS.customCategories),
      lastCategory: getSetting(KEYS.lastCategory),
      view: getSetting(KEYS.view),
      savedSearches: getSetting(KEYS.savedSearches),
      hiddenCategories: getSetting(KEYS.hiddenCategories),
    },
    facets,
  );

  setSetting(KEYS.customCategories, categories);
  if (updates.lastCategory !== undefined) {
    setSetting(KEYS.lastCategory, updates.lastCategory);
  }
  if (updates.view !== undefined) {
    setSetting(KEYS.view, updates.view);
  }
  if (updates.savedSearches !== undefined) {
    setSetting(KEYS.savedSearches, updates.savedSearches);
  }
  if (updates.hiddenCategories !== undefined) {
    setSetting(KEYS.hiddenCategories, updates.hiddenCategories);
  }
}
