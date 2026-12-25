// Cached retailer review scores keyed by normalized (brand, model), where brand is '' for
// brandless items that still have a valid model number.
import {
  type ItemReview,
  normalizeReviewKey,
  type ReviewFallback,
  reviewMapKey,
} from '../../shared/reviews';
import { ItemTypeStore } from './itemTypes';

export interface PendingReviewItem {
  brand: string | null;
  model: string;
  title: string;
}

interface ReviewRow {
  brand: string;
  model: string;
  rating: number | null;
  review_count: number | null;
  source: string | null;
  url: string | null;
  matched_title: string | null;
  fetched_at_ms: number | string;
}

function rowToReview(row: ReviewRow): ItemReview | null {
  if (row.rating === null || row.source === null || row.url === null) {
    return null;
  }
  return {
    rating: row.rating,
    reviewCount: row.review_count,
    source: row.source,
    url: row.url,
    matchedTitle: row.matched_title,
    fetchedAt: Math.round(Number(row.fetched_at_ms)),
  };
}

export interface CachedReview {
  fetched: boolean;
  review: ItemReview | null;
  fallback: ReviewFallback | null;
}

const FALLBACK_SOURCES = new Set(['homedepot.com', 'amazon.com']);

export class ReviewStore extends ItemTypeStore {
  /** Cached review lookup for normalized `(brand, model)`. */
  async reviewFor(brand: string, model: string): Promise<CachedReview> {
    const row = await this.get<ReviewRow>(
      `SELECT brand, model, rating, review_count, source, url, matched_title,
              EXTRACT(EPOCH FROM fetched_at) * 1000 AS fetched_at_ms
       FROM item_reviews
       WHERE brand = $1 AND model = $2`,
      [brand, model],
    );
    if (!row) {
      return { fetched: false, review: null, fallback: null };
    }
    const review = rowToReview(row);
    const fallback =
      review === null && row.source && FALLBACK_SOURCES.has(row.source) && row.url
        ? { source: row.source, url: row.url }
        : null;
    return { fetched: true, review, fallback };
  }

  /** Save a found review, a browser-fallback URL (`rating = null`), or a negative cache (`null`). */
  async saveReview(
    brand: string,
    model: string,
    review:
      | Omit<ItemReview, 'fetchedAt'>
      | {
          rating: null;
          reviewCount: null;
          source: 'amazon.com' | 'homedepot.com';
          url: string;
          matchedTitle: string | null;
        }
      | null,
  ): Promise<ItemReview | null> {
    const row = await this.get<ReviewRow>(
      `INSERT INTO item_reviews (brand, model, rating, review_count, source, url, matched_title, fetched_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (brand, model) DO UPDATE SET
         rating = EXCLUDED.rating,
         review_count = EXCLUDED.review_count,
         source = EXCLUDED.source,
         url = EXCLUDED.url,
         matched_title = EXCLUDED.matched_title,
         fetched_at = EXCLUDED.fetched_at
       RETURNING brand, model, rating, review_count, source, url, matched_title,
                 EXTRACT(EPOCH FROM fetched_at) * 1000 AS fetched_at_ms`,
      [
        brand,
        model,
        review?.rating ?? null,
        review?.reviewCount ?? null,
        review?.source ?? null,
        review?.url ?? null,
        review?.matchedTitle ?? null,
      ],
    );
    return row ? rowToReview(row) : null;
  }

  /** All non-null cached reviews, keyed by `reviewMapKey(brand, model)`. */
  async allReviews(): Promise<Record<string, ItemReview>> {
    const rows = await this.all<ReviewRow>(
      `SELECT brand, model, rating, review_count, source, url, matched_title,
              EXTRACT(EPOCH FROM fetched_at) * 1000 AS fetched_at_ms
       FROM item_reviews
       WHERE rating IS NOT NULL AND source IS NOT NULL AND url IS NOT NULL`,
    );
    const out: Record<string, ItemReview> = {};
    for (const row of rows) {
      const review = rowToReview(row);
      if (review) {
        out[reviewMapKey(row.brand, row.model)] = review;
      }
    }
    return out;
  }

  /** All unrated browser-fallback URLs discovered by Serper, keyed by `reviewMapKey(brand, model)`. */
  async allFallbacks(): Promise<Record<string, ReviewFallback>> {
    const rows = await this.all<{ brand: string; model: string; source: string; url: string }>(
      `SELECT brand, model, source, url
       FROM item_reviews
       WHERE rating IS NULL AND source IN ('homedepot.com', 'amazon.com') AND url IS NOT NULL`,
    );
    const out: Record<string, ReviewFallback> = {};
    for (const row of rows) {
      out[reviewMapKey(row.brand, row.model)] = { source: row.source, url: row.url };
    }
    return out;
  }

  /** Lot identity (`brand`, `model`, `title`) for any open or closed lot. */
  async lotReviewTarget(lotId: number): Promise<{
    brand: string | null;
    model: string | null;
    title: string;
  } | null> {
    const row = await this.get<{ brand: string | null; model: string | null; title: string }>(
      `SELECT d.brand, d.model, l.title
       FROM lots l
       LEFT JOIN resolved_lot_details d ON d.lot_id = l.id
       WHERE l.id = $1`,
      [lotId],
    );
    return row ?? null;
  }

  /**
   * Watchlisted or bid-on open lots with a model number whose normalized key has not been looked up
   * yet. Deduplicated by normalized `(brand, model)`.
   */
  async pendingWatchedReviews(limit = 50): Promise<PendingReviewItem[]> {
    const rows = await this.all<{ brand: string | null; model: string; title: string }>(
      `SELECT d.brand, d.model, l.title
       FROM lots l
       JOIN resolved_lot_details d ON d.lot_id = l.id
       WHERE l.is_open
         AND (l.is_watchlisted OR l.has_bid)
         AND d.model IS NOT NULL AND btrim(d.model) <> ''
       ORDER BY l.has_bid DESC, l.ends_at_ms ASC`,
    );
    if (!rows.length) {
      return [];
    }
    const existing = new Set(
      (
        await this.all<{ brand: string; model: string }>('SELECT brand, model FROM item_reviews')
      ).map(r => reviewMapKey(r.brand, r.model)),
    );
    const seen = new Set<string>();
    const out: PendingReviewItem[] = [];
    for (const row of rows) {
      const norm = normalizeReviewKey(row.brand, row.model);
      if (!norm) {
        continue;
      }
      const key = reviewMapKey(norm.brand, norm.model);
      if (existing.has(key) || seen.has(key)) {
        continue;
      }
      seen.add(key);
      out.push({ brand: row.brand, model: row.model, title: row.title });
      if (out.length >= limit) {
        break;
      }
    }
    return out;
  }
}
