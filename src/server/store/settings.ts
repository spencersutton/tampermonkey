// Synced settings: most live as JSON in `settings`, but some are kept in
// tables of their own (unified filters, custom categories), each with its
// revision in meta.
import { type FilterRule, isValidFilterRule, normalizeFilterRule } from '../../shared/filters';
import { type CustomCategory, KEYS } from '../../shared/keys';
import { applySettingPatch, type SettingPatch } from '../../shared/settingPatch';
import { isRecord } from '../json';
import { batches, type Param, type Queryable, toInt, valuePlaceholders } from './db';
import { SessionStore } from './sessions';

function parseFilters(value: unknown): FilterRule[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const byId = new Map<string, FilterRule>();
  for (const item of value) {
    if (!isValidFilterRule(item)) {
      continue;
    }
    const clean = normalizeFilterRule(item);
    byId.set(clean.id, clean);
  }
  return [...byId.values()];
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
  /** All unified filter rules, ordered by creation time then id. */
  async filters(q: Queryable = this.sql): Promise<FilterRule[]> {
    const rows = await this.all<{
      id: string;
      title: string | null;
      description: string | null;
      brand: string | null;
      model: string | null;
      item_type: string | null;
      condition: string | null;
      category: string | null;
      location: string | null;
      lot_id: string | number | null;
      created_at: string | number | null;
    }>(
      `SELECT id, title, description, brand, model, item_type, condition, category, location, lot_id, created_at
       FROM filters
       ORDER BY COALESCE(created_at, 0), id`,
      [],
      q,
    );
    return rows.map(r => {
      const rule: FilterRule = { id: r.id };
      if (r.title !== null) {
        rule.title = r.title;
      }
      if (r.description !== null) {
        rule.description = r.description;
      }
      if (r.brand !== null) {
        rule.brand = r.brand;
      }
      if (r.model !== null) {
        rule.model = r.model;
      }
      if (r.item_type !== null) {
        rule.itemType = r.item_type;
      }
      if (r.condition !== null) {
        rule.condition = r.condition;
      }
      if (r.category !== null) {
        rule.category = r.category;
      }
      if (r.location !== null) {
        rule.location = r.location;
      }
      if (r.lot_id !== null) {
        rule.lotId = toInt(r.lot_id);
      }
      if (r.created_at !== null) {
        rule.createdAt = toInt(r.created_at);
      }
      return rule;
    });
  }

  private async writeFilters(rules: readonly FilterRule[], q: Queryable): Promise<void> {
    if (!rules.length) {
      await this.run('DELETE FROM filters', [], q);
      return;
    }
    const ids = rules.map(r => r.id);
    await this.run('DELETE FROM filters WHERE NOT (id = ANY($1::text[]))', [ids], q);
    const general = rules.filter(r => r.lotId === undefined);
    const byLot = rules.filter(r => r.lotId !== undefined);
    const upsertSet =
      'title = EXCLUDED.title, description = EXCLUDED.description, brand = EXCLUDED.brand, ' +
      'model = EXCLUDED.model, item_type = EXCLUDED.item_type, condition = EXCLUDED.condition, ' +
      'category = EXCLUDED.category, location = EXCLUDED.location, lot_id = EXCLUDED.lot_id, ' +
      'created_at = EXCLUDED.created_at';
    const upsertWhere =
      'filters.title IS DISTINCT FROM EXCLUDED.title OR ' +
      'filters.description IS DISTINCT FROM EXCLUDED.description OR ' +
      'filters.brand IS DISTINCT FROM EXCLUDED.brand OR ' +
      'filters.model IS DISTINCT FROM EXCLUDED.model OR ' +
      'filters.item_type IS DISTINCT FROM EXCLUDED.item_type OR ' +
      'filters.condition IS DISTINCT FROM EXCLUDED.condition OR ' +
      'filters.category IS DISTINCT FROM EXCLUDED.category OR ' +
      'filters.location IS DISTINCT FROM EXCLUDED.location OR ' +
      'filters.lot_id IS DISTINCT FROM EXCLUDED.lot_id OR ' +
      'filters.created_at IS DISTINCT FROM EXCLUDED.created_at';
    for (const batch of batches(general)) {
      const params: Param[] = [];
      for (const r of batch) {
        params.push(
          r.id,
          r.title ?? null,
          r.description ?? null,
          r.brand ?? null,
          r.model ?? null,
          r.itemType ?? null,
          r.condition ?? null,
          r.category ?? null,
          r.location ?? null,
          null,
          r.createdAt ?? null,
        );
      }
      await this.run(
        `INSERT INTO filters (id, title, description, brand, model, item_type, condition, category, location, lot_id, created_at)
         VALUES ${valuePlaceholders(batch.length, 11)}
         ON CONFLICT (id) DO UPDATE SET ${upsertSet} WHERE ${upsertWhere}`,
        params,
        q,
      );
    }
    for (const batch of batches(byLot)) {
      const params: Param[] = [];
      for (const r of batch) {
        params.push(
          r.id,
          r.title ?? null,
          r.description ?? null,
          r.brand ?? null,
          r.model ?? null,
          r.itemType ?? null,
          r.condition ?? null,
          r.category ?? null,
          r.location ?? null,
          r.lotId!,
          r.createdAt ?? null,
        );
      }
      // Clients may still sync lotId rules for lots that have since closed; only
      // write ones referencing currently open lots (FOR KEY SHARE avoids FK races).
      await this.run(
        `INSERT INTO filters (id, title, description, brand, model, item_type, condition, category, location, lot_id, created_at)
         SELECT u.id, u.title, u.description, u.brand, u.model, u.item_type, u.condition, u.category, u.location, u.lot_id::bigint, u.created_at::bigint
         FROM (VALUES ${valuePlaceholders(batch.length, 11)})
           AS u(id, title, description, brand, model, item_type, condition, category, location, lot_id, created_at)
         JOIN lots l ON l.id = u.lot_id::bigint AND l.is_open
         FOR KEY SHARE OF l
         ON CONFLICT (id) DO UPDATE SET ${upsertSet} WHERE ${upsertWhere}`,
        params,
        q,
      );
    }
  }

  /** All site categories as `value -> label`. */
  async siteCategories(q: Queryable = this.sql): Promise<Map<string, string>> {
    const rows = await this.all<{ value: string; label: string | null }>(
      'SELECT value, label FROM categories ORDER BY value',
      [],
      q,
    );
    return new Map(rows.map(r => [r.value, r.label ?? r.value]));
  }

  /**
   * Assign item types to existing custom categories, skipping unknown categories and duplicates.
   * Bumps `settingsRev` and `customCategoriesRev` when at least one new mapping is inserted.
   */
  async assignCustomCategoryTypes(
    assignments: readonly (readonly [string, string])[],
  ): Promise<number> {
    const deduped = new Map<string, [string, string]>();
    for (const [rawCatId, rawType] of assignments) {
      const catId = rawCatId.trim();
      const type = rawType.trim().toLowerCase();
      if (catId && type) {
        deduped.set(`${catId}\n${type}`, [catId, type]);
      }
    }
    if (!deduped.size) {
      return 0;
    }
    const pairs = [...deduped.values()];
    return this.serializeSettings(() =>
      this.tx(async tx => {
        await this.run("SELECT set_config('tlx.skip_settings_rev_trg', '1', true)", [], tx);
        let inserted = 0;
        for (const batch of batches(pairs)) {
          const rows = await this.all<{ category_id: string }>(
            `INSERT INTO custom_category_types (category_id, type)
             SELECT u.category_id, u.type
             FROM (VALUES ${valuePlaceholders(batch.length, 2)}) AS u(category_id, type)
             JOIN custom_categories c ON c.id = u.category_id
             ON CONFLICT DO NOTHING
             RETURNING category_id`,
            batch.flat(),
            tx,
          );
          inserted += rows.length;
        }
        if (inserted > 0) {
          const rev = await this.nextCounter('settingsRev', tx);
          await this.setMeta('customCategoriesRev', rev, tx);
        }
        return inserted;
      }),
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
    const [typeRows, attrRows] = await Promise.all([
      this.all<{ category_id: string; type: string }>(
        'SELECT category_id, type FROM custom_category_types ORDER BY category_id, type',
        [],
        q,
      ),
      this.all<{ category_id: string; attr: string }>(
        'SELECT category_id, attr FROM custom_category_pinned_attrs ORDER BY category_id, attr',
        [],
        q,
      ),
    ]);
    const typesByCat = new Map<string, string[]>();
    for (const r of typeRows) {
      typesByCat.getOrInsertComputed(r.category_id, () => []).push(r.type);
    }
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
      [KEYS.filters]: {
        rev: 'filtersRev',
        read: q => this.filters(q),
        write: (v, q) => this.writeFilters(parseFilters(v), q),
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
    const tables = Object.entries(this.tableSettings());
    const meta = await this.getMetaMany(['settingsRev', ...tables.map(([, t]) => t.rev)]);
    const rawRev = meta.get('settingsRev');
    const rev = typeof rawRev === 'number' ? Math.trunc(rawRev) : 0;
    const from = since > rev ? 0 : since;
    const changedTables = tables.filter(([, table]) => {
      const keyRev = meta.get(table.rev);
      return typeof keyRev === 'number' && Math.trunc(keyRev) > from;
    });
    const [rows, ...tableValues] = await Promise.all([
      this.all<{ key: string; value: string }>('SELECT key, value FROM settings WHERE rev > $1', [
        from,
      ]),
      ...changedTables.map(([, table]) => table.read(this.sql)),
    ]);
    const values: Record<string, unknown> = Object.fromEntries(
      rows.map(r => [r.key, JSON.parse(r.value)]),
    );
    for (const [index, [key]] of changedTables.entries()) {
      values[key] = tableValues[index];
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
    return (await this.patchSettings([[key, { value }]])).rev;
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
        await this.run("SELECT set_config('tlx.skip_settings_rev_trg', '1', true)", [], tx);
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
