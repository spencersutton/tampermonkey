// Hold closed lots in their grid slots until an entire CSS grid row has closed,
// then mark that row for fade-out and remove it as a single unit so cards below
// never shift horizontally.

import { isLotOpen, SOFT_CLOSE_GRACE_MS } from '../../shared/lot';
import type { Row } from './rows';

export interface DisplayRow {
  row: Row;
  closed: boolean;
  fading: boolean;
}

export interface ReconcileResult {
  items: DisplayRow[];
  newlyFading: number[];
}

function asClosedLot(lot: Lot): Lot {
  return lot.status === 'live' ? { ...lot, status: 'closed' } : lot;
}

function withLatestClosedLot(row: Row, latest: Lot | undefined): Row {
  const closed = asClosedLot(latest ?? row.lot);
  return closed === row.lot ? row : { ...row, lot: closed };
}

/**
 * Reconcile the previously displayed grid rows with the latest open `liveRows`.
 *
 * Lots that left `liveRows` because they closed (either past `ends_at + grace`, non-live status, or
 * removed from `allLots` by a catalog poll) stay pinned in their existing grid slot until every
 * card in that row is closed. Lots that left `liveRows` while still open (e.g. hidden or filtered
 * out) drop out immediately, and any held closed lot that reappears in `liveRows` (e.g. a late
 * soft-close extension) seamlessly returns to live state.
 */
export function reconcileClosingRows(
  prev: readonly DisplayRow[],
  liveRows: readonly Row[],
  allLots: ReadonlyMap<number, Lot>,
  now: number,
  columns: number,
  hasMore: boolean,
): ReconcileResult {
  const cols = Math.max(1, Math.floor(columns));
  const liveIds = new Set(liveRows.map(r => r.lot.id));
  const heldBySlot = new Map<number, DisplayRow>();

  for (let i = 0; i < prev.length; i++) {
    const item = prev[i]!;
    const id = item.row.lot.id;
    if (liveIds.has(id)) {
      continue;
    }
    const latest = allLots.get(id);
    if (item.closed) {
      heldBySlot.set(i, {
        row: withLatestClosedLot(item.row, latest),
        closed: true,
        fading: item.fading,
      });
      continue;
    }
    const didClose = !latest || !isLotOpen(latest, now, SOFT_CLOSE_GRACE_MS);
    if (didClose) {
      heldBySlot.set(i, {
        row: withLatestClosedLot(item.row, latest),
        closed: true,
        fading: false,
      });
    }
  }

  let items: DisplayRow[];
  if (heldBySlot.size === 0) {
    items = liveRows.map(row => ({ row, closed: false, fading: false }));
  } else {
    items = [];
    let liveIdx = 0;
    let remainingHeld = heldBySlot.size;
    let slot = 0;
    while (liveIdx < liveRows.length || remainingHeld > 0) {
      const held = heldBySlot.get(slot);
      if (held) {
        items.push(held);
        remainingHeld--;
      } else if (liveIdx < liveRows.length) {
        items.push({ row: liveRows[liveIdx++]!, closed: false, fading: false });
      } else {
        for (const [heldSlot, heldItem] of heldBySlot) {
          if (heldSlot >= slot) {
            items.push(heldItem);
          }
        }
        break;
      }
      slot++;
    }
  }

  const newlyFading: number[] = [];
  for (let start = 0; start < items.length; start += cols) {
    const end = Math.min(start + cols, items.length);
    const fullRow = end - start === cols;
    const finalPartialRow = !fullRow && end === items.length && !hasMore;
    if (!fullRow && !finalPartialRow) {
      continue;
    }
    let allClosed = true;
    for (let j = start; j < end; j++) {
      if (!items[j]!.closed) {
        allClosed = false;
        break;
      }
    }
    if (!allClosed) {
      continue;
    }
    for (let j = start; j < end; j++) {
      const item = items[j]!;
      if (!item.fading) {
        items[j] = { ...item, fading: true };
        newlyFading.push(item.row.lot.id);
      }
    }
  }

  return { items, newlyFading };
}

/** Remove closed, fading rows whose fade-out animation has completed. */
export function removeFadedRows(
  items: readonly DisplayRow[],
  fadedIds: ReadonlySet<number>,
): DisplayRow[] {
  return items.filter(item => !(item.closed && item.fading && fadedIds.has(item.row.lot.id)));
}
