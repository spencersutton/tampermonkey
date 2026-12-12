import { dequal } from 'dequal';
import { useMemo, useRef, useState } from 'preact/hooks';

import * as format from '../../shared/format';
import { KEYS, type CustomCategory } from '../../shared/keys';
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
  categoryOf,
  categoryPath,
  compareCategoryNames,
  customCategoryValue,
} from '../logic/categoryTree';
import { attrGroupsFromLots } from '../logic/facets';
import { lotDescriptions } from '../server/catalog';
import { saveCustomCategories } from '../server/categories';
import { getSetting, setSetting } from '../server/settings';
import { CategoryDetailPane, type ParentOption } from './CategoryDetailPane';
import { CategoryNav } from './CategoryNav';
import { Dialog } from './Dialog';
import { Icon } from './icons';

type Draft = CategoryDraft;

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

/**
 * Dialog for custom categories.
 *
 * When `initialCategory` is passed (from the sidebar's inline edit button), opens in a focused
 * single-category mode; otherwise opens the full master–detail manager.
 */
export function CategoryEditor({
  lots,
  visibleCategories = [],
  initialCategory,
  onClose,
}: {
  lots: Lot[];
  /** The catalog's selected categories; when set, only their item types are suggested. */
  visibleCategories?: readonly string[];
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

  // Open lots of each item type across the catalog (for item-type chip counters).
  const typeCounts = useMemo(() => countItemTypes(lots), [lots]);

  // Open lots of each item type in the visible categories, sorted most common first.
  const typeSuggestions = useMemo(() => {
    let counts = typeCounts;
    if (visibleCategories.length) {
      const visible = visibleCategories.toSet();
      counts = countItemTypes(lots.filter(l => visible.has(categoryOf(l, initial).value)));
    }
    return counts
      .entries()
      .toArray()
      .sortBy(([, n]) => n)
      .toReversed();
  }, [lots, visibleCategories, initial, typeCounts]);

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
          <CategoryNav
            drafts={drafts}
            rows={rows}
            matches={filteredNavDrafts}
            query={navQuery}
            onQuery={setNavQuery}
            taken={taken}
            errors={errors}
            selected={selected}
            onSelect={setSelected}
            onAdd={add}
          />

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
