import { batch, computed, effect, signal, untracked } from '@preact/signals';

import { KEYS } from '../../shared/keys';
import { ms, within } from '../../shared/time';
// App-wide UI state as signals, the values derived from it, and the actions
// that change it. Components read and call these directly instead of passing
// state and callbacks down.
import {
  addFilterType,
  hideItemTypeView,
  rememberSearchList,
  removeFilterType,
  resolveVisit,
  toggleHiddenLot,
  unhideItemTypeView,
} from '../logic/catalog';
import { categoryParent, categorySelection } from '../logic/categories';
import type { ClosedSection } from '../logic/history';
import { suggest } from '../logic/suggest';
import {
  activeFilterCount,
  computeFacets,
  computeView,
  contextualFacets,
  DEFAULT_VIEW,
  flattenGridCards,
  initialView,
  makeRow,
  pinnedAttrsForCategories,
  savedSearchStats,
  sliceGridCards,
  type GroupExpandState,
  type ViewState,
} from '../logic/view';
import { startAlerts } from '../server/alerts';
import { fetchPickupLocation } from '../server/api';
import { isAuthenticated } from '../server/auth';
import type { BidRequest } from '../server/bid';
import { lotBrands, lotDescriptions, lotModels, lotQuantities, lots, rev } from '../server/catalog';
import { clock, EVERY_30_SECONDS } from '../server/reactive';
import { getSetting, setSetting } from '../server/settings';
import { settingsReady } from '../server/source';
import { keepScrollAnchor } from './dom';

// Navigation and lot actions

export const openId = signal<number | null>(null);
/** The Won / Lost page, shown in place of the grid. */
export const closed = signal<ClosedSection | null>(null);
export const filteredOnly = signal(false);
export const filteredPattern = signal<string | null>(null);
/** Temporarily include filtered/hidden lots that match the active filters. */
export const includeExcluded = signal(false);
export const sidebarOpen = signal(false);

export const openLot = (lot: Lot) => void (openId.value = lot.id);

/** Show the Won / Lost page, or the grid again for null. */
export function openClosed(section: ClosedSection | null) {
  batch(() => {
    closed.value = section;
    filteredOnly.value = false;
    filteredPattern.value = null;
    includeExcluded.value = false;
    sidebarOpen.value = false;
  });
  window.scrollTo(0, 0);
}

export function openFiltered(show = true) {
  batch(() => {
    filteredOnly.value = show;
    filteredPattern.value = null;
    includeExcluded.value = false;
    closed.value = null;
    page.value = 1;
    sidebarOpen.value = false;
  });
  window.scrollTo(0, 0);
}

/** Open the Filtered lots view narrowed to a single filtered item type. */
export function openFilteredType(type: string) {
  const key = type.trim().toLowerCase();
  batch(() => {
    resetSearch('');
    setSetting(KEYS.view, { ...DEFAULT_VIEW, sort: storedView.value.sort, types: [key] });
    filteredOnly.value = true;
    filteredPattern.value = null;
    includeExcluded.value = false;
    closed.value = null;
    page.value = 1;
    sidebarOpen.value = false;
  });
  window.scrollTo(0, 0);
}

/** Open the Filtered lots view narrowed to a single regex filter pattern. */
export function openFilteredPattern(pattern: string) {
  batch(() => {
    resetSearch('');
    setSetting(KEYS.view, { ...DEFAULT_VIEW, sort: storedView.value.sort });
    filteredOnly.value = true;
    filteredPattern.value = pattern;
    includeExcluded.value = false;
    closed.value = null;
    page.value = 1;
    sidebarOpen.value = false;
  });
  window.scrollTo(0, 0);
}

export function toggleHide(lot: Lot) {
  setSetting(KEYS.hidden, toggleHiddenLot(getSetting(KEYS.hidden), lot));
}

// Modal state and actions

export type Modal =
  | { kind: 'bid'; req: BidRequest }
  | { kind: 'categories'; category?: string }
  | { kind: 'shortcuts' }
  | { kind: 'typeCategory'; lot: Lot } // making the lot's item type a category
  | { kind: 'itemType'; lot: Lot };
/** The popup over everything else, including the lot popup. */
export const modal = signal<Modal | null>(null);

