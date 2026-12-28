import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

import { batch } from '@preact/signals';
import { Component, options } from 'preact';

import { createTestServer } from './vite.mjs';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
};

const vite = await createTestServer();
after(() => vite.close());
const { KEYS } = await vite.ssrLoadModule('/src/shared/keys.ts');
const { applySetting, getSetting } = await vite.ssrLoadModule('/src/app/server/settings.ts');
const { lots } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
const {
  closed,
  hideItemType,
  modal,
  PAGE_SIZE,
  storedView,
  page,
  rowOf,
  exclusionRules,
  watchOpenLot,
} = await vite.ssrLoadModule('/src/app/ui/state.ts');
const { nextRemainingLot } = await vite.ssrLoadModule('/src/app/logic/catalog.ts');
const { DEFAULT_VIEW, activeFilterCount } = await vite.ssrLoadModule('/src/app/logic/viewState.ts');
const { computeView } = await vite.ssrLoadModule('/src/app/logic/view.ts');
const { navFromUrl } = await vite.ssrLoadModule('/src/app/ui/history.ts');
const { LotCard } = await vite.ssrLoadModule('/src/app/ui/LotCard.tsx');
const { LotModal } = await vite.ssrLoadModule('/src/app/ui/LotModal.tsx');
const { openId } = await vite.ssrLoadModule('/src/app/ui/state.ts');

const now = Date.now();
const fixture = (id, value, label, itemType) => ({
  id,
  title: `Fixture ${id}`,
  lot_number: `${id}`,
  auction_period: 'test',
  category: { value, label },
  condition: { value: 1, display_name: 'New' },
  location: { id: 1, name: 'Raleigh' },
  itemType,
  ends_at: new Date(now + 2 * 3_600_000).toISOString(),
  current_price: 10,
  estimated_retail_price: 0,
  transfer_fee: 0,
  is_transferable: false,
  images: [],
  bid_count: 0,
});
const fixtures = [
  fixture(1, 'tools', 'Tools', 'hammer'),
  fixture(2, 'tools', 'Tools', 'drill'),
  fixture(3, 'garden', 'Garden', 'rake'),
];

beforeEach(() => {
  storage.clear();
  applySetting(KEYS.view, DEFAULT_VIEW);
  applySetting(KEYS.customCategories, []);
  applySetting(KEYS.filters, []);
  applySetting(KEYS.filterOn, true);
  applySetting(KEYS.removeFiltered, false);
  lots.value = new Map(fixtures.map(lot => [lot.id, lot]));
  openId.value = null;
  modal.value = null;
  closed.value = null;
  page.value = 1;
});

const visibleIds = () =>
  computeView(
    lots.peek().values(),
    storedView.value,
    'Raleigh',
    exclusionRules.value,
    now,
  ).rows.map(r => r.lot.id);

