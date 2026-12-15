// Database views and INSTEAD OF triggers so combined lot views are directly
// editable in DBeaver (and psql) while keeping lots, lot_details, item_types,
// and hidden_lots as the single sources of truth.
//
// They are created or replaced in place at startup, never dropped, so views of
// your own built on them survive restarts. CREATE OR REPLACE VIEW can only add
// columns at the end; to change existing ones, drop the view (and anything
// built on it) by hand first.

const CREATE_REGEX_FILTER_MATCHES_SQL = String.raw`CREATE OR REPLACE FUNCTION regex_filter_matches(text, text, text[])
RETURNS TABLE (word text, title_match boolean, brand_match boolean)
LANGUAGE plperl IMMUTABLE ROWS 2 AS $fn$
  my ($title, $brand, $words) = @_;
  my $edge = qr/(?:(?<!\w)|(?!\w))/a;
  for my $word (@$words) {
    next unless $word =~ /\S/;
    my $patterns = $_SHARED{tlx_filters}{$word} //= eval {
      [qr/$edge(?:$word)$edge/iaa, qr/\A(?:$word)\z/iaa]
    } // [];
    next unless @$patterns;
    my $title_match = $title =~ $patterns->[0];
    my $brand_match = defined($brand) && length($brand) && $brand =~ $patterns->[1];
    next unless $title_match || $brand_match;
    return_next({word => $word, title_match => $title_match ? 1 : 0, brand_match => $brand_match ? 1 : 0});
  }
  return undef;
$fn$`;

const cacheRegexMatches = (words: string, condition: string) => `INSERT INTO regex_filter_cache
    SELECT result.word, l.id, result.title_match, result.brand_match
    FROM lots l
    LEFT JOIN resolved_lot_details d ON d.lot_id = l.id
    CROSS JOIN LATERAL regex_filter_matches(
      l.title, regexp_replace(d.brand, '^\\s+|\\s+$', '', 'g'), ${words}
    ) result
    WHERE l.is_open AND ${condition}`;

const CREATE_REGEX_FILTER_TRIGGER_SQL = `CREATE OR REPLACE FUNCTION sync_regex_filter_cache()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  target_id bigint;
BEGIN
  LOCK TABLE regex_filter_cache IN SHARE ROW EXCLUSIVE MODE;
  IF TG_OP = 'TRUNCATE' THEN
    DELETE FROM regex_filter_cache;
  ELSIF TG_TABLE_NAME = 'filter_words' THEN
    IF TG_OP <> 'INSERT' THEN
      DELETE FROM regex_filter_cache WHERE word = OLD.word;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      ${cacheRegexMatches('ARRAY[NEW.word]', 'TRUE')};
    END IF;
  ELSE
    IF TG_TABLE_NAME = 'lots' THEN
      target_id := COALESCE(NEW.id, OLD.id);
    ELSE
      target_id := COALESCE(NEW.lot_id, OLD.lot_id);
    END IF;
    DELETE FROM regex_filter_cache WHERE lot_id = target_id;
    ${cacheRegexMatches('ARRAY(SELECT word FROM filter_words)', 'l.id = target_id')};
  END IF;
  RETURN NULL;
END;
$fn$`;

const CREATE_REGEX_FILTER_VIEW_SQL = `CREATE OR REPLACE VIEW regex_filter_view AS
SELECT matches.word, matches.title_match, matches.brand_match,
       l.id, l.lot_number, l.title, details.brand, details.model, l.category
FROM lots l
JOIN regex_filter_cache matches ON matches.lot_id = l.id
LEFT JOIN resolved_lot_details details ON details.lot_id = l.id
WHERE l.is_open`;

