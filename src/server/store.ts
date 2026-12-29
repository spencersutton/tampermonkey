// PostgreSQL storage (via Bun.SQL): the catalog, catalog meta, synced
// settings, the site login cookies, sessions of this app's own password login,
// item types, every lot that has left the catalog with its final price, and
// the last detail fetched for each lot (description, quantity, brand/model),
// kept after the lot closes.
//
// A lot is a row of `lots` (open when `is_open = TRUE`, closed when `FALSE`)
// with its site category, condition and location in lookup tables, its images
// in `lot_images`, its item type joined from `item_types` (by brand/model when
// known, or by title when identity is missing), and its most recent past closes
// in `lot_past_closes`, pointing at closed rows of `lots`. The store hands lots
// out, and takes them in, as one object each, in the shape the app gets them
// (ServerLot in src/app/server/api.ts).
//
// Every full pull that changes anything gets a new sequence number, and each
// lot row records the sequence of its last change, so a client that has seen
// sequence N only needs the rows with seq > N (plus the current id list, to
// drop lots that are gone). Changes are found by comparing lots as a whole, so
// a lot read back must equal the one stored: optional fields are left out, not
// set to undefined.
//
// The Store is built up in layers under ./store/, each adding one area to the
// one before: db (query helpers, meta, write queues) → sessions → settings →
// items (item identity and type annotation) → lots (the open catalog) →
// closed → details → brandManager → itemTypes (item types and manual attributes) →
// reviews → Store.
import { SQL } from 'bun';

import { ReviewStore } from './store/reviews';
import { SCHEMA_STATEMENTS, wonLostTableSql } from './store/schema';
import { CREATE_VIEWS_SQL } from './views';

export type { CatalogMeta } from './store/db';
export type { ClosedBrowseQuery, ClosedLot } from './store/closed';
export type { Detail } from './store/details';
export type { Item } from './store/items';
export type { ManualAttrInput, ManualAttrResult } from './store/itemTypes';
export type { CatalogChanges, LotPatch } from './store/lots';
export type { PendingReviewItem } from './store/reviews';

export const DEFAULT_DB_URL = 'postgres://localhost:5432/tlx';
export { BrandInputError, parseBrandEdit } from './store/brandManager';

const SCHEMA_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface StoreOptions {
  /** Isolate tables in a dedicated Postgres schema (used by tests). */
  schema?: string;
}

export class Store extends ReviewStore {
  private truncateSql: string | null = null;

  private constructor(sql: SQL, scratchSchema = 'scratch') {
    super(sql, scratchSchema);
  }

  /** Clear all rows in an isolated test schema and reset in-memory caches. */
  async resetForTest(): Promise<void> {
    if (this.scratchSchema === 'scratch') {
      throw new Error('resetForTest() may only be called on an isolated test schema');
    }
    if (this.truncateSql === null) {
      const tables = await this.all<{ tablename: string }>(
        'SELECT tablename FROM pg_tables WHERE schemaname = $1',
        [this.scratchSchema],
      );
      this.truncateSql = tables.length
        ? `TRUNCATE TABLE ${tables.map(t => `"${t.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`
        : '';
    }
    if (this.truncateSql) {
      const truncateSql = this.truncateSql;
      await this.tx(async tx => {
        await this.run("SELECT set_config('tlx.skip_settings_rev_trg', '1', true)", [], tx);
        await tx.unsafe(truncateSql);
      });
    }
    this.resetCaches();
  }

  /**
   * Connect to PostgreSQL and create any missing tables, indexes and views, all in one transaction.
   * There are no migrations: change the live database's schema by hand (see AGENTS.md).
   */
  static async open(url = DEFAULT_DB_URL, options: StoreOptions = {}): Promise<Store> {
    const schema = options.schema;
    if (schema !== undefined && !SCHEMA_IDENT.test(schema)) {
      throw new Error(`Invalid Postgres schema name: ${schema}`);
    }
    const sql = schema ? new SQL({ url, max: 1 }) : new SQL(url);
    const store = new Store(sql, schema ?? 'scratch');
    try {
      if (schema) {
        await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
        await sql.unsafe(`SET search_path TO "${schema}"`);
      } else {
        await sql.unsafe('CREATE SCHEMA IF NOT EXISTS scratch');
      }
      await store.tx(async tx => {
        for (const stmt of [...SCHEMA_STATEMENTS, ...CREATE_VIEWS_SQL]) {
          await store.run(stmt, [], tx);
        }
        await store.run(wonLostTableSql(store.scratchSchema), [], tx);
      });
      return store;
    } catch (e) {
      await sql.close();
      throw e;
    }
  }
}
