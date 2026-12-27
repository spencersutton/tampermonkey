// Above the grid, as on a shop's results page: the spelling correction used
// for a search that matched nothing, a category breadcrumb for navigating up
// the hierarchy, removable chips per active filter, brand, model and contextual
// attribute dropdowns, and the item types among the results.
import { useEffect, useRef, useState } from 'preact/hooks';

import { AttrKey } from '../../shared/attrs';
import { formatRuleLabel } from '../../shared/filters';
import * as format from '../../shared/format';
import { KEYS } from '../../shared/keys';
import { CATEGORY_PATH_SEP } from '../logic/categoryTree';
import type { Facet } from '../logic/facets';
import {
  categoryBreadcrumbs,
  chipsFor,
  type CategoryBreadcrumb,
  type Chip,
} from '../logic/refinements';
import { DEFAULT_VIEW } from '../logic/viewState';
import { getSetting } from '../server/settings';
import { Icon } from './icons';
import {
  ATTR_BATCH_SIZE,
  extraAttrLimit,
  filteredOnly,
  filteredRuleId,
  gridView,
  setView,
  sidebarFacets,
  storedView,
  visibleAttrFacets,
} from './state';

const MAX_TYPE_PILLS = 10;
const FIND_AFTER = 8;
const MAX_MENU_ITEMS = 100;

