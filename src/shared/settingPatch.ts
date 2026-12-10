// Shared settings are saved as changes rather than whole values, so two devices editing the same
// setting at once (hiding different lots, say) both keep their edits. The app diffs its new value
// against the one it last got from the server; the server applies that diff to whatever it holds
// now.
import { dequal } from 'dequal';

import { KEYS } from './keys';

/**
 * How a setting is merged: `record` by key (hidden lots), `set` of strings, `list` of objects by id
 * (kept in order, new ones last); anything else is replaced whole.
 */
type Kind = 'record' | 'set' | 'list';

const KINDS: Readonly<Record<string, Kind>> = {
  [KEYS.hidden]: 'record',
  [KEYS.words]: 'set',
  [KEYS.filterTypes]: 'set',
  [KEYS.hiddenCategories]: 'set',
  [KEYS.savedSearches]: 'list',
  [KEYS.customCategories]: 'list',
};

/** Replace the whole value, or upsert and remove entries by id. */
export type SettingPatch = { value: unknown } | { put: [string, unknown][]; remove: string[] };

/** An entry's id within a list: saved searches have one; custom categories fall back to a name. */
function listId(item: unknown): string {
  if (item && typeof item === 'object') {
    const { id, name } = item as { id?: unknown; name?: unknown };
    if (typeof id === 'string') {
      return id;
    }
    if (typeof name === 'string') {
      return name;
    }
  }
  return JSON.stringify(item);
}

function entries(kind: Kind, value: unknown): Map<string, unknown> {
  if (kind === 'record') {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? new Map(Object.entries(value))
      : new Map();
  }
  if (!Array.isArray(value)) {
    return new Map();
  }
  return kind === 'set'
    ? new Map(value.map(v => [String(v), v] as const))
    : new Map(value.map(v => [listId(v), v] as const));
}

function fromEntries(kind: Kind, map: Map<string, unknown>): unknown {
  return kind === 'record' ? Object.fromEntries(map) : [...map.values()];
}

/** The change from `base` to `next`, or null when there is none. */
export function diffSetting(key: string, base: unknown, next: unknown): SettingPatch | null {
  if (dequal(base, next)) {
    return null;
  }
  const kind = KINDS[key];
  if (!kind) {
    return { value: next };
  }
  const before = entries(kind, base);
  const after = entries(kind, next);
  return {
    put: after
      .entries()
      .filter(([id, v]) => !before.has(id) || !dequal(before.get(id), v))
      .toArray(),
    remove: before
      .keys()
      .filter(id => !after.has(id))
      .toArray(),
  };
}

/** `current` with the patch applied (entries put in place, new ones at the end). */
export function applySettingPatch(key: string, current: unknown, patch: SettingPatch): unknown {
  const kind = KINDS[key];
  if ('value' in patch || !kind) {
    return 'value' in patch ? patch.value : current;
  }
  const map = entries(kind, current);
  for (const id of patch.remove) {
    map.delete(id);
  }
  for (const [id, v] of patch.put) {
    map.set(id, v);
  }
  return fromEntries(kind, map);
}

/** Whether a request body is a well-formed patch. */
export function isSettingPatch(v: unknown): v is SettingPatch {
  if (!v || typeof v !== 'object') {
    return false;
  }
  if ('value' in v) {
    return true;
  }
  const { put, remove } = v as { put?: unknown; remove?: unknown };
  return (
    Array.isArray(put) &&
    put.every(e => Array.isArray(e) && e.length === 2 && typeof e[0] === 'string') &&
    Array.isArray(remove) &&
    remove.every(id => typeof id === 'string')
  );
}
