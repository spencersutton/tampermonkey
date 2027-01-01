export const BRAND_SCHEMA = [
  `CREATE OR REPLACE FUNCTION brand_key(text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
     SELECT lower(btrim(regexp_replace($1, '\\s+', ' ', 'g')))
   $$`,
  `CREATE TABLE IF NOT EXISTS brands (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name TEXT NOT NULL CHECK (brand_key(name) <> ''),
    qualifier TEXT CHECK (brand_key(qualifier) <> ''),
    display_name TEXT GENERATED ALWAYS AS (name || COALESCE(' (' || qualifier || ')', '')) STORED,
    rating SMALLINT CHECK (rating BETWEEN 1 AND 5), notes TEXT, rated_at TIMESTAMPTZ
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS brands_display_key ON brands (brand_key(display_name))`,
  `CREATE INDEX IF NOT EXISTS brands_by_name ON brands (brand_key(name))`,
  `CREATE TABLE IF NOT EXISTS brand_aliases (
    alias TEXT PRIMARY KEY CHECK (brand_key(alias) <> ''),
    brand_id BIGINT NOT NULL REFERENCES brands(id) ON DELETE CASCADE
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS brand_alias_key ON brand_aliases (brand_key(alias))`,
  `CREATE TABLE IF NOT EXISTS brand_rules (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    alias TEXT NOT NULL CHECK (brand_key(alias) <> ''),
    brand_id BIGINT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
    title_pattern TEXT, model_pattern TEXT, category_pattern TEXT, item_type_pattern TEXT,
    CHECK (num_nonnulls(title_pattern, model_pattern, category_pattern, item_type_pattern) > 0)
  )`,
  `CREATE INDEX IF NOT EXISTS brand_rules_by_alias ON brand_rules (brand_key(alias))`,
  `CREATE TABLE IF NOT EXISTS lot_details (
    lot_id BIGINT PRIMARY KEY REFERENCES lots(id) ON DELETE CASCADE, description TEXT, quantity INTEGER, brand TEXT, model TEXT, lot_fee DOUBLE PRECISION,
    brand_id BIGINT REFERENCES brands(id), brand_manual BOOLEAN NOT NULL DEFAULT FALSE
  )`,
  `CREATE INDEX IF NOT EXISTS lot_details_brand_key ON lot_details (brand_key(brand))`,
  `CREATE INDEX IF NOT EXISTS lot_details_brand_id ON lot_details (brand_id)`,
  `CREATE OR REPLACE VIEW resolved_lot_details AS
   SELECT d.lot_id, d.description, d.quantity, COALESCE(b.display_name, d.brand) AS brand,
          d.model, d.lot_fee, d.brand AS raw_brand, d.brand_id
   FROM lot_details d LEFT JOIN brands b ON b.id = d.brand_id`,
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
   DECLARE
     source_key TEXT := brand_key(NEW.brand);
     candidates BIGINT[];
   BEGIN
     IF NEW.brand_manual AND NEW.brand_id IS NOT NULL THEN
       IF TG_OP = 'INSERT' OR NEW.brand_id IS DISTINCT FROM OLD.brand_id OR NEW.brand IS NOT DISTINCT FROM OLD.brand THEN
         RETURN NEW;
       END IF;
     END IF;
     NEW.brand_id := NULL;
     IF source_key IS NULL OR source_key IN ('', 'na', 'n/a', 'unknown', 'mixed') THEN
       NEW.brand_manual := FALSE;
       RETURN NEW;
     END IF;
     IF EXISTS (SELECT FROM brand_rules WHERE brand_key(alias) = source_key) THEN
       SELECT array_agg(DISTINCT r.brand_id) INTO candidates
       FROM brand_rules r JOIN lots l ON l.id = NEW.lot_id
       WHERE brand_key(r.alias) = source_key
         AND (r.title_pattern IS NULL OR l.title ~* r.title_pattern)
         AND (r.model_pattern IS NULL OR NEW.model ~* r.model_pattern)
         AND (r.category_pattern IS NULL OR l.category ~* r.category_pattern)
         AND (r.item_type_pattern IS NULL OR (
           SELECT t.type FROM item_types t
           WHERE t.title = l.title OR (t.brand = source_key AND t.model = brand_key(NEW.model))
           ORDER BY t.manual DESC, CASE WHEN t.manual THEN t.at END DESC, t.brand IS NOT NULL DESC
           LIMIT 1
         ) ~* r.item_type_pattern);
       IF cardinality(candidates) = 1 THEN
         NEW.brand_id := candidates[1];
       ELSE
         NEW.brand_manual := FALSE;
       END IF;
       RETURN NEW;
     END IF;
     SELECT brand_id INTO NEW.brand_id FROM brand_aliases WHERE brand_key(alias) = source_key;
     IF FOUND THEN RETURN NEW; END IF;
     IF EXISTS (SELECT FROM brands WHERE brand_key(name) = source_key AND qualifier IS NOT NULL) THEN
       NEW.brand_manual := FALSE;
       RETURN NEW;
     END IF;
     SELECT id INTO NEW.brand_id FROM brands WHERE brand_key(display_name) = source_key;
     IF NOT FOUND THEN
       INSERT INTO brands (name) VALUES (btrim(regexp_replace(NEW.brand, '\\s+', ' ', 'g')))
       ON CONFLICT DO NOTHING RETURNING id INTO NEW.brand_id;
       IF NOT FOUND THEN
         SELECT id INTO NEW.brand_id FROM brands WHERE brand_key(display_name) = source_key;
       END IF;
     END IF;
     RETURN NEW;
   END $$`,
  `CREATE OR REPLACE TRIGGER register_lot_brand BEFORE INSERT OR UPDATE OF brand, model, brand_manual ON lot_details
   FOR EACH ROW EXECUTE FUNCTION register_lot_brand()`,
  `CREATE OR REPLACE FUNCTION refresh_brand_matches() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     IF TG_TABLE_NAME = 'lots' THEN
       UPDATE lot_details SET brand = brand WHERE lot_id = NEW.id AND NOT brand_manual
         AND EXISTS (SELECT FROM brand_rules WHERE brand_key(alias) = brand_key(lot_details.brand));
     ELSIF TG_TABLE_NAME = 'item_types' THEN
       IF EXISTS (SELECT FROM brand_rules WHERE item_type_pattern IS NOT NULL) THEN
         UPDATE lot_details d SET brand = d.brand FROM lots l
         WHERE d.lot_id = l.id AND NOT d.brand_manual
           AND EXISTS (SELECT FROM brand_rules WHERE item_type_pattern IS NOT NULL AND brand_key(alias) = brand_key(d.brand))
           AND (l.title IN (NEW.title, OLD.title) OR
                (brand_key(d.brand), brand_key(d.model)) IN ((NEW.brand, NEW.model), (OLD.brand, OLD.model)));
       END IF;
     ELSE
       UPDATE lot_details SET brand = brand WHERE NOT brand_manual
         AND brand_key(brand) IN (brand_key(OLD.alias), brand_key(NEW.alias));
     END IF;
     RETURN NULL;
   END $$`,
  ...['brand_aliases', 'brand_rules'].map(
    table =>
      `CREATE OR REPLACE TRIGGER refresh_brand_matches AFTER INSERT OR UPDATE OR DELETE ON ${table}
     FOR EACH ROW EXECUTE FUNCTION refresh_brand_matches()`,
  ),
  `CREATE OR REPLACE TRIGGER refresh_brand_matches AFTER INSERT OR UPDATE OR DELETE ON item_types
   FOR EACH ROW EXECUTE FUNCTION refresh_brand_matches()`,
  `CREATE OR REPLACE TRIGGER refresh_brand_matches AFTER INSERT ON lots
   FOR EACH ROW EXECUTE FUNCTION refresh_brand_matches()`,
  `CREATE OR REPLACE TRIGGER refresh_brand_context AFTER UPDATE OF title, category ON lots
   FOR EACH ROW WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.category IS DISTINCT FROM NEW.category)
   EXECUTE FUNCTION refresh_brand_matches()`,
  `CREATE OR REPLACE FUNCTION brand_identity_changed() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     IF EXISTS (SELECT FROM lots WHERE id = NEW.lot_id AND is_open) THEN
       WITH counter AS (
         INSERT INTO meta (key, value) VALUES ('seq','1') ON CONFLICT (key) DO UPDATE
         SET value = (meta.value::bigint + 1)::text RETURNING value
       ) UPDATE lots SET seq = counter.value::bigint FROM counter WHERE id = NEW.lot_id;
     ELSE
       INSERT INTO meta (key, value) VALUES ('closedRev','1') ON CONFLICT (key) DO UPDATE
       SET value = (meta.value::bigint + 1)::text;
     END IF;
     RETURN NULL;
   END $$`,
  `CREATE OR REPLACE TRIGGER brand_identity_changed AFTER UPDATE ON lot_details
   FOR EACH ROW WHEN (NEW.brand_id IS DISTINCT FROM OLD.brand_id OR NEW.brand IS DISTINCT FROM OLD.brand) EXECUTE FUNCTION brand_identity_changed()`,
  `CREATE OR REPLACE FUNCTION brand_name_changed() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     WITH counter AS (
       INSERT INTO meta (key, value) VALUES ('seq','1') ON CONFLICT (key) DO UPDATE
       SET value = (meta.value::bigint + 1)::text RETURNING value
     )
     UPDATE lots l SET seq = counter.value::bigint
     FROM lot_details d, counter
     WHERE l.id = d.lot_id AND l.is_open AND d.brand_id = NEW.id;
     INSERT INTO meta (key, value) VALUES ('closedRev','1') ON CONFLICT (key) DO UPDATE
     SET value = (meta.value::bigint + 1)::text;
     RETURN NULL;
   END $$`,
  `CREATE OR REPLACE TRIGGER brand_name_changed AFTER UPDATE OF name, qualifier ON brands
   FOR EACH ROW WHEN (NEW.display_name IS DISTINCT FROM OLD.display_name) EXECUTE FUNCTION brand_name_changed()`,
  `CREATE OR REPLACE VIEW brand_review_view AS
   WITH grouped AS (
     SELECT min(d.brand) AS raw_brand, d.brand_id, count(*) FILTER (WHERE l.is_open) AS open_lots,
       count(*) FILTER (WHERE NOT l.is_open) AS closed_lots,
       (array_agg(l.title ORDER BY l.is_open DESC, l.id DESC))[1:3] AS examples
     FROM lot_details d JOIN lots l ON l.id = d.lot_id LEFT JOIN brands b ON b.id = d.brand_id
     WHERE brand_key(d.brand) NOT IN ('', 'na','n/a','unknown','mixed') AND NOT d.brand_manual
       AND (d.brand_id IS NULL OR (b.rating IS NULL AND brand_key(d.brand) = brand_key(b.display_name)))
     GROUP BY brand_key(d.brand), d.brand_id
   ), suggestions AS (
     SELECT regexp_replace(lower(name), '[^[:alnum:]]', '', 'g') AS spelling,
       array_agg(display_name ORDER BY display_name) AS names FROM brands GROUP BY 1
   )
   SELECT g.*, array_remove(s.names, b.display_name) AS possible_matches
   FROM grouped g LEFT JOIN brands b ON b.id = g.brand_id
   LEFT JOIN suggestions s ON s.spelling = regexp_replace(lower(g.raw_brand), '[^[:alnum:]]', '', 'g')
   ORDER BY g.brand_id IS NULL DESC, g.open_lots DESC, g.closed_lots DESC`,
];
