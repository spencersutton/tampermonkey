import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { Component, h, options } from 'preact';

import { createTestServer } from './vite.mjs';

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const vite = await createTestServer();
after(() => vite.close());
const { categoryError, categoryName, filterCategoryChoices, sortCategoryChoices } =
  await vite.ssrLoadModule('/src/app/logic/typeCategory.ts');
const { TypeCategory } = await vite.ssrLoadModule('/src/app/ui/TypeCategory.tsx');
const { applySetting, getSetting, setSaveHook } = await vite.ssrLoadModule(
  '/src/app/server/settings.ts',
);
const { KEYS } = await vite.ssrLoadModule('/src/shared/keys.ts');

test('category names pluralize the last word', () => {
  for (const [type, expected] of [
    ['drill bit set', 'Drill Bit Sets'],
    ['box', 'Boxes'],
    ['glass', 'Glasses'],
    ['saw', 'Saws'],
    ['lens', 'Lens'],
    ['battery', 'Batteries'],
    ['tray', 'Trays'],
  ]) {
    assert.equal(categoryName(type), expected);
  }
});

test('category validation checks the selected mode, trims new names, and scopes uniqueness to parent', () => {
  const cats = [{ id: 'drills', name: 'Drills', parent: 'tools', types: [] }];
  assert.equal(categoryError('add', undefined, '', cats), 'Pick a category');
  assert.equal(categoryError('add', cats[0], '', cats), null);
  assert.equal(categoryError('new', undefined, '   ', cats, 'tools'), 'Name is required');
  assert.equal(
    categoryError('new', undefined, '  dRilLs  ', cats, 'tools'),
    'There’s already a category with this name – use “Add to existing”',
  );
  assert.equal(categoryError('new', undefined, 'Drills', cats, 'hardware'), null);
  assert.equal(categoryError('new', undefined, ' Saws ', cats, 'tools'), null);
});

test('filterCategoryChoices boosts recent/current on empty query and ranks multi-word matches', () => {
  const cats = [
    { id: 'drills', name: 'Drills', parent: 'tools', types: ['drill'] },
    { id: 'bits', name: 'Bits', parent: 'custom:drills', types: ['drill bit'] },
    { id: 'workshop', name: 'Workshop', types: ['saw'] },
  ];
  const siteLabels = new Map([['tools', 'Tools']]);
  const choices = sortCategoryChoices(cats, 'tools', siteLabels);

  assert.deepEqual(
    filterCategoryChoices(choices, '', cats, siteLabels, 'custom:workshop', 'custom:bits').map(
      c => c.id,
    ),
    ['workshop', 'bits', 'drills'],
  );
  assert.deepEqual(
    filterCategoryChoices(choices, 'tool drill', cats, siteLabels).map(c => c.id),
    ['drills', 'bits'],
  );
  assert.deepEqual(
    filterCategoryChoices(choices, 'drills', cats, siteLabels).map(c => c.id),
    ['drills', 'bits'],
  );
});

