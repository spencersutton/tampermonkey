import { beforeEach, describe, expect, test } from 'bun:test';

// The store (src/server/store.ts).
import { SQL } from 'bun';

import type { Store } from '../../src/server/store';
import { KEYS } from '../../src/shared/keys';
import { rawDetail, rawLot } from '../raw-lot.mjs';
import { testDb } from './pg';

const db = testDb();
const byId = (lots: Lot[]) => new Map(lots.map(lot => [lot.id, lot]));

describe('brands and models from lot details', () => {
  let schema: string;
  let store: Store;
  const lots = [1, 2, 3].map(i => rawLot({ id: i, title: `Item ${i}` }));
  beforeEach(async () => {
    schema = db.nextSchema();
    store = await db.openStore(schema);
    await store.replaceAll(lots);
  });

  test('the catalog tells uncached details from known missing brands', async () => {
    const before = await store.seq();
    await store.saveLotDetail({ id: 1, brand: '  Acme  ', model: '  D-1  ' });
    await store.saveLotDetail({ id: 2, brand: null, model: '   ' });
    const catalog = byId((await store.changes(0)).lots);
    expect(catalog.get(1)).toMatchObject({ brand: 'Acme', model: 'D-1' });
    expect(catalog.get(2)).toMatchObject({ brand: null, model: null });
    expect(catalog.get(3)).not.toHaveProperty('brand');
    expect(catalog.get(3)).not.toHaveProperty('model');
    expect(new Set((await store.changes(before)).lots.map(l => l.id))).toEqual(new Set([1, 2]));
  });

  test('details survive reopening the database and catalog refreshes', async () => {
    await store.saveLotDetail({ id: 1, brand: 'Acme', model: 'D-1' });
    await store.saveLotDetail({ id: 2, brand: null });
    const reopened = await db.openStore(schema);
    const before = await reopened.seq();
    await reopened.replaceAll(structuredClone(lots));
    expect(await reopened.seq()).toBe(before); // joined brands must not cause spurious catalog changes
    expect((await reopened.changes(before)).lots).toEqual([]);
    const catalog = byId((await reopened.changes(0)).lots);
    expect(catalog.get(1)).toMatchObject({ brand: 'Acme', model: 'D-1' });
    expect(catalog.get(2)?.brand).toBeNull();
    await reopened.replaceAll(lots.map(lot => ({ ...lot, current_price: 25 })));
    expect((await reopened.changes(before)).lots[0]).toMatchObject({ brand: 'Acme', model: 'D-1' });
  });

  test('lot fees reach the catalog, and fill in once for details saved without one', async () => {
    await store.saveLotDetail({ id: 1, brand: 'Acme', model: 'D-1', lot_fee: 2 });
    await store.saveLotDetail({ id: 2, brand: 'Acme', model: 'D-2' });
    let catalog = byId((await store.changes(0)).lots);
    expect(catalog.get(1)?.lot_fee).toBe(2);
    expect(catalog.get(2)).not.toHaveProperty('lot_fee');

    const before = await store.seq();
    await store.saveLotDetail({ id: 2, lot_fee: 3 });
    await store.saveLotDetail({ id: 1, lot_fee: 5 }); // already known: kept
    expect((await store.changes(before)).lots.map(l => l.id)).toEqual([2]);
    catalog = byId((await store.changes(0)).lots);
    expect(catalog.get(1)?.lot_fee).toBe(2);
    expect(catalog.get(2)).toMatchObject({ brand: 'Acme', model: 'D-2', lot_fee: 3 });
  });

  test('existing lot details are never overwritten by later site fetches', async () => {
    await store.saveLotDetail({ id: 1, brand: null, model: 'D-1', description: 'Initial' });
    const before = await store.seq();
    await store.saveLotDetail({ id: 1, brand: 'Acme', model: 'D-2', description: 'Updated' });
    expect(await store.seq()).toBe(before);
    expect(await store.lot(1)).toMatchObject({
      brand: null,
      model: 'D-1',
      description: 'Initial',
    });
    expect(await store.lotMetadata(1)).toEqual({
      brand: null,
      model: 'D-1',
      description: 'Initial',
    });
  });

  test('cached details are there when a lot enters the catalog', async () => {
    const before = await store.seq();
    await store.saveLotDetail({ id: 4, brand: 'Already cached' });
    expect(await store.seq()).toBe(before); // closed or unknown lots must not bump the catalog sequence
    await store.replaceAll([...lots, rawLot({ id: 4 })]);
    expect(byId((await store.changes(0)).lots).get(4)?.brand).toBe('Already cached');
  });

  test('replaceAll and finishClose keep static DB fields and only update changing fields', async () => {
    await store.replaceAll([
      rawLot({
        id: 1,
        title: 'Site Title',
        current_price: 99,
        bid_count: 5,
        version: 4,
        estimated_retail_price: 999,
      }),
    ]);
    const open = (await store.lot(1))!;
    expect(open.title).toBe('Item 1');
    expect(open.estimated_retail_price).toBe(rawLot({ id: 1 }).estimated_retail_price);
    expect(open.current_price).toBe(99);
    expect(open.bid_count).toBe(5);
    expect(open.version).toBe(4);

    // When the lot closes and is later finalized from the site, DB title/retail stay intact.
    await store.replaceAll([]);
    await store.finishClose(
      1,
      rawLot({
        id: 1,
        title: 'Site Closed Title',
        estimated_retail_price: 500,
        current_price: 120,
        bid_count: 7,
        status: 'sold',
      }),
    );
    const closed = (await store.closedLot(1))!;
    expect(closed.title).toBe('Item 1');
    expect(closed.retail).toBe(rawLot({ id: 1 }).estimated_retail_price);
    expect(closed.price).toBe(120);
    expect(closed.bidCount).toBe(7);
    expect(closed.sold).toBe(true);
    expect(closed.final).toBe(true);
  });
});

