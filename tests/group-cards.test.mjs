// Same-item listings for the lot detail popup (src/app/logic/grouping.ts).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { rawLot } from './raw-lot.mjs';
import { createTestServer } from './vite.mjs';

const vite = await createTestServer();
after(() => vite.close());
const {
  sameItemListings,
  isGroupedSort,
  pickGroupTitle,
  pickGroupRetailPrice,
  groupGridRows,
  nextLedgerSort,
  sortLedgerRows,
} = await vite.ssrLoadModule('/src/app/logic/grouping.ts');
const { makeRow } = await vite.ssrLoadModule('/src/app/logic/rows.ts');
const { toggleLotIdFilters } = await vite.ssrLoadModule('/src/shared/filters.ts');
const { conditionTone, dealTone } = await vite.ssrLoadModule('/src/app/ui/LotCard.tsx');
const { LocationText } = await vite.ssrLoadModule('/src/app/ui/LotInfo.tsx');

const NOW = Date.UTC(2026, 6, 1, 12, 0, 0);
const EX = {
  filters: [],
  filterOn: false,
  removeFiltered: false,
  customCategories: [],
};

function lot(id, fields = {}) {
  return rawLot({
    id,
    lot_number: `L-${id}`,
    title: `Item ${id}`,
    current_price: 10 + id,
    ends_at: new Date(NOW + (100 + id) * 60_000).toISOString(),
    ...fields,
  });
}

test('sameItemListings orders matching open lots by condition, then total cost, pickup-only last', () => {
  const cond = (value, label) => ({ condition: { value, display_name: label } });
  const items = [
    lot(1, { title: 'Drill as-is', ...cond(4, 'As-is'), current_price: 2, groupId: 1 }),
    lot(2, { title: 'Drill used', ...cond(3, 'Used'), current_price: 5, groupId: 1 }),
    lot(3, { title: 'Drill like new', ...cond(2, 'Like New'), current_price: 30, groupId: 1 }),
    lot(4, { title: 'Drill new', ...cond(1, 'New'), current_price: 40, groupId: 1 }),
    lot(5, { title: 'Drill new cheap', ...cond(1, 'New'), current_price: 35, groupId: 1 }),
    lot(6, {
      title: 'Drill pickup only',
      ...cond(1, 'New'),
      current_price: 1,
      location: { id: 2, name: 'Durham' },
      is_transferable: false,
      groupId: 1,
    }),
    lot(7, { title: 'Other item', groupId: 7 }),
  ];

  const group = sameItemListings(items[0], items, 'Raleigh', EX, NOW);
  assert.deepEqual(
    group.map(r => r.lot.title),
    [
      'Drill new cheap',
      'Drill new',
      'Drill like new',
      'Drill used',
      'Drill as-is',
      'Drill pickup only',
    ],
  );
  assert.deepEqual(sameItemListings(items[6], items, 'Raleigh', EX, NOW), []);
});

test('sameItemListings includes bid-on lots, skips closed/hidden/"[x] lot" items, and returns empty when alone', () => {
  const items = [
    lot(1, { current_price: 30, groupId: 1 }),
    lot(2, { current_price: 10, has_bid: true, groupId: 1 }),
    lot(3, { current_price: 5, groupId: 1 }),
    lot(4, { current_price: 1, ends_at: new Date(NOW - 1000).toISOString(), groupId: 1 }),
    lot(5, { itemType: 'tool lot', groupId: 5 }),
    lot(6, { itemType: 'tool lot', groupId: 5 }),
  ];
  const ex = {
    ...EX,
    filters: [{ id: 'lot:3', lotId: 3 }],
    filterOn: true,
    removeFiltered: true,
  };

  // Lot 3 matches a filter (with removeFiltered on), lot 4 is closed; lots 1 and 2 remain (bid-on lot included).
  assert.deepEqual(
    sameItemListings(items[0], items, 'Raleigh', ex, NOW).map(r => r.lot.id),
    [2, 1],
  );
  // Opening the hidden lot itself still lists it alongside open siblings.
  assert.deepEqual(
    sameItemListings(items[2], items, 'Raleigh', ex, NOW).map(r => r.lot.id),
    [3, 2, 1],
  );
  // "[x] lot" item types never group.
  assert.deepEqual(sameItemListings(items[4], items, 'Raleigh', ex, NOW), []);
});

test('isGroupedSort enables grouping only for sorts that cluster identical items', () => {
  for (const sort of [
    'brand-model-asc',
    'item-type-asc',
    'retail-desc',
    'title-asc',
    'title-desc',
  ]) {
    assert.equal(isGroupedSort(sort), true, sort);
  }
  for (const sort of [
    'relevance',
    'ending-soonest',
    'newly-listed',
    'total-asc',
    'total-desc',
    'retail-pct-asc',
    'random',
  ]) {
    assert.equal(isGroupedSort(sort), false, sort);
  }
});

