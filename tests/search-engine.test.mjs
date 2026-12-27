import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

import { createTestServer } from './vite.mjs';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
};
const vite = await createTestServer();
after(() => vite.close());
const search = await vite.ssrLoadModule('/src/shared/search.ts');
const { AttrKey } = await vite.ssrLoadModule('/src/shared/attrs.ts');
const { DEFAULT_VIEW, normalizeView } = await vite.ssrLoadModule('/src/app/logic/viewState.ts');
const { allAttrFacets, attrGroupsFromLots, computeFacets, contextualFacets } =
  await vite.ssrLoadModule('/src/app/logic/facets.ts');
const { computeView } = await vite.ssrLoadModule('/src/app/logic/view.ts');
const { pinnedAttrsForCategories } = await vite.ssrLoadModule('/src/app/logic/categoryTree.ts');
const { savedFilters } = await vite.ssrLoadModule('/src/app/logic/savedSearches.ts');
const { chipsFor } = await vite.ssrLoadModule('/src/app/logic/refinements.ts');
const { suggest } = await vite.ssrLoadModule('/src/app/logic/suggest.ts');
const { navFromUrl, navToUrl } = await vite.ssrLoadModule('/src/app/logic/history.ts');

const now = Date.now();
const ex = {
  filters: [],
  filterOn: false,
  removeFiltered: false,
  customCategories: [],
};
let nextId = 1;
const lot = (title, patch = {}) => ({
  id: nextId++,
  title,
  lot_number: `L-${nextId}`,
  auction_period: 'test',
  category: { value: 'tools', label: 'Tools' },
  condition: { value: 1, display_name: 'New' },
  location: { id: 1, name: 'Raleigh' },
  ends_at: new Date(now + 2 * 3_600_000).toISOString(),
  firstSeenAt: now,
  current_price: 20,
  estimated_retail_price: 0,
  transfer_fee: 0,
  is_transferable: false,
  images: [],
  bid_count: 0,
  version: 1,
  ...patch,
});
const run = (items, view = {}) =>
  computeView(items, { ...DEFAULT_VIEW, ...view }, 'Raleigh', ex, now);
const titles = result => result.rows.map(r => r.lot.title);

test('brand ratings use cached names, count alternatives and round-trip unrated selections', () => {
  const items = [
    lot('Drill A', { brand: 'Old' }),
    lot('Drill B', { brand: 'Generic' }),
    lot('Drill C', { brand: 'Unlisted' }),
    lot('Drill D', { brand: null }),
    lot('Saw', { brand: 'Generic' }),
  ];
  const details = {
    brands: new Map([[items[0].id, '  Acme   Co ']]),
    models: new Map(),
    brandRatings: new Map([
      ['acme co', 5],
      ['generic', 1],
    ]),
  };
  const view = normalizeView({ search: 'drill', brandRatings: [5, 0, 5, -1, 6] });
  const result = computeView(items, view, 'Raleigh', ex, now, details);
  assert.deepEqual(titles(result).toSorted(), ['Drill A', 'Drill C', 'Drill D']);
  const all = computeFacets(items, now, [], details);
  const facets = contextualFacets(all, result.facetCounts, view);
  assert.deepEqual(
    facets.brandRatings.map(option => option.count),
    [1, 0, 0, 0, 1, 2],
  );
  assert.deepEqual(chipsFor(view, facets).find(chip => chip.key === 'brandRating:0').remove, {
    brandRatings: [5],
  });
  assert.deepEqual(savedFilters(view).brandRatings, [5, 0]);
  const url = navToUrl({ view, page: 1 });
  assert.deepEqual(navFromUrl(url.slice(1)).view.brandRatings, [5, 0]);
});

beforeEach(() => {
  storage.clear();
  nextId = 1;
});

test('parseQuery reads negation, field qualifiers and phrases', () => {
  assert.deepEqual(search.parseQuery('-used type:"pressure washer" brand:ryobi drill'), [
    { field: null, value: 'used', phrase: false, negate: true },
    { field: 'type', value: 'pressure washer', phrase: true, negate: false },
    { field: 'brand', value: 'ryobi', phrase: false, negate: false },
    { field: null, value: 'drill', phrase: false, negate: false },
  ]);
  assert.deepEqual(search.parseQuery('a-123 -'), [
    { field: null, value: 'a-123', phrase: false, negate: false },
    { field: null, value: '-', phrase: false, negate: false },
  ]);
  const q = 'brand:"Black & Decker" -"open box" saw';
  assert.equal(search.formatQuery(search.parseQuery(q)), q.toLowerCase());
});

