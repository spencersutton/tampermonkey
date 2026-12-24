import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { createTestServer } from './vite.mjs';

const vite = await createTestServer();
after(() => vite.close());

const { reconcileClosingRows, removeFadedRows } = await vite.ssrLoadModule(
  '/src/app/logic/closingRows.ts',
);

const NOW = Date.UTC(2026, 6, 1, 12, 0, 0);

function makeLot(id, offsetMs, extra = {}) {
  return {
    id,
    title: `Lot ${id}`,
    lot_number: `${id}`,
    auction_period: 'test',
    category: { value: 'tools', label: 'Tools' },
    condition: { value: 1, display_name: 'New' },
    location: { id: 1, name: 'Raleigh' },
    is_transferable: false,
    transfer_fee: 0,
    current_price: 10,
    estimated_retail_price: 100,
    ends_at: new Date(NOW + offsetMs).toISOString(),
    status: 'live',
    version: 1,
    bid_count: 1,
    next_min_increment: 11,
    your_standing: null,
    is_watchlisted: false,
    has_bid: false,
    images: [],
    ...extra,
  };
}

function makeRow(lot) {
  return {
    lot,
    category: { value: lot.category.value, label: lot.category.label },
    transferFee: 0,
    lotFee: 2,
    total: lot.current_price + 2,
    retailPct: null,
    pickupOnly: false,
    matched: null,
    matchedRule: null,
    score: 0,
  };
}

