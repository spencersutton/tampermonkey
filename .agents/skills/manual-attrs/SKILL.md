---
name: manual-attrs
description: Extract attributes from lot descriptions and insert them into `manual_attrs` for open lots (by brand, item type, category, or lot IDs). Use when the user asks to take/extract attributes from descriptions and add them as manual attributes for a brand, category, item type, or set of lots.
---

# Extract description attributes into `manual_attrs`

Add missing attributes from lot descriptions into the live `manual_attrs` table
so they appear as catalog facets and on lot cards/popups.

## 1. Connect to the live remote database

The live `tlx` database runs on `opc@158.101.111.186` (forwarded locally with
`ssh -L 8765:127.0.0.1:8765 -L 5432:127.0.0.1:5432 opc@158.101.111.186`). A
local Postgres instance on `*:5432` can shadow `127.0.0.1:5432`, so run `psql`
directly over SSH:

```bash
ssh -o BatchMode=yes opc@158.101.111.186 "psql tlx -c \"SELECT count(*) FROM all_lots_view WHERE is_open;\""
```

## 2. Fetch matching open lots and existing `manual_attrs`

Query `all_lots_view` for the requested slice (e.g. `brand = 'Threshold'`,
`item_type = '...'`, `lot_number IN (...)`, etc.), and inspect any existing
`manual_attrs` for those lots/brands/titles:

```bash
ssh -o BatchMode=yes opc@158.101.111.186 "psql tlx -X -At -F $'\t' -c \"
  SELECT id, lot_number, COALESCE(brand,''), COALESCE(model,''), COALESCE(item_type,''),
         title, COALESCE(replace(replace(description, E'\n', ' ⏎ '), E'\t', ' '), '')
  FROM all_lots_view
  WHERE is_open AND brand ILIKE '%Threshold%'
  ORDER BY id;
\""
```

```bash
ssh -o BatchMode=yes opc@158.101.111.186 "psql tlx -c \"
  SELECT id, lot_id, brand, model, title, name, value
  FROM manual_attrs
  WHERE brand ILIKE '%Threshold%'
     OR title IN (SELECT title FROM all_lots_view WHERE is_open AND brand ILIKE '%Threshold%')
     OR lot_id IN (SELECT id FROM all_lots_view WHERE is_open AND brand ILIKE '%Threshold%')
  ORDER BY id;
\""
```

## 3. Deduplicate by target key and diff against `extractDescriptionAttrs`

`extractAttrs` in `src/shared/attrs.ts` merges `extractDescriptionAttrs(description)`
with `lot.manualAttrs` automatically. Run `extractDescriptionAttrs` locally with
`bun -e` against the fetched TSV to see what is **already** auto-extracted:

- Group rows by target key (matching `Store.addManualAttr` in
  `src/server/store/itemTypes.ts`):
  - **Resolved `brand` + `model`** when both are non-empty → insert into
    `manual_attrs (brand, model, name, value)`.
  - **Exact `title`** when `model` is missing and all lots with that title have
    matching descriptions → insert into `manual_attrs (title, name, value)`.
  - **`lot_id`** only when duplicate titles have conflicting descriptions or a
    fact is lot-specific.
- Check for differing descriptions across duplicate titles before keying by
  `title`.

## 4. Choose attributes to add

By default, add **only attributes missing from auto-extraction**:

1. **Prose / Highlights attributes** not in a `Specifications:` block — e.g.
   `Color`, `Pattern`, `Shape`, `Finish`, `Mount Type`, `Number of Shelves`,
   `Number of Tiers`, `Number of Hooks`, `Number of Pieces`, `Weight Capacity`,
   `Lumens`, `Bulb Type`, `Material`, `Features`, `Includes`,
   `Industry or Government Certifications`.
2. **Clean values for misparsed or dropped `Specifications:` fields** (for
   example `Piece 1 Dimensions` / `Piece 2 Dimensions`, `Maximum Rod Diameter`,
   `Extended Length`, `Package Quantity`, `Maximum Light Bulb Wattage`, or
   nested-colon `Piece 1: Coaster: ...` dimensions).

Rules:
- Stick strictly to facts stated in the description; skip lots with empty
  descriptions and report them.
- Reuse canonical facet names from `src/shared/knownAttrs.ts` and
  `custom_category_pinned_attrs` so new rows merge into existing sidebar facets
  (e.g. `Color`, `Pattern`, `Shape`, `Finish`, `Mount Type`, `Number of Pieces`,
  `Package Quantity`, `Weight Capacity`, `Lumens`, `Dimensions (Overall)`).
- Never duplicate an attribute/value pair already cleanly extracted by
  `extractDescriptionAttrs` or already present in `manual_attrs`.

## 5. Insert atomically and verify

Pipe a single SQL transaction via heredoc into `ssh ... 'psql tlx -v ON_ERROR_STOP=1'`
using the matching partial unique index in `ON CONFLICT`:

- By `title`:
  ```sql
  BEGIN;
  INSERT INTO manual_attrs (title, name, value) VALUES
    ('Exact Lot Title', 'Color', 'Blue'),
    ('Exact Lot Title', 'Pattern', 'Striped')
  ON CONFLICT (title, lower(btrim(name)), lower(btrim(value)))
    WHERE title IS NOT NULL DO NOTHING;
  COMMIT;
  ```
- By `(brand, model)`:
  ```sql
  BEGIN;
  INSERT INTO manual_attrs (brand, model, name, value) VALUES
    ('Resolved Brand', 'Model123', 'Finish', 'Matte Black')
  ON CONFLICT (
    lower(regexp_replace(btrim(brand), '\s+', ' ', 'g')),
    lower(regexp_replace(btrim(model), '\s+', ' ', 'g')),
    lower(btrim(name)),
    lower(btrim(value))
  ) WHERE brand IS NOT NULL AND model IS NOT NULL DO NOTHING;
  COMMIT;
  ```
- By `lot_id`:
  ```sql
  ON CONFLICT (lot_id, lower(btrim(name)), lower(btrim(value)))
    WHERE lot_id IS NOT NULL DO NOTHING;
  ```

The `manual_attrs_touch_lots_trg` trigger automatically bumps `lots.seq` for
affected open lots.

Finally, verify coverage against `all_lots_view` and report:
- Total rows inserted, open lots covered, and unique targets.
- Any open lots skipped (e.g. empty description).