test('pickGroupTitle prefers Title Case, then uppercase letters, then longest title', () => {
  assert.equal(
    pickGroupTitle([
      'cold water electric pressure washer',
      'Cold Water Electric Pressure Washer',
      'COLD WATER ELECTRIC PRESSURE WASHER',
    ]),
    'Cold Water Electric Pressure Washer',
  );
  assert.equal(pickGroupTitle(['dewalt 20v', 'DEWALT 20V']), 'DEWALT 20V');
  assert.equal(
    pickGroupTitle(['Cordless Drill', 'Cordless Drill Kit (Qty 2)']),
    'Cordless Drill Kit',
  );
});

test('pickGroupRetailPrice picks the modal positive price, breaking ties by first seen', () => {
  assert.equal(pickGroupRetailPrice([350, 200, 200]), 200);
  assert.equal(pickGroupRetailPrice([0, 0, 150]), 150);
  assert.equal(pickGroupRetailPrice([350, 200]), 350);
  assert.equal(pickGroupRetailPrice([0, 0]), 0);
  assert.equal(pickGroupRetailPrice([]), 0);
});

test('groupGridRows groups same-item lots regardless of retail price and picks the modal retail', () => {
  const row = (id, fields = {}) => makeRow(lot(id, fields), 'Raleigh', EX);
  const rows = [
    row(1, {
      title: 'cold water electric pressure washer',
      groupId: 10,
      estimated_retail_price: 200,
      condition: { value: 3, display_name: 'Used' },
      current_price: 20,
    }),
    row(2, {
      title: 'Standalone Hammer',
      groupId: 20,
      estimated_retail_price: 25,
    }),
    row(3, {
      title: 'Cold Water Electric Pressure Washer',
      groupId: 10,
      estimated_retail_price: 200,
      condition: { value: 1, display_name: 'New' },
      current_price: 50,
    }),
    row(4, {
      title: 'Cold Water Electric Pressure Washer',
      groupId: 10,
      estimated_retail_price: 350,
      condition: { value: 1, display_name: 'New' },
      current_price: 40,
    }),
    row(5, {
      title: 'Tool bundle A',
      itemType: 'tool lot',
      groupId: 30,
      estimated_retail_price: 50,
    }),
    row(6, {
      title: 'Tool bundle B',
      itemType: 'tool lot',
      groupId: 30,
      estimated_retail_price: 50,
    }),
  ];

  // Non-grouped sort or disabled toggle keeps every row single.
  assert.equal(
    groupGridRows(rows, 'ending-soonest').every(e => e.kind === 'single'),
    true,
  );
  assert.equal(
    groupGridRows(rows, 'brand-model-asc', false).every(e => e.kind === 'single'),
    true,
  );

  // Grouped sort merges lots 1, 3, and 4 at lot 1's slot with modal retail 200 (even though lead lot 4 is 350), and skips "[x] lot".
  const entries = groupGridRows(rows, 'brand-model-asc');
  assert.equal(entries.length, 4);
  assert.equal(entries[0].kind, 'group');
  assert.equal(entries[0].title, 'Cold Water Electric Pressure Washer');
  assert.equal(entries[0].lead.lot.id, 4);
  assert.equal(entries[0].retailPrice, 200);
  assert.deepEqual(
    entries[0].rows.map(r => r.lot.id),
    [4, 3, 1],
  );
  assert.equal(entries[1].kind, 'single');
  assert.equal(entries[1].row.lot.id, 2);
  assert.equal(entries[2].kind, 'single');
  assert.equal(entries[3].kind, 'single');
});

test('toggleLotIdFilters hides all unhidden lots in a group, and unhides all when all are hidden', () => {
  const initial = [
    { id: 'lot:1', lotId: 1 },
    { id: 'keep', title: 'foo' },
  ];
  const hiddenAll = toggleLotIdFilters(initial, [1, 2, 3], 1000);
  assert.deepEqual(
    hiddenAll.map(r => r.id),
    ['lot:1', 'keep', 'lot:2', 'lot:3'],
  );

  const unhiddenAll = toggleLotIdFilters(hiddenAll, [1, 2, 3], 2000);
  assert.deepEqual(
    unhiddenAll.map(r => r.id),
    ['keep'],
  );
});

test('conditionTone and dealTone classify lot conditions and retail ratios', () => {
  assert.equal(conditionTone('New'), 'new');
  assert.equal(conditionTone('Like New'), 'likenew');
  assert.equal(conditionTone('Used'), 'used');
  assert.equal(conditionTone('As-is'), 'asis');
  assert.equal(conditionTone('Open Box'), 'other');

  assert.equal(dealTone(null), null);
  assert.equal(dealTone(0.18), 'great');
  assert.equal(dealTone(0.3), 'great');
  assert.equal(dealTone(0.45), 'ok');
  assert.equal(dealTone(0.8), 'high');
});

