// Category editor logic: drafts of custom categories, validation, tree order,
// and which lots each draft would take.

import type { CustomCategory } from '../../shared/keys';
import {
  categoryIndex,
  compareCategoryNames,
  compileCategories,
  customCategoryValue,
  isAncestorOrSelf,
  isCustomCategory,
} from './categoryTree';

/** A category being edited; `from` is its saved filter value (null if new). */
export interface CategoryDraft {
  key: number;
  id: string;
  from: string | null;
  name: string;
  parent: string | null;
  types: string[];
  pinnedAttrs?: string[];
}

export const draftValue = (d: Pick<CategoryDraft, 'id'>) => customCategoryValue(d.id);

/** Normalize and deduplicate a list of pinned attribute group keys. */
export const normalizePinnedAttrs = (attrs: readonly string[] | undefined): string[] =>
  (attrs ?? [])
    .map(k => k.trim().toLowerCase())
    .filter(Boolean)
    .toUnique();

/** The category a draft saves as. */
export const clean = (
  d: Pick<CategoryDraft, 'id' | 'name' | 'parent' | 'types' | 'pinnedAttrs'>,
): CustomCategory => {
  const pinnedAttrs = normalizePinnedAttrs(d.pinnedAttrs);
  return {
    id: d.id,
    name: d.name.trim(),
    ...(d.parent ? { parent: d.parent } : {}),
    types: d.types,
    ...(pinnedAttrs.length ? { pinnedAttrs } : {}),
  };
};

/** Filter values of `value` and all its descendant drafts (for cycle prevention). */
export function descendantValues(
  value: string,
  drafts: readonly Pick<CategoryDraft, 'id' | 'parent'>[],
): Set<string> {
  const children = new Map<string, string[]>();
  for (const d of drafts) {
    if (d.parent) {
      children.getOrInsertComputed(d.parent, () => []).push(draftValue(d));
    }
  }
  const result = new Set<string>([value]);
  const stack = [value];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const child of children.get(cur) ?? []) {
      if (!result.has(child)) {
        result.add(child);
        stack.push(child);
      }
    }
  }
  return result;
}

/** Remove `target` from `drafts`, reparenting its direct children to `target.parent`. */
export function removeDraft(drafts: CategoryDraft[], target: CategoryDraft): CategoryDraft[] {
  const targetVal = draftValue(target);
  return drafts
    .filter(x => x.key !== target.key)
    .map(x => (x.parent === targetVal ? { ...x, parent: target.parent } : x));
}

/** What's wrong with a category editor row, if anything. */
export function categoryDraftError(d: CategoryDraft, drafts: CategoryDraft[]): string | null {
  const name = d.name.trim();
  if (!name) {
    return 'Name is required';
  }
  const parent = d.parent ?? null;
  if (
    drafts.some(
      o =>
        o !== d &&
        (o.parent ?? null) === parent &&
        o.name.trim().toLowerCase() === name.toLowerCase(),
    )
  ) {
    return 'Another category under this parent has this name';
  }
  if (parent && descendantValues(draftValue(d), drafts).has(parent)) {
    return 'Category cannot be nested under itself';
  }
  return null;
}

export type EditorRow =
  | { kind: 'site'; value: string; label: string }
  | { kind: 'draft'; draft: CategoryDraft; depth: number };

