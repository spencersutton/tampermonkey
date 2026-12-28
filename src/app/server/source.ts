// Catalog source for the web app, which the tlx server (src/server/) serves:
// the server pulls the full catalog, stores it, and records when each lot was
// first seen; this module fetches what changed and syncs shared SERVER_KEYS settings.
import { batch, signal } from '@preact/signals';
import { dequal } from 'dequal';

import { SERVER_KEYS } from '../../shared/keys';
import { diffSetting, type SettingPatch } from '../../shared/settingPatch';
import { ms } from '../../shared/time';
import { newlyOutbid } from '../logic/bid';
import { mergeCatalogLots, mergeServerLot, type PendingTypeEdit } from '../logic/catalog';
import { errorMessage } from '../logic/util';
import { notifyOutbid } from './alerts';
import {
  fetchBrandRatings,
  fetchCatalog,
  fetchPastCloses,
  fetchReviews,
  fetchServerSettings,
  removeManualAttr,
  requestPull,
  saveItemType,
  saveLotInfo,
  saveManualAttr,
  patchServerSettings,
  type CatalogReply,
  type LotInfoReply,
  type ManualAttrReply,
  type PullStatus,
} from './api';
import { authReady, onAuthChange } from './auth';
import {
  error,
  fetchedAt,
  getBrandRatingRows,
  loaded,
  lots,
  progress,
  setBrandRatings,
  syncMetadataFromCatalog,
  updateItemType,
  updateManualAttrs,
} from './catalog';
import { clearCatalogCache, readCatalogCache, writeCatalogCache } from './catalogCache';
import { setReviews } from './reviews';
import { applySetting, DEFAULTS, getSetting, setSaveHook, type Key } from './settings';
import { toast } from './toast';

export { fetchPastCloses };

/** Poll interval while a pull is running (for the progress bar), while visible, and while hidden. */
const POLL_PULLING = Duration.from({ seconds: 2 });
const POLL_VISIBLE = Duration.from({ seconds: 15 });
const POLL_HIDDEN = Duration.from({ minutes: 1 });
/** How soon to poll after asking for a pull, so the progress bar shows up. */
const POLL_AFTER_REQUEST = Duration.from({ milliseconds: 500 });

/** Last catalog sequence applied here (0 = have nothing). */
let seq = 0;
/** When the server allows the next pull, in our clock. */
let nextAt = 0;
/** Local corrections not yet included in a catalog poll; protect them from an older in-flight reply. */
const typeEdits = new Map<number, PendingTypeEdit>();
const attrEdits = new Map<number, ManualAttrReply['lots'][number] & { seq: number }>();
const lotInfoEdits = new Map<number, { lot: Lot; seq: number }>();

/** Take the server's pull status. */
function applyStatus(s: PullStatus) {
  const skew = s.now - Date.now(); // server clock minus ours
  const next = s.nextPullAt - skew;
  const fetched = s.meta.fetchedAt || null;
  batch(() => {
    nextAt = next;
    fetchedAt.value = fetched;
    progress.value = s.progress;
    error.value = s.error;
  });
}

/** Merge a catalog reply into memory, alerting for lots it shows you were outbid on. */
export function applyCatalog(r: CatalogReply) {
  const before = lots.peek();
  batch(() => {
    applyStatus(r);
    if (r.lots.length) {
      syncMetadataFromCatalog(r.lots);
    }
    for (const [id, edit] of typeEdits) {
      if (r.seq >= edit.seq) {
        typeEdits.delete(id);
      }
    }
    const next = mergeCatalogLots(lots.peek(), r, typeEdits.values());
    for (const [id, edit] of attrEdits) {
      if (r.seq >= edit.seq) {
        attrEdits.delete(id);
      }
    }
    for (const [id, edit] of lotInfoEdits) {
      if (r.seq >= edit.seq) {
        lotInfoEdits.delete(id);
      }
    }
    if (next) {
      const reapplied: Lot[] = [];
      for (const [id, edit] of lotInfoEdits) {
        const cur = next.get(id);
        if (cur) {
          const merged = mergeServerLot(cur, edit.lot);
          next.set(id, merged);
          reapplied.push(merged);
        }
      }
      if (reapplied.length) {
        syncMetadataFromCatalog(reapplied);
      }
      updateManualAttrs(next, attrEdits.values());
      lots.value = next;
    }
    seq = r.seq;
    loaded.value = true;
  });
  // The websocket reports outbids only while connected (iOS suspends background tabs).
  for (const lot of newlyOutbid(
    before,
    lots.peek(),
    r.lots.map(l => l.id),
  )) {
    notifyOutbid(lot);
  }
  if (r.full || r.lots.length || r.ids) {
    scheduleCacheSave();
  }
}

