# Repository instructions

Do not invoke or apply the CodeGuard skill when working in this repository.

This is a single-user app: the repository owner is its only user. Only the
latest desktop Chrome and current iOS Safari matter, so use modern JavaScript
and browser APIs freely. Don't spend effort on, or caveat changes with,
concerns that only matter for many users or other environments (older
browsers, broad compatibility, migration paths for other people's data).

When you finish a piece of work, commit it, automatically merge your changes into
`main` _before_ pushing, and push `main` (after typecheck, lint and tests pass)
without waiting to be asked.

At the completion of any task, review what durable repository conventions,
pitfalls, or time-saving details you learned during the session and record any
new ones in this file (keeping it concise and avoiding duplicates) before
committing.

## Tooling & checks

- Formatter is oxfmt, not Prettier: check with `npx oxfmt --check <files>` and
  fix with `npx oxfmt <files>`.
- Validation commands: `npm run lint` (`oxlint`), `npm run typecheck` (checks
  root, `src/server/tsconfig.json` and `scripts/tsconfig.json`), `npm test`
  (web + server), and `npm run build`. The tracked `.githooks/pre-commit`
  (enabled by `npm install` via `core.hooksPath`) runs typecheck, lint and
  `npm test`, so commits need Postgres running.
- Don't run the full `npm test` suite repeatedly while iterating: run only
  targeted test files (`node --test tests/<file>.test.mjs` or
  `bun test tests/server/<file>.test.ts`) plus `npm run typecheck` /
  `npm run lint` while developing, and let `.githooks/pre-commit` run the full
  suite once at commit time (don't run `npm test` manually right before
  committing when the hook is about to run it again).
- For explicitly quick, narrowly scoped fixes, follow
  `.agents/skills/quick-fix/SKILL.md`: validate the changed behavior with
  focused checks and don't start unrelated services or run unrelated suites.
- Run focused web tests quickly with `node --test tests/<file>.test.mjs`; server
  tests use `bun test ./tests/server/`. Web tests get their Vite server from
  `createTestServer()` in `tests/vite.mjs` (installs Temporal and the
  `monkeypatch` helpers, then load modules with `ssrLoadModule`).
- Web tests are untyped `.mjs` and outside oxlint/tsc, and they are real
  consumers of exports they load via `ssrLoadModule`: grep `tests/` before
  un-exporting or deleting a function (otherwise it fails only at test time with
  `X is not a function`). Many UI tests shallow-render by calling components
  as functions and walking the returned vnodes, so wrapping markup in a new
  child component (e.g. `LotDialogShell`, `BrandModelList`, `CostLine`) means
  the test must expand it (`v.type(v.props)`; fine for hook-free components).
  Call `options.unmount?.(vnode)` after a shallow render: components using
  `clock()` start an interval that otherwise keeps `node --test` from exiting.
- Both lot popups (`LotModal.tsx` and `ClosedBrowse/ClosedLotModal.tsx`) share
  `LotDialog.tsx` (box, prev/next bar, key handling, `LotTitle` with quantity,
  `Gallery`, `BidHistory`)
  and `CostLine.tsx`; both history implementations (`history.ts` for the
  catalog, `ClosedBrowse/useClosedHistory.ts` for /closed) share
  `HistorySync` in `historySync.ts`.
- Both lot popups pass `LotTitle` to the sticky `LotDialogShell` header.
  On desktop `.modal-grid` floats the gallery so details start on the right
  and sections below the images span both columns. Bid history follows item
  details. `LotSection` disclosures start closed per lot.
- Catalog lot shortcuts live in `LotModal.tsx`; update the guide in `AppDialogs.tsx`
  together with shortcut changes.
- Site fixtures retain representative similar lots and WebSocket exchanges. Keep
  the first connect/subscribe request and reply pairs, pings and a publication:
  the relay and proxy tests consume them.
- For winning max raises, keep the proxied bid reply and stored standing in
  sync in `keepMutation`; live account events in `live.ts` arrive independently.
- Soft-close auctions reset `ends_at` to 2 minutes on bids within the final 2
  minutes (`softCloseEndsAt`, `SOFT_CLOSE_MS`, `SOFT_CLOSE_GRACE_MS` in
  `src/shared/lot.ts`). Both `updateLot` (client) and `Store.patchLot` (server)
  must accept equal-version live updates so WS/detail `ends_at` isn't dropped
  after a bid bumps `version`, and `updateLot` bumps `lifecycleRev` on `ends_at`
  or `status` changes so `openLots` updates without churning on price-only ticks.
- When filtering from a catalog lot popup, batch `setView(...)` with
  `openId.value = null`; normal `closeLot()` can navigate back to the old view.
- `watchOpenLot(closeLot)` in `state.ts` (started after `startHistory()` so
  `history.state` updates first) advances or closes an open catalog lot when it
  leaves `gridView`, deferring while an overlay `modal` is open and leaving
  non-matching lots opened outside the grid alone.
- Past-sale comparisons belong in the catalog popup (`PastCloses.tsx`), not on
  cards. `row.pastPct` compares the bid alone to the prior median, whereas
  `row.retailPct` includes fees. Displayed totals (`totalCost`), retail prices,
  `row.retailSavings`, and `maxBidForTotal` exclude sales tax; tax-inclusive
  totals (`totalCostWithTax` / `retailWithTax`) belong only in tooltip `title`
  attributes (`costBreakdown`, `retailBreakdown`, `withTaxNote`).
- `BrandModelList` is shared: scope single-line ellipsis to `.card-identity`
  and keep the Google link outside the clipped text so it stays visible.
  Card and dialog rating pills open `/brands?brand=…` in a new tab. Keep URL
  state synced (`?tab=`, `?q=`, `?brand=`) via `parseBrandsUrl`/`brandsPageHref`
  so refreshes preserve state and `?brand=…` opens the editor directly on mobile.
- At `/brands`, list canonical brands (displaying `brands.display_name`, never
  raw `lot_details.brand` casing) plus ambiguous/rule-based spellings — not
  aliased spellings. Aliasing an unqualified brand merges its pinned lots,
  aliases, rules, `item_types`, and `manual_attrs` into the target and deletes
  the obsolete `brands` row; search and `?brand=` still resolve aliases to
  their target brand. Canonical brand lots load via `/api/brands/lots?brandId=…`
  (and `pin` by `brandId`); ambiguous spellings load by `source`. Pinning an
  automatic match changes only `brand_manual`; reselecting the current dropdown
  option won't fire `change`, so keep an explicit pin action.
- Manage ratings, notes, aliases, rules and pins at `/brands`. Canonical renames
  and brand merges also move brand/model item types and attributes; call
  `changedTypes()` after commit because brand IDs alone don't invalidate the
  item-type cache. Triggers register `lot_details.brand`, stamp `rated_at`, and
  bump `lots.seq`/`closedRev` on `brands` name/qualifier edits. Both pages fetch
  `/api/brand-ratings` on startup; reload after edits. `resolved_lot_details`
  projects the qualified brand name while `lot_details.brand` retains the source.
  Edit `brand_id` in `all_lots_view` to pin a choice; NULL resumes automatic
  resolution. Rules take precedence over aliases and require one distinct target.
  Review unresolved names via `brand_review_view WHERE brand_id IS NULL` (other
  rows are unrated).
- Use `format.lotTitle()` to strip complete or truncated trailing quantity labels
  (`(Qty 2)`, `(Qty 2`, `(Qty`) for display only. Search and match on the original title.
- CSS lives in per-feature files under `src/app/ui/styles/`, concatenated in
  `@import` order by `src/app/ui/app.css`, so order is cascade order (e.g.
  `modal-mobile.css` must follow the dialog styles it overrides). Check a pure
  CSS move by comparing `dist/assets/*.css` from `npx vite build` before/after
  (byte-identical, same hash).
- Every directory with type-checked code needs its own (or an ancestor's)
  `tsconfig.json` including it; otherwise oxlint's type-aware rules fall back to
  default options and contradict `tsc` (e.g. flagging `!` that
  `noUncheckedIndexedAccess` requires).
- For model-wide attributes, insert `manual_attrs (brand, model, name, value)`
  using the resolved brand from `all_lots_view`. This covers open, closed and
  future matches; the trigger bumps open lots' sequences. Check existing values
  first because uniqueness includes the value, not just the attribute name.
- For Matter checks, compare model numbers with `partNumber` in the CSA DCL
  (`on.dcl.csa-iot.org/dcl/model/models`, paginate with `pagination.key`).
  Retail SKUs can differ; a missing match isn't proof of no support. Keep
  uncertain results lot-specific rather than propagating them to future lots.
- Item attributes come only from description spec blocks and `manual_attrs`
  (title-based extraction and the Wire Gauge → Gauge alias were removed); tests
  that need attributes give lots `manualAttrs` or a spec-block `description`.
  `extractDescriptionAttrs` scans backward across explicit delimiters (`. `,
  `\n`, `|`, `; `, `-`) and undelimited space/zero-space blocks (Lowe's,
  Target, JCPenney, `Specifications:`/`Specs:`) using the reversed-character trie
  in `src/shared/knownAttrs.ts` plus productive patterns and structural
  fallbacks. Reject all-uppercase headings outside the small technical acronym
  allowlist (`CFM`, `UNSPSC`, `AC\DC`, `SKU`, `DWV`, `PAR/PPF`, etc.), keep
  `CA Residents: Prop 65 Warning(s)` intact as one key, and never put `No` in
  key-prefix abbreviations (or `Key: No. NextKey:` breaks). Apply the value length
  limit after splitting; lists like `Works With` can exceed 100 characters.
  In `splitDescValues`, check thousands grouping across the entire numeric run:
  `1100,1300,800` is a list, but `1,250,000` is one value.
- Always specify role `opc` in remote/forwarded `TLX_DB` and `TLX_TEST_DB` URLs
  (otherwise `Bun.SQL` connects as `$USER` or `postgres`, which fails on the
  server's `opc`-owned `tlx` / `tlx_test` databases): e.g.
  `TLX_TEST_DB=postgres://opc@localhost:5432/tlx_test` over SSH port forwarding,
  or `postgres://opc:<pw>@tlx.tail3c1108.ts.net:5432/tlx_test?sslmode=require`
  over Tailscale (`Bun.SQL` does not read `~/.pgpass`).
- Watch for strict `oxlint` rules: prefer `Array#toReversed()` over
  `Array#reverse()`, avoid nested ternaries, avoid `[...arr]` in `for...of`
  (use `.slice()` if iterating a snapshot while mutating), and avoid mutating a
  captured flag inside callbacks like `.map()` or `batch()` (triggers
  `no-unnecessary-condition`).
- `tsconfig` sets `exactOptionalPropertyTypes`: optional props that may be
  passed a possibly-undefined value need an explicit `| undefined`.
- Unified exclusion filters (`KEYS.filters`, `src/shared/filters.ts`, `filters`
  table) combine up to 9 optional properties with AND semantics: `title` and
  `description` (whole-word, case-insensitive regexes), `itemType` (exact,
  case-insensitive, or `/pattern/` whole-word regex opt-in), `brand`, `model`,
  `condition`, `category` (site or custom), `location` (exact,
  case-insensitive), and `lotId` (positive integer). The Hide button (`h`) and
  item-type hide button (`x`) toggle pure `lotId` (`lot:<id>`) and pure exact
  `itemType` (`type:<type>`) rules in `KEYS.filters`; all rules follow the same
  `filterOn` / `removeFiltered` logic. Management lives in `FiltersModal.tsx`
  (`FiltersWorkspace`, shared with the full-page `/filters` route in
  `FiltersPage.tsx`; logic in `src/app/logic/filtersModal.ts`).
- `bun scripts/query.ts` compares nonempty filter match sets across all rows
  in `all_lots_view` using the `filters` table.
- `bun scripts/label-types.ts` flushes the item type classifier immediately
  (`labelAll({ flush: true })`) for untyped open lots with fetched
  `lot_details` (takes `--llm-key` / `TLX_LLM_KEY` and `--db` / `TLX_DB`).

## Architecture & conventions

- The catalog Brand filter appears in both `Sidebar/FiltersSection.tsx` and
  `Refinements.tsx`; keep both bound to `sidebarFacets` and `view.brands`.
  Brand rating is a separate facet: `view.brandRatings` uses 0 for unrated
  or missing brands; `searchDetails` supplies the same ratings as the pills.
- In `computeView`, only `filteredOnly` bypasses automatic `removeFiltered`
  exclusions (all catalog views including `view.mine` apply them identically);
  when active view filters drop matched lots under `removeFiltered`,
  `excludedMatches` counts them for the inline Show/Hide toggle.
- Catalog `page` is cumulative (60 cards per page). Keep offscreen cards as
  measured `article[data-lot]` / `article[data-lots]` placeholders for scroll
  anchoring. `viewport.ts` drives rendering and live subscriptions from one
  observer; each card needs its own stable ref because Preact stores cleanup on
  the callback.
- The catalog view logic in `src/app/logic/` is split by concern, with no
  barrel: `viewState.ts` (ViewState, SORTS/ENDING/MINE, normalizeView),
  `rows.ts` (Row, makeRow), `lotDetails.ts` (detail-cache-aware brand /
  description / attrs / search doc), `predicates.ts` (makeMatcher, makeSearch),
  `facets.ts`, `grouping.ts` (same-item listings for the lot detail popup and
  catalog grid grouping on brand/model, item-type, retail, and title sorts),
  `view.ts` (computeView only) and `savedSearches.ts`. Custom-category hierarchy helpers
  (`customCategoryValue`, `categoryPath`, `categoryOf`, `categoriesByValue`,
  ...) live in `categoryTree.ts`, which imports no other view module; the
  sidebar tree is `categories.ts`, plus `categoryEditor.ts`, `typeCategory.ts`
  and `categoryUpdates.ts`. Import from the specific module (web tests too).
- Layer boundaries are enforced by `tests/layer-boundaries.test.mjs`:
  - `src/app/logic/` is pure `.ts` only — no Preact, `@preact/signals`,
    `centrifuge`, `/server/`, `/ui/`, or browser/network globals.
  - `src/app/server/` must not import Preact or `/ui/`.
  - `src/shared/` and `src/server/` must not import from `src/app/` (app-only
    settings typing like `DEFAULTS` lives in `src/app/server/settings.ts`).
- Shared settings are listed in `SERVER_KEYS` in `src/shared/keys.ts` and
  synced to the server (`GET /api/catalog` reports `settingsRev`, triggering
  incremental `GET /api/settings?since=N` pulls, and writes are serialized per
  key in `src/app/server/source.ts`); other keys in `KEYS` stay browser-local
  in `localStorage`. Saves send a patch (`src/shared/settingPatch.ts`: diff
  from the last confirmed local edit while queued, otherwise the last synced
  value, merged by id/key on the server by
  `Store.patchSettings`) so concurrent edits from two devices both survive; a
  new collection-shaped server key needs an entry in its `KINDS`. All saves go
  through `PUT /api/settings` (`{patches}`, one transaction and one revision);
  change related keys together with `setSettings([...])` so other devices never
  sync half of an edit. The save hook (`setSaveHook`) receives `[key, value]`
  entries, so tests collect saves with `entries => saves.push(...entries)`.
  Bump `CACHE_VERSION` in `src/app/server/catalogCache.ts` whenever the
  IndexedDB snapshot or `SERVER_KEYS` changes (`isValidCache` also requires
  every `SERVER_KEYS` key). Triggers on `filters`, `custom_categories`,
  `custom_category_types`, `custom_category_pinned_attrs`, and `settings` bump
  `settingsRev` and their table/row revisions on direct SQL edits/truncates;
  app transactions managing their own revision set
  `set_config('tlx.skip_settings_rev_trg', '1', true)`.
- Meta counters (`seq`, `settingsRev`, `closedRev`) must be bumped with
  `nextCounter()` in `src/server/store/db.ts` (atomic `UPDATE ... RETURNING`),
  never read-then-set.
- Client detail caches (`lotBrands`, `lotModels`, `lotDescriptions`,
  `lotQuantities`) distinguish unfetched from confirmed-missing (`null`): check
  `.has(id)` rather than `??` when overriding lot fields, and keep existing
  `Map` references when unchanged so `gridView`/`filterFacets` don't churn.
  Use `syncMetadataFromCatalog` for both IndexedDB hydration and live pulls.
- `Store` catalog/sequence mutations (`replaceAll`, `updateLots`, `patchLot`,
  `saveLotDetail`, `saveLotTypes`, `finishClose`, `reopenLot`) are serialized
  through `serializeCatalog()` in `src/server/store/db.ts`; route any new
  `lots` or `seq` writer through it (without nesting serialized calls).
- `Store` (`src/server/store.ts`) is a chain of layer classes in
  `src/server/store/` (`db` → `settings` → `items` → `lots` →
  `closed` → `details` → `brandManager` → `itemTypes` → `reviews` → `Store`); add methods to the layer
  owning their tables, keep shared members `protected`, and keep SQL builders
  and row mappers as module functions. Callers import only from `./store`.
  `keySql()` in `store/schema.ts` is the SQL brand/model normalisation
  (matching `brandModelKey`).
- `Lot` (the one definition, a plain interface in `src/shared/lot.ts`
  extending `RawLot`) has the site's strict field types for both app and
  server; don't add null fallbacks for its fields. Keep it a plain interface
  (lots travel as JSON and are compared with `dequal`), copying with spreads.
  Server tests build complete lots with `rawLot()` from `tests/raw-lot.mjs`.
- The `src/shared/monkeypatch.ts` prototype helpers are installed only by entry
  points (`src/web.tsx`, which dynamically imports `src/webMain.tsx` so
  code-split chunks never evaluate before globals are installed;
  `src/server/main.ts`, scripts), `tests/vite.mjs` and the Bun test preload in
  `bunfig.toml`; don't import it from other modules.
- `Duration` and `Instant` are globals (aliases of `Temporal.Duration` /
  `Temporal.Instant`, typed in `global.d.ts`) installed by
  `src/shared/globals.ts` at the same entry points as `monkeypatch`
  (plus the Bun preload and `tests/vite.mjs`); write `Duration.from(...)`, not
  `Temporal.Duration.from(...)`. A module that uses them at top level only works
  when loaded after that import.
- `Lot` is an ambient global type (aliased in `global.d.ts`), so don't import
  it; `plural` lives in `src/shared/format.ts` (`format.plural`).
- Global (no-import) TypeScript types live in `src/shared/global.d.ts`
  (included by both root `tsconfig.json` and `src/server/tsconfig.json`). Keep
  it as an ambient script file without `export {}` (which triggers oxlint
  `unicorn/require-module-specifiers`).
- Time: durations are `Temporal.Duration` constants and in-memory timestamps
  `Temporal.Instant`, with helpers in `src/shared/time.ts` (`ms()` for
  setTimeout/AbortSignal, `within(at, age)`, `sleep()`). Epoch ms numbers stay
  only at JSON/storage boundaries (store meta, API, synced settings) and in hot
  lot paths (`endsAtMs`, `clock()`). Call `clock()` with no argument for
  per-second ticks or pass the exported `EVERY_30_SECONDS` from `reactive.ts`;
  never build a Duration inline (clocks are
  keyed by Duration identity, and building one per render is wasteful). Tests that fake time mock
  `Temporal.Now.instant`, not `Date.now` (the web polyfill and Bun's native
  Temporal don't read `Date.now`).
- Custom categories (`KEYS.customCategories`) represent hierarchy via stable
  `id` and optional `parent` (a site category `value` or `"custom:<id>"`), with
  filter values `"custom:<id>"` via `customCategoryValue()` — not dash-separated
  name prefixes.
- The server uses PostgreSQL via Bun's built-in `SQL` (`src/server/store.ts`,
  default `postgres://localhost:5432/tlx`, override via `--db`, `TLX_DB`, or
  `DATABASE_URL`). PostgreSQL 19 (`postgresql-19.service`) runs on the Oracle
  Cloud Linux server (`opc@158.101.111.186`, databases `tlx` and `tlx_test`,
  role `opc`) and is exposed over Tailscale at `tlx.tail3c1108.ts.net:5432`
  (`100.82.45.1:5432` / `fd7a:115c:a1e0::f301:2df6`) with TLS (`sslmode=require`)
  and `scram-sha-256` auth (credentials in local `~/.pgpass`). Port 5432 is
  never bound or open on the public interface; localhost stays `trust` for
  `tlx.service` and SSH port forwarding (`ssh -L 5432:127.0.0.1:5432
  opc@158.101.111.186`). LLMs/agents cannot resolve Tailscale DNS
  (`tlx.tail3c1108.ts.net`), so always use SSH (`ssh opc@158.101.111.186 ...`
  or SSH port forwarding) rather than Tailscale. Back up and restore with
  `npm run db:backup` / `npm run db:restore` (`scripts/db.ts`, writes gitignored
  `*.dump` files in the repo root).
- `all_lots_view` joins `lots`, `lot_details` and `item_types`; filter with
  `WHERE is_open` for open lots. Its `INSTEAD OF UPDATE OR DELETE` trigger and
  view live in `src/server/views.ts`. `Store.open()` creates or replaces views
  without dropping them so dependent DBeaver views survive restarts. Changing
  an existing view column needs a manual `DROP VIEW` first.
- There is no migration code: `SCHEMA_STATEMENTS` in
  `src/server/store/schema.ts` is the whole schema, run (with the views) in one
  transaction by `Store.open()`. To change the schema, edit those statements
  and apply the same change to the live `tlx` database by hand with psql (after
  `npm run db:backup`) before restarting the server. The live DB also has the
  owner's own objects (e.g. `filter_words.category`, plperl helper functions);
  never drop them.
- DB-owned static lot fields (`title`, `description`, `brand`, `model`,
  `quantity`, `category`, `condition`, `location`, `estimated_retail_price`,
  `lot_number`, etc.) are never overwritten by later upstream site responses:
  `Store.replaceAll`, `Store.finishClose`, `Store.saveLotDetail`, `Catalog.pull`,
  the `/backend/v1/auctions/lots/...` proxy in `src/server/app.ts`, and client
  `loadDetail`/`LotModal`/`mergeCatalogLots` only take changing live/account
  fields (`current_price`, `bid_count`, `next_min_increment`, `ends_at`,
  `status`, `version`, `your_standing`, `is_watchlisted`, `has_bid`,
  `bid_history`) from the site and always serve the DB's versions of static
  fields. The proxy strips the site's `similar` recommendations; same-item
  listings and past results are computed separately.
- Server tests (`bun test ./tests/server/`) require a running Postgres with a
  `tlx_test` database (override via `TLX_TEST_DB`). Each test uses `testDb()`
  from `tests/server/pg.ts` for an isolated schema (`Store.open(url, { schema })`)
  that is dropped in `afterAll`. `tests/server/app.test.ts` deletes the shared
  `staticRoot` temp directory in `afterAll`, so static page route tests belong
  in `app.test.ts`, not other server test files.
- Open and closed lots share the `lots` table, distinguished by `is_open`
  (enforced by `lots_open_state_check`: open rows have `seq IS NOT NULL`,
  `final IS NULL`, `sold IS NULL`; closed rows have `final` and `sold` set).
  `ends_at` holds the site's ISO text and `ends_at_ms` holds epoch ms.
  A final-price fetch can outlive a pull that reopens the lot; check open
  state inside the serialized write before finalizing it.
- `lot_details.lot_id` references `lots.id` with `ON DELETE CASCADE`. Fetch
  details after catalog commit, seed parent lots first in tests, and reopen
  falsely closed lots in place so corrected fields and details survive.
  `untypedItems()` only returns open lots with `lot_details` saved, and
  `Labeller.labelAll()` holds partial batches (`< BATCH`) for `BATCH_WINDOW`
  (15m) unless `{ flush: true }` is passed; `BrandRater` (`src/server/brandrater.ts`),
  `AttrExtractor` (`src/server/attrextractor.ts`, prose & missing pinned attrs into
  `manual_attrs`), and `SmartHomeTagger` (`src/server/smarthome.ts`, keyword-filtered
  smart-home rubric into `manual_attrs`, keeping `Matter=Unknown` lot-specific) use
  the same 15m batching and shared `LlmClient` (`src/server/llm.ts`). `TypeCategorizer`
  (`src/server/typecategorizer.ts`) runs via `Labeller.onNewTypes` only on brand-new
  `item_type`s not previously in `item_types` or `custom_category_types`.
- Item review scores (`item_reviews` table, `ReviewFetcher` in
  `src/server/reviews.ts`, configured via `--serper-key` / `SERPER_API_KEY`)
  query Serper.dev `/search` for items with a non-generic model number
  (brandless items use `brand = ''` + title keywords), accept only allowlisted
  major retailers and tool/industrial distributors (excluding brand-owned sites
  and Amazon), and run only on demand when opening lot details or in the
  background for watchlisted/bid-on open lots. Misses are cached as
  `rating IS NULL` (preserving any matching `amazon.com/dp/<ASIN>` URL as a
  browser-assisted fallback for `web/public/tlx-amazon-reviews.user.js` +
  `PUT /api/reviews`).
- `filters.lot_id` references `lots(id)` with `ON DELETE CASCADE` and only
  applies to open lots (`replaceAll` deletes closing lots from `filters` and
  bumps `filtersRev`). Clients sync their whole `filters` list, which may still
  name closed lots, so `writeFilters` only inserts `lot_id` rows where
  `lots.is_open`; tests that add `lotId` filters must create those lots first.
  `all_lots_view.is_hidden` reflects pure `lot_id` rows in `filters`.
- `lots.final` (on closed rows where `NOT is_open`): 0 pending, 1 final, -1
  gone from the site, 2 dubious sold price (`dubiousPrice()` in `history.ts`)
  re-fetched a day after the end, because the site sometimes briefly charges a
  max bid and corrects it later; 2 counts as unconfirmed everywhere
  (`final === 1` checks, view status `pending`). The site's lot detail keeps
  the voided bids in `bid_history` after it corrects `current_price`.
- `Bun.SQL` Postgres gotchas: `BIGINT` columns are returned as JS strings (cast
  with `Number(...)`), unquoted `SELECT` aliases are lowercased (double-quote
  camelCase aliases), every query inside `sql.begin(async tx => ...)` must
  use `tx` rather than `this.sql` to avoid deadlocks when `max: 1`, and passing
  a `JSON.stringify(...)` string to a `JSONB` parameter (`$N` or `$N::jsonb`)
  double-encodes it as a JSONB string — cast `$N::text::jsonb` instead.

- The `item-type` skill (`.agents/skills/item-type/`) suggests a better item
  type for a pasted lot; it reads the naming rules from `PROMPT` in
  `src/server/itemtypes.ts`, so keep rule changes there. The `manual-attrs`
  skill (`.agents/skills/manual-attrs/`) extracts description attributes missing
  from `extractDescriptionAttrs` into `manual_attrs` on the live remote DB.
  The `rate-brands` skill (`.agents/skills/rate-brands/`) rates unrated brands
  (1–5) and saves notes in the live `brands` table (defaulting to bid/watchlisted
  unrated brands). The `smart-home-attrs` skill
  (`.agents/skills/smart-home-attrs/`) scans live open lots for smart home
  devices and populates `Smart Home Enabled`, `Smart Home Ecosystem`, `Matter`,
  `Local Control` (`Yes`/`No`), and `Local Control Method` (one row per method)
  in `manual_attrs`. Quick DB lookups: always use SSH via
  `ssh opc@158.101.111.186 "psql tlx ..."` (Tailscale DNS
  `tlx.tail3c1108.ts.net` won't resolve here; `lots.lot_number`, brand / model /
  description in `lot_details`, types in `item_types` keyed by either normalized
  `(brand, model)` or `title`, mutually exclusive).

Copilot memory can't be saved for this repository. When you learn something
durable about it (a convention, a tool, or a correction from the user), record
it in this file instead.