/** Flatten drafts into visual tree order, grouping site-parented categories under site headers. */
export function buildEditorTree(
  drafts: readonly CategoryDraft[],
  siteCategories: readonly { value: string; label: string }[],
): EditorRow[] {
  const siteLabels = new Map(siteCategories.map(s => [s.value, s.label]));
  const byValue = new Map(drafts.map(d => [draftValue(d), d]));
  const parentOf = (v: string) => byValue.get(v)?.parent ?? undefined;

  const customChildren = new Map<string, CategoryDraft[]>();
  const siteChildren = new Map<string, CategoryDraft[]>();
  const rootDrafts: CategoryDraft[] = [];

  for (const d of drafts) {
    const val = draftValue(d);
    const p = d.parent;
    if (p && byValue.has(p) && !isAncestorOrSelf(p, val, parentOf)) {
      customChildren.getOrInsertComputed(p, () => []).push(d);
    } else if (p && !isCustomCategory(p)) {
      siteChildren.getOrInsertComputed(p, () => []).push(d);
    } else {
      rootDrafts.push(d);
    }
  }

  const sortDrafts = (list: CategoryDraft[]) =>
    list.toSorted((a, b) => compareCategoryNames(a.name, b.name) || a.key - b.key);

  const rows: EditorRow[] = [];
  const emitDraft = (d: CategoryDraft, depth: number) => {
    rows.push({ kind: 'draft', draft: d, depth });
    const kids = customChildren.get(draftValue(d));
    if (kids) {
      for (const kid of sortDrafts(kids)) {
        emitDraft(kid, depth + 1);
      }
    }
  };

  type TopItem =
    | { kind: 'site'; value: string; label: string; kids: CategoryDraft[] }
    | { kind: 'draft'; label: string; draft: CategoryDraft };

  const top: TopItem[] = [
    ...Array.from(siteChildren, ([value, kids]) => ({
      kind: 'site' as const,
      value,
      label: siteLabels.get(value) ?? value,
      kids,
    })),
    ...rootDrafts.map(draft => ({
      kind: 'draft' as const,
      label: draft.name,
      draft,
    })),
  ].toSorted((a, b) => compareCategoryNames(a.label, b.label));

  for (const item of top) {
    if (item.kind === 'site') {
      rows.push({ kind: 'site', value: item.value, label: item.label });
      for (const kid of sortDrafts(item.kids)) {
        emitDraft(kid, 1);
      }
    } else {
      emitDraft(item.draft, 0);
    }
  }
  return rows;
}

/** Which category draft takes each open lot. */
export function assignLotsToDrafts(drafts: CategoryDraft[], lots: Lot[]): Map<number, Lot[]> {
  const cats = drafts.map(clean);
  const compiled = compileCategories(cats);
  const taken = new Map<number, Lot[]>(drafts.map(d => [d.key, []]));
  for (const lot of lots) {
    const owner = categoryIndex(lot, compiled);
    if (owner >= 0) {
      taken.get(drafts[owner]!.key)!.push(lot);
    }
  }
  return taken;
}

/** Count open lots per item type. */
export function countItemTypes(lots: Lot[]): Map<string, number> {
  const by = new Map<string, number>();
  for (const l of lots) {
    if (l.itemType) {
      by.set(l.itemType, (by.get(l.itemType) ?? 0) + 1);
    }
  }
  return by;
}

/**
 * Build the rename/delete map (keyed by custom category value) from initial categories and final
 * drafts.
 */
export function buildCategoryRenames(
  initial: CustomCategory[],
  drafts: CategoryDraft[],
): Map<string, string | null> {
  const renames = new Map<string, string | null>(initial.map(c => [customCategoryValue(c), null]));
  for (const d of drafts) {
    if (d.from != null) {
      renames.set(d.from, draftValue(d));
    }
  }
  return renames;
}

export const normalizeType = (type: string) => type.trim().toLowerCase().replace(/\s+/g, ' ');

/** Parse comma-separated item types, skipping duplicates already in `existing`. */
function parseAddedTypes(raw: string, existing: string[]): string[] {
  const seen = existing.map(normalizeType).toSet();
  const fresh = raw
    .split(',')
    .map(normalizeType)
    .filter(t => t && !seen.has(t));
  return fresh.length ? [...existing, ...fresh].toUnique() : existing;
}

/**
 * Add comma-separated item types to the draft with `key`, removing those types from any other draft
 * so lots actually move into the target category.
 */
export function addTypesToDraft(
  drafts: CategoryDraft[],
  key: number,
  raw: string,
): CategoryDraft[] {
  const target = drafts.find(d => d.key === key);
  if (!target) {
    return drafts;
  }
  const nextTypes = parseAddedTypes(raw, target.types);
  if (nextTypes === target.types) {
    return drafts;
  }
  const added = nextTypes.slice(target.types.length).map(normalizeType).toSet();
  return drafts.map(d => {
    if (d.key === key) {
      return { ...d, types: nextTypes };
    }
    if (!d.types.some(t => added.has(normalizeType(t)))) {
      return d;
    }
    return { ...d, types: d.types.filter(t => !added.has(normalizeType(t))) };
  });
}