const CREATE_ALL_LOTS_VIEW_SQL = `CREATE OR REPLACE VIEW all_lots_view AS
SELECT
  l.id,
  l.is_open,
  l.title,
  it.type AS item_type,
  it.manual AS item_type_manual,
  NULLIF(btrim(d.brand), '') AS brand,
  NULLIF(btrim(d.model), '') AS model,
  d.description,
  d.quantity,
  COALESCE(cat.label, l.category) AS category,
  l.category AS category_value,
  cond.label AS condition,
  loc.name AS location,
  l.auction_period,
  l.current_price,
  l.estimated_retail_price,
  l.bid_count,
  CASE
    WHEN l.ends_at_ms IS NOT NULL THEN to_timestamp((l.ends_at_ms::numeric / 1000.0)::double precision)
    ELSE NULLIF(l.ends_at, '')::timestamptz
  END AS ends_at,
  CASE
    WHEN l.is_open THEN l.status
    WHEN l.final = -1 THEN 'removed'
    WHEN l.final IN (0, 2) THEN 'pending'
    WHEN l.sold THEN 'sold'
    ELSE 'unsold'
  END AS status,
  l.sold,
  l.final,
  l.lot_number,
  l.next_min_increment,
  l.is_transferable,
  l.transfer_fee,
  l.has_bid,
  l.is_leading,
  l.your_max_bid,
  l.is_watchlisted,
  h.lot_id IS NOT NULL AS is_hidden,
  l.group_id,
  CASE WHEN l.is_open THEN l.past_close_count ELSE NULL END AS past_close_count,
  CASE
    WHEN l.first_seen_at IS NOT NULL THEN to_timestamp((l.first_seen_at::numeric / 1000.0)::double precision)
    ELSE NULL::timestamptz
  END AS first_seen_at,
  l.thumb,
  l.seq,
  l.version,
  d.raw_brand,
  d.brand_id
FROM lots l
LEFT JOIN resolved_lot_details d ON d.lot_id = l.id
LEFT JOIN categories cat ON cat.value = l.category
LEFT JOIN conditions cond ON cond.value = l.condition
LEFT JOIN locations loc ON loc.id = l.location
LEFT JOIN hidden_lots h ON h.lot_id = l.id
CROSS JOIN LATERAL (
  SELECT
    NULLIF(lower(regexp_replace(btrim(d.brand), '\\s+', ' ', 'g')), '') AS brand,
    NULLIF(lower(regexp_replace(btrim(d.model), '\\s+', ' ', 'g')), '') AS model
) norm
LEFT JOIN item_types it_bm ON it_bm.brand = norm.brand AND it_bm.model = norm.model
LEFT JOIN item_types it_title ON it_title.title = l.title
CROSS JOIN LATERAL (
  SELECT
    CASE
      WHEN it_bm.id IS NOT NULL AND it_title.id IS NOT NULL THEN
        CASE
          WHEN it_bm.manual <> it_title.manual THEN
            CASE WHEN it_bm.manual THEN it_bm.type ELSE it_title.type END
          WHEN it_bm.manual THEN
            CASE WHEN it_bm.at >= it_title.at THEN it_bm.type ELSE it_title.type END
          ELSE it_bm.type
        END
      ELSE COALESCE(it_bm.type, it_title.type)
    END AS type,
    CASE
      WHEN it_bm.id IS NOT NULL AND it_title.id IS NOT NULL THEN it_bm.manual OR it_title.manual
      ELSE COALESCE(it_bm.manual, it_title.manual)
    END AS manual
) it`;

const CREATE_LOTS_VIEW_SQL = `CREATE OR REPLACE VIEW lots_view AS
SELECT
  l.id,
  l.lot_number,
  l.title,
  it.type AS item_type,
  it.manual AS item_type_manual,
  NULLIF(btrim(d.brand), '') AS brand,
  NULLIF(btrim(d.model), '') AS model,
  d.description,
  d.quantity,
  COALESCE(cat.label, l.category) AS category,
  l.category AS category_value,
  cond.label AS condition,
  loc.name AS location,
  l.auction_period,
  l.current_price,
  l.estimated_retail_price,
  l.next_min_increment,
  l.is_transferable,
  l.transfer_fee,
  l.status,
  l.bid_count,
  l.has_bid,
  l.is_leading,
  l.your_max_bid,
  l.is_watchlisted,
  h.lot_id IS NOT NULL AS is_hidden,
  CASE
    WHEN h.ts IS NOT NULL THEN to_timestamp((h.ts::numeric / 1000.0)::double precision)
    ELSE NULL::timestamptz
  END AS hidden_at,
  l.group_id,
  l.past_close_count,
  pc.past_close_prices,
  pc.past_closes,
  COALESCE(img.image_count, 0) AS image_count,
  img.images,
  NULLIF(l.ends_at, '')::timestamptz AS ends_at,
  CASE
    WHEN l.first_seen_at IS NOT NULL THEN to_timestamp((l.first_seen_at::numeric / 1000.0)::double precision)
    ELSE NULL::timestamptz
  END AS first_seen_at,
  l.seq,
  l.version,
  d.raw_brand,
  d.brand_id
FROM lots l
LEFT JOIN resolved_lot_details d ON d.lot_id = l.id
LEFT JOIN categories cat ON cat.value = l.category
LEFT JOIN conditions cond ON cond.value = l.condition
LEFT JOIN locations loc ON loc.id = l.location
LEFT JOIN hidden_lots h ON h.lot_id = l.id
CROSS JOIN LATERAL (
  SELECT
    NULLIF(lower(regexp_replace(btrim(d.brand), '\\s+', ' ', 'g')), '') AS brand,
    NULLIF(lower(regexp_replace(btrim(d.model), '\\s+', ' ', 'g')), '') AS model
) norm
LEFT JOIN item_types it_bm ON it_bm.brand = norm.brand AND it_bm.model = norm.model
LEFT JOIN item_types it_title ON it_title.title = l.title
CROSS JOIN LATERAL (
  SELECT
    CASE
      WHEN it_bm.id IS NOT NULL AND it_title.id IS NOT NULL THEN
        CASE
          WHEN it_bm.manual <> it_title.manual THEN
            CASE WHEN it_bm.manual THEN it_bm.type ELSE it_title.type END
          WHEN it_bm.manual THEN
            CASE WHEN it_bm.at >= it_title.at THEN it_bm.type ELSE it_title.type END
          ELSE it_bm.type
        END
      ELSE COALESCE(it_bm.type, it_title.type)
    END AS type,
    CASE
      WHEN it_bm.id IS NOT NULL AND it_title.id IS NOT NULL THEN it_bm.manual OR it_title.manual
      ELSE COALESCE(it_bm.manual, it_title.manual)
    END AS manual
) it
LEFT JOIN LATERAL (
  SELECT
    array_agg(c.current_price ORDER BY r.rank) AS past_close_prices,
    jsonb_agg(
      jsonb_build_object(
        'closed_id', c.id,
        'price', c.current_price,
        'sold', c.sold,
        'condition', ck.label,
        'ends_at',
        CASE
          WHEN c.ends_at_ms IS NOT NULL THEN to_timestamp((c.ends_at_ms::numeric / 1000.0)::double precision)
          ELSE NULL::timestamptz
        END
      )
      ORDER BY r.rank
    ) AS past_closes
  FROM lot_past_closes r
  JOIN lots c ON c.id = r.closed_id AND NOT c.is_open
  LEFT JOIN conditions ck ON ck.value = c.condition
  WHERE r.lot_id = l.id
) pc ON TRUE
LEFT JOIN LATERAL (
  SELECT
    count(*)::integer AS image_count,
    array_agg(COALESCE(i.large, i.card, i.thumb) ORDER BY i."position") AS images
  FROM lot_images i
  WHERE i.lot_id = l.id
) img ON TRUE
WHERE l.is_open`;