/** Report a failed request in the status bar. Signals ignore unchanged values. */
function setServerError(err: unknown) {
  batch(() => {
    error.value = errorMessage(err);
    loaded.value = true;
  });
}

let pollTimer: ReturnType<typeof setTimeout> | number | undefined;
let polling: Promise<void> | null = null;

const schedule = (fn: () => void, wait: Duration) =>
  typeof window === 'undefined' ? setTimeout(fn, ms(wait)) : window.setTimeout(fn, ms(wait));

function scheduleNextPoll() {
  const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
  let wait = visible ? POLL_VISIBLE : POLL_HIDDEN;
  if (progress.peek()) {
    wait = POLL_PULLING;
  }
  pollTimer = schedule(() => void poll(), wait);
}

/** Fetch catalog changes, load settings at startup, then schedule the next poll. */
function poll(): Promise<void> {
  return (polling ??= (async () => {
    clearTimeout(pollTimer);
    try {
      await authReady();
      if (!settingsLoaded.peek()) {
        const catalogDone = fetchCatalog(seq).then(r => {
          applyCatalog(r);
          return r;
        });
        const [r] = await Promise.all([catalogDone, loadSettings()]);
        if (typeof r.settingsRev === 'number' && r.settingsRev > settingsRev) {
          await loadSettings(r.settingsRev);
        }
        markSettingsReady();
      } else {
        const r = await fetchCatalog(seq);
        applyCatalog(r);
        await loadSettings(r.settingsRev);
      }
    } catch (err) {
      setServerError(err);
    } finally {
      polling = null;
      scheduleNextPoll();
    }
  })());
}

/**
 * Re-fetch the entire catalog, shared settings, brand ratings, and reviews, bypassing both the
 * browser's IndexedDB snapshot and the server's in-memory full-catalog cache.
 */
export async function forceResync(): Promise<void> {
  if (polling) {
    await polling;
  }
  clearTimeout(pollTimer);
  const run = (async () => {
    try {
      await authReady();
      await clearCatalogCache();
      const [catalogReply, , ratings, reviews] = await Promise.all([
        fetchCatalog(0, true),
        loadSettings(undefined, true),
        fetchBrandRatings(),
        fetchReviews(),
      ]);
      batch(() => {
        setBrandRatings(ratings);
        setReviews(reviews);
        applyCatalog(catalogReply);
      });
      toast('good', 'Catalog resynced.');
    } catch (err) {
      setServerError(err);
      toast('bad', `Resync failed: ${errorMessage(err)}`);
    } finally {
      polling = null;
      scheduleNextPoll();
    }
  })();
  polling = run;
  return run;
}

/** The Refresh button: ask the server to pull now; it refuses if the interval hasn't passed. */
export async function pullCatalog() {
  try {
    applyStatus(await requestPull());
    schedule(() => void poll(), POLL_AFTER_REQUEST);
  } catch (err) {
    setServerError(err);
  }
}

/** When the next full pull is allowed. */
export const nextPullAt = () => nextAt;

/** Persist an item correction and update cards, sorting and category matching immediately. */
export async function setItemType(lotId: number, itemType: string): Promise<string> {
  const reply = await saveItemType(lotId, itemType);
  typeEdits.delete(lotId);
  typeEdits.set(lotId, { lotIds: reply.lotIds, itemType: reply.itemType, seq: reply.seq });
  updateItemType(reply.lotIds, reply.itemType);
  return reply.itemType;
}

function applyManualAttrReply(reply: ManualAttrReply) {
  if (reply.seq <= seq) {
    return;
  }
  const updates = reply.lots.filter(lot => (attrEdits.get(lot.id)?.seq ?? 0) < reply.seq);
  if (!updates.length) {
    return;
  }
  for (const lot of updates) {
    attrEdits.set(lot.id, { ...lot, seq: reply.seq });
  }
  const next = new Map(lots.peek());
  updateManualAttrs(next, updates);
  lots.value = next;
}

