import { useMemo, useState } from 'preact/hooks';

import * as format from '../../shared/format';
import { collator } from '../../shared/sortKey';
import {
  descendantValues,
  draftValue,
  normalizePinnedAttrs,
  normalizeType,
  type CategoryDraft,
} from '../logic/categoryEditor';
import { isCustomCategory } from '../logic/categoryTree';
import { attrGroupsFromLots } from '../logic/facets';
import { Icon } from './icons';

type Draft = CategoryDraft;

const PREVIEW_LIMIT = 50;
const SUGGESTION_LIMIT = 40;

export interface ParentOption {
  value: string;
  label: string;
}

/**
 * Focused editor pane for a single category: name, parent, item types, always-visible attributes,
 * and matching open lots.
 */
export function CategoryDetailPane({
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
