import { useEffect, useMemo, useState } from 'preact/hooks';

import { CDN } from '../../shared/constants';
import { retailBreakdown, retailWithTax } from '../../shared/cost';
import { compileFilter } from '../../shared/filters';
import * as format from '../../shared/format';
import { KEYS, lotHref } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import {
  buildHiddenEntries,
  buildRegexEntries,
  buildTypeEntries,
  FILTERS_PATH,
  filterAndSortHidden,
  filterAndSortRegexes,
  filterAndSortTypes,
  filtersTabFromUrl,
  filtersTabUrl,
  highlightPatternParts,
  matchingLotsForPattern,
  matchingLotsForType,
  parseTypeInput,
  type FiltersTab,
  type HiddenLotEntry,
  type HiddenSort,
  type HiddenStatusFilter,
  type RegexFilterEntry,
  type RegexFilterMode,
  type CountSort,
  type FilterEntry,
  filterLabel,
} from '../logic/filtersPage';
import { ago, timeLabel } from '../logic/util';
import { lots } from '../server/catalog';
import { clock, EVERY_30_SECONDS } from '../server/reactive';
import { useSetting } from '../server/settings';
import { toast } from '../server/toast';
import { Icon } from './icons';
import { PatternText } from './PatternText';
import { Toasts } from './Toasts';

const PREVIEW_PAGE_SIZE = 50;

const parseCountSort = (value: string): CountSort => {
  if (value === 'alpha' || value === 'fewest') {
    return value;
  }
  return 'matches';
};

const parseHiddenSort = (value: string): HiddenSort => {
  if (value === 'oldest' || value === 'ending' || value === 'title') {
    return value;
  }
  return 'recent';
};

function filterPill(
  label: string,
  count: number,
  active: boolean,
  onClick: () => void,
  bad = false,
) {
  return (
    <button
      type="button"
      class={bad ? 'fm-pill fm-pill-bad' : 'fm-pill'}
      aria-pressed={active}
      onClick={onClick}
    >
      {label} ({format.num(count)})
    </button>
  );
}

function useFilterBar(listMode?: 'filtered' | 'browse') {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<CountSort>('matches');
  const placeholder = {
    filtered: 'Search filtered item types…',
    browse: 'Search unfiltered open item types…',
    regex: 'Search saved patterns…',
  }[listMode ?? 'regex'];
  const filterBar = (
    <div class="fm-filter-bar">
      <input
        type="search"
        class="fm-search"
        placeholder={placeholder}
        aria-label={listMode ? 'Search item types' : 'Search saved regex patterns'}
        value={query}
        onInput={event => setQuery(event.currentTarget.value)}
      />
      <select
        class="fm-sort"
        aria-label={listMode ? 'Sort item types' : 'Sort regex patterns'}
        value={sort}
        onChange={event => setSort(parseCountSort(event.currentTarget.value))}
      >
        <option value="matches">Most matches</option>
        <option value="alpha">A–Z</option>
        <option value="fewest">Fewest matches</option>
      </select>
    </div>
  );
  return { query, sort, filterBar };
}

