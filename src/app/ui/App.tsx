// oxlint-disable typescript/no-unsafe-type-assertion
import { batch } from '@preact/signals';
import { useRef, useState } from 'preact/hooks';

import * as format from '../../shared/format';
import { KEYS } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import { ms } from '../../shared/time';
import { closingSoonLots, isLeading, quickBidAmount, shortTitle } from '../logic/bid';
import { firstSeenAfter } from '../logic/predicates';
import { sameFilters, savedFilters, suggestName, type SavedSearch } from '../logic/savedSearches';
import { ago, countdown } from '../logic/util';
import type { ExcludedMatches } from '../logic/view';
import {
  activeFilterCount,
  NEW_WINDOW,
  normalizeView,
  SORTS,
  type ViewState,
} from '../logic/viewState';
import { isAuthenticated } from '../server/auth';
import { error, fetchedAt, getLot, loaded, lots, progress, rev } from '../server/catalog';
import { liveState, type LiveState } from '../server/live';
import { clock, EVERY_30_SECONDS } from '../server/reactive';
import { getSetting, setSetting } from '../server/settings';
import { nextPullAt, pullCatalog } from '../server/source';
import { LoginLink } from './Auth';
import { BidConfirm } from './BidConfirm';
import { CategoryEditor } from './CategoryEditor';
import { ClosedLots } from './ClosedLots';
import { Dialog } from './Dialog';
import { closeLot } from './history';
import { Icon } from './icons';
import { ItemTypeEditor } from './ItemType';
import { LotCard, StandingBadge, TimeLeft } from './LotCard';
import { LotModal } from './LotModal';
import { Refinements } from './Refinements';
import { SearchBox } from './SearchBox';
import { Sidebar } from './Sidebar';
import {
  closed,
  filteredOnly,
  filteredPattern,
  gridCards,
  includeExcluded,
  openFiltered,
  modalActions,
  sidebarFacets,
  gridView,
  highlight,
  modal,
  openId,
  openLot,
  page,
  pickupName,
  rowOf,
  searchStats,
  setAllGroupsCollapsed,
  setView,
  sidebarOpen,
  storedView,
  totalNew,
  searchDraft,
  resetSearch,
  shownCards,
  PAGE_SIZE,
} from './state';
import { Toasts } from './Toasts';
import { TypeCategory } from './TypeCategory';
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
  const curClosed = closed.value;
  const curFiltered = filteredOnly.value;
  const search = searchDraft.value;
  const activeSaved = activeSavedSearch(view, curFiltered);

  const updateSaved = (fn: (list: SavedSearch[]) => SavedSearch[]) =>
    setSetting(KEYS.savedSearches, fn(getSetting(KEYS.savedSearches)));
  const savedProps = {
    searches: saved,
    stats: savedStats,
    activeId: activeSaved?.id ?? null,
    canSave: !curFiltered && activeFilterCount({ ...view, newSince: null }) > 0 && !activeSaved,
    canUpdate: (s: SavedSearch) =>
      !curFiltered &&
      !curClosed &&
      (!sameFilters({ ...view, search }, s.view) || view.sort !== normalizeView(s.view).sort),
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
        filteredPattern.value = null;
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
    onUpdate: (id: string) => {
      // Include text typed just before clicking, without waiting for the search debounce.
      setView({ search: searchDraft.value });
      updateSaved(l =>
        l.map(x => (x.id === id ? { ...x, view: savedFilters(storedView.value) } : x)),
      );
    },
  };

  return (
    <aside class={`sidebar ${sidebarOpen.value ? 'open' : ''}`}>
      <Sidebar
        view={view}
        facets={facets}
        matchCounts={gridView.value.matchCounts}
        typeMatchCounts={gridView.value.typeMatchCounts}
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
      <a class="brand" href="/" title="TL Catalog home">
        TL <span>Catalog</span>
      </a>
      <nav class="topbar-nav" aria-label="Pages">
        <a class="topbar-link on" href="/" aria-current="page">
          Open
        </a>
        <a class="topbar-link" href="/closed">
          Closed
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

function excludedMatchLabel({ total, filtered, hidden }: ExcludedMatches): string {
  if (hidden === 0) {
    return format.plural(total, 'filtered lot');
  }
  if (filtered === 0) {
    return format.plural(total, 'hidden lot');
  }
  return format.plural(total, 'filtered/hidden lot');
}

function CatalogResults({ gridTop }: { gridTop: { current: HTMLDivElement | null } }) {
  const view = storedView.value;
  const result = gridView.value;
  const allCards = gridCards.value;
  const visibleCards = shownCards.value;
  const curFiltered = filteredOnly.value;
  const titleLines = getSetting(KEYS.titleLines);
  const activeSaved = activeSavedSearch(view, curFiltered);
  // Lots first seen within the last 12 hours get a badge; while a saved
  // search is open, since that search's previous visit instead.
  const now30 = clock(EVERY_30_SECONDS);
  const hl = highlight.value;
  const sinceSaved = hl != null && activeSaved?.id === hl.id;
  let newSince = now30 - ms(NEW_WINDOW);
  if (typeof view.newSince === 'number') {
    newSince = view.newSince;
  } else if (sinceSaved) {
    newSince = hl.since;
  }
  const isNew = (lot: Lot) => firstSeenAfter(lot, newSince);
  const freshMatches = view.newSince == null ? result.rows.filter(r => isNew(r.lot)).length : 0;
  const showingExcluded =
    includeExcluded.value && activeFilterCount(view) > 0 && !curFiltered && !view.mine;
  const hasExcludedMatches = result.excludedMatches.total > 0;
  const excludedLabel = hasExcludedMatches ? excludedMatchLabel(result.excludedMatches) : '';
  const totalLots = result.rows.length + result.combined;
  const groupCount = result.rows.filter(r => r.others.length > 0).length;
  const hiddenInGroups = totalLots - allCards.length;
  const anyUnfolded = allCards.some(c => c.group != null && !c.group.collapsed);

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
            Only lots matching your exclusion rules, including hidden lots. Search and sidebar
            filters still apply.
          </p>
        </>
      )}
      <Refinements />
      <div class="results-line" ref={gridTop}>
        <span>
          {totalLots > 0 && format.plural(totalLots, 'lot')}
          {totalLots === 0 &&
            loaded.value &&
            !progress.value &&
            (curFiltered ? 'No filtered lots match' : 'No lots match')}
          {result.removed > 0 && (
            <span class="muted"> · {format.num(result.removed)} hidden or removed</span>
          )}
          {result.filteredOut > 0 && (
            <span class="muted"> · {format.num(result.filteredOut)} outside filters</span>
          )}
          {groupCount > 0 && (
            <span class="muted">
              {' '}
              · {format.plural(groupCount, 'group')}
              {hiddenInGroups > 0 && ` (${format.num(hiddenInGroups)} collapsed)`}
            </span>
          )}
          {groupCount > 0 && (
            <>
              {' '}
              <button
                type="button"
                class="btn-text groups-toggle"
                onClick={() => setAllGroupsCollapsed(anyUnfolded)}
              >
                {anyUnfolded ? 'Collapse groups' : 'Expand groups'}
              </button>
            </>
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
                  onClick={() => {
                    includeExcluded.value = !showingExcluded;
                    page.value = 1;
                  }}
                >
                  {showingExcluded ? 'Hide' : 'Show'}
                </button>
              </span>
            )}
            {view.newSince != null && (
              <span class="new-line">
                {view.newSince === '12h'
                  ? 'Only lots listed in the last 12 hours'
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
                  : 'in the last 12 hours'}
                <button
                  type="button"
                  class="btn-text"
                  onClick={() => setView({ newSince: sinceSaved ? hl.since : '12h' })}
                >
                  Show only new
                </button>
              </span>
            )}
          </span>
        )}
      </div>

      <div
        class={`grid ${titleLines ? '' : 'full-titles'}`}
        style={titleLines ? { '--title-lines': titleLines } : undefined}
      >
        {visibleCards.map(({ row, group }) => (
          <LotCard key={row.lot.id} row={row} group={group} isNew={isNew(row.lot)} />
        ))}
      </div>

      <div ref={observeEnd} />
      {visibleCards.length < allCards.length && <p class="grid-more muted">Loading more lots…</p>}
    </div>
  );
}

