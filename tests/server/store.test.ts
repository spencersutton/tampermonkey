// The store (src/server/store.ts).
import { beforeEach, describe, expect, test } from 'bun:test';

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

  test('a pull never undoes newer prices or account changes saved while it ran', async () => {
    const page = (fields: Partial<Lot>) =>
      rawLot({ id: 1, title: 'Item 1', version: 5, current_price: 10, ...fields });
    await store.replaceAll([page({ is_watchlisted: false })]);
    await store.writeMeta({ pullStartedAt: Date.now() - 1000 }); // a pull starts...
    // ...a bid lands meanwhile (newer version, and now watchlisted with a standing)...
    await store.patchLot(1, {
      version: 7,
      current_price: 15,
      your_standing: { is_leading: true, your_max_bid: 20 },
      is_watchlisted: true,
      has_bid: true,
    });
    // ...and the pull stores the page it fetched before that.
    await store.replaceAll([page({ is_watchlisted: false })]);
    expect(await store.lot(1)).toMatchObject({
      version: 7,
      current_price: 15,
      is_watchlisted: true,
      has_bid: true,
      your_standing: { is_leading: true, your_max_bid: 20 },
    });

    // The next pull starts after the change, so its pages win again.
    await store.writeMeta({ pullStartedAt: Date.now() + 1 });
    await store.replaceAll([page({ version: 8, current_price: 16, is_watchlisted: false })]);
    expect(await store.lot(1)).toMatchObject({
      version: 8,
      current_price: 16,
      is_watchlisted: false,
    });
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

  test('details require a parent lot and are deleted with it', async () => {
    await expect(store.saveLotDetail({ id: 4 })).rejects.toThrow('lot_details_lot_id_fkey');
    await store.saveLotDetail({ id: 1, brand: 'Cached' });
    await store.sql`DELETE FROM lots WHERE id = 1`;
    expect(await store.hasLotDetail(1)).toBe(false);
  });

  test('cached details survive a closed lot returning to the catalog', async () => {
    await store.finishClose(4, rawLot({ id: 4, title: 'Corrected' }));
    const before = await store.seq();
    await store.saveLotDetail({ id: 4, brand: 'Already cached' });
    expect(await store.seq()).toBe(before);
    await store.replaceAll([...lots, rawLot({ id: 4 })]);
    expect(byId((await store.changes(0)).lots).get(4)).toMatchObject({
      brand: 'Already cached',
      title: 'Corrected',
    });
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

  test('leading Quantity and trailing Lot Number/Brand are stripped from description', async () => {
    const store = await db.openStore();
    await store.replaceAll([10, 11, 12, 13].map(id => item(id)));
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

  test('concurrent saves to different settings each get their own revision', async () => {
    const store = await db.openStore();
    const revs = await Promise.all([
      store.putSetting('a', 1),
      store.putSetting(KEYS.words, ['saw']),
      store.patchSetting(KEYS.filterTypes, { put: [['drill', 'drill']], remove: [] }),
      store.putSetting('b', 2),
    ]);
    const numbers = revs.map(r => (typeof r === 'number' ? r : r.rev));
    expect(numbers.toSorted()).toEqual([1, 2, 3, 4]);
    // A device that synced up to any of them still hears about the later ones.
    expect(Object.keys((await store.settings(2)).values).length).toBe(2);
  });

  test('patches merge into the current value and reply with it as saved', async () => {
    const store = await db.openStore();
    await store.replaceAll([rawLot({ id: 1 }), rawLot({ id: 2 }), rawLot({ id: 3 })]);
    await store.putSetting(KEYS.hidden, { 1: { ts: 1 }, 2: { ts: 2 } });
    // Two devices that both saw lots 1 and 2 hidden: one unhides 1, the other hides 3.
    const [a, b] = await Promise.all([
      store.patchSetting(KEYS.hidden, { put: [], remove: ['1'] }),
      store.patchSetting(KEYS.hidden, {
        put: [
          ['3', { ts: 3 }],
          ['99', { ts: 9 }],
        ],
        remove: [],
      }),
    ]);
    expect(a.value).toEqual({ 2: { ts: 2 } });
    expect(b.value).toEqual({ 2: { ts: 2 }, 3: { ts: 3 } }); // 99 isn't an open lot
    expect(await store.hiddenLots()).toEqual({ 2: { ts: 2 }, 3: { ts: 3 } });
    expect(b.rev).toBe(a.rev + 1);
    let checked: unknown;
    await expect(
      store.patchSetting(KEYS.words, { value: 'bad' }, v => {
        checked = v;
        throw new Error('rejected');
      }),
    ).rejects.toThrow('rejected');
    expect(checked).toBe('bad');
    expect(await store.setting(KEYS.words)).toBeUndefined();
  });

  test('a batch of patches saves every key under one revision, or none', async () => {
    const store = await db.openStore();
    await store.putSetting('a', 1);
    const res = await store.patchSettings([
      [KEYS.words, { value: ['saw'] }],
      [KEYS.filterTypes, { put: [['drill', 'drill']], remove: [] }],
      ['view', { value: { search: 'x' } }],
    ]);
    expect(res).toEqual({
      rev: 2,
      values: { [KEYS.words]: ['saw'], [KEYS.filterTypes]: ['drill'], view: { search: 'x' } },
    });
    expect(Object.keys((await store.settings(1)).values).toSorted()).toEqual(
      [KEYS.filterTypes, KEYS.words, 'view'].toSorted(),
    );
    await expect(
      store.patchSettings(
        [
          ['b', { value: 2 }],
          [KEYS.words, { value: 'bad' }],
        ],
        (key, v) => {
          if (key === KEYS.words && !Array.isArray(v)) {
            throw new Error('rejected');
          }
        },
      ),
    ).rejects.toThrow('rejected');
    expect(await store.setting('b')).toBeUndefined();
    expect(await store.settingsRev()).toBe(2);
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

describe('combined lots table and editable views', () => {
  test('regex_filter_view reports each matching filter on open lots only', async () => {
    const store = await db.openStore();
    const drill = rawLot({ id: 1, title: 'ACME Drill (Gold)' });
    const other = rawLot({ id: 2, title: 'Drilling' });
    await store.replaceAll([drill, other, rawLot({ id: 3, title: 'Drill' })]);
    await store.replaceAll([drill, other]);
    await store.saveLotDetail({ id: 1, brand: ' Acme ' });
    await store.saveLotDetail({ id: 2, brand: 'Acme Tools' });
    await store.sql.unsafe(String.raw`INSERT INTO filter_words VALUES
      ('acme'), ('drill'), ('\(Gold\)'), ('acme\b.+tools'), ('['), (' ')`);
    const rows = await store.sql.unsafe(
      'SELECT id::int, word, title_match, brand_match FROM regex_filter_view',
    );
    expect([...rows]).toHaveLength(4);
    expect([...rows]).toEqual(
      expect.arrayContaining([
        { id: 1, word: 'acme', title_match: true, brand_match: true },
        { id: 1, word: 'drill', title_match: true, brand_match: false },
        { id: 1, word: '\\(Gold\\)', title_match: true, brand_match: false },
        { id: 2, word: 'acme\\b.+tools', title_match: false, brand_match: true },
      ]),
    );
  });

  test('regex matches track filter edits, lot changes and closures without a refresh', async () => {
    const store = await db.openStore();
    const matches = async () => {
      const rows = await store.sql.unsafe<{ word: string }[]>(
        'SELECT word FROM regex_filter_view ORDER BY word',
      );
      return rows.map(row => row.word);
    };
    await store.sql.unsafe("INSERT INTO filter_words VALUES ('drill'), ('acme')");
    const lot = rawLot({ id: 1, title: 'Drill' });
    await store.replaceAll([lot]);
    expect(await matches()).toEqual(['drill']);
    await store.saveLotDetail({ id: 1, brand: 'Acme' });
    expect(await matches()).toEqual(['acme', 'drill']);
    await store.sql.unsafe("UPDATE filter_words SET word = 'saw' WHERE word = 'drill'");
    expect(await matches()).toEqual(['acme']);
    await store.sql.unsafe("UPDATE lots SET title = 'Saw' WHERE id = 1");
    expect(await matches()).toEqual(['acme', 'saw']);
    await store.sql.unsafe("UPDATE lot_details SET brand = 'Other' WHERE lot_id = 1");
    expect(await matches()).toEqual(['saw']);
    await store.sql.unsafe("DELETE FROM filter_words WHERE word = 'saw'");
    expect(await matches()).toEqual([]);
    await store.sql.unsafe("INSERT INTO filter_words VALUES ('saw')");
    expect(await matches()).toEqual(['saw']);
    await store.sql.unsafe('TRUNCATE filter_words');
    expect(await matches()).toEqual([]);
    await store.sql.unsafe("INSERT INTO filter_words VALUES ('saw')");
    await store.replaceAll([]);
    expect(await store.sql.unsafe('SELECT * FROM regex_filter_cache')).toHaveLength(0);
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
