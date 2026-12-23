import {
  brandPageSize,
  type BrandDirectory,
  type BrandEdit,
  type BrandLot,
  patternFields,
} from '../../shared/brands';
import { type Queryable, toInt } from './db';
import { DetailStore } from './details';

export interface UnratedBrand {
  id: number;
  name: string;
  samples: string[];
}

export class BrandInputError extends Error {}

const NON_BRAND_KEYS = new Set(['na', 'n/a', 'unknown', 'mixed']);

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
  if (action === 'pin') {
    const raw = body['lotIds'];
    if (!Array.isArray(raw) || !raw.length) {
      throw new BrandInputError('Invalid lotIds');
    }
    const lotIds = Array.from(new Set(raw.map(item => validId(item, 'lotIds'))));
    const target = body['target'] === null ? null : id('target');
    const brandId = body['brandId'] == null ? undefined : id('brandId');
    const source = body['source'] == null ? undefined : text('source', true);
    if (brandId === undefined && source === undefined) {
      throw new BrandInputError('Invalid source');
    }
    return {
      action,
      target,
      lotIds,
      ...(source !== undefined ? { source } : {}),
      ...(brandId !== undefined ? { brandId } : {}),
    };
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
      `SELECT b.id::int, b.name, b.display_name AS display, b.rating, b.notes,
        count(d.lot_id)::int AS total,
        count(d.lot_id) FILTER (WHERE l.is_open)::int AS open,
        count(d.lot_id) FILTER (WHERE d.brand_manual)::int AS pinned
       FROM brands b
       LEFT JOIN lot_details d ON d.brand_id = b.id
       LEFT JOIN lots l ON l.id = d.lot_id
       GROUP BY b.id
       ORDER BY open DESC, total DESC, b.display_name`,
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
      d.brand AS "rawBrand", d.brand_id::int AS target, d.brand_manual AS manual,
      COALESCE(l.thumb, (SELECT thumb FROM lot_images WHERE lot_id = l.id ORDER BY position LIMIT 1)) AS thumb
      FROM lot_details d JOIN lots l ON l.id = d.lot_id LEFT JOIN brands b ON b.id = d.brand_id
      WHERE brand_key(d.brand) = brand_key($1)
      ORDER BY d.brand_id IS NULL DESC, l.is_open DESC, lower(b.display_name), l.title, l.id DESC LIMIT $2 OFFSET $3`,
      [source, brandPageSize, (page - 1) * brandPageSize],
    );
  }

  async brandLotsByBrand(brandId: number, page: number): Promise<BrandLot[]> {
    return this.all<BrandLot>(
      `SELECT l.id::int, l.lot_number AS number, l.title, l.is_open AS open, d.model, l.category,
      d.brand AS "rawBrand", d.brand_id::int AS target, d.brand_manual AS manual,
      COALESCE(l.thumb, (SELECT thumb FROM lot_images WHERE lot_id = l.id ORDER BY position LIMIT 1)) AS thumb
      FROM lot_details d JOIN lots l ON l.id = d.lot_id
      WHERE d.brand_id = $1
      ORDER BY l.is_open DESC, d.brand_manual DESC, l.title, l.id DESC LIMIT $2 OFFSET $3`,
      [brandId, brandPageSize, (page - 1) * brandPageSize],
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
    return this.serializeCatalog(async () => {
      const outcome = await this.tx(async tx => {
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
          return { id: created.id, typesChanged: false };
        }
        const dest =
          'target' in edit && edit.target !== null
            ? await this.get<{ id: number; display: string }>(
                'SELECT id::int, display_name AS display FROM brands WHERE id = $1',
                [edit.target],
                tx,
              )
            : null;
        if ('target' in edit && edit.target !== null && !dest) {
          throw new BrandInputError('Choose an existing brand.');
        }
        if (edit.action === 'rate') {
          await this.run(
            'UPDATE brands SET rating = $2, notes = $3 WHERE id = $1',
            [edit.target, edit.rating, edit.notes],
            tx,
          );
        } else if (edit.action === 'pin') {
          const updated =
            edit.brandId !== undefined
              ? await this.run(
                  `UPDATE lot_details SET brand_id = $1, brand_manual = $1::bigint IS NOT NULL
                   WHERE lot_id = ANY($2::bigint[]) AND brand_id = $3`,
                  [edit.target, edit.lotIds, edit.brandId],
                  tx,
                )
              : await this.run(
                  `UPDATE lot_details SET brand_id = $1, brand_manual = $1::bigint IS NOT NULL
                   WHERE lot_id = ANY($2::bigint[]) AND brand_key(brand) = brand_key($3)`,
                  [edit.target, edit.lotIds, edit.source ?? ''],
                  tx,
                );
          if (updated !== edit.lotIds.length) {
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
        } else if (dest) {
          if (
            await this.get(
              'SELECT 1 WHERE brand_key($1) = brand_key($2)',
              [edit.source, dest.display],
              tx,
            )
          ) {
            throw new BrandInputError('Cannot alias a brand to itself.');
          }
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
          const old = await this.get<{ id: number; display: string }>(
            `SELECT id::int, display_name AS display FROM brands
             WHERE brand_key(display_name) = brand_key($1) AND qualifier IS NULL AND id <> $2 FOR UPDATE`,
            [edit.source, edit.target],
            tx,
          );
          if (old) {
            await this.run(
              'UPDATE lot_details SET brand_id = $2 WHERE brand_id = $1',
              [old.id, edit.target],
              tx,
            );
            await this.run(
              'DELETE FROM brand_aliases WHERE brand_id = $1 AND brand_key(alias) = brand_key($2)',
              [old.id, dest.display],
              tx,
            );
            await this.run(
              'UPDATE brand_aliases SET brand_id = $2 WHERE brand_id = $1',
              [old.id, edit.target],
              tx,
            );
            await this.run(
              'UPDATE brand_rules SET brand_id = $2 WHERE brand_id = $1',
              [old.id, edit.target],
              tx,
            );
            const removedTypes = await this.run(
              `DELETE FROM item_types a
               WHERE a.brand = brand_key($1)
                 AND EXISTS (
                   SELECT 1 FROM item_types b
                   WHERE b.brand = brand_key($2) AND b.model = a.model
                 )`,
              [old.display, dest.display],
              tx,
            );
            const movedTypes = await this.run(
              'UPDATE item_types SET brand = brand_key($2) WHERE brand = brand_key($1)',
              [old.display, dest.display],
              tx,
            );
            await this.run(
              `DELETE FROM manual_attrs a
               WHERE a.brand IS NOT NULL AND a.model IS NOT NULL
                 AND brand_key(a.brand) = brand_key($1)
                 AND EXISTS (
                   SELECT 1 FROM manual_attrs b
                   WHERE b.brand IS NOT NULL AND b.model IS NOT NULL
                     AND brand_key(b.brand) = brand_key($2)
                     AND brand_key(b.model) = brand_key(a.model)
                     AND lower(btrim(b.name)) = lower(btrim(a.name))
                     AND lower(btrim(b.value)) = lower(btrim(a.value))
                 )`,
              [old.display, dest.display],
              tx,
            );
            await this.run(
              'UPDATE manual_attrs SET brand = $2 WHERE brand IS NOT NULL AND brand_key(brand) = brand_key($1)',
              [old.display, dest.display],
              tx,
            );
            await this.run('DELETE FROM brands WHERE id = $1', [old.id], tx);
            return { id: null, typesChanged: removedTypes + movedTypes > 0 };
          }
        }
        return { id: null, typesChanged: false };
      });
      if (outcome.typesChanged) {
        this.changedTypes();
      }
      return outcome.id;
    });
  }

  /**
   * Update a lot's title, brand, and/or model (open or closed). Preserves any existing raw site
   * brand spelling while pinning `brand_id`, resolves aliases and canonical names, or clears the
   * brand/model when null/empty.
   */
  async updateLotInfo(
    id: number,
    fields: { title: string; brand: string | null; model?: string | null | undefined },
  ): Promise<{
    id: number;
    title: string;
    brand: string | null;
    model: string | null;
    lot: Lot | null;
    seq: number;
    changed: boolean;
  } | null> {
    const cleanTitle = fields.title.trim();
    const cleanBrand = fields.brand?.trim().replace(/\s+/g, ' ') || null;
    const hasModel = fields.model !== undefined;
    const cleanModel = hasModel ? fields.model?.trim() || null : undefined;
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        const existing = await this.get<{
          isOpen: boolean;
          title: string;
          resolvedBrand: string | null;
          model: string | null;
        }>(
          `SELECT l.is_open AS "isOpen", l.title, d.brand AS "resolvedBrand", d.model
           FROM lots l
           LEFT JOIN resolved_lot_details d ON d.lot_id = l.id
           WHERE l.id = $1`,
          [id],
          tx,
        );
        if (!existing) {
          return null;
        }
        const titleChanged = cleanTitle !== existing.title;
        const currentBrand = existing.resolvedBrand?.trim() || null;
        const brandChanged = cleanBrand !== currentBrand;
        const currentModel = existing.model?.trim() || null;
        const modelChanged = hasModel && cleanModel !== currentModel;

        if (titleChanged) {
          await this.run('UPDATE lots SET title = $2 WHERE id = $1', [id, cleanTitle], tx);
        }

        if (modelChanged) {
          await this.run(
            `INSERT INTO lot_details (lot_id, model)
             VALUES ($1, $2)
             ON CONFLICT (lot_id) DO UPDATE SET model = EXCLUDED.model`,
            [id, cleanModel ?? null],
            tx,
          );
        }

        if (brandChanged) {
          if (cleanBrand === null) {
            await this.run(
              `INSERT INTO lot_details (lot_id, brand, brand_id, brand_manual)
               VALUES ($1, NULL, NULL, FALSE)
               ON CONFLICT (lot_id) DO UPDATE SET
                 brand = NULL, brand_id = NULL, brand_manual = FALSE`,
              [id],
              tx,
            );
          } else if (NON_BRAND_KEYS.has(cleanBrand.toLowerCase())) {
            await this.run(
              `INSERT INTO lot_details (lot_id, brand, brand_id, brand_manual)
               VALUES ($1, $2, NULL, FALSE)
               ON CONFLICT (lot_id) DO UPDATE SET
                 brand = EXCLUDED.brand, brand_id = NULL, brand_manual = FALSE`,
              [id, cleanBrand],
              tx,
            );
          } else {
            const targetBrandId = await this.resolveOrCreateBrand(cleanBrand, tx);
            await this.run(
              `INSERT INTO lot_details (lot_id, brand, brand_id, brand_manual)
               VALUES ($1, $2, $3, TRUE)
               ON CONFLICT (lot_id) DO UPDATE SET
                 brand = COALESCE(NULLIF(btrim(lot_details.brand), ''), EXCLUDED.brand),
                 brand_id = EXCLUDED.brand_id,
                 brand_manual = TRUE`,
              [id, cleanBrand, targetBrandId],
              tx,
            );
          }
        }

        const changed = titleChanged || brandChanged || modelChanged;
        if (changed) {
          if (existing.isOpen) {
            await this.run(
              'UPDATE lots SET seq = $2 WHERE id = $1 AND is_open',
              [id, await this.nextCounter('seq', tx)],
              tx,
            );
          } else {
            await this.bumpClosedRev(tx);
          }
        }

        const seq = await this.int('seq', tx);
        if (existing.isOpen) {
          const lot = (await this.load('l.id = $1', [id], tx)).get(id) ?? null;
          return {
            id,
            title: lot?.title ?? cleanTitle,
            brand: lot?.brand ?? null,
            model: lot?.model ?? null,
            lot,
            seq,
            changed,
          };
        }
        const saved = await this.get<{ title: string; brand: string | null; model: string | null }>(
          `SELECT l.title, d.brand, d.model
           FROM lots l
           LEFT JOIN resolved_lot_details d ON d.lot_id = l.id
           WHERE l.id = $1`,
          [id],
          tx,
        );
        return {
          id,
          title: saved?.title ?? cleanTitle,
          brand: saved?.brand ?? null,
          model: saved?.model ?? null,
          lot: null,
          seq,
          changed,
        };
      }),
    );
  }

  /** Unrated canonical brands attached to open lots, with up to 3 sample lot titles each. */
  async unratedBrands(): Promise<UnratedBrand[]> {
    const rows = await this.all<{
      id: string | number;
      name: string;
      samples: string[] | null;
    }>(
      `SELECT
         b.id,
         b.display_name AS name,
         (array_agg(DISTINCT left(l.title, 70) ORDER BY left(l.title, 70)))[1:3] AS samples
       FROM brands b
       JOIN lot_details d ON d.brand_id = b.id
       JOIN lots l ON l.id = d.lot_id
       WHERE l.is_open
         AND b.rating IS NULL
         AND NOT EXISTS (SELECT FROM brand_rules WHERE brand_key(alias) = brand_key(b.display_name))
         AND NOT EXISTS (SELECT FROM brands q WHERE q.qualifier IS NOT NULL AND brand_key(q.name) = brand_key(b.display_name))
       GROUP BY b.id, b.display_name
       ORDER BY lower(b.display_name), b.id`,
    );
    return rows.map(r => ({
      id: toInt(r.id),
      name: r.name,
      samples: r.samples ?? [],
    }));
  }

  /** One unrated canonical brand by id, with up to 3 sample lot titles. */
  async unratedBrand(id: number): Promise<UnratedBrand | null> {
    const row = await this.get<{
      id: string | number;
      name: string;
      samples: string[] | null;
    }>(
      `SELECT
         b.id,
         b.display_name AS name,
         (array_remove(array_agg(DISTINCT left(l.title, 70) ORDER BY left(l.title, 70)), NULL))[1:3] AS samples
       FROM brands b
       LEFT JOIN lot_details d ON d.brand_id = b.id
       LEFT JOIN lots l ON l.id = d.lot_id
       WHERE b.id = $1
         AND b.rating IS NULL
       GROUP BY b.id, b.display_name`,
      [id],
    );
    if (!row) {
      return null;
    }
    return {
      id: toInt(row.id),
      name: row.name,
      samples: row.samples ?? [],
    };
  }

  /** Save automatic brand ratings without overwriting any brand that is already rated. */
  async saveBrandRatings(
    ratings: Iterable<{ id: number; rating: number; notes: string | null }>,
  ): Promise<number> {
    const items = [...ratings];
    if (!items.length) {
      return 0;
    }
    return this.tx(async tx => {
      let updated = 0;
      for (const { id, rating, notes } of items) {
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
          continue;
        }
        updated += await this.run(
          'UPDATE brands SET rating = $2, notes = COALESCE(notes, $3) WHERE id = $1 AND rating IS NULL',
          [id, rating, notes],
          tx,
        );
      }
      return updated;
    });
  }

  private async resolveOrCreateBrand(name: string, tx: Queryable): Promise<number> {
    const qualified = await this.all<{ display: string }>(
      `SELECT display_name AS display FROM brands
       WHERE brand_key(name) = brand_key($1) AND qualifier IS NOT NULL
       ORDER BY display_name`,
      [name],
      tx,
    );
    if (qualified.length) {
      throw new BrandInputError(
        `Ambiguous brand. Choose a qualified name: ${qualified.map(r => r.display).join(', ')}.`,
      );
    }
    const rule = await this.get<{ target: number | null }>(
      `SELECT MAX(b.id::int) FILTER (WHERE brand_key(b.display_name) = brand_key($1)) AS target
       FROM brand_rules r
       JOIN brands b ON b.id = r.brand_id
       WHERE brand_key(r.alias) = brand_key($1)
       HAVING COUNT(*) > 0`,
      [name],
      tx,
    );
    if (rule) {
      if (rule.target !== null) {
        return rule.target;
      }
      throw new BrandInputError('Ambiguous brand. Choose a specific target brand name.');
    }
    const aliased = await this.get<{ id: number }>(
      'SELECT brand_id::int AS id FROM brand_aliases WHERE brand_key(alias) = brand_key($1)',
      [name],
      tx,
    );
    if (aliased) {
      return aliased.id;
    }
    const existing = await this.get<{ id: number }>(
      'SELECT id::int FROM brands WHERE brand_key(display_name) = brand_key($1)',
      [name],
      tx,
    );
    if (existing) {
      return existing.id;
    }
    const created = await this.get<{ id: number }>(
      'INSERT INTO brands (name) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id::int',
      [name],
      tx,
    );
    if (created) {
      return created.id;
    }
    const raced = await this.get<{ id: number }>(
      'SELECT id::int FROM brands WHERE brand_key(display_name) = brand_key($1)',
      [name],
      tx,
    );
    if (!raced) {
      throw new BrandInputError('Could not save brand.');
    }
    return raced.id;
  }
}
