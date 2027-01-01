// oxlint-disable typescript/no-unsafe-type-assertion
import { batch } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

import * as format from '../../shared/format';
import { KEYS } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import { ms } from '../../shared/time';
import { closingSoonLots, isLeading, overRetail, quickBidAmount, shortTitle } from '../logic/bid';
import { reconcileClosingRows, removeFadedRows, type DisplayRow } from '../logic/closingRows';
import { firstSeenAfter } from '../logic/predicates';
import type { Row } from '../logic/rows';
import { sameFilters, savedFilters, suggestName, type SavedSearch } from '../logic/savedSearches';
import { ago, countdown } from '../logic/util';
import {
  activeFilterCount,
  newWindowSince,
  normalizeView,
  SORTS,
  type ViewState,
} from '../logic/viewState';
import { isAuthenticated } from '../server/auth';
import {
  error,
  fetchedAt,
  liveState,
  loaded,
  lots,
  progress,
  rev,
  type LiveState,
} from '../server/catalog';
import { clock, EVERY_30_SECONDS } from '../server/reactive';
import { getSetting, setSetting } from '../server/settings';
import { nextPullAt, pullCatalog } from '../server/source';
import { AppDialogs } from './AppDialogs';
import { LoginLink } from './Auth';
import { ClosedLots } from './ClosedLots';
import { Icon } from './icons';
import { LotCard } from './LotCard';
import { LotGroupCard } from './LotGroupCard';
import { StandingBadge, TimeLeft } from './LotInfo';
import { Refinements } from './Refinements';
import { SearchBox } from './SearchBox';
import { Sidebar } from './Sidebar';
import {
  closed,
  filteredOnly,
  filteredRuleId,
  goHome,
  gridEntries,
  includeExcluded,
  openFiltered,
  modalActions,
  sidebarFacets,
  gridView,
  highlight,
  openLot,
  page,
  pickupName,
  searchStats,
  setView,
  shownEntries,
  shownRows,
  sidebarOpen,
  storedView,
  toggleIncludeExcluded,
  totalNew,
  resetSearch,
} from './state';
import { Toasts } from './Toasts';
import { observeEnd } from './viewport';

/** The whole /tlx page: sidebar, toolbar, infinitely scrolling lot grid, and the lot / bid popups. */
export function App() {
  const gridTop = useRef<HTMLDivElement>(null);
  const authed = isAuthenticated();
  const curClosed = closed.value;

  return (
    <div class="app">
      <AppHeader />
      <div class="layout">
        <AppSidebar gridTop={gridTop} authed={authed} />
        <main class="main">
          <StatusBar />
          {authed && <ClosingSoonTray />}
          {!authed && (
            <p class="notice">
              Not logged in: your bids, standings and watchlist aren’t shown.{' '}
              <LoginLink>Log in</LoginLink> to see them and bid.
            </p>
          )}
          {curClosed && <ClosedLots section={curClosed} />}
          <CatalogResults gridTop={gridTop} />
        </main>
      </div>
      <AppDialogs />
      <Toasts />
    </div>
  );
}

const activeSavedSearch = (view: ViewState, filtered: boolean) =>
  filtered ? null : (getSetting(KEYS.savedSearches).find(s => sameFilters(view, s.view)) ?? null);

