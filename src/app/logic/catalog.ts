import * as format from '../../shared/format';
import { MAX_TYPE_LENGTH } from '../../shared/itemtype';
import type { HiddenLot, LastVisit } from '../../shared/keys';
import { endsAtMs, type PastClose } from '../../shared/lot';
import { collator } from '../../shared/sortKey';
import { ms } from '../../shared/time';
import type { ViewState } from './view';

export interface PendingTypeEdit {
  lotIds: number[];
  itemType: string;
  seq: number;
}

/** Merge a catalog delta or full reply into the existing lot map. */
export function mergeCatalogLots(
  cur: ReadonlyMap<number, Lot>,
  reply: { full: boolean; ids: number[] | null; lots: Lot[] },
  typeEdits: Iterable<PendingTypeEdit>,
): Map<number, Lot> | null {
  if (!reply.full && !reply.lots.length && (!reply.ids || reply.ids.length === cur.size)) {
    return null;
  }
  const next = new Map(reply.full ? [] : cur);
  if (reply.ids) {
    const keep = reply.ids.toSet();
    next.forEach((_, id) => keep.has(id) || next.delete(id));
  }
  for (const fresh of reply.lots) {
    const mine = cur.get(fresh.id);
    // Keep newer live prices, but take server-owned metadata from the poll.
    if (mine && mine.version > fresh.version) {
      next.set(fresh.id, {
        ...mine,
        ...(fresh.brand !== undefined ? { brand: fresh.brand } : {}),
        ...(fresh.model !== undefined ? { model: fresh.model } : {}),
        ...(fresh.description !== undefined ? { description: fresh.description } : {}),
        ...(fresh.quantity !== undefined ? { quantity: fresh.quantity } : {}),
        firstSeenAt: fresh.firstSeenAt,
        itemType: fresh.itemType,
        pastCloses: fresh.pastCloses,
        groupId: fresh.groupId,
      });
    } else {
      next.set(fresh.id, fresh);
    }
  }
  for (const edit of typeEdits) {
    for (const id of edit.lotIds) {
      const lot = next.get(id);
      if (lot) {
        next.set(id, { ...lot, itemType: edit.itemType });
      }
    }
  }
  return next;
}

/**
 * Merge brand, model, description and quantity fields from catalog lots into the detail caches,
 * preserving existing map references when no entry changes.
 */
export function mergeLotDetails(
  curBrands: ReadonlyMap<number, string | null>,
  curModels: ReadonlyMap<number, string | null>,
  curDescriptions: ReadonlyMap<number, string | null>,
  curQuantities: ReadonlyMap<number, number | null>,
  incoming: Lot[],
): {
  brands: ReadonlyMap<number, string | null>;
  models: ReadonlyMap<number, string | null>;
  descriptions: ReadonlyMap<number, string | null>;
  quantities: ReadonlyMap<number, number | null>;
} {
  let brands: Map<number, string | null> | null = null;
  let models: Map<number, string | null> | null = null;
  let descriptions: Map<number, string | null> | null = null;
  let quantities: Map<number, number | null> | null = null;
  for (const lot of incoming) {
    if (lot.brand !== undefined) {
      const next = lot.brand?.trim() || null;
      const cur = brands ?? curBrands;
      if (!cur.has(lot.id) || cur.get(lot.id) !== next) {
        (brands ??= new Map(curBrands)).set(lot.id, next);
      }
    }
    if (lot.model !== undefined) {
      const next = lot.model?.trim() || null;
      const cur = models ?? curModels;
      if (!cur.has(lot.id) || cur.get(lot.id) !== next) {
        (models ??= new Map(curModels)).set(lot.id, next);
      }
    }
    if (lot.description !== undefined) {
      const next = lot.description?.trim() || null;
      const cur = descriptions ?? curDescriptions;
      if (!cur.has(lot.id) || cur.get(lot.id) !== next) {
        (descriptions ??= new Map(curDescriptions)).set(lot.id, next);
      }
    }
    if (lot.quantity !== undefined) {
      const next = lot.quantity ?? null;
      const cur = quantities ?? curQuantities;
      if (!cur.has(lot.id) || cur.get(lot.id) !== next) {
        (quantities ??= new Map(curQuantities)).set(lot.id, next);
      }
    }
  }
  return {
    brands: brands ?? curBrands,
    models: models ?? curModels,
    descriptions: descriptions ?? curDescriptions,
    quantities: quantities ?? curQuantities,
  };
}

