// The base of the Store: query helpers, the meta table (catalog meta and
// counters), and the queues that serialize writers.
import type { SQL } from 'bun';

import { isRecord } from '../json';

export type Queryable = Pick<SQL, 'unsafe'>;
export type Param = string | number | boolean | null | number[] | string[];

const BATCH_SIZE = 500;

/** Bun.SQL returns BIGINT values as strings; convert back to JS number. */
export const toInt = (v: string | number): number => Number(v);
export const toOptInt = (v: string | number | null): number | null =>
  v === null ? null : Number(v);

/** Build multi-row VALUES placeholders: `($1, $2), ($3, $4)` for `rows` rows of `cols` columns. */
export function valuePlaceholders(rows: number, cols: number): string {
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

/** `items` in slices small enough for one multi-row statement each. */
export function* batches<T>(items: readonly T[]): Generator<T[]> {
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    yield items.slice(i, i + BATCH_SIZE);
  }
}

export interface CatalogMeta {
  fetchedAt: number | null; // when the last complete pull finished (epoch ms)
  pullStartedAt: number | null; // when the last pull (successful or not) started – rate limit anchor
  count: number; // lot count the API reported in the last complete pull
  authed: boolean; // whether that pull carried account data
}

const num = (v: unknown) => (typeof v === 'number' ? v : null);

function catalogMeta(v: unknown): CatalogMeta {
  const field = (key: keyof CatalogMeta): unknown => (isRecord(v) ? v[key] : undefined);
  return {
    fetchedAt: num(field('fetchedAt')),
    pullStartedAt: num(field('pullStartedAt')),
    count: Math.trunc(num(field('count')) ?? 0),
    authed: field('authed') === true,
  };
}

export class Db {
  readonly sql: SQL;
  protected readonly scratchSchema: string;
  private catalogQueue: Promise<unknown> = Promise.resolve();
  private settingsQueue: Promise<unknown> = Promise.resolve();

  protected constructor(sql: SQL, scratchSchema = 'scratch') {
    this.sql = sql;
    this.scratchSchema = scratchSchema;
  }

  /**
   * Serialize catalog/sequence mutations so concurrent writers never collide on `seq` or overwrite
   * fresher lots.
   */
  protected serializeCatalog<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.catalogQueue.then(fn, fn);
    this.catalogQueue = run.catch(() => {});
    return run;
  }

  /** Serialize setting writes, so a patch's read-modify-write never interleaves with another. */
  protected serializeSettings<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.settingsQueue.then(fn, fn);
    this.settingsQueue = run.catch(() => {});
    return run;
  }

  async close(): Promise<void> {
    await this.sql.close();
  }

  protected async tx<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
    return this.sql.begin(tx => fn(tx));
  }

  protected async all<R>(sql: string, params: Param[] = [], q: Queryable = this.sql): Promise<R[]> {
    const rows: unknown = await q.unsafe(sql, params);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- caller supplies the expected row shape
    return rows as R[];
  }

  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the row type the caller expects
  protected async get<R>(
    sql: string,
    params: Param[] = [],
    q: Queryable = this.sql,
  ): Promise<R | null> {
    const rows = await this.all<R>(sql, params, q);
    return rows[0] ?? null;
  }

  protected async run(sql: string, params: Param[] = [], q: Queryable = this.sql): Promise<number> {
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

  async getMetaMany(
    keys: readonly string[],
    q: Queryable = this.sql,
  ): Promise<Map<string, unknown>> {
    if (!keys.length) {
      return new Map();
    }
    const rows = await this.all<{ key: string; value: string }>(
      'SELECT key, value FROM meta WHERE key = ANY($1::text[])',
      [[...keys]],
      q,
    );
    return new Map(rows.map(r => [r.key, JSON.parse(r.value)]));
  }

  async setMeta(key: string, value: unknown, q: Queryable = this.sql): Promise<void> {
    await this.run(
      'INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
      [key, JSON.stringify(value ?? null)],
      q,
    );
  }

  protected async int(key: string, q: Queryable = this.sql): Promise<number> {
    const v = await this.getMeta(key, q);
    return typeof v === 'number' ? Math.trunc(v) : 0;
  }

  /**
   * Add one to a meta counter and return the new value. Atomic, so concurrent writers (including
   * the view triggers) never hand out the same number, and they commit in counter order.
   */
  protected async nextCounter(
    key: 'seq' | 'settingsRev' | 'closedRev',
    q: Queryable = this.sql,
  ): Promise<number> {
    const row = await this.get<{ value: string }>(
      `INSERT INTO meta (key, value) VALUES ($1, '1')
       ON CONFLICT (key) DO UPDATE
       SET value = (CASE WHEN meta.value ~ '^[0-9]+$' THEN meta.value::bigint ELSE 0 END + 1)::text
       RETURNING value`,
      [key],
      q,
    );
    return Number(row!.value);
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

  async typesRev(): Promise<number> {
    return this.int('typesRev');
  }
}
