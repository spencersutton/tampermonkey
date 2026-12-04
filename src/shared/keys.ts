// Settings keys (server-only for SERVER_KEYS, otherwise browser-local).
import type { SavedSearch } from '../app/logic/view';
import { DEFAULT_SYNC_MINUTES, DEFAULT_TITLE_LINES, SITE } from './constants';

export const KEYS = {
  hidden: 'hiddenLots', // { [lotId]: { ts } }
  words: 'filterWords', // string[]
  filterTypes: 'filterTypes', // string[] – item types filtered out globally, like filterWords
  filterOn: 'filterEnabled', // boolean
  showHidden: 'showHidden', // boolean
  removeFiltered: 'removeFiltered', // boolean – drop filtered lots entirely instead of graying out
  collapsed: 'collapsedLists', // { words: boolean, filterTypes: boolean, hidden: boolean }
  syncMinutes: 'tlxSyncMinutes', // number – minimum minutes between full catalog pulls
  view: 'tlxView', // persisted catalog view state (sort, filters)
  savedSearches: 'tlxSavedSearches', // SavedSearch[] (see app/view.ts)
  accountPickup: 'tlxAccountPickup', // { id, name, at } – pickup location from the account, cached a day
  customCategories: 'tlxCustomCategories', // CustomCategory[] – item types that move lots into a category of their own
  hiddenCategories: 'tlxHiddenCategories', // string[] – category values (any level) hidden, with their subcategories, from "All categories"
  pinnedAttrs: 'tlxPinnedAttrs', // string[] – canonical lowercase attribute group keys always shown in the attribute bar
  lastCategory: 'tlxLastCategory', // last category used or created in this browser
  titleLines: 'tlxTitleLines', // number – lines of a lot title shown in the grid before it's cut off; 0 = no limit
  lastVisit: 'tlxLastVisit', // LastVisit | number | null – current visit window; lots first seen since `since` get a "New" badge
  recentSearches: 'tlxRecentSearches', // string[] – searches typed in this browser, most recent first
  itemNotes: 'itemNotes', // { [noteKey]: ItemNote } – personal notes and target max bids
  alertsEnabled: 'tlxAlertsEnabled', // boolean – browser notifications for outbid / ending-soon lots (per browser)
} as const;

/**
 * Settings the web app keeps on the tlx server, so every device using it shares them. The rest stay
 * per browser.
 */
export const SERVER_KEYS = [
  KEYS.hidden,
  KEYS.words,
  KEYS.filterTypes,
  KEYS.filterOn,
  KEYS.showHidden,
  KEYS.removeFiltered,
  KEYS.syncMinutes, // the server's own pull interval
  KEYS.savedSearches,
  KEYS.customCategories,
  KEYS.hiddenCategories,
  KEYS.pinnedAttrs,
  KEYS.lastVisit,
  KEYS.itemNotes,
] as const;

export interface LastVisit {
  since: number; // epoch ms – lots first seen after this count as new during the current visit
  at: number; // epoch ms – when the current visit was last active
}

export interface HiddenLot {
  ts: number;
}

export interface ItemNote {
  note: string;
  targetMaxBid?: number | null;
  ts: number;
}

/**
 * A category of my own: lots whose item type is one of `types` go in it instead of their site
 * category. Optional `parent` nests it under a site category (its value, e.g. `"tools"`) or another
 * custom category (`"custom:<id>"`). A category without matches can head a group of child
 * categories.
 */
export interface CustomCategory {
  id?: string;
  name: string;
  parent?: string;
  types: string[];
}

/** Value returned for each setting when nothing has been saved yet. */
export const DEFAULTS = {
  [KEYS.hidden]: {} as Record<string, HiddenLot>,
  [KEYS.words]: [] as string[],
  [KEYS.filterTypes]: [] as string[],
  [KEYS.filterOn]: true,
  [KEYS.showHidden]: false,
  [KEYS.removeFiltered]: false,
  [KEYS.collapsed]: { words: false, filterTypes: false, hidden: false } as Record<string, boolean>,
  [KEYS.syncMinutes]: DEFAULT_SYNC_MINUTES,
  [KEYS.view]: null as unknown,
  [KEYS.savedSearches]: [] as SavedSearch[],
  [KEYS.accountPickup]: null as { id: number | null; name: string | null; at: number } | null,
  [KEYS.customCategories]: [] as CustomCategory[],
  [KEYS.hiddenCategories]: [] as string[],
  [KEYS.pinnedAttrs]: [] as string[],
  [KEYS.lastCategory]: null as string | null,
  [KEYS.titleLines]: DEFAULT_TITLE_LINES,
  [KEYS.lastVisit]: null as LastVisit | number | null,
  [KEYS.recentSearches]: [] as string[],
  [KEYS.itemNotes]: {} as Record<string, ItemNote>,
  [KEYS.alertsEnabled]: false,
};

/** A lot's page on the real site (absolute, since the web app runs on another origin). */
export const lotHref = (auctionPeriod: string, id: number) => `${SITE}/lots/${auctionPeriod}/${id}`;
