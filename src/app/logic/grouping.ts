// Same-item listings for the lot detail popup.

import { isLotItemType } from '../../shared/itemtype';
import { endsAtMs } from '../../shared/lot';
import type { ItemDetails } from '../../shared/names';
import { makeRow, type Exclusions, type Row } from './rows';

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