function AppSidebar({
  gridTop,
  authed,
}: {
  gridTop: { current: HTMLDivElement | null };
  authed: boolean;
}) {
  const saved = getSetting(KEYS.savedSearches);
  const view = storedView.value;
  const facets = sidebarFacets.value;
  const savedStats = searchStats.value;
  const curFiltered = filteredOnly.value;
  const activeSaved = activeSavedSearch(view, curFiltered);

  const updateSaved = (fn: (list: SavedSearch[]) => SavedSearch[]) =>
    setSetting(KEYS.savedSearches, fn(getSetting(KEYS.savedSearches)));
  const savedProps = {
    searches: saved,
    stats: savedStats,
    activeId: activeSaved?.id ?? null,
    canSave: !curFiltered && activeFilterCount({ ...view, newSince: null }) > 0 && !activeSaved,
    suggestedName: suggestName(view, facets),
    onSave: (name: string) => {
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      updateSaved(l => {
        if (l.some(x => sameFilters(view, x.view))) {
          return l;
        }
        return [...l, { id, name, view: savedFilters(view), lastViewedAt: Date.now() }];
      });
    },
    onOpen: (s: SavedSearch, newOnly: boolean) => {
      batch(() => {
        setSetting(KEYS.view, {
          ...normalizeView(s.view),
          newSince: newOnly ? s.lastViewedAt : null,
        });
        page.value = 1;
        closed.value = null;
        filteredOnly.value = false;
        filteredRuleId.value = null;
        includeExcluded.value = false;
        highlight.value = { id: s.id, since: s.lastViewedAt };
        updateSaved(l => l.map(x => (x.id === s.id ? { ...x, lastViewedAt: Date.now() } : x)));
        sidebarOpen.value = false;
      });
      resetSearch(s.view.search);
      gridTop.current?.scrollIntoView({ block: 'start' });
    },
    onDelete: (id: string) => updateSaved(l => l.filter(x => x.id !== id)),
    onRename: (id: string, name: string) =>
      updateSaved(l => l.map(x => (x.id === id ? { ...x, name } : x))),
  };

  return (
    <aside class={`sidebar ${sidebarOpen.value ? 'open' : ''}`}>
      <Sidebar
        view={view}
        facets={facets}
        matchedTotal={gridView.value.matchedTotal}
        pickup={pickupName.value}
        authed={authed}
        saved={savedProps}
      />
    </aside>
  );
}

function AppHeader() {
  const view = storedView.value;
  const nFilters = activeFilterCount(view);
  return (
    <header class="topbar">
      <a
        class="brand"
        href="/"
        title="TL Catalog home"
        onClick={e => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
            return;
          }
          e.preventDefault();
          goHome();
        }}
      >
        TL <span>Catalog</span>
      </a>
      <nav class="topbar-nav" aria-label="Pages">
        <a class="topbar-link on" href="/" aria-current="page">
          Open
        </a>
        <a class="topbar-link" href="/closed">
          Closed
        </a>
        <a class="topbar-link" href="/brands">
          Brands
        </a>
        <a class="topbar-link" href="/filters">
          Filters
        </a>
      </nav>
      <SearchBox />
      <select
        class="sort"
        aria-label="Sort"
        value={view.sort}
        onChange={e => setView({ sort: e.currentTarget.value as ViewState['sort'] })}
      >
        {Object.entries(SORTS).map(([k, { label }]) => (
          <option value={k}>{label}</option>
        ))}
      </select>
      <button
        type="button"
        class="btn btn-outline filters-toggle"
        onClick={() => (sidebarOpen.value = !sidebarOpen.value)}
        aria-expanded={sidebarOpen.value}
      >
        <Icon name="filter" /> Filters{nFilters ? ` (${nFilters})` : ''}
        {totalNew.value > 0 && <span class="pill pill-new">{format.num(totalNew.value)} new</span>}
      </button>
    </header>
  );
}

const ROW_FADE = Duration.from({ milliseconds: 350 });

function measureColumns(el: HTMLElement | null): number {
  if (!el || typeof getComputedStyle !== 'function') {
    return 1;
  }
  const tracks = getComputedStyle(el).gridTemplateColumns.trim();
  if (!tracks || tracks === 'none') {
    return 1;
  }
  return Math.max(1, tracks.split(/\s+/).length);
}

/** Keep the viewport steady if a fading row being removed is entirely above the screen. */
function anchorAboveViewportRemoval(
  grid: HTMLElement | null,
  fadedIds: ReadonlySet<number>,
  remove: () => void,
) {
  if (!grid || typeof window === 'undefined' || window.scrollY <= 0) {
    remove();
    return;
  }
  const cards = [...grid.querySelectorAll<HTMLElement>('article[data-lot]')];
  let hasFaded = false;
  let allFadedAbove = true;
  let anchor: HTMLElement | null = null;
  for (const card of cards) {
    const id = Number(card.dataset['lot']);
    const rect = card.getBoundingClientRect();
    if (fadedIds.has(id)) {
      hasFaded = true;
      if (rect.bottom > 0) {
        allFadedAbove = false;
      }
    } else if (!anchor && rect.bottom > 0) {
      anchor = card;
    }
  }
  const anchorTop = hasFaded && allFadedAbove && anchor ? anchor.getBoundingClientRect().top : null;
  remove();
  if (anchorTop == null || !anchor) {
    return;
  }
  requestAnimationFrame(() => {
    if (anchor.isConnected) {
      window.scrollBy(0, anchor.getBoundingClientRect().top - anchorTop);
    }
  });
}