test('plural and singular forms match; short words only match at word starts', () => {
  const items = [
    lot('Cordless Drill'),
    lot('Lithium Batteries 2-Pack'),
    lot('Back Pack Sprayer'),
    lot('Portable AC Unit'),
  ];
  assert.deepEqual(titles(run(items, { search: 'drills' })), ['Cordless Drill']);
  assert.deepEqual(titles(run(items, { search: 'battery' })), ['Lithium Batteries 2-Pack']);
  assert.deepEqual(titles(run(items, { search: 'ac' })), ['Portable AC Unit']);
  assert.deepEqual(titles(run(items, { search: '"drills"' })), [], 'phrases match exactly');
});

test('item types are searchable, with a type: qualifier', () => {
  const items = [
    lot('Ryobi 2000 PSI Electric Washer', { itemType: 'pressure washer' }),
    lot('Pressure Washer Surface Cleaner', { itemType: 'surface cleaner' }),
    lot('Dishwasher'),
  ];
  assert.deepEqual(titles(run(items, { search: 'type:"pressure washer"' })), [
    'Ryobi 2000 PSI Electric Washer',
  ]);
  assert.deepEqual(titles(run(items, { search: 'type:cleaners' })), [
    'Pressure Washer Surface Cleaner',
  ]);
});

test('negated words exclude lots', () => {
  const items = [lot('Drill Bit Set'), lot('Cordless Drill'), lot('Drill Press')];
  assert.deepEqual(titles(run(items, { search: 'drill -bit -press' })), ['Cordless Drill']);
  assert.deepEqual(titles(run(items, { search: '-drill' })), []);
});

test('brand:NULL (exact case) matches lots with a null/missing brand', () => {
  const items = [
    lot('Unbranded Drill', { brand: null }),
    lot('Blank Brand Saw', { brand: '   ' }),
    lot('Literal Null Brand', { brand: 'Null' }),
    lot('DeWalt Driver', { brand: 'DeWalt' }),
  ];
  assert.deepEqual(titles(run(items, { search: 'brand:NULL' })), [
    'Unbranded Drill',
    'Blank Brand Saw',
  ]);
  assert.deepEqual(titles(run(items, { search: 'brand:"NULL"' })), [
    'Unbranded Drill',
    'Blank Brand Saw',
  ]);
  assert.deepEqual(titles(run(items, { search: 'brand:null' })), ['Literal Null Brand']);
  assert.deepEqual(titles(run(items, { search: 'brand:Null' })), ['Literal Null Brand']);
  assert.deepEqual(titles(run(items, { search: '-brand:NULL' })), [
    'Literal Null Brand',
    'DeWalt Driver',
  ]);
  assert.equal(search.formatQuery(search.parseQuery('brand:NULL')), 'brand:NULL');
  // Spelling correction must not rewrite brand:NULL.
  const docs = [search.prepareDoc({ title: 'Hull Paint', lotNumber: '1', brand: 'Hull' })];
  assert.equal(search.correctQuery('brand:NULL', docs, search.buildVocabulary(docs)), null);
});

test('best match ranks item type and whole-word matches above incidental ones', () => {
  const items = [
    lot('Drill Bit Set 100pc', { itemType: 'drill bit set' }),
    lot('Sawhorse Pair', { ends_at: new Date(now + 5 * 60_000).toISOString() }),
    lot('20V Compact Saw Kit', { itemType: 'circular saw' }),
    lot('Miter Saw', { itemType: 'miter saw' }),
  ];
  const result = run(items, { search: 'saw' });
  assert.equal(DEFAULT_VIEW.sort, 'relevance');
  assert.deepEqual(titles(result), ['20V Compact Saw Kit', 'Miter Saw', 'Sawhorse Pair']);
  // Without a search, best match falls back to ending soonest.
  assert.equal(titles(run(items))[0], 'Sawhorse Pair');
  // Explicit sorts still win.
  assert.equal(titles(run(items, { search: 'saw', sort: 'title-asc' }))[0], '20V Compact Saw Kit');
});

