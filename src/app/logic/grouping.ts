// Same-item listings for the lot detail popup and catalog grid grouping.

import * as format from '../../shared/format';
import { isLotItemType } from '../../shared/itemtype';
import { endsAtMs } from '../../shared/lot';
import type { ItemDetails } from '../../shared/names';
import { makeRow, type Exclusions, type Row } from './rows';
import type { ViewState } from './viewState';

/** Sort modes that naturally place identical items next to each other. */
export const GROUPED_SORTS: ReadonlySet<ViewState['sort']> = new Set([
  'brand-model-asc',
  'item-type-asc',
  'retail-desc',
  'title-asc',
  'title-desc',
]);

export const isGroupedSort = (sort: ViewState['sort']): boolean => GROUPED_SORTS.has(sort);

export type GridEntry =
  | { kind: 'single'; row: Row }
  | { kind: 'group'; key: string; title: string; lead: Row; retailPrice: number; rows: Row[] };

const TITLE_CASE_WORD = /\b[A-Z][a-z]/g;
const UPPERCASE_LETTER = /[A-Z]/g;

/**
 * Pick the cleanest display title from a group of identical items: prefers Title Case words, then
 * total uppercase letters, then longest title.
 */
export function pickGroupTitle(titles: readonly string[]): string {
  let best = '';
  let bestTitleWords = -1;
  let bestUpper = -1;
  for (const raw of titles) {
    const clean = format.lotTitle(raw).trim();
    const titleWords = clean.match(TITLE_CASE_WORD)?.length ?? 0;
    const upper = clean.match(UPPERCASE_LETTER)?.length ?? 0;
    if (
      titleWords > bestTitleWords ||
      (titleWords === bestTitleWords && upper > bestUpper) ||
      (titleWords === bestTitleWords && upper === bestUpper && clean.length > best.length)
    ) {
      best = clean;
      bestTitleWords = titleWords;
      bestUpper = upper;
    }
  }
  return best;
}

/**
 * Cheapest total cost first (so a transfer fee counts against a lot at another location); ties go
 * to the one ending soonest. Lots you can't get to your pickup location come last.
 */
const byCost = (a: Row, b: Row) =>
  +a.pickupOnly - +b.pickupOnly ||
  a.total - b.total ||
  endsAtMs(a.lot) - endsAtMs(b.lot) ||
  a.lot.id - b.lot.id;

const CONDITION_RANK: Record<string, number> = { new: 0, 'like new': 1, used: 2, 'as-is': 3 };

/** How good a lot's condition is: New 0, Like New 1, Used 2, As-is 3; unknown ones last. */
function conditionRank(lot: Lot): number {
  return CONDITION_RANK[lot.condition.display_name.trim().toLowerCase()] ?? 4;
}

/**
 * Best condition first, then cheapest (see byCost). Lots you can't get to your pickup location
 * still come last.
 */
const byConditionThenCost = (a: Row, b: Row) =>
  +a.pickupOnly - +b.pickupOnly || conditionRank(a.lot) - conditionRank(b.lot) || byCost(a, b);

export type LedgerSortKey = 'condition' | 'price' | 'location' | 'ends';
export type LedgerSortDir = 'asc' | 'desc';

export interface LedgerSort {
  key: LedgerSortKey;
  dir: LedgerSortDir;
}

/** Cycle a combined-item ledger column sort: inactive → asc → desc → default (null). */
export function nextLedgerSort(current: LedgerSort | null, key: LedgerSortKey): LedgerSort | null {
  if (current?.key !== key) {
    return { key, dir: 'asc' };
  }
  return current.dir === 'asc' ? { key, dir: 'desc' } : null;
}

