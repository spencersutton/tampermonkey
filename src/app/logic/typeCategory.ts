// Type-to-category dialog logic: naming, validating and choosing a custom
// category for an item type, and planning the resulting category changes.

import type { CustomCategory } from '../../shared/keys';
import { collator } from '../../shared/sortKey';
import {
  categoriesByValue,
  categoryIndex,
  categoryPath,
  compileCategories,
  customCategoryValue,
  isCustomCategory,
  newCategoryId,
} from './categoryTree';

/** Similar types offered as checkboxes. */
const SIMILAR_LIMIT = 12;

/** "drill bit set" -> "Drill Bit Sets" */
export function categoryName(type: string): string {
  const words = type.split(' ');
  const last = words.pop()!;
  let many = `${last}s`;
  if (/(ss|x|z|ch|sh)$/.test(last)) {
    many = `${last}es`;
  } else if (last.endsWith('s')) {
    many = last;
  } else if (/[^aeiou]y$/.test(last)) {
    many = `${last.slice(0, -1)}ies`;
  }
  return [...words, many].map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export function categoryError(
  mode: 'new' | 'add',
  existing: CustomCategory | undefined,
  name: string,
  cats: CustomCategory[],
  parent: string | null = null,
): string | null {
  if (mode === 'add') {
    return existing ? null : 'Pick a category';
  }
  const trimmed = name.trim();
  if (!trimmed) {
    return 'Name is required';
  }
  if (
    cats.some(
      c =>
        (c.parent ?? null) === (parent ?? null) && c.name.toLowerCase() === trimmed.toLowerCase(),
    )
  ) {
    return 'There’s already a category with this name – use “Add to existing”';
  }
  return null;
}

/** Words of a type worth comparing ("of", "and" and the like don't count). */
const typeWords = (t: string) =>
  t.split(/[\s/-]+/).filter(w => w.length > 2 && !['and', 'for', 'with'].includes(w));

/** Whether saving takes any of `types` from `c`. */
const loses = (c: CustomCategory, types: string[]) => c.types.some(t => types.includes(t));

/** `c` without `types`, retaining empty parents of child categories. */
function without(
  c: CustomCategory,
  types: string[],
  parentsInUse: ReadonlySet<string>,
): CustomCategory[] {
  const rest = c.types.filter(t => !types.includes(t));
  return rest.length || parentsInUse.has(customCategoryValue(c)) ? [{ ...c, types: rest }] : [];
}

/** Root site category value of `cat`, or null if top-level custom. */
function rootSiteCategory(cat: CustomCategory, cats: readonly CustomCategory[]): string | null {
  const byValue = categoriesByValue(cats);
  const seen = new Set([customCategoryValue(cat)]);
  let parent = cat.parent;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const p = byValue.get(parent);
    if (!p) {
      return isCustomCategory(parent) ? null : parent;
    }
    parent = p.parent;
  }
  return null;
}

/** Categories nested under the lot's site category first, then A–Z by full path. */
export function sortCategoryChoices(
  cats: CustomCategory[],
  siteValue: string,
  siteLabels?: ReadonlyMap<string, string>,
): CustomCategory[] {
  const near = (c: CustomCategory) => rootSiteCategory(c, cats) === siteValue;
  return cats.toSorted(
    (a, b) =>
      +near(b) - +near(a) ||
      collator.compare(categoryPath(a, cats, siteLabels), categoryPath(b, cats, siteLabels)),
  );
}

/**
 * Filter and rank category choices for the quick type-to-category menu. With an empty query, boosts
 * `preferredValue` (last used) then `currentValue` to the top. With a query, requires every
 * whitespace-separated word to match the full path and ranks exact/prefix/name matches ahead of
 * ancestor-path matches.
 */
