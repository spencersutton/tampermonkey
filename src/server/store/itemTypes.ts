// Item types (saved by brand/model when known, else by title) and the
// attributes added to items by hand.
import { dequal } from 'dequal';

import type { Attrs } from '../../shared/attrs';
import { brandModelKey } from '../../shared/identity';
import { BrandManager } from './brandManager';
import { type Queryable, toInt } from './db';
import type { Item } from './items';
import { keySql } from './schema';

/** The open lots whose manual attributes changed, and the current catalog sequence. */
export interface ManualAttrResult {
  lots: { id: number; manualAttrs: Attrs | null }[];
  seq: number;
}

/** One row to insert into `manual_attrs`, keyed by brand+model, title, or lot id. */
export type ManualAttrInput = (
  | { brand: string; model: string }
  | { title: string }
  | { lotId: number }
) & { name: string; value: string };

/** An item's brand and model as brandModelKey has them (both null unless both are known). */
function identityKeys(item: Item): [string, string] | [null, null] {
  const bm = brandModelKey(item);
  if (!bm) {
    return [null, null];
  }
  const [brand, model] = bm.split('\n');
  return [brand!, model!];
}

export class ItemTypeStore extends BrandManager {
  private lastStamp = 0;

  protected resetCaches(): void {
    this.lastStamp = 0;
    this.changedTypes();
  }

  /**
   * When a label or tag is saved, in epoch seconds. Strictly increasing, so two corrections in the
   * same millisecond still rank in the order they were made.
   */
  private stamp(): number {
    this.lastStamp = Math.max(Date.now() / 1000, this.lastStamp + 1e-6);
    return this.lastStamp;
  }

  /** Stored open lots with fetched lot_details that still lack an item type. */
  async untypedItems(): Promise<Lot[]> {
    return (await this.openLotsWithDetails()).filter(lot => !lot.itemType);
  }

  /** All stored open lots that have fetched lot_details. */
  async openLotsWithDetails(): Promise<Lot[]> {
    return [
      ...(await this.load('EXISTS (SELECT 1 FROM lot_details d WHERE d.lot_id = l.id)')).values(),
    ];
  }

  /** Which of `types` (lowercase) already exist in `item_types` or `custom_category_types`. */
  async existingItemTypes(types: readonly string[]): Promise<Set<string>> {
    const clean = [...new Set(types.map(t => t.trim().toLowerCase()).filter(Boolean))];
    if (!clean.length) {
      return new Set();
    }
    const rows = await this.all<{ type: string }>(
      `SELECT lower(type) AS type FROM item_types WHERE lower(type) = ANY($1::text[])
       UNION
       SELECT lower(type) AS type FROM custom_category_types WHERE lower(type) = ANY($1::text[])`,
      [clean],
    );
    return new Set(rows.map(r => r.type));
  }

