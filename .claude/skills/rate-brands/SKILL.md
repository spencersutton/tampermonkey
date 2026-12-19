---
name: rate-brands
description: Rate unrated brands (1–5) and save short notes in the live `brands` table. By default rates unrated brands on bid or watchlisted lots; otherwise rates whatever slice or query the user asks for. Use when the user asks to rate brands, rate unrated brands, or score brands in the database.
---

# Rate unrated brands

Assign 1–5 quality ratings and concise notes to unrated rows in the live
`brands` table, skipping anything ambiguous so the pass stays fast.

## 1. Connect to the live remote database

The live `tlx` database runs on `opc@158.101.111.186` (forwarded locally with
`ssh -L 8765:127.0.0.1:8765 -L 5432:127.0.0.1:5432 opc@158.101.111.186`). A
local Postgres instance on `*:5432` can shadow `127.0.0.1:5432`, so run `psql`
directly over SSH:

```bash
ssh -o BatchMode=yes opc@158.101.111.186 "psql tlx -c \"SELECT rating, count(*) FROM brands GROUP BY rating ORDER BY rating;\""
```

## 2. Select target unrated brands

### Default scope (no specific target given)

Rate all unrated brands (`b.rating IS NULL`) attached to lots that have been bid
on (`has_bid`) or watchlisted (`is_watchlisted`):

```bash
ssh -o BatchMode=yes opc@158.101.111.186 "psql tlx -c \"
  SELECT b.id, b.name, count(*) AS lot_count,
         bool_or(alv.has_bid) AS has_bid,
         bool_or(alv.is_watchlisted) AS is_watchlisted,
         string_agg(DISTINCT left(alv.title, 70), ' | ') AS sample_titles
  FROM brands b
  JOIN all_lots_view alv ON b.id = alv.brand_id
  WHERE b.rating IS NULL AND (alv.has_bid OR alv.is_watchlisted)
  GROUP BY b.id, b.name
  ORDER BY lot_count DESC, b.name;
\""
```

### Custom scope (when the user asks for something else)

Use whatever slice the user requested instead of (or in addition to) the
default—for example:
- **Top live unrated brands**:
  ```sql
  SELECT b.id, b.name, count(alv.title) AS live_count,
         string_agg(DISTINCT left(alv.title, 60), ' | ') AS sample_titles
  FROM brands b
  LEFT JOIN all_lots_view alv ON b.id = alv.brand_id
  WHERE b.rating IS NULL AND alv.status = 'live'
  GROUP BY b.id, b.name
  ORDER BY 3 DESC
  LIMIT 60;
  ```
- **Specific brand names, categories, item types, or a user-supplied SQL query**.

## 3. Apply the 1–5 rating scale

Match existing ratings in `brands` (query a few peer brands when calibrating):

- **5** — Top-tier, pro, industry-leading, or heirloom brands (e.g. Knipex
  Tools, Klipsch, Zurn, Kamado Joe, VELUX, Pelican, LEGO).
- **4** — Established, reputable national, industrial, or major franchise
  brands (e.g. GE, Eaton, Southwire, 3M, Carhartt, Mattel, Disney, Funko,
  Crouse-Hinds, Nashua).
- **3** — Decent mid-tier, store, or reputable budget/DTC brands (e.g. Amazon
  Basics, Husky, Target, Threshold, Home Depot, VEVOR, Merkury Innovations,
  TICONN, Noble House).
- **2** — Low-tier, generic Amazon, alphabet-soup, or drop-ship marketplace
  brands (e.g. waykar, GarveeLife, ECCPP, X AUTOHAUX).
- **1** — Literally unbranded / generic (`Generic`, `Unbranded`, `No Brand`).

Rules:
- **Move fast and skip when unsure**: do not spend long researching any single
  brand. If a brand is ambiguous or its quality tier isn't quickly clear, skip
  it and leave `rating` and `notes` as `NULL`.
- **Check sibling/parent brands** when a name looks like a sub-brand, rebrand,
  or mangled duplicate (e.g. `Cync` → `GE Lighting`, `TempPro` → `ThermoPro`,
  `Pok mon` → `Pokemon`). Flag clear alias candidates in the report rather than
  merging or aliasing them unless asked.
- **Write concise notes**: include a short one-line description for every rated
  brand (brand type, parent/retailer, or why it received that score).

## 4. Update atomically and verify

Pipe a single SQL transaction via heredoc into `ssh ... "psql tlx -v ON_ERROR_STOP=1"`,
guarding with `AND b.rating IS NULL` so already-rated brands are never
overwritten:

```bash
ssh -o BatchMode=yes opc@158.101.111.186 "psql tlx -v ON_ERROR_STOP=1" <<'SQL'
BEGIN;

UPDATE brands AS b
SET rating = v.rating,
    notes  = v.notes
FROM (VALUES
  (12345, 4, 'Established industrial electrical brand (Eaton)'),
  (67890, 2, 'Generic Amazon alphabet-soup brand')
) AS v(id, rating, notes)
WHERE b.id = v.id
  AND b.rating IS NULL;

COMMIT;
SQL
```

The `stamp_brand_rating` trigger automatically sets `rated_at` on `rating`
updates, and `/api/brand-ratings` reads directly from `brands`.

## 5. Report results

Summarize the run clearly:
- Total brands rated and skipped.
- All rated brands grouped by score (with source and note).
- All skipped brands with a brief reason why each was skipped.
- Any alias/cleanup candidates noticed (for `/brands`).
