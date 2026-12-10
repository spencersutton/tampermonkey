// PostgreSQL storage (via Bun.SQL): the catalog, catalog meta, synced
// settings, the site login cookies, sessions of this app's own password login,
// item types, every lot that has left the catalog with its final price, and
// the last detail fetched for each lot (description, quantity, brand/model),
// kept after the lot closes.
//
// A lot is a row of `lots` with its site category, condition and location in
// lookup tables, its images in `lot_images`, its item type joined from
// `item_types` (by brand/model when known, or by title when identity is
// missing), and its most recent past closes in `lot_past_closes`, pointing at
// `closed_lots`. The store hands lots out, and takes them in, as one object
// each, in the shape the app gets them (ServerLot in src/app/server/api.ts).
//
// Every full pull that changes anything gets a new sequence number, and each
// lot row records the sequence of its last change, so a client that has seen
// sequence N only needs the rows with seq > N (plus the current id list, to
// drop lots that are gone). Changes are found by comparing lots as a whole, so
// a lot read back must equal the one stored: optional fields are left out, not
// set to undefined.
import { SQL } from 'bun';
import { dequal } from 'dequal';

import { addAttr, type Attrs } from '../shared/attrs';
import {
  type ClosedBrowseFacets,
  type ClosedBrowseItem,
  type ClosedBrowseResult,
  type ClosedFacet,
  type ClosedFinalStatus,
  type ClosedSort,
  type SoldFilter,
} from '../shared/closed';
import { brandModelKey, ItemTypeIndex } from '../shared/identity';
import { type CustomCategory, type HiddenLot, KEYS } from '../shared/keys';
import {
  endsAtMs,
  type LotImage,
  type LotMetadata,
  parseLotDescription,
  type PastClose,
  type Standing,
} from '../shared/lot';
import { isRecord } from './json';
import { CREATE_VIEWS_SQL, DROP_VIEWS_SQL } from './views';

export const DEFAULT_DB_URL = 'postgres://localhost:5432/tlx';

const SCHEMA_STATEMENTS = [
  'CREATE TABLE IF NOT EXISTS categories (value TEXT PRIMARY KEY, label TEXT)',
  'CREATE TABLE IF NOT EXISTS conditions (value INTEGER PRIMARY KEY, label TEXT)',
  'CREATE TABLE IF NOT EXISTS locations (id INTEGER PRIMARY KEY, name TEXT)',
  `CREATE TABLE IF NOT EXISTS lots (
    id BIGINT PRIMARY KEY, seq BIGINT NOT NULL, auction_period TEXT, title TEXT NOT NULL, lot_number TEXT NOT NULL,
    category TEXT REFERENCES categories(value), condition INTEGER REFERENCES conditions(value), location INTEGER REFERENCES locations(id),
    is_transferable BOOLEAN NOT NULL, transfer_fee DOUBLE PRECISION, current_price DOUBLE PRECISION, estimated_retail_price DOUBLE PRECISION,
    ends_at TEXT, status TEXT, version INTEGER, bid_count INTEGER, next_min_increment DOUBLE PRECISION,
    is_leading BOOLEAN, your_max_bid DOUBLE PRECISION, is_watchlisted BOOLEAN NOT NULL, has_bid BOOLEAN NOT NULL,
    first_seen_at BIGINT, past_close_count INTEGER NOT NULL DEFAULT 0, group_id BIGINT
  )`,
  'CREATE INDEX IF NOT EXISTS lots_seq ON lots (seq)',
  'DROP INDEX IF EXISTS lots_title',
  `CREATE TABLE IF NOT EXISTS lot_images (
    lot_id BIGINT NOT NULL REFERENCES lots(id), position INTEGER NOT NULL, thumb TEXT, card TEXT, large TEXT,
    PRIMARY KEY (lot_id, position)
  )`,
  `CREATE TABLE IF NOT EXISTS lot_past_closes (
    lot_id BIGINT NOT NULL REFERENCES lots(id), rank INTEGER NOT NULL, closed_id BIGINT NOT NULL,
    PRIMARY KEY (lot_id, rank)
  )`,
  'CREATE INDEX IF NOT EXISTS lot_past_closes_closed ON lot_past_closes (closed_id)',
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS filter_words (word TEXT PRIMARY KEY)',
  'CREATE TABLE IF NOT EXISTS filter_types (type TEXT PRIMARY KEY)',
  'CREATE TABLE IF NOT EXISTS hidden_categories (category TEXT PRIMARY KEY)',
  `CREATE TABLE IF NOT EXISTS custom_categories (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, parent TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS custom_category_types (
    category_id TEXT NOT NULL REFERENCES custom_categories(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    PRIMARY KEY (category_id, type)
  )`,
  'CREATE INDEX IF NOT EXISTS custom_category_types_type ON custom_category_types (type)',
  `CREATE TABLE IF NOT EXISTS custom_category_pinned_attrs (
    category_id TEXT NOT NULL REFERENCES custom_categories(id) ON DELETE CASCADE,
    attr TEXT NOT NULL,
    PRIMARY KEY (category_id, attr)
  )`,
  `CREATE TABLE IF NOT EXISTS hidden_lots (
    lot_id BIGINT PRIMARY KEY, ts BIGINT NOT NULL
  )`,
  'DROP TABLE IF EXISTS item_notes',
  "DELETE FROM meta WHERE key = 'itemNotesRev'",
  "DELETE FROM settings WHERE key = 'itemNotes'",
  'ALTER TABLE hidden_lots DROP COLUMN IF EXISTS href',
  'ALTER TABLE hidden_lots DROP COLUMN IF EXISTS title',
  // Hidden entries only exist for open lots and go away when a lot closes.
  `DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'hidden_lots_lots_fk'
                   AND conrelid = 'hidden_lots'::regclass) THEN
      DELETE FROM hidden_lots WHERE lot_id NOT IN (SELECT id FROM lots);
      ALTER TABLE hidden_lots ADD CONSTRAINT hidden_lots_lots_fk FOREIGN KEY (lot_id)
        REFERENCES lots(id) ON UPDATE CASCADE ON DELETE CASCADE;
    END IF;
  END $$`,
  'CREATE TABLE IF NOT EXISTS app_sessions (id TEXT PRIMARY KEY, created DOUBLE PRECISION NOT NULL)',
  `CREATE TABLE IF NOT EXISTS item_types (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    brand TEXT, model TEXT, title TEXT,
    type TEXT NOT NULL, category TEXT, at DOUBLE PRECISION NOT NULL, manual BOOLEAN NOT NULL DEFAULT FALSE,
    CONSTRAINT item_types_key_check CHECK (
      (brand IS NOT NULL AND model IS NOT NULL AND brand <> '' AND model <> '' AND title IS NULL)
      OR
      (brand IS NULL AND model IS NULL AND title IS NOT NULL)
    )
  )`,
  'CREATE INDEX IF NOT EXISTS item_types_category ON item_types (category)',
  `CREATE TABLE IF NOT EXISTS closed_lots (
    id BIGINT PRIMARY KEY, title TEXT NOT NULL, auction_period TEXT, ends_at BIGINT, price DOUBLE PRECISION, bid_count INTEGER,
    sold BOOLEAN NOT NULL, final INTEGER NOT NULL,
    condition INTEGER REFERENCES conditions(value), location INTEGER REFERENCES locations(id),
    category TEXT REFERENCES categories(value), retail DOUBLE PRECISION, thumb TEXT
  )`,
  'ALTER TABLE closed_lots ADD COLUMN IF NOT EXISTS thumb TEXT',
  'CREATE INDEX IF NOT EXISTS closed_lots_pending ON closed_lots (final, ends_at)',
  'CREATE INDEX IF NOT EXISTS closed_lots_ends_at ON closed_lots (ends_at DESC NULLS LAST, id DESC)',
  `CREATE TABLE IF NOT EXISTS lot_details (
    lot_id BIGINT PRIMARY KEY, description TEXT, quantity INTEGER, brand TEXT, model TEXT, lot_fee DOUBLE PRECISION
  )`,
  'ALTER TABLE lot_details ADD COLUMN IF NOT EXISTS quantity INTEGER',
  'ALTER TABLE lot_details DROP COLUMN IF EXISTS images',
  'ALTER TABLE lot_details DROP COLUMN IF EXISTS bid_history',
  'ALTER TABLE lot_details DROP COLUMN IF EXISTS auction_period',
  'ALTER TABLE lot_details DROP COLUMN IF EXISTS title',
  'ALTER TABLE lot_details DROP COLUMN IF EXISTS status',
  'ALTER TABLE lot_details DROP COLUMN IF EXISTS current_price',
  'ALTER TABLE lot_details DROP COLUMN IF EXISTS fetched_at',
  `CREATE TABLE IF NOT EXISTS manual_attrs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    lot_id BIGINT,
    brand TEXT,
    model TEXT,
    title TEXT,
    name TEXT NOT NULL,
    value TEXT NOT NULL,
    CONSTRAINT manual_attrs_target_check CHECK (
      (lot_id IS NOT NULL AND brand IS NULL AND model IS NULL AND title IS NULL)
      OR
      (lot_id IS NULL AND brand IS NOT NULL AND model IS NOT NULL AND btrim(brand) <> '' AND btrim(model) <> '' AND title IS NULL)
      OR
      (lot_id IS NULL AND brand IS NULL AND model IS NULL AND title IS NOT NULL AND btrim(title) <> '')
    ),
    CONSTRAINT manual_attrs_kv_check CHECK (btrim(name) <> '' AND btrim(value) <> '')
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS manual_attrs_lot_uidx ON manual_attrs (lot_id, lower(btrim(name)), lower(btrim(value))) WHERE lot_id IS NOT NULL',
  `CREATE UNIQUE INDEX IF NOT EXISTS manual_attrs_bm_uidx ON manual_attrs (
    lower(regexp_replace(btrim(brand), '\\s+', ' ', 'g')),
    lower(regexp_replace(btrim(model), '\\s+', ' ', 'g')),
    lower(btrim(name)),
    lower(btrim(value))
  ) WHERE brand IS NOT NULL AND model IS NOT NULL`,
  'CREATE UNIQUE INDEX IF NOT EXISTS manual_attrs_title_uidx ON manual_attrs (title, lower(btrim(name)), lower(btrim(value))) WHERE title IS NOT NULL',
];

// lots: ends_at is the site's ISO 8601 text; is_leading and your_max_bid are
// null without a standing; past_close_count counts every matching closed lot,
// lot_past_closes holds the most recent few; group_id is the smallest id of
// the open lots listing the same item (null when no other does; see groupLots
// in src/shared/identity.ts).
const LOT_COLUMNS =
  'id, seq, auction_period, title, lot_number, category, condition, location, is_transferable, transfer_fee, current_price, ' +
  'estimated_retail_price, ends_at, status, version, bid_count, next_min_increment, is_leading, your_max_bid, is_watchlisted, ' +
  'has_bid, first_seen_at, past_close_count, group_id';
const LOT_UPDATE_SET = [
  'seq',
  'auction_period',
  'title',
  'lot_number',
  'category',
  'condition',
  'location',
  'is_transferable',
  'transfer_fee',
  'current_price',
  'estimated_retail_price',
  'ends_at',
  'status',
  'version',
  'bid_count',
  'next_min_increment',
  'is_leading',
  'your_max_bid',
  'is_watchlisted',
  'has_bid',
  'first_seen_at',
  'past_close_count',
  'group_id',
]
  .map(col => `${col} = EXCLUDED.${col}`)
  .join(', ');

// closed_lots.final: the price is the site's final one (1), the last one a pull saw
// and the site no longer has the lot (-1), or the last one seen, to be asked for (0).
const CLOSED_COLUMNS =
  'id, title, auction_period, ends_at, price, bid_count, sold, final, condition, location, category, retail, thumb';
const CLOSED_UPDATE_SET = ['ends_at', 'price', 'bid_count', 'sold', 'final']
  .map(col => `${col} = EXCLUDED.${col}`)
  .concat('thumb = COALESCE(closed_lots.thumb, EXCLUDED.thumb)')
  .join(', ');

/**
 * Keep static DB-owned fields from `existing`, taking only live, account, and computed fields from
 * `incoming`.
 */
function mergeExistingLot(existing: Lot, incoming: Lot): Lot {
  const merged: Lot = {
    ...existing,
    current_price: incoming.current_price,
    ends_at: incoming.ends_at,
    status: incoming.status,
    version: incoming.version,
    bid_count: incoming.bid_count,
    next_min_increment: incoming.next_min_increment,
    your_standing: incoming.your_standing,
    is_watchlisted: incoming.is_watchlisted,
    has_bid: incoming.has_bid,
  };
  if (incoming.firstSeenAt !== undefined) {
    merged.firstSeenAt = incoming.firstSeenAt;
  } else {
    delete merged.firstSeenAt;
  }
  if (incoming.pastCloses !== undefined) {
    merged.pastCloses = incoming.pastCloses;
  } else {
    delete merged.pastCloses;
  }
  if (incoming.groupId !== undefined) {
    merged.groupId = incoming.groupId;
  } else {
    delete merged.groupId;
  }
  return merged;
}

const SCHEMA_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const BATCH_SIZE = 500;

type Queryable = Pick<SQL, 'unsafe'>;
type Param = string | number | boolean | null | number[] | string[];

/** Bun.SQL returns BIGINT values as strings; convert back to JS number. */
const toInt = (v: string | number): number => Number(v);
const toOptInt = (v: string | number | null): number | null => (v === null ? null : Number(v));

function parseHiddenLots(value: unknown): [number, HiddenLot][] {
  if (!isRecord(value)) {
    return [];
  }
  const entries: [number, HiddenLot][] = [];
  for (const [k, v] of Object.entries(value)) {
    const id = Number(k);
    if (!/^\d+$/.test(k) || !Number.isInteger(id) || id <= 0 || !isRecord(v)) {
      continue;
    }
    const { ts } = v;
    if (typeof ts !== 'number' || !Number.isFinite(ts)) {
      continue;
    }
    entries.push([id, { ts: Math.trunc(ts) }]);
  }
  return entries;
}

function parseCustomCategories(value: unknown): CustomCategory[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const byId = new Map<string, CustomCategory>();
  for (const item of value) {
    if (!isRecord(item)) {
      continue;
    }
    const name = typeof item['name'] === 'string' ? item['name'].trim() : '';
    if (!name) {
      continue;
    }
    const id = typeof item['id'] === 'string' && item['id'].trim() ? item['id'].trim() : name;
    const parent =
      typeof item['parent'] === 'string' && item['parent'].trim()
        ? item['parent'].trim()
        : undefined;
    const types = Array.isArray(item['types'])
      ? [
          ...new Set(
            item['types']
              .filter((t): t is string => typeof t === 'string')
              .map(t => t.trim().toLowerCase())
              .filter(Boolean),
          ),
        ].toSorted()
      : [];
    const pinnedAttrs = Array.isArray(item['pinnedAttrs'])
      ? [
          ...new Set(
            item['pinnedAttrs']
              .filter((a): a is string => typeof a === 'string')
              .map(a => a.trim().toLowerCase())
              .filter(Boolean),
          ),
        ].toSorted()
      : [];
    byId.set(id, {
      id,
      name,
      ...(parent ? { parent } : {}),
      types,
      ...(pinnedAttrs.length ? { pinnedAttrs } : {}),
    });
  }
  return [...byId.values()];
}

/** Build multi-row VALUES placeholders: `($1, $2), ($3, $4)` for `rows` rows of `cols` columns. */
function valuePlaceholders(rows: number, cols: number): string {
  const groups: string[] = [];
  let n = 1;
  for (let r = 0; r < rows; r++) {
    const ph: string[] = [];
    for (let c = 0; c < cols; c++) {
      ph.push(`$${n++}`);
    }
    groups.push(`(${ph.join(', ')})`);
  }
  return groups.join(', ');
}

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

const CLOSED_ORDER: Record<ClosedSort, string> = {
  ended_desc: 'c.ends_at DESC NULLS LAST, c.id DESC',
  ended_asc: 'c.ends_at ASC NULLS LAST, c.id ASC',
  price_asc: 'c.price ASC NULLS LAST, c.id DESC',
  price_desc: 'c.price DESC NULLS LAST, c.id DESC',
  retail_desc: 'c.retail DESC NULLS LAST, c.id DESC',
  pct_asc:
    'CASE WHEN c.retail > 0 AND c.price IS NOT NULL THEN c.price / c.retail ELSE NULL END ASC NULLS LAST, c.id DESC',
  bids_desc: 'c.bid_count DESC NULLS LAST, c.id DESC',
  brand_model_asc:
    "CASE WHEN NULLIF(btrim(d.brand), '') IS NOT NULL AND NULLIF(btrim(d.model), '') IS NOT NULL THEN lower(regexp_replace(btrim(d.brand), '\\s+', ' ', 'g')) ELSE lower(btrim(c.title)) END ASC, " +
    "CASE WHEN NULLIF(btrim(d.brand), '') IS NOT NULL AND NULLIF(btrim(d.model), '') IS NOT NULL THEN lower(regexp_replace(btrim(d.model), '\\s+', ' ', 'g')) ELSE '' END ASC, " +
    'c.ends_at DESC NULLS LAST, c.id DESC',
};

const CLOSED_BROWSE_SELECT = `SELECT c.id, c.title, c.auction_period AS "auctionPeriod", c.ends_at AS "endsAt",
  c.price, c.bid_count AS "bidCount", c.sold, c.final,
  k.label AS condition, p.name AS location, c.category,
  cat.label AS "categoryLabel", c.retail, c.thumb, d.brand, d.model, d.quantity, d.description,
  d.lot_fee AS "lotFee"
  FROM closed_lots c
  LEFT JOIN lot_details d ON d.lot_id = c.id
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

const BRAND_KEY_SQL = `lower(regexp_replace(btrim(d.brand), '\\s+', ' ', 'g'))`;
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

function buildClosedWhere(
  query: ClosedBrowseQuery,
  terms: SearchTerm[],
  omit?: ClosedFacetDim,
): { where: string; params: Param[]; needsDetails: boolean } {
  const parts: string[] = [];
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
    const keys = query.brands.map(b => b.trim().replace(/\s+/g, ' ').toLowerCase()).filter(Boolean);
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
    parts.push(`c.price >= ${push(query.priceMin)}`);
  }
  if (query.priceMax != null) {
    parts.push(`c.price <= ${push(query.priceMax)}`);
  }
  if (query.retailMin != null) {
    parts.push(`c.retail >= ${push(query.retailMin)}`);
  }
  if (query.retailPctMax != null) {
    parts.push(
      `(c.retail > 0 AND c.price IS NOT NULL AND (c.price / c.retail) * 100 <= ${push(query.retailPctMax)})`,
    );
  }
  if (query.minBids != null) {
    parts.push(`c.bid_count >= ${push(query.minBids)}`);
  }
  if (query.sinceMs != null) {
    parts.push(`c.ends_at >= ${push(query.sinceMs)}`);
  }

  return {
    where: parts.length ? `WHERE ${parts.join(' AND ')}` : '',
    params,
    needsDetails,
  };
}

