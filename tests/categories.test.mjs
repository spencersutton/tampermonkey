import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { createTestServer } from './vite.mjs';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
};

const vite = await createTestServer();
after(() => vite.close());
const { saveCustomCategories } = await vite.ssrLoadModule('/src/app/server/categories.ts');
const { applySetting, getSetting, setSaveHook } = await vite.ssrLoadModule(
  '/src/app/server/settings.ts',
);
const { KEYS } = await vite.ssrLoadModule('/src/shared/keys.ts');
const { DEFAULT_VIEW } = await vite.ssrLoadModule('/src/app/logic/viewState.ts');
const { computeFacets } = await vite.ssrLoadModule('/src/app/logic/facets.ts');
const { suggestName } = await vite.ssrLoadModule('/src/app/logic/savedSearches.ts');
const { groupCategories, splitHiddenCategories, syncCategoryCollapse } = await vite.ssrLoadModule(
  '/src/app/logic/categories.ts',
);
const { chipsFor } = await vite.ssrLoadModule('/src/app/logic/refinements.ts');

function setup(categories, selected) {
  storage.clear();
  applySetting(KEYS.customCategories, categories);
  applySetting(KEYS.view, { ...DEFAULT_VIEW, categories: selected, search: 'drill' });
  applySetting(KEYS.savedSearches, [
    {
      id: 'one',
      name: 'Search',
      view: { ...DEFAULT_VIEW, categories: selected },
      lastViewedAt: 123,
    },
    {
      id: 'old',
      name: 'Old search',
      view: { search: 'old' },
      lastViewedAt: 456,
    },
  ]);
  const saves = [];
  saves.calls = 0;
  setSaveHook(entries => {
    saves.calls++;
    saves.push(...entries);
  });
  return saves;
}

test('renames and deletions update current and saved filters without changing other fields', () => {
  const saves = setup(
    [{ name: 'Drills' }, { name: 'Saws' }, { name: 'Tools' }],
    ['custom:Drills', 'custom:Saws', 'tools', 'custom:Tools'],
  );
  const next = [{ name: 'Power Drills' }, { name: 'Tools' }];
  saveCustomCategories(next, new Map([['Drills', 'Power Drills']]));

  assert.deepEqual(getSetting(KEYS.customCategories), next);
  assert.deepEqual(getSetting(KEYS.view).categories, [
    'custom:Power Drills',
    'tools',
    'custom:Tools',
  ]);
  assert.equal(getSetting(KEYS.view).search, 'drill');
  const searches = getSetting(KEYS.savedSearches);
  assert.deepEqual(searches[0].view.categories, ['custom:Power Drills', 'tools', 'custom:Tools']);
  assert.equal(searches[0].lastViewedAt, 123);
  assert.deepEqual(searches[1].view.categories, []);
  assert.deepEqual(
    saves.map(([key]) => key),
    [KEYS.customCategories, KEYS.view, KEYS.savedSearches],
  );
  assert.equal(saves.calls, 1); // one request, so other devices get every change together
  assert.equal(storage.has(`tlx:${KEYS.savedSearches}`), false);
});

test('removes filters when moving item types leaves a category empty', () => {
  setup(
    [
      { name: 'Old', types: ['drill'] },
      { name: 'Target', types: ['saw'] },
    ],
    ['custom:Old', 'custom:Target'],
  );
  saveCustomCategories([{ name: 'Target', types: ['saw', 'drill'] }]);
  assert.deepEqual(getSetting(KEYS.view).categories, ['custom:Target']);
  assert.deepEqual(getSetting(KEYS.savedSearches)[0].view.categories, ['custom:Target']);
});

