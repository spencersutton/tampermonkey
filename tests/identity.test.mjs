import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { createTestServer } from './vite.mjs';

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const vite = await createTestServer();
after(() => vite.close());
const { computeView } = await vite.ssrLoadModule('/src/app/logic/view.ts');
const { DEFAULT_VIEW, normalizeView } = await vite.ssrLoadModule('/src/app/logic/viewState.ts');
const { savedFilters } = await vite.ssrLoadModule('/src/app/logic/savedSearches.ts');
const { lots, lotBrands, lotModels, updateItemType } = await vite.ssrLoadModule(
  '/src/app/server/catalog.ts',
);
const { gridView, setView } = await vite.ssrLoadModule('/src/app/ui/state.ts');
const { applyCatalog, setItemType } = await vite.ssrLoadModule('/src/app/server/source.ts');
const { fetchClosed } = await vite.ssrLoadModule('/src/app/server/api.ts');
const { navFromUrl } = await vite.ssrLoadModule('/src/app/ui/history.ts');

const now = Date.now();
const ex = {
  filters: [],
  filterOn: false,
  removeFiltered: false,
  customCategories: [],
};
const lot = (id, fields = {}) => ({
  id,
  auction_period: 'test',
  title: 'Cordless drill',
  lot_number: `${id}`,
  brand: 'Acme',
  model: 'D-100',
  ends_at: new Date(now + 2 * 3_600_000).toISOString(),
  current_price: 10,
  category: { value: 'tools', label: 'Tools' },
  condition: { value: 3, display_name: 'Used' },
  location: { id: 1, name: 'Raleigh' },
  transfer_fee: 0,
  is_transferable: false,
  estimated_retail_price: 0,
  bid_count: 0,
  images: [],
  version: 1,
  ...fields,
});
const view = (items, changes = {}, details) =>
  computeView(items, { ...DEFAULT_VIEW, ...changes }, 'Raleigh', ex, now, details);

test('lots with the same groupId each keep their own card in the catalog view', () => {
  const items = [
    lot(1, { title: 'Cordless drill kit', groupId: 1 }),
    lot(2, { title: 'Cordless drill', groupId: 1 }),
    lot(3, { title: 'Cordless drill', model: 'D-200' }),
  ];
  const result = view(items);
  assert.deepEqual(
    result.rows.map(row => row.lot.id),
    [1, 2, 3],
  );
});

test('unified filters match exact brands, titles, and combinations with AND semantics', () => {
  const items = [
    lot(1, { title: 'Earbuds', brand: 'Sony', itemType: 'earbuds' }),
    lot(2, { title: 'Phone', brand: 'Sony Ericsson', itemType: 'phone' }),
    lot(3, { title: 'Sony speaker', brand: null, itemType: 'speaker' }),
  ];
  const result = computeView(
    items,
    DEFAULT_VIEW,
    'Raleigh',
    {
      ...ex,
      filters: [
        { id: 'b1', brand: 'sony' },
        { id: 't1', title: 'sony' },
      ],
      filterOn: true,
    },
    now,
  );
  assert.deepEqual(
    result.rows.filter(row => row.matched).map(row => row.lot.id),
    [1, 3],
  );
  assert.equal(result.matchCounts.get('b1'), 1);
  assert.equal(result.matchCounts.get('t1'), 1);
  assert.equal(result.matchedTotal, 2);
});

test('live identity changes re-sort by brand/model without a price update', () => {
  lots.value = new Map([
    [10, lot(10, { title: 'Zebra tool', brand: undefined, model: undefined })],
    [11, lot(11, { title: 'Apple tool', brand: undefined, model: undefined })],
  ]);
  lotBrands.value = new Map();
  lotModels.value = new Map();
  setView({ ...DEFAULT_VIEW, sort: 'brand-model-asc' });
  assert.deepEqual(
    gridView.value.rows.map(row => row.lot.id),
    [11, 10],
  );
  lotBrands.value = new Map([
    [10, 'Acme'],
    [11, 'Zeta'],
  ]);
  lotModels.value = new Map([
    [10, 'D-2'],
    [11, 'D-3'],
  ]);
  assert.deepEqual(
    gridView.value.rows.map(row => row.lot.id),
    [10, 11],
  );
});

