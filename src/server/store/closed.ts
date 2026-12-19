// Closed lots: every lot that has left the catalog, with its final price once
// known, and the filtered, sorted, faceted browse over them (GET /api/history).
import type {
  ClosedBrowseFacets,
  ClosedBrowseItem,
  ClosedBrowseResult,
  ClosedFacet,
  ClosedFinalStatus,
  ClosedSort,
  SoldFilter,
} from '../../shared/closed';
import type { PastClose } from '../../shared/lot';
import { ms } from '../../shared/time';
import { batches, type Param, toInt, toOptInt } from './db';
import { LotStore } from './lots';
import { closedRow, keySql, upsertClosedSql } from './schema';

/**
 * A closed lot in full (`closedLots`, GET /api/history): a PastClose whose price and endsAt columns
 * are nullable.
 */
export interface ClosedLot extends Omit<PastClose, 'price' | 'endsAt'> {
  price: number | null;
  endsAt: number | null;
  title: string;
  auctionPeriod: string | null;
  bidCount: number | null;
  location: string | null;
  category: string | null;
  retail: number | null;
  brand: string | null;
  model: string | null;
}

export interface ClosedBrowseQuery {
  q?: string;
  searchDescriptions?: boolean;
  categories?: string[];
  conditions?: string[];
  locations?: string[];
  brands?: string[];
  sold?: SoldFilter;
  includeUnconfirmed?: boolean;
  priceMin?: number | null;
  priceMax?: number | null;
  retailMin?: number | null;
  retailPctMax?: number | null;
  minBids?: number | null;
  sinceMs?: number | null;
  sort?: ClosedSort;
  page?: number;
  perPage?: number;
  includeFacets?: boolean;
}

// The site sometimes shows a max bid as the price and corrects it days later.
const RECHECK_AFTER = Duration.from({ days: 1 }); // after the end, to ask for a dubious price again

const CLOSED_ORDER: Record<ClosedSort, string> = {
  ended_desc: 'c.ends_at_ms DESC NULLS LAST, c.id DESC',
  ended_asc: 'c.ends_at_ms ASC NULLS LAST, c.id ASC',
  price_asc: 'c.current_price ASC NULLS LAST, c.id DESC',
  price_desc: 'c.current_price DESC NULLS LAST, c.id DESC',
  retail_desc: 'c.estimated_retail_price DESC NULLS LAST, c.id DESC',
  pct_asc:
    'CASE WHEN c.estimated_retail_price > 0 AND c.current_price IS NOT NULL THEN c.current_price / c.estimated_retail_price ELSE NULL END ASC NULLS LAST, c.estimated_retail_price DESC, c.id DESC',
  bids_desc: 'c.bid_count DESC NULLS LAST, c.id DESC',
  brand_model_asc:
    `CASE WHEN NULLIF(btrim(d.brand), '') IS NOT NULL AND NULLIF(btrim(d.model), '') IS NOT NULL THEN ${keySql('d.brand')} ELSE lower(btrim(c.title)) END ASC, ` +
    `CASE WHEN NULLIF(btrim(d.brand), '') IS NOT NULL AND NULLIF(btrim(d.model), '') IS NOT NULL THEN ${keySql('d.model')} ELSE '' END ASC, ` +
    'c.ends_at_ms DESC NULLS LAST, c.id DESC',
};

const CLOSED_BROWSE_SELECT = `SELECT c.id, c.title, c.auction_period AS "auctionPeriod", c.ends_at_ms AS "endsAt",
  c.current_price AS price, c.bid_count AS "bidCount", c.sold, c.final,
  k.label AS condition, p.name AS location, c.category,
  cat.label AS "categoryLabel", c.estimated_retail_price AS retail, c.thumb, d.brand, d.model, d.quantity, d.description,
  d.lot_fee AS "lotFee"
  FROM lots c
  LEFT JOIN resolved_lot_details d ON d.lot_id = c.id
  LEFT JOIN categories cat ON cat.value = c.category
  LEFT JOIN conditions k ON k.value = c.condition
  LEFT JOIN locations p ON p.id = c.location`;