describe('lot metadata', () => {
  const raw = rawDetail({
    id: 1,
    title: 'Drill',
    description: 'Saved description',
    brand: 'Acme',
    model: 'D1',
    lot_fee: 2,
    current_price: 17,
    bid_count: 3,
    status: 'open',
    version: 5,
    ends_at: '2030-01-01T00:00:00Z',
    your_standing: { is_leading: true, your_max_bid: 20 },
    is_watchlisted: true,
    bid_history: [{ bidder_label: 'Private bidder', amount: 17, is_you: true }],
    images: [
      { position: 1, image_thumb: 'thumb.jpg', image_card: 'card.jpg', image_large: 'large.jpg' },
    ],
  });
  const expected = {
    description: 'Saved description',
    brand: 'Acme',
    model: 'D1',
  };

  test('metadata survives restart and lot removal, without auction or account fields', async () => {
    const schema = db.nextSchema();
    const store = await db.openStore(schema);
    await store.replaceAll([raw]);
    await store.saveLotDetail(raw);
    await store.replaceAll([]);
    const reopened = await db.openStore(schema);
    expect(await reopened.lotMetadata(1)).toEqual(expected);
    expect(await reopened.lotMetadata(2)).toBeNull();
    await reopened.saveLotDetail({ ...raw, description: 'Site overwrite attempt' });
    expect(await reopened.lotMetadata(1)).toEqual(expected);
  });

  test('opening a legacy schema drops dead lot_details columns and lots_title while keeping data', async () => {
    const schema = db.nextSchema();
    const setup = new SQL({ url: db.url, max: 1 });
    try {
      await setup.unsafe(`CREATE SCHEMA "${schema}"`);
      await setup.unsafe(`SET search_path TO "${schema}"`);
      await setup.unsafe(`CREATE TABLE lots (
        id BIGINT PRIMARY KEY, seq BIGINT NOT NULL, auction_period TEXT, title TEXT NOT NULL, lot_number TEXT NOT NULL,
        category TEXT, condition INTEGER, location INTEGER, is_transferable BOOLEAN NOT NULL, transfer_fee DOUBLE PRECISION,
        current_price DOUBLE PRECISION, estimated_retail_price DOUBLE PRECISION, ends_at TEXT, status TEXT, version INTEGER,
        bid_count INTEGER, next_min_increment DOUBLE PRECISION, is_leading BOOLEAN, your_max_bid DOUBLE PRECISION,
        is_watchlisted BOOLEAN NOT NULL, has_bid BOOLEAN NOT NULL, first_seen_at BIGINT, past_close_count INTEGER NOT NULL DEFAULT 0,
        group_id BIGINT
      )`);
      await setup.unsafe('CREATE INDEX lots_title ON lots (title)');
      await setup.unsafe(`CREATE TABLE lot_details (
        lot_id BIGINT PRIMARY KEY, auction_period TEXT, title TEXT NOT NULL, status TEXT,
        current_price DOUBLE PRECISION, description TEXT, quantity INTEGER, brand TEXT,
        model TEXT, lot_fee DOUBLE PRECISION, fetched_at BIGINT NOT NULL
      )`);
      await setup.unsafe(
        `INSERT INTO lot_details (lot_id, auction_period, title, status, current_price, description, quantity, brand, model, lot_fee, fetched_at)
         VALUES (7, '2026-10', 'Drill', 'live', 15, 'Cordless', 2, 'Acme', 'D7', 1, 1000)`,
      );
    } finally {
      await setup.close();
    }

    const store = await db.openStore(schema);
    expect(await store.lotMetadata(7)).toEqual({
      description: 'Cordless',
      quantity: 2,
      brand: 'Acme',
      model: 'D7',
    });
    const cols = [
      ...(await store.sql.unsafe(
        'SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position',
        [schema, 'lot_details'],
      )),
    ].map(r => (r as { column_name: string }).column_name);
    expect(cols).toEqual(['lot_id', 'description', 'quantity', 'brand', 'model', 'lot_fee']);
    const idx = [
      ...(await store.sql.unsafe(
        'SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname = $2',
        [schema, 'lots_title'],
      )),
    ];
    expect(idx).toEqual([]);
  });

  test('leading Quantity and trailing Lot Number/Brand are stripped from description', async () => {
    const store = await db.openStore();
    await store.saveLotDetail({
      ...raw,
      id: 10,
      description: 'Quantity: 6,\n\nImpact driver kit.\n\nLot Number: 21810009,\nBrand: Lasko,',
    });
    await store.saveLotDetail({
      ...raw,
      id: 11,
      description: 'Quantity: 24,\r\n\r\nBox of bolts.\r\n\r\nLot Number: 21810010,',
    });
    await store.saveLotDetail({
      ...raw,
      id: 12,
      description: 'Quantity: 3,\n\nLot Number: 21811735,',
    });
    await store.saveLotDetail({
      ...raw,
      id: 13,
      description: 'No boilerplate here.',
    });

    expect(await store.lotMetadata(10)).toMatchObject({
      description: 'Impact driver kit.',
      quantity: 6,
    });
    expect(await store.lotMetadata(11)).toMatchObject({
      description: 'Box of bolts.',
      quantity: 24,
    });
    expect(await store.lotMetadata(12)).toMatchObject({
      description: '',
      quantity: 3,
    });
    const noQty = await store.lotMetadata(13);
    expect(noQty?.description).toBe('No boilerplate here.');
    expect(noQty).not.toHaveProperty('quantity');

    const rows = [
      ...(await store.sql.unsafe(
        'SELECT lot_id, quantity, description FROM lot_details WHERE lot_id IN (10, 11, 12, 13) ORDER BY lot_id',
      )),
    ];
    expect(rows).toEqual([
      { lot_id: '10', quantity: 6, description: 'Impact driver kit.' },
      { lot_id: '11', quantity: 24, description: 'Box of bolts.' },
      { lot_id: '12', quantity: 3, description: '' },
      { lot_id: '13', quantity: null, description: 'No boilerplate here.' },
    ]);

    await store.replaceAll([item(10), item(13)]);
    expect((await store.lot(10))?.quantity).toBe(6);
    expect((await store.lot(13))?.quantity).toBeNull();

    const seqBefore = await store.seq();
    await store.saveLotDetail({
      ...raw,
      id: 10,
      description: 'Quantity: 8,\n\nImpact driver kit.\n\nLot Number: 21810009,\nBrand: Lasko,',
    });
    expect(await store.seq()).toBe(seqBefore);
    expect((await store.lot(10))?.quantity).toBe(6);
  });
});

const item = (id: number, title = 'Drill', fields: Partial<Lot> = {}): Lot => ({
  ...rawLot({ id, title }),
  ...fields,
});

