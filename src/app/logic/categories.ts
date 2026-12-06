import { canonicalAttrName } from '../../shared/attrs';
import type { CustomCategory } from '../../shared/keys';
import { collator } from '../../shared/sortKey';
import {
  CATEGORY_PATH_SEP,
  categoryIndex,
  categoryPath,
  compareCategoryNames,
  compileCategories,
  customCategoryValue,
  isCustomCategory,
  normalizeView,
  type Facet,
  type Facets,
  type SavedSearch,
  type ViewState,
} from './view';

/** Generate a short unique id for a new custom category. */
export function newCategoryId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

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

/** Whether `target` is `node` or an ancestor of `node` via `parentOf`, preventing cycles. */
function isAncestorOrSelf(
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

/**
 * Split the category tree into visible groups (hidden subtrees pruned at any level) and hidden
 * groups (each pruned of hidden descendants, which are listed on their own). A nested hidden
 * group's label is its full path, e.g. "Tools › Drills".
 */
export function splitHiddenCategories(
  groups: readonly CategoryGroup[],
  hidden: ReadonlySet<string>,
): { visible: CategoryGroup[]; hidden: CategoryGroup[] } {
  const hiddenGroups: CategoryGroup[] = [];
  const prune = (list: readonly CategoryGroup[], path: readonly string[]): CategoryGroup[] =>
    list.flatMap(g => {
      const here = [...path, g.facet.label];
      const subs = prune(g.subs, here);
      if (hidden.has(g.facet.value)) {
        hiddenGroups.push({
          facet: { ...g.facet, label: here.join(CATEGORY_PATH_SEP) },
          subs,
        });
        return [];
      }
      return [{ ...g, subs }];
    });
  return { visible: prune(groups, []), hidden: hiddenGroups };
}

/** Direct valid parent value of a custom category, or null if top-level / site / orphan / cyclic. */
export function categoryParent(
  value: string,
  customCategories: readonly CustomCategory[],
): string | null {
  if (!isCustomCategory(value)) {
    return null;
  }
  const byValue = new Map(customCategories.map(c => [customCategoryValue(c), c]));
  const parent = byValue.get(value)?.parent;
  if (!parent) {
    return null;
  }
  if (!isCustomCategory(parent)) {
    return parent;
  }
  if (!byValue.has(parent) || isAncestorOrSelf(parent, value, v => byValue.get(v)?.parent)) {
    return null;
  }
  return parent;
}

/**
 * Filter values for selecting a category: itself plus any nested subcategories. When
 * `hiddenCategories` is provided, hidden subtrees are excluded so the selection matches the
 * sidebar's visible branch.
 */
export function categorySelection(
  value: string,
  facets: Facets,
  hiddenCategories?: readonly string[],
): string[] {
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
  const groups = groupCategories(facets);
  if (hiddenCategories?.length) {
    const { visible, hidden } = splitHiddenCategories(groups, hiddenCategories.toSet());
    const group = find(visible) ?? find(hidden);
    return group ? groupFacets(group).map(f => f.value) : [value];
  }
  const group = find(groups);
  return group ? groupFacets(group).map(f => f.value) : [value];
}

const CATEGORY_COLLAPSE_PREFIX = 'cat:';
export const CATEGORY_MENU_COLLAPSE_ID = 'f-category';
export const HIDDEN_CATEGORIES_COLLAPSE_ID = 'f-hidden-cats';

export const categoryCollapseId = (value: string) => `${CATEGORY_COLLAPSE_PREFIX}${value}`;

/** Collapse ids of a group and all its expandable descendants. */
export const expandableCategories = (g: CategoryGroup): string[] =>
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
 * expand focused ones (plus the Hidden section when a hidden category is selected) so the active
 * filter is visible. Leaves state untouched while the Category menu itself is collapsed, and
 * returns `collapsed` itself if nothing changed.
 */
export function syncCategoryCollapse(
  collapsed: Record<string, boolean>,
  groups: readonly CategoryGroup[],
  selected: readonly string[],
  hiddenCategories: readonly string[] = [],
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
  if (selected.length > 0 && hiddenCategories.length > 0 && next[HIDDEN_CATEGORIES_COLLAPSE_ID]) {
    const selectedSet = selected.toSet();
    const hasSelectedHidden =
      hiddenCategories.some(v => selectedSet.has(v)) ||
      splitHiddenCategories(groups, hiddenCategories.toSet()).hidden.some(g =>
        groupFacets(g).some(f => selectedSet.has(f.value)),
      );
    if (hasSelectedHidden) {
      next[HIDDEN_CATEGORIES_COLLAPSE_ID] = false;
      changed = true;
    }
  }
  return changed ? next : collapsed;
}

// ---------------------------------------------------------------------------
// Category editor logic
// ---------------------------------------------------------------------------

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
    .map(k => canonicalAttrName(k.trim()).toLowerCase())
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
export function parseAddedTypes(raw: string, existing: string[]): string[] {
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

// ---------------------------------------------------------------------------
// Type-to-category dialog logic
// ---------------------------------------------------------------------------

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
export function rootSiteCategory(
  cat: CustomCategory,
  cats: readonly CustomCategory[],
): string | null {
  const byValue = new Map(cats.map(c => [customCategoryValue(c), c]));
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

// ---------------------------------------------------------------------------
// Propagating category renames/deletes across saved settings
// ---------------------------------------------------------------------------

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
        const oldByValue = new Map(snapshot.customCategories.map(c => [customCategoryValue(c), c]));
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