test('brand/model sort uses natural model order, title fallback, and persists in views and URLs', () => {
  const items = [
    lot(1, { title: 'Z', model: 'D-10' }),
    lot(2, { title: 'Y', model: 'D-2' }),
    lot(3, { title: 'Aardvark', model: null }),
    lot(4, { title: 'A', brand: 'Zeta' }),
  ];
  const settings = { sort: 'brand-model-asc' };
  assert.deepEqual(
    view(items, settings).rows.map(row => row.lot.id),
    [3, 2, 1, 4],
  );
  assert.deepEqual(
    view(items, { sort: 'title-asc' }).rows.map(row => row.lot.id),
    [4, 3, 2, 1],
  );
  const saved = normalizeView(savedFilters({ ...DEFAULT_VIEW, ...settings }));
  assert.equal(saved.sort, settings.sort);
  assert.equal(navFromUrl('?sort=brand-model-asc').view.sort, settings.sort);
});

test('title-asc and title-desc sort alphabetically by title regardless of itemType', () => {
  const items = [
    lot(1, { title: 'Zebra saw', itemType: 'appliance' }),
    lot(2, { title: 'Apple drill', itemType: 'tool' }),
    lot(3, { title: 'Mango lamp', itemType: undefined }),
  ];
  assert.deepEqual(
    view(items, { sort: 'title-asc' }).rows.map(row => row.lot.id),
    [2, 3, 1],
  );
  assert.deepEqual(
    view(items, { sort: 'title-desc' }).rows.map(row => row.lot.id),
    [1, 3, 2],
  );
});

test('item-type corrections apply to exactly the lots the server names', () => {
  lots.value = new Map([
    [20, lot(20)],
    [21, lot(21)],
    [23, lot(23, { brand: undefined, model: undefined })],
  ]);
  updateItemType([20, 23, 99], 'driver');
  assert.equal(lots.value.get(20).itemType, 'driver');
  assert.equal(lots.value.get(21).itemType, undefined);
  assert.equal(lots.value.get(23).itemType, 'driver');
  assert.equal(lots.value.has(99), false);
});

test('item-type sort orders by type, brand, model (unassigned last) and uses ending time for ties', () => {
  const items = [
    lot(1, { itemType: 'Saw', brand: 'DeWalt', model: 'DCS570' }),
    lot(2, {
      itemType: 'drill',
      brand: 'Milwaukee',
      model: '2804',
      ends_at: new Date(now + 1 * 3_600_000).toISOString(),
    }),
    lot(3, {
      itemType: 'Drill',
      brand: 'DeWalt',
      model: 'DCD996',
      ends_at: new Date(now + 1 * 3_600_000).toISOString(),
    }),
    lot(4, {
      itemType: 'drill',
      brand: 'DeWalt',
      model: 'DCD771',
      ends_at: new Date(now + 4 * 3_600_000).toISOString(),
    }),
    lot(5, {
      itemType: 'drill',
      brand: 'DeWalt',
      model: null,
      ends_at: new Date(now + 2 * 3_600_000).toISOString(),
    }),
    lot(6, {
      itemType: 'drill',
      brand: null,
      model: null,
      ends_at: new Date(now + 3 * 3_600_000).toISOString(),
    }),
    lot(7, {
      itemType: 'drill',
      brand: null,
      model: null,
      ends_at: new Date(now + 1 * 60_000).toISOString(),
    }),
    lot(8, { brand: 'Bosch', model: 'GSR18', ends_at: new Date(now + 1 * 60_000).toISOString() }),
    lot(9, {
      itemType: '',
      brand: null,
      model: null,
      ends_at: new Date(now + 2 * 60_000).toISOString(),
    }),
  ];
  const settings = { sort: 'item-type-asc' };
  assert.deepEqual(
    view(items, settings).rows.map(row => row.lot.id),
    [4, 3, 5, 2, 7, 6, 1, 8, 9],
  );
  assert.equal(normalizeView(savedFilters({ ...DEFAULT_VIEW, ...settings })).sort, settings.sort);
  assert.equal(navFromUrl('?sort=item-type-asc').view.sort, settings.sort);
});

test('item-type corrections immediately reorder the grid when sorting by item type', () => {
  lots.value = new Map([
    [60, lot(60, { itemType: 'saw' })],
    [61, lot(61, { itemType: 'drill', model: 'D-200' })],
  ]);
  setView({ ...DEFAULT_VIEW, sort: 'item-type-asc' });
  assert.deepEqual(
    gridView.value.rows.map(row => row.lot.id),
    [61, 60],
  );
  updateItemType([60], 'battery');
  assert.deepEqual(
    gridView.value.rows.map(row => row.lot.id),
    [60, 61],
  );
});

