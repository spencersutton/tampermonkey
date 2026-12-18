import {
  brandPageSize,
  type BrandDirectory,
  type BrandEdit,
  type BrandLot,
  patternFields,
} from '../../shared/brands';
import type { Queryable } from './db';
import { DetailStore } from './details';

export class BrandInputError extends Error {}

export function parseBrandEdit(body: Record<string, unknown>): BrandEdit {
  const text = (key: string, required = false) => {
    const value = body[key];
    if (value == null && !required) {
      return '';
    }
    if (
      typeof value !== 'string' ||
      value.includes('\0') ||
      value.length > (key === 'notes' ? 4000 : 500) ||
      (required && !value.trim())
    ) {
      throw new BrandInputError(`Invalid ${key}`);
    }
    return value.trim();
  };
  const validId = (value: unknown, key: string) => {
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 1 ||
      value > 2147483647
    ) {
      throw new BrandInputError(`Invalid ${key}`);
    }
    return value;
  };
  const id = (key: string) => validId(body[key], key);
  const action = body['action'];
  if (action === 'rename') {
    return { action, target: id('target'), name: text('name', true) };
  }
  if (action === 'create') {
    return { action, name: text('name', true), qualifier: text('qualifier') || null };
  }
  if (action === 'rate') {
    const rating = body['rating'] === null ? null : id('rating');
    if (rating !== null && rating > 5) {
      throw new BrandInputError('Rating must be 1–5 or N/A');
    }
    return { action, target: id('target'), rating, notes: text('notes') || null };
  }
  const source = text('source', true);
  if (action === 'removeRule') {
    return { action, source, id: id('id') };
  }
  if (action === 'rule') {
    const patterns = {
      title: text('title') || null,
      model: text('model') || null,
      category: text('category') || null,
      itemType: text('itemType') || null,
    };
    if (!patternFields.some(key => patterns[key])) {
      throw new BrandInputError('Enter at least one pattern.');
    }
    return { action, source, target: id('target'), ...patterns };
  }
  const target = body['target'] === null ? null : id('target');
  if (action === 'alias') {
    return { action, source, target };
  }
  if (action === 'pin') {
    const raw = body['lotIds'];
    if (!Array.isArray(raw) || !raw.length) {
      throw new BrandInputError('Invalid lotIds');
    }
    const lotIds = Array.from(new Set(raw.map(item => validId(item, 'lotIds'))));
    return { action, source, target, lotIds };
  }
  if (action === 'pinUnresolved') {
    return { action, source, target: id('target') };
  }
  throw new BrandInputError('Unknown brand action');
}

export class BrandManager extends DetailStore {
  private async renameBrand(target: number, name: string, tx: Queryable): Promise<void> {
    const previous = await this.get<{ name: string; changed: boolean }>(
      `SELECT name, brand_key(name) <> brand_key($2) AS changed FROM brands
       WHERE id = $1 AND qualifier IS NULL FOR UPDATE`,
      [target, name],
      tx,
    );
    if (!previous) {
      throw new BrandInputError('Choose an unqualified brand to rename.');
    }
    const keys = [previous.name, name];
    if (
      await this.get(
        `SELECT FROM brands WHERE id <> $3 AND (brand_key(display_name) = brand_key($2)
        OR brand_key(name) IN (brand_key($1),brand_key($2)))
      UNION ALL SELECT FROM brand_aliases WHERE brand_key(alias) IN (brand_key($1),brand_key($2))
      UNION ALL SELECT FROM brand_rules WHERE brand_key(alias) IN (brand_key($1),brand_key($2))`,
        [...keys, target],
        tx,
      )
    ) {
      throw new BrandInputError(
        'Name already in use or ambiguous. Map the spelling or use a matching rule instead.',
      );
    }
    await this.run('UPDATE brands SET name = $2 WHERE id = $1', [target, name], tx);
    if (previous.changed) {
      await this.run(
        'INSERT INTO brand_aliases (alias,brand_id) VALUES ($1,$2)',
        [previous.name, target],
        tx,
      );
      await this.run(
        'UPDATE item_types SET brand = brand_key($2) WHERE brand = brand_key($1)',
        keys,
        tx,
      );
      await this.run(
        'UPDATE manual_attrs SET brand = $2 WHERE brand_key(brand) = brand_key($1)',
        keys,
        tx,
      );
    }
    await this.run(
      `UPDATE lots SET seq = $2 FROM lot_details d WHERE lots.id = d.lot_id AND lots.is_open AND d.brand_id = $1`,
      [target, await this.nextCounter('seq', tx)],
      tx,
    );
    await this.bumpClosedRev(tx);
  }

  async brandDirectory(): Promise<BrandDirectory> {
    const brands = await this.all<BrandDirectory['brands'][number]>(
      `SELECT id::int, name, display_name AS display, rating, notes FROM brands ORDER BY display_name`,
    );
    const sources = await this.all<
      BrandDirectory['sources'][number]
    >(`SELECT min(d.brand) AS source, count(*)::int AS total,
      count(*) FILTER (WHERE l.is_open)::int AS open, count(*) FILTER (WHERE d.brand_id IS NULL)::int AS unresolved,
      count(*) FILTER (WHERE d.brand_manual)::int AS pinned,
      array_remove(array_agg(DISTINCT d.brand_id::int), NULL) AS targets
      FROM lot_details d JOIN lots l ON l.id = d.lot_id
      WHERE brand_key(d.brand) NOT IN ('', 'na', 'n/a', 'unknown', 'mixed')
      GROUP BY brand_key(d.brand) ORDER BY open DESC, total DESC, source`);
    const aliases = await this.all<BrandDirectory['aliases'][number]>(
      'SELECT alias AS source, brand_id::int AS target FROM brand_aliases',
    );
    const rules = await this.all<
      BrandDirectory['rules'][number]
    >(`SELECT id::int, alias AS source, brand_id::int AS target,
      title_pattern AS title, model_pattern AS model, category_pattern AS category, item_type_pattern AS "itemType" FROM brand_rules ORDER BY id`);
    return { brands, sources, aliases, rules };
  }