const CREATE_ALL_LOTS_VIEW_FN_SQL = `CREATE OR REPLACE FUNCTION all_lots_view_dml() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_brand text;
  v_model text;
  v_norm_brand text;
  v_norm_model text;
  v_cat text;
  v_cond integer;
  v_loc integer;
  v_type text;
  v_manual boolean;
  v_sold boolean;
  v_final integer;
  v_seq bigint;
  v_rev bigint;
  v_open_changed boolean := FALSE;
  v_closed_changed boolean := FALSE;
  v_type_changed boolean := FALSE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM lot_images WHERE lot_id = OLD.id;
    DELETE FROM lot_past_closes WHERE lot_id = OLD.id OR closed_id = OLD.id;
    DELETE FROM lots WHERE id = OLD.id;
    DELETE FROM lot_details WHERE lot_id = OLD.id;
    IF OLD.is_open THEN
      INSERT INTO meta (key, value) VALUES ('seq', '1')
        ON CONFLICT (key) DO UPDATE
        SET value = (CASE WHEN meta.value ~ '^[0-9]+$' THEN meta.value::bigint ELSE 0 END + 1)::text;
    ELSE
      INSERT INTO meta (key, value) VALUES ('closedRev', '1')
        ON CONFLICT (key) DO UPDATE
        SET value = (CASE WHEN meta.value ~ '^[0-9]+$' THEN meta.value::bigint ELSE 0 END + 1)::text;
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Cannot change lot id';
  END IF;
  IF NEW.is_open IS DISTINCT FROM OLD.is_open THEN
    RAISE EXCEPTION 'Cannot change is_open via all_lots_view';
  END IF;

  -- Resolve category, condition, and location lookups when changed.
  v_cat := OLD.category_value;
  IF NEW.category_value IS DISTINCT FROM OLD.category_value THEN
    IF NEW.category_value IS NOT NULL AND NOT EXISTS (SELECT 1 FROM categories WHERE value = NEW.category_value) THEN
      RAISE EXCEPTION 'Unknown category_value: %', NEW.category_value;
    END IF;
    v_cat := NEW.category_value;
  ELSIF NEW.category IS DISTINCT FROM OLD.category THEN
    IF NEW.category IS NULL THEN
      v_cat := NULL;
    ELSE
      SELECT value INTO v_cat FROM categories WHERE label = NEW.category OR value = NEW.category LIMIT 1;
      IF v_cat IS NULL THEN
        RAISE EXCEPTION 'Unknown category: %', NEW.category;
      END IF;
    END IF;
  END IF;

  IF NEW.condition IS DISTINCT FROM OLD.condition THEN
    IF NEW.condition IS NULL THEN
      v_cond := NULL;
    ELSE
      SELECT value INTO v_cond FROM conditions WHERE label = NEW.condition LIMIT 1;
      IF v_cond IS NULL THEN
        RAISE EXCEPTION 'Unknown condition: %', NEW.condition;
      END IF;
    END IF;
  ELSE
    SELECT condition INTO v_cond FROM lots WHERE id = OLD.id;
  END IF;

  IF NEW.location IS DISTINCT FROM OLD.location THEN
    IF NEW.location IS NULL THEN
      v_loc := NULL;
    ELSE
      SELECT id INTO v_loc FROM locations WHERE name = NEW.location LIMIT 1;
      IF v_loc IS NULL THEN
        RAISE EXCEPTION 'Unknown location: %', NEW.location;
      END IF;
    END IF;
  ELSE
    SELECT location INTO v_loc FROM lots WHERE id = OLD.id;
  END IF;

  -- 1. lot_details
  IF NEW.raw_brand IS DISTINCT FROM OLD.raw_brand THEN
    RAISE EXCEPTION 'Edit brand or brand_id, not raw_brand';
  END IF;
  v_brand := NULLIF(btrim(NEW.brand), '');
  v_model := NULLIF(btrim(NEW.model), '');
  IF NEW.brand IS DISTINCT FROM OLD.brand AND OLD.raw_brand IS NOT NULL AND v_brand IS NOT NULL THEN
    IF NEW.brand_id IS DISTINCT FROM OLD.brand_id THEN
      RAISE EXCEPTION 'Edit either brand or brand_id, not both';
    END IF;
    IF EXISTS (SELECT FROM brand_rules WHERE brand_key(alias) = brand_key(v_brand))
       OR EXISTS (SELECT FROM brands WHERE brand_key(name) = brand_key(v_brand) AND qualifier IS NOT NULL) THEN
      RAISE EXCEPTION 'Ambiguous brand: choose a qualified name or brand_id';
    END IF;
    SELECT brand_id INTO NEW.brand_id FROM brand_aliases WHERE brand_key(alias) = brand_key(v_brand);
    IF NOT FOUND THEN
      INSERT INTO brands (name) VALUES (v_brand) ON CONFLICT DO NOTHING;
      SELECT id INTO NEW.brand_id FROM brands WHERE brand_key(display_name) = brand_key(v_brand);
    END IF;
  END IF;
  IF NEW.brand IS DISTINCT FROM OLD.brand
     OR NEW.model IS DISTINCT FROM OLD.model
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.quantity IS DISTINCT FROM OLD.quantity THEN
    INSERT INTO lot_details (lot_id, brand, model, description, quantity)
    VALUES (OLD.id, CASE WHEN v_brand IS NULL THEN NULL ELSE COALESCE(OLD.raw_brand, v_brand) END,
            v_model, NEW.description, NEW.quantity)
    ON CONFLICT (lot_id) DO UPDATE SET
      brand = EXCLUDED.brand,
      brand_manual = CASE WHEN v_brand IS NULL THEN FALSE ELSE lot_details.brand_manual END,
      model = EXCLUDED.model,
      description = EXCLUDED.description,
      quantity = EXCLUDED.quantity;
    IF OLD.is_open THEN
      v_open_changed := TRUE;
    ELSE
      v_closed_changed := TRUE;
    END IF;
  END IF;

  -- 2. lots
  IF NEW.brand_id IS DISTINCT FROM OLD.brand_id THEN
    INSERT INTO lot_details (lot_id, brand, brand_id, brand_manual)
    VALUES (OLD.id, OLD.raw_brand, NEW.brand_id, NEW.brand_id IS NOT NULL)
    ON CONFLICT (lot_id) DO UPDATE SET brand_id = EXCLUDED.brand_id, brand_manual = EXCLUDED.brand_manual;
  END IF;
  IF OLD.is_open THEN
    IF NEW.title IS DISTINCT FROM OLD.title
       OR v_cat IS DISTINCT FROM OLD.category_value
       OR NEW.condition IS DISTINCT FROM OLD.condition
       OR NEW.location IS DISTINCT FROM OLD.location
       OR NEW.auction_period IS DISTINCT FROM OLD.auction_period
       OR NEW.current_price IS DISTINCT FROM OLD.current_price
       OR NEW.estimated_retail_price IS DISTINCT FROM OLD.estimated_retail_price
       OR NEW.bid_count IS DISTINCT FROM OLD.bid_count
       OR NEW.ends_at IS DISTINCT FROM OLD.ends_at
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.lot_number IS DISTINCT FROM OLD.lot_number
       OR NEW.next_min_increment IS DISTINCT FROM OLD.next_min_increment
       OR NEW.is_transferable IS DISTINCT FROM OLD.is_transferable
       OR NEW.transfer_fee IS DISTINCT FROM OLD.transfer_fee
       OR NEW.has_bid IS DISTINCT FROM OLD.has_bid
       OR NEW.is_leading IS DISTINCT FROM OLD.is_leading
       OR NEW.your_max_bid IS DISTINCT FROM OLD.your_max_bid
       OR NEW.is_watchlisted IS DISTINCT FROM OLD.is_watchlisted
       OR NEW.group_id IS DISTINCT FROM OLD.group_id
       OR NEW.past_close_count IS DISTINCT FROM OLD.past_close_count
       OR NEW.first_seen_at IS DISTINCT FROM OLD.first_seen_at
       OR NEW.version IS DISTINCT FROM OLD.version THEN
      UPDATE lots SET
        title = NEW.title,
        category = v_cat,
        condition = v_cond,
        location = v_loc,
        auction_period = NEW.auction_period,
        current_price = NEW.current_price,
        estimated_retail_price = NEW.estimated_retail_price,
        bid_count = NEW.bid_count,
        ends_at = CASE
          WHEN NEW.ends_at IS DISTINCT FROM OLD.ends_at THEN
            CASE WHEN NEW.ends_at IS NULL THEN NULL ELSE to_char(NEW.ends_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END
          ELSE ends_at
        END,
        ends_at_ms = CASE
          WHEN NEW.ends_at IS DISTINCT FROM OLD.ends_at THEN
            CASE WHEN NEW.ends_at IS NULL THEN NULL ELSE (extract(epoch FROM NEW.ends_at) * 1000)::bigint END
          ELSE ends_at_ms
        END,
        status = NEW.status,
        lot_number = COALESCE(NEW.lot_number, lot_number),
        next_min_increment = NEW.next_min_increment,
        is_transferable = COALESCE(NEW.is_transferable, is_transferable),
        transfer_fee = NEW.transfer_fee,
        has_bid = COALESCE(NEW.has_bid, has_bid),
        is_leading = NEW.is_leading,
        your_max_bid = NEW.your_max_bid,
        is_watchlisted = COALESCE(NEW.is_watchlisted, is_watchlisted),
        group_id = NEW.group_id,
        past_close_count = COALESCE(NEW.past_close_count, past_close_count),
        first_seen_at = CASE
          WHEN NEW.first_seen_at IS DISTINCT FROM OLD.first_seen_at THEN
            CASE WHEN NEW.first_seen_at IS NULL THEN NULL ELSE (extract(epoch FROM NEW.first_seen_at) * 1000)::bigint END
          ELSE first_seen_at
        END,
        version = NEW.version
      WHERE id = OLD.id;
      v_open_changed := TRUE;
    END IF;
  ELSE
    v_sold := COALESCE(NEW.sold, OLD.sold);
    v_final := COALESCE(NEW.final, OLD.final);
    IF NEW.status IS DISTINCT FROM OLD.status
       AND NEW.sold IS NOT DISTINCT FROM OLD.sold
       AND NEW.final IS NOT DISTINCT FROM OLD.final THEN
      IF NEW.status = 'sold' THEN
        v_sold := TRUE; v_final := 1;
      ELSIF NEW.status = 'unsold' THEN
        v_sold := FALSE; v_final := 1;
      ELSIF NEW.status = 'removed' THEN
        v_final := -1;
      ELSIF NEW.status = 'pending' THEN
        v_final := 0;
      ELSE
        RAISE EXCEPTION 'Unknown closed lot status: % (expected sold, unsold, removed, or pending)', NEW.status;
      END IF;
    END IF;

    IF NEW.title IS DISTINCT FROM OLD.title
       OR v_cat IS DISTINCT FROM OLD.category_value
       OR NEW.condition IS DISTINCT FROM OLD.condition
       OR NEW.location IS DISTINCT FROM OLD.location
       OR NEW.auction_period IS DISTINCT FROM OLD.auction_period
       OR NEW.current_price IS DISTINCT FROM OLD.current_price
       OR NEW.estimated_retail_price IS DISTINCT FROM OLD.estimated_retail_price
       OR NEW.bid_count IS DISTINCT FROM OLD.bid_count
       OR NEW.ends_at IS DISTINCT FROM OLD.ends_at
       OR v_sold IS DISTINCT FROM OLD.sold
       OR v_final IS DISTINCT FROM OLD.final
       OR NEW.thumb IS DISTINCT FROM OLD.thumb THEN
      UPDATE lots SET
        title = NEW.title,
        category = v_cat,
        condition = v_cond,
        location = v_loc,
        auction_period = NEW.auction_period,
        current_price = NEW.current_price,
        estimated_retail_price = NEW.estimated_retail_price,
        bid_count = NEW.bid_count,
        ends_at = CASE
          WHEN NEW.ends_at IS DISTINCT FROM OLD.ends_at THEN
            CASE WHEN NEW.ends_at IS NULL THEN NULL ELSE to_char(NEW.ends_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END
          ELSE ends_at
        END,
        ends_at_ms = CASE
          WHEN NEW.ends_at IS DISTINCT FROM OLD.ends_at THEN
            CASE WHEN NEW.ends_at IS NULL THEN NULL ELSE (extract(epoch FROM NEW.ends_at) * 1000)::bigint END
          ELSE ends_at_ms
        END,
        sold = v_sold,
        final = v_final,
        thumb = NEW.thumb
      WHERE id = OLD.id;
      v_closed_changed := TRUE;
    END IF;
  END IF;

  -- 3. item_types
  SELECT brand INTO v_brand FROM resolved_lot_details WHERE lot_id = OLD.id;
  v_norm_brand := NULLIF(lower(regexp_replace(COALESCE(v_brand, ''), '\\s+', ' ', 'g')), '');
  v_norm_model := NULLIF(lower(regexp_replace(COALESCE(v_model, ''), '\\s+', ' ', 'g')), '');
  IF NEW.item_type IS DISTINCT FROM OLD.item_type
     OR NEW.item_type_manual IS DISTINCT FROM OLD.item_type_manual THEN
    v_type := NULLIF(lower(regexp_replace(btrim(COALESCE(NEW.item_type, '')), '\\s+', ' ', 'g')), '');
    IF v_type IS NULL THEN
      IF v_norm_brand IS NOT NULL AND v_norm_model IS NOT NULL THEN
        DELETE FROM item_types WHERE brand = v_norm_brand AND model = v_norm_model;
      ELSE
        DELETE FROM item_types WHERE title = NEW.title;
      END IF;
    ELSE
      IF NEW.item_type_manual IS DISTINCT FROM OLD.item_type_manual AND NEW.item_type_manual IS NOT NULL THEN
        v_manual := NEW.item_type_manual;
      ELSIF NEW.item_type IS DISTINCT FROM OLD.item_type THEN
        v_manual := TRUE;
      ELSE
        v_manual := COALESCE(NEW.item_type_manual, TRUE);
      END IF;

      IF v_norm_brand IS NOT NULL AND v_norm_model IS NOT NULL THEN
        INSERT INTO item_types (brand, model, title, type, category, at, manual)
        VALUES (v_norm_brand, v_norm_model, NULL, v_type, v_cat, extract(epoch FROM clock_timestamp()), v_manual)
        ON CONFLICT (brand, model) WHERE brand IS NOT NULL AND model IS NOT NULL DO UPDATE SET
          type = EXCLUDED.type,
          category = EXCLUDED.category,
          at = EXCLUDED.at,
          manual = EXCLUDED.manual;
      ELSE
        INSERT INTO item_types (brand, model, title, type, category, at, manual)
        VALUES (NULL, NULL, NEW.title, v_type, v_cat, extract(epoch FROM clock_timestamp()), v_manual)
        ON CONFLICT (title) WHERE title IS NOT NULL DO UPDATE SET
          type = EXCLUDED.type,
          category = EXCLUDED.category,
          at = EXCLUDED.at,
          manual = EXCLUDED.manual;
      END IF;
    END IF;
    v_type_changed := TRUE;
    v_open_changed := v_open_changed OR OLD.is_open;
    v_closed_changed := v_closed_changed OR NOT OLD.is_open;
  END IF;

  IF v_open_changed OR v_type_changed THEN
    INSERT INTO meta (key, value) VALUES ('seq', '1')
      ON CONFLICT (key) DO UPDATE
      SET value = (CASE WHEN meta.value ~ '^[0-9]+$' THEN meta.value::bigint ELSE 0 END + 1)::text
      RETURNING value::bigint INTO v_seq;
    IF OLD.is_open THEN
      UPDATE lots SET seq = v_seq WHERE id = OLD.id;
    END IF;
    IF v_type_changed THEN
      IF v_norm_brand IS NOT NULL AND v_norm_model IS NOT NULL THEN
        UPDATE lots l SET seq = v_seq
        FROM resolved_lot_details d
        WHERE l.is_open AND d.lot_id = l.id
          AND lower(regexp_replace(btrim(COALESCE(d.brand, '')), '\\s+', ' ', 'g')) = v_norm_brand
          AND lower(regexp_replace(btrim(COALESCE(d.model, '')), '\\s+', ' ', 'g')) = v_norm_model;
      ELSE
        UPDATE lots SET seq = v_seq WHERE is_open AND title = NEW.title;
      END IF;
    END IF;
  END IF;

  IF v_closed_changed THEN
    INSERT INTO meta (key, value) VALUES ('closedRev', '1')
      ON CONFLICT (key) DO UPDATE
      SET value = (CASE WHEN meta.value ~ '^[0-9]+$' THEN meta.value::bigint ELSE 0 END + 1)::text;
  END IF;

  -- 4. hidden_lots
  IF NEW.is_hidden IS DISTINCT FROM OLD.is_hidden THEN
    IF NEW.is_hidden THEN
      IF NOT OLD.is_open THEN
        RAISE EXCEPTION 'Cannot hide a closed lot';
      END IF;
      INSERT INTO hidden_lots (lot_id, ts)
      VALUES (OLD.id, (extract(epoch FROM clock_timestamp()) * 1000)::bigint)
      ON CONFLICT (lot_id) DO NOTHING;
    ELSE
      DELETE FROM hidden_lots WHERE lot_id = OLD.id;
    END IF;
    INSERT INTO meta (key, value) VALUES ('settingsRev', '1')
      ON CONFLICT (key) DO UPDATE
      SET value = (CASE WHEN meta.value ~ '^[0-9]+$' THEN meta.value::bigint ELSE 0 END + 1)::text
      RETURNING value::bigint INTO v_rev;
    INSERT INTO meta (key, value) VALUES ('hiddenLotsRev', v_rev::text)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
  END IF;

  RETURN NEW;
END;
$fn$`;