/** Sort a combined-item group's rows by a ledger column, or preserve default order when null. */
export function sortLedgerRows(rows: readonly Row[], sort: LedgerSort | null): readonly Row[] {
  if (!sort) {
    return rows;
  }
  const sign = sort.dir === 'asc' ? 1 : -1;
  return rows.toSorted((a, b) => {
    let cmp = 0;
    switch (sort.key) {
      case 'condition':
        cmp = conditionRank(a.lot) - conditionRank(b.lot);
        break;
      case 'price':
        cmp = a.total - b.total || a.lot.current_price - b.lot.current_price;
        break;
      case 'location':
        cmp =
          a.lot.location.name.localeCompare(b.lot.location.name, undefined, {
            sensitivity: 'base',
          }) ||
          +a.pickupOnly - +b.pickupOnly ||
          a.transferFee - b.transferFee;
        break;
      case 'ends':
        cmp = endsAtMs(a.lot) - endsAtMs(b.lot) || a.lot.bid_count - b.lot.bid_count;
        break;
    }
    return cmp * sign || byCost(a, b);
  });
}

/**
 * Open listings that the server grouped as the same item as `lot`, sorted best condition then
 * cheapest total cost first. Returns an empty array when there are no other matching open listings
 * (or for "[x] lot" item types).
 */
export function sameItemListings(
  lot: Lot,
  lots: Iterable<Lot>,
  pickup: string,
  ex: Exclusions,
  now: number,
  details?: ItemDetails,
): Row[] {
  if (lot.groupId == null || isLotItemType(lot.itemType)) {
    return [];
  }
  const group: Row[] = [];
  for (const other of lots) {
    if (other.groupId !== lot.groupId || endsAtMs(other) <= now || isLotItemType(other.itemType)) {
      continue;
    }
    const row = makeRow(other, pickup, ex, details);
    if (other.id !== lot.id && row.matched && ex.removeFiltered) {
      continue;
    }
    group.push(row);
  }
  if (group.length < 2) {
    return [];
  }
  return group.toSorted(byConditionThenCost);
}

/**
 * Pick the modal (most frequent) positive estimated retail price from a group of identical items.
 * Ties keep the first price seen; returns 0 when no lot has a positive estimate.
 */
export function pickGroupRetailPrice(prices: readonly number[]): number {
  const counts = new Map<number, { count: number; price: number }>();
  for (const price of prices) {
    if (price <= 0) {
      continue;
    }
    const cents = Math.round(price * 100);
    const entry = counts.get(cents);
    if (entry) {
      entry.count++;
    } else {
      counts.set(cents, { count: 1, price });
    }
  }
  let bestPrice = 0;
  let bestCount = 0;
  for (const { count, price } of counts.values()) {
    if (count > bestCount) {
      bestCount = count;
      bestPrice = price;
    }
  }
  return bestPrice;
}

/**
 * Group identical items in the catalog grid for sorts that naturally cluster them together. Keeps
 * each group at the position of its first appearance, picks the modal estimated retail price, and
 * orders lots inside each group best-condition / cheapest first.
 */
export function groupGridRows(
  rows: readonly Row[],
  sort: ViewState['sort'],
  enabled = true,
): GridEntry[] {
  if (!enabled || !isGroupedSort(sort)) {
    return rows.map(row => ({ kind: 'single', row }));
  }

  const buckets = new Map<number, Row[]>();
  const order: Array<{ kind: 'single'; row: Row } | { kind: 'bucket'; groupId: number }> = [];

  for (const row of rows) {
    const { lot } = row;
    if (lot.groupId == null || isLotItemType(lot.itemType)) {
      order.push({ kind: 'single', row });
      continue;
    }
    const bucket = buckets.get(lot.groupId);
    if (bucket) {
      bucket.push(row);
    } else {
      buckets.set(lot.groupId, [row]);
      order.push({ kind: 'bucket', groupId: lot.groupId });
    }
  }

  return order.map(slot => {
    if (slot.kind === 'single') {
      return slot;
    }
    const bucket = buckets.get(slot.groupId)!;
    if (bucket.length < 2) {
      return { kind: 'single', row: bucket[0]! };
    }
    const sorted = bucket.toSorted(byConditionThenCost);
    const lead = sorted[0]!;
    return {
      kind: 'group',
      key: `g:${slot.groupId}`,
      title: pickGroupTitle(sorted.map(r => r.lot.title)),
      lead,
      retailPrice: pickGroupRetailPrice(sorted.map(r => r.lot.estimated_retail_price)),
      rows: sorted,
    };
  });
}
