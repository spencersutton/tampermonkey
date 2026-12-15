// The whole database schema (there are no migrations; see AGENTS.md), the
// column lists of the tables written in bulk, and the rows written to them.
import { endsAtMs } from '../../shared/lot';
import { type Param, valuePlaceholders } from './db';

/**
 * SQL for `expr` (a brand or model) with whitespace trimmed and collapsed and lowercased: the SQL
 * side of brandModelKey in src/shared/identity.ts.
 */
export const keySql = (expr: string) => `lower(regexp_replace(btrim(${expr}), '\\s+', ' ', 'g'))`;

export const SCHEMA_STATEMENTS = [
  'CREATE EXTENSION IF NOT EXISTS plperl',
  'CREATE TABLE IF NOT EXISTS categories (value TEXT PRIMARY KEY, label TEXT)',
  'CREATE TABLE IF NOT EXISTS conditions (value INTEGER PRIMARY KEY, label TEXT)',
  'CREATE TABLE IF NOT EXISTS locations (id INTEGER PRIMARY KEY, name TEXT)',
  `CREATE TABLE IF NOT EXISTS lots (
    id BIGINT PRIMARY KEY, is_open BOOLEAN NOT NULL DEFAULT TRUE, seq BIGINT, auction_period TEXT, title TEXT NOT NULL, lot_number TEXT,
    category TEXT REFERENCES categories(value), condition INTEGER REFERENCES conditions(value), location INTEGER REFERENCES locations(id),
    is_transferable BOOLEAN, transfer_fee DOUBLE PRECISION, current_price DOUBLE PRECISION, estimated_retail_price DOUBLE PRECISION,
    ends_at TEXT, ends_at_ms BIGINT, status TEXT, version INTEGER, bid_count INTEGER, next_min_increment DOUBLE PRECISION,
    is_leading BOOLEAN, your_max_bid DOUBLE PRECISION, is_watchlisted BOOLEAN, has_bid BOOLEAN,
    first_seen_at BIGINT, past_close_count INTEGER NOT NULL DEFAULT 0, group_id BIGINT,
    sold BOOLEAN, final INTEGER, thumb TEXT,
    CONSTRAINT lots_open_state_check CHECK (
      (is_open AND seq IS NOT NULL AND final IS NULL AND sold IS NULL)
      OR
      (NOT is_open AND final IS NOT NULL AND sold IS NOT NULL)
    )
  )`,
  'CREATE INDEX IF NOT EXISTS lots_open_seq ON lots (seq) WHERE is_open',
  'CREATE INDEX IF NOT EXISTS lots_closed_pending ON lots (final, ends_at_ms) WHERE NOT is_open',
  'CREATE INDEX IF NOT EXISTS lots_closed_ends_at ON lots (ends_at_ms DESC NULLS LAST, id DESC) WHERE NOT is_open',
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
  `CREATE TABLE IF NOT EXISTS regex_filter_cache (
    word TEXT NOT NULL, lot_id BIGINT NOT NULL,
    title_match BOOLEAN NOT NULL, brand_match BOOLEAN NOT NULL,
    PRIMARY KEY (word, lot_id)
  )`,
  'CREATE INDEX IF NOT EXISTS regex_filter_cache_lot ON regex_filter_cache (lot_id)',
  'CREATE TABLE IF NOT EXISTS filter_types (type TEXT PRIMARY KEY)',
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
  // Hidden entries only exist for open lots and go away when a lot closes.
  `CREATE TABLE IF NOT EXISTS hidden_lots (
    lot_id BIGINT PRIMARY KEY, ts BIGINT NOT NULL,
    CONSTRAINT hidden_lots_lots_fk FOREIGN KEY (lot_id) REFERENCES lots(id) ON UPDATE CASCADE ON DELETE CASCADE
  )`,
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
  'CREATE UNIQUE INDEX IF NOT EXISTS item_types_bm_uidx ON item_types (brand, model) WHERE brand IS NOT NULL AND model IS NOT NULL',
  'CREATE UNIQUE INDEX IF NOT EXISTS item_types_title_uidx ON item_types (title) WHERE title IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS item_types_category ON item_types (category)',
  `CREATE TABLE IF NOT EXISTS lot_details (
    lot_id BIGINT PRIMARY KEY, description TEXT, quantity INTEGER, brand TEXT, model TEXT, lot_fee DOUBLE PRECISION
  )`,
  `CREATE TABLE IF NOT EXISTS brands (
    name TEXT PRIMARY KEY CHECK (name !~ '^\\s*$'),
    rating SMALLINT CHECK (rating BETWEEN 1 AND 5),
    notes TEXT,
    rated_at TIMESTAMPTZ
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS brands_name_key ON brands (btrim(${keySql('name')}))`,
  `CREATE OR REPLACE FUNCTION stamp_brand_rating() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     IF TG_OP = 'INSERT' OR NEW.rating IS DISTINCT FROM OLD.rating THEN
       NEW.rated_at := CASE WHEN NEW.rating IS NOT NULL THEN now() END;
     END IF;
     RETURN NEW;
   END $$`,
  `CREATE OR REPLACE TRIGGER stamp_brand_rating BEFORE INSERT OR UPDATE OF rating ON brands
   FOR EACH ROW EXECUTE FUNCTION stamp_brand_rating()`,
  `CREATE OR REPLACE FUNCTION register_lot_brand() RETURNS trigger LANGUAGE plpgsql AS $$
   DECLARE brand_name TEXT := btrim(regexp_replace(NEW.brand, '\\s+', ' ', 'g'));
   BEGIN
     IF lower(brand_name) NOT IN ('', 'na', 'n/a', 'unknown', 'mixed') THEN
       INSERT INTO brands (name) VALUES (brand_name) ON CONFLICT DO NOTHING;
     END IF;
     RETURN NEW;
   END $$`,
  `CREATE OR REPLACE TRIGGER register_lot_brand AFTER INSERT OR UPDATE OF brand ON lot_details
   FOR EACH ROW EXECUTE FUNCTION register_lot_brand()`,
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
    ${keySql('brand')},
    ${keySql('model')},
    lower(btrim(name)),
    lower(btrim(value))
  ) WHERE brand IS NOT NULL AND model IS NOT NULL`,
  'CREATE UNIQUE INDEX IF NOT EXISTS manual_attrs_title_uidx ON manual_attrs (title, lower(btrim(name)), lower(btrim(value))) WHERE title IS NOT NULL',
];

// lots: holds both open catalog lots (is_open = TRUE) and closed lots
// (is_open = FALSE). ends_at is the site's ISO 8601 text and ends_at_ms is
// epoch ms; is_leading and your_max_bid are null without a standing;
// past_close_count counts every matching closed lot, lot_past_closes holds the
// most recent few; group_id is the smallest id of the open lots listing the
// same item (null when no other does; see groupLots in src/shared/identity.ts).
export const LOT_COLUMNS =
  'id, is_open, seq, auction_period, title, lot_number, category, condition, location, is_transferable, transfer_fee, current_price, ' +
  'estimated_retail_price, ends_at, ends_at_ms, status, version, bid_count, next_min_increment, is_leading, your_max_bid, is_watchlisted, ' +
  'has_bid, first_seen_at, past_close_count, group_id';
export const LOT_COLUMN_COUNT = 26;
export const LOT_UPDATE_SET = [
  'is_open',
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
  'ends_at_ms',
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
  .concat('sold = NULL', 'final = NULL')
  .join(', ');

// lots.final (when is_open = FALSE): the price is the site's final one (1), the
// last one a pull saw and the site no longer has the lot (-1), the last one
// seen, to be asked for (0), or the site's final one but dubious, to be asked
// for again later (2).
const CLOSED_COLUMNS =
  'id, is_open, title, auction_period, ends_at, ends_at_ms, current_price, bid_count, status, sold, final, condition, location, category, estimated_retail_price, thumb';
const CLOSED_UPDATE_SET = [
  'is_open = FALSE',
  'seq = NULL',
  'group_id = NULL',
  'past_close_count = 0',
  'ends_at = COALESCE(EXCLUDED.ends_at, lots.ends_at)',
  'ends_at_ms = EXCLUDED.ends_at_ms',
  'current_price = EXCLUDED.current_price',
  'bid_count = EXCLUDED.bid_count',
  'status = EXCLUDED.status',
  'sold = EXCLUDED.sold',
  'final = EXCLUDED.final',
  'thumb = COALESCE(lots.thumb, EXCLUDED.thumb)',
].join(', ');

/** Upsert `rows` closed rows into `lots` (closedRow), keeping static fields and any saved thumb. */
export const upsertClosedSql = (rows: number) =>
  `INSERT INTO lots (${CLOSED_COLUMNS}) VALUES ${valuePlaceholders(rows, 16)} ON CONFLICT (id) DO UPDATE SET ${CLOSED_UPDATE_SET}`;

/** Ends at, as epoch ms (or null if unparseable). */
export const endsAtColumn = (lot: Pick<Lot, 'ends_at'>) => {
  const ms = endsAtMs(lot);
  return Number.isNaN(ms) ? null : ms;
};

/** A lot as an open `lots` row (LOT_COLUMNS order). */
export function lotRow(lot: Lot, seq: number): Param[] {
  const s = lot.your_standing;
  return [
    lot.id,
    true,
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
    endsAtColumn(lot),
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
 * A lot as a closed `lots` row (CLOSED_COLUMNS order). Until the site's final state is known, a lot
 * with bids counts as sold, unless it left the catalog before its end (withdrawn).
 */
export function closedRow(lot: Lot, final: number): Param[] {
  const sold =
    final === 0 ? lot.bid_count > 0 && !(endsAtMs(lot) > Date.now()) : lot.status === 'sold';
  return [
    lot.id,
    false,
    lot.title,
    lot.auction_period,
    lot.ends_at,
    endsAtColumn(lot),
    lot.current_price,
    lot.bid_count,
    lot.status,
    sold,
    final,
    lot.condition.value,
    lot.location.id,
    lot.category.value,
    lot.estimated_retail_price,
    lot.images[0]?.image_thumb ?? null,
  ];
}