  /** Bulk insert manual attributes atomically, ignoring duplicates. Returns inserted row count. */
  async addManualAttrs(rows: readonly ManualAttrInput[]): Promise<number> {
    const clean = rows
      .map(r => ({ ...r, name: r.name.trim(), value: r.value.trim() }))
      .filter(r => r.name && r.value);
    if (!clean.length) {
      return 0;
    }
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        let inserted = 0;
        for (const r of clean) {
          let res: { id: string | number }[];
          if ('brand' in r) {
            const brand = r.brand.trim().replace(/\s+/g, ' ');
            const model = r.model.trim().replace(/\s+/g, ' ');
            if (!brand || !model) {
              continue;
            }
            res = await this.all<{ id: string | number }>(
              `INSERT INTO manual_attrs (brand, model, name, value) VALUES ($1, $2, $3, $4)
               ON CONFLICT (
                 ${keySql('brand')},
                 ${keySql('model')},
                 lower(btrim(name)),
                 lower(btrim(value))
               ) WHERE brand IS NOT NULL AND model IS NOT NULL DO NOTHING
               RETURNING id`,
              [brand, model, r.name, r.value],
              tx,
            );
          } else if ('title' in r) {
            const title = r.title.trim();
            if (!title) {
              continue;
            }
            res = await this.all<{ id: string | number }>(
              `INSERT INTO manual_attrs (title, name, value) VALUES ($1, $2, $3)
               ON CONFLICT (title, lower(btrim(name)), lower(btrim(value))) WHERE title IS NOT NULL DO NOTHING
               RETURNING id`,
              [title, r.name, r.value],
              tx,
            );
          } else {
            res = await this.all<{ id: string | number }>(
              `INSERT INTO manual_attrs (lot_id, name, value) VALUES ($1, $2, $3)
               ON CONFLICT (lot_id, lower(btrim(name)), lower(btrim(value))) WHERE lot_id IS NOT NULL DO NOTHING
               RETURNING id`,
              [r.lotId, r.name, r.value],
              tx,
            );
          }
          inserted += res.length;
        }
        return inserted;
      }),
    );
  }

  /** Most common non-smart-home manual attribute names per lowercase item type. */
  async commonAttrsForTypes(
    types: readonly string[],
    limitPerType = 15,
  ): Promise<Map<string, string[]>> {
    const clean = [...new Set(types.map(t => t.trim().toLowerCase()).filter(Boolean))];
    if (!clean.length) {
      return new Map();
    }
    const rows = await this.all<{ item_type: string; name: string }>(
      `WITH ranked AS (
         SELECT lower(v.item_type) AS item_type, m.name, count(*) AS cnt,
                row_number() OVER (PARTITION BY lower(v.item_type) ORDER BY count(*) DESC, m.name) AS rn
         FROM all_lots_view v
         JOIN manual_attrs m ON (
           m.lot_id = v.id
           OR (m.title IS NOT NULL AND m.title = v.title)
           OR (m.brand IS NOT NULL AND m.model IS NOT NULL
               AND ${keySql('m.brand')} = ${keySql("COALESCE(v.brand, '')")}
               AND ${keySql('m.model')} = ${keySql("COALESCE(v.model, '')")})
         )
         WHERE lower(v.item_type) = ANY($1::text[])
           AND lower(btrim(m.name)) NOT IN (
             'smart home enabled', 'smart home ecosystem', 'matter', 'local control', 'local control method'
           )
         GROUP BY lower(v.item_type), m.name
       )
       SELECT item_type, name FROM ranked WHERE rn <= $2 ORDER BY item_type, rn`,
      [clean, limitPerType],
    );
    const out = new Map<string, string[]>();
    for (const r of rows) {
      out.getOrInsertComputed(r.item_type, () => []).push(r.name);
    }
    return out;
  }

  /**
   * Distinct canonical values already used in `manual_attrs` for smart home ecosystems & local
   * control methods.
   */
  async smartHomeVocab(): Promise<{ ecosystems: string[]; methods: string[] }> {
    const rows = await this.all<{ name: string; value: string }>(
      `SELECT name, value
       FROM manual_attrs
       WHERE name IN ('Smart Home Ecosystem', 'Local Control Method')
       GROUP BY name, value
       ORDER BY name, count(*) DESC, value`,
    );
    const ecosystems: string[] = [];
    const methods: string[] = [];
    for (const r of rows) {
      if (r.name === 'Smart Home Ecosystem') {
        ecosystems.push(r.value);
      } else {
        methods.push(r.value);
      }
    }
    return { ecosystems, methods };
  }

  /** The item types given most often to titles in a site category. */
  async commonTypes(category: string | null, limit: number): Promise<string[]> {
    return (
      await this.all<{ type: string }>(
        'SELECT type FROM item_types WHERE category IS NOT DISTINCT FROM $1 GROUP BY type ORDER BY count(*) DESC, type LIMIT $2',
        [category, limit],
      )
    ).map(r => r.type);
  }

  /**
   * Manually add an attribute for this lot's item (brand+model when known, else exact title).
   * Returns updated open lots and the current catalog sequence.
   */
  async addManualAttr(lot: Lot, name: string, value: string): Promise<ManualAttrResult> {
    const cleanName = name.trim();
    const cleanValue = value.trim();
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        const bm = brandModelKey(lot);
        const brand = bm ? (lot.brand ?? '').trim().replace(/\s+/g, ' ') : null;
        const model = bm ? (lot.model ?? '').trim().replace(/\s+/g, ' ') : null;
        if (brand && model) {
          await this.run(
            `INSERT INTO manual_attrs (brand, model, name, value) VALUES ($1, $2, $3, $4)
             ON CONFLICT (
               ${keySql('brand')},
               ${keySql('model')},
               lower(btrim(name)),
               lower(btrim(value))
             ) WHERE brand IS NOT NULL AND model IS NOT NULL DO NOTHING`,
            [brand, model, cleanName, cleanValue],
            tx,
          );
        } else {
          await this.run(
            `INSERT INTO manual_attrs (title, name, value) VALUES ($1, $2, $3)
             ON CONFLICT (title, lower(btrim(name)), lower(btrim(value))) WHERE title IS NOT NULL DO NOTHING`,
            [lot.title, cleanName, cleanValue],
            tx,
          );
        }
        return this.manualAttrResult(lot, tx);
      }),
    );
  }

  /**
   * Remove a manually added attribute matching this lot (by lot_id, brand+model, or title). Returns
   * updated open lots and the current catalog sequence.
   */
  async deleteManualAttr(lot: Lot, name: string, value: string): Promise<ManualAttrResult> {
    const cleanName = name.trim().toLowerCase();
    const cleanValue = value.trim().toLowerCase();
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        const [normBrand, normModel] = identityKeys(lot);
        await this.run(
          `DELETE FROM manual_attrs
           WHERE lower(btrim(name)) = $1 AND lower(btrim(value)) = $2
             AND (
               lot_id = $3
               OR ($4::text IS NOT NULL AND $5::text IS NOT NULL
                   AND brand IS NOT NULL AND model IS NOT NULL
                   AND ${keySql('brand')} = $4
                   AND ${keySql('model')} = $5)
               OR title = $6
             )`,
          [cleanName, cleanValue, lot.id, normBrand, normModel, lot.title],
          tx,
        );
        return this.manualAttrResult(lot, tx);
      }),
    );
  }

  private async manualAttrResult(lot: Lot, tx: Queryable): Promise<ManualAttrResult> {
    const [normBrand, normModel] = identityKeys(lot);
    const idRows = await this.all<{ id: string | number }>(
      `SELECT l.id
       FROM lots l
       LEFT JOIN resolved_lot_details d ON d.lot_id = l.id
       WHERE l.is_open AND (
          l.id = $1
          OR ($2::text IS NOT NULL AND $3::text IS NOT NULL
              AND ${keySql("COALESCE(d.brand, '')")} = $2
              AND ${keySql("COALESCE(d.model, '')")} = $3)
          OR l.title = $4
       )`,
      [lot.id, normBrand, normModel, lot.title],
      tx,
    );
    const ids = idRows.map(r => toInt(r.id));
    const loaded = ids.length
      ? await this.load('l.id = ANY($1::bigint[])', [ids], tx)
      : new Map<number, Lot>();
    return {
      lots: [...loaded.values()]
        .sortBy(l => l.id)
        .map(l => ({ id: l.id, manualAttrs: l.manualAttrs ?? null })),
      seq: await this.int('seq', tx),
    };
  }

  /** The item type of every open lot (null without one), by lot id. */
  private async typeAssignments(q: Queryable = this.sql): Promise<Map<number, string | null>> {
    const items = (
      await this.all<{ id: string | number; title: string }>(
        'SELECT id, title FROM lots WHERE is_open',
        [],
        q,
      )
    ).map((r): Item => ({ id: toInt(r.id), title: r.title }));
    await this.annotateItems(items, q);
    return new Map(items.map(lot => [lot.id!, lot.itemType ?? null]));
  }

  /** Give lots whose assignment changed a new sequence; returns their new values, by lot id. */
  private async touchChanges<V>(
    previous: Map<number, V>,
    current: Map<number, V>,
    q: Queryable,
  ): Promise<Map<number, V>> {
    const changed = new Map(
      current.entries().filter(([i, v]) => !dequal(previous.get(i) ?? null, v)),
    );
    if (changed.size) {
      await this.run(
        'UPDATE lots SET seq = $1 WHERE is_open AND id = ANY($2::bigint[])',
        [await this.nextCounter('seq', q), [...changed.keys()]],
        q,
      );
    }
    return changed;
  }

  /**
   * Persist identity-aware labels and touch only changed effective assignments; returns the new
   * types of the lots whose type changed, by lot id. Automatic labels never replace manual ones.
   */
  async saveLotTypes(
    labels: Iterable<[Item, string]>,
    { manual = false } = {},
  ): Promise<Map<number, string | null>> {
    const items = [...labels];
    return this.serializeCatalog(() =>
      this.tx(async tx => {
        const previous = await this.typeAssignments(tx);
        const index = await this.typeIndex(tx);
        for (const [lot, label] of items) {
          const record = index.match(lot);
          if (!manual && record?.manual) {
            continue;
          }
          const [brand, model] = identityKeys(lot);
          const category = lot.category?.value ?? null;
          const at = this.stamp();
          if (brand !== null) {
            await this.run(
              `INSERT INTO item_types (brand, model, title, type, category, at, manual)
               VALUES ($1, $2, NULL, $3, $4, $5, $6)
               ON CONFLICT (brand, model) WHERE brand IS NOT NULL AND model IS NOT NULL DO UPDATE SET
                type = EXCLUDED.type, category = EXCLUDED.category, at = EXCLUDED.at, manual = EXCLUDED.manual`,
              [brand, model, label, category, at, manual],
              tx,
            );
          } else {
            await this.run(
              `INSERT INTO item_types (brand, model, title, type, category, at, manual)
               VALUES (NULL, NULL, $1, $2, $3, $4, $5)
               ON CONFLICT (title) WHERE title IS NOT NULL DO UPDATE SET
                type = EXCLUDED.type, category = EXCLUDED.category, at = EXCLUDED.at, manual = EXCLUDED.manual`,
              [lot.title, label, category, at, manual],
              tx,
            );
          }
        }
        this.changedTypes();
        return this.touchChanges(previous, await this.typeAssignments(tx), tx);
      }),
    );
  }
}