function FilterList({
  entries,
  selected,
  label,
  select,
  adding,
  action,
}: {
  entries: FilterEntry[];
  selected: Nullable<string>;
  label: string;
  select: (value: string) => void;
  adding?: boolean;
  action: (value: string) => void;
}) {
  return (
    <ul class="fm-item-list">
      {!entries.length && <li class="muted fm-empty">No {label} match this view.</li>}
      {entries.map(entry => {
        const name = filterLabel(entry);
        const current = name === selected;
        const invalid = 'valid' in entry && !entry.valid;
        const title = adding ? `Filter out ${name}` : `Remove ${name}`;
        return (
          <li
            key={name}
            class={`fm-item-row ${current ? 'selected' : ''} ${invalid ? 'filter-error' : ''}`}
          >
            <button
              type="button"
              class="fm-item-select"
              aria-current={current ? 'true' : undefined}
              onClick={() => select(name)}
            >
              {'pattern' in entry ? (
                <PatternText pattern={name} />
              ) : (
                <span class="fm-type-name">{name}</span>
              )}
              <span class="fm-count">{invalid ? 'invalid' : format.num(entry.count)}</span>
            </button>
            <button
              type="button"
              class={adding ? 'icon-btn fm-row-add' : 'icon-btn fm-row-delete'}
              title={title}
              aria-label={title}
              onClick={() => action(name)}
            >
              <Icon name={adding ? 'add' : 'delete'} size={16} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function HighlightedTitle({ title, pattern }: { title: string; pattern?: string | undefined }) {
  const clean = format.lotTitle(title);
  if (!pattern?.trim()) {
    return <>{clean}</>;
  }
  const parts = highlightPatternParts(clean, pattern);
  return <>{parts.map((part, i) => (part.match ? <mark key={i}>{part.text}</mark> : part.text))}</>;
}

function PreviewLot({
  lot,
  now,
  pattern,
  hidden,
}: {
  lot: Nullable<Lot>;
  now: number;
  pattern?: string | undefined;
  hidden?: HiddenLotEntry;
}) {
  const thumb = lot?.images[0]?.image_thumb;
  const time = lot && timeLabel(endsAtMs(lot), now);
  return (
    <>
      {thumb ? (
        <img class="fm-thumb" src={`${CDN}/${thumb}`} alt="" loading="lazy" decoding="async" />
      ) : (
        <span class="fm-thumb fm-noimg" aria-hidden="true" />
      )}
      <div class="fm-lot-main">
        {lot ? (
          <a class="fm-lot-title" href={`/?lot=${lot.id}`} target="_blank" rel="noreferrer">
            <HighlightedTitle title={lot.title} pattern={pattern} />
          </a>
        ) : (
          <span class="fm-lot-title muted">{format.lotTitle(hidden?.title ?? '')}</span>
        )}
        <div class="fm-lot-meta">
          {lot?.brand && <span class="fm-chip">{lot.brand}</span>}
          {lot?.itemType && <span class="fm-chip">{lot.itemType}</span>}
          {lot && time ? (
            <>
              <span class="fm-price">{format.dollars(lot.current_price)}</span>
              {lot.estimated_retail_price > 0 && (
                <span class="muted" title={retailBreakdown(lot.estimated_retail_price)}>
                  retail {format.money(retailWithTax(lot.estimated_retail_price))}
                </span>
              )}
              <span class={time.soon ? 'fm-soon' : 'muted'}>{time.text}</span>
            </>
          ) : (
            <span class="fm-chip">Closed / unavailable</span>
          )}
          {hidden && (
            <span class="muted" title={format.dateTime(hidden.ts)}>
              Hidden {ago(hidden.ts, now)}
            </span>
          )}
        </div>
      </div>
      {lot && (
        <a
          class="icon-btn"
          href={lotHref(lot.auction_period, lot.id)}
          target="_blank"
          rel="noreferrer"
          title="Open on auction site"
          aria-label={`Open ${format.lotTitle(lot.title)} on auction site`}
        >
          <Icon name="open" size={16} />
        </a>
      )}
    </>
  );
}

function MatchedLotPreviewList({
  matchedLots,
  now,
  highlightPattern,
  emptyText,
}: {
  matchedLots: readonly Lot[];
  now: number;
  highlightPattern?: string | undefined;
  emptyText: string;
}) {
  const [limit, setLimit] = useState(PREVIEW_PAGE_SIZE);

  useEffect(() => {
    setLimit(PREVIEW_PAGE_SIZE);
  }, [matchedLots]);

  if (!matchedLots.length) {
    return <p class="muted fm-empty">{emptyText}</p>;
  }

  const shown = matchedLots.slice(0, limit);
  const remaining = matchedLots.length - shown.length;

  return (
    <div class="fm-preview">
      <div class="fm-preview-head">
        <span class="fm-kicker">{format.plural(matchedLots.length, 'matching open lot')}</span>
      </div>
      <ul class="fm-lot-list">
        {shown.map(lot => {
          return (
            <li key={lot.id} class="fm-lot-row">
              <PreviewLot lot={lot} now={now} pattern={highlightPattern} />
            </li>
          );
        })}
      </ul>
      {remaining > 0 && (
        <button
          type="button"
          class="btn btn-outline btn-small fm-more"
          onClick={() => setLimit(n => n + PREVIEW_PAGE_SIZE)}
        >
          Show more ({format.num(remaining)} remaining)
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Regex Filters Tab
// ---------------------------------------------------------------------------

function RegexFiltersTab({ openLots, now }: { openLots: readonly Lot[]; now: number }) {
  const [words, setWords] = useSetting(KEYS.words);
  const [draft, setDraft] = useState('');
  const { query, sort, filterBar } = useFilterBar();
  const [mode, setMode] = useState<RegexFilterMode>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [editText, setEditText] = useState('');

  const entries = useMemo(() => buildRegexEntries(words, openLots), [words, openLots]);
  const invalidCount = useMemo(() => entries.filter(e => !e.valid).length, [entries]);
  const zeroCount = useMemo(() => entries.filter(e => e.valid && e.count === 0).length, [entries]);
  const visible = useMemo(
    () => filterAndSortRegexes(entries, query, sort, mode),
    [entries, query, sort, mode],
  );

  const activeEntry: RegexFilterEntry | null =
    visible.find(e => e.pattern === selected) ??
    entries.find(e => e.pattern === selected) ??
    visible[0] ??
    null;

  useEffect(() => {
    setEditText(activeEntry?.pattern ?? '');
  }, [activeEntry?.pattern]);

  const draftTrimmed = draft.trim();
  const draftDuplicate = Boolean(draftTrimmed && words.includes(draftTrimmed));
  const draftMatches = useMemo(
    () => (draftTrimmed ? matchingLotsForPattern(draftTrimmed, openLots) : null),
    [draftTrimmed, openLots],
  );
  const draftValid = draftTrimmed !== '' && draftMatches !== null;

  const editTrimmed = editText.trim();
  const editChanged = activeEntry != null && editTrimmed !== activeEntry.pattern;
  const editDuplicate = Boolean(editChanged && editTrimmed && words.some(w => w === editTrimmed));
  const editMatches = useMemo(
    () => (activeEntry ? matchingLotsForPattern(editTrimmed, openLots) : null),
    [activeEntry, editTrimmed, openLots],
  );
  const editValid = editTrimmed !== '' && editMatches !== null;

  const addPattern = () => {
    if (!draftTrimmed) {
      return;
    }
    if (!compileFilter(draftTrimmed)) {
      return;
    }
    if (draftDuplicate) {
      setSelected(draftTrimmed);
      setDraft('');
      return;
    }
    setWords([...words, draftTrimmed].toUnique());
    setSelected(draftTrimmed);
    setDraft('');
    toast('good', `Added regex filter: ${draftTrimmed}`);
  };

  const removePattern = (pattern: string) => {
    setWords(words.filter(w => w !== pattern));
    if (selected === pattern) {
      setSelected(null);
    }
    toast('info', `Removed regex filter: ${pattern}`);
  };

  const saveEdit = () => {
    if (!activeEntry || !editValid || !editChanged || editDuplicate) {
      return;
    }
    setWords(words.map(w => (w === activeEntry.pattern ? editTrimmed : w)).toUnique());
    setSelected(editTrimmed);
    toast('good', 'Updated regex filter');
  };

  let editStatus = `Matches ${format.plural(editMatches?.length ?? 0, 'open lot')}`;
  if (!editTrimmed) {
    editStatus = 'Pattern cannot be empty';
  } else if (editMatches === null) {
    editStatus = 'Invalid regular expression';
  } else if (editDuplicate) {
    editStatus = 'That pattern already exists';
  } else if (editChanged) {
    editStatus = `Preview: matches ${format.plural(editMatches.length, 'open lot')} (⌘/Ctrl+Enter to save)`;
  }

  let draftStatus = 'Case-insensitive, whole words in title or exact brand match.';
  let draftStatusClass = 'muted small';
  if (draftTrimmed) {
    if (draftMatches === null) {
      draftStatus = 'Invalid regular expression';
      draftStatusClass = 'error small';
    } else if (draftDuplicate) {
      draftStatus = `Already in filters · matches ${format.plural(draftMatches.length, 'open lot')}`;
      draftStatusClass = 'fm-warn small';
    } else {
      draftStatus = `Matches ${format.plural(draftMatches.length, 'open lot')}`;
      draftStatusClass = 'muted small';
    }
  }

  let detail = (
    <p class="muted fm-empty">
      No regex filters yet. Add one on the left to start filtering lots by title or brand.
    </p>
  );
  if (draftTrimmed) {
    detail = (
      <div class="fm-inspector">
        <div class="fm-inspector-head">
          <div>
            <span class="fm-kicker">Live draft preview</span>
            <h2 class="fm-detail-title">
              <PatternText pattern={draftTrimmed} />
            </h2>
          </div>
          <div class="fm-inspector-actions">
            <button type="button" class="btn btn-small" disabled={!draftValid} onClick={addPattern}>
              {draftDuplicate ? 'Already saved' : 'Add filter'}
            </button>
            <button type="button" class="btn btn-outline btn-small" onClick={() => setDraft('')}>
              Clear
            </button>
          </div>
        </div>
        {draftMatches === null ? (
          <p class="error">Invalid regular expression — fix syntax to preview matching lots.</p>
        ) : (
          <MatchedLotPreviewList
            matchedLots={draftMatches}
            now={now}
            highlightPattern={draftTrimmed}
            emptyText="No open lots match this pattern right now."
          />
        )}
      </div>
    );
  } else if (activeEntry) {
    detail = (
      <div class="fm-inspector">
        <div class="fm-inspector-head">
          <div>
            <span class="fm-kicker">Regex pattern</span>
            <h2 class="fm-detail-title">
              <PatternText pattern={activeEntry.pattern} />
            </h2>
          </div>
          <div class="fm-inspector-actions">
            {activeEntry.valid && (
              <a
                class="btn btn-outline btn-small"
                href={`/?${new URLSearchParams({ filtered: '1', filteredPattern: activeEntry.pattern })}`}
                target="_blank"
                rel="noreferrer"
              >
                Open in catalog <Icon name="open" size={14} />
              </a>
            )}
            <button
              type="button"
              class="btn btn-outline btn-small fm-btn-danger"
              onClick={() => removePattern(activeEntry.pattern)}
            >
              <Icon name="delete" size={15} /> Remove
            </button>
          </div>
        </div>

        <div class="fm-editor-box">
          <label class="fm-kicker" for="regex-editor">
            Edit pattern
          </label>
          <textarea
            id="regex-editor"
            class={`fm-mono-textarea ${!editValid || editDuplicate ? 'has-error' : ''}`}
            spellcheck={false}
            rows={Math.min(6, Math.max(2, Math.ceil(editText.length / 64)))}
            value={editText}
            onInput={e => setEditText(e.currentTarget.value)}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                saveEdit();
              }
            }}
          />
          <div class="fm-editor-footer">
            <span class={!editValid || editDuplicate ? 'error small' : 'muted small'}>
              {editStatus}
            </span>
            <div class="fm-inspector-actions">
              {editChanged && (
                <button
                  type="button"
                  class="btn btn-outline btn-small"
                  onClick={() => setEditText(activeEntry.pattern)}
                >
                  Reset
                </button>
              )}
              <button
                type="button"
                class="btn btn-small"
                disabled={!editValid || !editChanged || editDuplicate}
                onClick={saveEdit}
              >
                Save
              </button>
            </div>
          </div>
        </div>

        {editMatches === null ? (
          <p class="error">Fix the regular expression above to preview matching open lots.</p>
        ) : (
          <MatchedLotPreviewList
            matchedLots={editMatches}
            now={now}
            highlightPattern={editTrimmed}
            emptyText="No open lots match this pattern right now."
          />
        )}
      </div>
    );
  }

  return (
    <div class="fm-split">
      <section class="fm-list-pane" aria-label="Regex filter list">
        <div class="fm-pane-head">
          <div class="fm-add-row">
            <input
              type="text"
              class={`fm-mono-input ${draftTrimmed && !draftValid ? 'has-error' : ''}`}
              placeholder="Add regex, e.g. batter(y|ies)"
              aria-label="Add regex filter"
              spellcheck={false}
              autocomplete="off"
              value={draft}
              onInput={e => setDraft(e.currentTarget.value)}
              onKeyDown={e => e.key === 'Enter' && addPattern()}
            />
            <button type="button" class="btn btn-small" disabled={!draftValid} onClick={addPattern}>
              {draftDuplicate ? 'Select' : 'Add'}
            </button>
          </div>
          <p class={draftStatusClass}>{draftStatus}</p>

          {filterBar}

          <div class="fm-pills" role="group" aria-label="Filter regex list">
            {filterPill('All', entries.length, mode === 'all', () => setMode('all'))}
            {filterPill('0 matches', zeroCount, mode === 'zero', () => setMode('zero'))}
            {invalidCount > 0 &&
              filterPill(
                'Invalid',
                invalidCount,
                mode === 'invalid',
                () => setMode('invalid'),
                true,
              )}
          </div>
        </div>

        <FilterList
          entries={visible}
          selected={draftTrimmed ? null : activeEntry?.pattern}
          label="regex patterns"
          select={pattern => {
            setDraft('');
            setSelected(pattern);
          }}
          action={removePattern}
        />
      </section>

      <section class="fm-detail-pane" aria-label="Regex filter inspector">
        {detail}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Item Type Filters Tab
// ---------------------------------------------------------------------------

function ItemTypeFiltersTab({ openLots, now }: { openLots: readonly Lot[]; now: number }) {
  const [filterTypes, setFilterTypes] = useSetting(KEYS.filterTypes);
  const [input, setInput] = useState('');
  const [listMode, setListMode] = useState<'filtered' | 'browse'>('filtered');
  const { query, sort, filterBar } = useFilterBar(listMode);
  const [zeroOnly, setZeroOnly] = useState(false);
  const [selectedType, setSelectedType] = useState<string | null>(null);

  const { filtered, available } = useMemo(
    () => buildTypeEntries(filterTypes, openLots),
    [filterTypes, openLots],
  );
  const filteredSet = useMemo(
    () => filterTypes.map(t => t.trim().toLowerCase()).toSet(),
    [filterTypes],
  );
  const zeroCount = useMemo(() => filtered.filter(e => e.count === 0).length, [filtered]);

  const activeList = listMode === 'filtered' ? filtered : available;
  const visible = useMemo(
    () => filterAndSortTypes(activeList, query, sort, listMode === 'filtered' && zeroOnly),
    [activeList, query, sort, listMode, zeroOnly],
  );

  const activeType =
    visible.find(e => e.type === selectedType)?.type ??
    filtered.find(e => e.type === selectedType)?.type ??
    available.find(e => e.type === selectedType)?.type ??
    visible[0]?.type ??
    null;

  const activeIsFiltered = activeType != null && filteredSet.has(activeType.trim().toLowerCase());
  const matchedLots = useMemo(
    () => (activeType ? matchingLotsForType(activeType, openLots) : []),
    [activeType, openLots],
  );

  const parsedInput = useMemo(() => parseTypeInput(input), [input]);
  const addTypes = (types: string[]) => {
    const fresh = types.filter(t => !filteredSet.has(t));
    if (!fresh.length) {
      return;
    }
    setFilterTypes([...filterTypes, ...fresh].toUnique());
    setSelectedType(fresh[0]!);
    toast(
      'good',
      fresh.length === 1
        ? `Filtered item type: ${fresh[0]}`
        : `Filtered ${format.plural(fresh.length, 'item type')}`,
    );
  };

  const handleAddInput = () => {
    if (!parsedInput.length) {
      return;
    }
    addTypes(parsedInput);
    setInput('');
  };

  const removeType = (type: string) => {
    const key = type.trim().toLowerCase();
    setFilterTypes(filterTypes.filter(t => t.trim().toLowerCase() !== key));
    if (selectedType?.trim().toLowerCase() === key) {
      setSelectedType(null);
    }
    toast('info', `Removed item type filter: ${type}`);
  };

  return (
    <div class="fm-split">
      <section class="fm-list-pane" aria-label="Item type filters">
        <div class="fm-pane-head">
          <div class="fm-add-row">
            <input
              type="text"
              placeholder="Add item type(s), comma-separated…"
              aria-label="Add item type filter"
              autocomplete="off"
              list="fm-open-type-options"
              value={input}
              onInput={e => setInput(e.currentTarget.value)}
              onKeyDown={e => e.key === 'Enter' && handleAddInput()}
            />
            <datalist id="fm-open-type-options">
              {available.map(entry => (
                <option key={entry.type} value={entry.type} />
              ))}
            </datalist>
            <button
              type="button"
              class="btn btn-small"
              disabled={!parsedInput.length}
              onClick={handleAddInput}
            >
              Add
            </button>
          </div>

          <div class="fm-pills" role="group" aria-label="Item type list mode">
            {filterPill('Filtered', filtered.length, listMode === 'filtered', () =>
              setListMode('filtered'),
            )}
            {filterPill('Unfiltered open types', available.length, listMode === 'browse', () =>
              setListMode('browse'),
            )}
            {listMode === 'filtered' &&
              zeroCount > 0 &&
              filterPill('0 matches', zeroCount, zeroOnly, () => setZeroOnly(v => !v))}
          </div>

          {filterBar}
        </div>

        <FilterList
          entries={visible}
          selected={activeType}
          label="item types"
          select={setSelectedType}
          adding={listMode === 'browse'}
          action={listMode === 'filtered' ? removeType : type => addTypes([type])}
        />
      </section>

      <section class="fm-detail-pane" aria-label="Item type inspector">
        {activeType ? (
          <div class="fm-inspector">
            <div class="fm-inspector-head">
              <div>
                <span class="fm-kicker">
                  {activeIsFiltered ? 'Filtered item type' : 'Unfiltered open item type'}
                </span>
                <h2 class="fm-detail-title">{activeType}</h2>
              </div>
              <div class="fm-inspector-actions">
                <a
                  class="btn btn-outline btn-small"
                  href={
                    activeIsFiltered
                      ? `/?${new URLSearchParams({ filtered: '1', type: activeType })}`
                      : `/?${new URLSearchParams({ type: activeType })}`
                  }
                  target="_blank"
                  rel="noreferrer"
                >
                  Open in catalog <Icon name="open" size={14} />
                </a>
                {activeIsFiltered ? (
                  <button
                    type="button"
                    class="btn btn-outline btn-small fm-btn-danger"
                    onClick={() => removeType(activeType)}
                  >
                    <Icon name="delete" size={15} /> Remove filter
                  </button>
                ) : (
                  <button
                    type="button"
                    class="btn btn-small"
                    onClick={() => addTypes([activeType])}
                  >
                    <Icon name="add" size={15} /> Filter type
                  </button>
                )}
              </div>
            </div>

            <MatchedLotPreviewList
              matchedLots={matchedLots}
              now={now}
              emptyText="No open lots have this item type right now."
            />
          </div>
        ) : (
          <p class="muted fm-empty">
            Select an item type on the left to inspect its open lots, or browse unfiltered open
            types to add filters.
          </p>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Hidden Lots Tab
// ---------------------------------------------------------------------------

function HiddenLotsTab({ catalog, now }: { catalog: ReadonlyMap<number, Lot>; now: number }) {
  const [hiddenLots, setHiddenLots] = useSetting(KEYS.hidden);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<HiddenSort>('recent');
  const [status, setStatus] = useState<HiddenStatusFilter>('all');
  const [checked, setChecked] = useState<Set<string>>(() => new Set());

  const entries = useMemo(
    () => buildHiddenEntries(hiddenLots, catalog, now),
    [hiddenLots, catalog, now],
  );
  const openCount = useMemo(() => entries.filter(e => e.open).length, [entries]);
  const closedCount = entries.length - openCount;
  const visible = useMemo(
    () => filterAndSortHidden(entries, query, sort, status),
    [entries, query, sort, status],
  );

  // Drop checked IDs that are no longer hidden.
  useEffect(() => {
    setChecked(prev => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (id in hiddenLots) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [hiddenLots]);

  const unhideIds = (ids: Iterable<string>) => {
    const drop = new Set(ids);
    if (!drop.size) {
      return;
    }
    const next = Object.fromEntries(Object.entries(hiddenLots).filter(([id]) => !drop.has(id)));
    setHiddenLots(next);
    setChecked(prev => {
      const rest = new Set(prev);
      for (const id of drop) {
        rest.delete(id);
      }
      return rest;
    });
    toast('good', `Unhid ${format.plural(drop.size, 'lot')}`);
  };

  const toggleChecked = (id: string) => {
    setChecked(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const allVisibleChecked = visible.length > 0 && visible.every(e => checked.has(e.id));
  const toggleAllVisible = () => {
    setChecked(prev => {
      const next = new Set(prev);
      if (allVisibleChecked) {
        for (const e of visible) {
          next.delete(e.id);
        }
      } else {
        for (const e of visible) {
          next.add(e.id);
        }
      }
      return next;
    });
  };

  return (
    <section class="fm-hidden-pane" aria-label="Hidden lots">
      <div class="fm-hidden-toolbar">
        <input
          type="search"
          class="fm-search"
          placeholder="Search hidden lots by title, brand, type, or ID…"
          aria-label="Search hidden lots"
          value={query}
          onInput={e => setQuery(e.currentTarget.value)}
        />
        <select
          class="fm-sort"
          aria-label="Sort hidden lots"
          value={sort}
          onChange={e => setSort(parseHiddenSort(e.currentTarget.value))}
        >
          <option value="recent">Recently hidden</option>
          <option value="oldest">Oldest hidden</option>
          <option value="ending">Ending soon</option>
          <option value="title">Title (A–Z)</option>
        </select>

        <div class="fm-pills" role="group" aria-label="Filter hidden lots by status">
          {filterPill('All', entries.length, status === 'all', () => setStatus('all'))}
          {filterPill('Open', openCount, status === 'open', () => setStatus('open'))}
          {closedCount > 0 &&
            filterPill('Closed / gone', closedCount, status === 'closed', () =>
              setStatus('closed'),
            )}
        </div>

        <div class="fm-hidden-actions">
          {visible.length > 0 && (
            <button type="button" class="btn-text small" onClick={toggleAllVisible}>
              {allVisibleChecked ? 'Deselect shown' : 'Select shown'}
            </button>
          )}
          {checked.size > 0 && (
            <button type="button" class="btn btn-small" onClick={() => unhideIds(checked)}>
              Unhide selected ({format.num(checked.size)})
            </button>
          )}
          {entries.length > 0 && (
            <button
              type="button"
              class="btn btn-outline btn-small fm-btn-danger"
              onClick={() => {
                if (confirm(`Unhide all ${format.plural(entries.length, 'hidden lot')}?`)) {
                  setHiddenLots({});
                  setChecked(new Set());
                  toast('good', 'Unhid all lots');
                }
              }}
            >
              Unhide all
            </button>
          )}
        </div>
      </div>

      {visible.length === 0 ? (
        <p class="muted fm-empty">
          {entries.length === 0 ? 'No hidden lots right now.' : 'No hidden lots match this search.'}
        </p>
      ) : (
        <ul class="fm-lot-list fm-hidden-list">
          {visible.map(entry => {
            const lot = entry.lot;
            const label = format.lotTitle(entry.title);
            return (
              <li key={entry.id} class="fm-lot-row">
                <input
                  type="checkbox"
                  class="fm-check"
                  checked={checked.has(entry.id)}
                  aria-label={`Select ${label}`}
                  onChange={() => toggleChecked(entry.id)}
                />
                <PreviewLot lot={lot} now={now} hidden={entry} />
                <button
                  type="button"
                  class="btn btn-outline btn-small"
                  title="Unhide lot"
                  onClick={() => unhideIds([entry.id])}
                >
                  <Icon name="visibility" size={16} /> Unhide
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Page Shell
// ---------------------------------------------------------------------------

/** Dedicated /filters page for managing regex filters, item type filters, and hidden lots. */
export function FiltersPage() {
  const [tab, setTab] = useState<FiltersTab>(() => filtersTabFromUrl(location.search));
  const [words] = useSetting(KEYS.words);
  const [filterTypes] = useSetting(KEYS.filterTypes);
  const [hiddenLots] = useSetting(KEYS.hidden);
  const [filterOn, setFilterOn] = useSetting(KEYS.filterOn);
  const [removeFiltered, setRemoveFiltered] = useSetting(KEYS.removeFiltered);
  const [showHidden, setShowHidden] = useSetting(KEYS.showHidden);

  const catalog = lots.value;
  const now30 = clock(EVERY_30_SECONDS);
  const openLots = useMemo(
    () =>
      catalog
        .values()
        .filter(l => endsAtMs(l) > now30)
        .toArray(),
    [catalog, now30],
  );

  const selectTab = (next: FiltersTab) => {
    setTab(next);
    history.replaceState(null, '', filtersTabUrl(next));
  };

  const switches = [
    ['Apply filters', filterOn, setFilterOn],
    ['Remove filtered', removeFiltered, setRemoveFiltered],
    ['Show hidden', showHidden, setShowHidden],
  ] as const;
  const tabs = [
    ['regex', 'Regex filters', words.length],
    ['types', 'Item types', filterTypes.length],
    ['hidden', 'Hidden lots', Object.keys(hiddenLots).length],
  ] as const;

  return (
    <div class="filters-page">
      <header class="topbar">
        <a class="brand" href="/">
          TL <span>Catalog</span>
        </a>
        <nav class="topbar-nav" aria-label="Pages">
          <a class="topbar-link" href="/">
            Open
          </a>
          <a class="topbar-link" href="/closed">
            Closed
          </a>
          <a class="topbar-link" href="/brands">
            Brands
          </a>
          <a class="topbar-link on" aria-current="page" href={FILTERS_PATH}>
            Filters
          </a>
        </nav>
        <span class="fm-total">{format.plural(openLots.length, 'open lot')}</span>
      </header>

      <div class="fm-bar">
        <div class="fm-tabs" role="tablist" aria-label="Filter management sections">
          {tabs.map(([value, label, count]) => (
            <button
              key={value}
              type="button"
              role="tab"
              class="fm-tab"
              aria-selected={tab === value}
              onClick={() => selectTab(value)}
            >
              {label} <span class="fm-tab-count">{format.num(count)}</span>
            </button>
          ))}
        </div>

        <div class="fm-global-controls">
          {switches.map(([label, checked, change]) => (
            <label key={label} class="fm-switch">
              <input
                type="checkbox"
                role="switch"
                checked={checked}
                onChange={event => change(event.currentTarget.checked)}
              />
              <span>{label}</span>
            </label>
          ))}
          <a class="btn-text small" href="/?filtered=1">
            View filtered lots <Icon name="open" size={14} />
          </a>
        </div>
      </div>

      <main class="fm-main">
        {tab === 'regex' && <RegexFiltersTab openLots={openLots} now={now30} />}
        {tab === 'types' && <ItemTypeFiltersTab openLots={openLots} now={now30} />}
        {tab === 'hidden' && <HiddenLotsTab catalog={catalog} now={now30} />}
      </main>
      <Toasts />
    </div>
  );
}
