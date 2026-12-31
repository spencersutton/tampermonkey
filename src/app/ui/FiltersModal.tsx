import { batch, untracked } from '@preact/signals';
import { memo } from 'preact/compat';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';

import { CDN } from '../../shared/constants';
import { retailBreakdown, retailWithTax } from '../../shared/cost';
import {
  compileFilter,
  highlightPatternParts,
  isPureLotIdRule,
  normFilterValue,
  parseItemTypeRegex,
  ruleSignature,
  type FilterPropEntry,
  type FilterRule,
  type FilterTargetIndex,
} from '../../shared/filters';
import * as format from '../../shared/format';
import { KEYS, lotHref, type CustomCategory } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import type { ItemDetails } from '../../shared/names';
import { ms } from '../../shared/time';
import { categoryOf, siteCategoryLabels } from '../logic/categoryTree';
import {
  buildFilterSuggestionIndex,
  buildRuleEntries,
  countRuleCategories,
  draftError,
  draftFromLot,
  draftFromRule,
  draftProps,
  draftToRule,
  EMPTY_DRAFT,
  exactTitlePattern,
  filterAndSortRules,
  FILTERS_PAGE_PATH,
  filtersPageHref,
  isDraftDirty,
  matchingLotsForDraft,
  resolveInitialRule,
  type FilterRuleEntry,
  type RuleCategoryFilter,
  type RuleDraft,
  type RuleSort,
} from '../logic/filtersModal';
import { itemIdentity } from '../logic/lotDetails';
import { timeLabel } from '../logic/util';
import { clock, EVERY_30_SECONDS } from '../server/reactive';
import { getSetting, setSetting, useSetting } from '../server/settings';
import { toast } from '../server/toast';
import { Dialog } from './Dialog';
import { openHandler } from './dom';
import { Icon } from './icons';
import { PatternText } from './PatternText';
import { openFilteredRule, openLot, searchDetails } from './state';

const RULE_PAGE_SIZE = 100;
const PREVIEW_PAGE_SIZE = 50;
const PREVIEW_DEBOUNCE = Duration.from({ milliseconds: 120 });
const SAVE_DEBOUNCE = Duration.from({ milliseconds: 400 });

const parseRuleSort = (value: unknown): RuleSort => {
  if (value === 'fewest' || value === 'alpha' || value === 'newest') {
    return value;
  }
  return 'matches';
};

function PropChips({ props }: { props: readonly FilterPropEntry[] }) {
  if (!props.length) {
    return <span class="muted small">Empty filter</span>;
  }
  return (
    <>
      {props.map((p, index) => (
        <>
          {index > 0 && <span class="fm-and">AND</span>}
          <span
            key={`${p.kind}:${index}`}
            class={`fm-prop fm-prop-${p.kind}${p.mono ? ' fm-prop-mono' : ''}`}
          >
            <span class="fm-prop-k">{p.key}</span>
            <span class="fm-prop-v">
              {p.kind === 'title' ||
              p.kind === 'description' ||
              (p.kind === 'itemType' && p.mono) ? (
                <>
                  /<PatternText pattern={p.raw} />/
                </>
              ) : (
                p.value
              )}
            </span>
          </span>
        </>
      ))}
    </>
  );
}

function HighlightedTitle({ title, pattern }: { title: string; pattern: string }) {
  const clean = format.lotTitle(title);
  if (!pattern.trim()) {
    return <>{clean}</>;
  }
  return (
    <>
      {highlightPatternParts(clean, pattern).map((seg, i) =>
        seg.match ? <mark key={i}>{seg.text}</mark> : <span key={i}>{seg.text}</span>,
      )}
    </>
  );
}

