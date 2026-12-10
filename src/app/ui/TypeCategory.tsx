import { useEffect, useMemo, useRef, useState } from 'preact/hooks';

import * as format from '../../shared/format';
import { KEYS, type CustomCategory } from '../../shared/keys';
import { siteCategoriesFromLots } from '../logic/categories';
import {
  CATEGORY_PATH_SEP,
  categoryIndex,
  categoryPath,
  compileCategories,
  customCategoryValue,
} from '../logic/categoryTree';
// Quick command-palette dialog behind the + button next to the item type on a lot card:
// pick an existing category or create a new one (optionally with similar item types) in one step.
import {
  categoryError,
  defaultCategoryName,
  defaultCategoryParent,
  filterCategoryChoices,
  findSimilarTypes,
  planTypeCategory,
  sortCategoryChoices,
} from '../logic/typeCategory';
import { saveCustomCategories } from '../server/categories';
import { getSetting, setSetting } from '../server/settings';
import { toast } from '../server/toast';
import { Dialog } from './Dialog';
import { Icon } from './icons';

const CREATE_KEY = '__create__';

type Option =
  | { key: string; kind: 'add'; category: CustomCategory; path: string }
  | { key: typeof CREATE_KEY; kind: 'new'; name: string };

/** Split "Tools › Power › Drills" into muted ancestor prefix and leaf name. */
function splitPath(path: string): { prefix: string; leaf: string } {
  const idx = path.lastIndexOf(CATEGORY_PATH_SEP);
  if (idx < 0) {
    return { prefix: '', leaf: path };
  }
  return {
    prefix: path.slice(0, idx + CATEGORY_PATH_SEP.length),
    leaf: path.slice(idx + CATEGORY_PATH_SEP.length),
  };
}

