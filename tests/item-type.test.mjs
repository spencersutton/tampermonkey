import assert from 'node:assert/strict';
import { after, afterEach, test } from 'node:test';

import { createTestServer } from './vite.mjs';

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const originalFetch = globalThis.fetch;
const vite = await createTestServer();
after(() => vite.close());
afterEach(() => {
  globalThis.fetch = originalFetch;
  applyCatalog(reply(1000, []));
});
const { lots, updateItemType } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
const { applyCatalog, setItemType } = await vite.ssrLoadModule('/src/app/server/source.ts');
const { computeFacets } = await vite.ssrLoadModule('/src/app/logic/facets.ts');

const lot = (id, title, itemType, fields = {}) => ({
  id,
  title,
  itemType,
  version: 1,
  current_price: 10,
  firstSeenAt: 5,
  ends_at: new Date(2000).toISOString(),
  category: { value: 'tools', label: 'Tools' },
  condition: { value: 1, display_name: 'New' },
  location: { id: 1, name: 'Raleigh' },
  ...fields,
});
const catalogLot = (id, title, itemType, fields = {}) => {
  const raw = lot(id, title, itemType, fields);
  return {
    ...raw,
    ends_at: new Date(2000).toISOString(),
    firstSeenAt: 5,
  };
};
const reply = (seq, rows, fields = {}) => ({
  seq,
  full: true,
  ids: null,
  lots: rows,
  now: Date.now(),
  nextPullAt: Date.now(),
  meta: { fetchedAt: 0, pullStartedAt: 0, count: rows.length, authed: false },
  progress: null,
  error: null,
  ...fields,
});

test('manual attribute additions and deletions survive older polls and save replies', async () => {
  const { addManualAttr, deleteManualAttr } = await vite.ssrLoadModule('/src/app/server/source.ts');
  const drill = lot(1, 'Drill', 'driver');
  const manualAttrs = { Color: ['Red'] };
  applyCatalog(reply(1, [drill]));
  globalThis.fetch = async (_path, init) =>
    Response.json(
      init.method === 'POST'
        ? { seq: 3, lots: [{ id: 1, manualAttrs }] }
        : { seq: 4, lots: [{ id: 1, manualAttrs: null }] },
    );
  await addManualAttr(1, 'Color', 'Red');
  applyCatalog(reply(2, [drill]));
  assert.deepEqual(lots.peek().get(1).manualAttrs, manualAttrs);
  await deleteManualAttr(1, 'Color', 'Red');
  applyCatalog(reply(3, [{ ...drill, manualAttrs }]));
  assert.equal(lots.peek().get(1).manualAttrs, undefined);
  applyCatalog(reply(4, [drill]));
  await addManualAttr(1, 'Color', 'Red');
  assert.equal(lots.peek().get(1).manualAttrs, undefined);
  applyCatalog(reply(5, [{ ...drill, manualAttrs }]));
  assert.deepEqual(lots.peek().get(1).manualAttrs, manualAttrs);
});

test('lot info edits update title, brand, model, and metadata immediately and survive older polls', async () => {
  const { setLotInfo } = await vite.ssrLoadModule('/src/app/server/source.ts');
  const { lotBrands, lotModels } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
  const drill = lot(1, 'Old Drill', 'drill', {
    brand: 'DeWalt',
    model: 'DCD771',
    version: 5,
    current_price: 40,
  });
  applyCatalog(reply(1, [drill]));
  assert.equal(lotBrands.peek().get(1), 'DeWalt');
  assert.equal(lotModels.peek().get(1), 'DCD771');

  const updated = {
    ...drill,
    title: 'New Drill',
    brand: 'Milwaukee',
    model: '2804-20',
    version: 3,
    current_price: 20,
  };
  globalThis.fetch = async () =>
    Response.json({
      id: 1,
      title: 'New Drill',
      brand: 'Milwaukee',
      model: '2804-20',
      lot: updated,
      seq: 3,
    });
  await setLotInfo(1, 'New Drill', 'Milwaukee', '2804-20');

  // Title, brand & model updated, while newer live price/version preserved.
  assert.equal(lots.peek().get(1).title, 'New Drill');
  assert.equal(lots.peek().get(1).brand, 'Milwaukee');
  assert.equal(lots.peek().get(1).model, '2804-20');
  assert.equal(lots.peek().get(1).current_price, 40);
  assert.equal(lotBrands.peek().get(1), 'Milwaukee');
  assert.equal(lotModels.peek().get(1), '2804-20');

  // An older in-flight poll (seq 2 < 3) must not revert the edit.
  applyCatalog(reply(2, [drill]));
  assert.equal(lots.peek().get(1).title, 'New Drill');
  assert.equal(lotBrands.peek().get(1), 'Milwaukee');
  assert.equal(lotModels.peek().get(1), '2804-20');

  // Clearing brand and model to null updates lots, lotBrands, and lotModels.
  globalThis.fetch = async () =>
    Response.json({
      id: 1,
      title: 'New Drill',
      brand: null,
      model: null,
      lot: { ...updated, brand: null, model: null },
      seq: 4,
    });
  await setLotInfo(1, 'New Drill', null, null);
  assert.equal(lots.peek().get(1).brand, null);
  assert.equal(lots.peek().get(1).model, null);
  assert.equal(lotBrands.peek().get(1), null);
  assert.equal(lotModels.peek().get(1), null);
});