/** Median of a list of prices. */
const median = (xs: number[]) => {
  const s = xs.sortBy(x => x);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * What a lot's past closes say it usually goes for: the median (and min/max) of the recent ones
 * that sold, counting only those in the same condition when there are any.
 */
export function pastPrice(lot: Lot): {
  median: number;
  min: number;
  max: number;
  count: number;
  sameCondition: boolean;
} | null {
  const sold = lot.pastCloses?.recent.filter(c => c.sold) ?? [];
  const same = sold.filter(c => c.condition === lot.condition.display_name);
  const use = same.length ? same : sold;
  if (!use.length) {
    return null;
  }
  const prices = use.map(c => c.price);
  return {
    median: median(prices),
    min: Math.min(...prices),
    max: Math.max(...prices),
    count: use.length,
    sameCondition: same.length > 0,
  };
}

/** Sold price medians grouped by condition, most common condition first. */
export function pastConditionSummary(
  closes: readonly PastClose[],
): { condition: string; median: number; min: number; max: number; count: number }[] {
  const byCondition = new Map<string, number[]>();
  for (const c of closes) {
    if (!c.sold) {
      continue;
    }
    const label = c.condition ?? 'Unknown';
    byCondition.getOrInsertComputed(label, () => []).push(c.price);
  }
  return [...byCondition.entries()]
    .map(([condition, prices]) => ({
      condition,
      median: median(prices),
      min: Math.min(...prices),
      max: Math.max(...prices),
      count: prices.length,
    }))
    .toSorted((a, b) => b.count - a.count || collator.compare(a.condition, b.condition));
}

const STRIPPED_DESC_LINE = /^\s*(?:quantity|lot number|brand|model)\s*:.*$/i;

/**
 * Remove boilerplate Quantity/Lot Number/Brand/Model lines from a lot description and tidy blank
 * lines.
 */
export function cleanDescription(description: string): string {
  return description
    .split(/\r?\n/)
    .filter(line => !STRIPPED_DESC_LINE.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** One past close as a line of text. */
export const pastCloseText = (c: PastClose) =>
  `${c.sold ? format.dollars(c.price) : 'no sale'}${c.final ? '' : ' (last seen)'} · ${c.condition ?? 'Unknown'} · ${format.shortDate(c.endsAt)}`;

/** Validate an item type name before saving. */
export function itemTypeError(name: string): string | null {
  if (!name.trim()) {
    return 'Item type is required';
  }
  return name.length > MAX_TYPE_LENGTH ? `Use at most ${MAX_TYPE_LENGTH} characters` : null;
}

/** Sorted distinct item types currently in the catalog. */
export function itemTypeSuggestions(lots: Iterable<Lot>): string[] {
  return Iterator.from(lots)
    .flatMap(l => (l.itemType ? [l.itemType] : []))
    .toUnique()
    .toSorted(collator.compare);
}

/** Before any visit was recorded, lots with more than this left are taken to be new. */
const FIRST_VISIT_NEW_LEFT = Duration.from({ days: 2 });

/**
 * With no previous visit, start just before the earliest-seen lot that still has over
 * FIRST_VISIT_NEW_LEFT to go.
 */
export function firstVisitSince(lots: Iterable<Lot>, now: number): number {
  const newAfter = now + ms(FIRST_VISIT_NEW_LEFT);
  const first = Iterator.from(lots)
    .filter(l => endsAtMs(l) > newAfter)
    .reduce<number | null>((min, l) => Math.min(min ?? Infinity, l.firstSeenAt ?? 0), null);
  if (first == null) {
    return now;
  }
  return Math.max(0, first - 1);
}

function parseVisit(stored: LastVisit | number | null): LastVisit | null {
  if (typeof stored === 'number') {
    return { since: stored, at: stored };
  }
  if (stored && typeof stored.since === 'number' && typeof stored.at === 'number') {
    return stored;
  }
  return null;
}

/**
 * Resolve the current visit window: keep `since` across reloads and short gaps within `gap` so
 * "New" badges don't vanish when refreshing, and advance `since` only after a real gap away.
 */
export function resolveVisit(
  stored: LastVisit | number | null,
  lots: Iterable<Lot>,
  now: number,
  gap: Duration,
): LastVisit {
  const prev = parseVisit(stored);
  if (!prev) {
    return { since: firstVisitSince(lots, now), at: now };
  }
  if (now - prev.at < ms(gap)) {
    return { since: prev.since, at: now };
  }
  return { since: prev.at, at: now };
}

/** Next view state after excluding an item type from the grid. */
export function hideItemTypeView(view: ViewState, type: string): ViewState {
  const key = type.toLowerCase();
  let excludedTypes = view.excludedTypes;
  if (!excludedTypes.includes(key)) {
    excludedTypes = [...excludedTypes, key];
  }
  const types = view.types.filter(t => t !== key);
  return { ...view, types, excludedTypes };
}

/** Next view state after removing an item type from view-level exclusions. */
export function unhideItemTypeView(view: ViewState, type: string): ViewState {
  const key = type.trim().toLowerCase();
  const excludedTypes = view.excludedTypes.filter(t => t.trim().toLowerCase() !== key);
  return excludedTypes.length === view.excludedTypes.length ? view : { ...view, excludedTypes };
}

/** Add an item type to the global filter list, normalized to lowercase and deduplicated. */
export function addFilterType(filterTypes: string[], type: string): string[] {
  const key = type.trim().toLowerCase();
  if (!key || filterTypes.includes(key)) {
    return filterTypes;
  }
  return [...filterTypes, key];
}

/** Remove an item type from the global filter list (case-insensitive). */
export function removeFilterType(filterTypes: string[], type: string): string[] {
  const key = type.trim().toLowerCase();
  const next = filterTypes.filter(t => t.trim().toLowerCase() !== key);
  return next.length === filterTypes.length ? filterTypes : next;
}

/** Toggle a lot in the hidden-lots map. */
export function toggleHiddenLot(
  hidden: Record<string, HiddenLot>,
  lot: Lot,
  now = Date.now(),
): Record<string, HiddenLot> {
  const { [lot.id]: wasHidden, ...rest } = hidden;
  if (wasHidden) {
    return rest;
  }
  return {
    ...rest,
    [lot.id]: { ts: now },
  };
}

/** Add a search to the recent-searches list, deduplicated case-insensitively and capped. */
export function rememberSearchList(recent: string[], text: string, limit = 8): string[] | null {
  const q = text.trim();
  if (!q) {
    return null;
  }
  const rest = recent.filter(s => s.toLowerCase() !== q.toLowerCase());
  return [q, ...rest].slice(0, limit);
}

/**
 * Filter similar lots to those still open and different from `currentId`, preferring catalog
 * copies.
 */
export function openSimilarLots(
  similar: Lot[],
  currentId: number,
  lookup: (id: number) => Lot | undefined,
  now: number,
): Lot[] {
  return similar.map(l => lookup(l.id) ?? l).filter(l => l.id !== currentId && endsAtMs(l) > now);
}
