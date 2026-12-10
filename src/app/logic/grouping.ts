// Grouping listings of the same item: folding duplicates into one card for the
// results, and unfolding groups into contiguous grid cards for display.

import { isLotItemType } from '../../shared/itemtype';
import { endsAtMs } from '../../shared/lot';
import { hasBidOn } from './bid';
import type { Row } from './rows';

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
 * Fold the shown lots the server grouped as the same item (at any location; any condition when the
 * brand and model match) into one card showing the best condition, cheapest by total cost within it
 * (ties: ending soonest). The card notes the cheapest listing in a worse condition that costs less.
 * Lots you've bid on, hidden lots, regex-filtered lots and "[x] lot" item types keep their own
 * card. The card keeps the best search score in its group.
 */
export function combineDuplicates(rows: Row[]): { cards: Row[]; groups: Map<number, Row[]> } {
  const ownCard = (row: Row) =>
    hasBidOn(row.lot) || row.hidden || Boolean(row.matched) || isLotItemType(row.lot.itemType);
  const cards = rows.filter(ownCard);
  const groups = new Map<number, Row[]>();
  const candidates = rows.filter(row => !ownCard(row));
  const buckets = Map.groupBy(candidates, ({ lot }) => lot.groupId ?? lot.id);
  for (const bucket of buckets.values()) {
    if (bucket.length === 1) {
      cards.push(bucket[0]!);
      continue;
    }
    bucket.sort(byConditionThenCost);
    const lead = bucket[0]!;
    const others = bucket.slice(1);
    const score = Math.max(...bucket.map(r => r.score));
    const cheaper =
      others
        .filter(
          r =>
            conditionRank(r.lot) > conditionRank(lead.lot) &&
            r.total < lead.total &&
            (lead.pickupOnly || !r.pickupOnly),
        )
        .toSorted(byCost)[0] ?? null;
    cards.push({ ...lead, others, cheaper, score });
    bucket.forEach(r => groups.set(r.lot.id, bucket));
  }
  return { cards, groups };
}

/** Maximum cards shown per multi-lot group before requiring an explicit expand click. */
export const GROUP_PREVIEW_LIMIT = 3;

export type GroupExpandState = 'collapsed' | 'expanded';

/** Visual and interaction metadata for a card that belongs to a multi-lot group. */
export interface CardGroupInfo {
  id: number;
  index: number;
  total: number;
  visible: number;
  hidden: number;
  collapsed: boolean;
  alt: boolean;
  hiddenRows: Row[];
}

/** One rendered card in the catalog grid, with optional multi-lot group metadata. */
export interface GridCard {
  row: Row;
  group: CardGroupInfo | null;
}

/**
 * Unfold sorted group-lead rows into contiguous grid cards, keeping siblings adjacent in their
 * lead's sorted slot. Small groups (up to GROUP_PREVIEW_LIMIT) show all lots by default; larger
 * groups preview the first GROUP_PREVIEW_LIMIT unless expanded. Consecutive unfolded groups
 * alternate `alt` so their boundary stays visually clear.
 */
export function flattenGridCards(
  rows: readonly Row[],
  overrides: ReadonlyMap<number, GroupExpandState>,
  defaultCollapsed = false,
): GridCard[] {
  const cards: GridCard[] = [];
  let alt = false;
  let prevUnfolded = false;
  for (const lead of rows) {
    if (lead.others.length === 0) {
      prevUnfolded = false;
      cards.push({ row: lead, group: null });
      continue;
    }
    const all = [lead, ...lead.others];
    const id = lead.lot.groupId ?? lead.lot.id;
    const state = overrides.get(id);
    let visible: number;
    if (state === 'collapsed') {
      visible = 1;
    } else if (state === 'expanded') {
      visible = all.length;
    } else if (defaultCollapsed) {
      visible = 1;
    } else {
      visible = Math.min(all.length, GROUP_PREVIEW_LIMIT);
    }
    const collapsed = visible === 1;
    const hidden = all.length - visible;
    const hiddenRows = all.slice(visible);
    if (collapsed) {
      prevUnfolded = false;
    } else {
      alt = prevUnfolded ? !alt : false;
      prevUnfolded = true;
    }
    for (let i = 0; i < visible; i++) {
      cards.push({
        row: all[i]!,
        group: {
          id,
          index: i,
          total: all.length,
          visible,
          hidden,
          collapsed,
          alt,
          hiddenRows,
        },
      });
    }
  }
  return cards;
}

/** Slice flattened grid cards for pagination without splitting an unfolded group across pages. */
export function sliceGridCards(cards: readonly GridCard[], limit: number): GridCard[] {
  if (cards.length <= limit) {
    return cards.slice();
  }
  let end = limit;
  while (
    end < cards.length &&
    cards[end]!.group != null &&
    cards[end - 1]!.group?.id === cards[end]!.group!.id
  ) {
    end++;
  }
  return cards.slice(0, end);
}