interface ClosedBrowseRow {
  id: string | number;
  title: string;
  auctionPeriod: string | null;
  endsAt: string | number | null;
  price: number | null;
  bidCount: number | null;
  sold: boolean;
  final: number;
  condition: string | null;
  location: string | null;
  category: string | null;
  categoryLabel: string | null;
  retail: number | null;
  thumb: string | null;
  brand: string | null;
  model: string | null;
  quantity: number | null;
  description: string | null;
  lotFee: number | null;
}

const BRAND_KEY_SQL = keySql('d.brand');
/** A brand as BRAND_KEY_SQL has it. */
const brandKey = (brand: string) => brand.trim().replace(/\s+/g, ' ').toLowerCase();
const SEARCH_TERMS_RE = /(type:)?(?:"([^"]+)"|(\S+))/gi;

interface SearchTerm {
  field: 'any' | 'type';
  value: string;
  typeIds: number[];
}

/** Split a search string into plain words, quoted phrases, and optional `type:` terms (max 12). */
function parseSearchTerms(q: string): Omit<SearchTerm, 'typeIds'>[] {
  const out: Omit<SearchTerm, 'typeIds'>[] = [];
  for (const m of q.matchAll(SEARCH_TERMS_RE)) {
    const field: 'any' | 'type' = m[1] ? 'type' : 'any';
    const value = (m[2] ?? m[3] ?? '').trim();
    if (value) {
      out.push({ field, value });
      if (out.length >= 12) {
        break;
      }
    }
  }
  return out;
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, '\\$&');

type ClosedFacetDim = 'category' | 'condition' | 'location' | 'brand';

interface ClosedWhere {
  where: string;
  params: Param[];
  needsDetails: boolean;
}

function buildClosedWhere(
  query: ClosedBrowseQuery,
  terms: SearchTerm[],
  omit?: ClosedFacetDim,
): ClosedWhere {
  const parts: string[] = ['NOT c.is_open'];
  const params: Param[] = [];
  let needsDetails = false;
  const push = (v: Param) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (terms.length) {
    for (const term of terms) {
      if (term.field === 'type') {
        if (term.typeIds.length) {
          parts.push(`c.id = ANY(${push(term.typeIds)}::bigint[])`);
        } else {
          parts.push('FALSE');
        }
        continue;
      }
      needsDetails = true;
      const pat = push(`%${escapeLike(term.value)}%`);
      const checks = [
        `c.title ILIKE ${pat} ESCAPE '\\'`,
        `COALESCE(d.brand, '') ILIKE ${pat} ESCAPE '\\'`,
        `COALESCE(d.model, '') ILIKE ${pat} ESCAPE '\\'`,
      ];
      if (query.searchDescriptions) {
        checks.push(`COALESCE(d.description, '') ILIKE ${pat} ESCAPE '\\'`);
      }
      if (term.typeIds.length) {
        checks.push(`c.id = ANY(${push(term.typeIds)}::bigint[])`);
      }
      if (/^\d+$/.test(term.value)) {
        const idNum = Number(term.value);
        if (Number.isSafeInteger(idNum) && idNum > 0) {
          checks.push(`c.id = ${push(idNum)}`);
        }
      }
      parts.push(`(${checks.join(' OR ')})`);
    }
  }
  if (omit !== 'category' && query.categories?.length) {
    parts.push(`c.category = ANY(${push(query.categories)}::text[])`);
  }
  if (omit !== 'condition' && query.conditions?.length) {
    parts.push(
      `c.condition IN (SELECT value FROM conditions WHERE label = ANY(${push(query.conditions)}::text[]))`,
    );
  }
  if (omit !== 'location' && query.locations?.length) {
    parts.push(
      `c.location IN (SELECT id FROM locations WHERE name = ANY(${push(query.locations)}::text[]))`,
    );
  }
  if (omit !== 'brand' && query.brands?.length) {
    needsDetails = true;
    const keys = query.brands.map(brandKey).filter(Boolean);
    if (keys.length) {
      parts.push(`${BRAND_KEY_SQL} = ANY(${push(keys)}::text[])`);
    }
  }
  if (query.sold === 'sold') {
    parts.push('c.sold = TRUE');
  } else if (query.sold === 'unsold') {
    parts.push('c.sold = FALSE');
  }
  if (!query.includeUnconfirmed) {
    parts.push('c.final = 1');
  }
  if (query.priceMin != null) {
    parts.push(`c.current_price >= ${push(query.priceMin)}`);
  }
  if (query.priceMax != null) {
    parts.push(`c.current_price <= ${push(query.priceMax)}`);
  }
  if (query.retailMin != null) {
    parts.push(`c.estimated_retail_price >= ${push(query.retailMin)}`);
  }
  if (query.retailPctMax != null) {
    parts.push(
      `(c.estimated_retail_price > 0 AND c.current_price IS NOT NULL AND (c.current_price / c.estimated_retail_price) * 100 <= ${push(query.retailPctMax)})`,
    );
  }
  if (query.minBids != null) {
    parts.push(`c.bid_count >= ${push(query.minBids)}`);
  }
  if (query.sinceMs != null) {
    parts.push(`c.ends_at_ms >= ${push(query.sinceMs)}`);
  }

  return {
    where: `WHERE ${parts.join(' AND ')}`,
    params,
    needsDetails,
  };
}