test('title corrections replace the catalog Map and update item type counts immediately', () => {
  lots.value = new Map(
    [
      catalogLot(1, 'Drill', 'battery'),
      catalogLot(2, 'Drill', 'battery'),
      catalogLot(3, 'Saw', 'saw'),
      catalogLot(4, 'DRILL', 'battery'),
    ].map(l => [l.id, l]),
  );
  const previous = lots.peek();
  updateItemType([1, 2], 'drill driver');
  assert.notEqual(lots.peek(), previous);
  assert.deepEqual(
    lots
      .peek()
      .values()
      .toArray()
      .map(l => l.itemType),
    ['drill driver', 'drill driver', 'saw', 'battery'],
  );
  assert.equal(previous.get(1).itemType, 'battery');
  assert.equal(
    computeFacets(lots.peek().values(), 1000).types.find(f => f.value === 'drill driver').count,
    2,
  );
});

test('server type corrections win over a newer websocket price version, including explicit type resets', () => {
  lots.value = new Map([[1, catalogLot(1, 'Drill', 'battery', { version: 9, current_price: 42 })]]);
  applyCatalog(reply(2, [lot(1, 'Drill', 'drill driver', { firstSeenAt: 7 })]));
  assert.equal(lots.peek().get(1).current_price, 42);
  assert.equal(lots.peek().get(1).version, 9);
  assert.equal(lots.peek().get(1).firstSeenAt, 7);
  assert.equal(lots.peek().get(1).itemType, 'drill driver');
  applyCatalog(reply(3, [lot(1, 'Drill', undefined)]));
  assert.equal(lots.peek().get(1).itemType, undefined);
});

test('delta replies retain unchanged lots, delete missing ids, and preserve the Map on no-op polls', () => {
  applyCatalog(reply(1, [lot(1, 'Drill', 'drill'), lot(2, 'Saw', 'saw')]));
  const previous = lots.peek();
  applyCatalog(reply(2, [], { full: false, ids: [1, 2] }));
  assert.equal(lots.peek(), previous);
  applyCatalog(reply(3, [lot(3, 'Hammer', 'hammer')], { full: false, ids: [1, 3] }));
  assert.deepEqual([...lots.peek().keys()], [1, 3]);
  assert.equal(lots.peek().get(1), previous.get(1));
  assert.equal(previous.has(2), true);
});

test('saving uses the guarded endpoint and applies the canonical server response to the lots it names', async () => {
  lots.value = new Map(
    [catalogLot(1, 'Drill', 'battery'), catalogLot(2, 'Drill', 'battery')].map(l => [l.id, l]),
  );
  globalThis.fetch = async (path, init) => {
    assert.equal(path, '/api/item-type');
    assert.equal(init.method, 'PUT');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.headers['X-TLX-Client'], '1');
    assert.equal(init.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(init.body), { lotId: 1, itemType: 'Drill Driver' });
    return Response.json({ lotIds: [1, 2], itemType: 'drill driver', seq: 5 });
  };
  assert.equal(await setItemType(1, 'Drill Driver'), 'drill driver');
  assert.equal(lots.peek().get(2).itemType, 'drill driver');
  applyCatalog(reply(4, [lot(1, 'Drill', 'battery'), lot(2, 'Drill', 'battery')]));
  assert.equal(lots.peek().get(1).itemType, 'drill driver');
  applyCatalog(reply(5, [lot(1, 'Drill', 'drill driver'), lot(2, 'Drill', 'drill driver')]));
  applyCatalog(reply(6, [lot(1, 'Drill', 'hammer drill'), lot(2, 'Drill', 'hammer drill')]));
  assert.equal(lots.peek().get(1).itemType, 'hammer drill');
});

test('failed saves surface the API error or connection failure and leave item types unchanged', async () => {
  lots.value = new Map([[1, catalogLot(1, 'Drill', 'battery')]]);
  globalThis.fetch = async () => Response.json({ error: 'No such catalog lot' }, { status: 404 });
  await assert.rejects(setItemType(1, 'drill'), /No such catalog lot/);
  assert.equal(lots.peek().get(1).itemType, 'battery');
  globalThis.fetch = async () => {
    throw new TypeError('offline');
  };
  await assert.rejects(setItemType(1, 'drill'), /Can’t reach the tlx server/);
  assert.equal(lots.peek().get(1).itemType, 'battery');
});