/** Memoized left-hand rule list: isolated from editor keystrokes and paginated for large rule sets. */
const RuleListPane = memo(function RuleListPane({
  entries,
  selectedId,
  onSelect,
  onDelete,
}: {
  entries: readonly FilterRuleEntry[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onDelete: (rule: FilterRule) => void;
}) {
  const [query, setQuery] = useState('');
  const [savedSort, setSavedSort] = useSetting(KEYS.filterSort);
  const sort = parseRuleSort(savedSort);
  const [category, setCategory] = useState<RuleCategoryFilter>('all');

  const categoryCounts = useMemo(() => countRuleCategories(entries), [entries]);
  const visibleEntries = useMemo(
    () => filterAndSortRules(entries, query, sort, category),
    [entries, query, sort, category],
  );
  const [limit, setLimit] = useState(() => {
    const idx = selectedId ? visibleEntries.findIndex(e => e.rule.id === selectedId) : -1;
    return idx >= RULE_PAGE_SIZE
      ? Math.min(visibleEntries.length, Math.ceil((idx + 1) / RULE_PAGE_SIZE) * RULE_PAGE_SIZE)
      : RULE_PAGE_SIZE;
  });
  const listRef = useRef<HTMLUListElement>(null);
  const scrollToId = useRef<string | null>(selectedId);
  const prevSelectedId = useRef<string | null>(selectedId);
  if (prevSelectedId.current !== selectedId) {
    prevSelectedId.current = selectedId;
    scrollToId.current = selectedId;
  }

  useLayoutEffect(() => {
    const targetId = scrollToId.current;
    if (!targetId) {
      return;
    }
    const idx = visibleEntries.findIndex(e => e.rule.id === targetId);
    if (idx < 0) {
      scrollToId.current = null;
      return;
    }
    if (idx >= limit) {
      setLimit(
        Math.min(visibleEntries.length, Math.ceil((idx + 1) / RULE_PAGE_SIZE) * RULE_PAGE_SIZE),
      );
      return;
    }
    scrollToId.current = null;
    listRef.current?.querySelector<HTMLElement>('.fm-item-row.selected')?.scrollIntoView({
      block: 'nearest',
    });
  }, [selectedId, limit, visibleEntries]);

  const shown = visibleEntries.slice(0, limit);

  const pillDefs: [RuleCategoryFilter, string, number, boolean?][] = [
    ['all', 'All', categoryCounts.all],
    ['multi', 'Multi', categoryCounts.multi],
    ['title', 'Title', categoryCounts.title],
    ['description', 'Desc', categoryCounts.description],
    ['brandModel', 'Brand/Model', categoryCounts.brandModel],
    ['itemType', 'Type', categoryCounts.itemType],
    ['facets', 'Cat/Cond/Loc', categoryCounts.facets],
    ['lotId', 'Lot ID', categoryCounts.lotId],
    ['zero', '0 hits', categoryCounts.zero],
  ];
  if (categoryCounts.invalid > 0) {
    pillDefs.push(['invalid', 'Invalid', categoryCounts.invalid, true]);
  }

  return (
    <section class="fm-list-pane" aria-label="Filter rules">
      <div class="fm-pane-head">
        <div class="fm-filter-bar">
          <input
            type="search"
            class="fm-search"
            placeholder="Search rules, values, lot ID…"
            aria-label="Search filter rules"
            value={query}
            onInput={e => {
              setQuery(e.currentTarget.value);
              setLimit(RULE_PAGE_SIZE);
            }}
          />
          <select
            class="fm-sort"
            aria-label="Sort filter rules"
            value={sort}
            onChange={e => {
              setSavedSort(parseRuleSort(e.currentTarget.value));
              setLimit(RULE_PAGE_SIZE);
            }}
          >
            <option value="matches">Most matches</option>
            <option value="fewest">Fewest matches</option>
            <option value="alpha">A–Z</option>
            <option value="newest">Newest</option>
          </select>
        </div>
        <div class="fm-pills">
          {pillDefs.map(([key, label, count, bad]) => (
            <button
              key={key}
              type="button"
              class={bad ? 'fm-pill fm-pill-bad' : 'fm-pill'}
              aria-pressed={category === key}
              onClick={() => {
                setCategory(key);
                setLimit(RULE_PAGE_SIZE);
              }}
            >
              {label} ({format.num(count)})
            </button>
          ))}
        </div>
      </div>

      <ul
        ref={listRef}
        class="fm-item-list"
        onScroll={e => {
          if (limit >= visibleEntries.length) {
            return;
          }
          const el = e.currentTarget;
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
            setLimit(n => Math.min(visibleEntries.length, n + RULE_PAGE_SIZE));
          }
        }}
      >
        {!visibleEntries.length && (
          <li class="muted fm-empty">
            {entries.length ? 'No rules match this view.' : 'No filter rules yet.'}
          </li>
        )}
        {shown.map(entry => {
          const { rule } = entry;
          const current = rule.id === selectedId;
          return (
            <li
              key={rule.id}
              class={`fm-item-row ${current ? 'selected' : ''} ${entry.valid ? '' : 'filter-error'}`}
            >
              <button
                type="button"
                class="fm-item-select"
                aria-current={current ? 'true' : undefined}
                onClick={() => onSelect(rule.id)}
              >
                <div class="fm-rule-chips">
                  <PropChips props={entry.props} />
                  {entry.lot && <span class="fm-rule-sub">{format.lotTitle(entry.lot.title)}</span>}
                </div>
                <span class={`fm-count ${entry.valid ? '' : 'error'}`}>
                  {entry.valid ? format.num(entry.count) : 'invalid'}
                </span>
              </button>
              <button
                type="button"
                class="icon-btn fm-row-delete"
                title={`Delete filter (${entry.label})`}
                aria-label={`Delete filter ${entry.label}`}
                onClick={() => onDelete(rule)}
              >
                <Icon name="delete" size={16} />
              </button>
            </li>
          );
        })}
        {visibleEntries.length > limit && (
          <li class="fm-empty">
            <button
              type="button"
              class="btn btn-outline btn-small"
              onClick={() => setLimit(n => n + RULE_PAGE_SIZE)}
            >
              Show more ({format.num(visibleEntries.length - limit)} remaining)
            </button>
          </li>
        )}
      </ul>
    </section>
  );
});

/** Memoized datalists so typing in editor fields never re-diffs thousands of `<option>` elements. */
const StaticDatalists = memo(function StaticDatalists({
  brands,
  itemTypes,
  categories,
}: {
  brands: readonly string[];
  itemTypes: readonly string[];
  categories: readonly string[];
}) {
  return (
    <>
      <datalist id="fm-brand-options">
        {brands.map(v => (
          <option key={v} value={v} />
        ))}
      </datalist>
      <datalist id="fm-type-options">
        {itemTypes.map(v => (
          <option key={v} value={v} />
        ))}
      </datalist>
      <datalist id="fm-category-options">
        {categories.map(v => (
          <option key={v} value={v} />
        ))}
      </datalist>
    </>
  );
});

const ModelDatalist = memo(function ModelDatalist({ models }: { models: readonly string[] }) {
  return (
    <datalist id="fm-model-options">
      {models.map(v => (
        <option key={v} value={v} />
      ))}
    </datalist>
  );
});

