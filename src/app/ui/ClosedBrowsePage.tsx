import { useEffect, useMemo, useRef, useState } from 'preact/hooks';

import type {
  ClosedBrowseFacets,
  ClosedBrowseItem,
  ClosedBrowseResult,
  ClosedFacet,
  ClosedLotDetailReply,
  ClosedSort,
  SoldFilter,
} from '../../shared/closed';
import { CDN } from '../../shared/constants';
import { costBreakdown, DEFAULT_LOT_FEE, totalCost } from '../../shared/cost';
import * as format from '../../shared/format';
import { KEYS, lotHref } from '../../shared/keys';
import { ms } from '../../shared/time';
import { googleSearchUrl } from '../logic/brands';
import { cleanDescription } from '../logic/catalog';
import {
  activeClosedFilterCount,
  CLOSED_BROWSE_PATH,
  CLOSED_DATE_RANGES,
  CLOSED_SORTS,
  closedFiltersToParams,
  closedItemBadge,
  closedItemTransferFee,
  closedLargeImagePath,
  closedNavFromUrl,
  closedNavToUrl,
  closedRetailPct,
  closedSearchTerms,
  closedThumbPath,
  closedTypeQuery,
  DEFAULT_CLOSED_FILTERS,
  isClosedHistoryEntry,
  nextClosedHistoryAction,
  type ClosedBrowseFilters,
  type ClosedBrowseNav,
  type ClosedDateRange,
} from '../logic/closedBrowse';
import { errorMessage, parseNum } from '../logic/util';
import { fetchClosedBrowse, fetchClosedLotDetail, fetchLotDetail } from '../server/api';
import { getSetting } from '../server/settings';
import type { LotDetail } from '../types';
import { Dialog } from './Dialog';
import { openHandler } from './dom';
import { Icon } from './icons';
import { NumberInput } from './Sidebar/NumberInput';
import { Toasts } from './Toasts';

const SEARCH_DEBOUNCE = Duration.from({ milliseconds: 220 });
const SCROLL_SAVE_DEBOUNCE = Duration.from({ milliseconds: 200 });

