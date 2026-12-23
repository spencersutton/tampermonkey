import { hasLotIdFilter, type FilterRule } from '../../shared/filters';
import * as format from '../../shared/format';
import { endsAtMs, isLotOpen, SOFT_CLOSE_GRACE_MS, softCloseEndsAt } from '../../shared/lot';

export interface BidOutcome {
  isLeading: boolean;
  isMaxCollision: boolean;
  currentPrice: number | null;
  minNextBid: number | null;
  version: number | null;
  endsAt?: string | null;
}

/** Whether you have bid on the lot (winning or not). */
export const hasBidOn = (lot: Lot) => lot.has_bid || lot.your_standing != null;

/** Whether you are currently the high bidder (and the price is still within your max). */
export const isLeading = (lot: Lot) =>
  lot.your_standing?.is_leading &&
  lot.current_price <= (lot.your_standing.your_max_bid ?? Infinity);

/** The `changed` lots that were winning in `before` and are now outbid in `after`. */
export function newlyOutbid(
  before: ReadonlyMap<number, Lot>,
  after: ReadonlyMap<number, Lot>,
  changed: Iterable<number>,
): Lot[] {
  const out: Lot[] = [];
  for (const id of changed) {
    const lot = after.get(id);
    if (
      before.get(id)?.your_standing?.is_leading &&
      lot &&
      hasBidOn(lot) &&
      !lot.your_standing?.is_leading
    ) {
      out.push(lot);
    }
  }
  return out;
}

/** Amount of a straight bid at the next increment (the API's next minimum bid). */
export const quickBidAmount = (lot: Lot) => Math.max(lot.next_min_increment, lot.current_price);

/** Smallest max bid the site accepts: above your current max when you're winning. */
export function minMaxBid(lot: Lot): number {
  const min = quickBidAmount(lot);
  const mine = lot.your_standing?.your_max_bid;
  return isLeading(lot) && mine != null ? Math.max(mine + 1, min) : min;
}

/** Why bidding is unavailable for this row, or null if it's allowed. */
export function bidBlocker(
  row: { lot: Lot; matched: string | null },
  authenticated: boolean,
  now = Date.now(),
): string | null {
  if (row.matched) {
    return `Bidding is disabled for filtered lots (${row.matched})`;
  }
  if (row.lot.status !== 'live' || !isLotOpen(row.lot, now, SOFT_CLOSE_GRACE_MS)) {
    return 'This lot has closed';
  }
  if (!authenticated) {
    return 'Log in to bid';
  }
  return null;
}

/**
 * Why a bid of `amount` is refused for being over the lot's listed retail price, or null. Lots
 * without a retail price have no cap.
 */
export function overRetail(
  lot: Pick<Lot, 'estimated_retail_price'>,
  amount: number,
): string | null {
  const retail = lot.estimated_retail_price;
  return retail > 0 && amount > retail
    ? `More than the ${format.money(retail)} retail price`
    : null;
}

/** Why the typed max bid can't be used, or null if it's fine (or empty). */
export function maxBidError(
  text: string,
  n: number | null,
  min: number,
  lot: Pick<Lot, 'estimated_retail_price'>,
): string | null {
  if (!text.trim()) {
    return null;
  }
  if (n == null) {
    return 'Enter a dollar amount';
  }
  if (!Number.isInteger(n)) {
    return 'Whole dollars only';
  }
  if (n < min) {
    return `Must be at least ${format.dollars(min)}`;
  }
  return overRetail(lot, n);
}

/** Shorten a title for toast messages. */
export function shortTitle(raw: string) {
  const title = format.lotTitle(raw);
  return title.length > 60 ? `${title.slice(0, 57)}…` : title;
}

/**
 * Bid or watchlisted open lots closing within `windowMs`, ending soonest first, skipping lots with
 * a lot-ID hide filter.
 */
export function closingSoonLots(
  lots: Iterable<Lot>,
  now: number,
  filters: readonly FilterRule[] = [],
  windowMs = 30 * 60_000,
): Lot[] {
  const out: Lot[] = [];
  for (const lot of lots) {
    if (
      !isLotOpen(lot, now, SOFT_CLOSE_GRACE_MS) ||
      hasLotIdFilter(filters, lot.id) ||
      (!hasBidOn(lot) && !lot.is_watchlisted)
    ) {
      continue;
    }
    const left = endsAtMs(lot) - now;
    if (left <= windowMs) {
      out.push(lot);
    }
  }
  return out.toSorted((a, b) => endsAtMs(a) - endsAtMs(b) || a.id - b.id);
}

/** Compute the catalog patch to apply after an accepted bid response. */
export function bidOutcomePatch(
  cur: Lot,
  amount: number,
  result: BidOutcome,
  now = Date.now(),
): Partial<Lot> {
  const patch: Partial<Lot> = {
    has_bid: true,
    your_standing: { is_leading: result.isLeading, your_max_bid: amount },
  };
  // Take the new price only if the response is newer than what we have.
  if (result.version != null && result.version > cur.version) {
    patch.version = result.version;
    patch.current_price = result.currentPrice ?? cur.current_price;
    patch.next_min_increment = result.minNextBid ?? cur.next_min_increment;
  }
  const advanced =
    (result.version != null && result.version > cur.version) ||
    (result.currentPrice != null && result.currentPrice > cur.current_price) ||
    !isLeading(cur);
  if (result.endsAt || advanced) {
    const nextEndsAt = softCloseEndsAt(cur.ends_at, now, result.endsAt);
    if (nextEndsAt) {
      patch.ends_at = nextEndsAt;
      patch.status = 'live';
    }
  }
  return patch;
}

/** Toast kind and text describing an accepted bid outcome. */
export function bidOutcomeMessage(
  lotTitle: string,
  result: Pick<BidOutcome, 'isLeading' | 'isMaxCollision'>,
): { kind: 'good' | 'bad'; text: string } {
  const title = shortTitle(lotTitle);
  if (result.isLeading) {
    return { kind: 'good', text: `Bid placed – you’re winning “${title}”.` };
  }
  if (result.isMaxCollision) {
    return {
      kind: 'bad',
      text: `Another bidder set this max bid first – you’re outbid on “${title}”.`,
    };
  }
  return {
    kind: 'bad',
    text: `Bid placed, but you’re outbid on “${title}” – another bidder’s max is higher.`,
  };
}
