import { TRANSFER_FEE } from '../../shared/constants';
import { DEFAULT_LOT_FEE, totalCost, totalCostWithTax } from '../../shared/cost';
import { endsAtMs } from '../../shared/lot';
import type { ClosedLot } from '../types';
import { makeRow, type Exclusions, type Row } from './rows';

export const closedLotKey = (c: ClosedLot) => `${c.auction_period}:${c.lot_id}`;

/** A lot not at the account's pickup location was transferred there for the fee. */
export const closedTransferFee = (c: ClosedLot, pickup: string) =>
  c.location_name === pickup ? 0 : TRANSFER_FEE;

/** A YYYY-MM-DD date as local midnight epoch ms. */
export const collectByDate = (date: string) => new Date(`${date}T00:00`).getTime();

/** Filter closed lots by space-separated search words across title, lot number and location. */
export function filterClosedLots(lots: ClosedLot[], filter: string): ClosedLot[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) {
    return lots;
  }
  return lots.filter(c => {
    const hay = `${c.title} ${c.lot_number} ${c.location_name}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
}

/** Open relisted catalog rows for each closed lot, sorted cheapest total first. */
export function relistedRowsFor(
  closedLots: ClosedLot[],
  catalogLots: ReadonlyMap<number, Lot>,
  now: number,
  pickup: string,
  exclusions: Exclusions,
): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const c of closedLots) {
    const rows = (c.relisted ?? [])
      .map(id => catalogLots.get(id))
      .filter((l): l is Lot => l !== undefined && endsAtMs(l) > now)
      .map(l => makeRow(l, pickup, exclusions))
      .sortBy(r => r.total);
    if (rows.length) {
      out.set(closedLotKey(c), rows);
    }
  }
  return out;
}

/** Sum of final bids and estimated total cost (pre-tax and with tax for tooltips) for closed lots. */
export function closedTotals(
  lots: ClosedLot[],
  pickup: string,
): { bids: number; total: number; totalWithTax: number } {
  return {
    bids: lots.sumBy(c => c.final_price),
    total: lots.sumBy(c =>
      totalCost(c.final_price, closedTransferFee(c, pickup), c.lot_fee ?? DEFAULT_LOT_FEE),
    ),
    totalWithTax: lots.sumBy(c =>
      totalCostWithTax(c.final_price, closedTransferFee(c, pickup), c.lot_fee ?? DEFAULT_LOT_FEE),
    ),
  };
}

/**
 * A won lot's pickup status, lowercase with underscores ("won", "awaiting_payment", "picked_up"),
 * from the site's `item_status` or its older `fulfillment_status` ("Picked Up"); empty if neither.
 */
export const pickupStatus = (c: ClosedLot): string =>
  (c.item_status ?? c.fulfillment_status ?? '').trim().toLowerCase().replace(/\s+/g, '_');

/** How pickupStatus reads on a Won row, or null when it says nothing beyond "won". */
export function pickupStatusLabel(c: ClosedLot): string | null {
  const status = pickupStatus(c);
  if (!status || status === 'won') {
    return null;
  }
  const words = status.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Whether a won lot still has to be collected: not picked up or cancelled, with a collect-by date
 * (lots from before the site set one are long gone).
 */
export function isPendingPickup(c: ClosedLot): boolean {
  return (
    !['picked_up', 'cancelled', 'canceled'].includes(pickupStatus(c)) && Boolean(c.collect_by_date)
  );
}

export interface PickupGroup {
  key: string;
  date: string | null; // YYYY-MM-DD or null
  location: string;
  lots: ClosedLot[];
  bids: number;
  total: number;
  totalWithTax: number;
  urgent: boolean; // due today, tomorrow, or overdue
}

/** Group uncollected won lots by collect-by date and location, earliest deadline first. */
export function groupPendingPickups(
  lots: ClosedLot[],
  pickup: string,
  now = Date.now(),
): PickupGroup[] {
  const pending = lots.filter(isPendingPickup);
  const byKey = new Map<string, { date: string | null; location: string; lots: ClosedLot[] }>();
  for (const c of pending) {
    const date = c.collect_by_date || null;
    const key = `${date ?? ''}\0${c.location_name}`;
    byKey
      .getOrInsertComputed(key, () => ({ date, location: c.location_name, lots: [] }))
      .lots.push(c);
  }
  const urgentCutoff = now + 48 * 3_600_000;
  return [...byKey.entries()]
    .map(([key, g]) => {
      const { bids, total, totalWithTax } = closedTotals(g.lots, pickup);
      const dueMs = g.date ? collectByDate(g.date) : Infinity;
      return {
        key,
        date: g.date,
        location: g.location,
        lots: g.lots,
        bids,
        total,
        totalWithTax,
        urgent: g.date !== null && dueMs <= urgentCutoff,
      };
    })
    .toSorted(
      (a, b) =>
        (a.date ?? '9999-99-99').localeCompare(b.date ?? '9999-99-99') ||
        a.location.localeCompare(b.location),
    );
}
