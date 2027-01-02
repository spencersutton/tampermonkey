import { batch, computed, effect, signal, untracked } from '@preact/signals';

import {
  addBrandFilter,
  addBrandModelFilter,
  addExactTitleFilter,
  addItemTypeFilter,
  exactTitlePattern,
  hasBrandFilter,
  hasBrandModelFilter,
  hasItemTypeFilter,
  hasLotIdFilter,
  hasTitleFilter,
  removeBrandFilter,
  removeBrandModelFilter,
  removeExactTitleFilter,
  removeItemTypeFilter,
  toggleLotIdFilter,
} from '../../shared/filters';
import { KEYS } from '../../shared/keys';
import { isLotOpen, SOFT_CLOSE_GRACE_MS } from '../../shared/lot';
import { ms, within } from '../../shared/time';
// App-wide UI state as signals, the values derived from it, and the actions
// that change it. Components read and call these directly instead of passing
// state and callbacks down.
import { closingSoonLots } from '../logic/bid';
import {
  hideItemTypeView,
  nextRemainingLot,
  rememberSearchList,
  unhideItemTypeView,
} from '../logic/catalog';
import { pinnedAttrsForCategories, siteCategoryLabels } from '../logic/categoryTree';
import { allAttrFacets, computeFacets, contextualFacets } from '../logic/facets';
import { groupGridRows } from '../logic/grouping';
import type { ClosedSection } from '../logic/history';
import { buildLotFilterIndex, makeRow, type Row } from '../logic/rows';
import { savedSearchStats } from '../logic/savedSearches';
import { suggest } from '../logic/suggest';
import { computeView } from '../logic/view';
import { activeFilterCount, DEFAULT_VIEW, initialView, type ViewState } from '../logic/viewState';
import { startAlerts } from '../server/alerts';
import { fetchPickupLocation } from '../server/api';
import { isAuthenticated } from '../server/auth';
import type { BidRequest } from '../server/bid';
import {
  brandRatings,
  cachedMetadata,
  lifecycleRev,
  lotBrands,
  lotDescriptions,
  lotModels,
  lotQuantities,
  lots,
  rev,
} from '../server/catalog';
import { clock, EVERY_30_SECONDS } from '../server/reactive';
import { itemReviews } from '../server/reviews';
import { getSetting, setSetting } from '../server/settings';
import { toast } from '../server/toast';
import { keepScrollAnchor } from './dom';

// Navigation and lot actions

export const openId = signal<number | null>(null);
/** The Won / Lost page, shown in place of the grid. */
export const closed = signal<ClosedSection | null>(null);
export const filteredOnly = signal(false);
export const filteredRuleId = signal<string | null>(null);
/** Temporarily include filtered lots that match the active filters. */
export const includeExcluded = signal(false);
/** How many extra attribute facets to reveal per "Show more" click above the grid. */
export const ATTR_BATCH_SIZE = 10;
/** Number of extra attribute facets currently expanded above the grid (0 = contextual defaults). */
export const extraAttrLimit = signal(0);
export const sidebarOpen = signal(false);

export const openLot = (lot: Lot) => void (openId.value = lot.id);

/** Open a lot from `gridView.value.rows` at `index`, expanding `page` so it is loaded in the grid. */
export function openLotAtIndex(lotId: number, index: number) {
  batch(() => {
    const neededPage = Math.ceil((index + 1) / PAGE_SIZE);
    if (neededPage > page.peek()) {
      page.value = neededPage;
    }
    openId.value = lotId;
  });
}

/** Show the Won / Lost page, or the grid again for null. */
export function openClosed(section: ClosedSection | null) {
  batch(() => {
    closed.value = section;
    filteredOnly.value = false;
    filteredRuleId.value = null;
    includeExcluded.value = false;
    extraAttrLimit.value = 0;
    sidebarOpen.value = false;
  });
  window.scrollTo(0, 0);
}

/** Clear all filters and special views, returning to the main catalog home. */
export function goHome() {
  batch(() => {
    setView(DEFAULT_VIEW);
    filteredOnly.value = false;
    filteredRuleId.value = null;
    includeExcluded.value = false;
    extraAttrLimit.value = 0;
    highlight.value = null;
    openId.value = null;
    modal.value = null;
    sidebarOpen.value = false;
  });
  window.scrollTo(0, 0);
}