test('best match ranks title matches above description-only matches and corrects description typos', () => {
  const items = [
    lot('Tool Kit', {
      description: 'Includes brushless motor and carrying case',
      ends_at: new Date(now + 5 * 60_000).toISOString(),
    }),
    lot('Brushless Impact Driver', { description: 'Compact 20V driver' }),
  ];
  assert.deepEqual(titles(run(items, { search: 'brushless', searchDescriptions: true })), [
    'Brushless Impact Driver',
    'Tool Kit',
  ]);
  const corrected = run(items, { search: 'brushles', searchDescriptions: true });
  assert.equal(corrected.correctedSearch, null, 'prefix already matches');
  const typo = run(items, { search: 'brushelss', searchDescriptions: true });
  assert.equal(typo.correctedSearch, 'brushless');
  assert.deepEqual(titles(typo), ['Brushless Impact Driver', 'Tool Kit']);
});

test('a misspelt search that matches nothing runs the corrected search instead', () => {
  const items = [lot('Cordless Drill'), lot('Drill Press'), lot('Circular Saw')];
  const result = run(items, { search: 'cordelss drlil' });
  assert.equal(result.correctedSearch, 'cordless drill');
  assert.deepEqual(titles(result), ['Cordless Drill']);
  const exact = run(items, { search: 'drill' });
  assert.equal(exact.correctedSearch, null);
  const hopeless = run(items, { search: 'xylophone' });
  assert.equal(run(items, { search: 'cordles' }).correctedSearch, null, 'prefixes already match');
  assert.equal(hopeless.correctedSearch, null);
  assert.equal(hopeless.rows.length, 0);
  assert.equal(run(items, { search: 'dril', searchRegex: true }).correctedSearch, null);
});

test('facet counts follow the results, each ignoring its own selection', () => {
  const items = [
    lot('Drill A', { brand: 'DeWalt', itemType: 'drill driver', current_price: 5 }),
    lot('Drill B', { brand: 'DEWALT ', itemType: 'drill driver', current_price: 30 }),
    lot('Drill C', { brand: 'Ryobi', itemType: 'drill driver', current_price: 30 }),
    lot('Saw D', {
      brand: 'Ryobi',
      itemType: 'miter saw',
      condition: { value: 2, display_name: 'Used' },
    }),
  ];
  const view = { ...DEFAULT_VIEW, search: 'drill', brands: ['dewalt'] };
  const result = run(items, view);
  assert.deepEqual(titles(result).toSorted(), ['Drill A', 'Drill B']);
  const all = computeFacets(items, now);
  assert.deepEqual(
    all.brands.map(f => [f.value, f.label, f.count]),
    [
      ['dewalt', 'DeWalt', 2],
      ['ryobi', 'Ryobi', 2],
    ],
  );
  const facets = contextualFacets(all, result.facetCounts, view);
  // Other brands still count (so you can add them), limited by the search.
  assert.deepEqual(
    facets.brands.map(f => [f.value, f.count]),
    [
      ['dewalt', 2],
      ['ryobi', 1],
    ],
  );
  assert.deepEqual(
    facets.types.map(f => [f.value, f.count]),
    [['drill driver', 2]],
  );
  assert.deepEqual(
    facets.conditions.map(f => [f.label, f.count]),
    [
      ['New', 2],
      ['Used', 0],
    ],
  );
  assert.deepEqual(
    facets.prices.slice(0, 3).map(f => f.count),
    [1, 0, 1],
  );
});

test('type and brand filters combine with categories and survive URLs and saved searches', () => {
  const items = [
    lot('Drill A', { brand: 'DeWalt', itemType: 'drill driver' }),
    lot('Drill B', { brand: 'Ryobi', itemType: 'drill driver' }),
    lot('Saw', { brand: 'DeWalt', itemType: 'miter saw' }),
  ];
  const nav = navFromUrl('?type=drill+driver&brand=dewalt&category=tools');
  assert.deepEqual(nav.view.types, ['drill driver']);
  assert.deepEqual(nav.view.brands, ['dewalt']);
  assert.deepEqual(titles(run(items, nav.view)), ['Drill A']);
  const saved = normalizeView(JSON.parse(JSON.stringify(savedFilters(nav.view))));
  assert.deepEqual(titles(run(items, saved)), ['Drill A']);
  // Views saved before these filters existed still load.
  assert.deepEqual(normalizeView({ search: 'x', types: 'bad' }).types, []);
  assert.deepEqual(normalizeView({ search: 'x' }).brands, []);
  assert.deepEqual(normalizeView({ search: 'x' }).models, []);
});

