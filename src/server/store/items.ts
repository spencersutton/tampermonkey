// Item identity and types: attaching saved details, item types and manual
// attributes to lots (and anything else with a title), with the cached index
// of item types they are matched against.
import { addAttr, type Attrs } from '../../shared/attrs';
import { brandModelKey, ItemTypeIndex } from '../../shared/identity';
import { type Queryable, toInt } from './db';
import { SettingsStore } from './settings';

/** Something with a title, and maybe an id and identity: what item types are looked up by. */
export interface Item {
  id?: number;
  title: string;
  brand?: Nullable<string>;
  model?: Nullable<string>;
  description?: Nullable<string>;
  quantity?: Nullable<number>;
  category?: { value: string; label?: string | null } | null | undefined;
  itemType?: string | undefined;
  manualAttrs?: Attrs | undefined;
}

export class ItemStore extends SettingsStore {
  // Cached by `typesRev` (bumped by trigger on `item_types`) and `closedRev`, so external SQL edits
  // invalidate both caches automatically.
  private typeIndexCache: { rev: number; index: ItemTypeIndex } | null = null;
  private closedTypesCache: {
    rev: number;
    typesRev: number;
    byType: Map<string, number[]>;
  } | null = null;

  protected async typeIndex(q: Queryable = this.sql): Promise<ItemTypeIndex> {
    const rev = await this.int('typesRev', q);
    if (this.typeIndexCache?.rev === rev) {
      return this.typeIndexCache.index;
    }
    const rows = await this.all<{
      brand: string | null;
      model: string | null;
      title: string | null;
      type: string;
      at: number;
      manual: boolean;
    }>('SELECT brand, model, title, type, at, manual FROM item_types', [], q);
    const index = new ItemTypeIndex(rows);
    this.typeIndexCache = { rev, index };
    return index;
  }

  protected changedTypes() {
    this.typeIndexCache = null;
    this.closedTypesCache = null;
  }

  /** Archived lot IDs by lowercase item type, cached by `closedRev` and `typesRev`. */
  protected async closedIdsByType(q: Queryable = this.sql): Promise<Map<string, number[]>> {
    const rev = await this.int('closedRev', q);
    const typesRev = await this.int('typesRev', q);
    if (this.closedTypesCache?.rev === rev && this.closedTypesCache.typesRev === typesRev) {
      return this.closedTypesCache.byType;
    }
    const index = await this.typeIndex(q);
    const rows = await this.all<{
      id: string | number;
      title: string;
      brand: string | null;
      model: string | null;
    }>(
      'SELECT c.id, c.title, d.brand, d.model FROM lots c LEFT JOIN resolved_lot_details d ON d.lot_id = c.id WHERE NOT c.is_open',
      [],
      q,
    );
    const byType = new Map<string, number[]>();
    for (const r of rows) {
      const match = index.match(r);
      if (match) {
        byType.getOrInsertComputed(match.type.toLowerCase(), () => []).push(toInt(r.id));
      }
    }
    this.closedTypesCache = { rev, typesRev, byType };
    return byType;
  }

  /** Attach saved brand/model details and DB titles (by `idField`), including to Won/Lost pages. */
  async annotateIdentities<T extends object>(
    lots: Iterable<T>,
    idField: keyof T & string,
    q: Queryable = this.sql,
  ): Promise<void> {
    const list = [...lots];
    const ids: number[] = [];
    for (const lot of list) {
      const id: unknown = lot[idField];
      if (typeof id === 'number') {
        ids.push(id);
      }
    }
    if (!ids.length) {
      return;
    }
    const [detailRows, titleRows] = await Promise.all([
      this.all<{
        lotId: string | number;
        brand: string | null;
        model: string | null;
        lotFee: number | null;
      }>(
        'SELECT lot_id AS "lotId", brand, model, lot_fee AS "lotFee" FROM resolved_lot_details WHERE lot_id = ANY($1::bigint[])',
        [ids],
        q,
      ),
      this.all<{ id: string | number; title: string }>(
        'SELECT id, title FROM lots WHERE id = ANY($1::bigint[])',
        [ids],
        q,
      ),
    ]);
    const byId = new Map(
      detailRows.map(r => [
        toInt(r.lotId),
        {
          brand: r.brand,
          model: r.model,
          ...(r.lotFee === null ? {} : { lot_fee: r.lotFee }),
        },
      ]),
    );
    const titlesById = new Map(titleRows.map(r => [toInt(r.id), r.title]));
    for (const lot of list) {
      const id: unknown = lot[idField];
      if (typeof id !== 'number') {
        continue;
      }
      const identity = byId.get(id);
      if (identity) {
        Object.assign(lot, identity);
      }
      const title = titlesById.get(id);
      if (title !== undefined) {
        Object.assign(lot, { title });
      }
    }
  }

