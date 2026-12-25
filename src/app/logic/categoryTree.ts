// Custom category hierarchy: filter values, display paths, ancestry, pinned
// attributes and which category each lot falls into.

import type { CustomCategory } from '../../shared/keys';
import { byCode, collator } from '../../shared/sortKey';
import { memoLast } from './util';

/** Prefix that keeps custom category values apart from the site's. */
const CUSTOM_PREFIX = 'custom:';

/** Separator used when formatting a category's ancestor path as a single label. */
export const CATEGORY_PATH_SEP = ' › ';

/**
 * Candidate display labels for a category path from full down to eliding top levels: e.g. "A › B ›
 * C" -> ["A › B › C", "… › B › C", "… › C"].
 */
export function elidedCategoryLabels(label: string): string[] {
  const parts = label.split(CATEGORY_PATH_SEP);
  if (parts.length <= 1) {
    return [label];
  }
  const candidates = [label];
  for (let i = 1; i < parts.length; i++) {
    candidates.push(`…${CATEGORY_PATH_SEP}${parts.slice(i).join(CATEGORY_PATH_SEP)}`);
  }
  return candidates;
}

/**
 * Pick the least-elided category label that fits within `maxWidth`, falling back to the leaf-only
 * elided form if even that exceeds `maxWidth`.
 */
export function fitCategoryLabel(
  label: string,
  maxWidth: number,
  measure: (text: string) => number,
): string {
  const candidates = elidedCategoryLabels(label);
  for (const candidate of candidates) {
    if (measure(candidate) <= maxWidth) {
      return candidate;
    }
  }
  return candidates.at(-1) ?? label;
}

/** Generate a short unique id for a new custom category. */
export function newCategoryId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/** Stable identifier for a custom category (falls back to `name` for legacy entries). */
export const categoryId = (c: Pick<CustomCategory, 'id' | 'name'>) => c.id ?? c.name;

/** Filter value of a custom category (accepts either a category object or an id/name string). */
export const customCategoryValue = (cat: string | Pick<CustomCategory, 'id' | 'name'>) =>
  CUSTOM_PREFIX + (typeof cat === 'string' ? cat : categoryId(cat));

/** Whether a category value is one of my custom categories. */
export const isCustomCategory = (value: string) => value.startsWith(CUSTOM_PREFIX);

/** Custom categories keyed by their filter value. */
export const categoriesByValue = (cats: readonly CustomCategory[]) =>
  new Map(cats.map(c => [customCategoryValue(c), c]));

/** Full display path for a custom category, e.g. "Tools › Drills › Cordless". */
export function categoryPath(
  cat: CustomCategory,
  cats: readonly CustomCategory[],
  siteLabels?: ReadonlyMap<string, string>,
  byValue?: ReadonlyMap<string, CustomCategory>,
): string {
  const map = byValue ?? categoriesByValue(cats);
  const parts = [cat.name.trim()];
  const seen = new Set([customCategoryValue(cat)]);
  let parent = cat.parent;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const p = map.get(parent);
    if (p) {
      parts.push(p.name.trim());
      parent = p.parent;
    } else {
      const siteLabel = siteLabels?.get(parent);
      if (siteLabel) {
        parts.push(siteLabel);
      }
      break;
    }
  }
  return parts.toReversed().join(CATEGORY_PATH_SEP);
}

/** Whether `target` is `node` or an ancestor of `node` via `parentOf`, preventing cycles. */
export function isAncestorOrSelf(
  node: string,
  target: string,
  parentOf: (v: string) => string | undefined,
): boolean {
  let cur: string | undefined = node;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    if (cur === target) {
      return true;
    }
    seen.add(cur);
    cur = parentOf(cur);
  }
  return false;
}

export interface CompiledCategories {
  byType: Map<string, number>; // item type -> original index of the alphabetically first matching category
  byValue: Map<string, CustomCategory>;
}