describe('item types', () => {
  let schema: string;
  let store: Store;
  const tools = { value: 'tools' };
  const label = (
    title: string,
    type: string,
  ): [{ title: string; category: { value: string } }, string] => [{ title, category: tools }, type];
  beforeEach(async () => {
    schema = db.nextSchema();
    store = await db.openStore(schema);
    await store.replaceAll([item(1), item(2), item(3, 'Saw')]);
  });

  test('a manual correction touches every exact title match and leaves other lots alone', async () => {
    await store.saveLotTypes([label('Drill', 'battery'), label('Saw', 'saw')]);
    const before = await store.seq();
    await store.saveLotTypes([label('Drill', 'drill driver')], { manual: true });
    const changes = await store.changes(before);
    expect(new Set(changes.lots.map(l => l.id))).toEqual(new Set([1, 2]));
    expect(changes.lots.every(l => l.itemType === 'drill driver')).toBe(true);
    expect([(await store.lot(1))?.itemType, (await store.lot(3))?.itemType]).toEqual([
      'drill driver',
      'saw',
    ]);
  });

  test('corrections survive reopening, catalog refreshes and future relistings', async () => {
    await store.saveLotTypes([label('Drill', 'drill driver')], { manual: true });
    const reopened = await db.openStore(schema);
    await reopened.replaceAll([item(1, 'Drill', { current_price: 20 }), item(4)]);
    expect(
      new Set(
        (await reopened.allLots())
          .values()
          .toArray()
          .map(l => l.itemType),
      ),
    ).toEqual(new Set(['drill driver']));
    expect(await reopened.untypedItems()).toEqual([]);
  });

  test('automatic writes never replace corrections or bump their sequence', async () => {
    await store.saveLotTypes([label('Drill', 'drill driver')], { manual: true });
    const before = await store.seq();
    await store.saveLotTypes([label('Drill', 'battery')]);
    expect(await store.seq()).toBe(before);
    expect((await store.lot(1))?.itemType).toBe('drill driver');
    await store.saveLotTypes([label('Drill', 'battery'), label('Saw', 'saw')]);
    expect((await store.changes(before)).lots.map(l => l.id)).toEqual([3]);
  });

  test('the same type can be marked manual, then corrected, without an unneeded delta', async () => {
    await store.saveLotTypes([label('Drill', 'drill driver')]);
    const before = await store.seq();
    await store.saveLotTypes([label('Drill', 'drill driver')], { manual: true });
    expect(await store.seq()).toBe(before);
    await store.saveLotTypes([label('Drill', 'battery')]);
    expect(await store.seq()).toBe(before);
    await store.saveLotTypes([label('Drill', 'hammer drill')], { manual: true });
    expect((await store.lot(1))?.itemType).toBe('hammer drill');
  });

  test('common types are counted per site category', async () => {
    await store.saveLotTypes([
      label('Drill', 'drill driver'),
      label('Saw', 'saw'),
      label('Other', 'saw'),
    ]);
    expect(await store.commonTypes('tools', 5)).toEqual(['saw', 'drill driver']);
    expect(await store.commonTypes(null, 5)).toEqual([]);
  });

  test('migrates legacy (brand, model, title) and item_key item_types to mutually-exclusive columns', async () => {
    const legacySchema = db.nextSchema();
    const raw = new SQL({ url: db.url, max: 1 });
    try {
      await raw.unsafe(`CREATE SCHEMA "${legacySchema}"`);
      await raw.unsafe(`SET search_path TO "${legacySchema}"`);
      await raw.unsafe(`CREATE TABLE item_types (
        brand TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', title TEXT NOT NULL,
        type TEXT NOT NULL, category TEXT, at DOUBLE PRECISION NOT NULL, manual BOOLEAN NOT NULL DEFAULT FALSE,
        PRIMARY KEY (brand, model, title)
      )`);
      await raw.unsafe(
        `INSERT INTO item_types (brand, model, title, type, category, at, manual) VALUES
          ('dewalt', 'dcn681b', 'Old title', 'cordless stapler', 'tools', 100, TRUE),
          ('dewalt', 'dcn681b', 'New title', 'crown stapler', 'tools', 200, TRUE),
          ('ozark', 'gg10bo', 'Auto newer', 'camping heater', 'outdoor', 300, FALSE),
          ('ozark', 'gg10bo', 'Manual older', 'propane heater', 'appliances', 150, TRUE),
          ('', '', 'Generic Drill', 'drill driver', 'tools', 50, FALSE)`,
      );
    } finally {
      await raw.close();
    }

    const migrated = await db.openStore(legacySchema);
    const expected = [
      {
        brand: 'dewalt',
        model: 'dcn681b',
        title: null,
        type: 'crown stapler',
        category: 'tools',
        manual: true,
      },
      {
        brand: 'ozark',
        model: 'gg10bo',
        title: null,
        type: 'propane heater',
        category: 'appliances',
        manual: true,
      },
      {
        brand: null,
        model: null,
        title: 'Generic Drill',
        type: 'drill driver',
        category: 'tools',
        manual: false,
      },
    ];
    const readRows = async (s: Store) => [
      ...(await s.sql.unsafe(
        'SELECT brand, model, title, type, category, manual FROM item_types ORDER BY brand NULLS LAST, model NULLS LAST, title NULLS LAST',
      )),
    ];
    expect(await readRows(migrated)).toEqual(expected);
    // Mutual-exclusion CHECK constraint rejects rows with both identity and title.
    await expect(
      migrated.sql.unsafe(
        "INSERT INTO item_types (brand, model, title, type, at) VALUES ('acme', 'd1', 'Drill', 'drill', 1)",
      ),
    ).rejects.toThrow();

    // Reopening is idempotent.
    const reopened = await db.openStore(legacySchema);
    expect(await reopened.commonTypes('tools', 5)).toEqual(['crown stapler', 'drill driver']);

    // Also migrates cleanly from the intermediate item_key schema.
    const keySchema = db.nextSchema();
    const rawKey = new SQL({ url: db.url, max: 1 });
    try {
      await rawKey.unsafe(`CREATE SCHEMA "${keySchema}"`);
      await rawKey.unsafe(`SET search_path TO "${keySchema}"`);
      await rawKey.unsafe(`CREATE TABLE item_types (
        item_key TEXT PRIMARY KEY, type TEXT NOT NULL, category TEXT,
        at DOUBLE PRECISION NOT NULL, manual BOOLEAN NOT NULL DEFAULT FALSE
      )`);
      await rawKey.unsafe(
        `INSERT INTO item_types (item_key, type, category, at, manual) VALUES
          ('bm:dewalt' || E'\\n' || 'dcn681b', 'crown stapler', 'tools', 200, TRUE),
          ('bm:ozark' || E'\\n' || 'gg10bo', 'propane heater', 'appliances', 150, TRUE),
          ('title:Generic Drill', 'drill driver', 'tools', 50, FALSE)`,
      );
    } finally {
      await rawKey.close();
    }
    const migratedFromKey = await db.openStore(keySchema);
    expect(await readRows(migratedFromKey)).toEqual(expected);
  });

  test('concurrent replaceAll and updateLots serialize without colliding on seq or losing price updates', async () => {
    const store = await db.openStore();
    await store.replaceAll([rawLot({ id: 1, current_price: 10 })]);
    const before = await store.seq();
    const [seqAfterReplace, updatedCount] = await Promise.all([
      store.replaceAll([rawLot({ id: 1, current_price: 25 })]),
      store.updateLots(lots => {
        for (const lot of lots) {
          lot.groupId = 1;
        }
      }),
    ]);
    expect(updatedCount).toBe(1);
    expect(seqAfterReplace).toBe(before + 1);
    expect(await store.seq()).toBe(before + 2);
    const finalLot = await store.lot(1);
    expect(finalLot?.current_price).toBe(25);
    expect(finalLot?.groupId).toBe(1);
  });
});

