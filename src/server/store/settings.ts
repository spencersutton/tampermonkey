// Synced settings: most live as JSON in `settings`, but some are kept in
// tables of their own (filter words and types, hidden lots and categories,
// custom categories), each with its revision in meta.
import { type CustomCategory, type HiddenLot, KEYS } from '../../shared/keys';
import { applySettingPatch, type SettingPatch } from '../../shared/settingPatch';
import { isRecord } from '../json';
import { batches, type Param, type Queryable, toInt, valuePlaceholders } from './db';
import { SessionStore } from './sessions';

/** The strings in a setting value that should be a string array. */
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** The distinct non-empty values. */
const distinct = (values: string[]): string[] => [...new Set(values.filter(Boolean))];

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

export class SettingsStore extends SessionStore {
  /** Every value of a one-column setting table, sorted. */
  private async readColumn(table: string, column: string, q: Queryable): Promise<string[]> {
    return (
      await this.all<{ value: string }>(
        `SELECT ${column} AS value FROM ${table} ORDER BY ${column}`,
        [],
        q,
      )
    ).map(r => r.value);
  }

  /**
   * Make a one-column setting table hold exactly `values` (distinct), leaving rows that stay
   * untouched.
   */
  private async writeColumn(
    table: string,
    column: string,
    values: string[],
    q: Queryable,
  ): Promise<void> {
    if (!values.length) {
      await this.run(`DELETE FROM ${table}`, [], q);
      return;
    }
    await this.run(`DELETE FROM ${table} WHERE NOT (${column} = ANY($1::text[]))`, [values], q);
    for (const batch of batches(values)) {
      await this.run(
        `INSERT INTO ${table} (${column}) VALUES ${valuePlaceholders(batch.length, 1)} ON CONFLICT DO NOTHING`,
        batch,
        q,
      );
    }
  }

  /** All regex title filter patterns, sorted. */
  async filterWords(q: Queryable = this.sql): Promise<string[]> {
    return this.readColumn('filter_words', 'word', q);
  }

  /** All globally filtered item types, sorted. */
  async filterTypes(q: Queryable = this.sql): Promise<string[]> {
    return this.readColumn('filter_types', 'type', q);
  }