/** Persist a manually added attribute and update matching open lots immediately. */
export async function addManualAttr(lotId: number, name: string, value: string): Promise<void> {
  const reply = await saveManualAttr(lotId, name, value);
  applyManualAttrReply(reply);
}

/** Delete a manually added attribute and update matching open lots immediately. */
export async function deleteManualAttr(lotId: number, name: string, value: string): Promise<void> {
  const reply = await removeManualAttr(lotId, name, value);
  applyManualAttrReply(reply);
}

/**
 * Persist a lot's edited title, brand, and model and update the catalog and detail caches
 * immediately.
 */
export async function setLotInfo(
  lotId: number,
  title: string,
  brand: string | null,
  model: string | null,
): Promise<LotInfoReply> {
  const reply = await saveLotInfo(lotId, title, brand, model);
  if (reply.lot && reply.seq > seq && (lotInfoEdits.get(lotId)?.seq ?? 0) <= reply.seq) {
    lotInfoEdits.set(lotId, { lot: reply.lot, seq: reply.seq });
    batch(() => {
      const next = new Map(lots.peek());
      const cur = next.get(lotId);
      if (cur) {
        const merged = mergeServerLot(cur, reply.lot!);
        next.set(lotId, merged);
        syncMetadataFromCatalog([merged]);
        lots.value = next;
      }
    });
    scheduleCacheSave();
  }
  return reply;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
const serverKeys = new Set<Key>(SERVER_KEYS);
/** Whether the server's settings have been loaded into this tab. */
export const settingsLoaded = signal(false);
let markSettingsReady: () => void;
/** Resolves once settings and the initial catalog have loaded. */
export const settingsReady = new Promise<void>(resolve => (markSettingsReady = resolve));
/** Last server settings revision applied here. */
let settingsRev = 0;
/** Per-key serialized save queues so rapid edits land in order and don't race with polling. */
const pendingSaves = new Map<Key, { count: number; tail: Promise<void>; base: unknown }>();
let completedSaves = 0;
/** Each shared setting as the server last reported it; saves send their change from this. */
const synced = new Map<Key, unknown>();

/**
 * Persist shared settings in one request (serialized per key, so a batch waits for earlier saves of
 * any of its keys) without keeping a browser copy or retry queue. Only the change since the last
 * synced value is sent, and the server merges it into what it holds, so edits made meanwhile on
 * another device survive.
 */
function sendSettings(values: readonly (readonly [Key, unknown])[]): Promise<void> {
  const keys = values.map(([key]) => key);
  const entries = keys.map(key =>
    pendingSaves.getOrInsertComputed(key, () => ({
      count: 0,
      tail: Promise.resolve(),
      base: synced.has(key) ? synced.get(key) : DEFAULTS[key],
    })),
  );
  for (const entry of entries) {
    entry.count += 1;
  }
  const run = async () => {
    try {
      const patches: Record<string, SettingPatch> = {};
      for (const [index, [key, value]] of values.entries()) {
        const patch = diffSetting(key, entries[index]!.base, value);
        if (patch) {
          patches[key] = patch;
        }
      }
      if (Object.keys(patches).length) {
        const res = await patchServerSettings(patches);
        completedSaves++;
        if (typeof res.rev === 'number' && res.rev === settingsRev + 1) {
          settingsRev = res.rev;
        }
        for (const [index, [key, value]] of values.entries()) {
          if (res.values && Object.hasOwn(res.values, key)) {
            synced.set(key, res.values[key]);
            entries[index]!.base = value;
          }
        }
        scheduleCacheSave();
      }
      batch(() => {
        for (const [index, [key, value]] of values.entries()) {
          if (entries[index]!.count !== 1 || !synced.has(key)) {
            continue;
          }
          const saved = synced.get(key);
          // Show what the merge kept from other devices, unless this tab has changed it again since.
          if (dequal(getSetting(key), value) && !dequal(saved, value)) {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion
            applySetting(key, saved as never);
          }
        }
      });
    } catch (err) {
      toast(
        'bad',
        `Couldn’t save ${keys.join(', ')}: ${errorMessage(err)}. This change has not been saved.`,
      );
    } finally {
      for (const [i, key] of keys.entries()) {
        entries[i]!.count -= 1;
        if (entries[i]!.count === 0) {
          pendingSaves.delete(key);
        }
      }
    }
  };
  const prior = Promise.all(entries.map(entry => entry.tail));
  const next = prior.then(run, run);
  for (const entry of entries) {
    entry.tail = next;
  }
  return next;
}

const CACHE_SAVE_DELAY = Duration.from({ milliseconds: 500 });
let cacheTimer: ReturnType<typeof setTimeout> | number | undefined;

/** Debounced persistence of catalog + settings + brand ratings to IndexedDB. */
function scheduleCacheSave() {
  if (typeof indexedDB === 'undefined' || seq <= 0 || !settingsLoaded.peek()) {
    return;
  }
  clearTimeout(cacheTimer);
  cacheTimer = schedule(() => {
    const settings: Record<string, unknown> = {};
    for (const key of SERVER_KEYS) {
      if (synced.has(key)) {
        settings[key] = synced.get(key);
      }
    }
    void writeCatalogCache({
      seq,
      fetchedAt: fetchedAt.peek(),
      lots: [...lots.peek().values()],
      settingsRev,
      settings,
      brandRatings: getBrandRatingRows(),
    });
  }, CACHE_SAVE_DELAY);
}

/**
 * Read shared settings from the server at startup, and pull incremental updates whenever another
 * device bumps `settingsRev`.
 */
async function loadSettings(targetRev?: number, force = false) {
  if (!settingsLoaded.peek() || force) {
    const r = await fetchServerSettings(0);
    const values = SERVER_KEYS.map(
      key => [key, Object.hasOwn(r.values, key) ? r.values[key] : DEFAULTS[key]] as const,
    );
    const toApply = force ? values.filter(([key]) => !pendingSaves.has(key)) : values;
    batch(() => {
      for (const [key, value] of toApply) {
        synced.set(key, value);
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        applySetting(key, value as never);
      }
      settingsLoaded.value = true;
    });
    if (toApply.length === values.length) {
      settingsRev = r.rev ?? 0;
    }
    scheduleCacheSave();
    return;
  }
  if (typeof targetRev !== 'number' || targetRev === settingsRev) {
    return;
  }
  const before = completedSaves;
  const r = await fetchServerSettings(settingsRev);
  if (completedSaves !== before) {
    return;
  }
  const updates = SERVER_KEYS.filter(key => Object.hasOwn(r.values, key));
  const toApply = updates.filter(key => !pendingSaves.has(key));
  batch(() => {
    for (const key of toApply) {
      synced.set(key, r.values[key]);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      applySetting(key, r.values[key] as never);
    }
  });
  if (toApply.length === updates.length) {
    settingsRev = r.rev ?? targetRev;
  }
  scheduleCacheSave();
}

/** Hydrate memory from the last IndexedDB snapshot so reloads render immediately. */
async function hydrateFromCache(): Promise<void> {
  const cached = await readCatalogCache();
  if (!cached || settingsLoaded.peek() || seq > 0) {
    return;
  }
  const nextLots = new Map(cached.lots.map(lot => [lot.id, lot]));
  const settingValues = SERVER_KEYS.map(
    key =>
      [key, Object.hasOwn(cached.settings, key) ? cached.settings[key] : DEFAULTS[key]] as const,
  );
  batch(() => {
    if (cached.brandRatings.length && !getBrandRatingRows().length) {
      setBrandRatings(cached.brandRatings);
    }
    fetchedAt.value = cached.fetchedAt;
    syncMetadataFromCatalog(cached.lots);
    lots.value = nextLots;
    loaded.value = true;
    for (const [key, value] of settingValues) {
      synced.set(key, value);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      applySetting(key, value as never);
    }
    settingsLoaded.value = true;
  });
  seq = cached.seq;
  settingsRev = cached.settingsRev;
  markSettingsReady();
}

/** Start catalog polling and server-backed setting saves. */
export function startCatalog() {
  setSaveHook(entries => {
    const shared = entries.filter(([key]) => serverKeys.has(key));
    if (shared.length) {
      void sendSettings(shared);
    }
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void poll();
      }
    });
  }
  // A new login (or logout) changes what the server's pulls will see; check in now.
  onAuthChange(() => void poll());
  if (typeof indexedDB !== 'undefined') {
    void hydrateFromCache().finally(() => void poll());
  } else {
    void poll();
  }
}
