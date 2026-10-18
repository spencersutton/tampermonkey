export interface LotImage {
  thumb: string;
  card: string;
  large: string;
}

export interface Standing {
  isLeading: boolean;
  yourMaxBid: number | null;
}

// Normalized (camelCase) lot data, excluding its behavior.
export interface LotFields {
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

export class Lot implements LotFields {
  id!: number;
  auctionPeriod!: string;
  title!: string;
  lotNumber!: string;
  category!: LotFields['category'];
  condition!: LotFields['condition'];
  location!: LotFields['location'];
  isTransferable!: boolean;
  transferFee!: number;
  currentPrice!: number;
  estimatedRetailPrice!: number | null;
  endsAt!: number;
  status!: string;
  version!: number;
  bidCount!: number;
  nextMinIncrement!: number;
  yourStanding!: Standing | null;
  isWatchlisted!: boolean;
  hasBid!: boolean;
  images!: LotImage[];
  firstSeenAt?: number;

  constructor(fields: LotFields) {
    Object.assign(this, fields);
  }

  /** Whether the lot can no longer be bid on. */
  isClosed(now = Date.now()) {
    return this.status !== 'live' || this.endsAt <= now;
  }

  /** Whether you have bid on the lot (winning or not). */
  hasBidOn() {
    return this.hasBid || !!this.yourStanding;
  }

  /** Whether you are currently the high bidder (and the price is still within your max). */
  isLeading() {
    return !!this.yourStanding?.isLeading && this.currentPrice <= (this.yourStanding.yourMaxBid ?? Infinity);
  }

  /** Amount of a straight bid at the next increment (the API's next minimum bid). */
  quickBidAmount() {
    return Math.max(this.nextMinIncrement, this.currentPrice);
  }

  /** Smallest max bid the site accepts: above your current max when you're winning. */
  minMaxBid() {
    const min = this.quickBidAmount();
    const mine = this.yourStanding?.yourMaxBid;
    return this.isLeading() && mine != null ? Math.max(mine + 1, min) : min;
  }
}

export interface BidHistoryEntry {
  bidderLabel: string;
  amount: number;
  isYou: boolean;
}

interface LotDetailFields {
  description: string;
  brand: string | null;
  model: string | null;
  lotFee: number | null;
  bidHistory: BidHistoryEntry[];
}

export class LotDetail extends Lot implements LotDetailFields {
  description: string;
  brand: string | null;
  model: string | null;
  lotFee: number | null;
  bidHistory: BidHistoryEntry[];

  constructor(fields: LotFields & LotDetailFields) {
    super(fields);
    this.description = fields.description;
    this.brand = fields.brand;
    this.model = fields.model;
    this.lotFee = fields.lotFee;
    this.bidHistory = fields.bidHistory;
  }
}
