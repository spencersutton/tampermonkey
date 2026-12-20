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

Rate for **buyer confidence & provenance** (especially for unfamiliar brands),
matching existing ratings in `brands`:

- **5 — Pro / top tier**: Trade, commercial, or heirloom leaders; parts,
  manuals, and resale value exist (e.g. `Milwaukee`, `Knipex Tools`, `Klipsch`,
  `Fluke`, `Zurn`, `Kamado Joe`, `VELUX`, `Pelican`, `LEGO`).
- **4 — Real manufacturer**: Established company with real engineering, QC,
  major distribution, and warranty support—even if not a household name (e.g.
  `Steves & Sons`, `Armstrong Flooring`, `Generac`, `Maxim Lighting`, `Eaton`,
  `3M`, `Southwire`, `Carhartt`).
- **3 — Store / value brand**: Retailer house brands or known budget/value
  specialists; predictable quality for the price, limited parts/resale (e.g.
  `Husky`, `LifeProof`, `Home Decorators Collection`, `Amazon Basics`,
  `Threshold`, `RYOBI`, `VEVOR`, `Champion Power Equipment`, `ComfortBilt`).
- **2 — Marketplace white-label**: Rebranded OEM imports or Amazon/Wayfair/HD
  Marketplace DTC brands with a real catalog; mixed QC, little/no parts
  support — bid low (e.g. `Koolmore`, `LANBO`, `CAMPLUX`, `ALEKO`,
  `Vesgantti`, `YITAHOME`, `Costway`, `SeeSii`).
- **1 — Disposable / generic**: Alphabet-soup drop-shippers, random one-off
  marketplace names, or unbranded/generic; treat as zero brand value (e.g.
  `Nipus`, `Beaugreen`, `waykar`, `GarveeLife`, `X AUTOHAUX`, `Generic`,
  `Unbranded`, `No Brand`).

Rules:
- **Move fast and skip when unsure**: do not spend long researching any single
  brand. If a brand is ambiguous or its quality tier isn't quickly clear, skip
  it and leave `rating` and `notes` as `NULL`.
- **Check sibling/parent brands** when a name looks like a sub-brand, rebrand,
  or mangled duplicate (e.g. `Cync` → `GE Lighting`, `TempPro` → `ThermoPro`,
  `Pok mon` → `Pokemon`). Flag clear alias candidates in the report rather than
  merging or aliasing them unless asked.
- **Write scannable notes**: use the compact `<Type / origin> · <Channel / parent> · <Key caveat>`
  format so unfamiliar brands are legible at a glance (e.g.
  `US manufacturer (1866) · Home Depot doors · Solid residential build` or
  `Import white-label · Commercial/home appliances · Mixed QC, hard to get parts`).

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
  (12345, 4, 'Industrial electrical manufacturer · Eaton · Trade standard'),
  (67890, 1, 'Alphabet-soup drop-ship · Amazon · Zero brand value')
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