/** Something with a title, and maybe an id and identity: what item types are looked up by. */
export interface Item {
  id?: number;
  title: string;
  brand?: Nullable<string>;
  model?: Nullable<string>;
  description?: Nullable<string>;
  quantity?: Nullable<number>;
  category?: { value: string; label?: string | null } | null | undefined;
  itemType?: string | undefined;
  manualAttrs?: Attrs | undefined;
}

/** A lot detail as saved (RawLotDetail in src/shared/lot.ts; tests may leave fields out). */
export interface Detail {
  id: number;
  description?: Nullable<string>;
  brand?: Nullable<string>;
  model?: Nullable<string>;
  lot_fee?: Nullable<number>;
}

/** Ends at, as the epoch ms closed_lots keeps. */
const endsAtColumn = (lot: Lot) => {
  const ms = endsAtMs(lot);
  return Number.isNaN(ms) ? null : ms;
};

export interface CatalogMeta {
  fetchedAt: number | null; // when the last complete pull finished (epoch ms)
  pullStartedAt: number | null; // when the last pull (successful or not) started – rate limit anchor
  count: number; // lot count the API reported in the last complete pull
  authed: boolean; // whether that pull carried account data
}

export interface LotPatch {
  version?: number;
  current_price?: number;
  bid_count?: number;
  next_min_increment?: number;
  ends_at?: string;
  status?: string;
  your_standing?: Standing | null;
  is_watchlisted?: boolean;
  has_bid?: boolean;
  /** Ignore the whole patch when `version` is older than what is stored (for detail GETs). */
  requireFreshVersion?: boolean;
}

export interface CatalogChanges {
  seq: number;
  lots: Lot[]; // each changed lot
  ids: number[]; // every lot id currently stored
}

const num = (v: unknown) => (typeof v === 'number' ? v : null);
const now = () => Date.now() / 1000;

function catalogMeta(v: unknown): CatalogMeta {
  const field = (key: keyof CatalogMeta): unknown => (isRecord(v) ? v[key] : undefined);
  return {
    fetchedAt: num(field('fetchedAt')),
    pullStartedAt: num(field('pullStartedAt')),
    count: Math.trunc(num(field('count')) ?? 0),
    authed: field('authed') === true,
  };
}

/** A lot as a lots row (LOT_COLUMNS order). */
function lotRow(lot: Lot, seq: number): Param[] {
  const s = lot.your_standing;
  return [
    lot.id,
    seq,
    lot.auction_period,
    lot.title,
    lot.lot_number,
    lot.category.value,
    lot.condition.value,
    lot.location.id,
    lot.is_transferable,
    lot.transfer_fee,
    lot.current_price,
    lot.estimated_retail_price,
    lot.ends_at,
    lot.status,
    lot.version,
    lot.bid_count,
    lot.next_min_increment,
    s ? s.is_leading : null,
    s ? s.your_max_bid : null,
    lot.is_watchlisted,
    lot.has_bid,
    lot.firstSeenAt ?? null,
    lot.pastCloses?.n ?? 0,
    lot.groupId ?? null,
  ];
}

/**
 * A lot as a closed_lots row (CLOSED_COLUMNS order). Until the final price is known, a lot with
 * bids counts as sold.
 */
function closedRow(lot: Lot, final: number): Param[] {
  const sold = final === 1 ? lot.status === 'sold' : lot.bid_count > 0;
  return [
    lot.id,
    lot.title,
    lot.auction_period,
    endsAtColumn(lot),
    lot.current_price,
    lot.bid_count,
    sold,
    final,
    lot.condition.value,
    lot.location.id,
    lot.category.value,
    lot.estimated_retail_price,
    lot.images[0]?.image_thumb ?? null,
  ];
}

export interface StoreOptions {
  /** Isolate tables in a dedicated Postgres schema (used by tests). */
  schema?: string;
}

export class Store {
  readonly sql: SQL;
  // Indexes rebuilt only after their tables change (this process makes every change).
  private typeIndexCache: ItemTypeIndex | null = null;
  private closedTypesCache: { rev: number; byId: Map<number, string> } | null = null;
  private lastStamp = 0;
  private catalogQueue: Promise<unknown> = Promise.resolve();

  private constructor(sql: SQL) {
    this.sql = sql;
  }