test('model facet normalizes spellings, counts disjunctively, and survives chips, URLs and saved searches', () => {
  const items = [
    lot('Drill A', { brand: 'DeWalt', model: 'DCD771' }),
    lot('Drill B', { brand: 'DeWalt', model: ' dcd771 ' }),
    lot('Drill C', { brand: 'DeWalt', model: 'DCD791' }),
    lot('Saw D', { brand: 'Ryobi', model: 'Old' }),
  ];
  const details = {
    brands: new Map(),
    models: new Map([[items[3].id, '  P507  ']]),
  };
  const view = normalizeView({ brands: ['dewalt'], models: ['dcd771'] });
  const result = computeView(items, view, 'Raleigh', ex, now, details);
  assert.deepEqual(titles(result).toSorted(), ['Drill A', 'Drill B']);

  const all = computeFacets(items, now, [], details);
  assert.deepEqual(
    all.models.map(f => [f.value, f.label, f.count]),
    [
      ['dcd771', 'DCD771', 2],
      ['dcd791', 'DCD791', 1],
      ['p507', 'P507', 1],
    ],
  );

  const facets = contextualFacets(all, result.facetCounts, view);
  assert.deepEqual(
    facets.models.map(f => [f.value, f.label, f.count]),
    [
      ['dcd771', 'DCD771', 2],
      ['dcd791', 'DCD791', 1],
    ],
  );

  const chip = chipsFor(view, facets).find(c => c.key === 'model:dcd771');
  assert.equal(chip?.label, 'Model: DCD771');
  assert.deepEqual(chip?.remove, { models: [] });

  assert.deepEqual(savedFilters(view).models, ['dcd771']);
  const url = navToUrl({
    view,
    page: 1,
    openId: null,
    closed: null,
    filteredOnly: false,
  });
  assert.equal(url, '/?brand=dewalt&model=dcd771');
  assert.deepEqual(navFromUrl(url.slice(1)).view.models, ['dcd771']);
});

test('typeahead suggests matching item types, brands, categories and top lots', () => {
  const items = [
    lot('Ryobi Pressure Washer 2000', { brand: 'Ryobi', itemType: 'pressure washer' }),
    lot('Greenworks Pressure Washer', { itemType: 'pressure washer', groupId: 9 }),
    lot('Greenworks Pressure Washer copy', { itemType: 'pressure washer', groupId: 9 }),
    lot('Pressure Washer Hose', { itemType: 'pressure washer hose' }),
    lot('Hidden washer', { itemType: 'pressure washer' }),
  ];
  const facets = computeFacets(items, now);
  const s = suggest('press', facets, items, now, [{ id: 'lot:5', lotId: 5 }]);
  assert.deepEqual(
    s.types.map(f => [f.label, f.count]),
    [
      ['pressure washer', 4],
      ['pressure washer hose', 1],
    ],
  );
  assert.equal(s.lots.length, 4, 'top matching lots, hidden lots left out');
  assert.ok(!s.lots.some(l => l.title === 'Hidden washer'));
  assert.deepEqual(
    suggest('ryo', facets, items, now, []).brands.map(f => f.label),
    ['Ryobi'],
  );
  assert.deepEqual(suggest('brand:ryobi', facets, items, now, []).lots, []);
  assert.deepEqual(suggest('  ', facets, items, now, []).types, []);
});