test('applies renames simultaneously and respects a deleted category recreated with the same name', () => {
  setup([{ name: 'A' }, { name: 'B' }, { name: 'C' }], ['custom:A', 'custom:B', 'custom:C']);
  saveCustomCategories(
    [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
    new Map([
      ['A', 'B'],
      ['B', 'A'],
      ['C', null],
    ]),
  );
  assert.deepEqual(getSetting(KEYS.view).categories, ['custom:B', 'custom:A']);
  assert.deepEqual(getSetting(KEYS.savedSearches)[0].view.categories, ['custom:B', 'custom:A']);
});

test('does not rewrite filters when categories are only added, changed, or reordered', () => {
  const saves = setup([{ name: 'A', types: ['drill'] }, { name: 'B' }], ['custom:A', 'tools']);
  saveCustomCategories(
    [{ name: 'B' }, { name: 'A', types: ['saw'] }, { name: 'C' }],
    new Map([
      ['A', 'A'],
      ['B', 'B'],
    ]),
  );
  assert.deepEqual(getSetting(KEYS.view).categories, ['custom:A', 'tools']);
  assert.deepEqual(
    saves.map(([key]) => key),
    [KEYS.customCategories],
  );
});

test('a later rename uses the categories saved by the previous apply', () => {
  setup([{ name: 'A' }], ['custom:A']);
  saveCustomCategories([{ name: 'B' }], new Map([['A', 'B']]));
  saveCustomCategories([{ name: 'C' }], new Map([['B', 'C']]));
  assert.deepEqual(getSetting(KEYS.view).categories, ['custom:C']);
  assert.deepEqual(getSetting(KEYS.savedSearches)[0].view.categories, ['custom:C']);
});

test('deleting a selected category moves the view to its parent if it has one', async () => {
  const { lots } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
  const future = new Date(Date.now() + 3_600_000).toISOString();
  const lot = (id, itemType) => ({
    id,
    title: `Lot ${id}`,
    lot_number: `${id}`,
    auction_period: 'test',
    category: { value: 'tools', label: 'Tools' },
    condition: { value: 1, display_name: 'New' },
    location: { id: 1, name: 'Raleigh' },
    itemType,
    ends_at: future,
    current_price: 10,
    estimated_retail_price: 0,
    transfer_fee: 0,
    is_transferable: false,
    images: [],
    bid_count: 0,
  });
  const catalog = [lot(1, 'hammer'), lot(2, 'drill'), lot(3, 'cordless drill'), lot(4, 'saw')];
  lots.value = new Map(catalog.map(l => [l.id, l]));

  try {
    const initial = [
      { id: 'drills', name: 'Drills', parent: 'tools', types: ['drill'] },
      { id: 'cordless', name: 'Cordless', parent: 'custom:drills', types: ['cordless drill'] },
      { id: 'saws', name: 'Saws', parent: 'tools', types: ['saw'] },
    ];

    // Deleting a selected leaf moves to its custom parent; saved searches still just drop it.
    setup(initial, ['custom:cordless']);
    saveCustomCategories(
      initial.filter(c => c.id !== 'cordless'),
      new Map([['custom:cordless', null]]),
    );
    assert.deepEqual(getSetting(KEYS.view).categories, ['custom:drills']);
    assert.deepEqual(getSetting(KEYS.savedSearches)[0].view.categories, []);

    // Deleting a selected branch with children moves to its parent (not down to its promoted child),
    // excluding any hidden siblings.
    setup(initial, ['custom:drills', 'custom:cordless']);
    applySetting(KEYS.hiddenCategories, ['custom:saws']);
    saveCustomCategories(
      [
        { id: 'cordless', name: 'Cordless', parent: 'tools', types: ['cordless drill'] },
        { id: 'saws', name: 'Saws', parent: 'tools', types: ['saw'] },
      ],
      new Map([['custom:drills', null]]),
    );
    assert.deepEqual(getSetting(KEYS.view).categories, ['tools', 'custom:cordless']);
    applySetting(KEYS.hiddenCategories, []);

    // Deleting both a selected category and its parent walks up to the nearest surviving ancestor.
    setup(initial, ['custom:cordless']);
    saveCustomCategories(
      [{ id: 'saws', name: 'Saws', parent: 'tools', types: ['saw'] }],
      new Map([
        ['custom:cordless', null],
        ['custom:drills', null],
      ]),
    );
    assert.deepEqual(getSetting(KEYS.view).categories, ['tools', 'custom:saws']);

    // Deleting a subcategory while already viewing its parent stays in the parent.
    setup(initial, ['tools', 'custom:drills', 'custom:cordless', 'custom:saws']);
    saveCustomCategories(
      [
        { id: 'drills', name: 'Drills', parent: 'tools', types: ['drill'] },
        { id: 'cordless', name: 'Cordless', parent: 'custom:drills', types: ['cordless drill'] },
      ],
      new Map([['custom:saws', null]]),
    );
    assert.deepEqual(getSetting(KEYS.view).categories, [
      'tools',
      'custom:drills',
      'custom:cordless',
    ]);
  } finally {
    lots.value = new Map();
  }
});

test('category edits do not create a saved view in a new browser', () => {
  setup([{ name: 'Drills' }], []);
  applySetting(KEYS.view, null);
  saveCustomCategories([{ name: 'Power Drills' }], new Map([['Drills', 'Power Drills']]));

  assert.equal(getSetting(KEYS.view), null);
});

const facet = (label, count = 0, value = `custom:${label}`, parent = undefined) => ({
  value,
  label,
  count,
  ...(parent ? { parent } : {}),
});
const facetsFor = (categories, siteCategories = []) => ({
  categories,
  siteCategories,
  conditions: [],
  locations: [],
  types: [],
  brands: [],
  attrs: [],
  prices: [],
});

test('multi-tier categories nest under their explicit parent and sort each tier A-Z', () => {
  const groups = groupCategories(
    facetsFor(
      [
        facet('Cordless', 3, 'custom:cordless', 'custom:drills'),
        facet('Saws', 2, 'custom:saws', 'tools'),
        facet('Drills', 1, 'custom:drills', 'tools'),
        facet('Corded', 4, 'custom:corded', 'custom:drills'),
        facet('Bits', 5, 'custom:bits', 'hardware'),
      ],
      [facet('Tools', 10, 'tools'), facet('Tools & Hardware', 5, 'hardware')],
    ),
  );
  assert.deepEqual(groups, [
    {
      facet: facet('Tools', 0, 'tools'),
      subs: [
        {
          facet: facet('Drills', 1, 'custom:drills', 'tools'),
          subs: [
            { facet: facet('Corded', 4, 'custom:corded', 'custom:drills'), subs: [] },
            { facet: facet('Cordless', 3, 'custom:cordless', 'custom:drills'), subs: [] },
          ],
        },
        { facet: facet('Saws', 2, 'custom:saws', 'tools'), subs: [] },
      ],
    },
    {
      facet: facet('Tools & Hardware', 0, 'hardware'),
      subs: [{ facet: facet('Bits', 5, 'custom:bits', 'hardware'), subs: [] }],
    },
  ]);
});

test('custom roots can head children, names with dashes stay intact, and missing/cyclic parents fall back to top level', () => {
  const groups = groupCategories(
    facetsFor(
      [
        facet('Workshop', 1, 'custom:workshop', 'custom:favs'),
        facet('Favorites', 2, 'custom:favs'),
        facet('All-in-One - Kit', 3, 'custom:kit', 'tools'),
        facet('Orphan', 4, 'custom:orphan', 'custom:missing'),
        facet('CycleA', 1, 'custom:a', 'custom:b'),
        facet('CycleB', 1, 'custom:b', 'custom:a'),
      ],
      [facet('Tools', 12, 'tools')],
    ),
  );
  const byLabel = Object.fromEntries(groups.map(g => [g.facet.label, g]));
  assert.equal(byLabel.Favorites.subs[0].facet.label, 'Workshop');
  assert.deepEqual(
    byLabel.Tools.subs.map(g => g.facet.label),
    ['All-in-One - Kit'],
  );
  assert.ok(byLabel.Orphan);
  assert.ok(byLabel.CycleA || byLabel.CycleB);
});

test('facets retain empty custom ancestors via parent links but not unrelated empty categories or closed lots', () => {
  const cats = [
    { id: 'drills', name: 'Drills', parent: 'tools', types: ['drill'] },
    { id: 'cordless', name: 'Cordless', parent: 'custom:drills', types: ['cordless drill'] },
    { id: 'unused', name: 'Unused', types: ['saw'] },
    { id: 'corded', name: 'Corded', parent: 'custom:drills', types: ['corded drill'] },
  ];
  const lot = (itemType, endsAt = 2) => ({
    itemType,
    ends_at: new Date(endsAt).toISOString(),
    category: { value: 'tools', label: 'Tools' },
    condition: { value: 1, display_name: 'New' },
    location: { id: 1, name: 'Raleigh' },
  });
  const facets = computeFacets([lot('cordless drill'), lot('corded drill', 0)], 1, cats);
  assert.deepEqual(facets.categories, [
    facet('Cordless', 1, 'custom:cordless', 'custom:drills'),
    facet('Drills', 0, 'custom:drills', 'tools'),
  ]);
  const groups = groupCategories(facets);
  assert.equal(groups[0].facet.count, 0);
  assert.equal(groups[0].subs[0].facet.label, 'Drills');
  assert.equal(groups[0].subs[0].subs[0].facet.label, 'Cordless');
});

test('chips and saved-search names collapse a full parent branch and format subcategory paths', () => {
  const facets = facetsFor(
    [
      facet('Tools', 2, 'tools'),
      facet('Drills', 1, 'custom:drills', 'tools'),
      facet('Cordless', 3, 'custom:cordless', 'custom:drills'),
    ],
    [facet('Tools', 6, 'tools')],
  );
  const fullBranch = {
    ...DEFAULT_VIEW,
    categories: ['tools', 'custom:drills', 'custom:cordless'],
  };
  assert.deepEqual(
    chipsFor(fullBranch, facets).map(c => c.label),
    ['Tools'],
  );
  assert.equal(suggestName(fullBranch, facets), 'Tools');

  const leafOnly = { ...DEFAULT_VIEW, categories: ['custom:cordless'] };
  assert.deepEqual(
    chipsFor(leafOnly, facets).map(c => c.label),
    ['Tools › Drills › Cordless'],
  );
  assert.equal(suggestName(leafOnly, facets), 'Tools › Drills › Cordless');

  const ownOnly = { ...DEFAULT_VIEW, categories: ['tools'] };
  assert.deepEqual(
    chipsFor(ownOnly, facets).map(c => c.label),
    ['Tools (other)'],
  );
});

test('saveCustomCategories updates hiddenCategories on rename, deletion, and reparenting', () => {
  setup([{ name: 'A' }, { name: 'B' }, { name: 'C' }], []);
  applySetting(KEYS.hiddenCategories, ['pets', 'custom:A', 'custom:B', 'custom:C']);
  saveCustomCategories(
    [{ name: 'A2' }, { name: 'C', parent: 'tools' }],
    new Map([
      ['A', 'A2'],
      ['B', null],
    ]),
  );
  assert.deepEqual(getSetting(KEYS.hiddenCategories), ['pets', 'custom:A2', 'custom:C']);
});

test('splitHiddenCategories prunes hidden subcategories at any level and labels them by path', () => {
  const groups = groupCategories(
    facetsFor(
      [
        facet('Tools', 1, 'tools'),
        facet('Drills', 1, 'custom:drills', 'tools'),
        facet('Cordless', 1, 'custom:cordless', 'custom:drills'),
        facet('Saws', 1, 'custom:saws', 'tools'),
      ],
      [facet('Tools', 0, 'tools')],
    ),
  );
  const { visible, hidden } = splitHiddenCategories(
    groups,
    new Set(['custom:drills', 'custom:cordless']),
  );
  assert.deepEqual(
    visible.map(g => [g.facet.value, g.subs.map(s => s.facet.value)]),
    [['tools', ['custom:saws']]],
  );
  assert.deepEqual(
    hidden.map(g => [g.facet.label, g.subs.length]),
    [
      ['Tools › Drills › Cordless', 0],
      ['Tools › Drills', 0],
    ],
  );
});

test('syncCategoryCollapse expands focused categories, collapses unfocused ones, and respects a collapsed Category menu', () => {
  const groups = groupCategories(
    facetsFor(
      [
        facet('Tools', 2, 'tools'),
        facet('Drills', 1, 'custom:drills', 'tools'),
        facet('Cordless', 3, 'custom:cordless', 'custom:drills'),
        facet('Saws', 1, 'custom:saws', 'tools'),
        facet('Garden', 2, 'garden'),
        facet('Mowers', 1, 'custom:mowers', 'garden'),
      ],
      [facet('Tools', 7, 'tools'), facet('Garden', 3, 'garden')],
    ),
  );
  const allOpen = {
    words: false,
    'cat:tools': false,
    'cat:custom:drills': false,
    'cat:garden': false,
  };

  // Clearing selection collapses every category while keeping non-category keys.
  assert.deepEqual(syncCategoryCollapse(allOpen, groups, []), { words: false });

  // Selecting a nested leaf from a collapsed tree expands its ancestors.
  assert.deepEqual(syncCategoryCollapse({ words: false }, groups, ['custom:cordless']), {
    words: false,
    'cat:tools': false,
    'cat:custom:drills': false,
  });

  // Explicitly collapsed ancestors are expanded and unrelated branches are collapsed.
  assert.deepEqual(
    syncCategoryCollapse({ words: false, 'cat:tools': true, 'cat:garden': false }, groups, [
      'custom:cordless',
    ]),
    {
      words: false,
      'cat:tools': false,
      'cat:custom:drills': false,
    },
  );

  // Selecting a parent expands that parent and collapses nested children & other roots.
  assert.deepEqual(
    syncCategoryCollapse(allOpen, groups, [
      'tools',
      'custom:drills',
      'custom:cordless',
      'custom:saws',
    ]),
    { words: false, 'cat:tools': false },
  );

  // Selecting "Other" (parent value only) expands the parent and collapses subcategories.
  assert.deepEqual(syncCategoryCollapse({ words: false }, groups, ['tools']), {
    words: false,
    'cat:tools': false,
  });

  // Selecting a hidden category (or its subcategory) expands the Hidden section too.
  assert.deepEqual(
    syncCategoryCollapse(
      { words: false, 'f-hidden-cats': true },
      groups,
      ['custom:mowers'],
      ['garden'],
    ),
    {
      words: false,
      'f-hidden-cats': false,
      'cat:garden': false,
    },
  );

  // When the Category menu itself is collapsed, nothing is expanded or modified.
  const menuCollapsed = { words: false, 'f-category': true, 'f-hidden-cats': true };
  assert.equal(
    syncCategoryCollapse(menuCollapsed, groups, ['custom:cordless'], ['garden']),
    menuCollapsed,
  );

  // Returns the same object reference when focused categories are already open and none unfocused.
  const stable = { words: false, 'cat:garden': false };
  assert.equal(syncCategoryCollapse(stable, groups, ['garden', 'custom:mowers']), stable);
});

test('categorySelection expands parent categories to include nested subcategories', async () => {
  const { categorySelection } = await vite.ssrLoadModule('/src/app/logic/categories.ts');
  const facets = {
    siteCategories: [{ value: 'tools', label: 'Tools', count: 5 }],
    categories: [
      { value: 'tools', label: 'Tools', count: 2 },
      { value: 'custom:drills', label: 'Drills', parent: 'tools', count: 1 },
      { value: 'custom:cordless', label: 'Cordless', parent: 'custom:drills', count: 2 },
    ],
  };
  assert.deepEqual(categorySelection('tools', facets), [
    'tools',
    'custom:drills',
    'custom:cordless',
  ]);
  assert.deepEqual(categorySelection('custom:drills', facets), [
    'custom:drills',
    'custom:cordless',
  ]);
  assert.deepEqual(categorySelection('custom:cordless', facets), ['custom:cordless']);
  assert.deepEqual(categorySelection('unknown', facets), ['unknown']);
});

test('clean normalizes pinnedAttrs and omits empty lists', async () => {
  const { clean } = await vite.ssrLoadModule('/src/app/logic/categoryEditor.ts');
  assert.deepEqual(
    clean({ id: 'a', name: ' Drills ', parent: null, types: ['drill'], pinnedAttrs: [] }),
    { id: 'a', name: 'Drills', types: ['drill'] },
  );
  assert.deepEqual(
    clean({
      id: 'b',
      name: 'Cables',
      parent: 'tools',
      types: ['cable'],
      pinnedAttrs: [' Voltage ', 'voltage', '', 'Gauge'],
    }),
    {
      id: 'b',
      name: 'Cables',
      parent: 'tools',
      types: ['cable'],
      pinnedAttrs: ['voltage', 'gauge'],
    },
  );
});