test('review-desc sort orders by rating, then review count, with unreviewed lots last by end time', async () => {
  const { reviewMapKey } = await vite.ssrLoadModule('/src/shared/reviews.ts');
  const { setReviews } = await vite.ssrLoadModule('/src/app/server/reviews.ts');
  const items = [
    lot(70, {
      brand: 'DeWalt',
      model: 'DCH172B',
      ends_at: new Date(now + 5 * 3_600_000).toISOString(),
    }),
    lot(71, {
      brand: 'Milwaukee',
      model: '49-66-7025',
      ends_at: new Date(now + 4 * 3_600_000).toISOString(),
    }),
    lot(72, {
      brand: 'Unbranded',
      model: 'HT1912',
      ends_at: new Date(now + 3 * 3_600_000).toISOString(),
    }),
    lot(73, {
      brand: 'RYOBI',
      model: 'P21011K',
      ends_at: new Date(now + 2 * 3_600_000).toISOString(),
    }),
    lot(74, {
      brand: 'NoReview',
      model: 'XYZ',
      ends_at: new Date(now + 1 * 3_600_000).toISOString(),
    }),
  ];
  const rev = (rating, reviewCount) => ({
    rating,
    reviewCount,
    source: 'homedepot.com',
    url: 'https://www.homedepot.com/p/x/1',
    matchedTitle: 'Test',
    fetchedAt: now,
  });
  setReviews({
    enabled: true,
    reviews: {
      [reviewMapKey('dewalt', 'dch172b')]: rev(4.5, 100),
      [reviewMapKey('milwaukee', '49-66-7025')]: rev(4.5, 500),
      [reviewMapKey('', 'ht1912')]: rev(4.8, 12),
    },
  });
  lots.value = new Map(items.map(item => [item.id, item]));
  setView({ ...DEFAULT_VIEW, sort: 'review-desc' });
  assert.deepEqual(
    gridView.value.rows.map(row => row.lot.id),
    [72, 71, 70, 74, 73],
  );
  assert.equal(
    normalizeView(savedFilters({ ...DEFAULT_VIEW, sort: 'review-desc' })).sort,
    'review-desc',
  );
  assert.equal(navFromUrl('?sort=review-desc').view.sort, 'review-desc');
});

test('identity correction survives stale polls without leaking to another model', async t => {
  const items = [lot(30), lot(31, { title: 'Another listing' }), lot(32, { model: 'D-200' })];
  lots.value = new Map(items.map(item => [item.id, item]));
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ lotIds: [30, 31], itemType: 'driver', seq: 5 }),
  );
  await setItemType(30, 'driver');
  const poll = seq =>
    applyCatalog({
      seq,
      full: true,
      ids: null,
      now: Date.now(),
      nextPullAt: Date.now(),
      meta: { fetchedAt: 0 },
      progress: null,
      error: null,
      lots: items,
    });
  poll(4);
  assert.equal(lots.value.get(31).itemType, 'driver');
  assert.equal(lots.value.get(32).itemType, undefined);
  poll(5);
});

test('closed pages keep cached identity and past-price updates beat stale price versions', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      count: 1,
      results: [
        {
          lot_id: 50,
          title: 'Different description',
          brand: 'Acme',
          model: 'D-100',
          relisted: [1],
        },
      ],
    }),
  );
  const [closed] = await fetchClosed('lost', () => {});
  assert.deepEqual([closed.brand, closed.model, closed.relisted], ['Acme', 'D-100', [1]]);
  lots.value = new Map([[1, lot(1, { version: 10, current_price: 50 })]]);
  applyCatalog({
    seq: 10,
    full: true,
    ids: null,
    now: Date.now(),
    nextPullAt: Date.now(),
    meta: { fetchedAt: 0 },
    progress: null,
    error: null,
    lots: [{ ...lot(1), ends_at: new Date(now).toISOString(), pastCloses: { n: 1, recent: [] } }],
  });
  assert.equal(lots.value.get(1).current_price, 50);
  assert.equal(lots.value.get(1).pastCloses.n, 1);
});
