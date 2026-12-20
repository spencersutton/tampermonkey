import { batch } from '@preact/signals';
import { useMemo, useState } from 'preact/hooks';

import { CDN } from '../../shared/constants';
import { retailBreakdown, retailWithTax } from '../../shared/cost';
import {
  compileFilter,
  highlightPatternParts,
  isPureLotIdRule,
  normFilterValue,
  type FilterPropEntry,
  type FilterRule,
} from '../../shared/filters';
import * as format from '../../shared/format';
import { KEYS, lotHref } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import { categoryOf, siteCategoryLabels } from '../logic/categoryTree';
import {
  buildRuleEntries,
  collectFilterSuggestions,
  countRuleCategories,
  draftError,
  draftFromLot,
  draftFromRule,
  draftProps,
  draftToRule,
  EMPTY_DRAFT,
  filterAndSortRules,
  findDuplicateRule,
  isDraftDirty,
  matchingLotsForDraft,
  type RuleCategoryFilter,
  type RuleDraft,
  type RuleSort,
} from '../logic/filtersModal';
import { itemIdentity } from '../logic/lotDetails';
import { timeLabel } from '../logic/util';
import { clock, EVERY_30_SECONDS } from '../server/reactive';
import { getSetting, useSetting } from '../server/settings';
import { toast } from '../server/toast';
import { Dialog } from './Dialog';
import { openHandler } from './dom';
import { Icon } from './icons';
import { PatternText } from './PatternText';
import { openFilteredRule, openLot, searchDetails } from './state';

const PREVIEW_PAGE_SIZE = 50;