/** The lot_details join a filter needs, if any. */
const detailsJoin = (f: ClosedWhere) =>
  f.needsDetails ? 'LEFT JOIN resolved_lot_details d ON d.lot_id = c.id' : '';

/** A WHERE clause with one more condition. */
const appendCond = (where: string, extra: string) =>
  where ? `${where} AND ${extra}` : `WHERE ${extra}`;

/** Brand facet counts over closed lots matching `where` (which may filter on lot_details d). */
const brandFacetsSql = (where: string, limit = '') =>
  `SELECT ${BRAND_KEY_SQL} AS value, MIN(btrim(d.brand)) AS label, count(*)::int AS count
  FROM lots c
  JOIN resolved_lot_details d ON d.lot_id = c.id
  ${where}
  GROUP BY ${BRAND_KEY_SQL}
  ORDER BY count DESC, label ${limit}`;

export class ClosedStore extends LotStore {
  /** Goes up whenever closed lots change. */
  async closedRev(): Promise<number> {
    return this.int('closedRev');
  }

  /** Every closed lot, with the brand and model saved for it. */
  async closedLots(): Promise<ClosedLot[]> {
    return (
      await this.all<{
        id: string | number;
        title: string;
        auctionPeriod: string | null;
        endsAt: string | number | null;
        price: number | null;
        bidCount: number | null;
        sold: boolean;
        final: number;
        condition: string | null;
        location: string | null;
        category: string | null;
        retail: number | null;
        brand: string | null;
        model: string | null;
      }>(
        `SELECT c.id, c.title, c.auction_period AS "auctionPeriod", c.ends_at_ms AS "endsAt", c.current_price AS price,
          c.bid_count AS "bidCount", c.sold, c.final, k.label AS condition, p.name AS location, c.category,
          c.estimated_retail_price AS retail, d.brand, d.model
        FROM lots c
        LEFT JOIN conditions k ON k.value = c.condition
        LEFT JOIN locations p ON p.id = c.location
        LEFT JOIN resolved_lot_details d ON d.lot_id = c.id
        WHERE NOT c.is_open`,
      )
    ).map(r => ({
      ...r,
      id: toInt(r.id),
      endsAt: toOptInt(r.endsAt),
      final: r.final === 1,
    }));
  }

  private async toClosedBrowseItems(rows: ClosedBrowseRow[]): Promise<ClosedBrowseItem[]> {
    if (!rows.length) {
      return [];
    }
    const types = await this.typeIndex();
    return rows.map(r => {
      let finalStatus: ClosedFinalStatus = 'pending';
      if (r.final === 1) {
        finalStatus = 'final';
      } else if (r.final === -1) {
        finalStatus = 'removed';
      }
      const item: ClosedBrowseItem = {
        id: toInt(r.id),
        title: r.title,
        auctionPeriod: r.auctionPeriod,
        endsAt: toOptInt(r.endsAt),
        price: r.price,
        bidCount: r.bidCount,
        sold: r.sold,
        final: r.final === 1,
        finalStatus,
        condition: r.condition,
        location: r.location,
        category: r.category,
        categoryLabel: r.categoryLabel,
        retail: r.retail,
        brand: r.brand,
        model: r.model,
        quantity: r.quantity,
        description: r.description,
        lotFee: r.lotFee,
        itemType: null,
        thumb: r.thumb,
      };
      item.itemType = types.match(item)?.type ?? null;
      return item;
    });
  }