const CREATE_LOTS_VIEW_FN_SQL = `CREATE OR REPLACE FUNCTION lots_view_dml() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM all_lots_view WHERE id = OLD.id;
    RETURN OLD;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Cannot change lot id';
  END IF;

  UPDATE all_lots_view SET
    title = NEW.title,
    item_type = NEW.item_type,
    item_type_manual = NEW.item_type_manual,
    brand = NEW.brand,
    brand_id = NEW.brand_id,
    raw_brand = NEW.raw_brand,
    model = NEW.model,
    description = NEW.description,
    quantity = NEW.quantity,
    category = NEW.category,
    category_value = NEW.category_value,
    condition = NEW.condition,
    location = NEW.location,
    auction_period = NEW.auction_period,
    current_price = NEW.current_price,
    estimated_retail_price = NEW.estimated_retail_price,
    bid_count = NEW.bid_count,
    ends_at = NEW.ends_at,
    status = NEW.status,
    lot_number = NEW.lot_number,
    next_min_increment = NEW.next_min_increment,
    is_transferable = NEW.is_transferable,
    transfer_fee = NEW.transfer_fee,
    has_bid = NEW.has_bid,
    is_leading = NEW.is_leading,
    your_max_bid = NEW.your_max_bid,
    is_watchlisted = NEW.is_watchlisted,
    is_hidden = NEW.is_hidden,
    group_id = NEW.group_id,
    past_close_count = NEW.past_close_count,
    first_seen_at = NEW.first_seen_at,
    version = NEW.version
  WHERE id = OLD.id;

  RETURN NEW;
END;
$fn$`;