function nodes(node) {
  if (node == null || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  return [node, ...nodes(node.props?.children)];
}

function pressKey(rows, target, overrides = {}) {
  let prevented = false;
  const previous = globalThis.HTMLElement;
  class Element {
    matches(selector) {
      const tag = target.tagName.toLowerCase();
      const inputType = tag === 'input' ? `[type="${target.type}"]` : '';
      return selector.split(', ').includes(tag + inputType);
    }
  }
  globalThis.HTMLElement = Element;
  try {
    rows
      .find(n => n.props.onKeyDownCapture)
      .props.onKeyDownCapture({
        key: 'Enter',
        target: new Element(),
        repeat: false,
        isComposing: false,
        metaKey: false,
        ctrlKey: false,
        preventDefault: () => {
          prevented = true;
        },
        ...overrides,
      });
  } finally {
    if (previous === undefined) delete globalThis.HTMLElement;
    else globalThis.HTMLElement = previous;
  }
  return prevented;
}

const lot = (itemType = 'cordless drill', category = { value: 'tools', label: 'Tools' }) => ({
  itemType,
  category,
  title: 'Cordless drill kit',
  ends_at: new Date(Date.now() + 10_000).toISOString(),
});

function dialog(t, categories, item = lot(), lots = [item]) {
  applySetting(KEYS.customCategories, categories);
  applySetting(KEYS.lastCategory, null);
  applySetting(KEYS.view, null);
  applySetting(KEYS.savedSearches, []);
  const saves = [];
  setSaveHook((key, value) => saves.push([key, value]));
  let closed = false;
  const vnode = h(TypeCategory, {
    lot: item,
    lots,
    onClose: () => {
      closed = true;
    },
  });
  // Exercise real hooks and event handlers without mounting the surrounding Dialog.
  vnode.__c = new Component(vnode.props);
  vnode.__c.setState = () => {};
  t.after(() => options.diffed(vnode));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return {
    render: () => {
      options.__r(vnode);
      return nodes(TypeCategory(vnode.props));
    },
    saves,
    closed: () => closed,
  };
}

test('boosts last-used category to top and Enter adds immediately', t => {
  const categories = [
    { id: 'drills', name: 'Drills', parent: 'tools', types: ['drill'] },
    { id: 'workshop', name: 'Workshop', types: ['saw'] },
  ];
  const d = dialog(t, categories);
  applySetting(KEYS.lastCategory, 'custom:workshop');
  const rows = d.render();
  const optionsList = rows.filter(n => n.props.role === 'option');
  assert.equal(optionsList.length, 2);
  assert.equal(optionsList[0].props['aria-selected'], true);

  assert.equal(pressKey(rows, { tagName: 'INPUT', type: 'search' }), true);
  assert.deepEqual(getSetting(KEYS.customCategories), [
    categories[0],
    { id: 'workshop', name: 'Workshop', types: ['saw', 'cordless drill'] },
  ]);
  assert.equal(d.closed(), true);
});

test('typing a new name with no matches highlights Create and Enter creates it under default parent', t => {
  const categories = [{ id: 'workshop', name: 'Workshop', types: ['saw'] }];
  const d = dialog(t, categories);
  d.render()
    .find(n => n.type === 'input' && n.props.type === 'search')
    .props.onInput({ currentTarget: { value: 'Power Drills' } });
  const rows = d.render();
  assert.equal(rows.filter(n => n.props.role === 'option').length, 0);
  assert.equal(pressKey(rows, { tagName: 'INPUT', type: 'search' }), true);

  const saved = getSetting(KEYS.customCategories);
  assert.equal(saved.length, 2);
  assert.equal(saved[1].name, 'Power Drills');
  assert.equal(saved[1].parent, 'tools');
  assert.deepEqual(saved[1].types, ['cordless drill']);
  assert.equal(d.closed(), true);
});

test('ArrowDown/ArrowUp navigates between existing categories and the Create option', t => {
  const categories = [
    { id: 'drills', name: 'Drills', parent: 'tools', types: ['drill'] },
    { id: 'workshop', name: 'Workshop', types: ['saw'] },
  ];
  const d = dialog(t, categories);
  // Initially index 0 (Drills), ArrowDown -> Workshop, ArrowDown -> Create ("Cordless Drills").
  assert.equal(
    pressKey(d.render(), { tagName: 'INPUT', type: 'search' }, { key: 'ArrowDown' }),
    true,
  );
  assert.equal(
    pressKey(d.render(), { tagName: 'INPUT', type: 'search' }, { key: 'ArrowDown' }),
    true,
  );
  assert.equal(pressKey(d.render(), { tagName: 'INPUT', type: 'search' }), true);

  const saved = getSetting(KEYS.customCategories);
  assert.equal(saved.length, 3);
  assert.equal(saved[2].name, 'Cordless Drills');
  assert.equal(saved[2].parent, 'tools');
  assert.equal(d.closed(), true);
});

test('clicking the + subcategory button sets that category as parent and highlights Create', t => {
  const categories = [{ id: 'drills', name: 'Drills', parent: 'tools', types: ['drill'] }];
  const d = dialog(t, categories);
  const subBtn = d.render().find(n => n.props?.class?.includes('type-cat-sub'));
  subBtn.props.onClick({ stopPropagation: () => {} });
  const rows = d.render();
  assert.equal(rows.find(n => n.type === 'select').props.value, 'custom:drills');
  assert.equal(pressKey(rows, { tagName: 'INPUT', type: 'search' }), true);

  const saved = getSetting(KEYS.customCategories);
  assert.equal(saved.length, 2);
  assert.equal(saved[1].name, 'Cordless Drills');
  assert.equal(saved[1].parent, 'custom:drills');
  assert.equal(d.closed(), true);
});

test('toggling similar-type chips includes them when clicking a category row', t => {
  const categories = [{ id: 'drills', name: 'Drills', parent: 'tools', types: ['drill'] }];
  const item = lot('cordless drill');
  const lots = [item, lot('impact drill'), lot('hammer drill')];
  const d = dialog(t, categories, item, lots);
  // Click "All" to include both similar types.
  d.render()
    .find(n => n.props?.class?.includes('type-cat-all'))
    .props.onClick();
  // One-click the category row to add immediately.
  d.render()
    .find(n => n.props?.class === 'type-cat-pick')
    .props.onClick();

  const saved = getSetting(KEYS.customCategories);
  assert.deepEqual(saved[0].types, ['drill', 'cordless drill', 'hammer drill', 'impact drill']);
  assert.equal(d.closed(), true);
});

for (const mode of ['add', 'new']) {
  for (const target of [
    { tagName: 'DIALOG' },
    { tagName: 'FORM' },
    { tagName: 'INPUT', type: 'search' },
  ]) {
    test(`Enter triggers ${mode} from the dialog or search field: ${JSON.stringify(target)}`, t => {
      const categories =
        mode === 'add' ? [{ id: 'workshop', name: 'Workshop', types: ['saw'] }] : [];
      const d = dialog(t, categories);
      assert.equal(pressKey(d.render(), target), true);
      const saved = getSetting(KEYS.customCategories);
      if (mode === 'add') {
        assert.deepEqual(saved, [
          { id: 'workshop', name: 'Workshop', types: ['saw', 'cordless drill'] },
        ]);
      } else {
        assert.equal(saved.length, 1);
        assert.equal(typeof saved[0].id, 'string');
        assert.equal(saved[0].name, 'Cordless Drills');
        assert.equal(saved[0].parent, 'tools');
        assert.deepEqual(saved[0].types, ['cordless drill']);
      }
      assert.equal(d.saves.filter(([key]) => key === KEYS.customCategories).length, 1);
      assert.equal(d.closed(), true);
    });
  }
}

for (const target of [
  { tagName: 'SELECT' },
  { tagName: 'BUTTON', textContent: 'Close' },
  { tagName: 'A' },
]) {
  test(`Enter preserves the focused control's native action: ${JSON.stringify(target)}`, t => {
    const d = dialog(t, [{ id: 'workshop', name: 'Workshop', types: ['saw'] }]);
    assert.equal(pressKey(d.render(), target), false);
    assert.deepEqual(d.saves, []);
    assert.equal(d.closed(), false);
  });
}

test('Cmd/Ctrl+Enter commits even from a select or button, while composition and repeats are ignored', t => {
  const d = dialog(t, []);
  const rows = d.render();
  assert.equal(pressKey(rows, { tagName: 'FORM' }, { isComposing: true }), false);
  assert.equal(pressKey(rows, { tagName: 'FORM' }, { repeat: true }), true);
  assert.equal(pressKey(rows, { tagName: 'FORM' }, { key: 'Escape' }), false);
  assert.equal(pressKey(rows, { tagName: 'FORM' }, { key: ' ' }), false);
  assert.deepEqual(d.saves, []);
  assert.equal(d.closed(), false);

  assert.equal(pressKey(rows, { tagName: 'SELECT' }, { metaKey: true }), true);
  assert.equal(d.closed(), true);
});