export function TypeCategory({
  lot,
  lots,
  onClose,
}: {
  lot: Lot;
  lots: Lot[];
  onClose: () => void;
}) {
  const type = lot.itemType!;
  const site = lot.category;
  const cats = getSetting(KEYS.customCategories);
  const lastCategory = getSetting(KEYS.lastCategory);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const siteCategories = useMemo(() => {
    const list = siteCategoriesFromLots(lots);
    if (!list.some(s => s.value === site.value)) {
      return [...list, site];
    }
    return list;
  }, [lots, site]);
  const siteLabels = useMemo(
    () => new Map(siteCategories.map(s => [s.value, s.label])),
    [siteCategories],
  );

  // The lot's custom category (if any) and the last-used category.
  const current = cats[categoryIndex(lot, compileCategories(cats))];
  const currentValue = current ? customCategoryValue(current) : null;
  const last = cats.find(c => customCategoryValue(c) === lastCategory || c.name === lastCategory);
  const lastValue = last ? customCategoryValue(last) : null;

  // Categories nested under this lot's site category first, then A–Z.
  const choices = useMemo(
    () => sortCategoryChoices(cats, site.value, siteLabels),
    [cats, site.value, siteLabels],
  );
  const [query, setQuery] = useState('');
  const [parent, setParent] = useState<string | null>(() =>
    defaultCategoryParent(current, site.value),
  );
  const [extra, setExtra] = useState<string[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);

  const labelOf = (c: CustomCategory) => categoryPath(c, cats, siteLabels);
  const parentLabel = useMemo(() => {
    if (!parent) {
      return 'Top level';
    }
    const custom = cats.find(c => customCategoryValue(c) === parent);
    if (custom) {
      return categoryPath(custom, cats, siteLabels);
    }
    return siteLabels.get(parent) ?? parent;
  }, [parent, cats, siteLabels]);

  const filtered = useMemo(
    () => filterCategoryChoices(choices, query, cats, siteLabels, lastValue, currentValue),
    [choices, query, cats, siteLabels, lastValue, currentValue],
  );

  const newName = query.trim() || defaultCategoryName(type);
  const createError = categoryError('new', undefined, newName, cats, parent);
  const canCreate = createError === null;

  const options = useMemo<Option[]>(() => {
    const list: Option[] = filtered.map(category => ({
      key: customCategoryValue(category),
      kind: 'add',
      category,
      path: categoryPath(category, cats, siteLabels),
    }));
    if (canCreate) {
      list.push({ key: CREATE_KEY, kind: 'new', name: newName });
    }
    return list;
  }, [filtered, cats, siteLabels, canCreate, newName]);

  const activeOption =
    (activeKey ? options.find(o => o.key === activeKey) : undefined) ?? options[0] ?? null;
  const activeIndex = activeOption ? options.indexOf(activeOption) : -1;

  const mainCount = useMemo(() => lots.filter(l => l.itemType === type).length, [lots, type]);
  const similar = useMemo(() => findSimilarTypes(lots, type), [lots, type]);

  // Preview the impact of the currently highlighted option.
  const preview = useMemo(() => {
    if (!activeOption) {
      return null;
    }
    return planTypeCategory({
      cats,
      mode: activeOption.kind,
      existing: activeOption.kind === 'add' ? activeOption.category : undefined,
      name: activeOption.kind === 'new' ? activeOption.name : '',
      parent: activeOption.kind === 'new' ? parent : null,
      type,
      extra,
      lots,
    });
  }, [cats, activeOption, parent, type, extra, lots]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector('.is-active');
    if (activeEl instanceof HTMLElement && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeOption?.key]);

  const commit = (option: Option) => {
    const existing = option.kind === 'add' ? option.category : undefined;
    const err = categoryError(
      option.kind,
      existing,
      option.kind === 'new' ? option.name : '',
      cats,
      option.kind === 'new' ? parent : null,
    );
    if (err) {
      return;
    }
    const { next, target, taken } = planTypeCategory({
      cats,
      mode: option.kind,
      existing,
      name: option.kind === 'new' ? option.name : '',
      parent: option.kind === 'new' ? parent : null,
      type,
      extra,
      lots,
    });
    const category = next[target];
    if (!category) {
      throw new Error('Selected category is missing');
    }
    saveCustomCategories(next);
    setSetting(KEYS.lastCategory, customCategoryValue(category));
    toast(
      'good',
      `${existing ? 'Updated' : 'Created'} “${categoryPath(category, next, siteLabels)}” · ${format.plural(taken.length, 'open lot')}`,
    );
    onClose();
  };

  const moveActive = (delta: number) => {
    if (!options.length) {
      return;
    }
    const idx = activeIndex < 0 ? 0 : (activeIndex + delta + options.length) % options.length;
    setActiveKey(options[idx]!.key);
  };

  const startSubcategory = (parentValue: string) => {
    setParent(parentValue);
    setQuery('');
    setActiveKey(CREATE_KEY);
    inputRef.current?.focus();
  };

  const allSimilarSelected = similar.length > 0 && similar.every(s => extra.includes(s.t));
  const targetTypes = activeOption?.kind === 'add' ? activeOption.category.types : [];

  return (
    <Dialog
      onClose={onClose}
      aria-labelledby="type-cat-title"
      onKeyDownCapture={e => {
        if (e.isComposing) {
          return;
        }
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          if (!e.repeat && activeOption) {
            commit(activeOption);
          }
          return;
        }
        if (
          !(e.target instanceof HTMLElement) ||
          !e.target.matches('dialog, form, input[type="search"]')
        ) {
          return;
        }
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          moveActive(1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          moveActive(-1);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (!e.repeat && activeOption) {
            commit(activeOption);
          }
        }
      }}
    >
      <form
        class="confirm type-cat"
        tabIndex={-1}
        onSubmit={e => {
          e.preventDefault();
          if (activeOption) {
            commit(activeOption);
          }
        }}
      >
        <div class="type-cat-head">
          <h2 id="type-cat-title">Categorize “{type}”</h2>
          <button
            type="button"
            class="icon-btn"
            aria-label="Close"
            title="Close (Esc)"
            onClick={onClose}
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        <div class="type-cat-types-bar">
          <div class="type-cat-chips" role="group" aria-label="Item types to include">
            <span class="type-cat-chip is-primary">
              <span>{type}</span>
              {mainCount > 0 && <span class="type-cat-count">{format.num(mainCount)}</span>}
            </span>
            {similar.map(({ t, count }) => {
              const on = extra.includes(t);
              const already = targetTypes.includes(t);
              return (
                <button
                  key={t}
                  type="button"
                  class={`type-cat-chip ${on ? 'is-on' : ''} ${already && !on ? 'is-in-target' : ''}`}
                  aria-pressed={on}
                  title={already ? `${t} (already in highlighted category)` : `Also include ${t}`}
                  onClick={() => setExtra(on ? extra.filter(x => x !== t) : [...extra, t])}
                >
                  <span>{t}</span>
                  <span class="type-cat-count">{format.num(count)}</span>
                </button>
              );
            })}
            {similar.length > 1 && (
              <button
                type="button"
                class="btn-text type-cat-all"
                onClick={() => setExtra(allSimilarSelected ? [] : similar.map(s => s.t))}
              >
                {allSimilarSelected ? 'None' : 'All'}
              </button>
            )}
          </div>
        </div>

        <div class="type-cat-search-wrap">
          <input
            ref={inputRef}
            type="search"
            class="type-cat-search"
            role="combobox"
            aria-label="Filter categories or enter a new category name"
            aria-expanded="true"
            aria-controls="type-cat-list"
            placeholder={
              cats.length
                ? 'Filter categories or type a new name…'
                : 'New category name (Enter for default)…'
            }
            autoFocus
            value={query}
            onInput={e => {
              setQuery(e.currentTarget.value);
              setActiveKey(null);
            }}
          />
        </div>

        {cats.length > 0 && (
          <div
            ref={listRef}
            id="type-cat-list"
            class="type-cat-list"
            role="listbox"
            aria-label="Existing categories"
          >
            {filtered.map(category => {
              const value = customCategoryValue(category);
              const path = labelOf(category);
              const { prefix, leaf } = splitPath(path);
              const isActive = activeOption?.key === value;
              const isRecent = value === lastValue;
              const isCurrent = value === currentValue;
              return (
                <div
                  key={value}
                  class={`type-cat-row ${isActive ? 'is-active' : ''}`}
                  role="option"
                  aria-selected={isActive}
                  onMouseEnter={() => setActiveKey(value)}
                >
                  <button
                    type="button"
                    class="type-cat-pick"
                    tabIndex={-1}
                    onClick={() => commit({ key: value, kind: 'add', category, path })}
                  >
                    <span class="type-cat-path">
                      {prefix && <span class="type-cat-ancestors">{prefix}</span>}
                      <span class="type-cat-leaf">{leaf}</span>
                    </span>
                    <span class="type-cat-meta">
                      {isCurrent && <span class="type-cat-badge">Current</span>}
                      {isRecent && !isCurrent && <span class="type-cat-badge">Recent</span>}
                      <span class="muted small">{format.num(category.types.length)}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    class="icon-btn type-cat-sub"
                    tabIndex={-1}
                    title={`Create subcategory under ${path}`}
                    aria-label={`Create subcategory under ${path}`}
                    onClick={e => {
                      e.stopPropagation();
                      startSubcategory(value);
                    }}
                  >
                    <Icon name="add" size={14} />
                  </button>
                </div>
              );
            })}
            {!filtered.length && (
              <p class="type-cat-empty muted small" role="status">
                No existing categories match “{query.trim()}”.
              </p>
            )}
          </div>
        )}

        <div class={`type-cat-create ${activeOption?.key === CREATE_KEY ? 'is-active' : ''}`}>
          {canCreate ? (
            <button
              type="button"
              class="type-cat-create-btn"
              onMouseEnter={() => setActiveKey(CREATE_KEY)}
              onClick={() => commit({ key: CREATE_KEY, kind: 'new', name: newName })}
            >
              <Icon name="add" size={16} />
              <span class="type-cat-create-label">
                New <strong>“{newName}”</strong>
              </span>
            </button>
          ) : (
            <span class="type-cat-create-disabled muted small">
              “{newName}” already exists in {parentLabel}
            </span>
          )}
          <label class="type-cat-parent">
            <span class="muted small">in</span>
            <select
              aria-label="Parent category"
              value={parent ?? ''}
              onChange={e => {
                setParent(e.currentTarget.value || null);
                setActiveKey(CREATE_KEY);
                inputRef.current?.focus();
              }}
            >
              <option value="">Top level</option>
              {siteCategories.length > 0 && (
                <optgroup label="Site categories">
                  {siteCategories.map(s => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </optgroup>
              )}
              {choices.length > 0 && (
                <optgroup label="Custom categories">
                  {choices.map(c => {
                    const value = customCategoryValue(c);
                    return (
                      <option key={value} value={value}>
                        {labelOf(c)}
                      </option>
                    );
                  })}
                </optgroup>
              )}
            </select>
          </label>
        </div>

        <div class="type-cat-foot">
          {preview && preview.losing.length > 0 ? (
            <span class="muted small">
              Moves {format.plural(preview.types.length, 'type')} out of{' '}
              {preview.losing.map(c => `“${labelOf(c)}”`).join(', ')}.
            </span>
          ) : (
            <span class="muted small type-cat-hint">
              ↑↓ navigate · ↵ {activeOption?.kind === 'new' ? 'create' : 'add'}
              {preview ? ` (${format.plural(preview.taken.length, 'lot')})` : ''} · Esc close
            </span>
          )}
        </div>
      </form>
    </Dialog>
  );
}
