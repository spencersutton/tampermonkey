import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { Component, h, options } from 'preact';

import { createTestServer } from './vite.mjs';

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const vite = await createTestServer();
after(() => vite.close());
const {
  addTypesToDraft,
  assignLotsToDrafts,
  buildEditorTree,
  categoryDraftError,
  clean,
  removeDraft,
} = await vite.ssrLoadModule('/src/app/logic/categoryEditor.ts');
const { CategoryDetailPane } = await vite.ssrLoadModule('/src/app/ui/CategoryDetailPane.tsx');
const { CategoryEditor } = await vite.ssrLoadModule('/src/app/ui/CategoryEditor.tsx');
const { applySetting } = await vite.ssrLoadModule('/src/app/server/settings.ts');
const { KEYS } = await vite.ssrLoadModule('/src/shared/keys.ts');

test('category drafts save id, trimmed names, optional parent, and item types', () => {
  assert.deepEqual(
    clean({ key: 1, id: 'c1', from: null, name: ' Tools ', parent: null, types: [] }),
    {
      id: 'c1',
      name: 'Tools',
      types: [],
    },
  );
  assert.deepEqual(
    clean({
      key: 2,
      id: 'c2',
      from: 'custom:c2',
      name: ' Drills ',
      parent: 'tools',
      types: ['drill', 'bit'],
    }),
    {
      id: 'c2',
      name: 'Drills',
      parent: 'tools',
      types: ['drill', 'bit'],
    },
  );
});

test('category draft validation checks sibling uniqueness and prevents cycles', () => {
  const empty = { key: 1, id: 'c1', from: null, name: 'Batteries', parent: 'tools', types: [] };
  const blank = { key: 2, id: 'c2', from: null, name: '   ', parent: null, types: [] };
  const dupSibling = {
    key: 3,
    id: 'c3',
    from: null,
    name: 'batteries',
    parent: 'tools',
    types: ['battery'],
  };
  const sameNameDifferentParent = {
    key: 4,
    id: 'c4',
    from: null,
    name: 'Batteries',
    parent: 'electronics',
    types: ['aa battery'],
  };
  const cyclic = {
    key: 5,
    id: 'c5',
    from: null,
    name: 'Loop',
    parent: 'custom:c5',
    types: [],
  };
  assert.equal(categoryDraftError(empty, [empty]), null);
  assert.equal(categoryDraftError(blank, [blank]), 'Name is required');
  assert.equal(
    categoryDraftError(dupSibling, [empty, dupSibling]),
    'Another category under this parent has this name',
  );
  assert.equal(categoryDraftError(sameNameDifferentParent, [empty, sameNameDifferentParent]), null);
  assert.equal(categoryDraftError(cyclic, [cyclic]), 'Category cannot be nested under itself');
});

test('removeDraft reparents direct children to the deleted category parent', () => {
  const parent = {
    key: 1,
    id: 'drills',
    from: 'custom:drills',
    name: 'Drills',
    parent: 'tools',
    types: [],
  };
  const child = {
    key: 2,
    id: 'cordless',
    from: 'custom:cordless',
    name: 'Cordless',
    parent: 'custom:drills',
    types: [],
  };
  const next = removeDraft([parent, child], parent);
  assert.deepEqual(next, [{ ...child, parent: 'tools' }]);
});

test('buildEditorTree groups site-parented drafts under site headers with nested depths', () => {
  const drafts = [
    { key: 1, id: 'cordless', from: null, name: 'Cordless', parent: 'custom:drills', types: [] },
    { key: 2, id: 'drills', from: null, name: 'Drills', parent: 'tools', types: [] },
    { key: 3, id: 'favs', from: null, name: 'Favorites', parent: null, types: [] },
  ];
  const rows = buildEditorTree(drafts, [{ value: 'tools', label: 'Tools' }]);
  assert.deepEqual(
    rows.map(r => (r.kind === 'site' ? ['site', r.label] : ['draft', r.draft.name, r.depth])),
    [
      ['draft', 'Favorites', 0],
      ['site', 'Tools'],
      ['draft', 'Drills', 1],
      ['draft', 'Cordless', 2],
    ],
  );
});

test('addTypesToDraft moves item types out of other drafts so lots move to the target category', () => {
  const powerTools = {
    key: 1,
    id: 'power',
    from: 'custom:power',
    name: 'Power Tools',
    parent: null,
    types: ['drill', 'saw'],
  };
  const workshop = {
    key: 2,
    id: 'workshop',
    from: 'custom:workshop',
    name: 'Workshop',
    parent: null,
    types: ['workbench'],
  };
  const next = addTypesToDraft([powerTools, workshop], workshop.key, 'Drill, clamp');
  assert.deepEqual(next[0].types, ['saw']);
  assert.deepEqual(next[1].types, ['workbench', 'drill', 'clamp']);

  // Verify lots of type 'drill' now assign to Workshop even though Power Tools sorts earlier.
  const drillLot = { id: 1, itemType: 'drill', category: { value: 'tools', label: 'Tools' } };
  const taken = assignLotsToDrafts(next, [drillLot]);
  assert.deepEqual(taken.get(powerTools.key), []);
  assert.deepEqual(taken.get(workshop.key), [drillLot]);

  // Adding an already-assigned type is a no-op.
  assert.equal(addTypesToDraft(next, workshop.key, 'drill'), next);
});

function nodes(node) {
  if (node == null || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  return [node, ...nodes(node.props?.children)];
}

test('CategoryEditor counts item-type chips across all open lots while scoping suggestions to visibleCategories', t => {
  applySetting(KEYS.customCategories, [
    { id: 'drills', name: 'Drills', parent: 'tools', types: ['drill'] },
  ]);
  const lot = (id, itemType) => ({
    id,
    itemType,
    category: { value: 'tools', label: 'Tools' },
    title: `${itemType} ${id}`,
    description: null,
  });
  const lots = [lot(1, 'drill'), lot(2, 'drill'), lot(3, 'saw')];
  const vnode = h(CategoryEditor, {
    lots,
    visibleCategories: ['tools'],
    initialCategory: 'custom:drills',
    onClose: () => {},
  });
  vnode.__c = new Component(vnode.props);
  vnode.__c.setState = () => {};
  t.after(() => options.diffed(vnode));
  options.__r(vnode);
  const pane = nodes(CategoryEditor(vnode.props)).find(n => n.type === CategoryDetailPane);
  assert.ok(pane);
  assert.equal(pane.props.typeCounts.get('drill'), 2);
  assert.deepEqual(pane.props.typeSuggestions, [['saw', 1]]);
});