test('holds closed lots in their grid slots until a full row closes, then fades and removes the row', () => {
  const all = new Map([1, 2, 3, 4, 5, 6, 7, 8].map(id => [id, makeLot(id, 60_000)]));
  const rowsOf = ids => ids.map(id => makeRow(all.get(id)));

  // Initial render: 2 full rows of 4.
  let state = reconcileClosingRows([], rowsOf([1, 2, 3, 4, 5, 6, 7, 8]), all, NOW, 4, false);
  assert.deepEqual(
    state.items.map(i => i.row.lot.id),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.deepEqual(state.newlyFading, []);

  // Lots 1 and 2 close (past ends_at + grace and removed from liveRows).
  all.set(1, makeLot(1, -20_000));
  all.set(2, makeLot(2, -20_000, { current_price: 25 }));
  state = reconcileClosingRows(state.items, rowsOf([3, 4, 5, 6, 7, 8]), all, NOW, 4, false);
  assert.deepEqual(
    state.items.map(i => [i.row.lot.id, i.closed, i.fading]),
    [
      [1, true, false],
      [2, true, false],
      [3, false, false],
      [4, false, false],
      [5, false, false],
      [6, false, false],
      [7, false, false],
      [8, false, false],
    ],
  );
  assert.equal(state.items[1].row.lot.current_price, 25);
  assert.equal(state.items[0].row.lot.status, 'closed');
  assert.deepEqual(state.newlyFading, []);

  // Lot 3 closes via status change, lot 4 is removed by a server catalog poll.
  all.set(3, makeLot(3, 10_000, { status: 'closed' }));
  all.delete(4);
  state = reconcileClosingRows(state.items, rowsOf([5, 6, 7, 8]), all, NOW, 4, false);
  assert.deepEqual(state.newlyFading, [1, 2, 3, 4]);
  assert.deepEqual(
    state.items.map(i => [i.row.lot.id, i.closed, i.fading]),
    [
      [1, true, true],
      [2, true, true],
      [3, true, true],
      [4, true, true],
      [5, false, false],
      [6, false, false],
      [7, false, false],
      [8, false, false],
    ],
  );

  // Removing the faded row shifts row 1 straight up to row 0.
  const afterRemove = removeFadedRows(state.items, new Set(state.newlyFading));
  assert.deepEqual(
    afterRemove.map(i => i.row.lot.id),
    [5, 6, 7, 8],
  );
});

test('drops open lots that were hidden or filtered immediately without holding them', () => {
  const all = new Map([1, 2, 3, 4, 5].map(id => [id, makeLot(id, 60_000)]));
  const rowsOf = ids => ids.map(id => makeRow(all.get(id)));

  let state = reconcileClosingRows([], rowsOf([1, 2, 3, 4, 5]), all, NOW, 4, false);
  // Lot 2 is hidden (still open in `all`, just absent from liveRows).
  state = reconcileClosingRows(state.items, rowsOf([1, 3, 4, 5]), all, NOW, 4, false);
  assert.deepEqual(
    state.items.map(i => [i.row.lot.id, i.closed]),
    [
      [1, false],
      [3, false],
      [4, false],
      [5, false],
    ],
  );
});

test('handles soft-close reopening and lower full closed rows independently', () => {
  const all = new Map([1, 2, 3, 4, 5, 6].map(id => [id, makeLot(id, 60_000)]));
  const rowsOf = ids => ids.map(id => makeRow(all.get(id)));

  let state = reconcileClosingRows([], rowsOf([1, 2, 3, 4, 5, 6]), all, NOW, 2, false);
  // Row 0 has lot 1 closed, lot 2 live (soft-close). Row 1 has lots 3 & 4 both closed.
  all.set(1, makeLot(1, -20_000));
  all.set(3, makeLot(3, -20_000));
  all.set(4, makeLot(4, -20_000));
  state = reconcileClosingRows(state.items, rowsOf([2, 5, 6]), all, NOW, 2, false);
  assert.deepEqual(state.newlyFading, [3, 4]);
  assert.deepEqual(
    state.items.map(i => [i.row.lot.id, i.closed, i.fading]),
    [
      [1, true, false],
      [2, false, false],
      [3, true, true],
      [4, true, true],
      [5, false, false],
      [6, false, false],
    ],
  );

  // Lot 1 gets a late soft-close extension and returns to liveRows.
  all.set(1, makeLot(1, 120_000));
  const afterRemove = removeFadedRows(state.items, new Set([3, 4]));
  state = reconcileClosingRows(afterRemove, rowsOf([1, 2, 5, 6]), all, NOW, 2, false);
  assert.deepEqual(
    state.items.map(i => [i.row.lot.id, i.closed, i.fading]),
    [
      [1, false, false],
      [2, false, false],
      [5, false, false],
      [6, false, false],
    ],
  );
});

test('column resize triggers fade-out when held closed lots now fill a row, and partial tail row fades only when !hasMore', () => {
  const all = new Map([1, 2, 3, 4, 5].map(id => [id, makeLot(id, 60_000)]));
  const rowsOf = ids => ids.map(id => makeRow(all.get(id)));

  let state = reconcileClosingRows([], rowsOf([1, 2, 3, 4, 5]), all, NOW, 4, false);
  all.set(1, makeLot(1, -20_000));
  all.set(2, makeLot(2, -20_000));
  all.set(3, makeLot(3, -20_000));
  state = reconcileClosingRows(state.items, rowsOf([4, 5]), all, NOW, 4, false);
  assert.deepEqual(state.newlyFading, []);

  // Resizing from 4 columns to 3 columns makes [1, 2, 3] a full closed row.
  state = reconcileClosingRows(state.items, rowsOf([4, 5]), all, NOW, 3, false);
  assert.deepEqual(state.newlyFading, [1, 2, 3]);

  const remaining = removeFadedRows(state.items, new Set([1, 2, 3]));
  // Remaining tail row [4, 5] (2 items in a 3-col grid): both close.
  all.set(4, makeLot(4, -20_000));
  all.set(5, makeLot(5, -20_000));
  // With hasMore=true, partial row stays held.
  const withMore = reconcileClosingRows(remaining, [], all, NOW, 3, true);
  assert.deepEqual(withMore.newlyFading, []);
  // With hasMore=false, partial tail row fades out.
  const withoutMore = reconcileClosingRows(remaining, [], all, NOW, 3, false);
  assert.deepEqual(withoutMore.newlyFading, [4, 5]);
});