const dateWithYearFormat = new Intl.DateTimeFormat([], {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

function formatClosedDate(ts: number): string {
  const sameYear = new Date(ts).getFullYear() === new Date().getFullYear();
  return sameYear ? format.shortDate(ts) : dateWithYearFormat.format(ts);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function buildHighlightRegex(terms: string[]): RegExp | null {
  const usable = terms.filter(t => t.length >= 2).map(escapeRe);
  if (!usable.length) {
    return null;
  }
  return new RegExp(`(${usable.join('|')})`, 'gi');
}

function MarkTerms({ text, regex }: { text: string; regex: RegExp | null }) {
  if (!regex) {
    return <>{text}</>;
  }
  return <>{text.split(regex).map((part, i) => (i % 2 ? <mark>{part}</mark> : part))}</>;
}

function parseNonNegInt(text: string): number | null {
  const n = parseNum(text);
  return n == null ? null : Math.max(0, Math.floor(n));
}

function parsePct(text: string): number | null {
  const n = parseNum(text);
  return n == null ? null : Math.max(1, Math.min(1000, n));
}

const toggleInList = (list: string[], value: string): string[] =>
  list.includes(value) ? list.filter(x => x !== value) : [...list, value];

const CLOSED_SORT_ENTRIES: readonly (readonly [ClosedSort, string])[] = [
  ['ended_desc', CLOSED_SORTS.ended_desc],
  ['ended_asc', CLOSED_SORTS.ended_asc],
  ['price_asc', CLOSED_SORTS.price_asc],
  ['price_desc', CLOSED_SORTS.price_desc],
  ['retail_desc', CLOSED_SORTS.retail_desc],
  ['pct_asc', CLOSED_SORTS.pct_asc],
  ['bids_desc', CLOSED_SORTS.bids_desc],
  ['brand_model_asc', CLOSED_SORTS.brand_model_asc],
];

const SOLD_OPTIONS: { value: SoldFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'sold', label: 'Sold' },
  { value: 'unsold', label: 'Unsold' },
];

/** Dedicated /closed page for searching, filtering, sorting and inspecting all archived closed lots. */
export function ClosedBrowsePage() {
  const [nav, setNav] = useState<ClosedBrowseNav>(() => closedNavFromUrl(location.search));
  const [searchDraft, setSearchDraft] = useState(() => nav.filters.q);
  const [result, setResult] = useState<ClosedBrowseResult | null>(null);
  const [facets, setFacets] = useState<ClosedBrowseFacets | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closingLotRef = useRef(false);
  const lastFilterKeyRef = useRef<string>('');
  const navRef = useRef(nav);
  navRef.current = nav;

  const pickup = getSetting(KEYS.accountPickup)?.name || 'Raleigh';
  const { filters, page, openId } = nav;

  const syncHistory = (next: ClosedBrowseNav, intent: 'lot' | 'search' | 'other') => {
    closingLotRef.current = false;
    clearTimeout(scrollTimerRef.current);
    const url = closedNavToUrl(next, location.pathname || CLOSED_BROWSE_PATH);
    if (url === location.pathname + location.search && isClosedHistoryEntry(history.state)) {
      return;
    }
    const { mode, entry } = nextClosedHistoryAction(history.state, next, intent);
    if (mode === 'push') {
      if (isClosedHistoryEntry(history.state)) {
        history.replaceState({ ...history.state, scrollY: window.scrollY }, '');
      }
      history.pushState(entry, '', url);
    } else {
      history.replaceState({ ...entry, scrollY: window.scrollY }, '', url);
    }
  };

  const updateFilters = (
    patch: Partial<ClosedBrowseFilters>,
    intent: 'search' | 'other' = 'other',
  ) => {
    clearTimeout(searchTimerRef.current);
    const nextFilters = { ...navRef.current.filters, ...patch };
    if (patch.q !== undefined) {
      setSearchDraft(patch.q);
    }
    const next: ClosedBrowseNav = { filters: nextFilters, page: 1, openId: null };
    setNav(next);
    syncHistory(next, intent);
    window.scrollTo(0, 0);
  };

  const goToPage = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(result?.totalPages ?? nextPage, nextPage));
    if (clamped === navRef.current.page) {
      return;
    }
    const next: ClosedBrowseNav = { ...navRef.current, page: clamped, openId: null };
    setNav(next);
    syncHistory(next, 'other');
    window.scrollTo(0, 0);
  };

  const openModal = (id: number) => {
    const next: ClosedBrowseNav = { ...navRef.current, openId: id };
    setNav(next);
    syncHistory(next, 'lot');
  };

  const closeModal = () => {
    const cur: unknown = history.state;
    if (isClosedHistoryEntry(cur) && cur.kind === 'lot' && cur.openId === navRef.current.openId) {
      if (closingLotRef.current) {
        return;
      }
      closingLotRef.current = true;
      history.back();
      return;
    }
    const next: ClosedBrowseNav = { ...navRef.current, openId: null };
    setNav(next);
    syncHistory(next, 'other');
  };

  const onSearchInput = (text: string) => {
    setSearchDraft(text);
    clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => {
      const next: ClosedBrowseNav = {
        filters: { ...navRef.current.filters, q: text },
        page: 1,
        openId: null,
      };
      setNav(next);
      syncHistory(next, 'search');
    }, ms(SEARCH_DEBOUNCE));
  };

  // Keep state and scroll position synced with browser Back / Forward.
  useEffect(() => {
    history.scrollRestoration = 'manual';
    if (!isClosedHistoryEntry(history.state)) {
      const { entry } = nextClosedHistoryAction(history.state, navRef.current, 'init');
      history.replaceState(
        { ...entry, scrollY: window.scrollY },
        '',
        location.pathname + location.search,
      );
    }
    const onPop = (e: PopStateEvent) => {
      closingLotRef.current = false;
      clearTimeout(searchTimerRef.current);
      clearTimeout(scrollTimerRef.current);
      const parsed = closedNavFromUrl(location.search);
      setNav(parsed);
      setSearchDraft(parsed.filters.q);
      const y = isClosedHistoryEntry(e.state) ? (e.state.scrollY ?? 0) : 0;
      requestAnimationFrame(() => window.scrollTo(0, y));
    };
    const onScroll = () => {
      clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = setTimeout(() => {
        if (isClosedHistoryEntry(history.state)) {
          history.replaceState({ ...history.state, scrollY: window.scrollY }, '');
        }
      }, ms(SCROLL_SAVE_DEBOUNCE));
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      clearTimeout(searchTimerRef.current);
      clearTimeout(scrollTimerRef.current);
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  // Shortcut `/` focuses search outside text inputs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || navRef.current.openId != null) {
        return;
      }
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        target.closest('input, textarea, select, [contenteditable]')
      ) {
        return;
      }
      e.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Fetch results whenever filters or page change.
  const filterKey = useMemo(
    () => closedFiltersToParams(filters, 1, { includeFacets: true }).toString(),
    [filters],
  );

  useEffect(() => {
    const ac = new AbortController();
    const includeFacets = filterKey !== lastFilterKeyRef.current || facets === null;
    setLoading(true);
    setError(null);
    const params = closedFiltersToParams(filters, page, { includeFacets });
    fetchClosedBrowse(params, ac.signal).then(
      data => {
        if (ac.signal.aborted) {
          return;
        }
        lastFilterKeyRef.current = filterKey;
        setResult(data);
        if (data.facets) {
          setFacets(data.facets);
        }
        setLoading(false);
      },
      e => {
        if (ac.signal.aborted) {
          return;
        }
        setError(errorMessage(e) || String(e));
        setLoading(false);
      },
    );
    return () => ac.abort();
  }, [filterKey, page]);

  const terms = useMemo(() => closedSearchTerms(filters.q), [filters.q]);
  const highlightRe = useMemo(() => buildHighlightRegex(terms), [terms]);
  const nFilters = activeClosedFilterCount(filters);
  const items = result?.items ?? [];
  const summary = result?.summary ?? null;

  const openIndex = openId != null ? items.findIndex(i => i.id === openId) : -1;
  const openSummaryItem = openIndex >= 0 ? items[openIndex]! : null;
  const onPrev = openIndex > 0 ? () => openModal(items[openIndex - 1]!.id) : undefined;
  const onNext =
    openIndex >= 0 && openIndex < items.length - 1
      ? () => openModal(items[openIndex + 1]!.id)
      : undefined;
  const modalPosition =
    openIndex >= 0 && items.length > 1 ? { index: openIndex, total: items.length } : undefined;

  return (
    <div class="app">
      <header class="topbar">
        <a class="brand" href="/" title="Open catalog">
          TL <span>Catalog</span>
        </a>
        <nav class="topbar-nav" aria-label="Pages">
          <a class="topbar-link" href="/">
            Open
          </a>
          <a class="topbar-link on" href={CLOSED_BROWSE_PATH} aria-current="page">
            Closed
          </a>
        </nav>
        <div class="search-box">
          <input
            ref={searchInputRef}
            class="search"
            type="search"
            placeholder="Search closed lots by title, type, brand, model or ID…"
            aria-label="Search closed lots"
            value={searchDraft}
            onInput={e => onSearchInput(e.currentTarget.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                updateFilters({ q: searchDraft }, 'search');
              }
            }}
          />
          <div class="search-toggles">
            <button
              type="button"
              class={`search-toggle ${filters.searchDescriptions ? 'on' : ''}`}
              aria-pressed={filters.searchDescriptions}
              title="Also search inside item descriptions"
              onClick={() => updateFilters({ searchDescriptions: !filters.searchDescriptions })}
            >
              Desc
            </button>
          </div>
        </div>
        <select
          class="sort"
          aria-label="Sort"
          value={filters.sort}
          onChange={e => {
            const nextSort = CLOSED_SORT_ENTRIES.find(([k]) => k === e.currentTarget.value)?.[0];
            if (nextSort) {
              updateFilters({ sort: nextSort });
            }
          }}
        >
          {CLOSED_SORT_ENTRIES.map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <button
          type="button"
          class="btn btn-outline filters-toggle"
          onClick={() => setSidebarOpen(o => !o)}
          aria-expanded={sidebarOpen}
        >
          <Icon name="filter" /> Filters{nFilters ? ` (${nFilters})` : ''}
        </button>
      </header>

      <div class="layout">
        <aside class={`sidebar ${sidebarOpen ? 'open' : ''}`}>
          <ClosedSidebar
            filters={filters}
            facets={facets}
            onChange={patch => {
              updateFilters(patch);
              setSidebarOpen(false);
            }}
            onClear={() => {
              updateFilters({ ...DEFAULT_CLOSED_FILTERS, sort: filters.sort });
              setSidebarOpen(false);
            }}
          />
        </aside>

        <main class="main">
          <div class="closed-browse-head">
            <h1>Closed lots</h1>
            <a class="btn-text small" href="/?closed=won">
              My won / lost
            </a>
          </div>

          <ActiveFilterBar
            filters={filters}
            facets={facets}
            onChange={updateFilters}
            onClear={() => updateFilters({ ...DEFAULT_CLOSED_FILTERS, sort: filters.sort })}
          />

          {summary && (
            <div class={`closed-summary ${loading ? 'is-loading' : ''}`}>
              <div class="closed-summary-stat">
                <strong>{format.plural(summary.total, 'lot')}</strong>
                {summary.total > 0 && (
                  <span class="muted small">
                    {format.num(summary.soldCount)} sold (
                    {Math.round((summary.soldCount / summary.total) * 100)}%)
                  </span>
                )}
              </div>
              {summary.medianPrice != null && (
                <div class="closed-summary-stat">
                  <strong>{format.dollars(Math.round(summary.medianPrice))}</strong>
                  <span class="muted small">median sold</span>
                </div>
              )}
              {summary.avgPrice != null && (
                <div class="closed-summary-stat">
                  <strong>{format.dollars(Math.round(summary.avgPrice))}</strong>
                  <span class="muted small">avg sold</span>
                </div>
              )}
              {summary.minPrice != null && summary.maxPrice != null && (
                <div class="closed-summary-stat">
                  <strong>
                    {format.dollars(summary.minPrice)} – {format.dollars(summary.maxPrice)}
                  </strong>
                  <span class="muted small">sold range</span>
                </div>
              )}
              {loading && <span class="muted small closed-summary-loading">Updating…</span>}
            </div>
          )}

          {error && <p class="error">Couldn’t load closed lots: {error}</p>}
          {!result && loading && <p class="muted">Loading closed lots…</p>}

          {result && items.length === 0 && !loading && (
            <div class="closed-empty">
              <p class="muted">No closed lots match these filters.</p>
              {nFilters > 0 && (
                <button
                  type="button"
                  class="btn btn-outline"
                  onClick={() => updateFilters({ ...DEFAULT_CLOSED_FILTERS, sort: filters.sort })}
                >
                  Clear all filters
                </button>
              )}
            </div>
          )}

          {items.length > 0 && (
            <>
              <ol class={`closed-list closed-browse-list ${loading ? 'is-loading' : ''}`}>
                {items.map(item => (
                  <ClosedBrowseRow
                    key={item.id}
                    item={item}
                    pickup={pickup}
                    highlightRe={highlightRe}
                    onOpen={() => openModal(item.id)}
                    onBrand={brand =>
                      updateFilters({
                        brands: [brand.trim().replace(/\s+/g, ' ').toLowerCase()],
                      })
                    }
                    onItemType={type => updateFilters({ q: closedTypeQuery(type) })}
                  />
                ))}
              </ol>

              {result && result.totalPages > 1 && (
                <Pagination
                  page={result.page}
                  totalPages={result.totalPages}
                  total={result.summary.total}
                  perPage={result.perPage}
                  onPage={goToPage}
                />
              )}
            </>
          )}
        </main>
      </div>

      {openId != null && (
        <ClosedLotModal
          lotId={openId}
          initial={openSummaryItem}
          pickup={pickup}
          onClose={closeModal}
          onSelectLot={id => openModal(id)}
          onFilterBrand={brand => {
            updateFilters({ brands: [brand.trim().replace(/\s+/g, ' ').toLowerCase()] });
          }}
          onSearchQuery={q => updateFilters({ q })}
          onPrev={onPrev}
          onNext={onNext}
          position={modalPosition}
        />
      )}

      <Toasts />
    </div>
  );
}

