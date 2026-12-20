// IndexedDB cache for the open catalog, synced settings, and brand ratings so
// reloads render immediately and fetch only incremental `?since=<seq>` deltas.
import type { BrandRating } from '../../shared/brandRatings';
import { SERVER_KEYS } from '../../shared/keys';

const DB_NAME = 'tlx-cache';
const STORE_NAME = 'state';
const RECORD_KEY = 'catalog';
const CACHE_VERSION = 3;

export interface CachedCatalog {
  v: number;
  seq: number;
  fetchedAt: number | null;
  lots: Lot[];
  settingsRev: number;
  settings: Record<string, unknown>;
  brandRatings: BrandRating[];
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return (dbPromise ??= new Promise<IDBDatabase | null>(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE_NAME)) {
          req.result.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidCache(value: unknown): value is CachedCatalog {
  if (!isRecord(value)) {
    return false;
  }
  const settings = value['settings'];
  return (
    value['v'] === CACHE_VERSION &&
    typeof value['seq'] === 'number' &&
    value['seq'] > 0 &&
    Array.isArray(value['lots']) &&
    value['lots'].length > 0 &&
    typeof value['settingsRev'] === 'number' &&
    isRecord(settings) &&
    SERVER_KEYS.every(key => Object.hasOwn(settings, key)) &&
    Array.isArray(value['brandRatings'])
  );
}

/** Read the last persisted catalog + settings snapshot, or null if unavailable. */
export async function readCatalogCache(): Promise<CachedCatalog | null> {
  const db = await openDb();
  if (!db) {
    return null;
  }
  return new Promise<CachedCatalog | null>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(RECORD_KEY);
      req.onsuccess = () => resolve(isValidCache(req.result) ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Persist the current catalog + settings snapshot for instant startup on reload. */
export async function writeCatalogCache(data: Omit<CachedCatalog, 'v'>): Promise<void> {
  const db = await openDb();
  if (!db) {
    return;
  }
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ v: CACHE_VERSION, ...data }, RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** Clear cached catalog data (e.g. when locking the app). */
export async function clearCatalogCache(): Promise<void> {
  const db = await openDb();
  if (!db) {
    return;
  }
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
