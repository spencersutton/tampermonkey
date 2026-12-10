// Settings keys (server-only for SERVER_KEYS, otherwise browser-local).
import { SITE } from './constants';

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
  savedSearches: 'tlxSavedSearches', // SavedSearch[] (see app/logic/savedSearches.ts)
  accountPickup: 'tlxAccountPickup', // { id, name, at } – pickup location from the account, cached a day
  customCategories: 'tlxCustomCategories', // CustomCategory[] – item types that move lots into a category of their own
  hiddenCategories: 'tlxHiddenCategories', // string[] – category values (any level) hidden, with their subcategories, from "All categories"
  lastCategory: 'tlxLastCategory', // last category used or created in this browser
  titleLines: 'tlxTitleLines', // number – lines of a lot title shown in the grid before it's cut off; 0 = no limit
  recentSearches: 'tlxRecentSearches', // string[] – searches typed in this browser, most recent first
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
] as const;

export interface HiddenLot {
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
  pinnedAttrs?: string[];
}

/** A lot's page on the real site (absolute, since the web app runs on another origin). */
export const lotHref = (auctionPeriod: string, id: number) => `${SITE}/lots/${auctionPeriod}/${id}`;
