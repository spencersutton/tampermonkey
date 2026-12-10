import { useEffect, useMemo, useRef, useState } from 'preact/hooks';

import type { ClosedBrowseFacets, ClosedBrowseResult, ClosedSort } from '../../shared/closed';
import { KEYS } from '../../shared/keys';
import { ms } from '../../shared/time';
import {
  activeClosedFilterCount,
  CLOSED_BROWSE_PATH,
  CLOSED_SORTS,
  closedFiltersToParams,
  closedNavFromUrl,
  closedSearchTerms,
  closedTypeQuery,
  DEFAULT_CLOSED_FILTERS,
  type ClosedBrowseFilters,
  type ClosedBrowseNav,
} from '../logic/closedBrowse';
import { errorMessage } from '../logic/util';
import { fetchClosedBrowse } from '../server/api';
import { getSetting } from '../server/settings';
import { ActiveFilterBar } from './ClosedBrowse/ActiveFilterBar';
import { ClosedLotModal } from './ClosedBrowse/ClosedLotModal';
import { ClosedBrowseRow, ClosedSummary, Pagination } from './ClosedBrowse/Results';
import { ClosedSidebar } from './ClosedBrowse/Sidebar';
import { buildHighlightRegex } from './ClosedBrowse/text';
import { useClosedHistory } from './ClosedBrowse/useClosedHistory';
import { Icon } from './icons';
import { Toasts } from './Toasts';

const SEARCH_DEBOUNCE = Duration.from({ milliseconds: 220 });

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
  const lastFilterKeyRef = useRef<string>('');
  const navRef = useRef(nav);
  navRef.current = nav;

  const pickup = getSetting(KEYS.accountPickup)?.name || 'Raleigh';
  const { filters, page, openId } = nav;

  const { record: syncHistory, closeLot } = useClosedHistory(navRef, parsed => {
    clearTimeout(searchTimerRef.current);
    setNav(parsed);
    setSearchDraft(parsed.filters.q);
  });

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

  const closeModal = () =>
    closeLot(() => {
      const next: ClosedBrowseNav = { ...navRef.current, openId: null };
      setNav(next);
      syncHistory(next, 'other');
    });

  const filterBrand = (brand: string) =>
    updateFilters({ brands: [brand.trim().replace(/\s+/g, ' ').toLowerCase()] });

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

  useEffect(() => () => clearTimeout(searchTimerRef.current), []);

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

          {summary && <ClosedSummary summary={summary} loading={loading} />}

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
                    onBrand={filterBrand}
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
          onFilterBrand={filterBrand}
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