  /** All hidden category values, sorted. */
  async hiddenCategories(q: Queryable = this.sql): Promise<string[]> {
    return this.readColumn('hidden_categories', 'category', q);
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
       JOIN lots l ON l.id = u.id AND l.is_open
       FOR KEY SHARE OF l
       ON CONFLICT (lot_id) DO UPDATE SET ts = EXCLUDED.ts`,
      [ids, entries.map(([, h]) => h.ts)],
      q,
    );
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
    for (const batch of batches(categories)) {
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
    for (const batch of batches(typePairs)) {
      await this.run(
        `INSERT INTO custom_category_types (category_id, type) VALUES ${valuePlaceholders(batch.length, 2)} ON CONFLICT DO NOTHING`,
        batch.flat(),
        q,
      );
    }
    for (const batch of batches(attrPairs)) {
      await this.run(
        `INSERT INTO custom_category_pinned_attrs (category_id, attr) VALUES ${valuePlaceholders(batch.length, 2)} ON CONFLICT DO NOTHING`,
        batch.flat(),
        q,
      );
    }
  }

  /** Settings kept in tables of their own, each with the meta key of its revision. */
  private tableSettings(): Readonly<
    Record<
      string,
      {
        rev: string;
        read: (q: Queryable) => Promise<unknown>;
        write: (value: unknown, q: Queryable) => Promise<void>;
      }
    >
  > {
    return {
      [KEYS.words]: {
        rev: 'filterWordsRev',
        read: q => this.filterWords(q),
        write: (v, q) =>
          this.writeColumn('filter_words', 'word', distinct(strings(v).map(s => s.trim())), q),
      },
      [KEYS.filterTypes]: {
        rev: 'filterTypesRev',
        read: q => this.filterTypes(q),
        write: (v, q) =>
          this.writeColumn(
            'filter_types',
            'type',
            distinct(strings(v).map(s => s.trim().toLowerCase())),
            q,
          ),
      },
      [KEYS.hidden]: {
        rev: 'hiddenLotsRev',
        read: q => this.hiddenLots(q),
        write: (v, q) => this.writeHiddenLots(parseHiddenLots(v), q),
      },
      [KEYS.hiddenCategories]: {
        rev: 'hiddenCategoriesRev',
        read: q => this.hiddenCategories(q),
        write: (v, q) =>
          this.writeColumn(
            'hidden_categories',
            'category',
            distinct(strings(v).map(s => s.trim())),
            q,
          ),
      },
      [KEYS.customCategories]: {
        rev: 'customCategoriesRev',
        read: q => this.customCategories(q),
        write: (v, q) => this.writeCustomCategories(parseCustomCategories(v), q),
      },
    };
  }

  /** A table-backed setting's revision, or null if it was never saved. */
  private async tableRev(metaKey: string, q: Queryable = this.sql): Promise<number | null> {
    const v = await this.getMeta(metaKey, q);
    return typeof v === 'number' ? Math.trunc(v) : null;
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
    for (const [key, table] of Object.entries(this.tableSettings())) {
      const keyRev = await this.tableRev(table.rev);
      if (keyRev !== null && keyRev > from) {
        values[key] = await table.read(this.sql);
      }
    }
    return { rev, values };
  }

  /** A setting's saved value (undefined if it was never saved). */
  async setting(key: string, q: Queryable = this.sql): Promise<unknown> {
    const table = this.tableSettings()[key];
    if (table) {
      return (await this.tableRev(table.rev, q)) === null ? undefined : table.read(q);
    }
    const row = await this.get<{ value: string }>(
      'SELECT value FROM settings WHERE key = $1',
      [key],
      q,
    );
    return row ? JSON.parse(row.value) : undefined;
  }

  /** Replace a setting's whole value and return the new settings revision. */
  async putSetting(key: string, value: unknown): Promise<number> {
    return this.serializeSettings(() =>
      this.tx(async tx => {
        const rev = await this.nextCounter('settingsRev', tx);
        await this.writeSetting(key, value, rev, tx);
        return rev;
      }),
    );
  }

  /**
   * Apply a change to a setting's current value (see src/shared/settingPatch.ts), after `check`
   * accepts the result. Returns the new settings revision and the value as saved.
   */
  async patchSetting(
    key: string,
    patch: SettingPatch,
    check: (value: unknown) => void = () => {},
  ): Promise<{ rev: number; value: unknown }> {
    const { rev, values } = await this.patchSettings([[key, patch]], (_, value) => check(value));
    return { rev, value: values[key] };
  }

  /**
   * Apply changes to several settings in one transaction under a single new revision, so another
   * device syncs all of them or none. `check` sees each merged value and may throw to reject the
   * whole batch. Returns the revision and the values as saved.
   */
  async patchSettings(
    patches: readonly (readonly [string, SettingPatch])[],
    check: (key: string, value: unknown) => void = () => {},
  ): Promise<{ rev: number; values: Record<string, unknown> }> {
    return this.serializeSettings(() =>
      this.tx(async tx => {
        const merged = new Map<string, unknown>();
        for (const [key, patch] of patches) {
          const base = merged.has(key) ? merged.get(key) : await this.setting(key, tx);
          const value = applySettingPatch(key, base, patch);
          check(key, value);
          merged.set(key, value);
        }
        const rev = await this.nextCounter('settingsRev', tx);
        const values: Record<string, unknown> = {};
        for (const [key, value] of merged) {
          await this.writeSetting(key, value, rev, tx);
          values[key] = await this.setting(key, tx);
        }
        return { rev, values };
      }),
    );
  }

  private async writeSetting(key: string, value: unknown, rev: number, q: Queryable) {
    const table = this.tableSettings()[key];
    if (table) {
      await table.write(value, q);
      await this.setMeta(table.rev, rev, q);
    } else {
      await this.run(
        `INSERT INTO settings (key, value, rev) VALUES ($1, $2, $3)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, rev = EXCLUDED.rev`,
        [key, JSON.stringify(value), rev],
        q,
      );
    }
  }
}
