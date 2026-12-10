import { dequal } from 'dequal';
import { useMemo, useRef, useState } from 'preact/hooks';

import * as format from '../../shared/format';
import { KEYS, type CustomCategory } from '../../shared/keys';
import { collator } from '../../shared/sortKey';
import { siteCategoriesFromLots } from '../logic/categories';
import {
  addTypesToDraft,
  assignLotsToDrafts,
  buildCategoryRenames,
  buildEditorTree,
  categoryDraftError,
  clean,
  countItemTypes,
  descendantValues,
  draftValue,
  normalizePinnedAttrs,
  normalizeType,
  removeDraft,
  type CategoryDraft,
} from '../logic/categoryEditor';
import { newCategoryId } from '../logic/categoryTree';
import {
  categoryId,
  categoryPath,
  compareCategoryNames,
  customCategoryValue,
  isCustomCategory,
} from '../logic/categoryTree';
import { attrGroupsFromLots } from '../logic/facets';
import { lotDescriptions } from '../server/catalog';
import { saveCustomCategories } from '../server/categories';
import { getSetting, setSetting } from '../server/settings';
import { Dialog } from './Dialog';
import { Icon } from './icons';

type Draft = CategoryDraft;

const PREVIEW_LIMIT = 50;
const SUGGESTION_LIMIT = 40;

let nextKey = 0;
const toDraft = (c: CustomCategory): Draft => ({
  key: nextKey++,
  id: categoryId(c),
  from: customCategoryValue(c),
  name: c.name,
  parent: c.parent ?? null,
  types: c.types,
  pinnedAttrs: normalizePinnedAttrs(c.pinnedAttrs),
});

interface ParentOption {
  value: string;
  label: string;
}

/**
 * Dialog for custom categories.
 *
 * When `initialCategory` is passed (from the sidebar's inline edit button), opens in a focused
 * single-category mode; otherwise opens the full master–detail manager.
 */