export function openFiltered(show = true) {
  batch(() => {
    filteredOnly.value = show;
    filteredRuleId.value = null;
    includeExcluded.value = false;
    extraAttrLimit.value = 0;
    closed.value = null;
    page.value = 1;
    sidebarOpen.value = false;
  });
  window.scrollTo(0, 0);
}

/** Open the Filtered lots view narrowed to a single unified filter rule. */
export function openFilteredRule(ruleId: string) {
  batch(() => {
    resetSearch('');
    setSetting(KEYS.view, { ...DEFAULT_VIEW, sort: storedView.value.sort });
    filteredOnly.value = true;
    filteredRuleId.value = ruleId;
    includeExcluded.value = false;
    extraAttrLimit.value = 0;
    closed.value = null;
    page.value = 1;
    sidebarOpen.value = false;
  });
  window.scrollTo(0, 0);
}

/** Whether a pure `id=[lotId]` filter rule exists for this lot. */
export function isLotHidden(lotId: number): boolean {
  return hasLotIdFilter(getSetting(KEYS.filters), lotId);
}

export function toggleHide(lot: Lot) {
  setSetting(KEYS.filters, toggleLotIdFilter(getSetting(KEYS.filters), lot.id));
}

/** Toggle showing matching filtered lots inline in the current grid view. */
export function toggleIncludeExcluded() {
  batch(() => {
    includeExcluded.value = !includeExcluded.peek();
    page.value = 1;
  });
}

// Modal state and actions