/** Compare category names in the same order used for display and matching. */
export function compareCategoryNames(a: string, b: string): number {
  const left = a.trim();
  const right = b.trim();
  return collator.compare(left, right) || byCode(left, right);
}

/** Custom categories ready for categoryIndex(). */
export function compileCategories(cats: CustomCategory[]): CompiledCategories {
  const byType = new Map<string, number>();
  const byValue = categoriesByValue(cats);
  const ordered = cats
    .map((category, index) => ({ category, index, path: categoryPath(category, cats) }))
    .toSorted((a, b) => compareCategoryNames(a.path, b.path));
  for (const { category: c, index: i } of ordered) {
    for (const t of c.types) {
      byType.getOrInsert(t, i);
    }
  }
  return { byType, byValue };
}

/**
 * Index of the lot's custom category, or -1 for none. The alphabetically first category listing the
 * lot's item type wins.
 */
export function categoryIndex(lot: Lot, { byType }: CompiledCategories): number {
  const t = lot.itemType;
  return t != null ? (byType.get(t) ?? -1) : -1;
}

/** CompileCategories() for the latest category list, reused until it changes. */
export const compiledCategories = memoLast(compileCategories);

/** Build a lookup map of site category value -> label from an iterable of lots. */
export function siteCategoryLabels(lots: Iterable<Lot>): Map<string, string> {
  const labels = new Map<string, string>();
  for (const lot of lots) {
    if (!labels.has(lot.category.value)) {
      labels.set(lot.category.value, lot.category.label);
    }
  }
  return labels;
}

const normCatKey = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

interface PreparedCategoryInfo {
  value: string;
  label: string;
  rawKeys: string[];
  normKeys: ReadonlySet<string>;
}

const preparedCategoryTable = memoLast(
  (cats: CustomCategory[], siteLabels: ReadonlyMap<string, string> | undefined) => {
    const compiled = compiledCategories(cats);
    const info: PreparedCategoryInfo[] = cats.map(c => {
      const raw = new Set<string>();
      const seen = new Set<string>();
      let cur: CustomCategory = c;
      for (;;) {
        const val = customCategoryValue(cur);
        if (seen.has(val)) {
          break;
        }
        seen.add(val);
        raw.add(val);
        const name = cur.name.trim();
        if (name) {
          raw.add(name);
        }
        const barePath = categoryPath(cur, cats, undefined, compiled.byValue);
        if (barePath) {
          raw.add(barePath);
        }
        if (siteLabels) {
          const fullPath = categoryPath(cur, cats, siteLabels, compiled.byValue);
          if (fullPath) {
            raw.add(fullPath);
          }
        }
        const parent = cur.parent;
        if (!parent) {
          break;
        }
        const parentCat = compiled.byValue.get(parent);
        if (parentCat) {
          cur = parentCat;
        } else {
          raw.add(parent);
          const siteLabel = siteLabels?.get(parent);
          if (siteLabel) {
            raw.add(siteLabel);
          }
          break;
        }
      }
      const rawKeys = [...raw];
      const normKeys = new Set(rawKeys.map(normCatKey).filter(Boolean));
      return {
        value: customCategoryValue(c),
        label: categoryPath(c, cats, siteLabels, compiled.byValue),
        rawKeys,
        normKeys,
      };
    });
    const siteKeyCache = new Map<string, ReadonlySet<string>>();
    return { compiled, info, siteKeyCache };
  },
);

/**
 * O(1) lookup of normalized category keys for `lot` (precomputed per custom category + cached per
 * site category), suitable for tight inner loops across thousands of lots.
 */
