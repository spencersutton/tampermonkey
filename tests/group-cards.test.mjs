// Contiguous group unfolding and expand/collapse (src/app/logic/grouping.ts).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { rawLot } from './raw-lot.mjs';
import { createTestServer } from './vite.mjs';

const vite = await createTestServer();
after(() => vite.close());
const { computeView } = await vite.ssrLoadModule('/src/app/logic/view.ts');
const { DEFAULT_VIEW } = await vite.ssrLoadModule('/src/app/logic/viewState.ts');
const { flattenGridCards, GROUP_PREVIEW_LIMIT, sliceGridCards } = await vite.ssrLoadModule(
  '/src/app/logic/grouping.ts',
);

const NOW = Date.UTC(2026, 6, 1, 12, 0, 0);
const EX = {
  words: [],
  filterTypes: [],
  filterOn: false,
  removeFiltered: false,
  hidden: {},
  showHidden: false,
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

test('flattenGridCards unfolds small groups, caps large groups, and keeps siblings contiguous', () => {
  const lots = [
    // Group 10: 2 lots, lead is id 10 ($10)
    lot(10, { groupId: 10, current_price: 10 }),
    lot(11, { groupId: 10, current_price: 50 }),
    // Standalone lot in between by price ($20)
    lot(20, { current_price: 20 }),
    // Group 30: 5 lots, lead is id 30 ($30)
    lot(30, { groupId: 30, current_price: 30 }),
    lot(31, { groupId: 30, current_price: 35 }),
    lot(32, { groupId: 30, current_price: 40 }),
    lot(33, { groupId: 30, current_price: 45 }),
    lot(34, { groupId: 30, current_price: 55 }),
  ];
  const { rows } = computeView(lots, { ...DEFAULT_VIEW, sort: 'total-asc' }, 'Raleigh', EX, NOW);
  assert.deepEqual(
    rows.map(r => r.lot.id),
    [10, 20, 30],
  );

  // Default: group 10 shows both cards right next to each other (before lot 20 even though lot 11 is $50);
  // group 30 previews GROUP_PREVIEW_LIMIT (3) cards with 2 hidden.
  const cards = flattenGridCards(rows, new Map());
  assert.deepEqual(
    cards.map(c => c.row.lot.id),
    [10, 11, 20, 30, 31, 32],
  );
  assert.equal(cards[0].group?.index, 0);
  assert.equal(cards[0].group?.total, 2);
  assert.equal(cards[0].group?.hidden, 0);
  assert.equal(cards[0].group?.collapsed, false);
  assert.equal(cards[1].group?.index, 1);
  assert.equal(cards[2].group, null);
  assert.equal(cards[3].group?.total, 5);
  assert.equal(cards[3].group?.visible, GROUP_PREVIEW_LIMIT);
  assert.equal(cards[3].group?.hidden, 2);
  assert.deepEqual(
    cards[5].group?.hiddenRows.map(r => r.lot.id),
    [33, 34],
  );
});

test('flattenGridCards honors per-group expand/collapse overrides and defaultCollapsed', () => {
  const lots = [
    lot(10, { groupId: 10, current_price: 10 }),
    lot(11, { groupId: 10, current_price: 12 }),
    lot(30, { groupId: 30, current_price: 20 }),
    lot(31, { groupId: 30, current_price: 22 }),
    lot(32, { groupId: 30, current_price: 24 }),
    lot(33, { groupId: 30, current_price: 26 }),
  ];
  const { rows } = computeView(lots, { ...DEFAULT_VIEW, sort: 'total-asc' }, 'Raleigh', EX, NOW);

  // Collapse group 10, expand group 30 beyond preview limit
  const overrides = new Map([
    [10, 'collapsed'],
    [30, 'expanded'],
  ]);
  const cards = flattenGridCards(rows, overrides);
  assert.deepEqual(
    cards.map(c => c.row.lot.id),
    [10, 30, 31, 32, 33],
  );
  assert.equal(cards[0].group?.collapsed, true);
  assert.equal(cards[0].group?.hidden, 1);
  assert.equal(cards[1].group?.collapsed, false);
  assert.equal(cards[1].group?.hidden, 0);

  // Global defaultCollapsed folds all groups unless explicitly expanded
  const allCollapsed = flattenGridCards(rows, new Map(), true);
  assert.deepEqual(
    allCollapsed.map(c => c.row.lot.id),
    [10, 30],
  );
  assert.equal(allCollapsed[0].group?.collapsed, true);
  assert.equal(allCollapsed[1].group?.collapsed, true);

  const oneExpanded = flattenGridCards(rows, new Map([[10, 'expanded']]), true);
  assert.deepEqual(
    oneExpanded.map(c => c.row.lot.id),
    [10, 11, 30],
  );
});

test('consecutive unfolded groups alternate alt accent and reset after standalone or collapsed cards', () => {
  const lots = [
    lot(1, { groupId: 1, current_price: 10 }),
    lot(2, { groupId: 1, current_price: 11 }),
    lot(3, { groupId: 3, current_price: 20 }),
    lot(4, { groupId: 3, current_price: 21 }),
    lot(5, { groupId: 5, current_price: 30 }),
    lot(6, { groupId: 5, current_price: 31 }),
    lot(7, { current_price: 40 }),
    lot(8, { groupId: 8, current_price: 50 }),
    lot(9, { groupId: 8, current_price: 51 }),
  ];
  const { rows } = computeView(lots, { ...DEFAULT_VIEW, sort: 'total-asc' }, 'Raleigh', EX, NOW);
  const cards = flattenGridCards(rows, new Map());
  assert.deepEqual(
    cards.map(c => c.group?.alt ?? null),
    [false, false, true, true, false, false, null, false, false],
  );
});

test('sliceGridCards extends past limit to avoid splitting an unfolded group across pages', () => {
  const lots = [
    lot(1, { current_price: 10 }),
    lot(2, { groupId: 2, current_price: 20 }),
    lot(3, { groupId: 2, current_price: 21 }),
    lot(4, { groupId: 2, current_price: 22 }),
    lot(5, { current_price: 30 }),
  ];
  const { rows } = computeView(lots, { ...DEFAULT_VIEW, sort: 'total-asc' }, 'Raleigh', EX, NOW);
  const cards = flattenGridCards(rows, new Map());

  // Slicing at 2 lands inside group 2 (lot 2 is index 1, lot 3 is index 2, lot 4 is index 3)
  assert.deepEqual(
    sliceGridCards(cards, 2).map(c => c.row.lot.id),
    [1, 2, 3, 4],
  );
  // Slicing at 1 lands cleanly after standalone lot 1
  assert.deepEqual(
    sliceGridCards(cards, 1).map(c => c.row.lot.id),
    [1],
  );
});