  /**
   * Attach cached details (brand, model, description, quantity) and item types (before comparing a
   * catalog pull, or reading lots).
   */
  async annotateItems(lots: Iterable<Item>, q: Queryable = this.sql): Promise<void> {
    const list = [...lots];
    if (!list.length) {
      return;
    }
    const ids = list.map(lot => lot.id).filter((id): id is number => typeof id === 'number');
    const [detailRows, index, attrRows] = await Promise.all([
      ids.length
        ? this.all<{
            lotId: string | number;
            brand: string | null;
            model: string | null;
            description: string | null;
            quantity: number | null;
            lotFee: number | null;
          }>(
            'SELECT lot_id AS "lotId", brand, model, description, quantity, lot_fee AS "lotFee" FROM resolved_lot_details WHERE lot_id = ANY($1::bigint[])',
            [ids],
            q,
          )
        : Promise.resolve([]),
      this.typeIndex(q),
      this.all<{
        lotId: string | number | null;
        brand: string | null;
        model: string | null;
        title: string | null;
        name: string;
        value: string;
      }>(
        'SELECT lot_id AS "lotId", brand, model, title, name, value FROM manual_attrs ORDER BY id',
        [],
        q,
      ),
    ]);
    if (detailRows.length) {
      const byId = new Map(
        detailRows.map(r => [
          toInt(r.lotId),
          {
            brand: r.brand,
            model: r.model,
            description: r.description,
            quantity: r.quantity,
            ...(r.lotFee === null ? {} : { lot_fee: r.lotFee }),
          },
        ]),
      );
      for (const lot of list) {
        const detail = typeof lot.id === 'number' ? byId.get(lot.id) : undefined;
        if (detail) {
          Object.assign(lot, detail);
        }
      }
    }
    for (const lot of list) {
      const record = index.match(lot);
      if (record) {
        lot.itemType = record.type;
      } else {
        delete lot.itemType;
      }
    }
    this.applyManualAttrs(list, attrRows);
  }

  private applyManualAttrs(
    list: Item[],
    rows: {
      lotId: string | number | null;
      brand: string | null;
      model: string | null;
      title: string | null;
      name: string;
      value: string;
    }[],
  ): void {
    if (!rows.length) {
      for (const lot of list) {
        delete lot.manualAttrs;
      }
      return;
    }
    const byLot = new Map<number, [string, string][]>();
    const byIdentity = new Map<string, [string, string][]>();
    const byTitle = new Map<string, [string, string][]>();
    for (const r of rows) {
      const pair: [string, string] = [r.name, r.value];
      if (r.lotId !== null) {
        byLot.getOrInsertComputed(toInt(r.lotId), () => []).push(pair);
      } else if (r.brand !== null && r.model !== null) {
        const bm = brandModelKey({ brand: r.brand, model: r.model });
        if (bm) {
          byIdentity.getOrInsertComputed(bm, () => []).push(pair);
        }
      } else if (r.title !== null) {
        byTitle.getOrInsertComputed(r.title, () => []).push(pair);
      }
    }
    for (const lot of list) {
      const out: Attrs = {};
      const addAll = (pairs?: [string, string][]) => {
        if (!pairs) {
          return;
        }
        for (const [name, value] of pairs) {
          addAttr(out, name, value);
        }
      };
      if (typeof lot.id === 'number') {
        addAll(byLot.get(lot.id));
      }
      const bm = brandModelKey(lot);
      if (bm) {
        addAll(byIdentity.get(bm));
      }
      addAll(byTitle.get(lot.title));
      if (Object.keys(out).length) {
        lot.manualAttrs = out;
      } else {
        delete lot.manualAttrs;
      }
    }
  }
}