/** Memoized preview list so keystrokes before debounce don't re-render 50 lot rows. */
const PreviewLotsSection = memo(function PreviewLotsSection({
  previewLots,
  titlePattern,
  hasAnyProp,
  customCategories,
  siteLabels,
  details,
  now,
  onOpenLot,
  onBeforeNavigate,
}: {
  previewLots: readonly Lot[] | null;
  titlePattern: string;
  hasAnyProp: boolean;
  customCategories: CustomCategory[];
  siteLabels: ReadonlyMap<string, string>;
  details: ItemDetails;
  now: number;
  onOpenLot?: ((lot: Lot) => void) | undefined;
  onBeforeNavigate?: (() => void) | undefined;
}) {
  const [previewLimit, setPreviewLimit] = useState(PREVIEW_PAGE_SIZE);
  useEffect(() => {
    setPreviewLimit(PREVIEW_PAGE_SIZE);
  }, [previewLots]);

  let previewBody = (
    <p class="muted small fm-empty-inline">
      {hasAnyProp
        ? 'No open lots currently match all filled properties.'
        : 'Fill any property above to preview matching open lots.'}
    </p>
  );
  if (previewLots === null) {
    previewBody = <p class="error small">Fix the validation error above to preview matches.</p>;
  } else if (previewLots.length > 0) {
    previewBody = (
      <>
        <ul class="fm-lot-list">
          {previewLots.slice(0, previewLimit).map(lot => {
            const img = lot.images[0]?.image_thumb;
            const { brand, model } = itemIdentity(lot, details);
            const cat = categoryOf(lot, customCategories, siteLabels);
            const time = timeLabel(endsAtMs(lot), now);
            return (
              <li key={lot.id} class="fm-lot-row">
                {img ? (
                  <img
                    class="fm-thumb"
                    src={`${CDN}/${img}`}
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <span class="fm-thumb fm-noimg" aria-hidden="true" />
                )}
                <div class="fm-lot-main">
                  {onOpenLot ? (
                    <a
                      class="fm-lot-title"
                      href={lotHref(lot.auction_period, lot.id)}
                      onClick={openHandler(() => onOpenLot(lot))}
                    >
                      <HighlightedTitle title={lot.title} pattern={titlePattern} />
                    </a>
                  ) : (
                    <a
                      class="fm-lot-title"
                      href={`/?lot=${lot.id}`}
                      target="_blank"
                      rel="noreferrer"
                      onClick={onBeforeNavigate}
                    >
                      <HighlightedTitle title={lot.title} pattern={titlePattern} />
                    </a>
                  )}
                  <div class="fm-lot-meta">
                    <span class="fm-price">{format.dollars(lot.current_price)}</span>
                    {lot.estimated_retail_price > 0 && (
                      <span class="muted" title={retailBreakdown(lot.estimated_retail_price)}>
                        Retail {format.money(retailWithTax(lot.estimated_retail_price))}
                      </span>
                    )}
                    {brand && <span class="fm-chip">{brand}</span>}
                    {model && <span class="fm-chip fm-prop-mono">{model}</span>}
                    {lot.itemType && <span class="fm-chip">{lot.itemType}</span>}
                    <span class="fm-chip">{lot.condition.display_name}</span>
                    <span class="fm-chip">{cat.label}</span>
                    <span class="fm-chip">{lot.location.name}</span>
                    <span class="fm-chip fm-prop-mono">#{lot.id}</span>
                    <span class={time.soon ? 'fm-soon' : 'muted'}>{time.text}</span>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        {previewLots.length > previewLimit && (
          <button
            type="button"
            class="btn btn-outline btn-small fm-more"
            onClick={() => setPreviewLimit(n => n + PREVIEW_PAGE_SIZE)}
          >
            Show more ({format.num(previewLots.length - previewLimit)} remaining)
          </button>
        )}
      </>
    );
  }

  return (
    <div class="fm-preview">
      <div class="fm-preview-head">
        <h3>Matching open lots{previewLots ? ` (${format.num(previewLots.length)})` : ''}</h3>
        <span class="muted small">Ending soonest</span>
      </div>
      {previewBody}
    </div>
  );
});

interface WorkspaceProps {
  mode: 'modal' | 'page';
  openLots: Lot[];
  siteLabels?: ReadonlyMap<string, string> | undefined;
  filterIndex?: FilterTargetIndex | undefined;
  matchCounts: ReadonlyMap<string, number>;
  matchedTotal: number;
  initialRuleId?: string | undefined;
  createNew?: boolean | undefined;
  initialLot?: Lot | undefined;
  onClose?: (() => void) | undefined;
  onSelectionChange?:
    | ((state: { ruleId: string | null; createNew: boolean; lotId: number | null }) => void)
    | undefined;
}

interface Props extends Omit<WorkspaceProps, 'mode' | 'onClose' | 'onSelectionChange'> {
  onClose: () => void;
}

/**
 * Shared master-detail filter management workspace, rendered as either a modal or the /filters
 * page.
 */
export function FiltersWorkspace({
  mode,
  openLots,
  siteLabels: propSiteLabels,
  filterIndex,
  matchCounts,
  matchedTotal,
  initialRuleId,
  createNew,
  initialLot,
  onClose,
  onSelectionChange,
}: WorkspaceProps) {
  const [rules, setRules] = useSetting(KEYS.filters);
  const [filterOn, setFilterOn] = useSetting(KEYS.filterOn);
  const [removeFiltered, setRemoveFiltered] = useSetting(KEYS.removeFiltered);
  const customCategories = getSetting(KEYS.customCategories);
  const details = searchDetails.value;
  const now = clock(EVERY_30_SECONDS);
  const siteLabels = useMemo(
    () => propSiteLabels ?? siteCategoryLabels(openLots),
    [propSiteLabels, openLots],
  );

  const [initialRule] = useState(() =>
    resolveInitialRule(rules, {
      initialRuleId,
      lastRuleId: untracked(() => getSetting(KEYS.lastFilter)),
      createNew,
      hasInitialLot: Boolean(initialLot),
    }),
  );
  const [selectedId, setSelectedId] = useState<string | null>(() => initialRule?.id ?? null);
  const [sourceLot, setSourceLot] = useState<Lot | null>(() => initialLot ?? null);
  const [draft, setDraft] = useState<RuleDraft>(() => {
    if (initialLot) {
      return draftFromLot(initialLot, customCategories, details, siteLabels);
    }
    return initialRule ? draftFromRule(initialRule) : EMPTY_DRAFT;
  });
  const [previewDraft, setPreviewDraft] = useState<RuleDraft>(draft);
  const [justSaved, setJustSaved] = useState(false);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingSave = useRef<{ ruleId: string; draft: RuleDraft } | null>(null);

  const persistExistingRule = useCallback((ruleId: string, nextDraft: RuleDraft) => {
    if (draftError(nextDraft)) {
      return false;
    }
    const currentRules = untracked(() => getSetting(KEYS.filters));
    const saved = currentRules.find(r => r.id === ruleId);
    if (!saved || !isDraftDirty(nextDraft, saved)) {
      return false;
    }
    const nextRule = draftToRule(nextDraft, saved);
    const sig = ruleSignature(nextRule);
    if (currentRules.some(r => r.id !== saved.id && ruleSignature(r) === sig)) {
      return false;
    }
    setSetting(
      KEYS.filters,
      currentRules.map(r => (r.id === saved.id ? nextRule : r)),
    );
    return true;
  }, []);

  const cancelAutoSave = useCallback(() => {
    clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    pendingSave.current = null;
  }, []);

  const flushAutoSave = useCallback(() => {
    const pending = pendingSave.current;
    clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    pendingSave.current = null;
    if (pending && persistExistingRule(pending.ruleId, pending.draft)) {
      setJustSaved(true);
    }
  }, [persistExistingRule]);

  const scheduleAutoSave = useCallback(
    (ruleId: string, nextDraft: RuleDraft) => {
      clearTimeout(saveTimer.current);
      pendingSave.current = { ruleId, draft: nextDraft };
      saveTimer.current = setTimeout(() => {
        const pending = pendingSave.current;
        saveTimer.current = undefined;
        pendingSave.current = null;
        if (pending && persistExistingRule(pending.ruleId, pending.draft)) {
          setJustSaved(true);
        }
      }, ms(SAVE_DEBOUNCE));
    },
    [persistExistingRule],
  );

  useEffect(() => {
    if (mode !== 'page') {
      return;
    }
    window.addEventListener('pagehide', flushAutoSave);
    return () => window.removeEventListener('pagehide', flushAutoSave);
  }, [mode, flushAutoSave]);

  useEffect(
    () => () => {
      clearTimeout(previewTimer.current);
      const pending = pendingSave.current;
      clearTimeout(saveTimer.current);
      saveTimer.current = undefined;
      pendingSave.current = null;
      if (pending) {
        persistExistingRule(pending.ruleId, pending.draft);
      }
    },
    [persistExistingRule],
  );

  const commitDraftImmediate = useCallback((next: RuleDraft) => {
    clearTimeout(previewTimer.current);
    setDraft(next);
    setPreviewDraft(next);
  }, []);

  const schedulePreview = useCallback((next: RuleDraft) => {
    clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => setPreviewDraft(next), ms(PREVIEW_DEBOUNCE));
  }, []);

  const entries = useMemo(
    () => buildRuleEntries(rules, openLots, customCategories, details, matchCounts, siteLabels),
    [rules, openLots, customCategories, details, matchCounts, siteLabels],
  );
  const rulesBySig = useMemo(() => {
    const map = new Map<string, FilterRule>();
    for (const r of rules) {
      map.set(ruleSignature(r), r);
    }
    return map;
  }, [rules]);

  const selectedEntry =
    selectedId === null ? null : (entries.find(e => e.rule.id === selectedId) ?? null);
  const selectedRule = selectedEntry?.rule ?? null;
  const isNew = selectedRule === null;

  useEffect(() => {
    if (selectedRule && untracked(() => getSetting(KEYS.lastFilter)) !== selectedRule.id) {
      setSetting(KEYS.lastFilter, selectedRule.id);
    }
  }, [selectedRule?.id]);

  useEffect(() => {
    onSelectionChange?.({
      ruleId: selectedRule?.id ?? null,
      createNew: isNew && !sourceLot,
      lotId: sourceLot?.id ?? null,
    });
  }, [onSelectionChange, selectedRule?.id, isNew, sourceLot]);

  const suggestionIndex = useMemo(
    () => buildFilterSuggestionIndex(openLots, customCategories, details, siteLabels),
    [openLots, customCategories, details, siteLabels],
  );
  const brandKey = normFilterValue(draft.brand);
  const modelSuggestions = useMemo(
    () =>
      brandKey ? (suggestionIndex.modelsByBrand.get(brandKey) ?? []) : suggestionIndex.allModels,
    [suggestionIndex, brandKey],
  );
  const conditionOptions = useMemo(() => {
    const base = [...suggestionIndex.conditions];
    const cur = draft.condition.trim();
    if (cur && !base.some(v => normFilterValue(v) === normFilterValue(cur))) {
      base.unshift(cur);
    }
    return base;
  }, [suggestionIndex.conditions, draft.condition]);
  const locationOptions = useMemo(() => {
    const base = [...suggestionIndex.locations];
    const cur = draft.location.trim();
    if (cur && !base.some(v => normFilterValue(v) === normFilterValue(cur))) {
      base.unshift(cur);
    }
    return base;
  }, [suggestionIndex.locations, draft.location]);

  const error = draftError(draft);
  const dirty = isDraftDirty(draft, selectedRule);
  const duplicate = useMemo(() => {
    if (error) {
      return null;
    }
    const sig = ruleSignature(draftToRule(draft, { id: 'tmp' }));
    const hit = rulesBySig.get(sig);
    return hit && hit.id !== selectedRule?.id ? hit : null;
  }, [draft, error, rulesBySig, selectedRule?.id]);

  const previewLots = useMemo(
    () =>
      matchingLotsForDraft(
        previewDraft,
        openLots,
        customCategories,
        details,
        siteLabels,
        filterIndex,
      ),
    [previewDraft, openLots, customCategories, details, siteLabels, filterIndex],
  );
  const activeDraftProps = useMemo(() => draftProps(draft), [draft]);

  const selectRule = useCallback(
    (id: string | null) => {
      flushAutoSave();
      setJustSaved(false);
      setSelectedId(id);
      setSourceLot(null);
      if (id === null) {
        commitDraftImmediate(EMPTY_DRAFT);
        return;
      }
      const found = untracked(() => getSetting(KEYS.filters)).find(r => r.id === id);
      if (found) {
        setSetting(KEYS.lastFilter, found.id);
      }
      commitDraftImmediate(found ? draftFromRule(found) : EMPTY_DRAFT);
    },
    [flushAutoSave, commitDraftImmediate],
  );

  const updateField = <K extends keyof RuleDraft>(
    key: K,
    value: RuleDraft[K],
    immediate = false,
  ) => {
    const next = { ...draft, [key]: value };
    setDraft(next);
    if (immediate) {
      clearTimeout(previewTimer.current);
      setPreviewDraft(next);
      if (selectedRule) {
        cancelAutoSave();
        if (persistExistingRule(selectedRule.id, next)) {
          setJustSaved(true);
        }
      }
    } else {
      schedulePreview(next);
      if (selectedRule) {
        scheduleAutoSave(selectedRule.id, next);
      }
    }
  };

  const saveNewDraft = () => {
    if (!isNew) {
      flushAutoSave();
      return;
    }
    if (error) {
      return;
    }
    if (duplicate) {
      selectRule(duplicate.id);
      toast('info', 'That filter already exists');
      return;
    }
    const nextRule = draftToRule(draft, null);
    setRules([...untracked(() => getSetting(KEYS.filters)), nextRule]);
    setJustSaved(false);
    setSelectedId(nextRule.id);
    setSetting(KEYS.lastFilter, nextRule.id);
    setSourceLot(null);
    commitDraftImmediate(draftFromRule(nextRule));
    toast('good', 'Filter added');
  };

  const deleteRule = useCallback(
    (rule: FilterRule) => {
      if (pendingSave.current?.ruleId === rule.id) {
        cancelAutoSave();
      } else {
        flushAutoSave();
      }
      const next = untracked(() => getSetting(KEYS.filters)).filter(r => r.id !== rule.id);
      setRules(next);
      if (selectedId === rule.id) {
        const fallback = next[0];
        const nextId = fallback ? fallback.id : null;
        setJustSaved(false);
        setSelectedId(nextId);
        setSetting(KEYS.lastFilter, nextId);
        setSourceLot(null);
        commitDraftImmediate(fallback ? draftFromRule(fallback) : EMPTY_DRAFT);
      } else if (untracked(() => getSetting(KEYS.lastFilter)) === rule.id) {
        setSetting(KEYS.lastFilter, null);
      }
    },
    [setRules, selectedId, cancelAutoSave, flushAutoSave, commitDraftImmediate],
  );

  const handleClose = useCallback(() => {
    flushAutoSave();
    onClose?.();
  }, [flushAutoSave, onClose]);

  const handleOpenPreviewLot = useCallback(
    (lot: Lot) => {
      flushAutoSave();
      batch(() => {
        onClose?.();
        openLot(lot);
      });
    },
    [flushAutoSave, onClose],
  );

  const pureLotIdLot =
    selectedEntry && isPureLotIdRule(selectedEntry.rule) ? selectedEntry.lot : null;
  const pureLotIdentity = pureLotIdLot ? itemIdentity(pureLotIdLot, details) : null;
  const canGeneralizeBrandModel = Boolean(
    pureLotIdentity?.brand?.trim() && pureLotIdentity.model?.trim(),
  );

  const sourceSeed = useMemo(() => {
    if (!sourceLot) {
      return null;
    }
    const { brand, model } = itemIdentity(sourceLot, details);
    const cat = categoryOf(sourceLot, customCategories, siteLabels);
    const titleText = sourceLot.title.trim();
    return {
      title: exactTitlePattern(titleText),
      titleText,
      brand: brand?.trim() ?? '',
      model: model?.trim() ?? '',
      itemType: sourceLot.itemType?.trim() ?? '',
      condition: sourceLot.condition.display_name.trim(),
      category: cat.label.trim(),
      location: sourceLot.location.name.trim(),
      lotId: String(sourceLot.id),
    };
  }, [sourceLot, details, customCategories, siteLabels]);

  type SeedField =
    | 'title'
    | 'brand'
    | 'model'
    | 'itemType'
    | 'condition'
    | 'category'
    | 'location'
    | 'lotId';

  const isSeedActive = (key: SeedField, val: string) =>
    key === 'lotId' || key === 'title'
      ? draft[key].trim() === val
      : normFilterValue(draft[key]) === normFilterValue(val);

  const toggleSeed = (key: SeedField) => {
    if (!sourceSeed) {
      return;
    }
    const val = sourceSeed[key];
    if (!val) {
      return;
    }
    updateField(key, isSeedActive(key, val) ? '' : val, true);
  };

  const titleInvalid = Boolean(draft.title.trim() && !compileFilter(draft.title.trim()));
  const descInvalid = Boolean(draft.description.trim() && !compileFilter(draft.description.trim()));
  const itemTypePattern = parseItemTypeRegex(draft.itemType);
  const itemTypeIsRegex = itemTypePattern !== null;
  const itemTypeInvalid =
    itemTypeIsRegex && (!itemTypePattern.trim() || !compileFilter(itemTypePattern.trim()));
  const lotIdInvalid = Boolean(draft.lotId.trim() && !/^\d+$/.test(draft.lotId.trim()));

  let statusLine = (
    <span class="muted small">Fill one or more fields to preview matching open lots.</span>
  );
  if (!isNew && error) {
    statusLine = <span class="error small">{error}</span>;
  } else if (activeDraftProps.length > 0) {
    if (error) {
      statusLine = <span class="error small">{error}</span>;
    } else if (duplicate) {
      statusLine = <span class="fm-warn small">Matches an existing filter rule</span>;
    } else if (previewLots) {
      statusLine = (
        <span class="fm-match-ok small">
          Matches {format.plural(previewLots.length, 'open lot')}
        </span>
      );
    }
  }

  let autoSaveLabel = 'Saves automatically';
  if (dirty) {
    autoSaveLabel = 'Saving…';
  } else if (justSaved) {
    autoSaveLabel = 'Saved';
  }

  let footerActions = <span class="muted small">{autoSaveLabel}</span>;
  if (isNew) {
    footerActions = (
      <>
        <button
          type="button"
          class="btn btn-outline btn-small"
          disabled={!dirty}
          onClick={() => commitDraftImmediate(EMPTY_DRAFT)}
        >
          Reset
        </button>
        <button type="submit" class="btn btn-small" disabled={Boolean(error) || !dirty}>
          Add filter
        </button>
      </>
    );
  } else if (dirty && (error || duplicate)) {
    footerActions = (
      <button
        type="button"
        class="btn btn-outline btn-small"
        onClick={() => {
          cancelAutoSave();
          setJustSaved(false);
          commitDraftImmediate(draftFromRule(selectedRule));
        }}
      >
        Revert
      </button>
    );
  }

  let modelBadge = 'Exact, case-insensitive';
  if (draft.model.trim()) {
    modelBadge = 'Active';
  } else if (draft.brand.trim()) {
    modelBadge = `Scoped to ${draft.brand.trim()}`;
  }

  let itemTypeBadge = 'Exact, or /regex/';
  if (itemTypeIsRegex) {
    itemTypeBadge = 'Regex';
  } else if (draft.itemType.trim()) {
    itemTypeBadge = 'Active';
  }

  const fullPageHref = filtersPageHref({
    ruleId: selectedRule?.id,
    createNew: isNew && !sourceLot,
    lotId: sourceLot?.id,
  });

  const controls = (
    <>
      <label class="switch-row fm-head-switch" title="Apply filters to the catalog">
        <span>Apply</span>
        <input
          type="checkbox"
          role="switch"
          checked={filterOn}
          onChange={e => setFilterOn(e.currentTarget.checked)}
        />
      </label>
      <label class="switch-row fm-head-switch" title="Remove filtered lots instead of dimming">
        <span>Remove</span>
        <input
          type="checkbox"
          role="switch"
          checked={removeFiltered}
          onChange={e => setRemoveFiltered(e.currentTarget.checked)}
        />
      </label>
      <button
        type="button"
        class="btn btn-small"
        onClick={() => selectRule(null)}
        aria-pressed={isNew && !sourceLot}
      >
        <Icon name="add" size={16} /> New filter
      </button>
    </>
  );

  const countBadge = (
    <span class="cat-badge">
      {format.plural(rules.length, 'rule')} · {format.plural(matchedTotal, 'open lot')}
    </span>
  );

  const splitContent = (
    <>
      <RuleListPane
        entries={entries}
        selectedId={selectedRule?.id ?? null}
        onSelect={selectRule}
        onDelete={deleteRule}
      />

      <section class="fm-detail-pane" aria-label="Filter editor and preview">
        <div class="fm-inspector">
          <div class="fm-inspector-head">
            <div class="fm-rule-chips fm-detail-expr">
              {isNew && <span class="cat-badge">New filter</span>}
              <PropChips props={activeDraftProps} />
            </div>
            <div class="fm-inspector-actions">
              {canGeneralizeBrandModel && pureLotIdentity && (
                <button
                  type="button"
                  class="btn btn-outline btn-small"
                  onClick={() => {
                    const next = {
                      ...EMPTY_DRAFT,
                      brand: pureLotIdentity.brand?.trim() ?? '',
                      model: pureLotIdentity.model?.trim() ?? '',
                    };
                    commitDraftImmediate(next);
                    if (selectedRule) {
                      cancelAutoSave();
                      if (persistExistingRule(selectedRule.id, next)) {
                        setJustSaved(true);
                      }
                    }
                  }}
                >
                  Generalize to Brand + Model
                </button>
              )}
              {selectedRule && (
                <>
                  {mode === 'page' ? (
                    <a
                      class="btn btn-outline btn-small"
                      href={`/?filtered=1&filteredRule=${encodeURIComponent(selectedRule.id)}`}
                      onClick={flushAutoSave}
                    >
                      View in catalog
                    </a>
                  ) : (
                    <button
                      type="button"
                      class="btn btn-outline btn-small"
                      onClick={() => {
                        flushAutoSave();
                        batch(() => {
                          openFilteredRule(selectedRule.id);
                          onClose?.();
                        });
                      }}
                    >
                      View in catalog
                    </button>
                  )}
                  <button
                    type="button"
                    class="btn btn-outline btn-small fm-btn-danger"
                    onClick={() => deleteRule(selectedRule)}
                  >
                    <Icon name="delete" size={15} /> Delete
                  </button>
                </>
              )}
            </div>
          </div>

          {sourceLot && sourceSeed && (
            <div class="fm-seed-box">
              <p class="small">
                <strong>From Lot #{sourceLot.id}:</strong> toggle properties from this lot to
                combine them:
              </p>
              <div class="fm-pills">
                {(
                  [
                    ['title', 'title', sourceSeed.title, sourceSeed.titleText],
                    ['brand', 'brand', sourceSeed.brand, sourceSeed.brand],
                    ['model', 'model', sourceSeed.model, sourceSeed.model],
                    ['itemType', 'type', sourceSeed.itemType, sourceSeed.itemType],
                    ['condition', 'cond', sourceSeed.condition, sourceSeed.condition],
                    ['category', 'cat', sourceSeed.category, sourceSeed.category],
                    ['location', 'loc', sourceSeed.location, sourceSeed.location],
                    ['lotId', 'id', sourceSeed.lotId, sourceSeed.lotId],
                  ] as const
                )
                  .filter(([, , val]) => Boolean(val))
                  .map(([key, label, val, display]) => (
                    <button
                      key={key}
                      type="button"
                      class="fm-pill"
                      aria-pressed={isSeedActive(key, val)}
                      onClick={() => toggleSeed(key)}
                    >
                      {label}: {display}
                    </button>
                  ))}
              </div>
            </div>
          )}

          <form
            class="fm-editor-box"
            onSubmit={e => {
              e.preventDefault();
              saveNewDraft();
            }}
          >
            <p class="muted small">
              A lot matches when <strong>every</strong> filled property matches (AND). Leave fields
              blank to ignore them.
            </p>

            <div class="fm-fields-grid">
              <label class="field fm-span-2">
                <span class="fm-field-top">
                  <span>Title regex</span>
                  <span class={`fm-field-tag ${draft.title.trim() ? 'on' : ''}`}>
                    {draft.title.trim() ? 'Active' : 'whole-word, case-insensitive'}
                  </span>
                </span>
                <input
                  type="text"
                  class={`fm-mono-input ${titleInvalid ? 'has-error' : ''}`}
                  placeholder='e.g. batter(y|ies) or 42[\s"-]*in'
                  spellcheck={false}
                  autocomplete="off"
                  value={draft.title}
                  onInput={e => updateField('title', e.currentTarget.value)}
                  onBlur={flushAutoSave}
                />
              </label>

              <label class="field fm-span-2">
                <span class="fm-field-top">
                  <span>Description regex</span>
                  <span class={`fm-field-tag ${draft.description.trim() ? 'on' : ''}`}>
                    {draft.description.trim() ? 'Active' : 'whole-word, case-insensitive'}
                  </span>
                </span>
                <input
                  type="text"
                  class={`fm-mono-input ${descInvalid ? 'has-error' : ''}`}
                  placeholder="e.g. missing\s+parts|for\s+parts"
                  spellcheck={false}
                  autocomplete="off"
                  value={draft.description}
                  onInput={e => updateField('description', e.currentTarget.value)}
                  onBlur={flushAutoSave}
                />
              </label>

              <label class="field">
                <span class="fm-field-top">
                  <span>Brand</span>
                  <span class={`fm-field-tag ${draft.brand.trim() ? 'on' : ''}`}>
                    {draft.brand.trim() ? 'Active' : 'Exact, case-insensitive'}
                  </span>
                </span>
                <input
                  type="text"
                  list="fm-brand-options"
                  placeholder="e.g. Samsung"
                  autocomplete="off"
                  value={draft.brand}
                  onInput={e => updateField('brand', e.currentTarget.value)}
                  onBlur={flushAutoSave}
                />
              </label>

              <label class="field">
                <span class="fm-field-top">
                  <span>Model</span>
                  <span class={`fm-field-tag ${draft.model.trim() ? 'on' : ''}`}>{modelBadge}</span>
                </span>
                <input
                  type="text"
                  class="fm-mono-input"
                  list="fm-model-options"
                  placeholder="e.g. DCD771C2"
                  autocomplete="off"
                  value={draft.model}
                  onInput={e => updateField('model', e.currentTarget.value)}
                  onBlur={flushAutoSave}
                />
              </label>

              <label class="field">
                <span class="fm-field-top">
                  <span>Item type</span>
                  <span class={`fm-field-tag ${draft.itemType.trim() ? 'on' : ''}`}>
                    {itemTypeBadge}
                  </span>
                </span>
                <input
                  type="text"
                  class={`${itemTypeIsRegex ? 'fm-mono-input' : ''}${itemTypeInvalid ? ' has-error' : ''}`.trim()}
                  list="fm-type-options"
                  placeholder="e.g. phone case or /wheelchair/"
                  spellcheck={!itemTypeIsRegex}
                  autocomplete="off"
                  value={draft.itemType}
                  onInput={e => updateField('itemType', e.currentTarget.value)}
                  onBlur={flushAutoSave}
                />
              </label>

              <label class="field">
                <span class="fm-field-top">
                  <span>Category</span>
                  <span class={`fm-field-tag ${draft.category.trim() ? 'on' : ''}`}>
                    {draft.category.trim() ? 'Active' : 'Site or custom'}
                  </span>
                </span>
                <input
                  type="text"
                  list="fm-category-options"
                  placeholder="e.g. Tools & Hardware"
                  autocomplete="off"
                  value={draft.category}
                  onInput={e => updateField('category', e.currentTarget.value)}
                  onBlur={flushAutoSave}
                />
              </label>

              <label class="field">
                <span class="fm-field-top">
                  <span>Condition</span>
                  <span class={`fm-field-tag ${draft.condition.trim() ? 'on' : ''}`}>
                    {draft.condition.trim() ? 'Active' : 'Any'}
                  </span>
                </span>
                <select
                  value={draft.condition}
                  onChange={e => updateField('condition', e.currentTarget.value, true)}
                >
                  <option value="">Any condition</option>
                  {conditionOptions.map(c => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>

              <label class="field">
                <span class="fm-field-top">
                  <span>Location</span>
                  <span class={`fm-field-tag ${draft.location.trim() ? 'on' : ''}`}>
                    {draft.location.trim() ? 'Active' : 'Any'}
                  </span>
                </span>
                <select
                  value={draft.location}
                  onChange={e => updateField('location', e.currentTarget.value, true)}
                >
                  <option value="">Any location</option>
                  {locationOptions.map(l => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>

              <label class="field fm-span-2">
                <span class="fm-field-top">
                  <span>Lot ID</span>
                  <span class={`fm-field-tag ${draft.lotId.trim() ? 'on' : ''}`}>
                    {draft.lotId.trim() ? 'Active' : 'Used by Hide button'}
                  </span>
                </span>
                <input
                  type="text"
                  class={`fm-mono-input ${lotIdInvalid ? 'has-error' : ''}`}
                  inputMode="numeric"
                  placeholder="e.g. 482910"
                  autocomplete="off"
                  value={draft.lotId}
                  onInput={e => updateField('lotId', e.currentTarget.value)}
                  onBlur={flushAutoSave}
                />
              </label>
            </div>

            <div class="fm-editor-footer">
              {statusLine}
              <div class="fm-inspector-actions">{footerActions}</div>
            </div>
          </form>

          <PreviewLotsSection
            previewLots={previewLots}
            titlePattern={previewDraft.title}
            hasAnyProp={activeDraftProps.length > 0}
            customCategories={customCategories}
            siteLabels={siteLabels}
            details={details}
            now={now}
            onOpenLot={mode === 'modal' ? handleOpenPreviewLot : undefined}
            onBeforeNavigate={mode === 'page' ? flushAutoSave : undefined}
          />
        </div>
      </section>
    </>
  );

  const datalists = (
    <>
      <StaticDatalists
        brands={suggestionIndex.brands}
        itemTypes={suggestionIndex.itemTypes}
        categories={suggestionIndex.categories}
      />
      <ModelDatalist models={modelSuggestions} />
    </>
  );

  if (mode === 'page') {
    return (
      <div class="fm-page">
        <header class="topbar">
          <a class="brand" href="/" onClick={flushAutoSave}>
            TL <span>Catalog</span>
          </a>
          <nav class="topbar-nav" aria-label="Pages">
            <a class="topbar-link" href="/" onClick={flushAutoSave}>
              Open
            </a>
            <a class="topbar-link" href="/closed" onClick={flushAutoSave}>
              Closed
            </a>
            <a class="topbar-link" href="/brands" onClick={flushAutoSave}>
              Brands
            </a>
            <a class="topbar-link on" href={FILTERS_PAGE_PATH} aria-current="page">
              Filters
            </a>
          </nav>
          <div class="fm-topbar-right">
            {countBadge}
            {controls}
          </div>
        </header>
        <main class="fm-split fm-page-split">{splitContent}</main>
        {datalists}
      </div>
    );
  }

  return (
    <Dialog onClose={handleClose} aria-labelledby="filters-modal-title">
      <div class="modal fm-modal" tabIndex={-1}>
        <div class="fm-head">
          <div class="fm-head-left">
            <h2 id="filters-modal-title">Filters</h2>
            {countBadge}
          </div>
          <div class="fm-head-right">
            {controls}
            <a
              class="icon-btn"
              href={fullPageHref}
              title="Open full page"
              aria-label="Open filters in full page"
              onClick={flushAutoSave}
            >
              <Icon name="open" size={18} />
            </a>
            <button
              type="button"
              class="icon-btn"
              title="Close"
              aria-label="Close filters"
              onClick={handleClose}
            >
              <Icon name="close" />
            </button>
          </div>
        </div>

        <div class="fm-split">{splitContent}</div>
        {datalists}
      </div>
    </Dialog>
  );
}

/** Unified multi-property exclusion filter manager modal. */
export function FiltersModal(props: Props) {
  return <FiltersWorkspace {...props} mode="modal" />;
}
