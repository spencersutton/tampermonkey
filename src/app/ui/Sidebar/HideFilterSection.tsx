import { useMemo, useState } from 'preact/hooks';

import { compileFilter, countFilterMatches, pruneRedundantFilters } from '../../../shared/filters';
import * as format from '../../../shared/format';
import { KEYS, lotHref } from '../../../shared/keys';
import { endsAtMs } from '../../../shared/lot';
import { lots } from '../../server/catalog';
import { clock, EVERY_30_SECONDS } from '../../server/reactive';
import { useSetting } from '../../server/settings';
import { toast } from '../../server/toast';
import { openHandler } from '../dom';
import { Icon } from '../icons';
import {
  filteredOnly,
  filteredPattern,
  filterFacets,
  openFiltered,
  openFilteredPattern,
  openFilteredType,
  openLot,
} from '../state';
import { Collapsible } from './Collapsible';
import { useInlineEdit, type SaveFn } from './useInlineEdit';

// Each "alternative|" is its own inline-block, so long alternations wrap
// between alternatives (with "|" ending the line) rather than mid-word.
function PatternText({ pattern }: { pattern: string }) {
  const parts = pattern.split('|');
  return (
    <span class="pattern">
      {parts.map((p, i) => (
        <span class="seg">{i < parts.length - 1 ? `${p}|` : p}</span>
      ))}
    </span>
  );
}

interface FilterRowProps {
  pattern: string;
  count: number;
  onOpen: () => void;
  onRemove: () => void;
  onSave: (next: string) => void;
}

// One regex per line: remove button, pattern (click to edit, Option-click to view matches), match count.
function FilterRow({ pattern, count, onOpen, onRemove, onSave }: FilterRowProps) {
  const edit = useInlineEdit();
  const editing = edit.editing != null;
  const ok = compileFilter(pattern) != null;
  const save: SaveFn = next => {
    if (next === pattern) {
      return;
    }
    if (!compileFilter(next)) {
      return 'Invalid regex';
    }
    onSave(next);
    return;
  };

  let patternTitle = 'Invalid regex – ignored. Click to edit';
  if (ok) {
    patternTitle = `/\\b(?:${pattern})\\b/i – click to edit, Option-click to view filtered lots`;
  }
  let body = (
    <button
      type="button"
      class="filter-pattern"
      title={patternTitle}
      onClick={(e?: MouseEvent) => {
        if (e?.altKey && ok) {
          onOpen();
          return;
        }
        edit.start('pattern', pattern);
      }}
    >
      <PatternText pattern={pattern} />
    </button>
  );
  if (editing) {
    body = (
      <div class="filter-edit">
        <textarea
          class={edit.error ? 'has-error' : ''}
          aria-label="Edit filter regex"
          spellcheck={false}
          rows={Math.min(6, Math.max(1, Math.ceil(edit.text.length / 26)))}
          {...edit.boxProps('pattern', save)}
        />
        <span class={edit.error ? 'error small' : 'muted small'}>
          {edit.error ?? 'Enter to save · Esc to cancel'}
        </span>
      </div>
    );
  }

  return (
    <li class={`filter-row ${ok ? '' : 'filter-error'}`}>
      <button
        type="button"
        class="filter-remove"
        aria-label={`Remove ${pattern}`}
        title="Remove filter"
        onClick={onRemove}
      >
        <Icon name="cancel" size={16} />
      </button>
      {body}
      {ok && !editing && <span class="count">{format.num(count)}</span>}
    </li>
  );
}

/** Labeled on/off switch. */
function Switch({
  label,
  checked,
  onChange,
  title,
  keyShortcuts,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  title?: string;
  keyShortcuts?: string;
}) {
  return (
    <label class="switch-row" title={title}>
      <span>{label}</span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        aria-keyshortcuts={keyShortcuts}
        onChange={e => onChange(e.currentTarget.checked)}
      />
    </label>
  );
}