const parseRuleSort = (value: string): RuleSort => {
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
              {p.kind === 'title' || p.kind === 'description' ? (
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

interface Props {
  openLots: Lot[];
  matchCounts: ReadonlyMap<string, number>;
  matchedTotal: number;
  initialRuleId?: string | undefined;
  createNew?: boolean | undefined;
  initialLot?: Lot | undefined;
  onClose: () => void;
}

/** Unified multi-property exclusion filter manager modal. */
export function FiltersModal({
  openLots,
  matchCounts,
  matchedTotal,
  initialRuleId,
  createNew,
  initialLot,
  onClose,
}: Props) {
  const [rules, setRules] = useSetting(KEYS.filters);
  const [filterOn, setFilterOn] = useSetting(KEYS.filterOn);
  const [removeFiltered, setRemoveFiltered] = useSetting(KEYS.removeFiltered);
  const customCategories = getSetting(KEYS.customCategories);
  const details = searchDetails.value;
  const now = clock(EVERY_30_SECONDS);
  const siteLabels = useMemo(() => siteCategoryLabels(openLots), [openLots]);

  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<RuleSort>('matches');
  const [category, setCategory] = useState<RuleCategoryFilter>('all');
  const [previewLimit, setPreviewLimit] = useState(PREVIEW_PAGE_SIZE);

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (initialLot || createNew) {
      return null;
    }
    if (initialRuleId && rules.some(r => r.id === initialRuleId)) {
      return initialRuleId;
    }
    return rules[0]?.id ?? null;
  });
  const [sourceLot, setSourceLot] = useState<Lot | null>(() => initialLot ?? null);
  const [draft, setDraft] = useState<RuleDraft>(() => {
    if (initialLot) {
      return draftFromLot(initialLot, customCategories, details, siteLabels);
    }
    if (createNew) {
      return EMPTY_DRAFT;
    }
    const initial =
      (initialRuleId ? rules.find(r => r.id === initialRuleId) : undefined) ?? rules[0];
    return initial ? draftFromRule(initial) : EMPTY_DRAFT;
  });

  const entries = useMemo(
    () => buildRuleEntries(rules, openLots, customCategories, details, matchCounts),
    [rules, openLots, customCategories, details, matchCounts],
  );
  const categoryCounts = useMemo(() => countRuleCategories(entries), [entries]);
  const visibleEntries = useMemo(
    () => filterAndSortRules(entries, query, sort, category),
    [entries, query, sort, category],
  );

  const selectedEntry =
    selectedId === null ? null : (entries.find(e => e.rule.id === selectedId) ?? null);
  const selectedRule = selectedEntry?.rule ?? null;
  const isNew = selectedRule === null;

  const suggestions = useMemo(
    () => collectFilterSuggestions(openLots, customCategories, details, draft.brand),
    [openLots, customCategories, details, draft.brand],
  );
  const conditionOptions = useMemo(() => {
    const base = [...suggestions.conditions];
    const cur = draft.condition.trim();
    if (cur && !base.some(v => normFilterValue(v) === normFilterValue(cur))) {
      base.unshift(cur);
    }
    return base;
  }, [suggestions.conditions, draft.condition]);
  const locationOptions = useMemo(() => {
    const base = [...suggestions.locations];
    const cur = draft.location.trim();
    if (cur && !base.some(v => normFilterValue(v) === normFilterValue(cur))) {
      base.unshift(cur);
    }
    return base;
  }, [suggestions.locations, draft.location]);

  const error = draftError(draft);
  const dirty = isDraftDirty(draft, selectedRule);
  const duplicate = useMemo(
    () => findDuplicateRule(draft, rules, selectedRule?.id),
    [draft, rules, selectedRule],
  );
  const previewLots = useMemo(
    () => matchingLotsForDraft(draft, openLots, customCategories, details),
    [draft, openLots, customCategories, details],
  );
  const activeDraftProps = useMemo(() => draftProps(draft), [draft]);

  const selectRule = (id: string | null) => {
    setSelectedId(id);
    setSourceLot(null);
    setPreviewLimit(PREVIEW_PAGE_SIZE);
    if (id === null) {
      setDraft(EMPTY_DRAFT);
      return;
    }
    const found = rules.find(r => r.id === id);
    setDraft(found ? draftFromRule(found) : EMPTY_DRAFT);
  };

  const updateField = <K extends keyof RuleDraft>(key: K, value: RuleDraft[K]) => {
    setDraft(prev => ({ ...prev, [key]: value }));
    setPreviewLimit(PREVIEW_PAGE_SIZE);
  };

  const saveDraft = () => {
    if (error) {
      return;
    }
    if (duplicate) {
      selectRule(duplicate.id);
      toast('info', 'That filter already exists');
      return;
    }
    const nextRule = draftToRule(draft, selectedRule);
    if (isNew) {
      setRules([...rules, nextRule]);
      setSelectedId(nextRule.id);
      setSourceLot(null);
      setDraft(draftFromRule(nextRule));
      toast('good', 'Filter added');
    } else {
      setRules(rules.map(r => (r.id === selectedRule.id ? nextRule : r)));
      setDraft(draftFromRule(nextRule));
      toast('good', 'Filter saved');
    }
  };

  const deleteRule = (rule: FilterRule) => {
    const next = rules.filter(r => r.id !== rule.id);
    setRules(next);
    if (selectedId === rule.id) {
      const fallback = next[0];
      setSelectedId(fallback ? fallback.id : null);
      setSourceLot(null);
      setDraft(fallback ? draftFromRule(fallback) : EMPTY_DRAFT);
      setPreviewLimit(PREVIEW_PAGE_SIZE);
    }
  };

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
    return {
      brand: brand?.trim() ?? '',
      model: model?.trim() ?? '',
      itemType: sourceLot.itemType?.trim() ?? '',
      condition: sourceLot.condition.display_name.trim(),
      category: cat.label.trim(),
      location: sourceLot.location.name.trim(),
      lotId: String(sourceLot.id),
    };
  }, [sourceLot, details, customCategories, siteLabels]);

  const toggleSeed = (key: keyof NonNullable<typeof sourceSeed>) => {
    if (!sourceSeed) {
      return;
    }
    const val = sourceSeed[key];
    if (!val) {
      return;
    }
    const cur = draft[key];
    const active =
      key === 'lotId' ? cur.trim() === val : normFilterValue(cur) === normFilterValue(val);
    updateField(key, active ? '' : val);
  };

  const titleInvalid = Boolean(draft.title.trim() && !compileFilter(draft.title.trim()));
  const descInvalid = Boolean(draft.description.trim() && !compileFilter(draft.description.trim()));
  const lotIdInvalid = Boolean(draft.lotId.trim() && !/^\d+$/.test(draft.lotId.trim()));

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

  let statusLine = (
    <span class="muted small">Fill one or more fields to preview matching open lots.</span>
  );
  if (activeDraftProps.length > 0) {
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

  let modelBadge = 'Exact, case-insensitive';
  if (draft.model.trim()) {
    modelBadge = 'Active';
  } else if (draft.brand.trim()) {
    modelBadge = `Scoped to ${draft.brand.trim()}`;
  }

  let previewBody = (
    <p class="muted small fm-empty-inline">
      {activeDraftProps.length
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
                  <a
                    class="fm-lot-title"
                    href={lotHref(lot.auction_period, lot.id)}
                    onClick={openHandler(() => {
                      batch(() => {
                        onClose();
                        openLot(lot);
                      });
                    })}
                  >
                    <HighlightedTitle title={lot.title} pattern={draft.title} />
                  </a>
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
    <Dialog onClose={onClose} aria-labelledby="filters-modal-title">
      <div class="modal fm-modal" tabIndex={-1}>
        <div class="fm-head">
          <div class="fm-head-left">
            <h2 id="filters-modal-title">Filters</h2>
            <span class="cat-badge">
              {format.plural(rules.length, 'rule')} · {format.plural(matchedTotal, 'open lot')}
            </span>
          </div>
          <div class="fm-head-right">
            <label class="switch-row fm-head-switch" title="Apply filters to the catalog">
              <span>Apply</span>
              <input
                type="checkbox"
                role="switch"
                checked={filterOn}
                onChange={e => setFilterOn(e.currentTarget.checked)}
              />
            </label>
            <label
              class="switch-row fm-head-switch"
              title="Remove filtered lots instead of dimming"
            >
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
            <button
              type="button"
              class="icon-btn"
              title="Close"
              aria-label="Close filters"
              onClick={onClose}
            >
              <Icon name="close" />
            </button>
          </div>
        </div>

        <div class="fm-split">
          <section class="fm-list-pane" aria-label="Filter rules">
            <div class="fm-pane-head">
              <div class="fm-filter-bar">
                <input
                  type="search"
                  class="fm-search"
                  placeholder="Search rules, values, lot ID…"
                  aria-label="Search filter rules"
                  value={query}
                  onInput={e => setQuery(e.currentTarget.value)}
                />
                <select
                  class="fm-sort"
                  aria-label="Sort filter rules"
                  value={sort}
                  onChange={e => setSort(parseRuleSort(e.currentTarget.value))}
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
                    onClick={() => setCategory(key)}
                  >
                    {label} ({format.num(count)})
                  </button>
                ))}
              </div>
            </div>

            <ul class="fm-item-list">
              {!visibleEntries.length && (
                <li class="muted fm-empty">
                  {rules.length ? 'No rules match this view.' : 'No filter rules yet.'}
                </li>
              )}
              {visibleEntries.map(entry => {
                const { rule } = entry;
                const current = rule.id === selectedRule?.id;
                return (
                  <li
                    key={rule.id}
                    class={`fm-item-row ${current ? 'selected' : ''} ${entry.valid ? '' : 'filter-error'}`}
                  >
                    <button
                      type="button"
                      class="fm-item-select"
                      aria-current={current ? 'true' : undefined}
                      onClick={() => selectRule(rule.id)}
                    >
                      <div class="fm-rule-chips">
                        <PropChips props={entry.props} />
                        {entry.lot && (
                          <span class="fm-rule-sub">{format.lotTitle(entry.lot.title)}</span>
                        )}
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
                      onClick={() => deleteRule(rule)}
                    >
                      <Icon name="delete" size={16} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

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
                        setDraft({
                          ...EMPTY_DRAFT,
                          brand: pureLotIdentity.brand?.trim() ?? '',
                          model: pureLotIdentity.model?.trim() ?? '',
                        });
                        setPreviewLimit(PREVIEW_PAGE_SIZE);
                      }}
                    >
                      Generalize to Brand + Model
                    </button>
                  )}
                  {selectedRule && (
                    <>
                      <button
                        type="button"
                        class="btn btn-outline btn-small"
                        onClick={() => {
                          batch(() => {
                            openFilteredRule(selectedRule.id);
                            onClose();
                          });
                        }}
                      >
                        View in catalog
                      </button>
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
                        ['brand', 'brand', sourceSeed.brand],
                        ['model', 'model', sourceSeed.model],
                        ['itemType', 'type', sourceSeed.itemType],
                        ['condition', 'cond', sourceSeed.condition],
                        ['category', 'cat', sourceSeed.category],
                        ['location', 'loc', sourceSeed.location],
                        ['lotId', 'id', sourceSeed.lotId],
                      ] as const
                    )
                      .filter(([, , val]) => Boolean(val))
                      .map(([key, label, val]) => {
                        const pressed =
                          key === 'lotId'
                            ? draft.lotId.trim() === val
                            : normFilterValue(draft[key]) === normFilterValue(val);
                        return (
                          <button
                            key={key}
                            type="button"
                            class="fm-pill"
                            aria-pressed={pressed}
                            onClick={() => toggleSeed(key)}
                          >
                            {label}: {val}
                          </button>
                        );
                      })}
                  </div>
                </div>
              )}

              <form
                class="fm-editor-box"
                onSubmit={e => {
                  e.preventDefault();
                  saveDraft();
                }}
              >
                <p class="muted small">
                  A lot matches when <strong>every</strong> filled property matches (AND). Leave
                  fields blank to ignore them.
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
                    />
                  </label>

                  <label class="field">
                    <span class="fm-field-top">
                      <span>Model</span>
                      <span class={`fm-field-tag ${draft.model.trim() ? 'on' : ''}`}>
                        {modelBadge}
                      </span>
                    </span>
                    <input
                      type="text"
                      class="fm-mono-input"
                      list="fm-model-options"
                      placeholder="e.g. DCD771C2"
                      autocomplete="off"
                      value={draft.model}
                      onInput={e => updateField('model', e.currentTarget.value)}
                    />
                  </label>

                  <label class="field">
                    <span class="fm-field-top">
                      <span>Item type</span>
                      <span class={`fm-field-tag ${draft.itemType.trim() ? 'on' : ''}`}>
                        {draft.itemType.trim() ? 'Active' : 'Exact, case-insensitive'}
                      </span>
                    </span>
                    <input
                      type="text"
                      list="fm-type-options"
                      placeholder="e.g. phone case"
                      autocomplete="off"
                      value={draft.itemType}
                      onInput={e => updateField('itemType', e.currentTarget.value)}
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
                      onChange={e => updateField('condition', e.currentTarget.value)}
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
                      onChange={e => updateField('location', e.currentTarget.value)}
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
                    />
                  </label>
                </div>

                <div class="fm-editor-footer">
                  {statusLine}
                  <div class="fm-inspector-actions">
                    <button
                      type="button"
                      class="btn btn-outline btn-small"
                      disabled={!dirty}
                      onClick={() => {
                        setDraft(selectedRule ? draftFromRule(selectedRule) : EMPTY_DRAFT);
                        setPreviewLimit(PREVIEW_PAGE_SIZE);
                      }}
                    >
                      Reset
                    </button>
                    <button type="submit" class="btn btn-small" disabled={Boolean(error) || !dirty}>
                      {isNew ? 'Add filter' : 'Save changes'}
                    </button>
                  </div>
                </div>
              </form>

              <div class="fm-preview">
                <div class="fm-preview-head">
                  <h3>
                    Matching open lots{previewLots ? ` (${format.num(previewLots.length)})` : ''}
                  </h3>
                  <span class="muted small">Ending soonest</span>
                </div>
                {previewBody}
              </div>
            </div>
          </section>
        </div>

        <datalist id="fm-brand-options">
          {suggestions.brands.map(v => (
            <option key={v} value={v} />
          ))}
        </datalist>
        <datalist id="fm-model-options">
          {suggestions.models.map(v => (
            <option key={v} value={v} />
          ))}
        </datalist>
        <datalist id="fm-type-options">
          {suggestions.itemTypes.map(v => (
            <option key={v} value={v} />
          ))}
        </datalist>
        <datalist id="fm-category-options">
          {suggestions.categories.map(v => (
            <option key={v} value={v} />
          ))}
        </datalist>
      </div>
    </Dialog>
  );
}