describe('settings and sessions', () => {
  test('settings keep a revision; clients newer than the database get everything', async () => {
    const store = await db.openStore();
    expect(await store.putSetting('a', 1)).toBe(1);
    expect(await store.putSetting('b', { x: [1] })).toBe(2);
    expect(await store.settings(1)).toEqual({ rev: 2, values: { b: { x: [1] } } });
    expect(await store.settings(99)).toEqual({ rev: 2, values: { a: 1, b: { x: [1] } } });
    expect(await store.setting('a')).toBe(1);
    expect(await store.setting('missing')).toBeUndefined();
  });

  test('filterWords is stored in its own filter_words table with revision tracking', async () => {
    const store = await db.openStore();
    expect(await store.setting(KEYS.words)).toBeUndefined();
    expect(await store.settings()).toEqual({ rev: 0, values: {} });
    expect(await store.filterWords()).toEqual([]);

    expect(
      await store.putSetting(KEYS.words, [' batter(y|ies) ', 'iPhone\\S+', 'iPhone\\S+', '']),
    ).toBe(1);
    expect(await store.filterWords()).toEqual(['batter(y|ies)', 'iPhone\\S+']);
    expect(await store.setting(KEYS.words)).toEqual(['batter(y|ies)', 'iPhone\\S+']);
    expect(await store.settings(0)).toEqual({
      rev: 1,
      values: { filterWords: ['batter(y|ies)', 'iPhone\\S+'] },
    });
    expect(await store.settings(1)).toEqual({ rev: 1, values: {} });
    expect(await store.settings(99)).toEqual({
      rev: 1,
      values: { filterWords: ['batter(y|ies)', 'iPhone\\S+'] },
    });
    // Must live in filter_words, not in the settings blob table.
    expect(
      await store.sql.unsafe('SELECT 1 FROM settings WHERE key = $1', [KEYS.words]),
    ).toHaveLength(0);
    expect([...(await store.sql.unsafe('SELECT word FROM filter_words ORDER BY word'))]).toEqual([
      { word: 'batter(y|ies)' },
      { word: 'iPhone\\S+' },
    ]);

    expect(await store.putSetting(KEYS.words, [])).toBe(2);
    expect(await store.setting(KEYS.words)).toEqual([]);
    expect(await store.settings(1)).toEqual({ rev: 2, values: { filterWords: [] } });
  });

  test('updating normalized settings preserves extra columns on kept rows', async () => {
    const store = await db.openStore();
    await store.putSetting(KEYS.words, ['alpha', 'beta']);
    await store.sql.unsafe('ALTER TABLE filter_words ADD COLUMN note TEXT');
    await store.sql.unsafe("UPDATE filter_words SET note = 'keep me' WHERE word = 'alpha'");

    await store.putSetting(KEYS.words, ['alpha', 'gamma']);
    expect([
      ...(await store.sql.unsafe('SELECT word, note FROM filter_words ORDER BY word')),
    ]).toEqual([
      { word: 'alpha', note: 'keep me' },
      { word: 'gamma', note: null },
    ]);

    await store.putSetting(KEYS.filterTypes, ['drill', 'saw']);
    await store.sql.unsafe('ALTER TABLE filter_types ADD COLUMN note TEXT');
    await store.sql.unsafe("UPDATE filter_types SET note = 'kept' WHERE type = 'drill'");
    await store.putSetting(KEYS.filterTypes, ['drill', 'lamp']);
    expect([
      ...(await store.sql.unsafe('SELECT type, note FROM filter_types ORDER BY type')),
    ]).toEqual([
      { type: 'drill', note: 'kept' },
      { type: 'lamp', note: null },
    ]);

    await store.putSetting(KEYS.hiddenCategories, ['cat-a', 'cat-b']);
    await store.sql.unsafe('ALTER TABLE hidden_categories ADD COLUMN note TEXT');
    await store.sql.unsafe("UPDATE hidden_categories SET note = 'kept' WHERE category = 'cat-a'");
    await store.putSetting(KEYS.hiddenCategories, ['cat-a', 'cat-c']);
    expect([
      ...(await store.sql.unsafe('SELECT category, note FROM hidden_categories ORDER BY category')),
    ]).toEqual([
      { category: 'cat-a', note: 'kept' },
      { category: 'cat-c', note: null },
    ]);

    await store.replaceAll([10, 20, 30].map(id => rawLot({ id })));
    await store.putSetting(KEYS.hidden, { '10': { ts: 100 }, '20': { ts: 200 } });
    await store.sql.unsafe('ALTER TABLE hidden_lots ADD COLUMN note TEXT');
    await store.sql.unsafe("UPDATE hidden_lots SET note = 'kept' WHERE lot_id = 10");
    await store.putSetting(KEYS.hidden, { '10': { ts: 150 }, '30': { ts: 300 } });
    expect([
      ...(await store.sql.unsafe(
        'SELECT lot_id::int AS id, ts::int AS ts, note FROM hidden_lots ORDER BY lot_id',
      )),
    ]).toEqual([
      { id: 10, ts: 150, note: 'kept' },
      { id: 30, ts: 300, note: null },
    ]);

    await store.putSetting(KEYS.customCategories, [
      { id: 'c1', name: 'One', types: ['drill', 'saw'], pinnedAttrs: ['brand'] },
      { id: 'c2', name: 'Two', types: ['lamp'] },
    ]);
    await store.sql.unsafe('ALTER TABLE custom_categories ADD COLUMN note TEXT');
    await store.sql.unsafe("UPDATE custom_categories SET note = 'kept' WHERE id = 'c1'");
    await store.putSetting(KEYS.customCategories, [
      { id: 'c1', name: 'One Renamed', types: ['drill', 'router'], pinnedAttrs: ['brand'] },
    ]);
    expect([
      ...(await store.sql.unsafe('SELECT id, name, note FROM custom_categories ORDER BY id')),
    ]).toEqual([{ id: 'c1', name: 'One Renamed', note: 'kept' }]);
    expect(await store.customCategories()).toEqual([
      { id: 'c1', name: 'One Renamed', types: ['drill', 'router'], pinnedAttrs: ['brand'] },
    ]);
  });

  test('existing settings.filterWords rows migrate into filter_words on open', async () => {
    const schema = db.nextSchema();
    const raw = new SQL({ url: db.url, max: 1 });
    try {
      await raw.unsafe(`CREATE SCHEMA "${schema}"`);
      await raw.unsafe(`SET search_path TO "${schema}"`);
      await raw.unsafe('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      await raw.unsafe(
        'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL)',
      );
      await raw.unsafe("INSERT INTO meta (key, value) VALUES ('settingsRev', '10')");
      await raw.unsafe('INSERT INTO settings (key, value, rev) VALUES ($1, $2, $3)', [
        KEYS.words,
        JSON.stringify(['phone case', 'iPhone\\S+', 'phone case', ' ']),
        7,
      ]);
    } finally {
      await raw.close();
    }

    const store = await db.openStore(schema);
    expect(await store.filterWords()).toEqual(['iPhone\\S+', 'phone case']);
    expect(await store.setting(KEYS.words)).toEqual(['iPhone\\S+', 'phone case']);
    expect(await store.settings(6)).toEqual({
      rev: 10,
      values: { filterWords: ['iPhone\\S+', 'phone case'] },
    });
    expect(await store.settings(7)).toEqual({ rev: 10, values: {} });
    expect(
      await store.sql.unsafe('SELECT 1 FROM settings WHERE key = $1', [KEYS.words]),
    ).toHaveLength(0);

    // Reopening is idempotent and keeps migrated rows.
    const reopened = await db.openStore(schema);
    expect(await reopened.filterWords()).toEqual(['iPhone\\S+', 'phone case']);
  });

  test('filterTypes is stored in its own filter_types table with revision tracking', async () => {
    const store = await db.openStore();
    expect(await store.setting(KEYS.filterTypes)).toBeUndefined();
    expect(await store.settings()).toEqual({ rev: 0, values: {} });
    expect(await store.filterTypes()).toEqual([]);

    expect(await store.putSetting(KEYS.filterTypes, [' Saw ', 'drill', 'DRILL', ''])).toBe(1);
    expect(await store.filterTypes()).toEqual(['drill', 'saw']);
    expect(await store.setting(KEYS.filterTypes)).toEqual(['drill', 'saw']);
    expect(await store.settings(0)).toEqual({ rev: 1, values: { filterTypes: ['drill', 'saw'] } });
    expect(await store.settings(1)).toEqual({ rev: 1, values: {} });
    expect(await store.settings(99)).toEqual({ rev: 1, values: { filterTypes: ['drill', 'saw'] } });
    // Must live in filter_types, not in the settings blob table.
    expect(
      await store.sql.unsafe('SELECT 1 FROM settings WHERE key = $1', [KEYS.filterTypes]),
    ).toHaveLength(0);
    expect([...(await store.sql.unsafe('SELECT type FROM filter_types ORDER BY type'))]).toEqual([
      { type: 'drill' },
      { type: 'saw' },
    ]);

    expect(await store.putSetting(KEYS.filterTypes, [])).toBe(2);
    expect(await store.setting(KEYS.filterTypes)).toEqual([]);
    expect(await store.settings(1)).toEqual({ rev: 2, values: { filterTypes: [] } });
  });

  test('existing settings.filterTypes rows migrate into filter_types on open', async () => {
    const schema = db.nextSchema();
    const raw = new SQL({ url: db.url, max: 1 });
    try {
      await raw.unsafe(`CREATE SCHEMA "${schema}"`);
      await raw.unsafe(`SET search_path TO "${schema}"`);
      await raw.unsafe('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      await raw.unsafe(
        'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL)',
      );
      await raw.unsafe("INSERT INTO meta (key, value) VALUES ('settingsRev', '10')");
      await raw.unsafe('INSERT INTO settings (key, value, rev) VALUES ($1, $2, $3)', [
        KEYS.filterTypes,
        JSON.stringify(['phone case', 'Drill', 'drill']),
        8,
      ]);
    } finally {
      await raw.close();
    }

    const store = await db.openStore(schema);
    expect(await store.filterTypes()).toEqual(['drill', 'phone case']);
    expect(await store.setting(KEYS.filterTypes)).toEqual(['drill', 'phone case']);
    expect(await store.settings(7)).toEqual({
      rev: 10,
      values: { filterTypes: ['drill', 'phone case'] },
    });
    expect(await store.settings(8)).toEqual({ rev: 10, values: {} });
    expect(
      await store.sql.unsafe('SELECT 1 FROM settings WHERE key = $1', [KEYS.filterTypes]),
    ).toHaveLength(0);

    // Reopening is idempotent and keeps migrated rows.
    const reopened = await db.openStore(schema);
    expect(await reopened.filterTypes()).toEqual(['drill', 'phone case']);
  });

  test('hiddenLots is stored in its own hidden_lots table with revision tracking', async () => {
    const store = await db.openStore();
    expect(await store.setting(KEYS.hidden)).toBeUndefined();
    expect(await store.settings()).toEqual({ rev: 0, values: {} });
    expect(await store.hiddenLots()).toEqual({});
    await store.replaceAll([rawLot({ id: 101 }), rawLot({ id: 202 })]);

    const sample = {
      '101': { ts: 1_795_471_903_166 },
      '202': { ts: 1_795_471_999_000 },
    };
    expect(await store.putSetting(KEYS.hidden, sample)).toBe(1);
    expect(await store.hiddenLots()).toEqual(sample);
    expect(await store.setting(KEYS.hidden)).toEqual(sample);
    expect(await store.settings(0)).toEqual({ rev: 1, values: { hiddenLots: sample } });
    expect(await store.settings(1)).toEqual({ rev: 1, values: {} });
    expect(await store.settings(99)).toEqual({ rev: 1, values: { hiddenLots: sample } });
    // Must live in hidden_lots, not in the settings blob table.
    expect(
      await store.sql.unsafe('SELECT 1 FROM settings WHERE key = $1', [KEYS.hidden]),
    ).toHaveLength(0);
    expect([
      ...(await store.sql.unsafe('SELECT lot_id, ts FROM hidden_lots ORDER BY lot_id')),
    ]).toEqual([
      {
        lot_id: '101',
        ts: '1795471903166',
      },
      {
        lot_id: '202',
        ts: '1795471999000',
      },
    ]);

    expect(await store.putSetting(KEYS.hidden, {})).toBe(2);
    expect(await store.setting(KEYS.hidden)).toEqual({});
    expect(await store.settings(1)).toEqual({ rev: 2, values: { hiddenLots: {} } });
  });

  test('existing settings.hiddenLots rows migrate into hidden_lots on open', async () => {
    const schema = db.nextSchema();
    const raw = new SQL({ url: db.url, max: 1 });
    const legacy = {
      '42': { title: 'Old lamp', href: '/lots/2026-10-01/42', ts: 1_790_000_000_000 },
    };
    // Only open lots can be hidden, and a freshly migrated store has none.
    const expected = {};
    try {
      await raw.unsafe(`CREATE SCHEMA "${schema}"`);
      await raw.unsafe(`SET search_path TO "${schema}"`);
      await raw.unsafe('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      await raw.unsafe(
        'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL)',
      );
      await raw.unsafe("INSERT INTO meta (key, value) VALUES ('settingsRev', '12')");
      await raw.unsafe('INSERT INTO settings (key, value, rev) VALUES ($1, $2, $3)', [
        KEYS.hidden,
        JSON.stringify(legacy),
        9,
      ]);
    } finally {
      await raw.close();
    }

    const store = await db.openStore(schema);
    expect(await store.hiddenLots()).toEqual(expected);
    expect(await store.setting(KEYS.hidden)).toEqual(expected);
    expect(await store.settings(8)).toEqual({ rev: 12, values: { hiddenLots: expected } });
    expect(await store.settings(9)).toEqual({ rev: 12, values: {} });
    expect(
      await store.sql.unsafe('SELECT 1 FROM settings WHERE key = $1', [KEYS.hidden]),
    ).toHaveLength(0);

    // Reopening is idempotent and keeps migrated rows.
    const reopened = await db.openStore(schema);
    expect(await reopened.hiddenLots()).toEqual(expected);
  });

  test('hiddenCategories is stored in its own hidden_categories table with revision tracking', async () => {
    const store = await db.openStore();
    expect(await store.setting(KEYS.hiddenCategories)).toBeUndefined();
    expect(await store.settings()).toEqual({ rev: 0, values: {} });
    expect(await store.hiddenCategories()).toEqual([]);

    expect(
      await store.putSetting(KEYS.hiddenCategories, [
        ' Pets ',
        'baby-kids',
        'custom:mx86',
        'Pets',
        '',
      ]),
    ).toBe(1);
    expect(await store.hiddenCategories()).toEqual(['baby-kids', 'custom:mx86', 'Pets']);
    expect(await store.setting(KEYS.hiddenCategories)).toEqual([
      'baby-kids',
      'custom:mx86',
      'Pets',
    ]);
    expect(await store.settings(0)).toEqual({
      rev: 1,
      values: { tlxHiddenCategories: ['baby-kids', 'custom:mx86', 'Pets'] },
    });
    expect(await store.settings(1)).toEqual({ rev: 1, values: {} });
    expect(await store.settings(99)).toEqual({
      rev: 1,
      values: { tlxHiddenCategories: ['baby-kids', 'custom:mx86', 'Pets'] },
    });
    expect(
      await store.sql.unsafe('SELECT 1 FROM settings WHERE key = $1', [KEYS.hiddenCategories]),
    ).toHaveLength(0);
    expect([
      ...(await store.sql.unsafe('SELECT category FROM hidden_categories ORDER BY category')),
    ]).toEqual([{ category: 'baby-kids' }, { category: 'custom:mx86' }, { category: 'Pets' }]);

    expect(await store.putSetting(KEYS.hiddenCategories, [])).toBe(2);
    expect(await store.setting(KEYS.hiddenCategories)).toEqual([]);
    expect(await store.settings(1)).toEqual({ rev: 2, values: { tlxHiddenCategories: [] } });
  });

  test('existing settings.tlxHiddenCategories rows migrate into hidden_categories on open', async () => {
    const schema = db.nextSchema();
    const raw = new SQL({ url: db.url, max: 1 });
    try {
      await raw.unsafe(`CREATE SCHEMA "${schema}"`);
      await raw.unsafe(`SET search_path TO "${schema}"`);
      await raw.unsafe('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      await raw.unsafe(
        'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL)',
      );
      await raw.unsafe("INSERT INTO meta (key, value) VALUES ('settingsRev', '15')");
      await raw.unsafe('INSERT INTO settings (key, value, rev) VALUES ($1, $2, $3)', [
        KEYS.hiddenCategories,
        JSON.stringify(['Pets', 'baby-kids', 'custom:abc']),
        11,
      ]);
    } finally {
      await raw.close();
    }

    const store = await db.openStore(schema);
    expect(await store.hiddenCategories()).toEqual(['baby-kids', 'custom:abc', 'Pets']);
    expect(await store.setting(KEYS.hiddenCategories)).toEqual(['baby-kids', 'custom:abc', 'Pets']);
    expect(await store.settings(10)).toEqual({
      rev: 15,
      values: { tlxHiddenCategories: ['baby-kids', 'custom:abc', 'Pets'] },
    });
    expect(await store.settings(11)).toEqual({ rev: 15, values: {} });
    expect(
      await store.sql.unsafe('SELECT 1 FROM settings WHERE key = $1', [KEYS.hiddenCategories]),
    ).toHaveLength(0);

    const reopened = await db.openStore(schema);
    expect(await reopened.hiddenCategories()).toEqual(['baby-kids', 'custom:abc', 'Pets']);
  });

  test('customCategories is stored in its own normalized tables with revision tracking', async () => {
    const store = await db.openStore();
    expect(await store.setting(KEYS.customCategories)).toBeUndefined();
    expect(await store.settings()).toEqual({ rev: 0, values: {} });
    expect(await store.customCategories()).toEqual([]);

    const input = [
      {
        id: 'cat-drills',
        name: ' Drills ',
        parent: 'tools',
        types: [' Hammer Drill ', 'drill', 'DRILL', ''],
        pinnedAttrs: ['Voltage', ' chuck size ', 'voltage'],
      },
      {
        name: 'Standalone',
        types: ['drill', 'saw'],
      },
      {
        id: 'cat-group',
        name: 'Empty Parent',
        parent: 'custom:cat-drills',
        types: [],
      },
    ];
    const expected = [
      {
        id: 'cat-drills',
        name: 'Drills',
        parent: 'tools',
        types: ['drill', 'hammer drill'],
        pinnedAttrs: ['chuck size', 'voltage'],
      },
      {
        id: 'cat-group',
        name: 'Empty Parent',
        parent: 'custom:cat-drills',
        types: [],
      },
      {
        id: 'Standalone',
        name: 'Standalone',
        types: ['drill', 'saw'],
      },
    ];

    expect(await store.putSetting(KEYS.customCategories, input)).toBe(1);
    expect(await store.customCategories()).toEqual(expected);
    expect(await store.setting(KEYS.customCategories)).toEqual(expected);
    expect(await store.settings(0)).toEqual({ rev: 1, values: { tlxCustomCategories: expected } });
    expect(await store.settings(1)).toEqual({ rev: 1, values: {} });
    expect(await store.settings(99)).toEqual({ rev: 1, values: { tlxCustomCategories: expected } });

    // Must live in custom_categories + child tables, not in the settings blob table.
    expect(
      await store.sql.unsafe('SELECT 1 FROM settings WHERE key = $1', [KEYS.customCategories]),
    ).toHaveLength(0);
    expect([
      ...(await store.sql.unsafe('SELECT id, name, parent FROM custom_categories ORDER BY id')),
    ]).toEqual([
      { id: 'cat-drills', name: 'Drills', parent: 'tools' },
      { id: 'cat-group', name: 'Empty Parent', parent: 'custom:cat-drills' },
      { id: 'Standalone', name: 'Standalone', parent: null },
    ]);
    expect([
      ...(await store.sql.unsafe(
        'SELECT category_id, type FROM custom_category_types ORDER BY category_id, type',
      )),
    ]).toEqual([
      { category_id: 'cat-drills', type: 'drill' },
      { category_id: 'cat-drills', type: 'hammer drill' },
      { category_id: 'Standalone', type: 'drill' },
      { category_id: 'Standalone', type: 'saw' },
    ]);
    expect([
      ...(await store.sql.unsafe(
        'SELECT category_id, attr FROM custom_category_pinned_attrs ORDER BY category_id, attr',
      )),
    ]).toEqual([
      { category_id: 'cat-drills', attr: 'chuck size' },
      { category_id: 'cat-drills', attr: 'voltage' },
    ]);

    // Deleting a parent custom_categories row cascades to types and pinned attrs.
    await store.sql.unsafe("DELETE FROM custom_categories WHERE id = 'cat-drills'");
    expect(
      await store.sql.unsafe(
        "SELECT 1 FROM custom_category_types WHERE category_id = 'cat-drills'",
      ),
    ).toHaveLength(0);
    expect(
      await store.sql.unsafe(
        "SELECT 1 FROM custom_category_pinned_attrs WHERE category_id = 'cat-drills'",
      ),
    ).toHaveLength(0);

    expect(await store.putSetting(KEYS.customCategories, [])).toBe(2);
    expect(await store.setting(KEYS.customCategories)).toEqual([]);
    expect(await store.settings(1)).toEqual({ rev: 2, values: { tlxCustomCategories: [] } });
  });

  test('existing settings.tlxCustomCategories rows migrate into normalized tables on open', async () => {
    const schema = db.nextSchema();
    const raw = new SQL({ url: db.url, max: 1 });
    const legacy = [
      {
        id: 'apparel-shoes',
        name: 'Footwear',
        parent: 'Apparel',
        types: ['boot', 'sneaker'],
        pinnedAttrs: ['Size'],
      },
      {
        id: 'empty-cat',
        name: 'Empty',
        types: [],
      },
    ];
    const expected = [
      {
        id: 'apparel-shoes',
        name: 'Footwear',
        parent: 'Apparel',
        types: ['boot', 'sneaker'],
        pinnedAttrs: ['size'],
      },
      {
        id: 'empty-cat',
        name: 'Empty',
        types: [],
      },
    ];
    try {
      await raw.unsafe(`CREATE SCHEMA "${schema}"`);
      await raw.unsafe(`SET search_path TO "${schema}"`);
      await raw.unsafe('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      await raw.unsafe(
        'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, rev INTEGER NOT NULL)',
      );
      await raw.unsafe("INSERT INTO meta (key, value) VALUES ('settingsRev', '20')");
      await raw.unsafe('INSERT INTO settings (key, value, rev) VALUES ($1, $2, $3)', [
        KEYS.customCategories,
        JSON.stringify(legacy),
        14,
      ]);
    } finally {
      await raw.close();
    }

    const store = await db.openStore(schema);
    expect(await store.customCategories()).toEqual(expected);
    expect(await store.setting(KEYS.customCategories)).toEqual(expected);
    expect(await store.settings(13)).toEqual({
      rev: 20,
      values: { tlxCustomCategories: expected },
    });
    expect(await store.settings(14)).toEqual({ rev: 20, values: {} });
    expect(
      await store.sql.unsafe('SELECT 1 FROM settings WHERE key = $1', [KEYS.customCategories]),
    ).toHaveLength(0);

    const reopened = await db.openStore(schema);
    expect(await reopened.customCategories()).toEqual(expected);
  });

  test('catalog meta merges patches and survives odd saved values', async () => {
    const store = await db.openStore();
    expect(await store.meta()).toEqual({
      fetchedAt: null,
      pullStartedAt: null,
      count: 0,
      authed: false,
    });
    await store.setMeta('catalog', { fetchedAt: 'x', count: 3.7, authed: 1 });
    expect(await store.meta()).toEqual({
      fetchedAt: null,
      pullStartedAt: null,
      count: 3,
      authed: false,
    });
    expect((await store.writeMeta({ pullStartedAt: 5 })).pullStartedAt).toBe(5);
  });

  test('prunes expired app sessions and unhides closing lots', async () => {
    const store = await db.openStore();
    await store.addSession('old-sess');
    await store.sql.unsafe("UPDATE app_sessions SET created = 0 WHERE id = 'old-sess'");
    await store.addSession('fresh-sess');
    expect(await store.hasSession('old-sess', Duration.from({ days: 1 }))).toBe(false);
    expect(await store.hasSession('fresh-sess', Duration.from({ days: 1 }))).toBe(true);
    const remaining = [...(await store.sql.unsafe('SELECT id FROM app_sessions ORDER BY id'))] as {
      id: string;
    }[];
    expect(remaining.map(r => r.id)).toEqual(['fresh-sess']);

    await store.replaceAll([rawLot({ id: 1 }), rawLot({ id: 2 }), rawLot({ id: 3 })]);
    await store.putSetting(KEYS.hidden, { '1': { ts: 1 }, '2': { ts: 2 } });
    let revBefore = await store.settingsRev();
    await store.replaceAll([rawLot({ id: 1 }), rawLot({ id: 2 })]);
    expect(await store.settingsRev()).toBe(revBefore); // closing an unhidden lot
    await store.replaceAll([rawLot({ id: 1 })]);
    expect(await store.hiddenLots()).toEqual({ '1': { ts: 1 } });
    expect(await store.settingsRev()).toBe(revBefore + 1);

    // A client still holding the closed lot can keep syncing its hidden set,
    // e.g. hiding another lot while lots are closing.
    revBefore = await store.settingsRev();
    await store.replaceAll([rawLot({ id: 1 }), rawLot({ id: 4 })]);
    await store.putSetting(KEYS.hidden, { '1': { ts: 1 }, '2': { ts: 2 }, '4': { ts: 4 } });
    expect(await store.hiddenLots()).toEqual({ '1': { ts: 1 }, '4': { ts: 4 } });
  });

  test('attaches manual_attrs by lot_id, brand+model, and title and bumps seq via trigger', async () => {
    const store = await db.openStore();
    await store.replaceAll([
      rawLot({ id: 1, title: 'Welding Cable' }),
      rawLot({ id: 2, title: 'Cordless Drill' }),
      rawLot({ id: 3, title: 'Exact Title Item' }),
    ]);
    await store.saveLotDetail({ id: 2, brand: 'DeWalt', model: 'DCD771' });
    const seq0 = (await store.changes(0)).seq;

    // Insert manual attributes targeting lot_id, normalized (brand, model), and exact title.
    await store.sql.unsafe(
      `INSERT INTO manual_attrs (lot_id, name, value) VALUES (1, 'Wire Gauge', '1/0'), (1, 'Length', '20 ft')`,
    );
    await store.sql.unsafe(
      `INSERT INTO manual_attrs (brand, model, name, value) VALUES ('  dewalt ', 'dcd771', 'Chuck size', '1/2 in')`,
    );
    await store.sql.unsafe(
      `INSERT INTO manual_attrs (title, name, value) VALUES ('Exact Title Item', 'Color', 'Red')`,
    );

    const delta = await store.changes(seq0);
    expect(delta.seq).toBeGreaterThan(seq0);
    const byId = new Map(delta.lots.map(l => [l.id, l]));
    expect(byId.get(1)?.manualAttrs).toEqual({ 'Wire Gauge': ['1/0'], Length: ['20 ft'] });
    expect(byId.get(2)?.manualAttrs).toEqual({ 'Chuck size': ['1/2 in'] });
    expect(byId.get(3)?.manualAttrs).toEqual({ Color: ['Red'] });

    // Unchanged replaceAll must not bump seq even when manualAttrs are attached.
    const seqAfterInsert = delta.seq;
    const seqAfterPull = await store.replaceAll([
      rawLot({ id: 1, title: 'Welding Cable' }),
      rawLot({ id: 2, title: 'Cordless Drill' }),
      rawLot({ id: 3, title: 'Exact Title Item' }),
    ]);
    expect(seqAfterPull).toBe(seqAfterInsert);

    // Updating and deleting rows in SQL bumps seq and updates/clears manualAttrs.
    await store.sql.unsafe(
      `UPDATE manual_attrs SET value = '2/0' WHERE lot_id = 1 AND name = 'Wire Gauge'`,
    );
    const afterUpdate = await store.changes(seqAfterInsert);
    expect(afterUpdate.lots.map(l => l.id)).toEqual([1]);
    expect(afterUpdate.lots[0]?.manualAttrs).toEqual({ 'Wire Gauge': ['2/0'], Length: ['20 ft'] });

    await store.sql.unsafe(`DELETE FROM manual_attrs WHERE title = 'Exact Title Item'`);
    const afterDelete = await store.changes(afterUpdate.seq);
    expect(afterDelete.lots.map(l => l.id)).toEqual([3]);
    expect(afterDelete.lots[0]?.manualAttrs).toBeUndefined();

    // Target check rejects ambiguous rows.
    await expect(
      store.sql.unsafe(
        `INSERT INTO manual_attrs (lot_id, title, name, value) VALUES (1, 'Welding Cable', 'Color', 'Blue')`,
      ),
    ).rejects.toThrow();
  });

  test('manual_attrs_view supports INSERT, UPDATE, and DELETE by lot_number, lot_id, item, and title', async () => {
    const store = await db.openStore();
    await store.replaceAll([
      rawLot({ id: 10, lot_number: 'A-100', title: 'Welding Cable' }),
      rawLot({ id: 11, lot_number: 'A-101', title: 'Cordless Drill' }),
      rawLot({ id: 12, lot_number: 'A-102', title: 'Cordless Drill 2' }),
    ]);
    await store.saveLotDetail({ id: 11, brand: 'DeWalt', model: 'DCD771' });
    await store.saveLotDetail({ id: 12, brand: 'DeWalt', model: 'DCD771' });

    const meta = [
      ...(await store.sql.unsafe(
        `SELECT is_trigger_insertable_into, is_trigger_updatable, is_trigger_deletable
         FROM information_schema.views
         WHERE table_schema = current_schema() AND table_name = 'manual_attrs_view'`,
      )),
    ];
    expect(meta).toEqual([
      {
        is_trigger_insertable_into: 'YES',
        is_trigger_updatable: 'YES',
        is_trigger_deletable: 'YES',
      },
    ]);

    // Insert by lot_number (defaults to scope='lot').
    await store.sql.unsafe(
      `INSERT INTO manual_attrs_view (lot_number, name, value) VALUES ('A-100', 'Gauge', '1/0')`,
    );
    // Insert by lot_number with scope='item' resolves brand+model so both DeWalt lots get it.
    await store.sql.unsafe(
      `INSERT INTO manual_attrs_view (lot_number, scope, name, value) VALUES ('A-101', 'item', 'Chuck size', '1/2 in')`,
    );
    // Insert by lot_number with scope='item' when brand/model is missing falls back to title.
    await store.sql.unsafe(
      `INSERT INTO manual_attrs_view (lot_number, scope, name, value) VALUES ('A-100', 'item', 'Material', 'Copper')`,
    );

    const rows = [
      ...(await store.sql.unsafe(
        'SELECT scope, lot_id, lot_number, title, brand, model, name, value FROM manual_attrs_view ORDER BY id',
      )),
    ];
    expect(rows).toEqual([
      {
        scope: 'lot',
        lot_id: '10',
        lot_number: 'A-100',
        title: 'Welding Cable',
        brand: null,
        model: null,
        name: 'Gauge',
        value: '1/0',
      },
      {
        scope: 'item',
        lot_id: null,
        lot_number: null,
        title: null,
        brand: 'DeWalt',
        model: 'DCD771',
        name: 'Chuck size',
        value: '1/2 in',
      },
      {
        scope: 'title',
        lot_id: null,
        lot_number: null,
        title: 'Welding Cable',
        brand: null,
        model: null,
        name: 'Material',
        value: 'Copper',
      },
    ]);

    expect((await store.lot(10))?.manualAttrs).toEqual({ Gauge: ['1/0'], Material: ['Copper'] });
    expect((await store.lot(11))?.manualAttrs).toEqual({ 'Chuck size': ['1/2 in'] });
    expect((await store.lot(12))?.manualAttrs).toEqual({ 'Chuck size': ['1/2 in'] });

    // Promote a lot-scoped row to title scope and change its value in one UPDATE.
    await store.sql.unsafe(
      `UPDATE manual_attrs_view SET scope = 'title', value = '2/0' WHERE lot_number = 'A-100' AND name = 'Gauge'`,
    );
    expect((await store.lot(10))?.manualAttrs).toEqual({ Gauge: ['2/0'], Material: ['Copper'] });

    // DELETE through the view removes the underlying row and bumps seq.
    const seqBefore = (await store.changes(0)).seq;
    await store.sql.unsafe(`DELETE FROM manual_attrs_view WHERE name = 'Chuck size'`);
    const afterDelete = await store.changes(seqBefore);
    expect(afterDelete.lots.map(l => l.id).toSorted((a, b) => a - b)).toEqual([11, 12]);
    expect((await store.lot(11))?.manualAttrs).toBeUndefined();

    // Unknown lot_number or invalid scope raises a clear error.
    await expect(
      store.sql.unsafe(
        `INSERT INTO manual_attrs_view (lot_number, name, value) VALUES ('NOPE', 'Gauge', '12')`,
      ),
    ).rejects.toThrow();
    await expect(
      store.sql.unsafe(
        `INSERT INTO manual_attrs_view (lot_number, scope, name, value) VALUES ('A-100', 'bogus', 'Gauge', '12')`,
      ),
    ).rejects.toThrow();
  });
});