interface GridResetContext {
  view: ViewState;
  filteredOnly: boolean;
  filteredRuleId: string | null;
  includeExcluded: boolean;
  closed: string | null;
  loaded: boolean;
  grouped: boolean;
}

const sameResetContext = (a: GridResetContext, b: GridResetContext) =>
  a.view === b.view &&
  a.filteredOnly === b.filteredOnly &&
  a.filteredRuleId === b.filteredRuleId &&
  a.includeExcluded === b.includeExcluded &&
  a.closed === b.closed &&
  a.loaded === b.loaded &&
  a.grouped === b.grouped;

function useClosingGridRows(
  gridRef: { current: HTMLDivElement | null },
  liveRows: readonly Row[],
  now: number,
  hasMore: boolean,
  resetContext: GridResetContext,
): readonly DisplayRow[] {
  const [columns, setColumns] = useState(1);
  const [, setFadeTick] = useState(0);
  const itemsRef = useRef<DisplayRow[]>([]);
  const contextRef = useRef<GridResetContext | null>(null);
  const pendingFadesRef = useRef<number[][]>([]);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const clearTimers = () => {
    for (const timer of timersRef.current) {
      clearTimeout(timer);
    }
    timersRef.current.clear();
    pendingFadesRef.current = [];
  };

  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el || resetContext.closed != null) {
      return;
    }
    const update = () => {
      const next = measureColumns(el);
      setColumns(cur => (cur === next ? cur : next));
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [gridRef, resetContext.closed]);

  useEffect(() => clearTimers, []);

  if (!contextRef.current || !sameResetContext(contextRef.current, resetContext)) {
    contextRef.current = resetContext;
    clearTimers();
    itemsRef.current = [];
  }

  const { items, newlyFading } = reconcileClosingRows(
    itemsRef.current,
    liveRows,
    lots.value,
    now,
    columns,
    hasMore,
  );
  itemsRef.current = items;
  if (newlyFading.length > 0) {
    pendingFadesRef.current.push(newlyFading);
  }

  useEffect(() => {
    if (pendingFadesRef.current.length === 0) {
      return;
    }
    const batches = pendingFadesRef.current;
    pendingFadesRef.current = [];
    for (const ids of batches) {
      const fadedSet = new Set(ids);
      const timer = setTimeout(() => {
        timersRef.current.delete(timer);
        anchorAboveViewportRemoval(gridRef.current, fadedSet, () => {
          itemsRef.current = removeFadedRows(itemsRef.current, fadedSet);
          setFadeTick(t => t + 1);
        });
      }, ms(ROW_FADE));
      timersRef.current.add(timer);
    }
  });

  return items;
}