export const modalActions = {
  startBid: (req: BidRequest) => {
    modal.value = { kind: 'bid', req };
  },
  addType: (lot: Lot) => {
    modal.value = { kind: 'typeCategory', lot };
  },
  editType: (lot: Lot) => {
    modal.value = { kind: 'itemType', lot };
  },
  editCategories: (category?: string) => {
    modal.value = category ? { kind: 'categories', category } : { kind: 'categories' };
  },
  showShortcuts: () => {
    modal.value = { kind: 'shortcuts' };
  },
  /** Close `m` if it is still the open popup (a late close mustn't close a newer one). */
  close: (m: Modal) => {
    if (modal.peek() === m) {
      modal.value = null;
    }
  },
};

// Pickup location

/** Name of the account's pickup location (fetched at most once a day while logged in). */
const accountPickupName = computed(() => {
  const acct = getSetting(KEYS.accountPickup);
  if (acct?.name || acct?.id == null) {
    return acct?.name ?? null;
  }
  // The account may only give the location's id; find its name among the lots.
  return lots.value.values().find(l => l.location.id === acct.id)?.location.name ?? null;
});
export const pickupName = computed(() => accountPickupName.value || 'Raleigh');

// Filters and debounced search

export const storedView = computed(() => initialView(getSetting(KEYS.view)));
export const searchDraft = signal('');
const committedSearch = computed(() => storedView.value.search);
const SEARCH_DEBOUNCE = Duration.from({ milliseconds: 200 });
let searchTimer: ReturnType<typeof setTimeout> | undefined;

export function setSearchDraft(text: string) {
  searchDraft.value = text;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => setView({ search: text }), ms(SEARCH_DEBOUNCE));
}

export function resetSearch(text: string) {
  clearTimeout(searchTimer);
  searchDraft.value = text;
}

export function setView(patch: Partial<ViewState>) {
  batch(() => {
    const prev = storedView.peek();
    const next = { ...prev, ...patch };
    if (
      (patch.search != null && patch.search.trim() !== prev.search.trim()) ||
      activeFilterCount(next) === 0
    ) {
      includeExcluded.value = false;
    }
    if (patch.search != null) {
      resetSearch(patch.search);
    }
    setSetting(KEYS.view, next);
    page.value = 1;
    closed.value = null; // changing the filters goes back to the grid
  });
}

/** Whether an item type is currently hidden globally or excluded from the active view. */
export function isItemTypeHidden(type: string): boolean {
  const key = type.trim().toLowerCase();
  if (!key) {
    return false;
  }
  return (
    getSetting(KEYS.filterTypes).some(t => t.trim().toLowerCase() === key) ||
    storedView.value.excludedTypes.some(t => t.trim().toLowerCase() === key)
  );
}

/**
 * Toggle an item type's hidden state: if already hidden globally or excluded from the current view,
 * restores it to visible and returns false; otherwise hides it (globally, or for the current view
 * when `temporary` is true) and returns true.
 */
export function toggleHideItemType(
  type: string,
  from?: EventTarget | null,
  temporary = false,
): boolean {
  if (isItemTypeHidden(type)) {
    keepScrollAnchor(from, () => {
      batch(() => {
        const curTypes = getSetting(KEYS.filterTypes);
        const nextTypes = removeFilterType(curTypes, type);
        if (nextTypes !== curTypes) {
          setSetting(KEYS.filterTypes, nextTypes);
        }
        const curView = storedView.value;
        const nextView = unhideItemTypeView(curView, type);
        if (nextView !== curView) {
          setSetting(KEYS.view, nextView);
        }
      });
    });
    return false;
  }
  hideItemType(type, from, temporary);
  return true;
}
function hideItemType(type: string, from?: EventTarget | null, temporary = false) {
  if (temporary) {
    const next = hideItemTypeView(storedView.value, type);
    keepScrollAnchor(from, () => setSetting(KEYS.view, next));
    return;
  }
  const cur = getSetting(KEYS.filterTypes);
  const next = addFilterType(cur, type);
  if (next !== cur) {
    keepScrollAnchor(from, () => setSetting(KEYS.filterTypes, next));
  }
}

/**
 * Hide a category (at any level) from "All categories"; if currently viewing it, moves to its
 * parent category (or "All categories" if top-level).
 */