const CREATE_MANUAL_ATTRS_FN_SQL = `CREATE OR REPLACE FUNCTION manual_attrs_touch_lots() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_ids bigint[] := ARRAY[]::bigint[];
  v_more bigint[];
  v_seq bigint;
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT COALESCE(array_agg(l.id), ARRAY[]::bigint[]) INTO v_more
    FROM lots l
    LEFT JOIN resolved_lot_details d ON d.lot_id = l.id
    WHERE l.is_open AND (
       (NEW.lot_id IS NOT NULL AND l.id = NEW.lot_id)
       OR (NEW.brand IS NOT NULL AND NEW.model IS NOT NULL
           AND lower(regexp_replace(btrim(COALESCE(d.brand, '')), '\\s+', ' ', 'g')) = lower(regexp_replace(btrim(NEW.brand), '\\s+', ' ', 'g'))
           AND lower(regexp_replace(btrim(COALESCE(d.model, '')), '\\s+', ' ', 'g')) = lower(regexp_replace(btrim(NEW.model), '\\s+', ' ', 'g')))
       OR (NEW.title IS NOT NULL AND l.title = NEW.title)
    );
    v_ids := v_ids || v_more;
  END IF;

  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    SELECT COALESCE(array_agg(l.id), ARRAY[]::bigint[]) INTO v_more
    FROM lots l
    LEFT JOIN resolved_lot_details d ON d.lot_id = l.id
    WHERE l.is_open AND (
       (OLD.lot_id IS NOT NULL AND l.id = OLD.lot_id)
       OR (OLD.brand IS NOT NULL AND OLD.model IS NOT NULL
           AND lower(regexp_replace(btrim(COALESCE(d.brand, '')), '\\s+', ' ', 'g')) = lower(regexp_replace(btrim(OLD.brand), '\\s+', ' ', 'g'))
           AND lower(regexp_replace(btrim(COALESCE(d.model, '')), '\\s+', ' ', 'g')) = lower(regexp_replace(btrim(OLD.model), '\\s+', ' ', 'g')))
       OR (OLD.title IS NOT NULL AND l.title = OLD.title)
    );
    v_ids := v_ids || v_more;
  END IF;

  IF cardinality(v_ids) > 0 THEN
    INSERT INTO meta (key, value) VALUES ('seq', '1')
      ON CONFLICT (key) DO UPDATE
      SET value = (CASE WHEN meta.value ~ '^[0-9]+$' THEN meta.value::bigint ELSE 0 END + 1)::text
      RETURNING value::bigint INTO v_seq;
    UPDATE lots SET seq = v_seq WHERE is_open AND id = ANY(v_ids);
  END IF;

  RETURN NULL;
END;
$fn$`;