function CatalogResults({ gridTop }: { gridTop: { current: HTMLDivElement | null } }) {
  const gridRef = useRef<HTMLDivElement>(null);
  const view = storedView.value;
  const result = gridView.value;
  const entries = gridEntries.value;
  const visibleEntries = shownEntries.value;
  const curFiltered = filteredOnly.value;
  const titleLines = getSetting(KEYS.titleLines);
  const newHours = getSetting(KEYS.newHours);
  const activeSaved = activeSavedSearch(view, curFiltered);
  // Lots first seen within the configured window get a badge; while a saved
  // search is open, since that search's previous visit instead.
  const now30 = clock(EVERY_30_SECONDS);
  const hl = highlight.value;
  const sinceSaved = hl != null && activeSaved?.id === hl.id;
  let newSince: number | null = newWindowSince(now30, newHours);
  if (typeof view.newSince === 'number') {
    newSince = view.newSince;
  } else if (sinceSaved) {
    newSince = hl.since;
  }
  const isNew = (lot: Lot) => newSince != null && firstSeenAfter(lot, newSince);
  const freshMatches = view.newSince == null ? result.rows.filter(r => isNew(r.lot)).length : 0;
  const showingExcluded = includeExcluded.value;
  const hasExcludedMatches = result.excludedMatches > 0;
  const excludedLabel = hasExcludedMatches
    ? format.plural(result.excludedMatches, 'filtered lot')
    : '';
  const totalLots = result.rows.length;
  const hasGroups = entries.length < totalLots;
  const hasMore = visibleEntries.length < entries.length;
  const displayRows = useClosingGridRows(
    gridRef,
    hasGroups ? [] : shownRows.value,
    now30,
    hasMore,
    {
      view,
      filteredOnly: curFiltered,
      filteredRuleId: filteredRuleId.value,
      includeExcluded: showingExcluded,
      closed: closed.value,
      loaded: loaded.value,
      grouped: hasGroups,
    },
  );
  let gridCards;
  if (hasGroups) {
    gridCards = visibleEntries.map((entry, index) =>
      entry.kind === 'single' ? (
        <LotCard
          key={entry.row.lot.id}
          row={entry.row}
          isNew={isNew(entry.row.lot)}
          deferred={index >= 24}
        />
      ) : (
        <LotGroupCard
          key={entry.key}
          title={entry.title}
          lead={entry.lead}
          retailPrice={entry.retailPrice}
          rows={entry.rows}
          isNew={isNew}
          deferred={index >= 24}
        />
      ),
    );
  } else {
    gridCards = displayRows.map(({ row, closed: isClosed, fading }, index) => (
      <LotCard
        key={row.lot.id}
        row={row}
        isNew={isNew(row.lot)}
        deferred={index >= 24}
        closed={isClosed}
        fading={fading}
      />
    ));
  }

  // Kept mounted under the Won / Lost page so its scroll observers keep working.
  return (
    <div hidden={closed.value != null}>
      {curFiltered && (
        <>
          <div class="closed-head">
            <button type="button" class="btn btn-text" onClick={() => openFiltered(false)}>
              <Icon name="chevronLeft" size={18} /> Catalog
            </button>
            <h1>Filtered lots</h1>
          </div>
          <p class="muted">
            Only lots matching your exclusion rules. Search and sidebar filters still apply.
          </p>
        </>
      )}
      <Refinements />
      <div class="results-line" ref={gridTop}>
        <span>
          {totalLots > 0 && format.plural(totalLots, 'lot')}
          {hasGroups && <span class="muted"> ({format.plural(entries.length, 'item')})</span>}
          {totalLots === 0 &&
            loaded.value &&
            !progress.value &&
            (curFiltered ? 'No filtered lots match' : 'No lots match')}
          {result.removed > 0 && (
            <span class="muted"> · {format.num(result.removed)} filtered out</span>
          )}
          {result.filteredOut > 0 && (
            <span class="muted"> · {format.num(result.filteredOut)} outside filters</span>
          )}
        </span>
        {(hasExcludedMatches || view.newSince != null || freshMatches > 0) && (
          <span class="results-actions">
            {hasExcludedMatches && (
              <span class="excluded-line">
                {showingExcluded ? `Showing ${excludedLabel}` : `${excludedLabel} matched`}
                <button
                  type="button"
                  class="btn-text"
                  title={`${showingExcluded ? 'Hide' : 'Show'} matching filtered lots (Alt+Shift+S)`}
                  aria-keyshortcuts="Alt+Shift+S"
                  onClick={toggleIncludeExcluded}
                >
                  {showingExcluded ? 'Hide' : 'Show'}
                </button>
              </span>
            )}
            {view.newSince != null && (
              <span class="new-line">
                {view.newSince === 'recent'
                  ? `Only lots listed in the last ${format.plural(newHours, 'hour')}`
                  : `Only lots listed since ${format.shortTime(view.newSince)}`}
                <button type="button" class="btn-text" onClick={() => setView({ newSince: null })}>
                  Show all
                </button>
              </span>
            )}
            {freshMatches > 0 && (
              <span class="new-line">
                {format.num(freshMatches)} new{' '}
                {sinceSaved
                  ? `since your last look at “${activeSaved.name}”`
                  : `in the last ${format.plural(newHours, 'hour')}`}
                <button
                  type="button"
                  class="btn-text"
                  onClick={() => setView({ newSince: sinceSaved ? hl.since : 'recent' })}
                >
                  Show only new
                </button>
              </span>
            )}
          </span>
        )}
      </div>

      <div
        ref={gridRef}
        class={`grid ${titleLines ? '' : 'full-titles'} ${hasGroups ? 'grouped' : ''}`}
        style={titleLines ? { '--title-lines': titleLines } : undefined}
      >
        {gridCards}
      </div>

      <div ref={observeEnd} />
      {hasMore && <p class="grid-more muted">Loading more lots…</p>}
    </div>
  );
}