export function CategoryEditor({
  lots,
  initialCategory,
  onClose,
}: {
  lots: Lot[];
  initialCategory?: string | undefined;
  onClose: () => void;
}) {
  const [initial] = useState(() => getSetting(KEYS.customCategories));
  const [drafts, setDrafts] = useState<Draft[]>(() => initial.map(toDraft));
  const [baseline] = useState(() => drafts.map(clean));
  const [singleMode, setSingleMode] = useState(
    () => initialCategory != null && drafts.some(d => d.from === initialCategory),
  );
  const [navQuery, setNavQuery] = useState('');

  const siteCategories = useMemo(() => siteCategoriesFromLots(lots), [lots]);
  const siteLabels = useMemo(
    () => new Map(siteCategories.map(s => [s.value, s.label])),
    [siteCategories],
  );
  const cleanedCats = useMemo(() => drafts.map(clean), [drafts]);
  const rows = useMemo(() => buildEditorTree(drafts, siteCategories), [drafts, siteCategories]);

  const [selected, setSelected] = useState<number | null>(() => {
    if (initialCategory) {
      const match = drafts.find(d => d.from === initialCategory);
      if (match) {
        return match.key;
      }
    }
    const first = rows.find(r => r.kind === 'draft');
    return first ? first.draft.key : null;
  });
  const focusKey = useRef<number | null>(null);

  const dirty = !dequal(drafts.map(clean), baseline);
  const errors = new Map(drafts.map(d => [d.key, categoryDraftError(d, drafts)]));
  const valid = errors.values().every(e => !e);

  // Which row takes each open lot, with counts.
  const taken = useMemo(() => assignLotsToDrafts(drafts, lots), [drafts, lots]);
  const descriptions = lotDescriptions.value;
  const catalogAttrs = useMemo(() => attrGroupsFromLots(lots, descriptions), [lots, descriptions]);

  // Open lots of each item type, sorted most common first.
  const typeCounts = useMemo(() => countItemTypes(lots), [lots]);
  const typeSuggestions = useMemo(
    () =>
      typeCounts
        .entries()
        .toArray()
        .sortBy(([, n]) => n)
        .toReversed(),
    [typeCounts],
  );

  const customParentOptions = useMemo<ParentOption[]>(
    () =>
      drafts
        .map((d, i) => ({
          value: draftValue(d),
          label: categoryPath(cleanedCats[i]!, cleanedCats, siteLabels) || 'Untitled',
        }))
        .toSorted((a, b) => compareCategoryNames(a.label, b.label)),
    [drafts, cleanedCats, siteLabels],
  );

  const sel = drafts.find(d => d.key === selected) ?? null;

  // Map normalized item type -> name of another custom category that already includes it.
  const otherTypeOwners = useMemo(() => {
    const owners = new Map<string, string>();
    for (const d of drafts) {
      if (d.key === selected) {
        continue;
      }
      const label = d.name.trim() || 'Untitled';
      for (const t of d.types) {
        const norm = normalizeType(t);
        if (!owners.has(norm)) {
          owners.set(norm, label);
        }
      }
    }
    return owners;
  }, [drafts, selected]);

  const close = () => {
    if (!dirty || confirm('Discard your changes to custom categories?')) {
      onClose();
    }
  };

  const update = (key: number, patch: Partial<Draft>) =>
    setDrafts(ds => ds.map(d => (d.key === key ? { ...d, ...patch } : d)));

  const addTypes = (key: number, raw: string) => setDrafts(ds => addTypesToDraft(ds, key, raw));

  const add = (parent: string | null = null) => {
    const d: Draft = {
      key: nextKey++,
      id: newCategoryId(),
      from: null,
      name: '',
      parent,
      types: [],
      pinnedAttrs: [],
    };
    setDrafts(ds => [...ds, d]);
    setSelected(d.key);
    setNavQuery('');
    focusKey.current = d.key;
  };

  const remove = (d: Draft) => {
    const nextDrafts = removeDraft(drafts, d);
    setDrafts(nextDrafts);
    if (selected === d.key) {
      const idx = drafts.findIndex(x => x.key === d.key);
      const fallback = nextDrafts[Math.min(idx, nextDrafts.length - 1)] ?? null;
      setSelected(fallback?.key ?? null);
    }
  };

  const saveDrafts = (nextDrafts: Draft[]) => {
    saveCustomCategories(nextDrafts.map(clean), buildCategoryRenames(initial, nextDrafts));
    const created = nextDrafts.findLast(d => d.from == null);
    if (created) {
      setSetting(KEYS.lastCategory, draftValue(created));
    }
    onClose();
  };

  const save = () => {
    if (!valid) {
      return;
    }
    saveDrafts(drafts);
  };

  const deleteSingle = () => {
    if (!sel) {
      return;
    }
    const val = draftValue(sel);
    const hasChildren = drafts.some(o => o.parent === val);
    const label = sel.name.trim() || 'this category';
    const msg = hasChildren
      ? `Delete “${label}”? Its subcategories will move up a level.`
      : `Delete “${label}”?`;
    if (!confirm(msg)) {
      return;
    }
    saveDrafts(removeDraft(drafts, sel));
  };

  const filteredNavDrafts = useMemo(() => {
    const q = navQuery.trim().toLowerCase();
    if (!q) {
      return null;
    }
    return drafts
      .map((d, i) => ({
        draft: d,
        path: categoryPath(cleanedCats[i]!, cleanedCats, siteLabels) || 'Untitled',
      }))
      .filter(
        ({ draft, path }) =>
          path.toLowerCase().includes(q) || draft.types.some(t => t.toLowerCase().includes(q)),
      )
      .toSorted((a, b) => compareCategoryNames(a.path, b.path));
  }, [navQuery, drafts, cleanedCats, siteLabels]);

  const firstInvalid = drafts.find(d => errors.get(d.key));

  const branchLotsFor = (draft: Draft): Lot[] => {
    const vals = descendantValues(draftValue(draft), drafts);
    const out: Lot[] = [];
    for (const d of drafts) {
      if (vals.has(draftValue(d))) {
        out.push(...(taken.get(d.key) ?? []));
      }
    }
    return out;
  };

  if (singleMode && sel) {
    const takenLots = taken.get(sel.key) ?? [];
    const branchLots = branchLotsFor(sel);
    const err = errors.get(sel.key) ?? null;
    const label = sel.name.trim() || 'Untitled category';
    return (
      <Dialog onClose={close} aria-labelledby="cat-editor-title">
        <div class="modal cat-editor cat-editor-single" tabIndex={-1}>
          <div class="cat-head">
            <div class="cat-head-title">
              <h2 id="cat-editor-title">{label}</h2>
              <span class="cat-badge">{format.plural(takenLots.length, 'open lot')}</span>
            </div>
            <div class="cat-head-actions">
              <button
                type="button"
                class="btn-text"
                onClick={() => setSingleMode(false)}
                title="Switch to the full custom category manager"
              >
                All categories
              </button>
              <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
                <Icon name="close" />
              </button>
            </div>
          </div>

          <div class="cat-single-body">
            <CategoryDetailPane
              key={sel.key}
              draft={sel}
              drafts={drafts}
              error={err}
              siteCategories={siteCategories}
              siteLabels={siteLabels}
              customParentOptions={customParentOptions}
              typeCounts={typeCounts}
              typeSuggestions={typeSuggestions}
              otherTypeOwners={otherTypeOwners}
              takenLots={takenLots}
              branchLots={branchLots}
              catalogAttrs={catalogAttrs}
              descriptions={descriptions}
              autoFocusName={false}
              onUpdate={patch => update(sel.key, patch)}
              onAddTypes={raw => addTypes(sel.key, raw)}
            />
          </div>

          <div class="cat-foot">
            <button type="button" class="btn btn-outline cat-delete-btn" onClick={deleteSingle}>
              <Icon name="delete" size={16} /> Delete
            </button>
            {err && (
              <span id="cat-editor-error" class="error small">
                {err}
              </span>
            )}
            <button type="button" class="btn btn-outline" onClick={close}>
              Cancel
            </button>
            <button type="button" class="btn" onClick={save} disabled={!valid}>
              Save
            </button>
          </div>
        </div>
      </Dialog>
    );
  }

  const selLots = sel ? (taken.get(sel.key) ?? []) : [];
  const selBranchLots = sel ? branchLotsFor(sel) : [];
  const selError = sel ? (errors.get(sel.key) ?? null) : null;
  const selIndex = sel ? drafts.findIndex(d => d.key === sel.key) : -1;
  const selPath =
    sel && selIndex >= 0
      ? categoryPath(cleanedCats[selIndex]!, cleanedCats, siteLabels) || 'New category'
      : '';
  const selHasChildren = sel ? drafts.some(o => o.parent === draftValue(sel)) : false;

  return (
    <Dialog onClose={close} aria-labelledby="cat-editor-title">
      <div class="modal cat-editor cat-editor-full" tabIndex={-1}>
        <div class="cat-head">
          <div>
            <div class="cat-head-title">
              <h2 id="cat-editor-title">Custom categories</h2>
              <span class="cat-badge">{drafts.length}</span>
            </div>
            <p class="muted small">
              Group item types into custom categories. Nest under site or custom categories.
            </p>
          </div>
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            <Icon name="close" />
          </button>
        </div>

        <div class="cat-split">
          <aside class="cat-nav" aria-label="Custom categories">
            <div class="cat-nav-bar">
              <input
                type="search"
                class="cat-nav-search"
                placeholder="Filter categories…"
                aria-label="Filter categories"
                value={navQuery}
                onInput={e => setNavQuery(e.currentTarget.value)}
              />
              <button
                type="button"
                class="btn btn-small cat-new-btn"
                onClick={() => add(null)}
                title="Add top-level custom category"
              >
                <Icon name="add" size={16} /> New
              </button>
            </div>

            <div class="cat-nav-list">
              {drafts.length === 0 && (
                <p class="muted small cat-nav-empty">No custom categories yet.</p>
              )}

              {filteredNavDrafts && filteredNavDrafts.length === 0 && (
                <p class="muted small cat-nav-empty">No categories match “{navQuery.trim()}”.</p>
              )}

              {filteredNavDrafts && filteredNavDrafts.length > 0 && (
                <ul class="cat-nav-tree">
                  {filteredNavDrafts.map(({ draft: d, path }) => {
                    const count = taken.get(d.key)?.length ?? 0;
                    const err = errors.get(d.key);
                    return (
                      <li key={d.key} class="cat-nav-row">
                        <button
                          type="button"
                          class={`cat-nav-item ${d.key === selected ? 'selected' : ''} ${err ? 'has-error' : ''}`}
                          aria-current={d.key === selected ? 'true' : undefined}
                          onClick={() => setSelected(d.key)}
                        >
                          {err && <span class="cat-err-dot" title={err} />}
                          <span class="cat-nav-name">{path}</span>
                          <span class="count">{format.num(count)}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              {!filteredNavDrafts && drafts.length > 0 && (
                <ul class="cat-nav-tree">
                  {rows.map(row => {
                    if (row.kind === 'site') {
                      return (
                        <li key={`site:${row.value}`} class="cat-nav-site">
                          <span class="cat-nav-site-label">{row.label}</span>
                          <button
                            type="button"
                            class="icon-btn cat-nav-add"
                            aria-label={`Add subcategory under ${row.label}`}
                            title={`Add subcategory under ${row.label}`}
                            onClick={() => add(row.value)}
                          >
                            <Icon name="add" size={15} />
                          </button>
                        </li>
                      );
                    }
                    const { draft: d, depth } = row;
                    const count = taken.get(d.key)?.length ?? 0;
                    const err = errors.get(d.key);
                    const label = d.name.trim();
                    const val = draftValue(d);
                    return (
                      <li
                        key={d.key}
                        class="cat-nav-row"
                        style={depth > 0 ? { '--depth': depth } : undefined}
                      >
                        <button
                          type="button"
                          class={`cat-nav-item ${d.key === selected ? 'selected' : ''} ${err ? 'has-error' : ''}`}
                          aria-current={d.key === selected ? 'true' : undefined}
                          onClick={() => setSelected(d.key)}
                        >
                          {err && <span class="cat-err-dot" title={err} />}
                          <span class={`cat-nav-name ${label ? '' : 'muted'}`}>
                            {label || 'Untitled'}
                          </span>
                          <span class="count">{format.num(count)}</span>
                        </button>
                        <button
                          type="button"
                          class="icon-btn cat-nav-add"
                          aria-label={`Add subcategory under ${label || 'Untitled'}`}
                          title="Add subcategory"
                          onClick={() => add(val)}
                        >
                          <Icon name="add" size={15} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </aside>

          <div class="cat-detail">
            {sel ? (
              <>
                <div class="cat-detail-head">
                  <div class="cat-detail-path" title={selPath}>
                    {selPath}
                  </div>
                  <div class="cat-detail-actions">
                    <button
                      type="button"
                      class="btn btn-outline btn-small"
                      onClick={() => add(draftValue(sel))}
                    >
                      <Icon name="add" size={15} /> Subcategory
                    </button>
                    <button
                      type="button"
                      class="icon-btn cat-delete"
                      aria-label={`Delete ${sel.name.trim() || 'category'}`}
                      title={
                        selHasChildren
                          ? 'Delete category (subcategories will move up a level)'
                          : 'Delete category'
                      }
                      onClick={() => remove(sel)}
                    >
                      <Icon name="delete" size={18} />
                    </button>
                  </div>
                </div>
                <CategoryDetailPane
                  key={sel.key}
                  draft={sel}
                  drafts={drafts}
                  error={selError}
                  siteCategories={siteCategories}
                  siteLabels={siteLabels}
                  customParentOptions={customParentOptions}
                  typeCounts={typeCounts}
                  typeSuggestions={typeSuggestions}
                  otherTypeOwners={otherTypeOwners}
                  takenLots={selLots}
                  branchLots={selBranchLots}
                  catalogAttrs={catalogAttrs}
                  descriptions={descriptions}
                  autoFocusName={focusKey.current === sel.key}
                  onClearAutoFocus={() => {
                    if (focusKey.current === sel.key) {
                      focusKey.current = null;
                    }
                  }}
                  onUpdate={patch => update(sel.key, patch)}
                  onAddTypes={raw => addTypes(sel.key, raw)}
                />
              </>
            ) : (
              <div class="cat-empty">
                <p class="muted">
                  {drafts.length === 0
                    ? 'Create a custom category to group related item types together.'
                    : 'Select a category on the left to edit it.'}
                </p>
                <button type="button" class="btn btn-small" onClick={() => add(null)}>
                  <Icon name="add" size={16} /> Add category
                </button>
              </div>
            )}
          </div>
        </div>

        <div class="cat-foot">
          {!valid && firstInvalid && (
            <button
              type="button"
              class="btn-text error small cat-foot-err"
              onClick={() => setSelected(firstInvalid.key)}
            >
              {errors.get(firstInvalid.key)} — {firstInvalid.name.trim() || 'Untitled'}
            </button>
          )}
          {valid && dirty && <span class="muted small cat-foot-status">Unsaved changes</span>}
          <button type="button" class="btn btn-outline" onClick={close}>
            Cancel
          </button>
          <button type="button" class="btn" onClick={save} disabled={!valid}>
            Save
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * Focused editor pane for a single category: name, parent, item types, always-visible attributes,
 * and matching open lots.
 */
function CategoryDetailPane({
  draft,
  drafts,
  error,
  siteCategories,
  siteLabels,
  customParentOptions,
  typeCounts,
  typeSuggestions,
  otherTypeOwners,
  takenLots,
  branchLots,
  catalogAttrs,
  descriptions,
  autoFocusName,
  onClearAutoFocus,
  onUpdate,
  onAddTypes,
}: {
  draft: Draft;
  drafts: Draft[];
  error: string | null;
  siteCategories: { value: string; label: string }[];
  siteLabels: Map<string, string>;
  customParentOptions: ParentOption[];
  typeCounts: Map<string, number>;
  typeSuggestions: [string, number][];
  otherTypeOwners: Map<string, string>;
  takenLots: Lot[];
  branchLots: Lot[];
  catalogAttrs: { key: string; label: string; count: number }[];
  descriptions: ReadonlyMap<number, string | null>;
  autoFocusName: boolean;
  onClearAutoFocus?: () => void;
  onUpdate: (patch: Partial<Draft>) => void;
  onAddTypes: (raw: string) => void;
}) {
  const [typeQuery, setTypeQuery] = useState('');
  const val = draftValue(draft);
  const blocked = useMemo(() => descendantValues(val, drafts), [val, drafts]);
  const hasChildren = blocked.size > 1;
  const unknownSiteParent =
    draft.parent != null && !isCustomCategory(draft.parent) && !siteLabels.has(draft.parent);
  const availableCustomParents = customParentOptions.filter(o => !blocked.has(o.value));

  const assignedSet = useMemo(() => draft.types.map(normalizeType).toSet(), [draft.types]);

  const branchAttrs = useMemo(
    () => attrGroupsFromLots(branchLots, descriptions),
    [branchLots, descriptions],
  );
  const branchAttrMap = useMemo(() => new Map(branchAttrs.map(a => [a.key, a])), [branchAttrs]);
  const catalogLabelMap = useMemo(
    () => new Map(catalogAttrs.map(a => [a.key, a.label])),
    [catalogAttrs],
  );
  const labelForAttr = (key: string) =>
    branchAttrMap.get(key)?.label ??
    catalogLabelMap.get(key) ??
    key.replace(/\b[a-z]/g, c => c.toUpperCase());

  const pinnedSet = useMemo(
    () => normalizePinnedAttrs(draft.pinnedAttrs).toSet(),
    [draft.pinnedAttrs],
  );
  const pinnedList = useMemo(
    () =>
      [...pinnedSet]
        .map(key => ({
          key,
          label: labelForAttr(key),
          count: branchAttrMap.get(key)?.count ?? 0,
        }))
        .toSorted((a, b) => b.count - a.count || collator.compare(a.label, b.label)),
    [pinnedSet, branchAttrMap, catalogLabelMap],
  );
  const inheritedAttrs = useMemo(() => {
    const byValue = new Map(drafts.map(d => [draftValue(d), d]));
    const inherited = new Map<string, string>();
    const seen = new Set<string>([val]);
    let cur = draft.parent;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const ancestor = isCustomCategory(cur) ? byValue.get(cur) : undefined;
      if (ancestor) {
        const ancestorLabel = ancestor.name.trim() || 'Untitled';
        for (const attr of normalizePinnedAttrs(ancestor.pinnedAttrs)) {
          if (!pinnedSet.has(attr) && !inherited.has(attr)) {
            inherited.set(attr, ancestorLabel);
          }
        }
      }
      cur = ancestor?.parent ?? null;
    }
    return [...inherited.entries()]
      .map(([key, from]) => ({ key, label: labelForAttr(key), from }))
      .toSorted((a, b) => collator.compare(a.label, b.label));
  }, [draft.parent, drafts, val, pinnedSet, branchAttrMap, catalogLabelMap]);

  const inCategoryAttrs = useMemo(
    () => branchAttrs.filter(a => !pinnedSet.has(a.key)),
    [branchAttrs, pinnedSet],
  );
  const otherCatalogAttrs = useMemo(
    () => catalogAttrs.filter(a => !pinnedSet.has(a.key) && !branchAttrMap.has(a.key)),
    [catalogAttrs, pinnedSet, branchAttrMap],
  );
  const hasAvailableAttrs = inCategoryAttrs.length > 0 || otherCatalogAttrs.length > 0;

  const addPinnedAttr = (key: string) => {
    const cleanKey = key.trim().toLowerCase();
    if (!cleanKey || pinnedSet.has(cleanKey)) {
      return;
    }
    onUpdate({ pinnedAttrs: [...pinnedSet, cleanKey] });
  };
  const removePinnedAttr = (key: string) => {
    onUpdate({ pinnedAttrs: [...pinnedSet].filter(k => k !== key) });
  };

  const q = typeQuery.trim().toLowerCase();
  const filteredSuggestions = useMemo(() => {
    const list = typeSuggestions.filter(
      ([type]) => !assignedSet.has(normalizeType(type)) && (!q || type.toLowerCase().includes(q)),
    );
    return q ? list : list.slice(0, SUGGESTION_LIMIT);
  }, [typeSuggestions, assignedSet, q]);

  const addRawTypes = (raw: string) => {
    onAddTypes(raw);
    setTypeQuery('');
  };

  const addSingleType = (type: string) => {
    onAddTypes(type);
  };

  const removeType = (type: string) => {
    onUpdate({ types: draft.types.filter(x => x !== type) });
  };

  return (
    <div class="cat-detail-scroll">
      <div class="cat-fields">
        <label class="field">
          <span>Name</span>
          <input
            ref={el => {
              if (el && autoFocusName) {
                onClearAutoFocus?.();
                el.focus();
              }
            }}
            type="text"
            class={error ? 'has-error' : ''}
            value={draft.name}
            placeholder="e.g. Power Tools"
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={error ? 'cat-name-err' : undefined}
            onInput={e => onUpdate({ name: e.currentTarget.value })}
          />
          {error && (
            <span id="cat-name-err" class="error small">
              {error}
            </span>
          )}
        </label>

        <label class="field">
          <span>Parent category</span>
          <select
            value={draft.parent ?? ''}
            onChange={e => onUpdate({ parent: e.currentTarget.value || null })}
          >
            <option value="">Top level</option>
            {unknownSiteParent && <option value={draft.parent!}>{draft.parent}</option>}
            {siteCategories.length > 0 && (
              <optgroup label="Site categories">
                {siteCategories.map(s => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </optgroup>
            )}
            {availableCustomParents.length > 0 && (
              <optgroup label="Custom categories">
                {availableCustomParents.map(o => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
      </div>

      <section class="cat-section">
        <div class="cat-section-head">
          <h3>
            Item types <span class="muted small">({draft.types.length})</span>
          </h3>
          <span class="muted small">Lots with these types move here</span>
        </div>

        {draft.types.length > 0 ? (
          <div class="cat-chips">
            {draft.types.map(t => {
              const n = typeCounts.get(t) ?? 0;
              return (
                <span
                  key={t}
                  class={`type-chip ${n ? '' : 'type-chip-none'}`}
                  title={
                    n ? `${format.plural(n, 'open lot')} of this type` : 'No open lot has this type'
                  }
                >
                  <span>{t}</span>
                  <span class="count">{n ? format.num(n) : '0'}</span>
                  <button
                    type="button"
                    class="filter-remove"
                    aria-label={`Remove ${t}`}
                    onClick={() => removeType(t)}
                  >
                    <Icon name="cancel" size={14} />
                  </button>
                </span>
              );
            })}
          </div>
        ) : (
          <p class="muted small cat-chips-empty">
            No item types yet — pick from below or type to add.
          </p>
        )}

        <div class="cat-type-picker">
          <div class="cat-type-input-row">
            <input
              type="search"
              placeholder="Search or add item types (comma-separated)…"
              aria-label="Search or add item types"
              spellcheck={false}
              value={typeQuery}
              onInput={e => setTypeQuery(e.currentTarget.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && typeQuery.trim()) {
                  e.preventDefault();
                  addRawTypes(typeQuery);
                }
              }}
            />
            {typeQuery.trim() && (
              <button
                type="button"
                class="btn btn-outline btn-small"
                onClick={() => addRawTypes(typeQuery)}
              >
                Add
              </button>
            )}
          </div>

          {filteredSuggestions.length > 0 && (
            <div class="cat-type-suggestions" role="list" aria-label="Available item types">
              {filteredSuggestions.map(([type, count]) => {
                const owner = otherTypeOwners.get(normalizeType(type));
                return (
                  <button
                    key={type}
                    type="button"
                    class="cat-type-opt"
                    onClick={() => addSingleType(type)}
                  >
                    <Icon name="add" size={14} />
                    <span class="cat-type-opt-name">{type}</span>
                    {owner && (
                      <span class="cat-type-owner muted small" title={`Move from ${owner}`}>
                        in {owner}
                      </span>
                    )}
                    <span class="count">{format.num(count)}</span>
                  </button>
                );
              })}
            </div>
          )}

          {q && filteredSuggestions.length === 0 && (
            <p class="muted small cat-type-none">
              No matching open lot types. Press Enter to add “{typeQuery.trim()}”.
            </p>
          )}
        </div>
      </section>

      <section class="cat-section">
        <div class="cat-section-head">
          <h3>
            Always-visible attributes{' '}
            {pinnedList.length > 0 && <span class="muted small">({pinnedList.length})</span>}
          </h3>
          <span class="muted small">
            {hasChildren
              ? 'Shown in the attribute bar for this category and subcategories'
              : 'Shown in the attribute bar for this category'}
          </span>
        </div>

        {pinnedList.length > 0 && (
          <div class="cat-chips" aria-label="Always-visible attributes">
            {pinnedList.map(a => (
              <span key={a.key} class="type-chip">
                <span>{a.label}</span>
                <span class="count">{format.num(a.count)}</span>
                <button
                  type="button"
                  class="filter-remove"
                  title={`Remove ${a.label}`}
                  aria-label={`Remove ${a.label}`}
                  onClick={() => removePinnedAttr(a.key)}
                >
                  <Icon name="cancel" size={14} />
                </button>
              </span>
            ))}
          </div>
        )}

        {inheritedAttrs.length > 0 && (
          <p class="muted small cat-attr-inherited">
            Inherited from parent: {inheritedAttrs.map(a => `${a.label} (${a.from})`).join(', ')}
          </p>
        )}

        <select
          class="cat-attr-select"
          aria-label="Add always-visible attribute"
          value=""
          disabled={!hasAvailableAttrs}
          onChange={e => {
            const v = e.currentTarget.value;
            if (v) {
              addPinnedAttr(v);
            }
          }}
        >
          <option value="">
            {hasAvailableAttrs ? 'Add attribute…' : 'No other attributes available'}
          </option>
          {inCategoryAttrs.length > 0 && otherCatalogAttrs.length > 0 ? (
            <>
              <optgroup label="In this category">
                {inCategoryAttrs.map(a => (
                  <option key={a.key} value={a.key}>
                    {a.label} ({format.num(a.count)})
                  </option>
                ))}
              </optgroup>
              <optgroup label="Other attributes">
                {otherCatalogAttrs.map(a => (
                  <option key={a.key} value={a.key}>
                    {a.label} ({format.num(a.count)})
                  </option>
                ))}
              </optgroup>
            </>
          ) : (
            [...inCategoryAttrs, ...otherCatalogAttrs].map(a => (
              <option key={a.key} value={a.key}>
                {a.label} ({format.num(a.count)})
              </option>
            ))
          )}
        </select>
      </section>

      <section class="cat-section">
        <div class="cat-section-head">
          <h3>
            Matching open lots <span class="muted small">({format.num(takenLots.length)})</span>
          </h3>
        </div>
        {takenLots.length === 0 ? (
          <p class="muted small">No open lots currently match this category.</p>
        ) : (
          <ul class="cat-lots-list">
            {takenLots.slice(0, PREVIEW_LIMIT).map(lot => (
              <li key={lot.id}>
                <span class="cat-lot-title" title={lot.title}>
                  {lot.title}
                </span>
                <span class="cat-lot-meta muted small">
                  {lot.itemType} · {lot.category.label}
                </span>
              </li>
            ))}
            {takenLots.length > PREVIEW_LIMIT && (
              <li class="muted small">and {format.num(takenLots.length - PREVIEW_LIMIT)} more…</li>
            )}
          </ul>
        )}
      </section>
    </div>
  );
}