const CREATE_MANUAL_ATTRS_VIEW_SQL = `CREATE OR REPLACE VIEW manual_attrs_view AS
SELECT
  m.id,
  CASE
    WHEN m.lot_id IS NOT NULL THEN 'lot'
    WHEN m.brand IS NOT NULL THEN 'item'
    ELSE 'title'
  END AS scope,
  m.lot_id,
  l.lot_number,
  COALESCE(m.title, l.title) AS title,
  COALESCE(m.brand, NULLIF(btrim(d.brand), '')) AS brand,
  COALESCE(m.model, NULLIF(btrim(d.model), '')) AS model,
  m.name,
  m.value
FROM manual_attrs m
LEFT JOIN lots l ON l.id = m.lot_id
LEFT JOIN lot_details d ON d.lot_id = m.lot_id`;

const CREATE_MANUAL_ATTRS_VIEW_FN_SQL = `CREATE OR REPLACE FUNCTION manual_attrs_view_dml() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_name text;
  v_value text;
  v_scope text;
  v_lot_id bigint;
  t_lot_id bigint;
  t_brand text;
  t_model text;
  t_title text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM manual_attrs WHERE id = OLD.id;
    RETURN OLD;
  END IF;

  v_name := NULLIF(btrim(COALESCE(NEW.name, '')), '');
  v_value := NULLIF(btrim(COALESCE(NEW.value, '')), '');
  IF v_name IS NULL OR v_value IS NULL THEN
    RAISE EXCEPTION 'name and value are required';
  END IF;

  v_scope := lower(NULLIF(btrim(COALESCE(NEW.scope, '')), ''));
  IF v_scope IS NOT NULL AND v_scope NOT IN ('lot', 'item', 'title') THEN
    RAISE EXCEPTION 'Invalid scope: % (expected lot, item, or title)', NEW.scope;
  END IF;

  IF (TG_OP = 'INSERT' AND NEW.lot_id IS NULL AND NULLIF(btrim(COALESCE(NEW.lot_number, '')), '') IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND NEW.lot_number IS DISTINCT FROM OLD.lot_number AND NULLIF(btrim(COALESCE(NEW.lot_number, '')), '') IS NOT NULL) THEN
    SELECT id INTO v_lot_id FROM lots WHERE is_open AND lot_number = btrim(NEW.lot_number) ORDER BY id DESC LIMIT 1;
    IF v_lot_id IS NULL THEN
      RAISE EXCEPTION 'No open lot found with lot_number: %', NEW.lot_number;
    END IF;
  ELSE
    v_lot_id := NEW.lot_id;
  END IF;

  IF v_scope IS NULL THEN
    IF v_lot_id IS NOT NULL THEN
      v_scope := 'lot';
    ELSIF NULLIF(btrim(COALESCE(NEW.brand, '')), '') IS NOT NULL
          AND NULLIF(btrim(COALESCE(NEW.model, '')), '') IS NOT NULL THEN
      v_scope := 'item';
    ELSIF NULLIF(btrim(COALESCE(NEW.title, '')), '') IS NOT NULL THEN
      v_scope := 'title';
    ELSE
      RAISE EXCEPTION 'Specify lot_id, lot_number, brand+model, or title';
    END IF;
  END IF;

  IF v_scope = 'lot' THEN
    IF v_lot_id IS NULL THEN
      RAISE EXCEPTION 'scope=lot requires lot_id or lot_number';
    END IF;
    t_lot_id := v_lot_id;
  ELSIF v_scope = 'item' THEN
    t_brand := NULLIF(btrim(COALESCE(NEW.brand, '')), '');
    t_model := NULLIF(btrim(COALESCE(NEW.model, '')), '');
    IF (t_brand IS NULL OR t_model IS NULL) AND v_lot_id IS NOT NULL THEN
      SELECT NULLIF(btrim(d.brand), ''), NULLIF(btrim(d.model), '')
      INTO t_brand, t_model
      FROM resolved_lot_details d
      WHERE d.lot_id = v_lot_id;
    END IF;
    IF t_brand IS NULL OR t_model IS NULL THEN
      t_brand := NULL;
      t_model := NULL;
      IF v_lot_id IS NOT NULL THEN
        SELECT title INTO t_title FROM lots WHERE id = v_lot_id;
      ELSE
        t_title := NULLIF(btrim(COALESCE(NEW.title, '')), '');
      END IF;
      IF t_title IS NULL THEN
        RAISE EXCEPTION 'scope=item requires brand and model (or lot_id/lot_number)';
      END IF;
    END IF;
  ELSE
    t_title := NULLIF(btrim(COALESCE(NEW.title, '')), '');
    IF t_title IS NULL AND v_lot_id IS NOT NULL THEN
      SELECT title INTO t_title FROM lots WHERE id = v_lot_id;
    END IF;
    IF t_title IS NULL THEN
      RAISE EXCEPTION 'scope=title requires title (or lot_id/lot_number)';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    INSERT INTO manual_attrs (lot_id, brand, model, title, name, value)
    VALUES (t_lot_id, t_brand, t_model, t_title, v_name, v_value)
    RETURNING id INTO NEW.id;
  ELSE
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Cannot change manual_attrs id';
    END IF;
    UPDATE manual_attrs
    SET lot_id = t_lot_id,
        brand = t_brand,
        model = t_model,
        title = t_title,
        name = v_name,
        value = v_value
    WHERE id = OLD.id;
  END IF;

  NEW.scope := CASE WHEN t_lot_id IS NOT NULL THEN 'lot' WHEN t_brand IS NOT NULL THEN 'item' ELSE 'title' END;
  NEW.lot_id := t_lot_id;
  NEW.brand := t_brand;
  NEW.model := t_model;
  NEW.title := t_title;
  NEW.name := v_name;
  NEW.value := v_value;
  RETURN NEW;
END;
$fn$`;