test('contextual attributes stay hidden when unfiltered and surface with natural sort and disjunctive counts when narrowed', () => {
  const items = [
    lot('Flexzilla 50 ft. 5/8 in. Garden Hose', {
      itemType: 'garden hose',
      manualAttrs: { 'Hose length': ['50 ft'], 'Hose diameter': ['5/8 in'] },
    }),
    lot('Flexzilla 100 ft. 5/8 in. Garden Hose', {
      itemType: 'garden hose',
      manualAttrs: { 'Hose length': ['100 ft'], 'Hose diameter': ['5/8 in'] },
    }),
    lot('Zero-G 25 ft. 3/4 in. Garden Hose', {
      itemType: 'garden hose',
      manualAttrs: { 'Hose length': ['25 ft'], 'Hose diameter': ['3/4 in'] },
    }),
    lot('8x10 Blue Area Rug', { itemType: 'area rug' }),
    lot('5x7 Gray Area Rug', { itemType: 'area rug' }),
  ];
  const all = computeFacets(items, now);

  // Unfiltered homepage: no attribute facets shown.
  const unfiltered = contextualFacets(all, run(items, DEFAULT_VIEW).facetCounts, DEFAULT_VIEW);
  assert.deepEqual(unfiltered.attrs, []);

  // Narrowed to garden hose: Hose length & Hose diameter appear in natural numeric order.
  const hoseView = { ...DEFAULT_VIEW, types: ['garden hose'] };
  const hoseFacets = contextualFacets(all, run(items, hoseView).facetCounts, hoseView);
  const lengthGroup = hoseFacets.attrs.find(g => g.key === 'hose length');
  assert.ok(lengthGroup);
  assert.deepEqual(
    lengthGroup.facets.map(f => [f.label, f.count]),
    [
      ['25 ft', 1],
      ['50 ft', 1],
      ['100 ft', 1],
    ],
  );

  // OR within same attribute, AND across attributes, disjunctive counts, and URL round-trip.
  const filteredView = {
    ...hoseView,
    attrs: ['hose length:50 ft', 'hose length:100 ft', 'hose diameter:5/8 in'],
  };
  const filtered = run(items, filteredView);
  assert.deepEqual(titles(filtered).toSorted(), [
    'Flexzilla 100 ft. 5/8 in. Garden Hose',
    'Flexzilla 50 ft. 5/8 in. Garden Hose',
  ]);
  const filteredFacets = contextualFacets(all, filtered.facetCounts, filteredView);
  const diaGroup = filteredFacets.attrs.find(g => g.key === 'hose diameter');
  assert.equal(diaGroup.facets.find(f => f.label === '5/8 in').count, 2);

  const nav = navFromUrl('?type=garden+hose&attr=hose+length%3A50+ft');
  assert.deepEqual(nav.view.attrs, ['hose length:50 ft']);
});