const LIVE_LABELS: Record<LiveState, string> = {
  connected: 'Live',
  connecting: 'Connecting',
  off: 'Live off',
  disconnected: 'Offline',
};

/** Sticky strip of bid/watchlisted lots closing within 30 minutes, with quick bid and open. */
function ClosingSoonTray() {
  void rev.value;
  const now = clock(EVERY_30_SECONDS);
  const [minimized, setMinimized] = useState(false);
  const items = closingSoonLots(lots.value.values(), now, getSetting(KEYS.filters));
  if (!items.length) {
    return null;
  }
  return (
    <section class="closing-tray" aria-label="Closing soon">
      <div class="closing-tray-head">
        <strong>Closing soon ({items.length})</strong>
        <span class="muted small">Your bids &amp; watchlist within 30m</span>
        <button
          type="button"
          class="btn-text small"
          aria-expanded={!minimized}
          onClick={() => setMinimized(m => !m)}
        >
          {minimized ? 'Show' : 'Hide'}
        </button>
      </div>
      {!minimized && (
        <ul class="closing-tray-list">
          {items.map(lot => {
            const leading = isLeading(lot);
            const quick = quickBidAmount(lot);
            const over = overRetail(lot, quick);
            return (
              <li key={lot.id} class="closing-tray-item">
                <button
                  type="button"
                  class="closing-tray-open"
                  title={format.lotTitle(lot.title)}
                  onClick={() => openLot(lot)}
                >
                  <StandingBadge lot={lot} />
                  {!lot.has_bid && !lot.your_standing && lot.is_watchlisted && (
                    <span class="pill pill-watch" title="Watchlist">
                      <Icon name="star" size={12} />
                    </span>
                  )}
                  <span class="closing-tray-title">{shortTitle(lot.title)}</span>
                  <span class="closing-tray-price">{format.dollars(lot.current_price)}</span>
                  <TimeLeft endsAt={endsAtMs(lot)} status={lot.status} />
                </button>
                {!leading && (
                  <button
                    type="button"
                    class="btn btn-small"
                    disabled={over != null}
                    title={over ?? 'Bid the next increment (asks to confirm)'}
                    onClick={() =>
                      modalActions.startBid({
                        lotId: lot.id,
                        amount: quick,
                        type: 'next_increment',
                      })
                    }
                  >
                    Bid {format.dollars(quick)}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** Catalog freshness, pull progress, live connection state and the manual refresh button. */
function StatusBar() {
  const live = liveState.value;
  const now = clock();
  const pull = progress.value;
  const lastFetch = fetchedAt.value;
  const nextPull = nextPullAt();
  const wait = nextPull - now;
  const due = wait <= 0;

  let text = 'No cached catalog yet';
  if (!loaded.value) {
    text = 'Loading catalog…';
  } else if (pull) {
    text = 'Refreshing catalog…';
    if (pull.total) {
      text = `Refreshing catalog… ${format.num(pull.done)} of ${format.num(pull.total)}`;
    }
  } else if (lastFetch) {
    text = `${format.num(lots.value.size)} lots · refreshed ${ago(lastFetch, now)}`;
  }

  const pct = pull?.total ? Math.round((pull.done / pull.total) * 100) : 0;
  let refreshLabel = `Refresh in ${countdown(wait)}`;
  if (pull) {
    refreshLabel = 'Refreshing';
  } else if (due) {
    refreshLabel = 'Refresh';
  }
  let refreshTitle = 'Full refreshes are rate-limited; change the interval in Settings';
  if (due) {
    refreshTitle = 'Pull the full catalog now';
  }
  return (
    <div class="statusbar">
      <span>{text}</span>
      <span class={`live live-${live}`} title={`Live price updates for lots on screen: ${live}`}>
        ● {LIVE_LABELS[live]}
      </span>
      <button
        type="button"
        class="btn-text"
        disabled={!loaded.value || pull != null || !due}
        onClick={() => void pullCatalog()}
        title={refreshTitle}
      >
        <Icon name="refresh" size={16} /> {refreshLabel}
      </button>
      {pull && (
        <span
          class="progress"
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span style={{ width: `${pct}%` }} />
        </span>
      )}
      {error.value && <span class="error">{error.value}</span>}
    </div>
  );
}