export const CREATE_VIEWS_SQL = [
  CREATE_REGEX_FILTER_MATCHES_SQL,
  CREATE_REGEX_FILTER_TRIGGER_SQL,
  `CREATE OR REPLACE TRIGGER regex_filter_words_clear AFTER TRUNCATE ON filter_words
   FOR EACH STATEMENT EXECUTE FUNCTION sync_regex_filter_cache()`,
  `CREATE OR REPLACE TRIGGER regex_filter_words_sync AFTER INSERT OR DELETE OR UPDATE OF word ON filter_words
   FOR EACH ROW EXECUTE FUNCTION sync_regex_filter_cache()`,
  `CREATE OR REPLACE TRIGGER regex_lots_sync AFTER INSERT OR DELETE ON lots
   FOR EACH ROW EXECUTE FUNCTION sync_regex_filter_cache()`,
  `CREATE OR REPLACE TRIGGER regex_lots_update AFTER UPDATE OF title, is_open ON lots
   FOR EACH ROW WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.is_open <> NEW.is_open)
   EXECUTE FUNCTION sync_regex_filter_cache()`,
  `CREATE OR REPLACE TRIGGER regex_details_sync AFTER INSERT OR DELETE ON lot_details
   FOR EACH ROW EXECUTE FUNCTION sync_regex_filter_cache()`,
  `CREATE OR REPLACE TRIGGER regex_details_update AFTER UPDATE ON lot_details
   FOR EACH ROW WHEN (OLD.brand IS DISTINCT FROM NEW.brand OR OLD.brand_id IS DISTINCT FROM NEW.brand_id)
   EXECUTE FUNCTION sync_regex_filter_cache()`,
  CREATE_REGEX_FILTER_VIEW_SQL,
  CREATE_ALL_LOTS_VIEW_SQL,
  CREATE_LOTS_VIEW_SQL,
  CREATE_MANUAL_ATTRS_VIEW_SQL,
  CREATE_ALL_LOTS_VIEW_FN_SQL,
  CREATE_LOTS_VIEW_FN_SQL,
  CREATE_MANUAL_ATTRS_FN_SQL,
  CREATE_MANUAL_ATTRS_VIEW_FN_SQL,
  'CREATE OR REPLACE TRIGGER all_lots_view_dml_trg INSTEAD OF UPDATE OR DELETE ON all_lots_view FOR EACH ROW EXECUTE FUNCTION all_lots_view_dml()',
  'CREATE OR REPLACE TRIGGER lots_view_dml_trg INSTEAD OF UPDATE OR DELETE ON lots_view FOR EACH ROW EXECUTE FUNCTION lots_view_dml()',
  'CREATE OR REPLACE TRIGGER manual_attrs_touch_lots_trg AFTER INSERT OR UPDATE OR DELETE ON manual_attrs FOR EACH ROW EXECUTE FUNCTION manual_attrs_touch_lots()',
  'CREATE OR REPLACE TRIGGER manual_attrs_view_dml_trg INSTEAD OF INSERT OR UPDATE OR DELETE ON manual_attrs_view FOR EACH ROW EXECUTE FUNCTION manual_attrs_view_dml()',
];