test('visible attributes include a "None" option for lots missing that attribute', () => {
  const items = [
    lot('Flexzilla 50 ft. 5/8 in. Garden Hose', {
      itemType: 'garden hose',
      manualAttrs: { 'Hose length': ['50 ft'], 'Hose diameter': ['5/8 in'] },
    }),
    lot('Flexzilla 100 ft. 5/8 in. Garden Hose', {
      itemType: 'garden hose',
      manualAttrs: { 'Hose length': ['100 ft'], 'Hose diameter': ['5/8 in'] },
    }),
    lot('Zero-G 25 ft. 3/4 in. Garden Hose', {
      itemType: 'garden hose',
      manualAttrs: { 'Hose length': ['25 ft'], 'Hose diameter': ['3/4 in'] },
    }),
    lot('Heavy Duty Garden Hose', { itemType: 'garden hose' }),
    lot('Flexible 5/8 in. Garden Hose', {
      itemType: 'garden hose',
      manualAttrs: { 'Hose diameter': ['5/8 in'] },
    }),
  ];
  const all = computeFacets(items, now);
  const hoseView = { ...DEFAULT_VIEW, types: ['garden hose'] };
  const noneLength = AttrKey.none('Hose length');

  // Unfiltered by attribute: "None" appears last with the count of lots lacking Hose length.
  const hoseFacets = contextualFacets(all, run(items, hoseView).facetCounts, hoseView);
  const lengthGroup = hoseFacets.attrs.find(g => g.key === 'hose length');
  assert.ok(lengthGroup);
  assert.deepEqual(
    lengthGroup.facets.map(f => [f.value, f.label, f.count]),
    [
      ['hose length:25 ft', '25 ft', 1],
      ['hose length:50 ft', '50 ft', 1],
      ['hose length:100 ft', '100 ft', 1],
      [noneLength, 'None', 2],
    ],
  );

  // Selecting only "None" shows lots without Hose length and keeps disjunctive counts intact.
  const noneView = { ...hoseView, attrs: [noneLength] };
  const noneRes = run(items, noneView);
  assert.deepEqual(titles(noneRes).toSorted(), [
    'Flexible 5/8 in. Garden Hose',
    'Heavy Duty Garden Hose',
  ]);
  const noneFacets = contextualFacets(all, noneRes.facetCounts, noneView);
  assert.deepEqual(
    noneFacets.attrs.find(g => g.key === 'hose length').facets.map(f => [f.label, f.count]),
    [
      ['25 ft', 1],
      ['50 ft', 1],
      ['100 ft', 1],
      ['None', 2],
    ],
  );
  assert.ok(chipsFor(noneView, noneFacets).some(c => c.label === 'Hose length: None'));

  // Selecting a regular value still preserves disjunctive "None" count in the same group.
  const fiftyView = { ...hoseView, attrs: ['hose length:50 ft'] };
  const fiftyFacets = contextualFacets(all, run(items, fiftyView).facetCounts, fiftyView);
  assert.deepEqual(
    fiftyFacets.attrs.find(g => g.key === 'hose length').facets.map(f => [f.label, f.count]),
    [
      ['25 ft', 1],
      ['50 ft', 1],
      ['100 ft', 1],
      ['None', 2],
    ],
  );

  // OR with a regular value in the same group, AND across groups with disjunctive counts.
  const comboView = {
    ...hoseView,
    attrs: [noneLength, 'hose length:50 ft', 'hose diameter:5/8 in'],
  };
  const comboRes = run(items, comboView);
  assert.deepEqual(titles(comboRes).toSorted(), [
    'Flexible 5/8 in. Garden Hose',
    'Flexzilla 50 ft. 5/8 in. Garden Hose',
  ]);
  const comboFacets = contextualFacets(all, comboRes.facetCounts, comboView);
  assert.deepEqual(
    comboFacets.attrs.find(g => g.key === 'hose length').facets.map(f => [f.label, f.count]),
    [
      ['50 ft', 1],
      ['100 ft', 1],
      ['None', 1],
    ],
  );
  assert.deepEqual(
    comboFacets.attrs.find(g => g.key === 'hose diameter').facets.map(f => [f.label, f.count]),
    [
      ['5/8 in', 2],
      ['None', 1],
    ],
  );

  // URL round-trip preserves the "None" selection.
  const url = navToUrl({
    view: noneView,
    page: 1,
    openId: null,
    closed: null,
    filteredOnly: false,
  });
  const parsed = navFromUrl(url.slice(url.indexOf('?')));
  assert.deepEqual(parsed.view.attrs, [noneLength]);

  // A literal "None" attribute value stays distinct from the missing-attribute "None" option.
  const descItems = [
    lot('Pump A', {
      itemType: 'pump',
      description: 'Included: None. Material: Brass. Pack Size: 1.',
    }),
    lot('Pump B', {
      itemType: 'pump',
      description: 'Included: Hose. Material: Steel. Pack Size: 1.',
    }),
    lot('Pump C', { itemType: 'pump' }),
  ];
  const pumpView = { ...DEFAULT_VIEW, types: ['pump'] };
  const pumpFacets = contextualFacets(
    computeFacets(descItems, now),
    run(descItems, pumpView).facetCounts,
    pumpView,
  );
  assert.deepEqual(
    pumpFacets.attrs.find(g => g.key === 'included').facets.map(f => [f.value, f.label, f.count]),
    [
      ['included:hose', 'Hose', 1],
      ['included:none', 'None', 1],
      [AttrKey.none('Included'), 'None', 1],
    ],
  );
  assert.deepEqual(titles(run(descItems, { ...pumpView, attrs: ['included:none'] })), ['Pump A']);
  assert.deepEqual(titles(run(descItems, { ...pumpView, attrs: [AttrKey.none('Included')] })), [
    'Pump C',
  ]);
});

