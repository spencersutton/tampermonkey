// Shared types for browsing all archived closed lots stored by the tlx server
// (distinct from the site's personal Won/Lost control-panel pages).

export type ClosedSort =
  | 'ended_desc'
  | 'ended_asc'
  | 'price_asc'
  | 'price_desc'
  | 'retail_desc'
  | 'pct_asc'
  | 'bids_desc'
  | 'brand_model_asc';

export type SoldFilter = 'all' | 'sold' | 'unsold';

/**
 * - `'final'`: confirmed completed auction from the site (`final = 1`)
 * - `'removed'`: site returned 404 when checked (`final = -1`, pulled/cancelled)
 * - `'pending'`: disappeared from the catalog, not yet confirmed (`final = 0`)
 */
export type ClosedFinalStatus = 'final' | 'pending' | 'removed';

export interface ClosedBrowseItem {
  id: number;
  title: string;
  auctionPeriod: string | null;
  endsAt: number | null;
  price: number | null;
  bidCount: number | null;
  sold: boolean;
  final: boolean;
  finalStatus: ClosedFinalStatus;
  condition: string | null;
  location: string | null;
  category: string | null;
  categoryLabel: string | null;
  retail: number | null;
  brand: string | null;
  model: string | null;
  quantity: number | null;
  description: string | null;
  lotFee: number | null; // from the saved detail, when known
  itemType: string | null;
  thumb: string | null;
}

export interface ClosedFacet {
  value: string;
  label: string;
  count: number;
}

interface ClosedBrowseSummary {
  total: number;
  soldCount: number;
  avgPrice: number | null;
  medianPrice: number | null;
  minPrice: number | null;
  maxPrice: number | null;
}

export interface ClosedBrowseFacets {
  categories: ClosedFacet[];
  conditions: ClosedFacet[];
  locations: ClosedFacet[];
  brands: ClosedFacet[];
}

export interface ClosedBrowseResult {
  items: ClosedBrowseItem[];
  page: number;
  perPage: number;
  totalPages: number;
  summary: ClosedBrowseSummary;
  facets?: ClosedBrowseFacets;
}

export interface ClosedOpenMatch {
  id: number;
  title: string;
  auctionPeriod: string;
  price: number;
  endsAt: number;
  condition: string;
  location: string;
  bidCount: number;
  retail: number;
  thumb: string | null;
}

export interface ClosedLotDetailReply {
  lot: ClosedBrowseItem;
  otherCloses: ClosedBrowseItem[];
  openMatches: ClosedOpenMatch[];
}