export function hideCategory(value: string, groupValues: string[] = [value]) {
  const cur = getSetting(KEYS.hiddenCategories);
  const next = cur.includes(value) ? cur : [...cur, value];
  batch(() => {
    if (next !== cur) {
      setSetting(KEYS.hiddenCategories, next);
    }
    const selected = storedView.value.categories;
    if (selected.some(v => groupValues.includes(v))) {
      const remaining = selected.filter(v => !groupValues.includes(v));
      if (remaining.length) {
        setView({ categories: remaining });
      } else {
        const parent = categoryParent(value, getSetting(KEYS.customCategories));
        setView({
          categories: parent ? categorySelection(parent, filterFacets.value, next) : [],
        });
      }
    }
  });
}

/** Unhide a previously hidden category. */
export function unhideCategory(value: string) {
  const cur = getSetting(KEYS.hiddenCategories);
  if (cur.includes(value)) {
    setSetting(
      KEYS.hiddenCategories,
      cur.filter(v => v !== value),
    );
  }
}

export function unhideAllCategories() {
  if (getSetting(KEYS.hiddenCategories).length) {
    setSetting(KEYS.hiddenCategories, []);
  }
}

export const exclusionRules = computed(() => ({
  words: getSetting(KEYS.words),
  filterTypes: getSetting(KEYS.filterTypes),
  filterOn: getSetting(KEYS.filterOn),
  removeFiltered: getSetting(KEYS.removeFiltered),
  hidden: getSetting(KEYS.hidden),
  showHidden: getSetting(KEYS.showHidden),
  customCategories: getSetting(KEYS.customCategories),
  hiddenCategories: getSetting(KEYS.hiddenCategories),
}));

// Catalog rows, facets and pagination

export const PAGE_SIZE = 60;
/** How many batches of lots the grid shows; grows as the end of it scrolls into view. */
export const page = signal(1);
/** Ids of the lot cards on screen or close to it, sorted. */
export const onScreen = signal<number[]>([]);

// Closed lots drop out on a 30 s clock; countdowns tick on their own.
const searchDetails = computed(() => ({
  brands: lotBrands.value,
  models: lotModels.value,
  descriptions: lotDescriptions.value,
  quantities: lotQuantities.value,
}));
/** The grid: lots through the view's filters and sort, recomputed on every lot update. */
export const gridView = computed(() => {
  void rev.value; // subscribe to in-place lot updates
  return computeView(
    lots.value.values(),
    storedView.value,
    pickupName.value,
    exclusionRules.value,
    clock(EVERY_30_SECONDS),
    searchDetails.value,
    filteredOnly.value,
    filteredPattern.value,
    includeExcluded.value,
  );
});
/** Every filter option among open lots, with catalog-wide counts; these don't follow live prices. */
export const filterFacets = computed(() =>
  computeFacets(
    lots.value.values(),
    clock(EVERY_30_SECONDS),
    getSetting(KEYS.customCategories),
    searchDetails.value,
  ),
);
/** The sidebar's filter options, counted among the current results (each ignoring its own filter). */
export const sidebarFacets = computed(() =>
  contextualFacets(
    filterFacets.value,
    gridView.value.facetCounts,
    storedView.value,
    pinnedAttrsForCategories(storedView.value.categories, getSetting(KEYS.customCategories)),
  ),
);
/** The search that produced the grid: the typed one, or its spelling correction. */
export const effectiveSearch = computed(() =>
  storedView.value.searchRegex ? '' : (gridView.value.correctedSearch ?? storedView.value.search),
);
/** Typeahead suggestions for the text in the search box. */
export const suggestions = computed(() =>
  suggest(
    searchDraft.value,
    filterFacets.value,
    lots.value.values(),
    clock(EVERY_30_SECONDS),
    exclusionRules.value.hidden,
    searchDetails.value,
    storedView.value.searchDescriptions,
    exclusionRules.value.hiddenCategories,
    exclusionRules.value.customCategories,
  ),
);

/** Remember a search the user settled on, most recent first. */
export function rememberSearch(text: string) {
  const next = rememberSearchList(getSetting(KEYS.recentSearches), text);
  if (next) {
    setSetting(KEYS.recentSearches, next);
  }
}