test('pinned attributes stay visible regardless of automatic criteria and sort by lot count', () => {
  const items = [
    lot('10 AWG Welding Cable Red', {
      itemType: 'cable',
      manualAttrs: { Color: ['Red'], Gauge: ['10'] },
    }),
    lot('12 AWG Welding Cable Blue', {
      itemType: 'cable',
      manualAttrs: { Color: ['Blue'], Gauge: ['12'] },
    }),
    lot('Heavy Duty Black Cable', { itemType: 'cable', manualAttrs: { Color: ['Black'] } }),
    lot('Extra Long White Cable', { itemType: 'cable', manualAttrs: { Color: ['White'] } }),
    lot('Green Cable 500W', {
      itemType: 'cable',
      manualAttrs: { Color: ['Green'], Watts: ['500 Watts'] },
    }),
    lot('Yellow Cable', { itemType: 'cable', manualAttrs: { Color: ['Yellow'] } }),
    lot('Orange Cable', { itemType: 'cable', manualAttrs: { Color: ['Orange'] } }),
    lot('Brown Cable', { itemType: 'cable', manualAttrs: { Color: ['Brown'] } }),
    lot('Gray Cable', { itemType: 'cable', manualAttrs: { Color: ['Gray'] } }),
  ];
  const all = computeFacets(items, now);

  // Unfiltered: automatic criteria hides all attributes, but pinned ones still appear sorted by lot count.
  const unfilteredCounts = run(items, DEFAULT_VIEW).facetCounts;
  assert.deepEqual(
    [...unfilteredCounts.attrLots].filter(([, n]) => n > 0).toSorted((a, b) => b[1] - a[1]),
    [
      ['color', 9],
      ['gauge', 2],
      ['watts', 1],
    ],
  );
  const pinnedFacets = contextualFacets(all, unfilteredCounts, DEFAULT_VIEW, [
    'watts',
    'gauge',
    'psi',
  ]);
  assert.deepEqual(
    pinnedFacets.attrs.map(g => g.key),
    ['gauge', 'watts', 'psi'],
  );
  // Even a pinned attribute with 0 matching lots stays visible with "None".
  assert.deepEqual(
    pinnedFacets.attrs.find(g => g.key === 'psi').facets.map(f => [f.label, f.count]),
    [['None', 9]],
  );

  // Narrowed: pinned attributes combine with automatic ones, sorted by lot count descending.
  const cableView = { ...DEFAULT_VIEW, types: ['cable'] };
  const narrowedFacets = contextualFacets(all, run(items, cableView).facetCounts, cableView, [
    'watts',
  ]);
  assert.deepEqual(
    narrowedFacets.attrs.map(g => g.key),
    ['color', 'watts'],
  );

  // attrGroupsFromLots extracts attribute counts directly from a category's lots.
  assert.deepEqual(
    attrGroupsFromLots(items).map(g => [g.key, g.count]),
    [
      ['color', 9],
      ['gauge', 2],
      ['watts', 1],
    ],
  );
});

test('pinnedAttrsForCategories resolves per-category pins with downward inheritance only', () => {
  const cats = [
    { id: 'pt', name: 'Power Tools', parent: 'tools', types: [], pinnedAttrs: ['Voltage'] },
    {
      id: 'drills',
      name: 'Drills',
      parent: 'custom:pt',
      types: ['drill'],
      pinnedAttrs: ['Chuck Size'],
    },
    {
      id: 'saws',
      name: 'Saws',
      parent: 'custom:pt',
      types: ['saw'],
      pinnedAttrs: ['Blade Diameter'],
    },
    { id: 'cables', name: 'Cables', types: ['cable'], pinnedAttrs: ['Gauge', 'watts'] },
  ];

  // No category selected -> no pinned attributes.
  assert.deepEqual(pinnedAttrsForCategories([], cats), []);

  // Selecting a parent category (whose selection includes descendants) uses only the parent's pins.
  assert.deepEqual(pinnedAttrsForCategories(['custom:pt', 'custom:drills', 'custom:saws'], cats), [
    'voltage',
  ]);

  // Selecting a site parent does not leak child custom category pins upward.
  assert.deepEqual(
    pinnedAttrsForCategories(['tools', 'custom:pt', 'custom:drills', 'custom:saws'], cats),
    [],
  );

  // Selecting a subcategory inherits its ancestor's pins alongside its own.
  assert.deepEqual(pinnedAttrsForCategories(['custom:drills'], cats), ['chuck size', 'voltage']);

  // Selecting multiple independent categories combines their pins.
  assert.deepEqual(pinnedAttrsForCategories(['custom:drills', 'custom:cables'], cats), [
    'chuck size',
    'voltage',
    'gauge',
    'watts',
  ]);
});