export function filterCategoryChoices(
  choices: readonly CustomCategory[],
  query: string,
  cats: readonly CustomCategory[],
  siteLabels?: ReadonlyMap<string, string>,
  preferredValue?: string | null,
  currentValue?: string | null,
): CustomCategory[] {
  const trimmed = query.trim().toLowerCase();
  const tokens = trimmed ? trimmed.split(/\s+/) : [];
  if (!tokens.length) {
    const boost = (c: CustomCategory) => {
      const v = customCategoryValue(c);
      if (preferredValue && v === preferredValue) {
        return 0;
      }
      if (currentValue && v === currentValue) {
        return 1;
      }
      return 2;
    };
    return choices.toSorted((a, b) => boost(a) - boost(b));
  }
  const ranked: { cat: CustomCategory; tier: number; preferred: boolean; index: number }[] = [];
  for (const [index, cat] of choices.entries()) {
    const path = categoryPath(cat, cats, siteLabels).toLowerCase();
    if (!tokens.every(tok => path.includes(tok))) {
      continue;
    }
    const name = cat.name.trim().toLowerCase();
    let tier = 3;
    if (name === trimmed) {
      tier = 0;
    } else if (name.startsWith(trimmed)) {
      tier = 1;
    } else if (tokens.every(tok => name.includes(tok))) {
      tier = 2;
    }
    ranked.push({
      cat,
      tier,
      preferred: Boolean(preferredValue && customCategoryValue(cat) === preferredValue),
      index,
    });
  }
  return ranked
    .toSorted((a, b) => a.tier - b.tier || +b.preferred - +a.preferred || a.index - b.index)
    .map(r => r.cat);
}

export function defaultCategoryName(type: string): string {
  return categoryName(type);
}

export function defaultCategoryParent(
  current: CustomCategory | undefined,
  siteValue: string,
): string | null {
  return current ? customCategoryValue(current) : siteValue || null;
}

/** Other item types sharing a word with `type`, those sharing its head word first. */
export function findSimilarTypes(lots: Lot[], type: string) {
  const words = typeWords(type);
  const head = words.at(-1);
  const counts = Map.groupBy(
    lots.filter(
      l => l.itemType && l.itemType !== type && typeWords(l.itemType).some(w => words.includes(w)),
    ),
    l => l.itemType!,
  );
  return counts
    .entries()
    .map(([t, ls]) => ({ t, count: ls.length, head: typeWords(t).at(-1) === head }))
    .toArray()
    .toSorted((a, b) => +b.head - +a.head || b.count - a.count || a.t.localeCompare(b.t))
    .slice(0, SIMILAR_LIMIT);
}

/** Compute the resulting custom categories and matched lots for TypeCategory. */
export function planTypeCategory({
  cats,
  mode,
  existing,
  name,
  parent = null,
  type,
  extra,
  lots,
}: {
  cats: CustomCategory[];
  mode: 'new' | 'add';
  existing: CustomCategory | undefined;
  name: string;
  parent?: string | null;
  type: string;
  extra: string[];
  lots: Lot[];
}) {
  const types = [type, ...extra];
  const losing = cats.filter(c => c !== existing && loses(c, types));
  const parentsInUse = new Set<string>();
  for (const c of cats) {
    if ((!losing.includes(c) || c.types.some(t => !types.includes(t))) && c.parent) {
      parentsInUse.add(c.parent);
    }
  }
  if (mode === 'new' && parent) {
    parentsInUse.add(parent);
  }
  const next = cats.flatMap(c => {
    if (c === existing) {
      return [{ ...c, types: [...c.types, ...types].toUnique() }];
    }
    return losing.includes(c) ? without(c, types, parentsInUse) : [c];
  });
  if (mode === 'new') {
    next.push({
      id: newCategoryId(),
      name: name.trim(),
      ...(parent ? { parent } : {}),
      types,
    });
  }
  let target = -1;
  if (existing) {
    const existingVal = customCategoryValue(existing);
    target = next.findIndex(c => customCategoryValue(c) === existingVal);
  } else if (mode === 'new') {
    target = next.length - 1;
  }
  const compiled = compileCategories(next);
  const taken = target < 0 ? [] : lots.filter(l => categoryIndex(l, compiled) === target);
  return { next, target, taken, losing, types };
}