/** Regex title/brand filters, item type filters, and the list of manually hidden lots. */
export function HideFilterSection({
  matchCounts,
  typeMatchCounts,
}: {
  matchCounts: Map<string, number>;
  typeMatchCounts: Map<string, number>;
}) {
  const [words, setWords] = useSetting(KEYS.words);
  const [filterTypes, setFilterTypes] = useSetting(KEYS.filterTypes);
  const [filterOn, setFilterOn] = useSetting(KEYS.filterOn);
  const [removeFiltered, setRemoveFiltered] = useSetting(KEYS.removeFiltered);
  const [showHidden, setShowHidden] = useSetting(KEYS.showHidden);
  const [hiddenLots, setHiddenLots] = useSetting(KEYS.hidden);
  const [input, setInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [typeInput, setTypeInput] = useState('');
  const add = () => {
    const pattern = input.trim();
    if (!pattern) {
      return;
    }
    if (!compileFilter(pattern)) {
      setInputError('Invalid regex');
      return;
    }
    setWords([...words, pattern].toUnique());
    setInput('');
    setInputError(null);
  };
  const addType = () => {
    const next = typeInput
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean);
    if (!next.length) {
      return;
    }
    setFilterTypes([...filterTypes, ...next].toUnique());
    setTypeInput('');
  };
  const unhide = (id: string) => {
    const { [id]: _, ...rest } = hiddenLots;
    setHiddenLots(rest);
  };
  const hidden = Object.entries(hiddenLots)
    .sortBy(([, h]) => h.ts)
    .toReversed();
  const filteredSet = filterTypes.map(t => t.trim().toLowerCase()).toSet();
  const typeSuggestions = filterFacets.value.types
    .map(t => t.value)
    .filter(t => !filteredSet.has(t.trim().toLowerCase()));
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
  const draftPreview = useMemo(
    () => (input.trim() ? countFilterMatches(input, openLots) : undefined),
    [input, openLots],
  );
  const prunePlan = useMemo(
    () => (openLots.length && words.length ? pruneRedundantFilters(words, openLots) : null),
    [words, openLots],
  );
  const redundantCount = prunePlan?.removed.length ?? 0;

  const pruneRedundant = () => {
    if (!prunePlan || !prunePlan.removed.length) {
      return;
    }
    if (
      !confirm(
        `Remove ${format.plural(prunePlan.removed.length, 'redundant filter')}? Coverage of open lots stays identical.`,
      )
    ) {
      return;
    }
    console.log(
      `Pruning ${format.plural(prunePlan.removed.length, 'redundant filter')}:`,
      prunePlan.removed,
    );
    setWords(prunePlan.kept);
    toast('good', `Removed ${format.plural(prunePlan.removed.length, 'redundant filter')}`);
  };

  let patternHelp =
    'Case-insensitive, whole words in the title (\\b(?:pattern)\\b) or the whole brand.';
  let patternHelpBad = false;
  if (inputError) {
    patternHelp = inputError;
    patternHelpBad = true;
  } else if (draftPreview === null) {
    patternHelp = 'Invalid regex';
    patternHelpBad = true;
  } else if (draftPreview !== undefined) {
    patternHelp = `Matches ${format.plural(draftPreview, 'open lot')}`;
  }

  return (
    <section class="panel">
      <h2>Hide &amp; filter</h2>
      <button
        type="button"
        class={`btn-text ${filteredOnly.value ? 'on' : ''}`}
        aria-pressed={filteredOnly.value}
        title="View filtered lots (Alt+Shift+V)"
        aria-keyshortcuts="Alt+Shift+V"
        onClick={() => openFiltered(!filteredOnly.peek())}
      >
        View filtered lots
      </button>
      <div class="add-filter-field">
        <div class="add-filter">
          <input
            type="text"
            class={inputError ? 'has-error' : undefined}
            placeholder="Regex, e.g. batter(y|ies)"
            aria-label="Add filter regex"
            aria-invalid={inputError ? 'true' : undefined}
            autocomplete="off"
            spellcheck={false}
            value={input}
            onInput={e => {
              setInput(e.currentTarget.value);
              setInputError(null);
            }}
            onKeyDown={e => e.key === 'Enter' && add()}
          />
          <button type="button" class="btn-text" onClick={add}>
            Add
          </button>
        </div>
        <p class={patternHelpBad ? 'error small' : 'muted small'}>{patternHelp}</p>
      </div>
      <Collapsible id="words" title={`Filter patterns (${words.length})`}>
        {redundantCount > 0 && (
          <button
            type="button"
            class="btn-text small"
            title="Remove patterns fully covered by other filters"
            onClick={pruneRedundant}
          >
            Prune {format.num(redundantCount)} redundant
          </button>
        )}
        <ul class="filter-list filter-list-scroll">
          {words.toSorted().map(w => (
            <FilterRow
              key={w}
              pattern={w}
              count={matchCounts.get(w) ?? 0}
              onOpen={() => openFilteredPattern(w)}
              onRemove={() => setWords(words.filter(x => x !== w))}
              onSave={next => {
                setWords(words.map(x => (x === w ? next : x)).toUnique());
                if (filteredPattern.peek() === w) {
                  filteredPattern.value = next;
                }
              }}
            />
          ))}
        </ul>
      </Collapsible>

      <Collapsible id="filterTypes" title={`Filtered item types (${filterTypes.length})`}>
        <div class="add-filter">
          <input
            type="text"
            placeholder="Item type, e.g. phone case"
            aria-label="Add item type filter"
            autocomplete="off"
            list="filter-type-options"
            value={typeInput}
            onInput={e => setTypeInput(e.currentTarget.value)}
            onKeyDown={e => e.key === 'Enter' && addType()}
          />
          <datalist id="filter-type-options">
            {typeSuggestions.map(t => (
              <option key={t} value={t} />
            ))}
          </datalist>
          <button type="button" class="btn-text" onClick={addType}>
            Add
          </button>
        </div>
        <ul class="filter-list filter-list-scroll">
          {filterTypes.toSorted().map(t => (
            <li key={t} class="filter-row">
              <button
                type="button"
                class="filter-remove"
                aria-label={`Remove ${t}`}
                title="Remove item type filter"
                onClick={() => setFilterTypes(filterTypes.filter(x => x !== t))}
              >
                <Icon name="cancel" size={16} />
              </button>
              <button
                type="button"
                class="filter-pattern filter-type-btn"
                title={`View filtered ${t} lots`}
                onClick={() => openFilteredType(t)}
              >
                {t}
              </button>
              <span class="count">{format.num(typeMatchCounts.get(t) ?? 0)}</span>
            </li>
          ))}
        </ul>
      </Collapsible>

      <Switch
        label="Apply filters"
        checked={filterOn}
        onChange={setFilterOn}
        title="Toggle applying filters (Alt+Shift+F)"
        keyShortcuts="Alt+Shift+F"
      />
      <Switch
        label="Remove filtered lots"
        checked={removeFiltered}
        onChange={setRemoveFiltered}
        title="Toggle removing filtered lots (Alt+Shift+R)"
        keyShortcuts="Alt+Shift+R"
      />
      <Switch
        label="Show hidden lots"
        checked={showHidden}
        onChange={setShowHidden}
        title="Toggle showing hidden lots (Alt+Shift+H)"
        keyShortcuts="Alt+Shift+H"
      />

      <Collapsible id="hidden" title={`Hidden lots (${hidden.length})`}>
        <ul class="hidden-list">
          {hidden.map(([id]) => {
            const lot = lots.value.get(Number(id));
            const label = lot?.title || `Lot ${id}`;
            return (
              <li key={id}>
                {lot ? (
                  <a
                    href={lotHref(lot.auction_period, lot.id)}
                    title={label}
                    onClick={openHandler(() => openLot(lot))}
                  >
                    {label}
                  </a>
                ) : (
                  <span class="muted" title={label}>
                    {label}
                  </span>
                )}
                <button
                  type="button"
                  class="icon-btn"
                  title="Unhide"
                  aria-label={`Unhide ${label}`}
                  onClick={() => unhide(id)}
                >
                  <Icon name="visibility" size={18} />
                </button>
              </li>
            );
          })}
        </ul>
        {hidden.length > 0 && (
          <button
            type="button"
            class="btn-text"
            onClick={() => confirm('Unhide all hidden lots?') && setHiddenLots({})}
          >
            Unhide all
          </button>
        )}
      </Collapsible>
    </section>
  );
}