describe('normalized closed_lots and editable views', () => {
  test('migrates legacy text condition/location/category in closed_lots to lookup FKs', async () => {
    const schema = db.nextSchema();
    const raw = new SQL({ url: db.url, max: 1 });
    try {
      await raw.unsafe(`CREATE SCHEMA "${schema}"`);
      await raw.unsafe(`SET search_path TO "${schema}"`);
      await raw.unsafe('CREATE TABLE categories (value TEXT PRIMARY KEY, label TEXT)');
      await raw.unsafe('CREATE TABLE conditions (value INTEGER PRIMARY KEY, label TEXT)');
      await raw.unsafe('CREATE TABLE locations (id INTEGER PRIMARY KEY, name TEXT)');
      await raw.unsafe("INSERT INTO categories VALUES ('tools', 'Tools')");
      await raw.unsafe("INSERT INTO conditions VALUES (1, 'New'), (2, 'Like New')");
      await raw.unsafe("INSERT INTO locations VALUES (1, 'Raleigh')");
      await raw.unsafe(`CREATE TABLE closed_lots (
        id BIGINT PRIMARY KEY, title TEXT NOT NULL, auction_period TEXT, ends_at BIGINT,
        price DOUBLE PRECISION, bid_count INTEGER, sold BOOLEAN NOT NULL, final INTEGER NOT NULL,
        condition TEXT, location TEXT, category TEXT, retail DOUBLE PRECISION, thumb TEXT
      )`);
      await raw.unsafe(
        `INSERT INTO closed_lots (id, title, auction_period, ends_at, price, bid_count, sold, final, condition, location, category, retail)
         VALUES
          (10, 'Drill', 'p1', 1700000000000, 25, 4, TRUE, 1, 'New', 'Raleigh', 'tools', 100),
          (11, 'Mystery', 'p1', 1700000001000, 12, 2, TRUE, 1, 'Open Box', 'Durham', 'misc', 50)`,
      );
    } finally {
      await raw.close();
    }

    const store = await db.openStore(schema);
    const closed = (await store.closedLots()).sortBy(c => c.id);
    expect(closed).toMatchObject([
      { id: 10, condition: 'New', location: 'Raleigh', category: 'tools' },
      { id: 11, condition: 'Open Box', location: 'Durham', category: 'misc' },
    ]);
    const browse = await store.browseClosedLots({
      conditions: ['New'],
      includeFacets: true,
    });
    expect(browse.items.map(i => i.id)).toEqual([10]);
    expect(browse.facets?.conditions.map(f => f.label).toSorted()).toEqual(['New', 'Open Box']);
    expect(browse.facets?.locations.map(f => f.label)).toEqual(['Raleigh']);
    const byLoc = await store.browseClosedLots({ locations: ['Durham'], includeFacets: true });
    expect(byLoc.items.map(i => i.id)).toEqual([11]);
    expect(byLoc.facets?.locations.map(f => f.label).toSorted()).toEqual(['Durham', 'Raleigh']);

    // Reopening is idempotent.
    const reopened = await db.openStore(schema);
    expect((await reopened.closedLots()).length).toBe(2);
  });

  test('all_lots_view and lots_view combine tables and support UPDATE and DELETE via INSTEAD OF triggers', async () => {
    const store = await db.openStore();
    const openLot = rawLot({
      id: 1,
      title: 'Cordless Drill',
      category: { value: 'tools', label: 'Tools' },
      condition: { value: 1, display_name: 'New' },
      location: { id: 1, name: 'Raleigh' },
      current_price: 20,
    });
    const closedLot = rawLot({
      id: 2,
      title: 'Shop Vac',
      category: { value: 'home', label: 'Home' },
      condition: { value: 2, display_name: 'Used' },
      location: { id: 2, name: 'Anderson' },
      current_price: 35,
      status: 'sold',
    });
    await store.replaceAll([openLot, closedLot]);
    await store.replaceAll([openLot]);
    await store.finishClose(2, closedLot);

    // Both views expose trigger-based UPDATE and DELETE in information_schema.views (for DBeaver).
    const updatable = [
      ...(await store.sql.unsafe(
        `SELECT table_name, is_trigger_updatable, is_trigger_deletable
         FROM information_schema.views
         WHERE table_schema = current_schema() AND table_name IN ('all_lots_view', 'lots_view')
         ORDER BY table_name`,
      )),
    ];
    expect(updatable).toEqual([
      { table_name: 'all_lots_view', is_trigger_updatable: 'YES', is_trigger_deletable: 'YES' },
      { table_name: 'lots_view', is_trigger_updatable: 'YES', is_trigger_deletable: 'YES' },
    ]);

    // Edit details, item_type, and lot fields on an open lot through all_lots_view.
    const seqBefore = await store.seq();
    await store.sql.unsafe(
      `UPDATE all_lots_view
       SET brand = '  DeWalt ', model = 'DCD771', description = 'Brushless', quantity = 2,
           item_type = 'Drill Driver', condition = 'Used', location = 'Anderson', category = 'Home',
           current_price = 42
       WHERE id = 1`,
    );
    expect(await store.seq()).toBeGreaterThan(seqBefore);
    const [openRow] = [
      ...(await store.sql.unsafe(
        'SELECT is_open, brand, model, description, quantity, item_type, item_type_manual, condition, location, category, category_value, current_price FROM all_lots_view WHERE id = 1',
      )),
    ];
    expect(openRow).toEqual({
      is_open: true,
      brand: 'DeWalt',
      model: 'DCD771',
      description: 'Brushless',
      quantity: 2,
      item_type: 'drill driver',
      item_type_manual: true,
      condition: 'Used',
      location: 'Anderson',
      category: 'Home',
      category_value: 'home',
      current_price: 42,
    });
    // item_types row is keyed by normalized (brand, model) with title = NULL.
    const [typeRow] = [
      ...(await store.sql.unsafe(
        "SELECT brand, model, title, type, manual FROM item_types WHERE brand = 'dewalt' AND model = 'dcd771'",
      )),
    ];
    expect(typeRow).toEqual({
      brand: 'dewalt',
      model: 'dcd771',
      title: null,
      type: 'drill driver',
      manual: true,
    });

    // Edit a closed lot through all_lots_view (title-only item_type + closed status).
    const closedRevBefore = await store.closedRev();
    await store.sql.unsafe(
      `UPDATE all_lots_view
       SET item_type = 'wet dry vacuum', current_price = 50, status = 'unsold'
       WHERE id = 2`,
    );
    expect(await store.closedRev()).toBeGreaterThan(closedRevBefore);
    const [closedRowView] = [
      ...(await store.sql.unsafe(
        'SELECT is_open, item_type, item_type_manual, current_price, status, sold, final FROM all_lots_view WHERE id = 2',
      )),
    ];
    expect(closedRowView).toEqual({
      is_open: false,
      item_type: 'wet dry vacuum',
      item_type_manual: true,
      current_price: 50,
      status: 'unsold',
      sold: false,
      final: 1,
    });

    // Clearing item_type deletes the matching rule.
    await store.sql.unsafe('UPDATE all_lots_view SET item_type = NULL WHERE id = 2');
    const [cleared] = [
      ...(await store.sql.unsafe('SELECT item_type FROM all_lots_view WHERE id = 2')),
    ];
    expect(cleared).toEqual({ item_type: null });

    // Editing lots_view (including is_hidden) works and bumps settingsRev, and reflects in all_lots_view.
    const settingsBefore = await store.settingsRev();
    await store.sql.unsafe(
      `UPDATE lots_view SET is_hidden = TRUE, item_type = 'hammer drill' WHERE id = 1`,
    );
    expect(await store.settingsRev()).toBe(settingsBefore + 1);
    const [lvRow] = [
      ...(await store.sql.unsafe('SELECT is_hidden, item_type FROM lots_view WHERE id = 1')),
    ];
    expect(lvRow).toEqual({ is_hidden: true, item_type: 'hammer drill' });
    const [alvHidden] = [
      ...(await store.sql.unsafe('SELECT is_hidden FROM all_lots_view WHERE id = 1')),
    ];
    expect(alvHidden).toEqual({ is_hidden: true });

    // Toggling is_hidden directly through all_lots_view works for open lots;
    // closed lots can't be hidden.
    await store.sql.unsafe('UPDATE all_lots_view SET is_hidden = FALSE WHERE id = 1');
    await expect(
      store.sql.unsafe('UPDATE all_lots_view SET is_hidden = TRUE WHERE id = 2'),
    ).rejects.toThrow();
    expect(await store.settingsRev()).toBe(settingsBefore + 2);
    const hiddenRows = [
      ...(await store.sql.unsafe('SELECT id::integer, is_hidden FROM all_lots_view ORDER BY id')),
    ];
    expect(hiddenRows).toEqual([
      { id: 1, is_hidden: false },
      { id: 2, is_hidden: false },
    ]);

    // Reject invalid lookup values and immutable columns.
    await expect(
      store.sql.unsafe("UPDATE all_lots_view SET location = 'Mars' WHERE id = 1"),
    ).rejects.toThrow();
    await expect(
      store.sql.unsafe('UPDATE all_lots_view SET is_open = FALSE WHERE id = 1'),
    ).rejects.toThrow();

    // DELETE through all_lots_view removes the lot and cleans up orphaned lot_details.
    await store.sql.unsafe('DELETE FROM all_lots_view WHERE id = 1');
    expect(await store.lot(1)).toBeNull();
    expect(await store.hasLotDetail(1)).toBe(false);
    await store.sql.unsafe('DELETE FROM all_lots_view WHERE id = 2');
    expect(await store.closedLot(2)).toBeNull();
  });
});
