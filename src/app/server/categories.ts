import { KEYS, type CustomCategory } from '../../shared/keys';
import { computeCategoryUpdates } from '../logic/categoryUpdates';
import { computeFacets } from '../logic/facets';
import { lots } from './catalog';
import { getSetting, setSettings, type Key } from './settings';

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

  const entries: [Key, unknown][] = [[KEYS.customCategories, categories]];
  if (updates.lastCategory !== undefined) {
    entries.push([KEYS.lastCategory, updates.lastCategory]);
  }
  if (updates.view !== undefined) {
    entries.push([KEYS.view, updates.view]);
  }
  if (updates.savedSearches !== undefined) {
    entries.push([KEYS.savedSearches, updates.savedSearches]);
  }
  if (updates.hiddenCategories !== undefined) {
    entries.push([KEYS.hiddenCategories, updates.hiddenCategories]);
  }
  // One request, so another device never sees the categories without the filters that follow them.
  setSettings(entries);
}