function nodes(node) {
  if (node == null || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  return [node, ...nodes(node.props?.children)];
}

function renderCard(lot) {
  const vnode = LotCard.call({}, { row: rowOf(lot) });
  vnode.__c = new Component(vnode.props);
  options.__r(vnode);
  const tree = vnode.type(vnode.props);
  options.diffed(vnode);
  return tree;
}

test('clicking a card category selects only its assigned category and preserves other filters', () => {
  applySetting(KEYS.customCategories, [{ name: 'Tools - Drills', types: ['drill'] }]);
  for (const [lot, category, expected] of [
    [fixtures[0], 'tools', [1]],
    [fixtures[1], 'custom:Tools - Drills', [2]],
    [fixtures[2], 'garden', [3]],
  ]) {
    const view = { ...DEFAULT_VIEW, search: 'Fixture', sort: 'total-desc', priceMax: 20 };
    applySetting(KEYS.view, { ...view, categories: ['garden'] });
    page.value = 4;
    const button = nodes(renderCard(lot)).find(n => n.props?.class === 'btn-text category-only');
    assert.equal(button.type, 'button');
    assert.equal(button.props.type, 'button');
    assert.equal(button.props['aria-label'], `Show only ${rowOf(lot).category.label}`);
    button.props.onClick();
    assert.deepEqual(storedView.value, { ...view, categories: [category] });
    assert.equal(page.value, 1);
    assert.deepEqual(visibleIds(), expected);
    assert.deepEqual(JSON.parse(storage.get(`tlx:${KEYS.view}`)), storedView.value);
  }
});

test('clicking the lot popup category shows only that category, clears other filters and closes the popup', () => {
  applySetting(KEYS.customCategories, [{ name: 'Tools - Drills', types: ['drill'] }]);
  const view = { ...DEFAULT_VIEW, sort: 'total-desc' };
  applySetting(KEYS.view, { ...view, search: 'Fixture', priceMax: 20, categories: ['garden'] });
  openId.value = 2;
  const modal = LotModal({ row: rowOf(fixtures[1]), onClose: () => {} });
  const content = modal.props.children;
  content.__c = new Component(content.props);
  options.__r(content);
  const tree = content.type(content.props);
  options.diffed(content);
  const button = nodes(tree).find(n => n.props?.class === 'btn-text category-only');
  assert.equal(button.props.title, 'Show only Tools - Drills');
  button.props.onClick();
  assert.deepEqual(storedView.value, { ...view, categories: ['custom:Tools - Drills'] });
  assert.equal(openId.value, null);
});

test('item type hide and hide-for-view buttons manage permanent rules and temporary view exclusions separately', async () => {
  const { ItemTypeActions } = await vite.ssrLoadModule('/src/app/ui/ItemType.tsx');
  const itemTree = ItemTypeActions({ lot: fixtures[1] });
  const hideBtn = nodes(itemTree).find(n => n.props?.class === 'icon-btn item-type-hide');
  const hideViewBtn = nodes(itemTree).find(n => n.props?.class === 'icon-btn item-type-hide-view');
  assert.ok(hideBtn);
  assert.ok(hideViewBtn);
  assert.equal(hideBtn.props['aria-label'], 'Hide item type: drill');
  assert.match(hideBtn.props.title, /^Hide item type: drill/);
  assert.equal(hideViewBtn.props['aria-label'], 'Hide item type for this view only: drill');
  assert.match(hideViewBtn.props.title, /^Hide for this view only: drill/);

  // Hide button adds a pure itemType filter rule (not view.excludedTypes).
  page.value = 3;
  hideBtn.props.onClick();
  assert.deepEqual(
    getSetting(KEYS.filters).map(r => r.itemType),
    ['drill'],
  );
  assert.deepEqual(storedView.value.excludedTypes, []);
  assert.equal(page.value, 3, 'keeps loaded cards so the grid does not jump');
  assert.equal(activeFilterCount(storedView.value), 0);

  // When already hidden, the hide button switches to Unhide and hide-for-view is omitted.
  const hiddenItemTree = ItemTypeActions({ lot: fixtures[1] });
  const unhideBtn = nodes(hiddenItemTree).find(n => n.props?.class === 'icon-btn item-type-hide');
  assert.equal(
    nodes(hiddenItemTree).find(n => n.props?.class === 'icon-btn item-type-hide-view'),
    undefined,
  );
  assert.equal(unhideBtn.props['aria-label'], 'Unhide item type: drill');
  assert.match(unhideBtn.props.title, /^Unhide item type: drill/);
  unhideBtn.props.onClick();
  assert.deepEqual(getSetting(KEYS.filters), []);

  // Re-hide to verify hideItemType itself stays idempotent (case-insensitive).
  hideBtn.props.onClick();
  hideItemType('DRILL');
  assert.deepEqual(
    getSetting(KEYS.filters).map(r => r.itemType),
    ['drill'],
  );

  // Separate hide-for-view button adds to temporary view-scoped excludedTypes instead of filters,
  // and clicking Unhide restores it to visible.
  applySetting(KEYS.filters, []);
  applySetting(KEYS.view, DEFAULT_VIEW);
  hideViewBtn.props.onClick();
  assert.deepEqual(storedView.value.excludedTypes, ['drill']);
  assert.deepEqual(getSetting(KEYS.filters), []);
  assert.equal(activeFilterCount(storedView.value), 1);
  const viewHiddenTree = ItemTypeActions({ lot: fixtures[1] });
  nodes(viewHiddenTree)
    .find(n => n.props?.class === 'icon-btn item-type-hide')
    .props.onClick();
  assert.deepEqual(storedView.value.excludedTypes, []);
  assert.equal(activeFilterCount(storedView.value), 0);
  hideViewBtn.props.onClick();

  // Temporary hide is idempotent; URLs round-trip excludeType.
  hideItemType('DRILL', null, true);
  assert.deepEqual(storedView.value.excludedTypes, ['drill']);
  assert.deepEqual(navFromUrl('?excludeType=drill&excludeType=hammer').view.excludedTypes, [
    'drill',
    'hammer',
  ]);
});

test('elidedCategoryLabels and fitCategoryLabel drop leading levels only when the path would wrap', async () => {
  const { elidedCategoryLabels, fitCategoryLabel } = await vite.ssrLoadModule(
    '/src/app/logic/categoryTree.ts',
  );
  assert.deepEqual(elidedCategoryLabels('Tools'), ['Tools']);
  assert.deepEqual(elidedCategoryLabels('Home › Tools › Power Tools › Drills'), [
    'Home › Tools › Power Tools › Drills',
    '… › Tools › Power Tools › Drills',
    '… › Power Tools › Drills',
    '… › Drills',
  ]);
  const measure = text => text.length * 10;
  const full = 'Home › Tools › Power Tools › Drills';
  assert.equal(fitCategoryLabel(full, 400, measure), full);
  assert.equal(fitCategoryLabel(full, 330, measure), '… › Tools › Power Tools › Drills');
  assert.equal(fitCategoryLabel(full, 250, measure), '… › Power Tools › Drills');
  assert.equal(fitCategoryLabel(full, 120, measure), '… › Drills');
  assert.equal(fitCategoryLabel(full, 20, measure), '… › Drills');
  assert.equal(fitCategoryLabel('Tools', 20, measure), 'Tools');
});

test('LotCard puts hide, hide-for-view, add-category, and edit buttons in a hover popover while ItemTypeActions keeps them inline by default', async () => {
  const { ItemTypeActions } = await vite.ssrLoadModule('/src/app/ui/ItemType.tsx');
  const { CardReviewBadge } = await vite.ssrLoadModule('/src/app/ui/ReviewScore.tsx');
  const cardTree = renderCard(fixtures[1]);
  const chips = nodes(cardTree).find(n => n.props?.class === 'card-chips');
  assert.ok(nodes(chips).some(n => n.type === ItemTypeActions));
  const chipChildren = chips.props.children;
  assert.equal(chipChildren[0].props?.class, 'card-category');
  assert.equal(chipChildren[1].type, ItemTypeActions);
  assert.equal(
    nodes(chips).some(n => n.type === CardReviewBadge),
    false,
    'review badge renders on its own line outside .card-chips',
  );
  assert.ok(nodes(cardTree).some(n => n.type === CardReviewBadge));
  const cardTyped = nodes(cardTree).find(n => n.type === ItemTypeActions);
  assert.equal(cardTyped.props.popover, true);
  const cardTypedTree = cardTyped.type(cardTyped.props);
  assert.equal(cardTypedTree.props.class, 'item-type-row item-type-has-popover');
  const popover = nodes(cardTypedTree).find(n => n.props?.class === 'item-type-popover');
  assert.ok(popover);
  assert.deepEqual(
    nodes(popover)
      .filter(n => n.type === 'button')
      .map(b => b.props.class),
    [
      'icon-btn item-type-hide',
      'icon-btn item-type-hide-view',
      'icon-btn item-type-edit',
      'icon-btn item-type-edit',
    ],
  );
  // Only the item-type chip itself sits outside the popover.
  assert.deepEqual(
    nodes(cardTypedTree)
      .filter(n => n.type === 'button')
      .map(b => b.props.class),
    [
      'item-type',
      'icon-btn item-type-hide',
      'icon-btn item-type-hide-view',
      'icon-btn item-type-edit',
      'icon-btn item-type-edit',
    ],
  );

  const untypedLot = fixture(4, 'tools', 'Tools', null);
  lots.value = new Map([...lots.value, [untypedLot.id, untypedLot]]);
  const cardUntyped = nodes(renderCard(untypedLot)).find(n => n.type === ItemTypeActions);
  assert.equal(cardUntyped.type(cardUntyped.props), null);

  const modalTypedTree = ItemTypeActions({ lot: fixtures[1] });
  assert.equal(
    nodes(modalTypedTree).find(n => n.props?.class === 'item-type-popover'),
    undefined,
  );
  const modalTypedButtons = nodes(modalTypedTree).filter(n => n.type === 'button');
  assert.deepEqual(
    modalTypedButtons.map(b => b.props.class),
    [
      'item-type',
      'icon-btn item-type-hide',
      'icon-btn item-type-hide-view',
      'icon-btn item-type-edit',
      'icon-btn item-type-edit',
    ],
  );
});

test('title regex filters match only lot titles, not item types', () => {
  applySetting(KEYS.filters, [{ id: 't1', title: 'drill' }]);
  applySetting(KEYS.filterOn, true);
  applySetting(KEYS.removeFiltered, true);
  // fixture(2) has title "Fixture 2" and itemType "drill" — title regex must not match its itemType.
  assert.deepEqual(visibleIds(), [1, 2, 3]);
  applySetting(KEYS.filters, [{ id: 't2', title: 'Fixture 2' }]);
  assert.deepEqual(visibleIds(), [1, 3]);
  applySetting(KEYS.filters, []);
});
test('random sort stays stable across recomputations and lot updates', () => {
  const many = Array.from({ length: 20 }, (_, i) => fixture(i + 1, 'tools', 'Tools', 'hammer'));
  const view = { ...DEFAULT_VIEW, sort: 'random' };
  const order = () =>
    computeView(many, view, 'Raleigh', exclusionRules.value, now).rows.map(r => r.lot.id);

  const first = order();
  assert.deepEqual(order(), first);
  many[0] = { ...many[0], current_price: 99 };
  assert.deepEqual(order(), first);
});

test('nextRemainingLot picks the next surviving lot, falls back backward or first, and returns null when empty', () => {
  assert.deepEqual(nextRemainingLot([1, 2, 3, 4, 5], 1, [1, 4, 5]), { id: 4, index: 1 });
  assert.deepEqual(nextRemainingLot([1, 2, 3], 2, [1, 2]), { id: 2, index: 1 });
  assert.deepEqual(nextRemainingLot([1, 2, 3], 1, [1]), { id: 1, index: 0 });
  assert.deepEqual(nextRemainingLot([1, 2], 0, [9, 10]), { id: 9, index: 0 });
  assert.equal(nextRemainingLot([1, 2], 0, []), null);
});

test('watchOpenLot advances or closes when an open lot stops matching the current filters', t => {
  const f = (id, itemType, category = 'tools') => ({
    ...fixture(id, category, category === 'tools' ? 'Tools' : 'Garden', itemType),
    ends_at: new Date(now + id * 3_600_000).toISOString(),
  });
  lots.value = new Map([
    [1, f(1, 'wrench')],
    [2, f(2, 'drill')],
    [3, f(3, 'drill')],
    [4, f(4, 'saw')],
    [5, f(5, 'rake', 'garden')],
  ]);
  applySetting(KEYS.view, { ...DEFAULT_VIEW, categories: ['tools'] });

  let closes = 0;
  const stop = watchOpenLot(() => {
    closes++;
    openId.value = null;
  });
  t.after(stop);

  // Moving the open lot's item type to a custom category outside the filter waits for the overlay
  // modal to close, then skips other lots of the same moved type and lands on the next match.
  openId.value = 2;
  modal.value = { kind: 'typeCategory', lot: lots.value.get(2) };
  applySetting(KEYS.customCategories, [{ id: 'drills', name: 'Drills', types: ['drill'] }]);
  assert.equal(openId.value, 2, 'defers while overlay modal is open');
  modal.value = null;
  assert.equal(openId.value, 4);
  assert.equal(closes, 0);

  // When the last matching lot leaves, falls back to the previous remaining lot.
  applySetting(KEYS.customCategories, [
    { id: 'drills', name: 'Drills', types: ['drill'] },
    { id: 'saws', name: 'Saws', types: ['saw'] },
  ]);
  assert.equal(openId.value, 1);
  assert.equal(closes, 0);

  // When the only remaining lot stops matching (e.g. its item type changes), closes the popup.
  lots.value = new Map([...lots.value, [1, { ...lots.value.get(1), itemType: 'drill' }]]);
  assert.equal(openId.value, null);
  assert.equal(closes, 1);

  // If a change while an overlay modal is open is reverted before closing, stays on the same lot.
  applySetting(KEYS.customCategories, []);
  applySetting(KEYS.removeFiltered, true);
  openId.value = 1;
  modal.value = { kind: 'filters', lot: lots.value.get(1) };
  applySetting(KEYS.filters, [{ id: 'r1', lotId: 1 }]);
  assert.equal(openId.value, 1);
  applySetting(KEYS.filters, []);
  modal.value = null;
  assert.equal(openId.value, 1);
  assert.equal(closes, 1);

  // Opening a lot that was already outside the current filters leaves it open across grid updates,
  // including when switching to a non-matching preview lot while closing an overlay modal.
  openId.value = 1;
  modal.value = { kind: 'filters', lot: lots.value.get(1) };
  applySetting(KEYS.filters, [{ id: 'r1', lotId: 1 }]);
  batch(() => {
    modal.value = null;
    openId.value = 5;
  });
  assert.equal(openId.value, 5);
  applySetting(KEYS.filters, [{ id: 'r2', lotId: 2 }]);
  assert.equal(openId.value, 5);
  assert.equal(closes, 1);

  // Switching to the Won/Lost page does not auto-close an open lot.
  openId.value = 1;
  closed.value = 'won';
  applySetting(KEYS.filters, [{ id: 'r3', lotId: 1 }]);
  assert.equal(openId.value, 1);
  assert.equal(closes, 1);
  closed.value = null;

  // Advancing past the currently loaded page expands `page` so the target lot is loaded.
  const many = Array.from({ length: PAGE_SIZE + 5 }, (_, i) =>
    f(100 + i, i === PAGE_SIZE ? 'drill' : 'wrench'),
  );
  lots.value = new Map(many.map(l => [l.id, l]));
  applySetting(KEYS.filters, []);
  applySetting(KEYS.view, { ...DEFAULT_VIEW, categories: ['tools'] });
  page.value = 1;
  openId.value = 100 + PAGE_SIZE;
  applySetting(KEYS.customCategories, [{ id: 'drills', name: 'Drills', types: ['drill'] }]);
  assert.equal(openId.value, 100 + PAGE_SIZE + 1);
  assert.equal(page.value, 2);
});
