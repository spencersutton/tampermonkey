export interface LotImage {
  thumb: string;
  card: string;
  large: string;
}

export interface Standing {
  isLeading: boolean;
  yourMaxBid: number | null;
}

// Normalized (camelCase) lot from the list endpoint.
export interface Lot {
  id: number;
  auctionPeriod: string;
  title: string;
  lotNumber: string;
  category: { value: string; label: string } | null;
  condition: { value: number; label: string } | null;
  location: { id: number; name: string } | null;
  isTransferable: boolean;
  transferFee: number;
  currentPrice: number;
  estimatedRetailPrice: number | null;
  endsAt: number; // epoch ms
  status: string;
  version: number;
  bidCount: number;
  nextMinIncrement: number;
  yourStanding: Standing | null;
  isWatchlisted: boolean;
  hasBid: boolean;
  images: LotImage[];
  firstSeenAt?: number; // when a full pull first saw this lot (0 = already there on the first pull)
}

export const Lot = {
  /** Whether the lot can no longer be bid on. */
  isClosed: (lot: Lot, now = Date.now()) => lot.status !== 'live' || lot.endsAt <= now,
  /** Whether you have bid on the lot (winning or not). */
  hasBidOn: (lot: Lot) => lot.hasBid || !!lot.yourStanding,
  /** Whether you are currently the high bidder (and the price is still within your max). */
  isLeading: (lot: Lot) => !!lot.yourStanding?.isLeading && lot.currentPrice <= (lot.yourStanding.yourMaxBid ?? Infinity),
};

export interface BidHistoryEntry {
  bidderLabel: string;
  amount: number;
  isYou: boolean;
}

export interface LotDetail extends Lot {
  description: string;
  brand: string | null;
  model: string | null;
  lotFee: number | null;
  bidHistory: BidHistoryEntry[];
}
