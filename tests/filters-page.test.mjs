import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { createTestServer } from './vite.mjs';

const vite = await createTestServer();
after(() => vite.close());

const {
  buildHiddenEntries,
  buildRegexEntries,
  buildTypeEntries,
  filterAndSortHidden,
  filterAndSortRegexes,
  filterAndSortTypes,
  filtersTabFromUrl,
  filtersTabUrl,
  highlightPatternParts,
  isFiltersPath,
  matchingLotsForPattern,
  matchingLotsForType,
  parseTypeInput,
} = await vite.ssrLoadModule('/src/app/logic/filtersPage.ts');

const now = Date.parse('2026-06-01T12:00:00.000Z');
const makeLot = (id, title, extra = {}) => ({
  id,
  title,
  lot_number: `L-${id}`,
  auction_period: 'p1',
  category: { value: 'tools', label: 'Tools' },
  condition: { value: 1, display_name: 'New' },
  location: { id: 1, name: 'Raleigh' },
  ends_at: new Date(now + id * 3_600_000).toISOString(),
  current_price: 10 * id,
  estimated_retail_price: 100,
  transfer_fee: 0,
  is_transferable: false,
  images: [],
  bid_count: 0,
  ...extra,
});

test('route and tab URL helpers', () => {
  assert.equal(isFiltersPath('/filters'), true);
  assert.equal(isFiltersPath('/filters/'), true);
  assert.equal(isFiltersPath('/brands'), false);
  assert.equal(filtersTabFromUrl(''), 'regex');
  assert.equal(filtersTabFromUrl('?tab=types'), 'types');
  assert.equal(filtersTabFromUrl('?tab=hidden'), 'hidden');
  assert.equal(filtersTabFromUrl('?tab=unknown'), 'regex');
  assert.equal(filtersTabUrl('regex'), '/filters');
  assert.equal(filtersTabUrl('types'), '/filters?tab=types');
  assert.equal(filtersTabUrl('hidden'), '/filters?tab=hidden');
});

test('regex filter entries, sorting, modes, matching, and highlighting', () => {
  const openLots = [
    makeLot(3, 'Cordless Drill Kit', { brand: 'DeWalt' }),
    makeLot(1, 'Phone Case Clear', { brand: 'Acme' }),
    makeLot(2, 'Heavy Duty Drill', { brand: 'Milwaukee' }),
  ];
  const entries = buildRegexEntries(['drill', 'acme', 'unused', '[bad'], openLots);
  assert.deepEqual(entries, [
    { pattern: 'drill', count: 2, valid: true },
    { pattern: 'acme', count: 1, valid: true },
    { pattern: 'unused', count: 0, valid: true },
    { pattern: '[bad', count: 0, valid: false },
  ]);

  assert.deepEqual(
    filterAndSortRegexes(entries, '', 'matches', 'all').map(e => e.pattern),
    ['drill', 'acme', '[bad', 'unused'],
  );
  assert.deepEqual(
    filterAndSortRegexes(entries, '', 'fewest', 'zero').map(e => e.pattern),
    ['unused'],
  );
  assert.deepEqual(
    filterAndSortRegexes(entries, '', 'alpha', 'invalid').map(e => e.pattern),
    ['[bad'],
  );
  assert.deepEqual(
    filterAndSortRegexes(entries, 'ac', 'alpha', 'all').map(e => e.pattern),
    ['acme'],
  );

  // Matching lots are sorted by ending soonest and invalid regex returns null.
  const drillLots = matchingLotsForPattern('drill', openLots);
  assert.deepEqual(
    drillLots.map(l => l.id),
    [2, 3],
  );
  assert.equal(matchingLotsForPattern('[bad', openLots), null);

  assert.deepEqual(highlightPatternParts('Cordless Drill Kit', 'drill'), [
    { text: 'Cordless ', match: false },
    { text: 'Drill', match: true },
    { text: ' Kit', match: false },
  ]);
  assert.deepEqual(highlightPatternParts('Cordless Drill Kit', '[bad'), [
    { text: 'Cordless Drill Kit', match: false },
  ]);
});

test('item type filter entries, available open types, and input parsing', () => {
  assert.deepEqual(parseTypeInput(' Phone Case, charger , phone case , '), [
    'phone case',
    'charger',
  ]);
  const openLots = [
    makeLot(1, 'A', { itemType: 'Phone Case' }),
    makeLot(2, 'B', { itemType: 'phone case' }),
    makeLot(3, 'C', { itemType: 'drill' }),
    makeLot(4, 'D', { itemType: 'charger' }),
    makeLot(5, 'E', { itemType: 'charger' }),
    makeLot(6, 'F', { itemType: 'charger' }),
  ];
  const { filtered, available } = buildTypeEntries(['phone case', 'sofa'], openLots);
  assert.deepEqual(filtered, [
    { type: 'phone case', count: 2 },
    { type: 'sofa', count: 0 },
  ]);
  assert.deepEqual(available, [
    { type: 'charger', count: 3 },
    { type: 'drill', count: 1 },
  ]);

  assert.deepEqual(
    filterAndSortTypes(filtered, '', 'matches', true).map(e => e.type),
    ['sofa'],
  );
  assert.deepEqual(
    matchingLotsForType('PHONE CASE', openLots).map(l => l.id),
    [1, 2],
  );
});

test('hidden lots entries, status filtering, search, and sorting', () => {
  const openA = makeLot(10, 'Zebra Lamp', {
    brand: 'BrightCo',
    itemType: 'lamp',
    ends_at: new Date(now + 2 * 3_600_000).toISOString(),
  });
  const openB = makeLot(20, 'Alpha Wrench', {
    brand: 'Craft',
    itemType: 'wrench',
    ends_at: new Date(now + 1 * 3_600_000).toISOString(),
  });
  const closedLot = makeLot(30, 'Old Chair', {
    ends_at: new Date(now - 3_600_000).toISOString(),
  });
  const catalog = new Map([
    [10, openA],
    [20, openB],
    [30, closedLot],
  ]);
  const hidden = {
    10: { ts: 100 },
    20: { ts: 300 },
    30: { ts: 200 },
    99: { ts: 50 },
  };
  const entries = buildHiddenEntries(hidden, catalog, now);

  assert.deepEqual(
    filterAndSortHidden(entries, '', 'recent', 'all').map(e => e.lotId),
    [20, 30, 10, 99],
  );
  assert.deepEqual(
    filterAndSortHidden(entries, '', 'oldest', 'open').map(e => e.lotId),
    [10, 20],
  );
  assert.deepEqual(
    filterAndSortHidden(entries, '', 'ending', 'open').map(e => e.lotId),
    [20, 10],
  );
  assert.deepEqual(
    filterAndSortHidden(entries, '', 'title', 'open').map(e => e.lotId),
    [20, 10],
  );
  assert.deepEqual(
    filterAndSortHidden(entries, '', 'recent', 'closed').map(e => e.lotId),
    [30, 99],
  );
  assert.deepEqual(
    filterAndSortHidden(entries, 'brightco', 'recent', 'all').map(e => e.lotId),
    [10],
  );
  assert.deepEqual(
    filterAndSortHidden(entries, '99', 'recent', 'all').map(e => e.lotId),
    [99],
  );
});