function ClosedFacetGroup(props: {
  title: string;
  facets: ClosedFacet[];
  selected: string[];
  onToggle: (value: string) => void;
  searchable?: boolean;
}) {
  const { title, facets, selected, onToggle, searchable } = props;
  const [find, setFind] = useState('');
  const [expanded, setExpanded] = useState(false);
  const INITIAL = 10;
  const q = find.trim().toLowerCase();
  const picked = facets.filter(f => selected.includes(f.value));
  const rest = facets.filter(
    f => !selected.includes(f.value) && (!q || f.label.toLowerCase().includes(q)),
  );
  const shown =
    !searchable || expanded || q ? rest : rest.slice(0, Math.max(0, INITIAL - picked.length));

  return (
    <div class="closed-facet-group">
      <h3>{title}</h3>
      {searchable && facets.length > INITIAL && (
        <input
          class="facet-find"
          type="search"
          placeholder={`Find ${title.toLowerCase()}`}
          aria-label={`Find ${title.toLowerCase()}`}
          value={find}
          onInput={e => setFind(e.currentTarget.value)}
        />
      )}
      {[...picked, ...shown].map(f => (
        <label key={f.value} class={`check ${f.count || selected.includes(f.value) ? '' : 'zero'}`}>
          <input
            type="checkbox"
            checked={selected.includes(f.value)}
            onChange={() => onToggle(f.value)}
          />
          <span>{f.label}</span>
          <span class="count">{format.num(f.count)}</span>
        </label>
      ))}
      {searchable && q && !rest.length && (
        <p class="muted small">
          No {title.toLowerCase()} match “{find.trim()}”.
        </p>
      )}
      {searchable && !q && rest.length > shown.length && (
        <button type="button" class="btn-text" onClick={() => setExpanded(true)}>
          Show {format.num(rest.length - shown.length)} more
        </button>
      )}
      {searchable && !q && expanded && rest.length > INITIAL && (
        <button type="button" class="btn-text" onClick={() => setExpanded(false)}>
          Show fewer
        </button>
      )}
    </div>
  );
}