export function categoryNormalizedKeySet(
  lot: Lot,
  cats: CustomCategory[],
  siteLabels?: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  const table = preparedCategoryTable(cats, siteLabels);
  const idx = categoryIndex(lot, table.compiled);
  if (idx >= 0) {
    const entry = table.info[idx]!;
    if (siteLabels) {
      return entry.normKeys;
    }
    const fallback = new Map([[lot.category.value, lot.category.label]]);
    const full = categoryPath(cats[idx]!, cats, fallback, table.compiled.byValue);
    const normFull = normCatKey(full);
    if (!normFull || entry.normKeys.has(normFull)) {
      return entry.normKeys;
    }
    const merged = new Set(entry.normKeys);
    merged.add(normFull);
    merged.add(normCatKey(lot.category.label));
    return merged;
  }
  const cacheKey = `${lot.category.value}\0${lot.category.label}`;
  let hit = table.siteKeyCache.get(cacheKey);
  if (!hit) {
    const set = new Set<string>();
    const v = normCatKey(lot.category.value);
    const l = normCatKey(lot.category.label);
    if (v) {
      set.add(v);
    }
    if (l) {
      set.add(l);
    }
    hit = set;
    table.siteKeyCache.set(cacheKey, hit);
  }
  return hit;
}

/**
 * Every category identifier, name, and display path that matches `lot` in the category tree: if
 * `lot` is in a custom category, includes that category and its ancestors (by value, name, and
 * path); otherwise includes the lot's site category value and label.
 */
export function categoryMatchKeys(
  lot: Lot,
  cats: CustomCategory[],
  siteLabels?: ReadonlyMap<string, string>,
): string[] {
  const table = preparedCategoryTable(cats, siteLabels);
  const idx = categoryIndex(lot, table.compiled);
  if (idx < 0) {
    return [lot.category.value, lot.category.label];
  }
  const entry = table.info[idx]!;
  if (siteLabels) {
    return entry.rawKeys;
  }
  const fallback = new Map([[lot.category.value, lot.category.label]]);
  const full = categoryPath(cats[idx]!, cats, fallback, table.compiled.byValue);
  if (!full || entry.rawKeys.includes(full)) {
    return entry.rawKeys;
  }
  return [...entry.rawKeys, full, lot.category.label];
}

/** The lot's category: its custom category (see categoryIndex) if any, else the site's. */
export function categoryOf(
  lot: Lot,
  cats: CustomCategory[],
  siteLabels?: ReadonlyMap<string, string>,
): Lot['category'] {
  const table = preparedCategoryTable(cats, siteLabels);
  const idx = categoryIndex(lot, table.compiled);
  if (idx < 0) {
    return lot.category;
  }
  if (siteLabels) {
    const entry = table.info[idx]!;
    return { value: entry.value, label: entry.label };
  }
  const c = cats[idx]!;
  const labels = new Map([[lot.category.value, lot.category.label]]);
  return {
    value: customCategoryValue(c),
    label: categoryPath(c, cats, labels, table.compiled.byValue),
  };
}

/**
 * Canonical lowercase attribute group keys pinned for the currently selected categories.
 *
 * When a parent category is selected (so `selected` includes it and its descendants), only the
 * top-level selected categories and their ancestors contribute pinned attributes — descendant-only
 * pins don't leak upward, while parent pins are inherited downward when a subcategory is selected.
 */
export function pinnedAttrsForCategories(
  selected: readonly string[],
  customCategories: readonly CustomCategory[],
): string[] {
  if (!selected.length || !customCategories.length) {
    return [];
  }
  const byValue = categoriesByValue(customCategories);
  const selectedSet = new Set(selected);
  const pinned = new Set<string>();
  for (const val of selected) {
    const parent = isCustomCategory(val) ? byValue.get(val)?.parent : undefined;
    if (parent && selectedSet.has(parent)) {
      continue;
    }
    let cur: string | undefined = val;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const cat: CustomCategory | undefined = isCustomCategory(cur) ? byValue.get(cur) : undefined;
      if (cat?.pinnedAttrs) {
        for (const attr of cat.pinnedAttrs) {
          const clean = attr.trim().toLowerCase();
          if (clean) {
            pinned.add(clean);
          }
        }
      }
      cur = cat?.parent;
    }
  }
  return [...pinned];
}