  /**
   * Serialize catalog/sequence mutations so concurrent writers never collide on `seq` or overwrite
   * fresher lots.
   */
  private serializeCatalog<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.catalogQueue.then(fn, fn);
    this.catalogQueue = run.catch(() => {});
    return run;
  }

  /** Connect to PostgreSQL, ensure the schema exists, and run one-time migrations. */
  static async open(url = DEFAULT_DB_URL, options: StoreOptions = {}): Promise<Store> {
    const schema = options.schema;
    if (schema !== undefined && !SCHEMA_IDENT.test(schema)) {
      throw new Error(`Invalid Postgres schema name: ${schema}`);
    }
    const sql = schema ? new SQL({ url, max: 1 }) : new SQL(url);
    const store = new Store(sql);
    try {
      if (schema) {
        await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
        await sql.unsafe(`SET search_path TO "${schema}"`);
      }
      for (const stmt of DROP_VIEWS_SQL) {
        await sql.unsafe(stmt);
      }
      for (const stmt of SCHEMA_STATEMENTS) {
        await sql.unsafe(stmt);
      }
      await store.migrateItemTypes();
      await store.migrateClosedLots();
      await store.migrateFilterWords();
      await store.migrateFilterTypes();
      await store.migrateHiddenLots();
      await store.migrateHiddenCategories();
      await store.migrateCustomCategories();
      await store.ensureViews();
      return store;
    } catch (e) {
      await sql.close();
      throw e;
    }
  }

  /**
   * When a label or tag is saved, in epoch seconds. Strictly increasing, so two corrections in the
   * same millisecond still rank in the order they were made.
   */
  private stamp(): number {
    this.lastStamp = Math.max(Date.now() / 1000, this.lastStamp + 1e-6);
    return this.lastStamp;
  }

  async close(): Promise<void> {
    await this.sql.close();
  }

  private async tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.sql.begin(tx => fn(tx));
  }

  private async all<R>(sql: string, params: Param[] = [], q: Queryable = this.sql): Promise<R[]> {
    const rows: unknown = await q.unsafe(sql, params);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- caller supplies the expected row shape
    return rows as R[];
  }

  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the row type the caller expects
  private async get<R>(
    sql: string,
    params: Param[] = [],
    q: Queryable = this.sql,
  ): Promise<R | null> {
    const rows = await this.all<R>(sql, params, q);
    return rows[0] ?? null;
  }

  private async run(sql: string, params: Param[] = [], q: Queryable = this.sql): Promise<number> {
    const res = await q.unsafe(sql, params);
    return res.count;
  }

  // -- meta -------------------------------------------------------------------
  async getMeta(key: string, q: Queryable = this.sql): Promise<unknown> {
    const row = await this.get<{ value: string }>(
      'SELECT value FROM meta WHERE key = $1',
      [key],
      q,
    );
    return row ? JSON.parse(row.value) : null;
  }

  async setMeta(key: string, value: unknown, q: Queryable = this.sql): Promise<void> {
    await this.run(
      'INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
      [key, JSON.stringify(value ?? null)],
      q,
    );
  }

  private async int(key: string, q: Queryable = this.sql): Promise<number> {
    const v = await this.getMeta(key, q);
    return typeof v === 'number' ? Math.trunc(v) : 0;
  }

  async meta(q: Queryable = this.sql): Promise<CatalogMeta> {
    return catalogMeta(await this.getMeta('catalog', q));
  }

  async writeMeta(patch: Partial<CatalogMeta>): Promise<CatalogMeta> {
    const meta = { ...(await this.meta()), ...patch };
    await this.setMeta('catalog', meta);
    return meta;
  }

  async seq(): Promise<number> {
    return this.int('seq');
  }

  async settingsRev(): Promise<number> {
    return this.int('settingsRev');
  }

  // -- reading lots -------------------------------------------------------------
  /** The lots matching `where` (on lots as l), assembled from their rows. */
  private async load(
    where = '',
    params: Param[] = [],
    q: Queryable = this.sql,
  ): Promise<Map<number, Lot>> {
    interface Row {
      id: string | number;
      period: string | null;
      title: string;
      number: string;
      cat: string | null;
      catLabel: string | null;
      cond: number | null;
      condLabel: string | null;
      loc: number | null;
      locName: string | null;
      transferable: boolean;
      fee: number | null;
      price: number | null;
      retail: number | null;
      ends: string | null;
      status: string | null;
      version: number | null;
      bids: number | null;
      increment: number | null;
      leading: boolean | null;
      maxBid: number | null;
      watched: boolean;
      hasBid: boolean;
      firstSeen: string | number | null;
      n: number;
      groupId: string | number | null;
    }
    const lots = new Map<number, Lot>();
    const rows = await this.all<Row>(
      `SELECT l.id, l.auction_period AS period, l.title, l.lot_number AS number, l.category AS cat, c.label AS "catLabel",
        l.condition AS cond, k.label AS "condLabel", l.location AS loc, p.name AS "locName", l.is_transferable AS transferable,
        l.transfer_fee AS fee, l.current_price AS price, l.estimated_retail_price AS retail, l.ends_at AS ends, l.status,
        l.version, l.bid_count AS bids, l.next_min_increment AS increment, l.is_leading AS leading, l.your_max_bid AS "maxBid",
        l.is_watchlisted AS watched, l.has_bid AS "hasBid", l.first_seen_at AS "firstSeen", l.past_close_count AS n,
        l.group_id AS "groupId"
      FROM lots l LEFT JOIN categories c ON c.value = l.category LEFT JOIN conditions k ON k.value = l.condition
        LEFT JOIN locations p ON p.id = l.location ${where}`,
      params,
      q,
    );
    for (const r of rows) {
      const id = toInt(r.id);
      // The columns are nullable, but every row was written (lotRow) from a complete site lot.
      const lot: Lot = {
        id,
        auction_period: r.period!,
        title: r.title,
        lot_number: r.number,
        category: { value: r.cat!, label: r.catLabel! },
        condition: { value: r.cond!, display_name: r.condLabel! },
        location: { id: r.loc!, name: r.locName! },
        is_transferable: r.transferable,
        transfer_fee: r.fee!,
        current_price: r.price!,
        estimated_retail_price: r.retail!,
        ends_at: r.ends!,
        status: r.status!,
        version: r.version!,
        bid_count: r.bids!,
        next_min_increment: r.increment!,
        your_standing:
          r.leading === null ? null : { is_leading: r.leading, your_max_bid: r.maxBid },
        is_watchlisted: r.watched,
        has_bid: r.hasBid,
        images: [],
      };
      if (r.firstSeen !== null) {
        lot.firstSeenAt = toInt(r.firstSeen);
      }
      if (r.n) {
        lot.pastCloses = { n: r.n, recent: [] };
      }
      if (r.groupId !== null) {
        lot.groupId = toInt(r.groupId);
      }
      lots.set(id, lot);
    }
    if (!lots.size) {
      return lots;
    }
    const lotIds = [...lots.keys()];
    for (const { id, ...im } of await this.all<LotImage & { id: string | number }>(
      `SELECT lot_id AS id, position, thumb AS image_thumb, card AS image_card, large AS image_large
        FROM lot_images WHERE lot_id = ANY($1::bigint[]) ORDER BY lot_id, position`,
      [lotIds],
      q,
    )) {
      lots.get(toInt(id))?.images.push(im);
    }
    for (const c of await this.all<{
      lotId: string | number;
      id: string | number;
      price: number | null;
      endsAt: string | number | null;
      condition: string | null;
      sold: boolean;
      final: number;
    }>(
      `SELECT r.lot_id AS "lotId", c.id, c.price, c.ends_at AS "endsAt", k.label AS condition, c.sold, c.final
        FROM lot_past_closes r
        JOIN closed_lots c ON c.id = r.closed_id
        LEFT JOIN conditions k ON k.value = c.condition
        WHERE r.lot_id = ANY($1::bigint[]) ORDER BY r.lot_id, r.rank`,
      [lotIds],
      q,
    )) {
      // price and endsAt are set on every closed lot (closedRow), though their columns are nullable.
      lots.get(toInt(c.lotId))?.pastCloses?.recent.push({
        id: toInt(c.id),
        price: c.price!,
        endsAt: toOptInt(c.endsAt)!,
        condition: c.condition,
        sold: c.sold,
        final: c.final === 1,
      });
    }
    await this.annotateItems(lots.values(), q);
    return lots;
  }

  /** Every stored lot (used by a pull to merge with what it fetched). */
  async allLots(): Promise<Map<number, Lot>> {
    return this.load();
  }

  async lot(id: number): Promise<Lot | null> {
    return (await this.load('WHERE l.id = $1', [id])).get(id) ?? null;
  }

  // -- item identity, types and tags ----------------------------------------------
  private async typeIndex(q: Queryable = this.sql): Promise<ItemTypeIndex> {
    if (!this.typeIndexCache) {
      const rows = await this.all<{
        brand: string | null;
        model: string | null;
        title: string | null;
        type: string;
        at: number;
        manual: boolean;
      }>('SELECT brand, model, title, type, at, manual FROM item_types', [], q);
      this.typeIndexCache = new ItemTypeIndex(rows);
    }
    return this.typeIndexCache;
  }

  private changedTypes() {
    this.typeIndexCache = null;
    this.closedTypesCache = null;
  }

  /** Resolved item type for every archived closed lot, cached by `closedRev` and `item_types`. */
  private async closedTypes(q: Queryable = this.sql): Promise<Map<number, string>> {
    const rev = await this.int('closedRev', q);
    if (this.closedTypesCache?.rev === rev) {
      return this.closedTypesCache.byId;
    }
    const index = await this.typeIndex(q);
    const rows = await this.all<{
      id: string | number;
      title: string;
      brand: string | null;
      model: string | null;
    }>(
      'SELECT c.id, c.title, d.brand, d.model FROM closed_lots c LEFT JOIN lot_details d ON d.lot_id = c.id',
      [],
      q,
    );
    const byId = new Map<number, string>();
    for (const r of rows) {
      const match = index.match(r);
      if (match) {
        byId.set(toInt(r.id), match.type);
      }
    }
    this.closedTypesCache = { rev, byId };
    return byId;
  }

  /** Attach saved brand/model details and DB titles (by `idField`), including to Won/Lost pages. */
  async annotateIdentities<T extends object>(
    lots: Iterable<T>,
    idField: keyof T & string,
    q: Queryable = this.sql,
  ): Promise<void> {
    const list = [...lots];
    const ids: number[] = [];
    for (const lot of list) {
      const id: unknown = lot[idField];
      if (typeof id === 'number') {
        ids.push(id);
      }
    }
    if (!ids.length) {
      return;
    }
    const [detailRows, titleRows] = await Promise.all([
      this.all<{
        lotId: string | number;
        brand: string | null;
        model: string | null;
        lotFee: number | null;
      }>(
        'SELECT lot_id AS "lotId", brand, model, lot_fee AS "lotFee" FROM lot_details WHERE lot_id = ANY($1::bigint[])',
        [ids],
        q,
      ),
      this.all<{ id: string | number; title: string }>(
        `SELECT id, title FROM lots WHERE id = ANY($1::bigint[])
         UNION ALL
         SELECT id, title FROM closed_lots WHERE id = ANY($1::bigint[])`,
        [ids],
        q,
      ),
    ]);
    const byId = new Map(
      detailRows.map(r => [
        toInt(r.lotId),
        {
          brand: r.brand,
          model: r.model,
          ...(r.lotFee === null ? {} : { lot_fee: r.lotFee }),
        },
      ]),
    );
    const titlesById = new Map(titleRows.map(r => [toInt(r.id), r.title]));
    for (const lot of list) {
      const id: unknown = lot[idField];
      if (typeof id !== 'number') {
        continue;
      }
      const identity = byId.get(id);
      if (identity) {
        Object.assign(lot, identity);
      }
      const title = titlesById.get(id);
      if (title !== undefined) {
        Object.assign(lot, { title });
      }
    }
  }

  /**
   * Attach cached details (brand, model, description, quantity) and item types (before comparing a
   * catalog pull, or reading lots).
   */
  async annotateItems(lots: Iterable<Item>, q: Queryable = this.sql): Promise<void> {
    const list = [...lots];
    const ids = list.map(lot => lot.id).filter((id): id is number => typeof id === 'number');
    if (ids.length) {
      const rows = await this.all<{
        lotId: string | number;
        brand: string | null;
        model: string | null;
        description: string | null;
        quantity: number | null;
        lotFee: number | null;
      }>(
        'SELECT lot_id AS "lotId", brand, model, description, quantity, lot_fee AS "lotFee" FROM lot_details WHERE lot_id = ANY($1::bigint[])',
        [ids],
        q,
      );
      const byId = new Map(
        rows.map(r => [
          toInt(r.lotId),
          {
            brand: r.brand,
            model: r.model,
            description: r.description,
            quantity: r.quantity,
            ...(r.lotFee === null ? {} : { lot_fee: r.lotFee }),
          },
        ]),
      );
      for (const lot of list) {
        const detail = typeof lot.id === 'number' ? byId.get(lot.id) : undefined;
        if (detail) {
          Object.assign(lot, detail);
        }
      }
    }
    const index = await this.typeIndex(q);
    for (const lot of list) {
      const record = index.match(lot);
      if (record) {
        lot.itemType = record.type;
      } else {
        delete lot.itemType;
      }
    }
    await this.annotateManualAttrs(list, q);
  }

  private async annotateManualAttrs(list: Item[], q: Queryable): Promise<void> {
    if (!list.length) {
      return;
    }
    const rows = await this.all<{
      lotId: string | number | null;
      brand: string | null;
      model: string | null;
      title: string | null;
      name: string;
      value: string;
    }>(
      'SELECT lot_id AS "lotId", brand, model, title, name, value FROM manual_attrs ORDER BY id',
      [],
      q,
    );
    if (!rows.length) {
      for (const lot of list) {
        delete lot.manualAttrs;
      }
      return;
    }
    const byLot = new Map<number, [string, string][]>();
    const byIdentity = new Map<string, [string, string][]>();
    const byTitle = new Map<string, [string, string][]>();
    for (const r of rows) {
      const pair: [string, string] = [r.name, r.value];
      if (r.lotId !== null) {
        byLot.getOrInsertComputed(toInt(r.lotId), () => []).push(pair);
      } else if (r.brand !== null && r.model !== null) {
        const bm = brandModelKey({ brand: r.brand, model: r.model });
        if (bm) {
          byIdentity.getOrInsertComputed(bm, () => []).push(pair);
        }
      } else if (r.title !== null) {
        byTitle.getOrInsertComputed(r.title, () => []).push(pair);
      }
    }
    for (const lot of list) {
      const out: Attrs = {};
      const addAll = (pairs?: [string, string][]) => {
        if (!pairs) {
          return;
        }
        for (const [name, value] of pairs) {
          addAttr(out, name, value);
        }
      };
      if (typeof lot.id === 'number') {
        addAll(byLot.get(lot.id));
      }
      const bm = brandModelKey(lot);
      if (bm) {
        addAll(byIdentity.get(bm));
      }
      addAll(byTitle.get(lot.title));
      if (Object.keys(out).length) {
        lot.manualAttrs = out;
      } else {
        delete lot.manualAttrs;
      }
    }
  }

  private async titles(q: Queryable = this.sql): Promise<Item[]> {
    const items = (
      await this.all<{ id: string | number; title: string }>('SELECT id, title FROM lots', [], q)
    ).map(r => ({ id: toInt(r.id), title: r.title }));
    await this.annotateItems(items, q);
    return items;
  }

  private async typeAssignments(q: Queryable = this.sql): Promise<Map<number, string | null>> {
    return new Map((await this.titles(q)).map(lot => [lot.id!, lot.itemType ?? null]));
  }

  /** Give lots whose assignment changed a new sequence; returns their new values, by lot id. */
  private async touchChanges<V>(
    previous: Map<number, V>,
    current: Map<number, V>,
    q: Queryable,
  ): Promise<Map<number, V>> {
    const changed = new Map(
      current.entries().filter(([i, v]) => !dequal(previous.get(i) ?? null, v)),
    );
    if (changed.size) {
      const seq = (await this.int('seq', q)) + 1;
      await this.run(
        'UPDATE lots SET seq = $1 WHERE id = ANY($2::bigint[])',
        [seq, [...changed.keys()]],
        q,
      );
      await this.setMeta('seq', seq, q);
    }
    return changed;
  }

  // -- writing lots ----------------------------------------------------------------
  /** Upsert category, condition and location lookup rows referenced by these lots. */
  private async writeLookups(lots: Lot[], q: Queryable): Promise<void> {
    type Pick = (l: Lot) => [string | number, string];
    const lookups: [string, string, string, Pick][] = [
      ['categories', 'value', 'label', l => [l.category.value, l.category.label]],
      ['conditions', 'value', 'label', l => [l.condition.value, l.condition.display_name]],
      ['locations', 'id', 'name', l => [l.location.id, l.location.name]],
    ];
    for (const [table, key, label, pick] of lookups) {
      const pairs = new Map<string | number, string>();
      for (const lot of lots) {
        const [k, v] = pick(lot);
        pairs.set(k, v);
      }
      const entries = [...pairs.entries()];
      if (entries.length) {
        const params: Param[] = entries.flat();
        await this.run(
          `INSERT INTO ${table} (${key}, ${label}) VALUES ${valuePlaceholders(entries.length, 2)} ON CONFLICT (${key}) DO UPDATE SET ${label} = EXCLUDED.${label}`,
          params,
          q,
        );
      }
    }
  }

  /** Store these lots under this sequence, replacing their old rows (in the caller's transaction). */
  private async writeLots(lots: Lot[], seq: number, q: Queryable): Promise<void> {
    if (!lots.length) {
      return;
    }
    await this.writeLookups(lots, q);

    const lotIds = lots.map(l => l.id);
    await this.run('DELETE FROM lot_images WHERE lot_id = ANY($1::bigint[])', [lotIds], q);
    await this.run('DELETE FROM lot_past_closes WHERE lot_id = ANY($1::bigint[])', [lotIds], q);

    for (let i = 0; i < lots.length; i += BATCH_SIZE) {
      const chunk = lots.slice(i, i + BATCH_SIZE);
      const params: Param[] = chunk.flatMap(lot => lotRow(lot, seq));
      await this.run(
        `INSERT INTO lots (${LOT_COLUMNS}) VALUES ${valuePlaceholders(chunk.length, 24)} ON CONFLICT (id) DO UPDATE SET ${LOT_UPDATE_SET}`,
        params,
        q,
      );
    }

    const imageRows: Param[][] = [];
    const closeRows: Param[][] = [];
    for (const lot of lots) {
      for (const im of lot.images) {
        imageRows.push([lot.id, im.position, im.image_thumb, im.image_card, im.image_large]);
      }
      (lot.pastCloses?.recent ?? []).forEach((c, n) => closeRows.push([lot.id, n, c.id]));
    }
    for (let i = 0; i < imageRows.length; i += BATCH_SIZE) {
      const chunk = imageRows.slice(i, i + BATCH_SIZE);
      await this.run(
        `INSERT INTO lot_images (lot_id, position, thumb, card, large) VALUES ${valuePlaceholders(chunk.length, 5)}`,
        chunk.flat(),
        q,
      );
    }
    for (let i = 0; i < closeRows.length; i += BATCH_SIZE) {
      const chunk = closeRows.slice(i, i + BATCH_SIZE);
      await this.run(
        `INSERT INTO lot_past_closes (lot_id, rank, closed_id) VALUES ${valuePlaceholders(chunk.length, 3)}`,
        chunk.flat(),
        q,
      );
    }
  }

  private async deleteLots(ids: number[], q: Queryable): Promise<void> {
    if (!ids.length) {
      return;
    }
    await this.run('DELETE FROM lot_images WHERE lot_id = ANY($1::bigint[])', [ids], q);
    await this.run('DELETE FROM lot_past_closes WHERE lot_id = ANY($1::bigint[])', [ids], q);
    await this.run('DELETE FROM lots WHERE id = ANY($1::bigint[])', [ids], q);
  }

  /**
   * Give the lots listing any of these closed lots among their past closes a new sequence (what
   * they show changed).
   */
  private async touchCloses(closedIds: number[], q: Queryable): Promise<void> {
    if (!closedIds.length) {
      return;
    }
    const seq = (await this.int('seq', q)) + 1;
    const changes = await this.run(
      'UPDATE lots SET seq = $1 WHERE id IN (SELECT lot_id FROM lot_past_closes WHERE closed_id = ANY($2::bigint[]))',
      [seq, closedIds],
      q,
    );
    if (changes) {
      await this.setMeta('seq', seq, q);
    }
  }

  private async bumpClosedRev(q: Queryable): Promise<void> {
    await this.setMeta('closedRev', (await this.int('closedRev', q)) + 1, q);
  }

  /**
   * Store a full pull: changed lots get the next sequence, missing ones move to closed_lots.
   * Returns the sequence.
   */
  async replaceAll(lots: Iterable<Lot>, meta: Partial<CatalogMeta> = {}): Promise<number> {
    const incoming = [...lots];
    return this.serializeCatalog(async () => {
      const old = await this.load();
      let seq = await this.int('seq');
      const fresh = new Map(
        incoming.map(lot => {
          const prev = old.get(lot.id);
          return [lot.id, prev ? mergeExistingLot(prev, lot) : lot] as const;
        }),
      );
      await this.annotateItems(fresh.values());
      const changed = fresh
        .values()
        .filter(lot => !dequal(old.get(lot.id), lot))
        .toArray();
      const gone = old
        .keys()
        .filter(i => !fresh.has(i))
        .toArray();
      const back = fresh
        .keys()
        .filter(i => !old.has(i))
        .toArray(); // usually new, but may have been taken for closed
      return this.tx(async tx => {
        if (changed.length || gone.length) {
          seq += 1;
          await this.writeLots(changed, seq, tx);
          // Closing lots unhides them; delete explicitly (rather than via the
          // FK cascade) to know whether clients need the new hidden set.
          const unhidden = gone.length
            ? await this.run('DELETE FROM hidden_lots WHERE lot_id = ANY($1::bigint[])', [gone], tx)
            : 0;
          if (unhidden > 0) {
            const rev = (await this.int('settingsRev', tx)) + 1;
            await this.setMeta('hiddenLotsRev', rev, tx);
            await this.setMeta('settingsRev', rev, tx);
          }
          await this.deleteLots(gone, tx);
          await this.setMeta('seq', seq, tx);
        }
        if (gone.length || back.length) {
          if (back.length) {
            await this.run('DELETE FROM closed_lots WHERE id = ANY($1::bigint[])', [back], tx);
            await this.touchCloses(back, tx);
          }
          for (let i = 0; i < gone.length; i += BATCH_SIZE) {
            const chunk = gone.slice(i, i + BATCH_SIZE);
            const params = chunk.flatMap(id => closedRow(old.get(id)!, 0));
            await this.run(
              `INSERT INTO closed_lots (${CLOSED_COLUMNS}) VALUES ${valuePlaceholders(chunk.length, 13)} ON CONFLICT (id) DO UPDATE SET ${CLOSED_UPDATE_SET}`,
              params,
              tx,
            );
          }
          await this.bumpClosedRev(tx);
        }
        await this.setMeta('catalog', { ...(await this.meta(tx)), ...meta }, tx);
        return this.int('seq', tx);
      });
    });
  }

  /** Lots changed after sequence `since` (all of them for 0) and the current id list. */
  async changes(since: number): Promise<CatalogChanges> {
    const seq = await this.int('seq');
    const from = since > seq ? 0 : since; // the client saw a newer (since reset) database: send everything
    return {
      seq,
      lots: (await this.load('WHERE l.seq > $1', [from])).values().toArray(),
      ids: (await this.all<{ id: string | number }>('SELECT id FROM lots')).map(r => toInt(r.id)),
    };
  }

  /**
   * Let fn change every stored lot in place (it sees them all at once), giving the changed ones a
   * new sequence. Returns how many changed.
   */
  async updateLots(fn: (lots: Lot[]) => void): Promise<number> {
    return this.serializeCatalog(async () => {
      const seq = (await this.int('seq')) + 1;
      const old = await this.load();
      const lots = old
        .values()
        .map(lot => structuredClone(lot))
        .toArray();
      fn(lots);
      const changed = lots.filter(lot => !dequal(lot, old.get(lot.id)));
      if (changed.length) {
        await this.tx(async tx => {
          await this.writeLots(changed, seq, tx);
          await this.setMeta('seq', seq, tx);
        });
      }
      return changed.length;
    });
  }

  /**
   * Apply a partial live/account update to one open lot (from a proxied bid, watchlist toggle, or
   * lot detail fetch), bumping `seq` only if something changed.
   */
  async patchLot(id: number, patch: LotPatch): Promise<boolean> {
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        const cur = await this.get<{
          current_price: number;
          ends_at: string;
          status: string;
          version: number;
          bid_count: number;
          next_min_increment: number;
          is_leading: boolean | null;
          your_max_bid: number | null;
          is_watchlisted: boolean;
          has_bid: boolean;
        }>(
          `SELECT current_price, ends_at, status, version, bid_count, next_min_increment,
                  is_leading, your_max_bid, is_watchlisted, has_bid
             FROM lots WHERE id = $1`,
          [id],
          tx,
        );
        if (!cur) {
          return false;
        }
        if (
          patch.requireFreshVersion &&
          patch.version !== undefined &&
          patch.version < cur.version
        ) {
          return false;
        }
        const applyLive = patch.version === undefined || patch.version > cur.version;
        const nextVersion = applyLive && patch.version !== undefined ? patch.version : cur.version;
        const nextPrice =
          applyLive && patch.current_price !== undefined ? patch.current_price : cur.current_price;
        const nextBidCount =
          applyLive && patch.bid_count !== undefined ? patch.bid_count : cur.bid_count;
        const nextIncrement =
          applyLive && patch.next_min_increment !== undefined
            ? patch.next_min_increment
            : cur.next_min_increment;
        const nextEndsAt = applyLive && patch.ends_at !== undefined ? patch.ends_at : cur.ends_at;
        const nextStatus = applyLive && patch.status !== undefined ? patch.status : cur.status;
        const nextLeading =
          patch.your_standing === undefined
            ? cur.is_leading
            : (patch.your_standing?.is_leading ?? null);
        const nextMaxBid =
          patch.your_standing === undefined
            ? cur.your_max_bid
            : (patch.your_standing?.your_max_bid ?? null);
        const nextWatchlisted =
          patch.is_watchlisted !== undefined ? patch.is_watchlisted : cur.is_watchlisted;
        const nextHasBid = patch.has_bid !== undefined ? patch.has_bid : cur.has_bid;

        const changed =
          nextVersion !== cur.version ||
          nextPrice !== cur.current_price ||
          nextBidCount !== cur.bid_count ||
          nextIncrement !== cur.next_min_increment ||
          nextEndsAt !== cur.ends_at ||
          nextStatus !== cur.status ||
          nextLeading !== cur.is_leading ||
          nextMaxBid !== cur.your_max_bid ||
          nextWatchlisted !== cur.is_watchlisted ||
          nextHasBid !== cur.has_bid;
        if (!changed) {
          return false;
        }
        const seq = (await this.int('seq', tx)) + 1;
        await this.run(
          `UPDATE lots
              SET current_price = $1, ends_at = $2, status = $3, version = $4, bid_count = $5,
                  next_min_increment = $6, is_leading = $7, your_max_bid = $8,
                  is_watchlisted = $9, has_bid = $10, seq = $11
            WHERE id = $12`,
          [
            nextPrice,
            nextEndsAt,
            nextStatus,
            nextVersion,
            nextBidCount,
            nextIncrement,
            nextLeading,
            nextMaxBid,
            nextWatchlisted,
            nextHasBid,
            seq,
            id,
          ],
          tx,
        );
        await this.setMeta('seq', seq, tx);
        return true;
      }),
    );
  }

  // -- closed lots ---------------------------------------------------------------------
  /** Goes up whenever closed_lots changes. */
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
        `SELECT c.id, c.title, c.auction_period AS "auctionPeriod", c.ends_at AS "endsAt", c.price, c.bid_count AS "bidCount",
          c.sold, c.final, k.label AS condition, p.name AS location, c.category, c.retail, d.brand, d.model
        FROM closed_lots c
        LEFT JOIN conditions k ON k.value = c.condition
        LEFT JOIN locations p ON p.id = c.location
        LEFT JOIN lot_details d ON d.lot_id = c.id`,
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
    const rows = await this.all<ClosedBrowseRow>(`${CLOSED_BROWSE_SELECT} WHERE c.id = $1`, [id]);
    const [item] = await this.toClosedBrowseItems(rows);
    return item ?? null;
  }

  /** Multiple archived closed lots by id, preserving the requested order. */
  async closedBrowseItemsByIds(ids: number[]): Promise<ClosedBrowseItem[]> {
    if (!ids.length) {
      return [];
    }
    const rows = await this.all<ClosedBrowseRow>(
      `${CLOSED_BROWSE_SELECT} WHERE c.id = ANY($1::bigint[])`,
      [ids],
    );
    const items = await this.toClosedBrowseItems(rows);
    const byId = new Map(items.map(i => [i.id, i]));
    return ids.map(id => byId.get(id)).filter((i): i is ClosedBrowseItem => i !== undefined);
  }

  /** Paginated, filtered, sorted view of `closed_lots` with summary stats and contextual facets. */
  async browseClosedLots(query: ClosedBrowseQuery = {}): Promise<ClosedBrowseResult> {
    const perPage = Math.max(1, Math.min(200, Math.trunc(query.perPage ?? 60)));
    const requestedPage = Math.max(1, Math.trunc(query.page ?? 1));
    const sort: ClosedSort = query.sort ?? 'ended_desc';
    const orderBy = CLOSED_ORDER[sort];

    const rawTerms = query.q ? parseSearchTerms(query.q) : [];
    let resolvedTerms: SearchTerm[] = [];
    if (rawTerms.length) {
      const typesById = await this.closedTypes();
      resolvedTerms = rawTerms.map(t => {
        const needle = t.value.toLowerCase();
        const typeIds: number[] = [];
        for (const [id, type] of typesById) {
          if (type.toLowerCase().includes(needle)) {
            typeIds.push(id);
          }
        }
        return { ...t, typeIds };
      });
    }

    const main = buildClosedWhere(query, resolvedTerms);
    const mainJoin = main.needsDetails ? 'LEFT JOIN lot_details d ON d.lot_id = c.id' : '';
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
        avg(c.price) FILTER (WHERE c.sold AND c.price IS NOT NULL) AS "avgPrice",
        percentile_cont(0.5) WITHIN GROUP (ORDER BY c.price) FILTER (WHERE c.sold AND c.price IS NOT NULL) AS "medianPrice",
        min(c.price) FILTER (WHERE c.sold AND c.price IS NOT NULL) AS "minPrice",
        max(c.price) FILTER (WHERE c.sold AND c.price IS NOT NULL) AS "maxPrice"
      FROM closed_lots c ${mainJoin} ${main.where}`,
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

      const appendCond = (w: string, extra: string) => (w ? `${w} AND ${extra}` : `WHERE ${extra}`);

      const categories = await this.all<ClosedFacet>(
        `SELECT c.category AS value, COALESCE(cat.label, c.category) AS label, count(*)::int AS count
        FROM closed_lots c
        ${catF.needsDetails ? 'LEFT JOIN lot_details d ON d.lot_id = c.id' : ''}
        LEFT JOIN categories cat ON cat.value = c.category
        ${appendCond(catF.where, 'c.category IS NOT NULL')}
        GROUP BY c.category, cat.label
        ORDER BY count DESC, label`,
        catF.params,
      );

      const conditions = await this.all<ClosedFacet>(
        `SELECT k.label AS value, k.label AS label, count(*)::int AS count
        FROM closed_lots c
        ${condF.needsDetails ? 'LEFT JOIN lot_details d ON d.lot_id = c.id' : ''}
        JOIN conditions k ON k.value = c.condition
        ${condF.where}
        GROUP BY k.value, k.label
        ORDER BY count DESC, k.label`,
        condF.params,
      );

      const locations = await this.all<ClosedFacet>(
        `SELECT p.name AS value, p.name AS label, count(*)::int AS count
        FROM closed_lots c
        ${locF.needsDetails ? 'LEFT JOIN lot_details d ON d.lot_id = c.id' : ''}
        JOIN locations p ON p.id = c.location
        ${locF.where}
        GROUP BY p.id, p.name
        ORDER BY count DESC, p.name`,
        locF.params,
      );

      const topBrands = await this.all<ClosedFacet>(
        `SELECT ${BRAND_KEY_SQL} AS value, MIN(btrim(d.brand)) AS label, count(*)::int AS count
        FROM closed_lots c
        JOIN lot_details d ON d.lot_id = c.id
        ${appendCond(brandF.where, "d.brand IS NOT NULL AND btrim(d.brand) != ''")}
        GROUP BY ${BRAND_KEY_SQL}
        ORDER BY count DESC, label
        LIMIT 60`,
        brandF.params,
      );

      // Include any selected brands that fell outside the top 60 so they remain toggleable.
      const selectedBrandKeys = (query.brands ?? [])
        .map(b => b.trim().replace(/\s+/g, ' ').toLowerCase())
        .filter(Boolean);
      const presentBrandKeys = new Set(topBrands.map(b => b.value));
      const missingBrandKeys = selectedBrandKeys.filter(k => !presentBrandKeys.has(k));
      let brands = topBrands;
      if (missingBrandKeys.length) {
        const extraParams: Param[] = [...brandF.params, missingBrandKeys];
        const extraBrands = await this.all<ClosedFacet>(
          `SELECT ${BRAND_KEY_SQL} AS value, MIN(btrim(d.brand)) AS label, count(*)::int AS count
          FROM closed_lots c
          JOIN lot_details d ON d.lot_id = c.id
          ${appendCond(brandF.where, `d.brand IS NOT NULL AND ${BRAND_KEY_SQL} = ANY($${extraParams.length}::text[])`)}
          GROUP BY ${BRAND_KEY_SQL}
          ORDER BY count DESC, label`,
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
   * Closed lots (ended before `now`, epoch ms) whose final price hasn't been asked for yet, oldest
   * first.
   */
  async pendingCloses(nowMs: number): Promise<{ id: number; auctionPeriod: string | null }[]> {
    return (
      await this.all<{ id: string | number; auctionPeriod: string | null }>(
        'SELECT id, auction_period AS "auctionPeriod" FROM closed_lots WHERE final = 0 AND ends_at <= $1 ORDER BY ends_at',
        [nowMs],
      )
    ).map(r => ({ id: toInt(r.id), auctionPeriod: r.auctionPeriod }));
  }

  /** Record a closed lot's final state from the site, or with null, that the site no longer has it. */
  async finishClose(id: number, lot: Lot | null): Promise<void> {
    await this.serializeCatalog(() =>
      this.tx(async tx => {
        if (lot) {
          await this.writeLookups([lot], tx);
          await this.run(
            `INSERT INTO closed_lots (${CLOSED_COLUMNS}) VALUES ${valuePlaceholders(1, 13)} ON CONFLICT (id) DO UPDATE SET ${CLOSED_UPDATE_SET}`,
            closedRow(lot, 1),
            tx,
          );
          await this.touchCloses([id], tx);
        } else {
          await this.run('UPDATE closed_lots SET final = -1 WHERE id = $1', [id], tx);
        }
        await this.bumpClosedRev(tx);
      }),
    );
  }

  /** Forget a lot taken for closed that is still open. */
  async dropClose(id: number): Promise<void> {
    await this.serializeCatalog(() =>
      this.tx(async tx => {
        await this.run('DELETE FROM closed_lots WHERE id = $1', [id], tx);
        await this.touchCloses([id], tx);
        await this.bumpClosedRev(tx);
      }),
    );
  }

  // -- lot details ------------------------------------------------------------------------
  /** Open lots whose detail hasn't been fetched yet, ending soonest first. */
  async pendingDetails(): Promise<{ id: number; auctionPeriod: string }[]> {
    return (
      await this.all<{ id: string | number; auctionPeriod: string }>(
        `SELECT l.id, l.auction_period AS "auctionPeriod"
         FROM lots l
         LEFT JOIN lot_details d ON d.lot_id = l.id
         WHERE d.lot_id IS NULL AND l.auction_period IS NOT NULL AND l.auction_period != ''
         ORDER BY l.ends_at, l.id`,
      )
    ).map(r => ({ id: toInt(r.id), auctionPeriod: r.auctionPeriod }));
  }

  /** Mark an open lot changed so clients re-fetch it. */
  private async bumpLotSeq(id: number, q: Queryable): Promise<void> {
    const seq = (await this.int('seq', q)) + 1;
    if (await this.run('UPDATE lots SET seq = $1 WHERE id = $2', [seq, id], q)) {
      await this.setMeta('seq', seq, q);
    }
  }

  /** Whether a lot's detail is already saved. */
  async hasLotDetail(id: number): Promise<boolean> {
    return (await this.get('SELECT 1 FROM lot_details WHERE lot_id = $1', [id])) !== null;
  }

  /**
   * Keep a lot's detail (RawLotDetail in src/shared/lot.ts) the first time it is seen, never
   * overwriting an existing DB row (except to fill in a lot fee saved before it was kept). Returns
   * the effective saved detail fields and whether a new row was inserted.
   */
  async saveLotDetail(d: Detail): Promise<{
    brand: string | null;
    model: string | null;
    description: string | null;
    quantity: number | null;
    identityChanged: boolean;
  }> {
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        const previous = await this.get<{
          brand: string | null;
          model: string | null;
          description: string | null;
          quantity: number | null;
        }>(
          'SELECT brand, model, description, quantity FROM lot_details WHERE lot_id = $1',
          [d.id],
          tx,
        );
        const lotFee = typeof d.lot_fee === 'number' ? d.lot_fee : null;
        if (previous) {
          if (
            lotFee !== null &&
            (await this.run(
              'UPDATE lot_details SET lot_fee = $2 WHERE lot_id = $1 AND lot_fee IS NULL',
              [d.id, lotFee],
              tx,
            ))
          ) {
            await this.bumpLotSeq(d.id, tx);
          }
          return {
            brand: previous.brand,
            model: previous.model,
            description: previous.description,
            quantity: previous.quantity,
            identityChanged: false,
          };
        }
        const brand = (d.brand ?? '').trim() || null;
        const model = (d.model ?? '').trim() || null;
        const { description, quantity } = parseLotDescription(d.description);
        await this.run(
          `INSERT INTO lot_details (lot_id, description, quantity, brand, model, lot_fee) VALUES ${valuePlaceholders(1, 6)}
           ON CONFLICT (lot_id) DO NOTHING`,
          [d.id, description, quantity, brand, model, lotFee],
          tx,
        );
        if (await this.get('SELECT 1 FROM closed_lots WHERE id = $1', [d.id], tx)) {
          await this.bumpClosedRev(tx);
        }
        await this.bumpLotSeq(d.id, tx);
        return { brand, model, description, quantity, identityChanged: true };
      }),
    );
  }

  /** Saved item details only; never serve archived auction or account state as current. */
  async lotMetadata(id: number): Promise<LotMetadata | null> {
    const row = await this.get<{
      description: string | null;
      quantity: number | null;
      brand: string | null;
      model: string | null;
    }>('SELECT description, quantity, brand, model FROM lot_details WHERE lot_id = $1', [id]);
    if (!row) {
      return null;
    }
    const metadata: LotMetadata = {
      description: row.description ?? '',
      brand: row.brand,
      model: row.model,
    };
    if (row.quantity !== null) {
      metadata.quantity = row.quantity;
    }
    return metadata;
  }

  // -- item types ----------------------------------------------------------------------------
  /** Stored lots without an item type. */
  async untypedItems(): Promise<Lot[]> {
    return (await this.load())
      .values()
      .filter(lot => !lot.itemType)
      .toArray();
  }

  /** The item types given most often to titles in a site category. */
  async commonTypes(category: string | null, limit: number): Promise<string[]> {
    return (
      await this.all<{ type: string }>(
        'SELECT type FROM item_types WHERE category IS NOT DISTINCT FROM $1 GROUP BY type ORDER BY count(*) DESC, type LIMIT $2',
        [category, limit],
      )
    ).map(r => r.type);
  }

  private async migrateItemTypes(): Promise<void> {
    const cols = (
      await this.all<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = 'item_types'`,
      )
    )
      .map(r => r.column_name)
      .toSet();
    if (!cols.has('id')) {
      await this.tx(async tx => {
        await this.run(
          `CREATE TABLE item_types_new (
            id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
            brand TEXT, model TEXT, title TEXT,
            type TEXT NOT NULL, category TEXT, at DOUBLE PRECISION NOT NULL, manual BOOLEAN NOT NULL DEFAULT FALSE,
            CONSTRAINT item_types_key_check CHECK (
              (brand IS NOT NULL AND model IS NOT NULL AND brand <> '' AND model <> '' AND title IS NULL)
              OR
              (brand IS NULL AND model IS NULL AND title IS NOT NULL)
            )
          )`,
          [],
          tx,
        );
        if (cols.has('item_key')) {
          await this.run(
            `INSERT INTO item_types_new (brand, model, title, type, category, at, manual)
             SELECT
               CASE WHEN item_key LIKE 'bm:%' THEN split_part(substr(item_key, 4), E'\n', 1) ELSE NULL END,
               CASE WHEN item_key LIKE 'bm:%' THEN split_part(substr(item_key, 4), E'\n', 2) ELSE NULL END,
               CASE WHEN item_key LIKE 'title:%' THEN substr(item_key, 7) ELSE NULL END,
               type, category, at, manual
             FROM item_types`,
            [],
            tx,
          );
        } else {
          await this.run(
            `INSERT INTO item_types_new (brand, model, title, type, category, at, manual)
             SELECT DISTINCT ON (brand, model, title) brand, model, title, type, category, at, manual
             FROM (
               SELECT
                 CASE WHEN brand <> '' AND model <> '' THEN brand ELSE NULL END AS brand,
                 CASE WHEN brand <> '' AND model <> '' THEN model ELSE NULL END AS model,
                 CASE WHEN brand <> '' AND model <> '' THEN NULL ELSE title END AS title,
                 type, category, at, manual, title AS raw_title
               FROM item_types
             ) s
             ORDER BY brand, model, title, manual DESC, (CASE WHEN manual THEN at ELSE 0 END) DESC, at DESC, raw_title DESC, type DESC`,
            [],
            tx,
          );
        }
        await this.run('DROP TABLE item_types', [], tx);
        await this.run('ALTER TABLE item_types_new RENAME TO item_types', [], tx);
        await this.run('ALTER INDEX item_types_new_pkey RENAME TO item_types_pkey', [], tx);
        await this.run('ALTER SEQUENCE item_types_new_id_seq RENAME TO item_types_id_seq', [], tx);
      });
    }
    await this.run(
      'CREATE UNIQUE INDEX IF NOT EXISTS item_types_bm_uidx ON item_types (brand, model) WHERE brand IS NOT NULL AND model IS NOT NULL',
    );
    await this.run(
      'CREATE UNIQUE INDEX IF NOT EXISTS item_types_title_uidx ON item_types (title) WHERE title IS NOT NULL',
    );
    await this.run('CREATE INDEX IF NOT EXISTS item_types_category ON item_types (category)');
  }

  private async migrateClosedLots(): Promise<void> {
    const col = await this.get<{ data_type: string }>(
      `SELECT data_type FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'closed_lots' AND column_name = 'condition'`,
    );
    if (col?.data_type !== 'text') {
      return;
    }
    await this.tx(async tx => {
      await this.run(
        `INSERT INTO categories (value, label)
         SELECT DISTINCT category, category FROM closed_lots
         WHERE category IS NOT NULL
         ON CONFLICT (value) DO NOTHING`,
        [],
        tx,
      );
      await this.run(
        `WITH missing AS (
           SELECT DISTINCT c.condition AS label
           FROM closed_lots c
           WHERE c.condition IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM conditions k WHERE k.label = c.condition)
         ), base AS (
           SELECT COALESCE(MAX(value), 0) AS max_val FROM conditions
         )
         INSERT INTO conditions (value, label)
         SELECT base.max_val + row_number() OVER (ORDER BY missing.label), missing.label
         FROM missing, base`,
        [],
        tx,
      );
      await this.run(
        `WITH missing AS (
           SELECT DISTINCT c.location AS name
           FROM closed_lots c
           WHERE c.location IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM locations p WHERE p.name = c.location)
         ), base AS (
           SELECT COALESCE(MAX(id), 0) AS max_id FROM locations
         )
         INSERT INTO locations (id, name)
         SELECT base.max_id + row_number() OVER (ORDER BY missing.name), missing.name
         FROM missing, base`,
        [],
        tx,
      );
      await this.run(
        `ALTER TABLE closed_lots
           ADD COLUMN condition_id INTEGER REFERENCES conditions(value),
           ADD COLUMN location_id INTEGER REFERENCES locations(id)`,
        [],
        tx,
      );
      await this.run(
        `UPDATE closed_lots c SET
           condition_id = (SELECT k.value FROM conditions k WHERE k.label = c.condition LIMIT 1),
           location_id = (SELECT p.id FROM locations p WHERE p.name = c.location LIMIT 1)`,
        [],
        tx,
      );
      await this.run('ALTER TABLE closed_lots DROP COLUMN condition, DROP COLUMN location', [], tx);
      await this.run('ALTER TABLE closed_lots RENAME COLUMN condition_id TO condition', [], tx);
      await this.run('ALTER TABLE closed_lots RENAME COLUMN location_id TO location', [], tx);
      await this.run(
        `ALTER TABLE closed_lots
           ADD CONSTRAINT closed_lots_category_fkey FOREIGN KEY (category) REFERENCES categories(value)`,
        [],
        tx,
      );
    });
  }

  private async ensureViews(): Promise<void> {
    await this.tx(async tx => {
      for (const stmt of CREATE_VIEWS_SQL) {
        await this.run(stmt, [], tx);
      }
    });
  }

  /**
   * Manually add an attribute for this lot's item (brand+model when known, else exact title).
   * Returns updated open lots and the current catalog sequence.
   */
  async addManualAttr(
    lot: Lot,
    name: string,
    value: string,
  ): Promise<{ lots: { id: number; manualAttrs: Attrs | null }[]; seq: number }> {
    const cleanName = name.trim();
    const cleanValue = value.trim();
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        const bm = brandModelKey(lot);
        const brand = bm ? (lot.brand ?? '').trim().replace(/\s+/g, ' ') : null;
        const model = bm ? (lot.model ?? '').trim().replace(/\s+/g, ' ') : null;
        if (brand && model) {
          await this.run(
            `INSERT INTO manual_attrs (brand, model, name, value) VALUES ($1, $2, $3, $4)
             ON CONFLICT (
               lower(regexp_replace(btrim(brand), '\\s+', ' ', 'g')),
               lower(regexp_replace(btrim(model), '\\s+', ' ', 'g')),
               lower(btrim(name)),
               lower(btrim(value))
             ) WHERE brand IS NOT NULL AND model IS NOT NULL DO NOTHING`,
            [brand, model, cleanName, cleanValue],
            tx,
          );
        } else {
          await this.run(
            `INSERT INTO manual_attrs (title, name, value) VALUES ($1, $2, $3)
             ON CONFLICT (title, lower(btrim(name)), lower(btrim(value))) WHERE title IS NOT NULL DO NOTHING`,
            [lot.title, cleanName, cleanValue],
            tx,
          );
        }
        return this.manualAttrResult(lot, tx);
      }),
    );
  }

  /**
   * Remove a manually added attribute matching this lot (by lot_id, brand+model, or title). Returns
   * updated open lots and the current catalog sequence.
   */
  async deleteManualAttr(
    lot: Lot,
    name: string,
    value: string,
  ): Promise<{ lots: { id: number; manualAttrs: Attrs | null }[]; seq: number }> {
    const cleanName = name.trim().toLowerCase();
    const cleanValue = value.trim().toLowerCase();
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        const bm = brandModelKey(lot);
        const normBrand = bm ? (lot.brand ?? '').trim().toLowerCase().replace(/\s+/g, ' ') : null;
        const normModel = bm ? (lot.model ?? '').trim().toLowerCase().replace(/\s+/g, ' ') : null;
        await this.run(
          `DELETE FROM manual_attrs
           WHERE lower(btrim(name)) = $1 AND lower(btrim(value)) = $2
             AND (
               lot_id = $3
               OR ($4::text IS NOT NULL AND $5::text IS NOT NULL
                   AND brand IS NOT NULL AND model IS NOT NULL
                   AND lower(regexp_replace(btrim(brand), '\\s+', ' ', 'g')) = $4
                   AND lower(regexp_replace(btrim(model), '\\s+', ' ', 'g')) = $5)
               OR title = $6
             )`,
          [cleanName, cleanValue, lot.id, normBrand, normModel, lot.title],
          tx,
        );
        return this.manualAttrResult(lot, tx);
      }),
    );
  }

  private async manualAttrResult(
    lot: Lot,
    tx: Queryable,
  ): Promise<{ lots: { id: number; manualAttrs: Attrs | null }[]; seq: number }> {
    const bm = brandModelKey(lot);
    const normBrand = bm ? (lot.brand ?? '').trim().toLowerCase().replace(/\s+/g, ' ') : null;
    const normModel = bm ? (lot.model ?? '').trim().toLowerCase().replace(/\s+/g, ' ') : null;
    const idRows = await this.all<{ id: string | number }>(
      `SELECT l.id
       FROM lots l
       LEFT JOIN lot_details d ON d.lot_id = l.id
       WHERE l.id = $1
          OR ($2::text IS NOT NULL AND $3::text IS NOT NULL
              AND lower(regexp_replace(btrim(COALESCE(d.brand, '')), '\\s+', ' ', 'g')) = $2
              AND lower(regexp_replace(btrim(COALESCE(d.model, '')), '\\s+', ' ', 'g')) = $3)
          OR l.title = $4`,
      [lot.id, normBrand, normModel, lot.title],
      tx,
    );
    const ids = idRows.map(r => toInt(r.id));
    const loaded = ids.length
      ? await this.load('WHERE l.id = ANY($1::bigint[])', [ids], tx)
      : new Map<number, Lot>();
    return {
      lots: [...loaded.values()]
        .sortBy(l => l.id)
        .map(l => ({ id: l.id, manualAttrs: l.manualAttrs ?? null })),
      seq: await this.int('seq', tx),
    };
  }

  /**
   * Persist identity-aware labels and touch only changed effective assignments; returns the new
   * types of the lots whose type changed, by lot id. Automatic labels never replace manual ones
   * unless `replace` is true (explicit regeneration).
   */
  async saveLotTypes(
    labels: Iterable<[Item, string]>,
    { manual = false, replace = false } = {},
  ): Promise<Map<number, string | null>> {
    const items = [...labels];
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        const previous = await this.typeAssignments(tx);
        const index = await this.typeIndex(tx);
        for (const [lot, label] of items) {
          const record = index.match(lot);
          if (!manual && !replace && record?.manual) {
            continue;
          }
          const identity = brandModelKey(lot);
          const category = lot.category?.value ?? null;
          const at = this.stamp();
          if (identity) {
            const [brand, model] = identity.split('\n');
            if (replace && !manual) {
              await this.run(
                `UPDATE item_types SET manual = FALSE
                 WHERE (brand = $1 AND model = $2) OR title = $3`,
                [brand!, model!, lot.title],
                tx,
              );
            }
            await this.run(
              `INSERT INTO item_types (brand, model, title, type, category, at, manual)
               VALUES ($1, $2, NULL, $3, $4, $5, $6)
               ON CONFLICT (brand, model) WHERE brand IS NOT NULL AND model IS NOT NULL DO UPDATE SET
                type = EXCLUDED.type, category = EXCLUDED.category, at = EXCLUDED.at, manual = EXCLUDED.manual`,
              [brand!, model!, label, category, at, manual],
              tx,
            );
          } else {
            if (replace && !manual) {
              await this.run(
                'UPDATE item_types SET manual = FALSE WHERE title = $1',
                [lot.title],
                tx,
              );
            }
            await this.run(
              `INSERT INTO item_types (brand, model, title, type, category, at, manual)
               VALUES (NULL, NULL, $1, $2, $3, $4, $5)
               ON CONFLICT (title) WHERE title IS NOT NULL DO UPDATE SET
                type = EXCLUDED.type, category = EXCLUDED.category, at = EXCLUDED.at, manual = EXCLUDED.manual`,
              [lot.title, label, category, at, manual],
              tx,
            );
          }
        }
        this.changedTypes();
        return this.touchChanges(previous, await this.typeAssignments(tx), tx);
      }),
    );
  }

  // -- settings ------------------------------------------------------------------------------------
  private async filterWordsRev(q: Queryable = this.sql): Promise<number | null> {
    const v = await this.getMeta('filterWordsRev', q);
    return typeof v === 'number' ? Math.trunc(v) : null;
  }

  /** All regex title filter patterns, sorted. */
  async filterWords(q: Queryable = this.sql): Promise<string[]> {
    return (
      await this.all<{ word: string }>('SELECT word FROM filter_words ORDER BY word', [], q)
    ).map(r => r.word);
  }

  private async writeFilterWords(words: Iterable<string>, q: Queryable): Promise<void> {
    const cleaned = [...new Set([...words].map(raw => raw.trim()).filter(Boolean))];
    if (!cleaned.length) {
      await this.run('DELETE FROM filter_words', [], q);
      return;
    }
    await this.run('DELETE FROM filter_words WHERE NOT (word = ANY($1::text[]))', [cleaned], q);
    for (let i = 0; i < cleaned.length; i += BATCH_SIZE) {
      const batch = cleaned.slice(i, i + BATCH_SIZE);
      await this.run(
        `INSERT INTO filter_words (word) VALUES ${valuePlaceholders(batch.length, 1)} ON CONFLICT DO NOTHING`,
        batch,
        q,
      );
    }
  }

  private async migrateFilterWords(): Promise<void> {
    const row = await this.get<{ value: string; rev: number }>(
      'SELECT value, rev FROM settings WHERE key = $1',
      [KEYS.words],
    );
    if (!row) {
      return;
    }
    const parsed: unknown = JSON.parse(row.value);
    const words = Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string')
      : [];
    await this.tx(async tx => {
      await this.writeFilterWords(words, tx);
      await this.setMeta('filterWordsRev', row.rev, tx);
      await this.run('DELETE FROM settings WHERE key = $1', [KEYS.words], tx);
    });
  }

  private async filterTypesRev(q: Queryable = this.sql): Promise<number | null> {
    const v = await this.getMeta('filterTypesRev', q);
    return typeof v === 'number' ? Math.trunc(v) : null;
  }

  /** All globally filtered item types, sorted. */
  async filterTypes(q: Queryable = this.sql): Promise<string[]> {
    return (
      await this.all<{ type: string }>('SELECT type FROM filter_types ORDER BY type', [], q)
    ).map(r => r.type);
  }

  private async writeFilterTypes(types: Iterable<string>, q: Queryable): Promise<void> {
    const cleaned = [...new Set([...types].map(raw => raw.trim().toLowerCase()).filter(Boolean))];
    if (!cleaned.length) {
      await this.run('DELETE FROM filter_types', [], q);
      return;
    }
    await this.run('DELETE FROM filter_types WHERE NOT (type = ANY($1::text[]))', [cleaned], q);
    for (let i = 0; i < cleaned.length; i += BATCH_SIZE) {
      const batch = cleaned.slice(i, i + BATCH_SIZE);
      await this.run(
        `INSERT INTO filter_types (type) VALUES ${valuePlaceholders(batch.length, 1)} ON CONFLICT DO NOTHING`,
        batch,
        q,
      );
    }
  }

  private async migrateFilterTypes(): Promise<void> {
    const row = await this.get<{ value: string; rev: number }>(
      'SELECT value, rev FROM settings WHERE key = $1',
      [KEYS.filterTypes],
    );
    if (!row) {
      return;
    }
    const parsed: unknown = JSON.parse(row.value);
    const types = Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string')
      : [];
    await this.tx(async tx => {
      await this.writeFilterTypes(types, tx);
      await this.setMeta('filterTypesRev', row.rev, tx);
      await this.run('DELETE FROM settings WHERE key = $1', [KEYS.filterTypes], tx);
    });
  }

  private async hiddenLotsRev(q: Queryable = this.sql): Promise<number | null> {
    const v = await this.getMeta('hiddenLotsRev', q);
    return typeof v === 'number' ? Math.trunc(v) : null;
  }

  /** All hidden lots, keyed by lot id string. */
  async hiddenLots(q: Queryable = this.sql): Promise<Record<string, HiddenLot>> {
    const rows = await this.all<{
      lot_id: string | number;
      ts: string | number;
    }>('SELECT lot_id, ts FROM hidden_lots ORDER BY lot_id', [], q);
    return Object.fromEntries(rows.map(r => [String(r.lot_id), { ts: toInt(r.ts) }]));
  }

  private async writeHiddenLots(entries: [number, HiddenLot][], q: Queryable): Promise<void> {
    if (!entries.length) {
      await this.run('DELETE FROM hidden_lots', [], q);
      return;
    }
    const ids = entries.map(([id]) => id);
    await this.run('DELETE FROM hidden_lots WHERE NOT (lot_id = ANY($1::bigint[]))', [ids], q);
    // Clients send their whole hidden set, which may still name lots that have
    // since closed; skip those (the lock keeps a concurrent close from racing
    // the FK check).
    await this.run(
      `INSERT INTO hidden_lots (lot_id, ts)
       SELECT u.id, u.ts FROM unnest($1::bigint[], $2::bigint[]) AS u(id, ts)
       JOIN lots l ON l.id = u.id
       FOR KEY SHARE OF l
       ON CONFLICT (lot_id) DO UPDATE SET ts = EXCLUDED.ts`,
      [ids, entries.map(([, h]) => h.ts)],
      q,
    );
  }

  private async migrateHiddenLots(): Promise<void> {
    const row = await this.get<{ value: string; rev: number }>(
      'SELECT value, rev FROM settings WHERE key = $1',
      [KEYS.hidden],
    );
    if (!row) {
      return;
    }
    const entries = parseHiddenLots(JSON.parse(row.value));
    await this.tx(async tx => {
      await this.writeHiddenLots(entries, tx);
      await this.setMeta('hiddenLotsRev', row.rev, tx);
      await this.run('DELETE FROM settings WHERE key = $1', [KEYS.hidden], tx);
    });
  }

  private async hiddenCategoriesRev(q: Queryable = this.sql): Promise<number | null> {
    const v = await this.getMeta('hiddenCategoriesRev', q);
    return typeof v === 'number' ? Math.trunc(v) : null;
  }

  /** All hidden category values, sorted. */
  async hiddenCategories(q: Queryable = this.sql): Promise<string[]> {
    return (
      await this.all<{ category: string }>(
        'SELECT category FROM hidden_categories ORDER BY category',
        [],
        q,
      )
    ).map(r => r.category);
  }

  private async writeHiddenCategories(categories: Iterable<string>, q: Queryable): Promise<void> {
    const cleaned = [...new Set([...categories].map(raw => raw.trim()).filter(Boolean))];
    if (!cleaned.length) {
      await this.run('DELETE FROM hidden_categories', [], q);
      return;
    }
    await this.run(
      'DELETE FROM hidden_categories WHERE NOT (category = ANY($1::text[]))',
      [cleaned],
      q,
    );
    for (let i = 0; i < cleaned.length; i += BATCH_SIZE) {
      const batch = cleaned.slice(i, i + BATCH_SIZE);
      await this.run(
        `INSERT INTO hidden_categories (category) VALUES ${valuePlaceholders(batch.length, 1)} ON CONFLICT DO NOTHING`,
        batch,
        q,
      );
    }
  }

  private async migrateHiddenCategories(): Promise<void> {
    const row = await this.get<{ value: string; rev: number }>(
      'SELECT value, rev FROM settings WHERE key = $1',
      [KEYS.hiddenCategories],
    );
    if (!row) {
      return;
    }
    const parsed: unknown = JSON.parse(row.value);
    const categories = Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string')
      : [];
    await this.tx(async tx => {
      await this.writeHiddenCategories(categories, tx);
      await this.setMeta('hiddenCategoriesRev', row.rev, tx);
      await this.run('DELETE FROM settings WHERE key = $1', [KEYS.hiddenCategories], tx);
    });
  }

  private async customCategoriesRev(q: Queryable = this.sql): Promise<number | null> {
    const v = await this.getMeta('customCategoriesRev', q);
    return typeof v === 'number' ? Math.trunc(v) : null;
  }

  /** All custom categories with their item types and pinned attributes, sorted by id. */
  async customCategories(q: Queryable = this.sql): Promise<CustomCategory[]> {
    const rows = await this.all<{ id: string; name: string; parent: string | null }>(
      'SELECT id, name, parent FROM custom_categories ORDER BY id',
      [],
      q,
    );
    if (!rows.length) {
      return [];
    }
    const typeRows = await this.all<{ category_id: string; type: string }>(
      'SELECT category_id, type FROM custom_category_types ORDER BY category_id, type',
      [],
      q,
    );
    const typesByCat = new Map<string, string[]>();
    for (const r of typeRows) {
      typesByCat.getOrInsertComputed(r.category_id, () => []).push(r.type);
    }
    const attrRows = await this.all<{ category_id: string; attr: string }>(
      'SELECT category_id, attr FROM custom_category_pinned_attrs ORDER BY category_id, attr',
      [],
      q,
    );
    const attrsByCat = new Map<string, string[]>();
    for (const r of attrRows) {
      attrsByCat.getOrInsertComputed(r.category_id, () => []).push(r.attr);
    }
    return rows.map(r => {
      const pinnedAttrs = attrsByCat.get(r.id);
      return {
        id: r.id,
        name: r.name,
        ...(r.parent === null ? {} : { parent: r.parent }),
        types: typesByCat.get(r.id) ?? [],
        ...(pinnedAttrs?.length ? { pinnedAttrs } : {}),
      };
    });
  }

  private async writeCustomCategories(
    categories: readonly CustomCategory[],
    q: Queryable,
  ): Promise<void> {
    if (!categories.length) {
      await this.run('DELETE FROM custom_categories', [], q);
      return;
    }
    const ids = categories.map(c => c.id ?? c.name);
    await this.run('DELETE FROM custom_categories WHERE NOT (id = ANY($1::text[]))', [ids], q);
    for (let i = 0; i < categories.length; i += BATCH_SIZE) {
      const batch = categories.slice(i, i + BATCH_SIZE);
      const params: Param[] = [];
      for (const c of batch) {
        params.push(c.id ?? c.name, c.name, c.parent ?? null);
      }
      await this.run(
        `INSERT INTO custom_categories (id, name, parent) VALUES ${valuePlaceholders(batch.length, 3)}
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, parent = EXCLUDED.parent`,
        params,
        q,
      );
    }
    const typePairs: [string, string][] = [];
    const attrPairs: [string, string][] = [];
    for (const c of categories) {
      const id = c.id ?? c.name;
      for (const t of c.types) {
        typePairs.push([id, t]);
      }
      for (const a of c.pinnedAttrs ?? []) {
        attrPairs.push([id, a]);
      }
    }
    if (!typePairs.length) {
      await this.run('DELETE FROM custom_category_types', [], q);
    } else {
      await this.run(
        `DELETE FROM custom_category_types t
         WHERE NOT EXISTS (
           SELECT 1 FROM unnest($1::text[], $2::text[]) AS v(category_id, type)
           WHERE v.category_id = t.category_id AND v.type = t.type
         )`,
        [typePairs.map(([id]) => id), typePairs.map(([, t]) => t)],
        q,
      );
    }
    if (!attrPairs.length) {
      await this.run('DELETE FROM custom_category_pinned_attrs', [], q);
    } else {
      await this.run(
        `DELETE FROM custom_category_pinned_attrs a
         WHERE NOT EXISTS (
           SELECT 1 FROM unnest($1::text[], $2::text[]) AS v(category_id, attr)
           WHERE v.category_id = a.category_id AND v.attr = a.attr
         )`,
        [attrPairs.map(([id]) => id), attrPairs.map(([, a]) => a)],
        q,
      );
    }
    for (let i = 0; i < typePairs.length; i += BATCH_SIZE) {
      const batch = typePairs.slice(i, i + BATCH_SIZE);
      const params: Param[] = [];
      for (const [id, t] of batch) {
        params.push(id, t);
      }
      await this.run(
        `INSERT INTO custom_category_types (category_id, type) VALUES ${valuePlaceholders(batch.length, 2)} ON CONFLICT DO NOTHING`,
        params,
        q,
      );
    }
    for (let i = 0; i < attrPairs.length; i += BATCH_SIZE) {
      const batch = attrPairs.slice(i, i + BATCH_SIZE);
      const params: Param[] = [];
      for (const [id, a] of batch) {
        params.push(id, a);
      }
      await this.run(
        `INSERT INTO custom_category_pinned_attrs (category_id, attr) VALUES ${valuePlaceholders(batch.length, 2)} ON CONFLICT DO NOTHING`,
        params,
        q,
      );
    }
  }

  private async migrateCustomCategories(): Promise<void> {
    const row = await this.get<{ value: string; rev: number }>(
      'SELECT value, rev FROM settings WHERE key = $1',
      [KEYS.customCategories],
    );
    if (!row) {
      return;
    }
    const categories = parseCustomCategories(JSON.parse(row.value));
    await this.tx(async tx => {
      await this.writeCustomCategories(categories, tx);
      await this.setMeta('customCategoriesRev', row.rev, tx);
      await this.run('DELETE FROM settings WHERE key = $1', [KEYS.customCategories], tx);
    });
  }

  /** The settings revision and every setting changed after `since`. */
  async settings(since = 0): Promise<{ rev: number; values: Record<string, unknown> }> {
    const rev = await this.int('settingsRev');
    const from = since > rev ? 0 : since;
    const rows = await this.all<{ key: string; value: string }>(
      'SELECT key, value FROM settings WHERE rev > $1',
      [from],
    );
    const values: Record<string, unknown> = Object.fromEntries(
      rows.map(r => [r.key, JSON.parse(r.value)]),
    );
    const fwRev = await this.filterWordsRev();
    if (fwRev !== null && fwRev > from) {
      values[KEYS.words] = await this.filterWords();
    }
    const ftRev = await this.filterTypesRev();
    if (ftRev !== null && ftRev > from) {
      values[KEYS.filterTypes] = await this.filterTypes();
    }
    const hlRev = await this.hiddenLotsRev();
    if (hlRev !== null && hlRev > from) {
      values[KEYS.hidden] = await this.hiddenLots();
    }
    const hcRev = await this.hiddenCategoriesRev();
    if (hcRev !== null && hcRev > from) {
      values[KEYS.hiddenCategories] = await this.hiddenCategories();
    }
    const ccRev = await this.customCategoriesRev();
    if (ccRev !== null && ccRev > from) {
      values[KEYS.customCategories] = await this.customCategories();
    }
    return { rev, values };
  }

  async setting(key: string): Promise<unknown> {
    if (key === KEYS.words) {
      return (await this.filterWordsRev()) === null ? undefined : this.filterWords();
    }
    if (key === KEYS.filterTypes) {
      return (await this.filterTypesRev()) === null ? undefined : this.filterTypes();
    }
    if (key === KEYS.hidden) {
      return (await this.hiddenLotsRev()) === null ? undefined : this.hiddenLots();
    }
    if (key === KEYS.hiddenCategories) {
      return (await this.hiddenCategoriesRev()) === null ? undefined : this.hiddenCategories();
    }
    if (key === KEYS.customCategories) {
      return (await this.customCategoriesRev()) === null ? undefined : this.customCategories();
    }
    const row = await this.get<{ value: string }>('SELECT value FROM settings WHERE key = $1', [
      key,
    ]);
    return row ? JSON.parse(row.value) : undefined;
  }

  /** Save a setting (last write wins) and return the new settings revision. */
  async putSetting(key: string, value: unknown): Promise<number> {
    if (key === KEYS.words) {
      const words = Array.isArray(value)
        ? value.filter((v): v is string => typeof v === 'string')
        : [];
      return this.tx(async tx => {
        const rev = (await this.int('settingsRev', tx)) + 1;
        await this.writeFilterWords(words, tx);
        await this.setMeta('filterWordsRev', rev, tx);
        await this.setMeta('settingsRev', rev, tx);
        return rev;
      });
    }
    if (key === KEYS.filterTypes) {
      const types = Array.isArray(value)
        ? value.filter((v): v is string => typeof v === 'string')
        : [];
      return this.tx(async tx => {
        const rev = (await this.int('settingsRev', tx)) + 1;
        await this.writeFilterTypes(types, tx);
        await this.setMeta('filterTypesRev', rev, tx);
        await this.setMeta('settingsRev', rev, tx);
        return rev;
      });
    }
    if (key === KEYS.hidden) {
      const entries = parseHiddenLots(value);
      return this.tx(async tx => {
        const rev = (await this.int('settingsRev', tx)) + 1;
        await this.writeHiddenLots(entries, tx);
        await this.setMeta('hiddenLotsRev', rev, tx);
        await this.setMeta('settingsRev', rev, tx);
        return rev;
      });
    }
    if (key === KEYS.hiddenCategories) {
      const categories = Array.isArray(value)
        ? value.filter((v): v is string => typeof v === 'string')
        : [];
      return this.tx(async tx => {
        const rev = (await this.int('settingsRev', tx)) + 1;
        await this.writeHiddenCategories(categories, tx);
        await this.setMeta('hiddenCategoriesRev', rev, tx);
        await this.setMeta('settingsRev', rev, tx);
        return rev;
      });
    }
    if (key === KEYS.customCategories) {
      const categories = parseCustomCategories(value);
      return this.tx(async tx => {
        const rev = (await this.int('settingsRev', tx)) + 1;
        await this.writeCustomCategories(categories, tx);
        await this.setMeta('customCategoriesRev', rev, tx);
        await this.setMeta('settingsRev', rev, tx);
        return rev;
      });
    }
    return this.tx(async tx => {
      const rev = (await this.int('settingsRev', tx)) + 1;
      await this.run(
        `INSERT INTO settings (key, value, rev) VALUES ($1, $2, $3)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, rev = EXCLUDED.rev`,
        [key, JSON.stringify(value), rev],
        tx,
      );
      await this.setMeta('settingsRev', rev, tx);
      return rev;
    });
  }

  // -- app sessions --------------------------------------------------------------------------------
  async addSession(id: string): Promise<void> {
    await this.run('INSERT INTO app_sessions (id, created) VALUES ($1, $2)', [id, now()]);
  }

  async hasSession(id: string, maxAge: Duration): Promise<boolean> {
    const cutoff = now() - maxAge.total('seconds');
    const row = await this.get<{ created: number }>(
      'SELECT created FROM app_sessions WHERE id = $1',
      [id],
    );
    if (row === null) {
      return false;
    }
    if (row.created <= cutoff) {
      await this.run('DELETE FROM app_sessions WHERE created <= $1', [cutoff]);
      return false;
    }
    return true;
  }

  async dropSession(id: string): Promise<void> {
    await this.run('DELETE FROM app_sessions WHERE id = $1', [id]);
  }
}