  async brandLots(source: string, page: number): Promise<BrandLot[]> {
    return this.all<BrandLot>(
      `SELECT l.id::int, l.lot_number AS number, l.title, l.is_open AS open, d.model, l.category,
      d.brand_id::int AS target, d.brand_manual AS manual,
      COALESCE(l.thumb, (SELECT thumb FROM lot_images WHERE lot_id = l.id ORDER BY position LIMIT 1)) AS thumb
      FROM lot_details d JOIN lots l ON l.id = d.lot_id LEFT JOIN brands b ON b.id = d.brand_id
      WHERE brand_key(d.brand) = brand_key($1)
      ORDER BY d.brand_id IS NULL DESC, l.is_open DESC, lower(b.display_name), l.title, l.id DESC LIMIT $2 OFFSET $3`,
      [source, brandPageSize, (page - 1) * brandPageSize],
    );
  }

  async editBrand(edit: BrandEdit): Promise<number | null> {
    if (edit.action === 'rename') {
      return this.serializeCatalog(async () => {
        await this.tx(tx => this.renameBrand(edit.target, edit.name, tx));
        this.changedTypes();
        return null;
      });
    }
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        if (edit.action === 'create') {
          const created = await this.get<{ id: number }>(
            `INSERT INTO brands (name, qualifier) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id::int`,
            [edit.name, edit.qualifier],
            tx,
          );
          if (!created) {
            throw new BrandInputError(
              'That brand already exists. Choose it from the search results.',
            );
          }
          if (edit.qualifier) {
            await this.run(
              'UPDATE lot_details SET brand = brand WHERE NOT brand_manual AND brand_key(brand) = brand_key($1)',
              [edit.name],
              tx,
            );
          }
          return created.id;
        }
        if (
          'target' in edit &&
          edit.target !== null &&
          !(await this.get('SELECT 1 FROM brands WHERE id = $1', [edit.target], tx))
        ) {
          throw new BrandInputError('Choose an existing brand.');
        }
        if (edit.action === 'rate') {
          await this.run(
            'UPDATE brands SET rating = $2, notes = $3 WHERE id = $1',
            [edit.target, edit.rating, edit.notes],
            tx,
          );
        } else if (edit.action === 'pin') {
          if (
            (await this.run(
              `UPDATE lot_details SET brand_id = $1, brand_manual = $1::bigint IS NOT NULL
          WHERE lot_id = ANY($2::bigint[]) AND brand_key(brand) = brand_key($3)`,
              [edit.target, edit.lotIds, edit.source],
              tx,
            )) !== edit.lotIds.length
          ) {
            throw new BrandInputError('Lot changed. Refresh the page.');
          }
        } else if (edit.action === 'pinUnresolved') {
          if (
            !(await this.run(
              `UPDATE lot_details SET brand_id = $1, brand_manual = TRUE
          WHERE brand_id IS NULL AND brand_key(brand) = brand_key($2)`,
              [edit.target, edit.source],
              tx,
            ))
          ) {
            throw new BrandInputError('No unresolved lots left. Refresh the page.');
          }
        } else if (edit.action === 'removeRule') {
          await this.run(
            'DELETE FROM brand_rules WHERE id = $1 AND brand_key(alias) = brand_key($2)',
            [edit.id, edit.source],
            tx,
          );
        } else if (edit.action === 'rule') {
          await this.run("SET LOCAL statement_timeout = '5s'", [], tx);
          for (const key of patternFields) {
            if (edit[key]) {
              await this.get("SELECT '' ~* $1", [edit[key]], tx);
            }
          }
          await this.run(
            `INSERT INTO brand_rules (alias,brand_id,title_pattern,model_pattern,category_pattern,item_type_pattern)
          VALUES ($1,$2,$3,$4,$5,$6)`,
            [edit.source, edit.target, edit.title, edit.model, edit.category, edit.itemType],
            tx,
          );
        } else if (edit.target === null) {
          await this.run(
            'DELETE FROM brand_aliases WHERE brand_key(alias) = brand_key($1)',
            [edit.source],
            tx,
          );
        } else {
          if (
            await this.get(
              'SELECT 1 FROM brand_rules WHERE brand_key(alias) = brand_key($1)',
              [edit.source],
              tx,
            )
          ) {
            throw new BrandInputError('Remove the matching rules before mapping this spelling.');
          }
          await this.run(
            `INSERT INTO brand_aliases (alias,brand_id) VALUES ($1,$2)
          ON CONFLICT (brand_key(alias)) DO UPDATE SET brand_id = excluded.brand_id`,
            [edit.source, edit.target],
            tx,
          );
        }
        return null;
      }),
    );
  }
}