/** Per-group expand/collapse overrides keyed by stable group id. */
export const groupOverrides = signal<ReadonlyMap<number, GroupExpandState>>(new Map());
/** Whether multi-lot groups default to collapsed (1 card) instead of unfolded. */
export const groupsDefaultCollapsed = signal(false);

export function expandGroup(id: number, from?: EventTarget | null) {
  keepScrollAnchor(from, () => {
    const next = new Map(groupOverrides.peek());
    next.set(id, 'expanded');
    groupOverrides.value = next;
  });
}

export function collapseGroup(id: number, from?: EventTarget | null) {
  keepScrollAnchor(from, () => {
    const next = new Map(groupOverrides.peek());
    next.set(id, 'collapsed');
    groupOverrides.value = next;
  });
}

export function setAllGroupsCollapsed(collapsed: boolean) {
  batch(() => {
    groupsDefaultCollapsed.value = collapsed;
    groupOverrides.value = new Map();
  });
}

/** Flattened grid cards with multi-lot groups unfolded contiguously according to expand state. */
export const gridCards = computed(() =>
  flattenGridCards(gridView.value.rows, groupOverrides.value, groupsDefaultCollapsed.value),
);
export const shownCards = computed(() => sliceGridCards(gridCards.value, page.value * PAGE_SIZE));
export const rowOf = (lot: Lot) => makeRow(lot, pickupName.value, exclusionRules.value);

// Saved searches and visit tracking

/** The saved search opened last, and when it had been viewed before that. */
export const highlight = signal<{ id: string; since: number } | null>(null);

export const searchStats = computed(() => {
  void rev.value; // subscribe to in-place lot updates
  return savedSearchStats(
    lots.value.values(),
    getSetting(KEYS.savedSearches),
    pickupName.value,
    exclusionRules.value,
    clock(EVERY_30_SECONDS),
    searchDetails.value,
  );
});
/** New lots across all saved searches. */
export const totalNew = computed(() => searchStats.value.values().sumBy(s => s.fresh));

/** Coming back after being away this long starts a new visit (and clears previous "New" badges). */
const VISIT_GAP = Duration.from({ minutes: 30 });
/**
 * While the tab stays visible, refresh `at` this often so a reload after long browsing stays in the
 * same visit.
 */
const VISIT_HEARTBEAT = Duration.from({ minutes: 10 });

/** How long the account's pickup location is reused before asking the site again. */
const PICKUP_TTL = Duration.from({ days: 1 });

/**
 * Lots first seen after this count as new: preserved across reloads and short gaps within
 * VISIT_GAP, advancing only after VISIT_GAP away (shared across devices). null until the synced
 * settings have arrived.
 */
export const visitSince = signal<number | null>(null);

function trackVisits() {
  const visit = () => {
    const next = resolveVisit(
      getSetting(KEYS.lastVisit),
      lots.peek().values(),
      Date.now(),
      VISIT_GAP,
    );
    visitSince.value = next.since;
    setSetting(KEYS.lastVisit, next);
  };
  const touch = () => {
    const since = visitSince.peek();
    if (since != null) {
      setSetting(KEYS.lastVisit, { since, at: Date.now() });
    }
  };
  void settingsReady.then(() => {
    visit();
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        touch();
      } else {
        visit();
      }
    });
    setInterval(() => {
      if (document.visibilityState === 'visible') {
        touch();
      }
    }, ms(VISIT_HEARTBEAT));
  });
}

// App initialization

/** Start the app-wide effects; call once. */
export function startApp() {
  trackVisits();
  startAlerts(openLot);
  effect(() => resetSearch(committedSearch.value));

  effect(() => {
    if (!isAuthenticated()) {
      return;
    }
    const acct = untracked(() => getSetting(KEYS.accountPickup));
    if (!(acct && within(Instant.fromEpochMilliseconds(acct.at), PICKUP_TTL))) {
      fetchPickupLocation().then(
        p =>
          setSetting(KEYS.accountPickup, {
            id: p?.id ?? null,
            name: p?.name ?? null,
            at: Date.now(),
          }),
        () => {},
      );
    }
  });

  effect(() => {
    document.title = totalNew.value ? `(${totalNew.value}) TL Catalog` : 'TL Catalog';
  });
}