  /** One archived closed lot with saved details, category label and item type. */
  async closedLot(id: number): Promise<ClosedBrowseItem | null> {
    const rows = await this.all<ClosedBrowseRow>(
      `${CLOSED_BROWSE_SELECT} WHERE NOT c.is_open AND c.id = $1`,
      [id],
    );
    const [item] = await this.toClosedBrowseItems(rows);
    return item ?? null;
  }

  /** Multiple archived closed lots by id, preserving the requested order. */
  async closedBrowseItemsByIds(ids: number[]): Promise<ClosedBrowseItem[]> {
    if (!ids.length) {
      return [];
    }
    const rows = await this.all<ClosedBrowseRow>(
      `${CLOSED_BROWSE_SELECT} WHERE NOT c.is_open AND c.id = ANY($1::bigint[])`,
      [ids],
    );
    const items = await this.toClosedBrowseItems(rows);
    const byId = new Map(items.map(i => [i.id, i]));
    return ids.map(id => byId.get(id)).filter((i): i is ClosedBrowseItem => i !== undefined);
  }

  /** Paginated, filtered, sorted view of closed lots with summary stats and contextual facets. */
  async browseClosedLots(query: ClosedBrowseQuery = {}): Promise<ClosedBrowseResult> {
    const perPage = Math.max(1, Math.min(200, Math.trunc(query.perPage ?? 60)));
    const requestedPage = Math.max(1, Math.trunc(query.page ?? 1));
    const sort: ClosedSort = query.sort ?? 'ended_desc';
    const orderBy = CLOSED_ORDER[sort];

    const rawTerms = query.q ? parseSearchTerms(query.q) : [];
    let resolvedTerms: SearchTerm[] = [];
    if (rawTerms.length) {
      const idsByType = await this.closedIdsByType();
      resolvedTerms = rawTerms.map(t => {
        const needle = t.value.toLowerCase();
        const typeIds: number[] = [];
        for (const [type, ids] of idsByType) {
          if (type.includes(needle)) {
            for (const id of ids) {
              typeIds.push(id);
            }
          }
        }
        return { ...t, typeIds };
      });
    }

    const main = buildClosedWhere(query, resolvedTerms);
    const sumRow = await this.get<{
      total: number;
      soldCount: number;
      avgPrice: number | null;
      medianPrice: number | null;
      minPrice: number | null;
      maxPrice: number | null;
    }>(
      `SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE c.sold)::int AS "soldCount",
        avg(c.current_price) FILTER (WHERE c.sold AND c.current_price IS NOT NULL) AS "avgPrice",
        percentile_cont(0.5) WITHIN GROUP (ORDER BY c.current_price) FILTER (WHERE c.sold AND c.current_price IS NOT NULL) AS "medianPrice",
        min(c.current_price) FILTER (WHERE c.sold AND c.current_price IS NOT NULL) AS "minPrice",
        max(c.current_price) FILTER (WHERE c.sold AND c.current_price IS NOT NULL) AS "maxPrice"
      FROM lots c ${detailsJoin(main)} ${main.where}`,
      main.params,
    );

    const total = sumRow?.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / perPage));
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * perPage;

    const pageParams: Param[] = [...main.params, perPage, offset];
    const limitIdx = main.params.length + 1;
    const offsetIdx = main.params.length + 2;
    const rows =
      total > 0
        ? await this.all<ClosedBrowseRow>(
            `${CLOSED_BROWSE_SELECT} ${main.where} ORDER BY ${orderBy} LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
            pageParams,
          )
        : [];
    const items = await this.toClosedBrowseItems(rows);

    const summary = {
      total,
      soldCount: sumRow?.soldCount ?? 0,
      avgPrice: sumRow?.avgPrice ?? null,
      medianPrice: sumRow?.medianPrice ?? null,
      minPrice: sumRow?.minPrice ?? null,
      maxPrice: sumRow?.maxPrice ?? null,
    };

    let facets: ClosedBrowseFacets | undefined;
    if (query.includeFacets) {
      const catF = buildClosedWhere(query, resolvedTerms, 'category');
      const condF = buildClosedWhere(query, resolvedTerms, 'condition');
      const locF = buildClosedWhere(query, resolvedTerms, 'location');
      const brandF = buildClosedWhere(query, resolvedTerms, 'brand');

      const categories = await this.all<ClosedFacet>(
        `SELECT c.category AS value, COALESCE(cat.label, c.category) AS label, count(*)::int AS count
        FROM lots c
        ${detailsJoin(catF)}
        LEFT JOIN categories cat ON cat.value = c.category
        ${appendCond(catF.where, 'c.category IS NOT NULL')}
        GROUP BY c.category, cat.label
        ORDER BY count DESC, label`,
        catF.params,
      );

      const conditions = await this.all<ClosedFacet>(
        `SELECT k.label AS value, k.label AS label, count(*)::int AS count
        FROM lots c
        ${detailsJoin(condF)}
        JOIN conditions k ON k.value = c.condition
        ${condF.where}
        GROUP BY k.value, k.label
        ORDER BY count DESC, k.label`,
        condF.params,
      );

      const locations = await this.all<ClosedFacet>(
        `SELECT p.name AS value, p.name AS label, count(*)::int AS count
        FROM lots c
        ${detailsJoin(locF)}
        JOIN locations p ON p.id = c.location
        ${locF.where}
        GROUP BY p.id, p.name
        ORDER BY count DESC, p.name`,
        locF.params,
      );

      const topBrands = await this.all<ClosedFacet>(
        brandFacetsSql(
          appendCond(brandF.where, "d.brand IS NOT NULL AND btrim(d.brand) != ''"),
          'LIMIT 60',
        ),
        brandF.params,
      );

      // Include any selected brands that fell outside the top 60 so they remain toggleable.
      const selectedBrandKeys = (query.brands ?? []).map(brandKey).filter(Boolean);
      const presentBrandKeys = new Set(topBrands.map(b => b.value));
      const missingBrandKeys = selectedBrandKeys.filter(k => !presentBrandKeys.has(k));
      let brands = topBrands;
      if (missingBrandKeys.length) {
        const extraParams: Param[] = [...brandF.params, missingBrandKeys];
        const extraBrands = await this.all<ClosedFacet>(
          brandFacetsSql(
            appendCond(
              brandF.where,
              `d.brand IS NOT NULL AND ${BRAND_KEY_SQL} = ANY($${extraParams.length}::text[])`,
            ),
          ),
          extraParams,
        );
        const byKey = new Map(extraBrands.map(b => [b.value, b]));
        brands = [
          ...topBrands,
          ...missingBrandKeys.map(k => byKey.get(k) ?? { value: k, label: k, count: 0 }),
        ];
      }

      facets = { categories, conditions, locations, brands };
    }

    return {
      items,
      page,
      perPage,
      totalPages,
      summary,
      ...(facets ? { facets } : {}),
    };
  }

  /**
   * Closed lots whose final price hasn't been asked for yet (ended before `nowMs`, epoch ms), or
   * whose dubious final price is due to be asked for again (ended `RECHECK_AFTER` before), oldest
   * first.
   */
  async pendingCloses(
    nowMs: number,
  ): Promise<{ id: number; auctionPeriod: string | null; recheck: boolean }[]> {
    return (
      await this.all<{ id: string | number; auctionPeriod: string | null; recheck: boolean }>(
        `SELECT id, auction_period AS "auctionPeriod", final = 2 AS recheck FROM lots
        WHERE NOT is_open AND ((final = 0 AND ends_at_ms <= $1) OR (final = 2 AND ends_at_ms <= $2))
        ORDER BY ends_at_ms`,
        [nowMs, nowMs - ms(RECHECK_AFTER)],
      )
    ).map(r => ({ id: toInt(r.id), auctionPeriod: r.auctionPeriod, recheck: r.recheck }));
  }

  /**
   * Record a closed lot's final state from the site (to be asked for again later with `recheck`),
   * or with null, that the site no longer has it.
   */
  async finishClose(id: number, lot: Lot | null, recheck = false): Promise<void> {
    await this.serializeCatalog(() =>
      this.tx(async tx => {
        if (lot) {
          if (await this.get('SELECT 1 FROM lots WHERE id = $1 AND is_open', [id], tx)) {
            return;
          }
          await this.writeLookups([lot], tx);
          await this.run(upsertClosedSql(1), closedRow(lot, recheck ? 2 : 1), tx);
          await this.touchCloses([id], tx);
        } else {
          await this.run('UPDATE lots SET final = -1 WHERE id = $1 AND NOT is_open', [id], tx);
        }
        await this.bumpClosedRev(tx);
      }),
    );
  }

  async reopenLot(lot: Lot): Promise<void> {
    await this.serializeCatalog(() =>
      this.tx(async tx => {
        const previous = await this.get<{
          is_leading: boolean | null;
          your_max_bid: number | null;
          is_watchlisted: boolean | null;
          has_bid: boolean | null;
          first_seen_at: string | null;
        }>(
          `SELECT is_leading, your_max_bid, is_watchlisted, has_bid, first_seen_at
           FROM lots WHERE id = $1 AND NOT is_open FOR UPDATE`,
          [lot.id],
          tx,
        );
        if (!previous) {
          return;
        }
        const reopened: Lot = {
          ...lot,
          your_standing:
            previous.is_leading === null
              ? null
              : { is_leading: previous.is_leading, your_max_bid: previous.your_max_bid },
          is_watchlisted: previous.is_watchlisted ?? lot.is_watchlisted,
          has_bid: previous.has_bid ?? lot.has_bid,
          firstSeenAt: previous.first_seen_at === null ? undefined : Number(previous.first_seen_at),
        };
        await this.writeLots([reopened], await this.nextCounter('seq', tx), tx);
        await this.touchCloses([lot.id], tx);
        await this.bumpClosedRev(tx);
      }),
    );
  }

  /** Upsert Won/Lost control-panel rows into `scratch.won_lost` for manual querying. */
  async saveWonLost(section: 'won' | 'lost', rows: Record<string, unknown>[]): Promise<void> {
    const str = (v: unknown) => (typeof v === 'string' ? v : null);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const byId = new Map<number, Param[]>();
    for (const r of rows) {
      const lotId = num(r['lot_id']);
      if (lotId === null || !Number.isInteger(lotId)) {
        continue;
      }
      byId.set(lotId, [
        lotId,
        section,
        str(r['auction_period']),
        str(r['title']),
        str(r['lot_number']),
        str(r['location_name']),
        num(r['final_price']),
        str(r['item_status']),
        str(r['fulfillment_status']),
        str(r['collect_by_date']),
        JSON.stringify(r),
      ]);
    }
    const entries = [...byId.values()];
    if (!entries.length) {
      return;
    }
    const cols =
      'lot_id, section, auction_period, title, lot_number, location_name, final_price, item_status, fulfillment_status, collect_by_date, raw';
    for (const chunk of batches(entries)) {
      const placeholders = chunk
        .map((_, i) => {
          const base = i * 11;
          return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}::text::jsonb)`;
        })
        .join(', ');
      await this.run(
        `INSERT INTO "${this.scratchSchema}".won_lost (${cols})
         VALUES ${placeholders}
         ON CONFLICT (lot_id) DO UPDATE SET
           section = EXCLUDED.section,
           auction_period = EXCLUDED.auction_period,
           title = EXCLUDED.title,
           lot_number = EXCLUDED.lot_number,
           location_name = EXCLUDED.location_name,
           final_price = EXCLUDED.final_price,
           item_status = EXCLUDED.item_status,
           fulfillment_status = EXCLUDED.fulfillment_status,
           collect_by_date = EXCLUDED.collect_by_date,
           raw = EXCLUDED.raw,
           updated_at = now()`,
        chunk.flat(),
      );
    }
  }
}