test('allAttrFacets appends hidden attributes sorted by distinct value count with batch limit', () => {
  const items = [
    lot('Cable A', {
      itemType: 'cable',
      manualAttrs: { Color: ['Red'], Gauge: ['10'], Watts: ['500W'], Jacket: ['PVC'] },
    }),
    lot('Cable B', {
      itemType: 'cable',
      manualAttrs: { Color: ['Blue'], Gauge: ['12'], Jacket: ['PVC'] },
    }),
    lot('Cable C', { itemType: 'cable', manualAttrs: { Color: ['Black'], Jacket: ['PVC'] } }),
    lot('Cable D', { itemType: 'cable', manualAttrs: { Color: ['White'] } }),
    lot('Cable E', { itemType: 'cable', manualAttrs: { Color: ['Green'] } }),
    lot('Cable F', { itemType: 'cable', manualAttrs: { Color: ['Yellow'] } }),
    lot('Cable G', { itemType: 'cable', manualAttrs: { Color: ['Orange'] } }),
    lot('Cable H', { itemType: 'cable', manualAttrs: { Color: ['Brown'] } }),
    lot('Cable I', { itemType: 'cable', manualAttrs: { Color: ['Gray'] } }),
  ];
  const all = computeFacets(items, now);

  // Unfiltered: contextual attrs are empty, sorted by distinct values (Color 9, Gauge 2, Jacket 1 on 3 lots, Watts 1 on 1 lot).
  const unfilteredCounts = run(items, DEFAULT_VIEW).facetCounts;
  const unfiltered = contextualFacets(all, unfilteredCounts, DEFAULT_VIEW);
  assert.deepEqual(unfiltered.attrs, []);
  assert.equal(unfiltered.totalAttrs, 4);
  assert.deepEqual(
    allAttrFacets(unfilteredCounts, DEFAULT_VIEW, unfiltered.attrs).map(g => g.key),
    ['color', 'gauge', 'jacket', 'watts'],
  );
  assert.deepEqual(
    allAttrFacets(unfilteredCounts, DEFAULT_VIEW, unfiltered.attrs, [], 2).map(g => g.key),
    ['color', 'gauge'],
  );

  // Narrowed: only Color meets the 25% + 2-value rule (Jacket has 1 value; Gauge/Watts are <25%).
  const cableView = { ...DEFAULT_VIEW, types: ['cable'] };
  const cableCounts = run(items, cableView).facetCounts;
  const narrowed = contextualFacets(all, cableCounts, cableView, ['watts']);
  assert.deepEqual(
    narrowed.attrs.map(g => g.key),
    ['color', 'watts'],
  );
  assert.equal(narrowed.totalAttrs, 4);

  // Expanding keeps contextual defaults first, then appends extras by distinct value count (Gauge: 2 values > Jacket: 1 value).
  assert.deepEqual(
    allAttrFacets(cableCounts, cableView, narrowed.attrs, ['watts'], 1).map(g => g.key),
    ['color', 'watts', 'gauge'],
  );
  const expanded = allAttrFacets(cableCounts, cableView, narrowed.attrs, ['watts']);
  assert.deepEqual(
    expanded.map(g => g.key),
    ['color', 'watts', 'gauge', 'jacket'],
  );
  assert.deepEqual(
    expanded.find(g => g.key === 'gauge').facets.map(f => [f.label, f.count]),
    [
      ['10', 1],
      ['12', 1],
      ['None', 7],
    ],
  );
});

test('location checkboxes combine, and "Transferable only" drops lots that cannot move', () => {
  const at = (title, name, transferable) =>
    lot(title, {
      location: { id: name === 'Raleigh' ? 1 : 2, name },
      is_transferable: transferable,
      transfer_fee: 5,
    });
  const items = [
    at('Drill', 'Raleigh', true),
    at('Saw', 'Raleigh', false),
    at('Sander', 'Anderson', true),
    at('Planer', 'Anderson', false),
  ];
  const all = computeFacets(items, now);
  const choose = view => {
    const v = normalizeView({ ...DEFAULT_VIEW, ...view });
    const res = run(items, v);
    const facets = contextualFacets(all, res.facetCounts, v);
    return {
      titles: titles(res).toSorted(),
      counts: Object.fromEntries(facets.locations.map(f => [f.value, f.count])),
    };
  };
  assert.deepEqual(choose({}), {
    titles: ['Drill', 'Planer', 'Sander', 'Saw'],
    counts: { Raleigh: 2, Anderson: 2 },
  });
  assert.deepEqual(choose({ locations: ['Anderson'] }).titles, ['Planer', 'Sander']);
  assert.deepEqual(choose({ locations: ['Raleigh', 'Anderson'] }).titles.length, 4);
  assert.deepEqual(choose({ transferable: true }), {
    titles: ['Drill', 'Sander'],
    counts: { Raleigh: 1, Anderson: 1 },
  });
  assert.deepEqual(choose({ locations: ['Anderson'], transferable: true }).titles, ['Sander']);

  // Older views' "available at my pickup location" becomes "Transferable only".
  assert.equal(normalizeView({ reachable: true }).transferable, true);
  assert.equal(navFromUrl('?reachable=1').view.transferable, true);
  assert.equal(navFromUrl('?transferable=1').view.transferable, true);
  assert.deepEqual(
    chipsFor(normalizeView({ locations: ['Anderson'], transferable: true }), all).map(c => c.label),
    ['Anderson', 'Transferable only'],
  );
});