function AppDialogs() {
  const curOpenId = openId.value;
  const curModal = modal.value;
  const result = gridView.value;
  const allCards = gridCards.value;
  const pickup = pickupName.value;
  const now30 = clock(EVERY_30_SECONDS);
  const openLotObj = curOpenId != null ? getLot(curOpenId) : undefined;
  const bidLot = curModal?.kind === 'bid' ? getLot(curModal.req.lotId) : undefined;
  const openIndex = openLotObj
    ? allCards.findIndex(
        c =>
          c.row.lot.id === openLotObj.id ||
          (c.group != null &&
            c.group.index === 0 &&
            c.group.hiddenRows.some(o => o.lot.id === openLotObj.id)),
      )
    : -1;
  const openAdjacent = (index: number) => {
    const target = allCards[index];
    if (!target) {
      return;
    }
    batch(() => {
      const neededPage = Math.ceil((index + 1) / PAGE_SIZE);
      if (neededPage > page.peek()) {
        page.value = neededPage;
      }
      openLot(target.row.lot);
    });
  };
  const onPrev = openIndex > 0 ? () => openAdjacent(openIndex - 1) : undefined;
  const onNext =
    openIndex >= 0 && openIndex < allCards.length - 1
      ? () => openAdjacent(openIndex + 1)
      : undefined;
  const onAfterHideType =
    openIndex >= 0
      ? (type: string) => {
          const needle = type.trim().toLowerCase();
          const keep = (i: number) =>
            allCards[i]!.row.lot.itemType?.trim().toLowerCase() !== needle;
          let nextIdx = -1;
          for (let i = openIndex + 1; i < allCards.length; i++) {
            if (keep(i)) {
              nextIdx = i;
              break;
            }
          }
          if (nextIdx < 0) {
            for (let i = openIndex - 1; i >= 0; i--) {
              if (keep(i)) {
                nextIdx = i;
                break;
              }
            }
          }
          if (nextIdx >= 0) {
            openAdjacent(nextIdx);
          } else {
            closeLot();
          }
        }
      : undefined;
  const position =
    openIndex >= 0 && allCards.length > 1
      ? { index: openIndex, total: allCards.length }
      : undefined;

  const openLots = () =>
    lots.value
      .values()
      .filter(l => endsAtMs(l) > now30)
      .toArray();

  return (
    <>
      {openLotObj && (
        <LotModal
          row={rowOf(openLotObj)}
          onClose={closeLot}
          group={result.groups.get(openLotObj.id)}
          onPrev={onPrev}
          onNext={onNext}
          onAfterHideType={onAfterHideType}
          position={position}
        />
      )}
      {curModal?.kind === 'bid' && bidLot && (
        <BidConfirm
          key={`${curModal.req.lotId}:${curModal.req.type}:${curModal.req.amount}`}
          req={curModal.req}
          row={rowOf(bidLot)}
          pickup={pickup}
          onClose={() => modalActions.close(curModal)}
        />
      )}
      {curModal?.kind === 'categories' && (
        <CategoryEditor
          lots={openLots()}
          initialCategory={curModal.category}
          onClose={() => modalActions.close(curModal)}
        />
      )}
      {curModal?.kind === 'typeCategory' && (
        <TypeCategory
          lot={curModal.lot}
          lots={openLots()}
          onClose={() => modalActions.close(curModal)}
        />
      )}
      {curModal?.kind === 'itemType' && (
        <ItemTypeEditor
          key={curModal.lot.id}
          lot={getLot(curModal.lot.id) ?? curModal.lot}
          onClose={() => modalActions.close(curModal)}
        />
      )}
      {curModal?.kind === 'shortcuts' && (
        <Dialog onClose={() => modalActions.close(curModal)} aria-labelledby="shortcuts-title">
          <div class="confirm" tabIndex={-1}>
            <h2 id="shortcuts-title">Keyboard shortcuts</h2>
            <div class="confirm-body">
              <h3>Catalog</h3>
              <dl class="shortcut-guide">
                <dt>
                  <kbd>/</kbd>
                </dt>
                <dd>Jump to the search box (outside text fields)</dd>
                <dt>
                  <kbd>j</kbd> / <kbd>k</kbd>
                </dt>
                <dd>Focus next / previous lot card (Enter opens)</dd>
                <dt>
                  <kbd>Alt+Shift+F</kbd>
                </dt>
                <dd>Toggle “Apply filters”</dd>
                <dt>
                  <kbd>Alt+Shift+R</kbd>
                </dt>
                <dd>Toggle “Remove filtered lots”</dd>
                <dt>
                  <kbd>Alt+Shift+H</kbd>
                </dt>
                <dd>Toggle “Show hidden lots”</dd>
                <dt>
                  <kbd>Alt+Shift+V</kbd>
                </dt>
                <dd>Toggle “View filtered lots”</dd>
                <dt>
                  <kbd>Alt+Shift+X</kbd>
                </dt>
                <dd>Clear all filters</dd>
                <dt>
                  <kbd>Alt+Shift+E</kbd>
                </dt>
                <dd>Expand all categories</dd>
                <dt>
                  <kbd>Alt+Shift+C</kbd>
                </dt>
                <dd>Collapse all categories</dd>
                <dt>
                  <kbd>?</kbd> (Shift+/)
                </dt>
                <dd>Show this guide (outside text fields)</dd>
              </dl>
              <h3>Lot popup</h3>
              <dl class="shortcut-guide">
                <dt>
                  <kbd>←</kbd> / <kbd>→</kbd>
                </dt>
                <dd>Previous / next lot</dd>
                <dt>
                  <kbd>Shift+←</kbd> / <kbd>Shift+→</kbd>
                </dt>
                <dd>Previous / next image</dd>
                <dt>
                  <kbd>j</kbd> / <kbd>k</kbd>
                </dt>
                <dd>Next / previous lot</dd>
                <dt>
                  <kbd>w</kbd>
                </dt>
                <dd>Watch / unwatch lot</dd>
                <dt>
                  <kbd>h</kbd>
                </dt>
                <dd>Hide lot and advance / unhide lot</dd>
                <dt>
                  <kbd>x</kbd> / <kbd>Shift+X</kbd>
                </dt>
                <dd>Filter item type and advance (Shift: this view only)</dd>
                <dt>
                  <kbd>b</kbd>
                </dt>
                <dd>Focus max bid input</dd>
                <dt>
                  <kbd>t</kbd>
                </dt>
                <dd>Edit item type</dd>
                <dt>
                  <kbd>o</kbd>
                </dt>
                <dd>Open lot on Triangle Liquidators</dd>
                <dt>
                  <kbd>Esc</kbd>
                </dt>
                <dd>Close the current popup</dd>
              </dl>
              <p class="muted small">
                On Mac, use Option instead of Alt. Catalog shortcuts are inactive while a popup is
                open.
              </p>
            </div>
            <div class="confirm-actions">
              <button type="button" class="btn" onClick={() => modalActions.close(curModal)}>
                Close
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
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
  const items = closingSoonLots(lots.value.values(), now, getSetting(KEYS.hidden));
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
            return (
              <li key={lot.id} class="closing-tray-item">
                <button
                  type="button"
                  class="closing-tray-open"
                  title={lot.title}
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
                  <TimeLeft endsAt={endsAtMs(lot)} />
                </button>
                {!leading && (
                  <button
                    type="button"
                    class="btn btn-small"
                    title="Bid the next increment (asks to confirm)"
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
