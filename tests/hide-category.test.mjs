import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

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
const { hideItemType, storedView, page, rowOf, exclusionRules } =
  await vite.ssrLoadModule('/src/app/ui/state.ts');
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

test('the card hide item type button adds a pure itemType rule by default and uses temporary view exclusion with a modifier key', async () => {
  const { ItemTypeActions } = await vite.ssrLoadModule('/src/app/ui/ItemType.tsx');
  const itemTree = ItemTypeActions({ lot: fixtures[1] });
  const hideBtn = nodes(itemTree).find(n => n.props?.class === 'icon-btn item-type-hide');
  assert.ok(hideBtn);
  assert.equal(hideBtn.props['aria-label'], 'Hide item type: drill');
  assert.match(hideBtn.props.title, /^Hide item type: drill/);

  // Plain click adds a pure itemType filter rule (not view.excludedTypes).
  page.value = 3;
  hideBtn.props.onClick();
  assert.deepEqual(
    getSetting(KEYS.filters).map(r => r.itemType),
    ['drill'],
  );
  assert.deepEqual(storedView.value.excludedTypes, []);
  assert.equal(page.value, 3, 'keeps loaded cards so the grid does not jump');
  assert.equal(activeFilterCount(storedView.value), 0);

  // Clicking the button again when already hidden toggles it back to visible.
  const hiddenItemTree = ItemTypeActions({ lot: fixtures[1] });
  const unhideBtn = nodes(hiddenItemTree).find(n => n.props?.class === 'icon-btn item-type-hide');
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

  // Modifier-key click adds to temporary search-scope excludedTypes instead of filters,
  // and clicking again restores it to visible.
  applySetting(KEYS.filters, []);
  for (const mod of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
    applySetting(KEYS.view, DEFAULT_VIEW);
    hideBtn.props.onClick(mod);
    assert.deepEqual(storedView.value.excludedTypes, ['drill']);
    assert.deepEqual(getSetting(KEYS.filters), []);
    assert.equal(activeFilterCount(storedView.value), 1);
    hideBtn.props.onClick();
    assert.deepEqual(storedView.value.excludedTypes, []);
    assert.equal(activeFilterCount(storedView.value), 0);
  }
  hideBtn.props.onClick({ shiftKey: true });

  // Temporary hide is idempotent; URLs round-trip excludeType.
  hideItemType('DRILL', null, true);
  assert.deepEqual(storedView.value.excludedTypes, ['drill']);
  assert.deepEqual(navFromUrl('?excludeType=drill&excludeType=hammer').view.excludedTypes, [
    'drill',
    'hammer',
  ]);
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