function ClosedSidebar({
  filters,
  facets,
  onChange,
  onClear,
}: {
  filters: ClosedBrowseFilters;
  facets: ClosedBrowseFacets | null;
  onChange: (patch: Partial<ClosedBrowseFilters>) => void;
  onClear: () => void;
}) {
  return (
    <div class="sidebar-inner">
      <section class="panel">
        <div class="panel-head">
          <h2>Filters</h2>
          <button type="button" class="btn-text" onClick={onClear}>
            Clear
          </button>
        </div>

        <label class="field">
          <span>Closed within</span>
          <select
            value={filters.days}
            onChange={e => {
              const val: ClosedDateRange =
                CLOSED_DATE_RANGES.find(r => r.value === e.currentTarget.value)?.value ?? '';
              onChange({ days: val });
            }}
          >
            {CLOSED_DATE_RANGES.map(r => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </label>

        <div class="field">
          <span>Outcome</span>
          <div class="mine-links" role="group" aria-label="Outcome">
            {SOLD_OPTIONS.map(o => (
              <button
                type="button"
                key={o.value}
                class={`btn-text ${filters.sold === o.value ? 'on' : ''}`}
                aria-pressed={filters.sold === o.value}
                onClick={() => onChange({ sold: o.value })}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>

        <label class="check">
          <input
            type="checkbox"
            checked={filters.includeUnconfirmed}
            onChange={() => onChange({ includeUnconfirmed: !filters.includeUnconfirmed })}
          />
          <span>Include removed / unconfirmed</span>
        </label>

        <div class="closed-facet-group">
          <h3>Price &amp; retail</h3>
          <div class="field-row">
            <NumberInput
              label="Min price"
              value={filters.priceMin}
              parse={parseNum}
              type="text"
              inputMode="decimal"
              placeholder="$"
              onChange={priceMin => onChange({ priceMin })}
            />
            <NumberInput
              label="Max price"
              value={filters.priceMax}
              parse={parseNum}
              type="text"
              inputMode="decimal"
              placeholder="$"
              onChange={priceMax => onChange({ priceMax })}
            />
          </div>
          <div class="field-row">
            <NumberInput
              label="Min retail"
              value={filters.retailMin}
              parse={parseNum}
              type="text"
              inputMode="decimal"
              placeholder="$"
              onChange={retailMin => onChange({ retailMin })}
            />
            <NumberInput
              label="Max % retail"
              value={filters.retailPctMax}
              parse={parsePct}
              type="text"
              inputMode="decimal"
              placeholder="%"
              onChange={retailPctMax => onChange({ retailPctMax })}
            />
          </div>
          <NumberInput
            label="Min bids"
            value={filters.minBids}
            parse={parseNonNegInt}
            type="text"
            inputMode="numeric"
            placeholder="0"
            onChange={minBids => onChange({ minBids })}
          />
        </div>

        {facets && facets.locations.length > 0 && (
          <ClosedFacetGroup
            title="Location"
            facets={facets.locations}
            selected={filters.locations}
            onToggle={v => onChange({ locations: toggleInList(filters.locations, v) })}
          />
        )}

        {facets && facets.conditions.length > 0 && (
          <ClosedFacetGroup
            title="Condition"
            facets={facets.conditions}
            selected={filters.conditions}
            onToggle={v => onChange({ conditions: toggleInList(filters.conditions, v) })}
          />
        )}

        {facets && facets.categories.length > 0 && (
          <ClosedFacetGroup
            title="Category"
            facets={facets.categories}
            selected={filters.categories}
            onToggle={v => onChange({ categories: toggleInList(filters.categories, v) })}
          />
        )}

        {facets && facets.brands.length > 0 && (
          <ClosedFacetGroup
            title="Brand"
            facets={facets.brands}
            selected={filters.brands}
            onToggle={v => onChange({ brands: toggleInList(filters.brands, v) })}
            searchable
          />
        )}
      </section>
    </div>
  );
}

function ActiveFilterBar({
  filters,
  facets,
  onChange,
  onClear,
}: {
  filters: ClosedBrowseFilters;
  facets: ClosedBrowseFacets | null;
  onChange: (patch: Partial<ClosedBrowseFilters>) => void;
  onClear: () => void;
}) {
  const chips: { key: string; label: string; remove: () => void }[] = [];
  if (filters.q.trim()) {
    chips.push({
      key: 'q',
      label: `Search: “${filters.q.trim()}”${filters.searchDescriptions ? ' (+desc)' : ''}`,
      remove: () => onChange({ q: '' }),
    });
  }
  if (filters.days) {
    const label = CLOSED_DATE_RANGES.find(r => r.value === filters.days)?.label ?? filters.days;
    chips.push({ key: 'days', label, remove: () => onChange({ days: '' }) });
  }
  if (filters.sold !== 'all') {
    chips.push({
      key: 'sold',
      label: filters.sold === 'sold' ? 'Sold only' : 'Unsold only',
      remove: () => onChange({ sold: 'all' }),
    });
  }
  if (filters.includeUnconfirmed) {
    chips.push({
      key: 'includeUnconfirmed',
      label: 'Including removed / unconfirmed',
      remove: () => onChange({ includeUnconfirmed: false }),
    });
  }
  if (filters.priceMin != null) {
    chips.push({
      key: 'priceMin',
      label: `Min ${format.dollars(filters.priceMin)}`,
      remove: () => onChange({ priceMin: null }),
    });
  }
  if (filters.priceMax != null) {
    chips.push({
      key: 'priceMax',
      label: `Max ${format.dollars(filters.priceMax)}`,
      remove: () => onChange({ priceMax: null }),
    });
  }
  if (filters.retailMin != null) {
    chips.push({
      key: 'retailMin',
      label: `Retail ≥ ${format.dollars(filters.retailMin)}`,
      remove: () => onChange({ retailMin: null }),
    });
  }
  if (filters.retailPctMax != null) {
    chips.push({
      key: 'retailPctMax',
      label: `≤ ${filters.retailPctMax}% of retail`,
      remove: () => onChange({ retailPctMax: null }),
    });
  }
  if (filters.minBids != null) {
    chips.push({
      key: 'minBids',
      label: `≥ ${format.plural(filters.minBids, 'bid')}`,
      remove: () => onChange({ minBids: null }),
    });
  }
  for (const v of filters.locations) {
    chips.push({
      key: `loc:${v}`,
      label: v,
      remove: () => onChange({ locations: filters.locations.filter(x => x !== v) }),
    });
  }
  for (const v of filters.conditions) {
    chips.push({
      key: `cond:${v}`,
      label: v,
      remove: () => onChange({ conditions: filters.conditions.filter(x => x !== v) }),
    });
  }
  for (const v of filters.categories) {
    const label = facets?.categories.find(f => f.value === v)?.label ?? v;
    chips.push({
      key: `cat:${v}`,
      label,
      remove: () => onChange({ categories: filters.categories.filter(x => x !== v) }),
    });
  }
  for (const v of filters.brands) {
    const label = facets?.brands.find(f => f.value === v)?.label ?? v;
    chips.push({
      key: `brand:${v}`,
      label: `Brand: ${label}`,
      remove: () => onChange({ brands: filters.brands.filter(x => x !== v) }),
    });
  }
  if (!chips.length) {
    return null;
  }
  return (
    <div class="refinements" aria-label="Active filters">
      <div class="chips">
        {chips.map(c => (
          <button
            key={c.key}
            type="button"
            class="chip"
            onClick={c.remove}
            title={`Remove ${c.label}`}
          >
            <span>{c.label}</span>
            <Icon name="close" size={14} />
          </button>
        ))}
        {chips.length > 1 && (
          <button type="button" class="btn-text small" onClick={onClear}>
            Clear all
          </button>
        )}
      </div>
    </div>
  );
}

function ClosedThumb({
  item,
  href,
  onClick,
}: {
  item: ClosedBrowseItem;
  href: string;
  onClick: (e: MouseEvent) => void;
}) {
  const path = closedThumbPath(item);
  const [failed, setFailed] = useState(false);
  return (
    <a
      class="closed-img closed-browse-img"
      href={href}
      onClick={onClick}
      tabIndex={-1}
      aria-hidden="true"
    >
      {path && !failed ? (
        <img
          src={`${CDN}/${path}`}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <span class="noimg" />
      )}
    </a>
  );
}

function ClosedBrowseRow(props: {
  item: ClosedBrowseItem;
  pickup: string;
  highlightRe: RegExp | null;
  onOpen: () => void;
  onBrand: (brand: string) => void;
  onItemType: (type: string) => void;
}) {
  const { item, pickup, highlightRe, onOpen, onBrand, onItemType } = props;
  const now = Date.now();
  const badge = closedItemBadge(item, now);
  const fee = closedItemTransferFee(item.location, pickup);
  const lotFee = item.lotFee ?? DEFAULT_LOT_FEE;
  const pct = closedRetailPct(item.price, item.retail);
  const href = item.auctionPeriod ? lotHref(item.auctionPeriod, item.id) : `#lot-${item.id}`;
  const click = openHandler(onOpen);
  const dateLabel = badge === 'removed' ? 'Scheduled' : 'Closed';
  const showEstimatedTotal = item.price != null && item.sold && badge !== 'removed';

  return (
    <li class={`closed-row closed-browse-row ${badge ? `closed-row-${badge}` : ''}`}>
      <div class="closed-browse-main">
        <ClosedThumb item={item} href={href} onClick={click} />
        <div class="closed-what">
          <div class="closed-browse-title-line">
            <a class="closed-title" href={href} onClick={click}>
              <MarkTerms text={item.title} regex={highlightRe} />
            </a>
            {badge === 'removed' && (
              <span
                class="pill closed-pill-removed"
                title="Removed from the site before a final closing result was confirmed"
              >
                Removed
              </span>
            )}
            {badge === 'pending' && (
              <span
                class="pill closed-pill-pending"
                title="Final closing result hasn’t been confirmed yet"
              >
                Pending
              </span>
            )}
            {!badge && !item.sold && <span class="pill closed-pill-unsold">Unsold</span>}
          </div>
          <div class="closed-browse-meta muted small">
            {item.brand && (
              <>
                <button
                  type="button"
                  class="link-button"
                  title={`Filter by brand: ${item.brand}`}
                  onClick={() => onBrand(item.brand!)}
                >
                  <MarkTerms text={item.brand} regex={highlightRe} />
                </button>
                {item.model && (
                  <>
                    {' '}
                    <span class="closed-model">
                      <MarkTerms text={item.model} regex={highlightRe} />
                    </span>
                  </>
                )}
                {' · '}
              </>
            )}
            {item.itemType && (
              <>
                <button
                  type="button"
                  class="link-button"
                  title={`Filter closed lots by type “${item.itemType}”`}
                  onClick={() => onItemType(item.itemType!)}
                >
                  <MarkTerms text={item.itemType} regex={highlightRe} />
                </button>
                {' · '}
              </>
            )}
            {item.condition && <>{item.condition} · </>}
            {item.location && <>{item.location} · </>}
            {(item.categoryLabel || item.category) && <>{item.categoryLabel || item.category} · </>}
            {item.quantity != null && item.quantity > 1 && <>Qty {format.num(item.quantity)} · </>}
            {item.endsAt != null && (
              <span title={format.dateTime(item.endsAt)}>
                {dateLabel} {formatClosedDate(item.endsAt)}
              </span>
            )}
          </div>
        </div>
        <div class="closed-price">
          <span class="price">
            {item.price != null ? format.dollars(item.price) : '—'}
            {item.price != null && badge && (
              <span
                class="muted small"
                title={
                  badge === 'removed'
                    ? 'Last bid seen before the lot was removed (not a confirmed sale)'
                    : 'Last price seen before closing (awaiting confirmation)'
                }
              >
                {' '}
                last seen
              </span>
            )}
          </span>
          {showEstimatedTotal && (
            <span class="muted small" title={costBreakdown(item.price!, fee, lotFee)}>
              ≈ {format.money(totalCost(item.price!, fee, lotFee))}
            </span>
          )}
          <span class="muted small">
            {item.bidCount != null && format.plural(item.bidCount, 'bid')}
            {item.retail != null && item.retail > 0 && (
              <>
                {item.bidCount != null && ' · '}
                {format.dollars(item.retail)} retail
                {pct != null && ` (${Math.round(pct * 100)}%)`}
              </>
            )}
          </span>
        </div>
      </div>
    </li>
  );
}

function Pagination(props: {
  page: number;
  totalPages: number;
  total: number;
  perPage: number;
  onPage: (page: number) => void;
}) {
  const { page, totalPages, total, perPage, onPage } = props;
  const start = (page - 1) * perPage + 1;
  const end = Math.min(total, page * perPage);
  return (
    <nav class="closed-pagination" aria-label="Pagination">
      <button
        type="button"
        class="btn btn-outline btn-small"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        <Icon name="chevronLeft" size={16} /> Previous
      </button>
      <span class="muted small">
        Showing {format.num(start)}–{format.num(end)} of {format.num(total)} · Page{' '}
        {format.num(page)} of {format.num(totalPages)}
      </span>
      <button
        type="button"
        class="btn btn-outline btn-small"
        disabled={page >= totalPages}
        onClick={() => onPage(page + 1)}
      >
        Next <Icon name="chevronRight" size={16} />
      </button>
    </nav>
  );
}

const focusContent = (el: HTMLDivElement | null) => el?.focus({ preventScroll: true });

function ClosedLotModal(props: {
  lotId: number;
  initial: ClosedBrowseItem | null;
  pickup: string;
  onClose: () => void;
  onSelectLot: (id: number) => void;
  onFilterBrand: (brand: string) => void;
  onSearchQuery: (q: string) => void;
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  position?: { index: number; total: number } | undefined;
}) {
  return (
    <Dialog onClose={props.onClose} aria-labelledby="closed-lot-title">
      <ClosedLotModalContent key={props.lotId} {...props} />
    </Dialog>
  );
}

function ClosedLotModalContent({
  lotId,
  initial,
  pickup,
  onClose,
  onSelectLot,
  onFilterBrand,
  onSearchQuery,
  onPrev,
  onNext,
  position,
}: {
  lotId: number;
  initial: ClosedBrowseItem | null;
  pickup: string;
  onClose: () => void;
  onSelectLot: (id: number) => void;
  onFilterBrand: (brand: string) => void;
  onSearchQuery: (q: string) => void;
  onPrev?: (() => void) | undefined;
  onNext?: (() => void) | undefined;
  position?: { index: number; total: number } | undefined;
}) {
  const [reply, setReply] = useState<ClosedLotDetailReply | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [siteDetail, setSiteDetail] = useState<LotDetail | null>(null);
  const [imgIdx, setImgIdx] = useState(0);
  const [fallbackImgFailed, setFallbackImgFailed] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    setReply(null);
    setLoadError(null);
    setSiteDetail(null);
    setImgIdx(0);
    setFallbackImgFailed(false);
    fetchClosedLotDetail(lotId, ac.signal).then(
      data => {
        if (!ac.signal.aborted) {
          setReply(data);
        }
      },
      e => {
        if (!ac.signal.aborted) {
          setLoadError(errorMessage(e) || String(e));
        }
      },
    );
    return () => ac.abort();
  }, [lotId]);

  const lot = reply?.lot ?? initial;
  const auctionPeriod = lot?.auctionPeriod ?? null;

  // Opportunistically fetch images & bid history from the site if still hosted.
  useEffect(() => {
    if (!auctionPeriod) {
      return;
    }
    const ac = new AbortController();
    fetchLotDetail(auctionPeriod, lotId, ac.signal).then(
      d => {
        if (!ac.signal.aborted) {
          setSiteDetail(d);
        }
      },
      () => {
        // Older closed lots routinely 404 on the site; saved DB details remain shown.
      },
    );
    return () => ac.abort();
  }, [lotId, auctionPeriod]);

  const images = siteDetail?.images ?? [];
  const fallbackLarge = lot && !fallbackImgFailed ? closedLargeImagePath(lot) : null;
  const hasGallery = images.length > 0 || fallbackLarge !== null;
  const img = images[Math.min(imgIdx, Math.max(0, images.length - 1))];
  const step = (delta: number) =>
    setImgIdx(i => (i + delta + images.length) % Math.max(images.length, 1));

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented) {
      return;
    }
    if (
      e.target instanceof HTMLElement &&
      e.target.closest('input, textarea, select, [contenteditable]')
    ) {
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (e.shiftKey && images.length > 1) {
        step(-1);
      } else {
        onPrev?.();
      }
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (e.shiftKey && images.length > 1) {
        step(1);
      } else {
        onNext?.();
      }
    } else if (e.key === 'j' && onNext) {
      e.preventDefault();
      onNext();
    } else if (e.key === 'k' && onPrev) {
      e.preventDefault();
      onPrev();
    } else if (e.key === 'o' && lot?.auctionPeriod) {
      e.preventDefault();
      window.open(lotHref(lot.auctionPeriod, lot.id), '_blank', 'noopener');
    }
  };

  const now = Date.now();
  const badge = lot ? closedItemBadge(lot, now) : null;
  const fee = lot ? closedItemTransferFee(lot.location, pickup) : 0;
  const lotFee = lot?.lotFee ?? DEFAULT_LOT_FEE;
  const pct = lot ? closedRetailPct(lot.price, lot.retail) : null;
  const description = lot?.description ? cleanDescription(lot.description) : '';
  const hasNav = Boolean(onPrev || onNext || position);
  const google = lot && (lot.brand || lot.model) ? googleSearchUrl(lot.brand, lot.model) : null;
  let priceLabel = 'Unsold';
  if (badge === 'removed') {
    priceLabel = 'Last seen before removal';
  } else if (badge === 'pending') {
    priceLabel = 'Last seen (unconfirmed)';
  } else if (lot?.sold) {
    priceLabel = 'Final price';
  }

  return (
    <div class="modal" tabIndex={-1} ref={focusContent} onKeyDown={onKeyDown}>
      <div class="modal-bar">
        {hasNav && (
          <div class="modal-nav" role="group" aria-label="Browse closed lots">
            <button
              type="button"
              class="icon-btn"
              aria-label="Previous lot"
              title="Previous lot (←)"
              disabled={!onPrev}
              onClick={onPrev}
            >
              <Icon name="chevronLeft" size={22} />
            </button>
            {position && (
              <span class="modal-pos muted small">
                {format.num(position.index + 1)} / {format.num(position.total)}
              </span>
            )}
            <button
              type="button"
              class="icon-btn"
              aria-label="Next lot"
              title="Next lot (→)"
              disabled={!onNext}
              onClick={onNext}
            >
              <Icon name="chevronRight" size={22} />
            </button>
          </div>
        )}
        <button type="button" class="icon-btn modal-close" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={22} />
        </button>
      </div>

      {loadError && !lot && (
        <div class="closed-modal-single">
          <p class="error">
            Couldn’t load closed lot #{lotId}: {loadError}
          </p>
        </div>
      )}
      {!lot && !loadError && (
        <div class="closed-modal-single">
          <p class="muted">Loading closed lot…</p>
        </div>
      )}

      {lot && (
        <div class={hasGallery ? 'modal-grid' : 'closed-modal-single'}>
          {hasGallery && (
            <div class="gallery">
              <div class="gallery-main">
                {img && <img src={`${CDN}/${img.image_large}`} alt="" />}
                {!img && fallbackLarge && (
                  <img
                    src={`${CDN}/${fallbackLarge}`}
                    alt=""
                    onError={() => setFallbackImgFailed(true)}
                  />
                )}
                {images.length > 1 && (
                  <>
                    <button
                      type="button"
                      class="icon-btn gal-prev"
                      aria-label="Previous image"
                      title="Previous image (Shift+←)"
                      onClick={() => step(-1)}
                    >
                      <Icon name="chevronLeft" size={24} />
                    </button>
                    <button
                      type="button"
                      class="icon-btn gal-next"
                      aria-label="Next image"
                      title="Next image (Shift+→)"
                      onClick={() => step(1)}
                    >
                      <Icon name="chevronRight" size={24} />
                    </button>
                  </>
                )}
              </div>
              {images.length > 1 && (
                <div class="thumbs">
                  {images.map((im, i) => (
                    <button
                      key={im.position}
                      type="button"
                      class={i === imgIdx ? 'on' : ''}
                      aria-label={`Image ${i + 1}`}
                      onClick={() => setImgIdx(i)}
                    >
                      <img src={`${CDN}/${im.image_thumb}`} alt="" loading="lazy" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div class="modal-info">
            <h2 id="closed-lot-title">{lot.title}</h2>
            {badge === 'removed' && (
              <p class="notice closed-notice-removed">
                Removed from Triangle Liquidators before a final closing result was recorded. The
                price shown is the last bid seen before it disappeared.
              </p>
            )}
            {badge === 'pending' && (
              <p class="notice">
                Final closing result hasn’t been confirmed from Triangle Liquidators yet.
              </p>
            )}
            {(lot.brand || lot.model) && (
              <dl class="brand-model">
                {lot.brand && (
                  <div>
                    <dt>Brand</dt>
                    <dd>
                      <button
                        type="button"
                        class="link-button"
                        onClick={() => onFilterBrand(lot.brand!)}
                      >
                        {lot.brand}
                      </button>
                      {!lot.model && google && (
                        <>
                          {' '}
                          <a
                            href={google.href}
                            target="_blank"
                            rel="noopener"
                            title={`Search Google for “${google.query}”`}
                            aria-label={`Search Google for “${google.query}”`}
                          >
                            <Icon name="google" size={14} />
                          </a>
                        </>
                      )}
                    </dd>
                  </div>
                )}
                {lot.model && (
                  <div>
                    <dt>Model</dt>
                    <dd>
                      <button
                        type="button"
                        class="link-button"
                        onClick={() =>
                          onSearchQuery([lot.brand, lot.model].filter(Boolean).join(' '))
                        }
                      >
                        {lot.model}
                      </button>{' '}
                      {google && (
                        <a
                          href={google.href}
                          target="_blank"
                          rel="noopener"
                          title={`Search Google for “${google.query}”`}
                          aria-label={`Search Google for “${google.query}”`}
                        >
                          <Icon name="google" size={14} />
                        </a>
                      )}
                    </dd>
                  </div>
                )}
              </dl>
            )}

            <div class="card-meta">
              {lot.location && <span>{lot.location}</span>}
              {lot.condition && <span>{lot.condition}</span>}
              {(lot.categoryLabel || lot.category) && (
                <span>{lot.categoryLabel || lot.category}</span>
              )}
              <span>ID #{lot.id}</span>
              {lot.quantity != null && <span>Qty {format.num(lot.quantity)}</span>}
              {lot.itemType && (
                <span>
                  <button
                    type="button"
                    class="link-button"
                    onClick={() => onSearchQuery(closedTypeQuery(lot.itemType!))}
                  >
                    {lot.itemType}
                  </button>
                </span>
              )}
            </div>

            <div class="modal-price">
              <div>
                <div class="price big">{lot.price != null ? format.dollars(lot.price) : '—'}</div>
                <div class="muted small">
                  {priceLabel}
                  {lot.bidCount != null && ` · ${format.plural(lot.bidCount, 'bid')}`}
                </div>
              </div>
              {lot.price != null && lot.sold && badge !== 'removed' && (
                <div>
                  <div class="total big" title={costBreakdown(lot.price, fee, lotFee)}>
                    ≈ {format.money(totalCost(lot.price, fee, lotFee))}
                  </div>
                  <div class="muted small">Estimated total</div>
                </div>
              )}
              {lot.endsAt != null && (
                <div>
                  <div class="big">{formatClosedDate(lot.endsAt)}</div>
                  <div class="muted small">
                    {badge === 'removed' ? 'Scheduled · ' : ''}
                    {format.dateTime(lot.endsAt)}
                  </div>
                </div>
              )}
            </div>

            <div class="row-gap">
              {lot.retail != null && lot.retail > 0 && (
                <span class="muted small">
                  Retail {format.dollars(lot.retail)}
                  {pct != null && ` (${Math.round(pct * 100)}%)`}
                </span>
              )}
              {lot.auctionPeriod && (
                <a
                  class="btn btn-text"
                  href={lotHref(lot.auctionPeriod, lot.id)}
                  target="_blank"
                  rel="noopener"
                  title="Open on Triangle Liquidators (o)"
                >
                  Open on Triangle Liquidators <Icon name="open" size={16} />
                </a>
              )}
            </div>

            {description && <div class="description">{description}</div>}

            {reply && reply.openMatches.length > 0 && (
              <div>
                <h3>Open listings right now ({format.num(reply.openMatches.length)})</h3>
                <ol class="dupes">
                  {reply.openMatches.map(m => (
                    <li key={m.id} class="closed-open-match">
                      <a href={`/?lot=${m.id}`} class="closed-open-match-link">
                        {m.thumb ? (
                          <img src={`${CDN}/${m.thumb}`} alt="" loading="lazy" />
                        ) : (
                          <span class="noimg" />
                        )}
                        <span class="closed-open-match-info">
                          <strong>{m.title}</strong>
                          <span class="muted small">
                            {m.condition} · {m.location} · {format.plural(m.bidCount, 'bid')} · ends{' '}
                            {format.shortTime(m.endsAt)}
                          </span>
                        </span>
                        <span class="price">{format.dollars(m.price)}</span>
                      </a>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {reply && reply.otherCloses.length > 0 && (
              <div>
                <h3>Other closed sales of this item ({format.num(reply.otherCloses.length)})</h3>
                <ol class="closed-other-list">
                  {reply.otherCloses.map(c => {
                    const otherBadge = closedItemBadge(c, now);
                    let otherPrice = 'Unsold';
                    if (otherBadge === 'removed') {
                      otherPrice =
                        c.price != null ? `${format.dollars(c.price)} (removed)` : 'Removed';
                    } else if (c.sold && c.price != null) {
                      otherPrice = format.dollars(c.price);
                    }
                    return (
                      <li key={c.id} class="closed-other-item">
                        <button type="button" class="link-button" onClick={() => onSelectLot(c.id)}>
                          {c.endsAt != null ? formatClosedDate(c.endsAt) : `#${c.id}`}
                        </button>
                        <span class="muted small">
                          {c.condition ?? ''}
                          {c.location ? ` · ${c.location}` : ''}
                        </span>
                        <span class={otherBadge === 'removed' ? 'muted small' : 'price'}>
                          {otherPrice}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}

            {siteDetail && siteDetail.bid_history.length > 0 && (
              <div>
                <h3>Bid history</h3>
                <ol class="bids">
                  {siteDetail.bid_history.map((b, i) => (
                    <li key={`${b.bidder_label}:${b.amount}:${i}`} class={b.is_you ? 'you' : ''}>
                      <span>{b.is_you ? 'You' : b.bidder_label}</span>
                      <span>{format.dollars(b.amount)}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