export type Modal =
  | { kind: 'bid'; req: BidRequest }
  | { kind: 'categories'; category?: string }
  | { kind: 'filters'; ruleId?: string; createNew?: boolean; lot?: Lot }
  | { kind: 'shortcuts' }
  | { kind: 'typeCategory'; lot: Lot } // making the lot's item type a category
  | { kind: 'itemType'; lot: Lot }
  | { kind: 'lotInfo'; lot: Lot };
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
  editLot: (lot: Lot) => {
    modal.value = { kind: 'lotInfo', lot };
  },
  editCategories: (category?: string) => {
    modal.value = category ? { kind: 'categories', category } : { kind: 'categories' };
  },
  openFilters: (opts?: { ruleId?: string; createNew?: boolean; lot?: Lot }) => {
    modal.value = {
      kind: 'filters',
      ...(opts?.ruleId !== undefined ? { ruleId: opts.ruleId } : {}),
      ...(opts?.createNew !== undefined ? { createNew: opts.createNew } : {}),
      ...(opts?.lot !== undefined ? { lot: opts.lot } : {}),
    };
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
const suggestDraft = signal('');
const committedSearch = computed(() => storedView.value.search);
const SUGGEST_DEBOUNCE = Duration.from({ milliseconds: 150 });
const SEARCH_DEBOUNCE = Duration.from({ milliseconds: 400 });
let suggestTimer: ReturnType<typeof setTimeout> | undefined;
let searchTimer: ReturnType<typeof setTimeout> | undefined;

export function setSearchDraft(text: string) {
  searchDraft.value = text;
  clearTimeout(suggestTimer);
  clearTimeout(searchTimer);
  if (!text.trim()) {
    suggestDraft.value = '';
  } else {
    suggestTimer = setTimeout(() => {
      suggestDraft.value = text;
    }, ms(SUGGEST_DEBOUNCE));
  }
  searchTimer = setTimeout(() => setView({ search: text }), ms(SEARCH_DEBOUNCE));
}

export function resetSearch(text: string) {
  clearTimeout(suggestTimer);
  clearTimeout(searchTimer);
  batch(() => {
    searchDraft.value = text;
    suggestDraft.value = text;
  });
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

export function setView(patch: Partial<ViewState>) {
  batch(() => {
    const prev = storedView.peek();
    const next = { ...prev, ...patch };
    const searchChanged = patch.search != null && patch.search.trim() !== prev.search.trim();
    const mineChanged = patch.mine != null && patch.mine !== prev.mine;
    const cleared = activeFilterCount(next) === 0 && !filteredOnly.peek();
    if (searchChanged || mineChanged || cleared) {
      includeExcluded.value = false;
    }
    if (
      searchChanged ||
      mineChanged ||
      cleared ||
      (patch.categories != null && !sameList(patch.categories, prev.categories)) ||
      (patch.types != null && !sameList(patch.types, prev.types))
    ) {
      extraAttrLimit.value = 0;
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
    hasItemTypeFilter(getSetting(KEYS.filters), key) ||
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
        const curFilters = getSetting(KEYS.filters);
        const nextFilters = removeItemTypeFilter(curFilters, type);
        if (nextFilters.length !== curFilters.length) {
          setSetting(KEYS.filters, nextFilters);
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
export function hideItemType(type: string, from?: EventTarget | null, temporary = false) {
  if (temporary) {
    const next = hideItemTypeView(storedView.value, type);
    keepScrollAnchor(from, () => setSetting(KEYS.view, next));
    return;
  }
  const cur = getSetting(KEYS.filters);
  const next = addItemTypeFilter(cur, type);
  if (next.length !== cur.length) {
    keepScrollAnchor(from, () => setSetting(KEYS.filters, next));
  }
}

export function isBrandHidden(brand: string): boolean {
  return hasBrandFilter(getSetting(KEYS.filters), brand);
}

/** Toggle a pure brand exclusion filter; returns true when added and false when removed. */
export function toggleHideBrand(brand: string): boolean {
  const cur = getSetting(KEYS.filters);
  if (hasBrandFilter(cur, brand)) {
    const next = removeBrandFilter(cur, brand);
    if (next.length !== cur.length) {
      setSetting(KEYS.filters, next);
    }
    return false;
  }
  const next = addBrandFilter(cur, brand);
  if (next.length !== cur.length) {
    setSetting(KEYS.filters, next);
  }
  return true;
}

/** Add a pure brand + model exclusion filter; returns true when added and false if already present. */
export function addHideBrandModel(
  brand: string,
  model: string,
  from?: EventTarget | null,
): boolean {
  const cur = getSetting(KEYS.filters);
  const next = addBrandModelFilter(cur, brand, model);
  if (next.length === cur.length) {
    return false;
  }
  keepScrollAnchor(from, () => setSetting(KEYS.filters, next));
  return true;
}

/** Add a pure exact-title exclusion filter; returns true when added and false if already present. */
export function addHideExactTitle(title: string, from?: EventTarget | null): boolean {
  const cur = getSetting(KEYS.filters);
  const next = addExactTitleFilter(cur, title);
  if (next.length === cur.length) {
    return false;
  }
  keepScrollAnchor(from, () => setSetting(KEYS.filters, next));
  return true;
}

export type BrandModelHideResult =
  | { kind: 'brandModel'; brand: string; model: string }
  | { kind: 'title'; title: string; pattern: string };

/** Whether a pure brand + model (or exact-title fallback) filter already exists for these fields. */
export function isBrandModelHidden(
  brand: Nullable<string>,
  model: Nullable<string>,
  title?: Nullable<string>,
): boolean {
  const cleanBrand = brand?.trim() || null;
  const cleanModel = model?.trim() || null;
  const rules = getSetting(KEYS.filters);
  if (cleanBrand && cleanModel) {
    return hasBrandModelFilter(rules, cleanBrand, cleanModel);
  }
  const cleanTitle = title?.trim() || null;
  if (!cleanTitle) {
    return false;
  }
  return hasTitleFilter(rules, exactTitlePattern(cleanTitle));
}

/** Whether a lot already has a pure brand + model (or exact-title fallback) filter. */
export function isLotBrandModelHidden(lot: Lot): boolean {
  const meta = cachedMetadata(lot.id);
  const brand = meta
    ? meta.brand
    : ((lotBrands.value.has(lot.id) ? lotBrands.value.get(lot.id) : lot.brand) ?? null);
  const model = meta
    ? meta.model
    : ((lotModels.value.has(lot.id) ? lotModels.value.get(lot.id) : lot.model) ?? null);
  return isBrandModelHidden(brand, model, lot.title);
}

/**
 * Toggle a pure brand + model exclusion filter, falling back to an exact title match when brand
 * and/or model is missing. Adds the filter when absent and removes it when already present. Shows a
 * toast on add, remove, or missing title. Returns the added rule details when a new filter was
 * added, or null otherwise.
 */
export function hideBrandModel(
  brand: Nullable<string>,
  model: Nullable<string>,
  title?: Nullable<string>,
  from?: EventTarget | null,
): BrandModelHideResult | null {
  const cleanBrand = brand?.trim() || null;
  const cleanModel = model?.trim() || null;
  if (cleanBrand && cleanModel) {
    const cur = getSetting(KEYS.filters);
    if (hasBrandModelFilter(cur, cleanBrand, cleanModel)) {
      const next = removeBrandModelFilter(cur, cleanBrand, cleanModel);
      if (next.length !== cur.length) {
        keepScrollAnchor(from, () => setSetting(KEYS.filters, next));
      }
      toast('info', `Removed filter: ${cleanBrand} ${cleanModel}`);
      return null;
    }
    const added = addHideBrandModel(cleanBrand, cleanModel, from);
    if (added) {
      toast('info', `Filtered ${cleanBrand} ${cleanModel}`);
      return { kind: 'brandModel', brand: cleanBrand, model: cleanModel };
    }
    return null;
  }
  const cleanTitle = title?.trim() || null;
  if (!cleanTitle) {
    toast('bad', 'Can’t filter: this lot has no brand, model, or title');
    return null;
  }
  const pattern = exactTitlePattern(cleanTitle);
  const cur = getSetting(KEYS.filters);
  if (hasTitleFilter(cur, pattern)) {
    const next = removeExactTitleFilter(cur, cleanTitle);
    if (next.length !== cur.length) {
      keepScrollAnchor(from, () => setSetting(KEYS.filters, next));
    }
    toast('info', `Removed title filter “${cleanTitle}”`);
    return null;
  }
  const added = addHideExactTitle(cleanTitle, from);
  if (added) {
    toast('info', `Filtered title “${cleanTitle}”`);
    return { kind: 'title', title: cleanTitle, pattern };
  }
  return null;
}

/** Hide a lot's brand + model (falling back to exact title), reading cached metadata when available. */
export function hideLotBrandModel(
  lot: Lot,
  from?: EventTarget | null,
): BrandModelHideResult | null {
  const meta = cachedMetadata(lot.id);
  const brand = meta
    ? meta.brand
    : ((lotBrands.peek().has(lot.id) ? lotBrands.peek().get(lot.id) : lot.brand) ?? null);
  const model = meta
    ? meta.model
    : ((lotModels.peek().has(lot.id) ? lotModels.peek().get(lot.id) : lot.model) ?? null);
  return hideBrandModel(brand, model, lot.title, from);
}

/**
 * Open catalog lots (recomputed when the catalog, 30 s clock, or a lot's end time / status
 * changes). Returns the previous array reference when membership is unchanged so downstream indices
 * (`catalogFilterIndex`, `filterFacets`) survive no-op 30 s clock ticks.
 */
let prevOpenLots: Lot[] = [];
export const openLots = computed(() => {
  void lifecycleRev.value;
  const now = clock(EVERY_30_SECONDS);
  const next = lots.value
    .values()
    .filter(l => isLotOpen(l, now, SOFT_CLOSE_GRACE_MS))
    .toArray();
  if (next.length === prevOpenLots.length && next.every((lot, i) => lot === prevOpenLots[i])) {
    return prevOpenLots;
  }
  prevOpenLots = next;
  return next;
});

/**
 * Bid/watchlisted lot IDs closing within 30 minutes, kept subscribed on WebSocket for soft-close
 * updates.
 */
export const closingSoonIds = computed(() => {
  void rev.value;
  const now = clock(EVERY_30_SECONDS);
  return closingSoonLots(lots.value.values(), now, getSetting(KEYS.filters)).map(l => l.id);
});

export const catalogSiteLabels = computed(() => siteCategoryLabels(openLots.value));

// Closed lots drop out on a 30 s clock; countdowns tick on their own.
export const searchDetails = computed(() => ({
  brandRatings: brandRatings.value,
  brands: lotBrands.value,
  models: lotModels.value,
  descriptions: lotDescriptions.value,
  quantities: lotQuantities.value,
}));

/**
 * Shared inverted index + per-rule match cache across open lots (survives filter edits & live price
 * ticks).
 */
export const catalogFilterIndex = computed(() =>
  buildLotFilterIndex(
    openLots.value,
    getSetting(KEYS.customCategories),
    searchDetails.value,
    catalogSiteLabels.value,
  ),
);

export const exclusionRules = computed(() => ({
  filters: getSetting(KEYS.filters),
  filterOn: getSetting(KEYS.filterOn),
  removeFiltered: getSetting(KEYS.removeFiltered),
  customCategories: getSetting(KEYS.customCategories),
  siteLabels: catalogSiteLabels.value,
  filterIndex: catalogFilterIndex.value,
}));

// Catalog rows, facets and pagination

export const PAGE_SIZE = 60;
/** How many batches of lots the grid shows; grows as the end of it scrolls into view. */
export const page = signal(1);
/** Ids of the lot cards on screen or close to it, sorted. */
export const onScreen = signal<number[]>([]);

/** The grid: lots through the view's filters and sort, recomputed on every lot update. */
export const gridView = computed(() => {
  void rev.value; // subscribe to in-place lot updates (live prices, bids, watchlist)
  const map = lots.value;
  const liveOpen = openLots.value.map(l => map.get(l.id) ?? l);
  const view = storedView.value;
  const details =
    view.sort === 'review-desc'
      ? { ...searchDetails.value, reviews: itemReviews.value }
      : searchDetails.value;
  return computeView(
    liveOpen,
    view,
    pickupName.value,
    exclusionRules.value,
    clock(EVERY_30_SECONDS),
    details,
    filteredOnly.value,
    filteredRuleId.value,
    includeExcluded.value,
    getSetting(KEYS.newHours),
  );
});
/** Every filter option among open lots, with catalog-wide counts; these don't follow live prices. */
export const filterFacets = computed(() =>
  computeFacets(
    openLots.value,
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
/** Attribute facets shown above the grid: contextual defaults plus any expanded batches. */
export const visibleAttrFacets = computed(() => {
  const facets = sidebarFacets.value;
  if (extraAttrLimit.value <= 0) {
    return facets.attrs;
  }
  return allAttrFacets(
    gridView.value.facetCounts,
    storedView.value,
    facets.attrs,
    pinnedAttrsForCategories(storedView.value.categories, getSetting(KEYS.customCategories)),
    extraAttrLimit.value,
  );
});
/** The search that produced the grid: the typed one, or its spelling correction. */
export const effectiveSearch = computed(() =>
  storedView.value.searchRegex ? '' : (gridView.value.correctedSearch ?? storedView.value.search),
);
/** Typeahead suggestions for the text in the search box. */
export const suggestions = computed(() =>
  suggest(
    suggestDraft.value,
    filterFacets.value,
    lots.value.values(),
    clock(EVERY_30_SECONDS),
    exclusionRules.value.filters,
    searchDetails.value,
    storedView.value.searchDescriptions,
  ),
);

/** Remember a search the user settled on, most recent first. */
export function rememberSearch(text: string) {
  const next = rememberSearchList(getSetting(KEYS.recentSearches), text);
  if (next) {
    setSetting(KEYS.recentSearches, next);
  }
}

export const shownRows = computed(() => gridView.value.rows.slice(0, page.value * PAGE_SIZE));
export const gridEntries = computed(() =>
  groupGridRows(gridView.value.rows, storedView.value.sort, getSetting(KEYS.groupItems)),
);
export const shownEntries = computed(() => gridEntries.value.slice(0, page.value * PAGE_SIZE));
export const rowOf = (lot: Lot) =>
  makeRow(lot, pickupName.value, exclusionRules.value, searchDetails.value);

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

/** How long the account's pickup location is reused before asking the site again. */
const PICKUP_TTL = Duration.from({ days: 1 });

/**
 * Keep an open catalog lot in step with `gridView`: if a lot that matched the current filters stops
 * matching (e.g. its item type moved to another category), advance to the next remaining match or
 * close when none are left. Defers while an overlay modal is open on top, and leaves lots that were
 * opened outside the current filtered list alone.
 */
export function watchOpenLot(onClose: () => void): () => void {
  let matchedId: number | null = null;
  let matchedRows: readonly Row[] = [];
  let matchedIndex = -1;

  const reset = () => {
    matchedId = null;
    matchedRows = [];
    matchedIndex = -1;
  };

  return effect(() => {
    const id = openId.value;
    if (id == null || closed.value != null) {
      reset();
      return;
    }
    const rows = gridView.value.rows;
    const index = rows.findIndex(r => r.lot.id === id);
    if (index >= 0) {
      matchedId = id;
      matchedRows = rows;
      matchedIndex = index;
      return;
    }
    if (matchedId !== id) {
      reset();
      return;
    }
    // Wait until any stacked dialog (e.g. TypeCategory, ItemTypeEditor, FiltersModal) closes.
    if (modal.value != null) {
      return;
    }
    const target = nextRemainingLot(
      matchedRows.map(r => r.lot.id),
      matchedIndex,
      rows.map(r => r.lot.id),
    );
    if (target) {
      matchedId = target.id;
      matchedRows = rows;
      matchedIndex = target.index;
      openLotAtIndex(target.id, target.index);
    } else {
      reset();
      onClose();
    }
  });
}

// App initialization

/** Start the app-wide effects; call once. */
export function startApp() {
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
