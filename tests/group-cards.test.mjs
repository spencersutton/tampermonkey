// Same-item listings for the lot detail popup (src/app/logic/grouping.ts).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { rawLot } from './raw-lot.mjs';
import { createTestServer } from './vite.mjs';

const vite = await createTestServer();
after(() => vite.close());
const { sameItemListings } = await vite.ssrLoadModule('/src/app/logic/grouping.ts');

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