test('LocationText shows only the location name unless pickup-only', () => {
  const textOf = vnode =>
    Array.isArray(vnode.props.children) ? vnode.props.children.join('') : vnode.props.children;

  const local = LocationText({
    row: makeRow(lot(1, { location: { id: 1, name: 'Raleigh' } }), 'Raleigh', EX),
  });
  assert.equal(textOf(local), 'Raleigh');
  assert.equal(local.props.title, undefined);

  const transferable = LocationText({
    row: makeRow(
      lot(2, {
        location: { id: 2, name: 'Anderson' },
        is_transferable: true,
        transfer_fee: 5,
      }),
      'Raleigh',
      EX,
    ),
  });
  assert.equal(textOf(transferable), 'Anderson');
  assert.match(transferable.props.title, /Transfer.*\$5\.00/);

  const pickupOnly = LocationText({
    row: makeRow(
      lot(3, {
        location: { id: 2, name: 'Anderson' },
        is_transferable: false,
        transfer_fee: 5,
      }),
      'Raleigh',
      EX,
    ),
  });
  assert.equal(textOf(pickupOnly), 'Anderson only');
  assert.match(pickupOnly.props.title, /Not transferable/);
});

test('nextLedgerSort cycles inactive → asc → desc → default and switches columns to asc', () => {
  assert.deepEqual(nextLedgerSort(null, 'price'), { key: 'price', dir: 'asc' });
  assert.deepEqual(nextLedgerSort({ key: 'price', dir: 'asc' }, 'price'), {
    key: 'price',
    dir: 'desc',
  });
  assert.equal(nextLedgerSort({ key: 'price', dir: 'desc' }, 'price'), null);
  assert.deepEqual(nextLedgerSort({ key: 'price', dir: 'desc' }, 'ends'), {
    key: 'ends',
    dir: 'asc',
  });
});

test('sortLedgerRows sorts by condition, price, location, and ends in both directions', () => {
  const row = (id, fields = {}) => makeRow(lot(id, fields), 'Raleigh', EX);
  const rows = [
    row(1, {
      condition: { value: 3, display_name: 'Used' },
      current_price: 20,
      location: { id: 2, name: 'Durham' },
      is_transferable: true,
      transfer_fee: 5,
      ends_at: new Date(NOW + 30 * 60_000).toISOString(),
      bid_count: 4,
    }),
    row(2, {
      condition: { value: 1, display_name: 'New' },
      current_price: 50,
      location: { id: 1, name: 'Raleigh' },
      ends_at: new Date(NOW + 10 * 60_000).toISOString(),
      bid_count: 1,
    }),
    row(3, {
      condition: { value: 2, display_name: 'Like New' },
      current_price: 10,
      location: { id: 3, name: 'Anderson' },
      is_transferable: false,
      ends_at: new Date(NOW + 20 * 60_000).toISOString(),
      bid_count: 0,
    }),
  ];

  // null preserves input order without copying
  assert.equal(sortLedgerRows(rows, null), rows);

  // Condition: New (2) → Like New (3) → Used (1)
  assert.deepEqual(
    sortLedgerRows(rows, { key: 'condition', dir: 'asc' }).map(r => r.lot.id),
    [2, 3, 1],
  );
  assert.deepEqual(
    sortLedgerRows(rows, { key: 'condition', dir: 'desc' }).map(r => r.lot.id),
    [1, 3, 2],
  );

  // Price (total cost): lot 3 ($10) → lot 1 ($20 + $5 transfer) → lot 2 ($50)
  assert.deepEqual(
    sortLedgerRows(rows, { key: 'price', dir: 'asc' }).map(r => r.lot.id),
    [3, 1, 2],
  );
  assert.deepEqual(
    sortLedgerRows(rows, { key: 'price', dir: 'desc' }).map(r => r.lot.id),
    [2, 1, 3],
  );

  // Location: Anderson (3) → Durham (1) → Raleigh (2)
  assert.deepEqual(
    sortLedgerRows(rows, { key: 'location', dir: 'asc' }).map(r => r.lot.id),
    [3, 1, 2],
  );
  assert.deepEqual(
    sortLedgerRows(rows, { key: 'location', dir: 'desc' }).map(r => r.lot.id),
    [2, 1, 3],
  );

  // Ends: 10m (2) → 20m (3) → 30m (1)
  assert.deepEqual(
    sortLedgerRows(rows, { key: 'ends', dir: 'asc' }).map(r => r.lot.id),
    [2, 3, 1],
  );
  assert.deepEqual(
    sortLedgerRows(rows, { key: 'ends', dir: 'desc' }).map(r => r.lot.id),
    [1, 3, 2],
  );
});
