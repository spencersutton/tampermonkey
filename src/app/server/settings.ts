// Reactive access to settings. Shared settings live only on the server;
// browser-only UI settings use localStorage.
import { batch, signal, type Signal } from '@preact/signals';

import {
  DEFAULT_NEW_HOURS,
  DEFAULT_SYNC_MINUTES,
  DEFAULT_TITLE_LINES,
} from '../../shared/constants';
import type { FilterRule } from '../../shared/filters';
import { KEYS, SERVER_KEYS, type CustomCategory } from '../../shared/keys';
import type { RuleSort } from '../logic/filtersModal';
import type { SavedSearch } from '../logic/savedSearches';

/** Value returned for each setting when nothing has been saved yet. */
export const DEFAULTS = {
  [KEYS.filters]: [] as FilterRule[],
  [KEYS.filterOn]: true,
  [KEYS.removeFiltered]: false,
  [KEYS.collapsed]: {} as Record<string, boolean>,
  [KEYS.syncMinutes]: DEFAULT_SYNC_MINUTES,
  [KEYS.view]: null as unknown,
  [KEYS.savedSearches]: [] as SavedSearch[],
  [KEYS.accountPickup]: null as { id: number | null; name: string | null; at: number } | null,
  [KEYS.customCategories]: [] as CustomCategory[],
  [KEYS.lastCategory]: null as string | null,
  [KEYS.lastFilter]: null as string | null,
  [KEYS.filterSort]: 'matches' as RuleSort,
  [KEYS.titleLines]: DEFAULT_TITLE_LINES,
  [KEYS.newHours]: DEFAULT_NEW_HOURS,
  [KEYS.groupItems]: true,
  [KEYS.recentSearches]: [] as string[],
  [KEYS.alertsEnabled]: false,
};

export type Key = keyof typeof DEFAULTS;
type Value<K extends Key> = (typeof DEFAULTS)[K];

const PREFIX = 'tlx:';
const serverKeys = new Set<Key>(SERVER_KEYS);

function load(key: Key): unknown {
  if (serverKeys.has(key)) {
    return DEFAULTS[key];
  }
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw == null) {
      return DEFAULTS[key];
    }
    return JSON.parse(raw);
  } catch {
    return DEFAULTS[key]; // storage blocked (private mode) or a corrupt value
  }
}

function store(key: Key, value: unknown) {
  if (serverKeys.has(key)) {
    return;
  }
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // storage full or blocked: the value still lives in memory for this tab
  }
}

/** Server settings are held in memory; browser settings load from localStorage. */
const signals = new Map<Key, Signal<unknown>>();

function setting(key: Key): Signal<unknown> {
  return signals.getOrInsertComputed(key, () => signal(load(key)));
}

/**
 * Read a setting (or its default). Read in a component or computed, it re-runs them when the
 * setting changes in this tab.
 */
export function getSetting<K extends Key>(key: K): Value<K> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return setting(key).value as Value<K>;
}

type SaveHook = (entries: readonly (readonly [Key, unknown])[]) => void;
/**
 * Called with the settings each save changes here (source.ts persists shared ones to the server,
 * one request per call).
 */
let onSave: SaveHook = () => {};
export const setSaveHook = (fn: SaveHook) => void (onSave = fn);

/** Store a setting without calling the save hook (for values from the server). */
export function applySetting<K extends Key>(key: K, value: Value<K>) {
  setting(key).value = value;
  store(key, value);
}

/** Save a setting. */
export function setSetting<K extends Key>(key: K, value: Value<K>) {
  applySetting(key, value);
  onSave([[key, value]]);
}

/** Save several settings together, so shared ones reach the server (and other devices) at once. */
export function setSettings(entries: readonly (readonly [Key, unknown])[]) {
  batch(() => {
    for (const [key, value] of entries) {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      applySetting(key, value as never);
    }
  });
  onSave(entries);
}

/** Read a setting and a typed setter for it. */
export function useSetting<K extends Key>(key: K): [Value<K>, (value: Value<K>) => void] {
  return [getSetting(key), value => setSetting(key, value)];
}