/** A dropdown of checkboxes; `findName` (plural noun) adds a find box once the list grows long. */
function AttrMenu({
  label,
  facets,
  selected,
  onToggle,
  onClear,
  findName,
}: {
  label: string;
  facets: Facet<string>[];
  selected: string[];
  onToggle: (value: string) => void;
  onClear: () => void;
  findName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [showAll, setShowAll] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) {
      return;
    }
    const onDown = (e: MouseEvent) => {
      if (!(e.target instanceof Node) || !root.current?.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const findable = findName != null && facets.length > FIND_AFTER;
  const q = open ? query.trim().toLowerCase() : '';
  // With a find box, selected values stay on top so they're easy to untick.
  let picked: Facet<string>[] = [];
  let rest: Facet<string>[] = [];
  if (open) {
    if (findable) {
      picked = facets.filter(f => selected.includes(f.value));
      rest = facets.filter(
        f => !selected.includes(f.value) && (!q || f.label.toLowerCase().includes(q)),
      );
    } else {
      rest = facets;
    }
  }
  const limit = showAll || !findable ? rest.length : Math.max(0, MAX_MENU_ITEMS - picked.length);
  const shown = open ? [...picked, ...rest.slice(0, limit)] : [];
  const hiddenCount = open ? rest.length - Math.min(rest.length, limit) : 0;
  return (
    <div class={`attr-menu ${selected.length ? 'on' : ''}`} ref={root}>
      <button
        type="button"
        class="attr-menu-btn"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen(o => !o)}
      >
        <span>{label}</span>
        {selected.length > 0 && <span class="attr-menu-n">{selected.length}</span>}
        <Icon name="expandMore" size={16} />
      </button>
      {open && (
        <div class="attr-menu-panel" role="group" aria-label={label}>
          {findable && (
            <input
              class="facet-find attr-menu-find"
              type="search"
              placeholder={`Find ${findName}`}
              aria-label={`Find ${findName}`}
              value={query}
              autoFocus
              onInput={e => setQuery(e.currentTarget.value)}
            />
          )}
          {shown.map(f => {
            const checked = selected.includes(f.value);
            const isNone = AttrKey.isNone(f.value);
            return (
              <label
                key={f.value}
                class={`check${isNone ? ' attr-none' : ''}${f.count || checked ? '' : ' zero'}`}
              >
                <input type="checkbox" checked={checked} onChange={() => onToggle(f.value)} />
                <span>{f.label}</span>
                <span class="count">{format.num(f.count)}</span>
              </label>
            );
          })}
          {hiddenCount > 0 && (
            <button type="button" class="btn-text" onClick={() => setShowAll(true)}>
              Show {format.num(hiddenCount)} more
            </button>
          )}
          {q && rest.length === 0 && (
            <p class="muted small">
              No {findName} match “{query.trim()}”.
            </p>
          )}
          {selected.length > 0 && (
            <button type="button" class="btn-text" onClick={onClear}>
              Clear
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function CategoryBreadcrumbs({ breadcrumbs }: { breadcrumbs: CategoryBreadcrumb[] }) {
  if (breadcrumbs.length === 1) {
    const [trail] = breadcrumbs;
    return (
      <nav class="cat-breadcrumb" aria-label="Category">
        <ol class="cat-breadcrumb-list">
          <li class="cat-breadcrumb-item">
            <button
              type="button"
              class="cat-breadcrumb-btn"
              title="Show all categories"
              onClick={() => setView({ categories: [] })}
            >
              All categories
            </button>
          </li>
          {trail!.steps.map(step => {
            const { select } = step;
            return (
              <li key={step.key} class="cat-breadcrumb-item">
                <Icon name="chevronRight" size={15} />
                {select ? (
                  <button
                    type="button"
                    class="cat-breadcrumb-btn"
                    title={`Show all ${step.label}`}
                    onClick={() => setView(select)}
                  >
                    {step.label}
                  </button>
                ) : (
                  <span class="cat-breadcrumb-current" aria-current="page">
                    {step.label}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
    );
  }
  return (
    <nav class="cat-breadcrumb cat-breadcrumb-multi-list" aria-label="Categories">
      {breadcrumbs.map(trail => {
        const fullLabel = trail.steps.map(s => s.label).join(CATEGORY_PATH_SEP);
        return (
          <ol key={trail.key} class="cat-breadcrumb-list cat-breadcrumb-multi">
            {trail.steps.map((step, i) => {
              const { select } = step;
              return (
                <li key={step.key} class="cat-breadcrumb-item">
                  {i > 0 && <Icon name="chevronRight" size={14} />}
                  {select ? (
                    <button
                      type="button"
                      class="cat-breadcrumb-btn"
                      title={`Show all ${step.label}`}
                      onClick={() => setView(select)}
                    >
                      {step.label}
                    </button>
                  ) : (
                    <span class="cat-breadcrumb-current">{step.label}</span>
                  )}
                </li>
              );
            })}
            <li class="cat-breadcrumb-item">
              <button
                type="button"
                class="cat-breadcrumb-remove"
                title={`Remove category: ${fullLabel}`}
                aria-label={`Remove category: ${fullLabel}`}
                onClick={() => setView(trail.remove)}
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          </ol>
        );
      })}
    </nav>
  );
}

export function Refinements() {
  const view = storedView.value;
  const result = gridView.value;
  const facets = sidebarFacets.value;
  const activeRuleId = filteredOnly.value ? filteredRuleId.value : null;
  const activeRule =
    activeRuleId != null
      ? (getSetting(KEYS.filters).find(r => r.id === activeRuleId) ?? null)
      : null;
  const activeRuleLabel = activeRule ? formatRuleLabel(activeRule) : activeRuleId;
  const breadcrumbs = categoryBreadcrumbs(view, facets, getSetting(KEYS.customCategories));
  const chips = chipsFor(view, facets);
  const isExcludedType = (c: Chip) => c.key.startsWith('exType:');
  const exTypeChips = chips.filter(isExcludedType);
  const otherChips = chips.filter(c => !isExcludedType(c));
  const totalChips = breadcrumbs.length + chips.length + (activeRuleLabel != null ? 1 : 0);
  const clearableChips = otherChips.length + exTypeChips.length + (activeRuleLabel != null ? 1 : 0);
  const showClearAll = clearableChips > 0 && totalChips > 1;
  const chipButton = (c: Chip) => (
    <button
      type="button"
      key={c.key}
      class="chip"
      title={`Remove filter: ${c.label}`}
      onClick={() => setView(c.remove)}
    >
      <span>{c.label}</span>
      <Icon name="close" size={14} />
    </button>
  );
  const types = view.types.length ? [] : facets.types.slice(0, MAX_TYPE_PILLS);
  const showTypes = result.rows.length > 0 && types.length > 1;
  const showBrands = view.brands.length > 0 || (result.rows.length > 0 && facets.brands.length > 1);
  const showModels = view.models.length > 0 || (result.rows.length > 0 && facets.models.length > 1);
  const attrFacets = visibleAttrFacets.value;
  const totalExtraAttrs = Math.max(0, facets.totalAttrs - facets.attrs.length);
  const shownExtraAttrs = Math.max(0, attrFacets.length - facets.attrs.length);
  const remainingAttrs = Math.max(0, totalExtraAttrs - shownExtraAttrs);
  const nextBatch = Math.min(ATTR_BATCH_SIZE, remainingAttrs);
  const showAttrs = showBrands || showModels || facets.totalAttrs > 0;
  let moreAttrsLabel = '';
  if (remainingAttrs > 0) {
    if (attrFacets.length === 0) {
      moreAttrsLabel =
        remainingAttrs > ATTR_BATCH_SIZE
          ? `Show ${format.num(nextBatch)} of ${format.num(remainingAttrs)} attributes`
          : `Show ${format.plural(remainingAttrs, 'attribute')}`;
    } else if (remainingAttrs > ATTR_BATCH_SIZE) {
      moreAttrsLabel = `Show ${format.num(nextBatch)} more (${format.num(remainingAttrs)} left)`;
    } else {
      moreAttrsLabel = `Show ${format.num(remainingAttrs)} more ${remainingAttrs === 1 ? 'attribute' : 'attributes'}`;
    }
  }
  const collapseAttrsLabel = facets.attrs.length > 0 ? 'Show fewer' : 'Hide attributes';
  if (!result.correctedSearch && !totalChips && !showTypes && !showAttrs) {
    return null;
  }
  return (
    <div class="refinements">
      {result.correctedSearch && (
        <p class="did-you-mean" role="status">
          No lots match <strong>“{view.search.trim()}”</strong>. Showing results for{' '}
          <button
            type="button"
            class="btn-text"
            title="Search for this instead"
            onClick={() => setView({ search: result.correctedSearch ?? '' })}
          >
            “{result.correctedSearch}”
          </button>
          .
        </p>
      )}
      {breadcrumbs.length > 0 && <CategoryBreadcrumbs breadcrumbs={breadcrumbs} />}
      {exTypeChips.length > 0 && (
        // Hiding item types can accumulate dozens, so they share one row that scrolls sideways.
        <div class="chips chips-scroll" aria-label="Hidden item types">
          {exTypeChips.map(chipButton)}
        </div>
      )}
      {(otherChips.length > 0 || activeRuleLabel != null || showClearAll) && (
        <div class="chips" aria-label="Active filters">
          {activeRuleLabel != null && (
            <button
              type="button"
              key="filteredRule"
              class="chip"
              title={`Show all filtered lots (clear ${activeRuleLabel})`}
              onClick={() => (filteredRuleId.value = null)}
            >
              <span>Filter: {activeRuleLabel}</span>
              <Icon name="close" size={14} />
            </button>
          )}
          {otherChips.map(chipButton)}
          {showClearAll && (
            <button
              type="button"
              class="btn-text chips-clear"
              onClick={() => {
                filteredRuleId.value = null;
                setView({ ...DEFAULT_VIEW, sort: view.sort, categories: view.categories });
              }}
            >
              Clear all
            </button>
          )}
        </div>
      )}
      {showTypes && (
        <div class="type-pills" aria-label="Narrow by item type">
          <span class="muted">Item type:</span>
          {types.map(t => (
            <button
              type="button"
              key={t.value}
              class="type-pill"
              onClick={() => setView({ types: [t.value] })}
            >
              {t.label} <span class="count">{format.num(t.count)}</span>
            </button>
          ))}
        </div>
      )}
      {showAttrs && (
        <div class="attr-menus" aria-label="Filter by brand, model, or attribute">
          {showBrands && (
            <AttrMenu
              label="Brand"
              facets={facets.brands}
              selected={view.brands}
              findName="brands"
              onToggle={b =>
                setView({
                  brands: view.brands.includes(b)
                    ? view.brands.filter(x => x !== b)
                    : [...view.brands, b],
                })
              }
              onClear={() => setView({ brands: [] })}
            />
          )}
          {showModels && (
            <AttrMenu
              label="Model"
              facets={facets.models}
              selected={view.models}
              findName="models"
              onToggle={m =>
                setView({
                  models: view.models.includes(m)
                    ? view.models.filter(x => x !== m)
                    : [...view.models, m],
                })
              }
              onClear={() => setView({ models: [] })}
            />
          )}
          {attrFacets.map(group => {
            const prefix = `${group.key}:`;
            const selected = view.attrs.filter(a => a.startsWith(prefix));
            const rest = view.attrs.filter(a => !a.startsWith(prefix));
            return (
              <AttrMenu
                key={group.key}
                label={group.label}
                facets={group.facets}
                selected={selected}
                onToggle={v => {
                  let attrs = [...view.attrs, v];
                  if (selected.includes(v)) {
                    attrs = view.attrs.filter(x => x !== v);
                  }
                  setView({ attrs });
                }}
                onClear={() => setView({ attrs: rest })}
              />
            );
          })}
          {remainingAttrs > 0 && (
            <button
              type="button"
              class="attr-menus-toggle"
              onClick={() => (extraAttrLimit.value += ATTR_BATCH_SIZE)}
            >
              {moreAttrsLabel}
            </button>
          )}
          {shownExtraAttrs > 0 && (
            <button
              type="button"
              class="attr-menus-toggle"
              onClick={() => (extraAttrLimit.value = 0)}
            >
              {collapseAttrsLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
