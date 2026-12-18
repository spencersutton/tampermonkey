import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

import { Component, h, options, render as mount } from 'preact';

import { createTestServer } from './vite.mjs';

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
globalThis.window = { scrollTo() {} };
const vite = await createTestServer();
after(() => vite.close());
const { KEYS } = await vite.ssrLoadModule('/src/shared/keys.ts');
const { applySetting } = await vite.ssrLoadModule('/src/app/server/settings.ts');
const { lots, updateLot } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
const { DEFAULT_VIEW } = await vite.ssrLoadModule('/src/app/logic/viewState.ts');
const {
  filteredOnly,
  filteredPattern,
  gridView,
  includeExcluded,
  openFiltered,
  openFilteredPattern,
  openClosed,
  closed,
  page,
  setView,
  sidebarOpen,
} = await vite.ssrLoadModule('/src/app/ui/state.ts');
const { navFromUrl, startHistory } = await vite.ssrLoadModule('/src/app/ui/history.ts');

const now = Date.now();
const lot = (id, title, extra = {}) => ({
  id,
  title,
  lot_number: `${id}`,
  auction_period: 'test',
  category: { value: 'tools', label: 'Tools' },
  condition: { value: 1, display_name: 'New' },
  location: { id: 1, name: 'Raleigh' },
  ends_at: new Date(now + 2 * 3_600_000).toISOString(),
  current_price: 10,
  estimated_retail_price: 0,
  transfer_fee: 0,
  is_transferable: false,
  images: [],
  bid_count: 0,
  ...extra,
});
const ids = () => gridView.value.rows.map(row => row.lot.id);

beforeEach(() => {
  filteredOnly.value = false;
  filteredPattern.value = null;
  includeExcluded.value = false;
  closed.value = null;
  applySetting(KEYS.view, DEFAULT_VIEW);
  applySetting(KEYS.words, ['drill', 'saw']);
  applySetting(KEYS.filterTypes, []);
  applySetting(KEYS.filterOn, true);
  applySetting(KEYS.removeFiltered, true);
  applySetting(KEYS.showHidden, false);
  applySetting(KEYS.hidden, { 3: { ts: 1 } });
  applySetting(KEYS.customCategories, []);
  lots.value = new Map([
    [1, lot(1, 'Cordless drill', { itemType: 'drill' })],
    [2, lot(2, 'Garden rake', { itemType: 'rake' })],
    [3, lot(3, 'Circular saw', { itemType: 'saw' })],
    [
      4,
      lot(4, 'Old drill', {
        itemType: 'drill',
        ends_at: new Date(now - 1 * 3_600_000).toISOString(),
      }),
    ],
  ]);
});

test('filtered page shows only rule matches, respects manual hides, and restores the catalog', () => {
  assert.deepEqual(ids(), [2]);
  page.value = 4;
  sidebarOpen.value = true;
  openFiltered();
  assert.equal(page.value, 1);
  assert.equal(sidebarOpen.value, false);
  assert.deepEqual(ids(), [1]);
  assert.deepEqual(
    gridView.value.rows.map(row => row.matched),
    ['drill'],
  );
  assert.deepEqual(gridView.value.excludedMatches, { total: 1, filtered: 0, hidden: 1 });
  includeExcluded.value = true;
  assert.deepEqual(ids(), [1, 3]);
  assert.deepEqual(
    gridView.value.rows.map(row => row.matched),
    ['drill', 'saw'],
  );
  // Changing sort on the filtered page preserves the inline Show hidden toggle.
  setView({ sort: 'newly-listed' });
  assert.equal(includeExcluded.value, true);
  assert.deepEqual(ids(), [3, 1]);
  includeExcluded.value = false;
  assert.deepEqual(ids(), [1]);
  applySetting(KEYS.showHidden, true);
  assert.deepEqual(ids(), [3, 1]);
  assert.equal(gridView.value.excludedMatches.total, 0);
  openFiltered(false);
  assert.deepEqual(ids(), [2]);
});

test('reviewing rule matches works while Apply filters is off and updates when rules change', () => {
  applySetting(KEYS.hidden, {});
  applySetting(KEYS.filterOn, false);
  openFiltered();
  assert.deepEqual(ids(), [1, 3]);
  applySetting(KEYS.words, ['saw']);
  assert.deepEqual(ids(), [3]);
  applySetting(KEYS.words, []);
  assert.deepEqual(ids(), []);
});

test('search and sort stay on the filtered page and My lots never admits nonmatching lots', () => {
  applySetting(KEYS.hidden, {});
  lots.value = new Map([...lots.peek()].map(([id, item]) => [id, { ...item, has_bid: true }]));
  openFiltered();
  setView({ sort: 'newly-listed', mine: 'bid' });
  assert.equal(filteredOnly.value, true);
  assert.deepEqual(ids(), [3, 1]);
  setView({ search: 'drill' });
  assert.deepEqual(ids(), [1]);
  openClosed('won');
  assert.equal(filteredOnly.value, false);
  assert.equal(closed.value, 'won');
  openFiltered();
  assert.equal(closed.value, null);
});

test('global item type filters behave like regex filters across dimming, removal, counts, and View filtered lots', () => {
  applySetting(KEYS.words, []);
  applySetting(KEYS.hidden, {});
  applySetting(KEYS.filterTypes, ['rake']);
  applySetting(KEYS.filterOn, true);
  applySetting(KEYS.removeFiltered, true);

  assert.deepEqual(ids(), [1, 3]);
  assert.equal(gridView.value.typeMatchCounts.get('rake'), 1);

  // Grayed out rather than removed when removeFiltered is off.
  applySetting(KEYS.removeFiltered, false);
  assert.deepEqual(ids(), [1, 2, 3]);
  assert.equal(gridView.value.rows.find(r => r.lot.id === 2).matched, 'rake');

  // Ignored when Apply filters is off, but still shown in View filtered lots.
  applySetting(KEYS.filterOn, false);
  assert.equal(gridView.value.rows.find(r => r.lot.id === 2).matched, null);
  openFiltered();
  assert.deepEqual(ids(), [2]);
  assert.equal(gridView.value.rows[0].matched, 'rake');
});

test('filtered item type suggestions omit item types that are already filtered', async () => {
  const { HideFilterSection } = await vite.ssrLoadModule(
    '/src/app/ui/Sidebar/HideFilterSection.tsx',
  );
  const nodes = node => {
    if (node == null || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
  };
  applySetting(KEYS.filterTypes, ['rake']);
  const vnode = h(HideFilterSection, {
    matchCounts: new Map(),
    typeMatchCounts: new Map([['rake', 1]]),
  });
  vnode.__c = new Component(vnode.props);
  vnode.__c.__h = [];
  options.__r(vnode);
  const tree = vnode.type(vnode.props);
  options.diffed(vnode);
  options.unmount?.(vnode);
  const datalist = nodes(tree).find(
    n => n.type === 'datalist' && n.props?.id === 'filter-type-options',
  );
  assert.ok(datalist);
  const values = nodes(datalist)
    .filter(n => n.type === 'option')
    .map(n => n.props.value)
    .toSorted();
  assert.deepEqual(values, ['drill', 'saw']);

  // Clicking a filtered item type opens the Filtered lots view narrowed to that type.
  const rakeBtn = nodes(tree).find(
    n => n.type === 'button' && n.props?.class === 'filter-pattern filter-type-btn',
  );
  assert.ok(rakeBtn);
  rakeBtn.props.onClick();
  assert.equal(filteredOnly.value, true);
  assert.equal(filteredPattern.value, null);
  assert.deepEqual(ids(), [2]);
});

test('Option/Alt-clicking a regex filter opens the Filtered lots view narrowed to that pattern', async () => {
  const { HideFilterSection } = await vite.ssrLoadModule(
    '/src/app/ui/Sidebar/HideFilterSection.tsx',
  );
  const render = (component, props) => {
    const vnode = h(component, props);
    vnode.__c = new Component(vnode.props);
    vnode.__c.__h = [];
    options.__r(vnode);
    const tree = vnode.type(vnode.props);
    options.diffed(vnode);
    options.unmount?.(vnode);
    return tree;
  };
  const nodes = node => {
    if (node == null || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
  };

  applySetting(KEYS.hidden, {});
  lots.value = new Map([
    [1, lot(1, 'Cordless drill', { itemType: 'drill' })],
    [2, lot(2, 'Garden rake', { itemType: 'rake' })],
    [3, lot(3, 'Circular saw and drill kit', { itemType: 'saw' })],
  ]);
  applySetting(KEYS.words, ['drill', 'saw', '[bad']);
  applySetting(KEYS.filterTypes, ['rake']);
  applySetting(KEYS.filterOn, false);

  const tree = render(HideFilterSection, {
    matchCounts: gridView.value.matchCounts,
    typeMatchCounts: gridView.value.typeMatchCounts,
  });
  const filterRows = nodes(tree).filter(n => typeof n.type === 'function' && n.props?.pattern);
  const sawRow = filterRows.find(n => n.props.pattern === 'saw');
  const badRow = filterRows.find(n => n.props.pattern === '[bad');
  assert.ok(sawRow);
  assert.ok(badRow);

  const sawBtn = nodes(render(sawRow.type, sawRow.props)).find(
    n => n.type === 'button' && n.props?.class === 'filter-pattern',
  );
  const badBtn = nodes(render(badRow.type, badRow.props)).find(
    n => n.type === 'button' && n.props?.class === 'filter-pattern',
  );
  assert.ok(sawBtn);
  assert.ok(badBtn);

  // Plain click starts inline editing rather than opening filtered lots.
  sawBtn.props.onClick({ altKey: false });
  assert.equal(filteredOnly.value, false);

  // Option/Alt-click on an invalid regex does not open filtered lots.
  badBtn.props.onClick({ altKey: true });
  assert.equal(filteredOnly.value, false);

  // Option/Alt-click on a valid regex opens filtered lots for just that pattern (even if a lot also matches an earlier regex or Apply filters is off).
  sawBtn.props.onClick({ altKey: true });
  assert.equal(filteredOnly.value, true);
  assert.equal(filteredPattern.value, 'saw');
  assert.deepEqual(ids(), [3]);
  assert.equal(gridView.value.rows[0].matched, 'saw');

  // Clearing filteredPattern returns to all filtered lots; openFiltered(false) returns to the catalog.
  filteredPattern.value = null;
  assert.deepEqual(ids(), [1, 2, 3]);
  openFiltered(false);
  assert.equal(filteredOnly.value, false);
  assert.equal(filteredPattern.value, null);
});

test('HideFilterSection renders the regex filter input and Add button outside the words collapsible', async () => {
  const { HideFilterSection } = await vite.ssrLoadModule(
    '/src/app/ui/Sidebar/HideFilterSection.tsx',
  );
  const { Collapsible } = await vite.ssrLoadModule('/src/app/ui/Sidebar/Collapsible.tsx');
  const vnode = h(HideFilterSection, {
    matchCounts: gridView.value.matchCounts,
    typeMatchCounts: gridView.value.typeMatchCounts,
  });
  vnode.__c = new Component(vnode.props);
  vnode.__c.__h = [];
  options.__r(vnode);
  const tree = vnode.type(vnode.props);
  options.diffed(vnode);
  options.unmount?.(vnode);

  const nodes = node => {
    if (node == null || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
  };

  const wordsCollapsible = nodes(tree).find(n => n.type === Collapsible && n.props?.id === 'words');
  assert.ok(wordsCollapsible);

  const allInputs = nodes(tree).filter(
    n => n.type === 'input' && n.props?.['aria-label'] === 'Add filter regex',
  );
  assert.equal(allInputs.length, 1);

  const insideWords = nodes(wordsCollapsible.props.children);
  assert.equal(
    insideWords.find(n => n.type === 'input' && n.props?.['aria-label'] === 'Add filter regex'),
    undefined,
  );
  assert.ok(insideWords.find(n => n.type === 'ul'));
});

test('LotCard is dimmed in the main catalog but not in the filtered lots view', async () => {
  const { LotCard } = await vite.ssrLoadModule('/src/app/ui/LotCard.tsx');
  const renderCard = row => {
    const vnode = h(LotCard.type, { row });
    vnode.__c = new Component(vnode.props);
    vnode.__c.__h = [];
    options.__r(vnode);
    const tree = vnode.type(vnode.props);
    options.diffed(vnode);
    options.unmount?.(vnode);
    return tree;
  };
  applySetting(KEYS.removeFiltered, false);
  const row = gridView.value.rows.find(r => r.lot.id === 1);
  assert.ok(row?.matched);

  assert.equal(renderCard(row).props.class, 'card dim');
  openFiltered();
  assert.equal(renderCard(row).props.class, 'card');
  assert.equal(renderCard({ ...row, hidden: true }).props.class, 'card dim-hidden');
});

test('LotCard dims hidden lots lightly and still badges them', async () => {
  const { LotCard } = await vite.ssrLoadModule('/src/app/ui/LotCard.tsx');
  const vnode = h(LotCard.type, { row: { ...gridView.value.rows[0], hidden: true } });
  vnode.__c = new Component(vnode.props);
  vnode.__c.__h = [];
  options.__r(vnode);
  const tree = vnode.type(vnode.props);
  options.diffed(vnode);
  options.unmount?.(vnode);
  assert.equal(tree.props.class, 'card dim-hidden');
  assert.match(
    JSON.stringify(tree, (k, v) => (k.startsWith('_') ? undefined : v)),
    /"Hidden"/,
  );
});

const washerHose = id =>
  lot(id, 'Milwaukee M18 3200 PSI 50 ft Black & Red Pressure Washer Hose', {
    description: 'Battery system: M18. Power source: Battery. Color: Black, Red.',
    manualAttrs: { PSI: ['3200 PSI'], 'Hose length': ['50 ft'] },
  });

test('LotAttrs renders every extracted attribute on the lot detail view and filters on click', async () => {
  const { LotAttrs } = await vite.ssrLoadModule('/src/app/ui/LotAttrs.tsx');
  const render = (component, props) => {
    const vnode = h(component, props);
    vnode.__c = new Component(vnode.props);
    vnode.__c.__h = [];
    options.__r(vnode);
    const tree = vnode.type(vnode.props);
    options.diffed(vnode);
    options.unmount?.(vnode);
    return tree;
  };
  const nodes = node => {
    if (node == null || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
  };
  assert.equal(render(LotAttrs, { lot: lot(1, 'Plain item with no specs'), onSelect() {} }), null);

  const selected = [];
  const tree = render(LotAttrs, {
    lot: washerHose(2),
    onSelect: key => selected.push(key),
  });
  assert.ok(tree);
  const labels = nodes(tree)
    .filter(n => n.type === 'dt')
    .map(n => n.props.children);
  assert.ok(labels.includes('Battery system'));
  assert.ok(labels.includes('Power source'));
  assert.ok(labels.includes('PSI'));
  assert.ok(labels.includes('Hose length'));
  assert.ok(labels.includes('Color'));

  const psiBtn = nodes(tree).find(
    n => n.type === 'button' && n.props?.title === 'Filter by PSI: 3200 PSI',
  );
  assert.ok(psiBtn);
  psiBtn.props.onClick();
  assert.deepEqual(selected, ['psi:3200 psi']);
});

test('LotAttrs clamps overflowing attributes behind a Show more / Show less toggle', async t => {
  const { LotAttrs } = await vite.ssrLoadModule('/src/app/ui/LotAttrs.tsx');

  class FakeNode {
    childNodes = [];
    parentNode = null;
    attrs = new Map();
    listeners = new Map();
    className = '';
    onclick = null;
    scrollHeight = 60;
    clientHeight = 60;
    constructor(tag = '') {
      this.tagName = tag.toUpperCase();
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get textContent() {
      return this.childNodes.map(c => (c.nodeType === 3 ? c.data : c.textContent)).join('');
    }
    insertBefore(child, before) {
      child.parentNode?.removeChild(child);
      const i = before ? this.childNodes.indexOf(before) : -1;
      this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, child);
      child.parentNode = this;
    }
    removeChild(child) {
      const i = this.childNodes.indexOf(child);
      if (i >= 0) this.childNodes.splice(i, 1);
      child.parentNode = null;
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'class') this.className = String(v);
    }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k === 'class') this.className = '';
    }
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    removeEventListener(type) {
      this.listeners.delete(type);
    }
  }

  let resizeCb = null;
  const prevDoc = globalThis.document;
  const prevRO = globalThis.ResizeObserver;
  const prevDebounce = options.debounceRendering;
  let dlEl = null;
  let overflowHeight = 60;

  const makeEl = tag => {
    const el = new FakeNode(tag);
    if (tag === 'dl') {
      dlEl = el;
      Object.defineProperty(el, 'scrollHeight', { get: () => overflowHeight });
      Object.defineProperty(el, 'clientHeight', {
        get: () =>
          el.className.includes('clamped') ? Math.min(overflowHeight, 98) : overflowHeight,
      });
    }
    return el;
  };

  globalThis.document = {
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode(data) {
      return { nodeType: 3, data: String(data), parentNode: null };
    },
  };
  globalThis.ResizeObserver = class {
    constructor(cb) {
      resizeCb = cb;
    }
    observe() {}
    disconnect() {
      resizeCb = null;
    }
  };
  options.debounceRendering = fn => fn();

  const root = new FakeNode('div');
  t.after(() => {
    mount(null, root);
    globalThis.document = prevDoc;
    globalThis.ResizeObserver = prevRO;
    options.debounceRendering = prevDebounce;
  });

  const findAll = (node, pred) => {
    if (!node || node.nodeType === 3) return [];
    return [...(pred(node) ? [node] : []), ...node.childNodes.flatMap(c => findAll(c, pred))];
  };
  const toggleBtn = () =>
    findAll(root, n => n.tagName === 'BUTTON' && n.className.includes('lot-attrs-toggle'))[0];

  const sample = washerHose(2);

  // Fits within max-height: no toggle button and no fade class.
  mount(h(LotAttrs, { lot: sample, onSelect() {} }), root);
  assert.ok(dlEl);
  assert.equal(dlEl.className, 'lot-attrs clamped');
  assert.equal(toggleBtn(), undefined);

  // Overflows (e.g. many attributes or narrow viewport resize): shows "Show more" and fade.
  overflowHeight = 180;
  resizeCb();
  assert.equal(dlEl.className, 'lot-attrs clamped overflows');
  let btn = toggleBtn();
  assert.ok(btn);
  assert.equal(btn.textContent, 'Show more');
  assert.equal(btn.attrs.get('aria-expanded'), 'false');

  // Clicking "Show more" removes clamping and switches button to "Show less".
  btn.listeners.get('click').call(btn, { type: 'click' });
  assert.equal(dlEl.className, 'lot-attrs');
  btn = toggleBtn();
  assert.ok(btn);
  assert.equal(btn.textContent, 'Show less');
  assert.equal(btn.attrs.get('aria-expanded'), 'true');

  // Clicking "Show less" collapses back and keeps the toggle.
  btn.listeners.get('click').call(btn, { type: 'click' });
  assert.equal(dlEl.className, 'lot-attrs clamped overflows');
  btn = toggleBtn();
  assert.ok(btn);
  assert.equal(btn.textContent, 'Show more');
  assert.equal(btn.attrs.get('aria-expanded'), 'false');
});

test('cleanDescription strips Quantity, Lot Number, Brand, and Model lines and trims blank lines', async () => {
  const { cleanDescription } = await vite.ssrLoadModule('/src/app/logic/catalog.ts');
  assert.equal(
    cleanDescription(
      'Quantity: 1,\n\nHeavy-duty duplex receptacle.\n\nLot Number: 22616679,\nBrand: Leviton,\nModel: 5320-W,',
    ),
    'Heavy-duty duplex receptacle.',
  );
  assert.equal(
    cleanDescription('Quantity: 2,\nLot Number: 12345,\nBrand: N/A,\nModel: ABC-123'),
    '',
  );
});

test('every My lots view respects manual hides, keeps rule matches visible, and offers the inline toggle', () => {
  applySetting(KEYS.filterTypes, ['rake']);
  lots.value = new Map([
    [
      1,
      lot(1, 'Winning drill', {
        itemType: 'drill',
        your_standing: { is_leading: true, your_max_bid: 25 },
      }),
    ],
    [
      2,
      lot(2, 'Winning rake', {
        itemType: 'rake',
        your_standing: { is_leading: true, your_max_bid: 30 },
      }),
    ],
    [
      3,
      lot(3, 'Outbid saw', {
        itemType: 'saw',
        your_standing: { is_leading: false, your_max_bid: 15 },
      }),
    ],
    [
      4,
      lot(4, 'Outbid sander', {
        itemType: 'sander',
        your_standing: { is_leading: false, your_max_bid: 18 },
      }),
    ],
    [5, lot(5, 'Watched drill', { itemType: 'drill', is_watchlisted: true })],
    [6, lot(6, 'Watched hammer', { itemType: 'hammer', is_watchlisted: true })],
  ]);

  const cases = [
    { mine: 'leading', visible: [1], all: [1, 2] },
    { mine: 'outbid', visible: [3], all: [3, 4] },
    { mine: 'watch', visible: [5], all: [5, 6] },
    { mine: 'bid', visible: [1, 3], all: [1, 2, 3, 4] },
    { mine: 'tracked', visible: [1, 3, 5], all: [1, 2, 3, 4, 5, 6] },
  ];

  // Hide one lot from each bucket (2 = winning, 4 = outbid, 6 = watchlisted).
  applySetting(KEYS.hidden, { 2: { ts: 1 }, 4: { ts: 2 }, 6: { ts: 3 } });

  for (const { mine, visible, all } of cases) {
    const hiddenCount = all.length - visible.length;
    setView({ mine });
    assert.equal(includeExcluded.value, false, `switching to ${mine} resets inline Show`);
    assert.deepEqual(ids().toSorted(), visible, `${mine} excludes manually hidden lots`);
    assert.deepEqual(
      gridView.value.excludedMatches,
      { total: hiddenCount, filtered: 0, hidden: hiddenCount },
      `${mine} counts only its own hidden lots in excludedMatches`,
    );

    includeExcluded.value = true;
    assert.deepEqual(ids().toSorted(), all, `${mine} inline Show reveals hidden lots`);
    assert.deepEqual(gridView.value.excludedMatches, {
      total: hiddenCount,
      filtered: 0,
      hidden: hiddenCount,
    });
  }

  // Global Show hidden lots reveals hidden lots across My lots views and clears excludedMatches.
  applySetting(KEYS.showHidden, true);
  setView({ mine: 'leading' });
  assert.deepEqual(ids().toSorted(), [1, 2]);
  assert.equal(gridView.value.excludedMatches.total, 0);
});

test('Watchlist & bids shows each tracked lot once and respects manual hides', () => {
  applySetting(KEYS.hidden, {});
  lots.value = new Map([
    [1, lot(1, 'Watched drill', { is_watchlisted: true })],
    [2, lot(2, 'Bid only', { has_bid: true })],
    [3, lot(3, 'Outbid', { your_standing: { is_leading: false, your_max_bid: 15 } })],
    [4, lot(4, 'Other bids', { bid_count: 5 })],
  ]);
  setView(navFromUrl('?mine=tracked').view);
  assert.deepEqual(ids().toSorted(), [1, 2, 3]);
  updateLot(1, { has_bid: true });
  assert.deepEqual(ids().toSorted(), [1, 2, 3]);
  applySetting(KEYS.hidden, { 2: { ts: 1 } });
  assert.deepEqual(ids().toSorted(), [1, 3]);
});

test('watchlist excludes bid-on lots even when the site watchlist flag remains set', () => {
  applySetting(KEYS.hidden, {});
  lots.value = new Map([
    [1, lot(1, 'Watched drill', { is_watchlisted: true, bid_count: 3 })],
    [2, lot(2, 'Bid-on rake', { is_watchlisted: true, has_bid: true })],
    [
      3,
      lot(3, 'Winning saw', {
        is_watchlisted: true,
        your_standing: { is_leading: true, your_max_bid: 20 },
      }),
    ],
    [
      4,
      lot(4, 'Outbid wrench', {
        is_watchlisted: true,
        your_standing: { is_leading: false, your_max_bid: 15 },
      }),
    ],
    [5, lot(5, 'Unwatched hammer', { is_watchlisted: false })],
  ]);
  setView({ mine: 'watch' });
  assert.deepEqual(ids(), [1]);

  updateLot(1, { has_bid: true });
  assert.deepEqual(ids(), [], 'a newly placed bid immediately leaves the watchlist');
  setView({ mine: 'bid' });
  assert.deepEqual(ids().toSorted(), [1, 2, 3, 4]);
});

test('filtered page round-trips through URLs and browser back/forward', () => {
  applySetting(KEYS.hidden, {});
  assert.equal(navFromUrl('?filtered=1').filteredOnly, true);
  assert.equal(navFromUrl('?filtered=0').filteredOnly, false);
  assert.equal(navFromUrl('?closed=won&filtered=1').filteredOnly, false);
  const entries = [];
  const listeners = {};
  globalThis.location = { pathname: '/tlx' };
  globalThis.history = {
    state: null,
    replaceState(state, _title, url) {
      this.state = state;
      entries.push({ state, url });
    },
    pushState(state, _title, url) {
      this.state = state;
      entries.push({ state, url });
    },
  };
  globalThis.window = {
    scrollTo() {},
    addEventListener(name, fn) {
      listeners[name] = fn;
    },
  };
  globalThis.requestAnimationFrame = fn => fn();
  startHistory();
  const catalog = history.state;
  openFiltered();
  const filtered = history.state;
  assert.equal(entries.at(-1).url, '/tlx?filtered=1');
  openFilteredPattern('saw');
  const filteredSaw = history.state;
  assert.equal(entries.at(-1).url, '/tlx?filtered=1&filteredPattern=saw');
  assert.equal(navFromUrl('?filtered=1&filteredPattern=saw').filteredPattern, 'saw');
  assert.equal(navFromUrl('?filtered=0&filteredPattern=saw').filteredPattern, null);
  listeners.popstate({ state: catalog });
  assert.equal(filteredOnly.value, false);
  assert.equal(filteredPattern.value, null);
  assert.deepEqual(ids(), [2]);
  listeners.popstate({ state: filtered });
  assert.equal(filteredOnly.value, true);
  assert.equal(filteredPattern.value, null);
  assert.deepEqual(ids(), [1, 3]);
  listeners.popstate({ state: filteredSaw });
  assert.equal(filteredOnly.value, true);
  assert.equal(filteredPattern.value, 'saw');
  assert.deepEqual(ids(), [3]);
});

test('search reports matching filtered and hidden lots and lets the user temporarily show them', () => {
  lots.value = new Map([
    [1, lot(1, 'Cordless drill', { itemType: 'drill', current_price: 20 })],
    [2, lot(2, 'Cordless vacuum', { itemType: 'vacuum', current_price: 30 })],
    [3, lot(3, 'Cordless saw', { itemType: 'saw', current_price: 40 })],
    [4, lot(4, 'Cordless sander', { itemType: 'sander', current_price: 50 })],
    [5, lot(5, 'Cordless grill', { itemType: 'grill', current_price: 15 })],
  ]);
  applySetting(KEYS.words, ['drill']);
  applySetting(KEYS.filterTypes, ['saw']);
  applySetting(KEYS.hidden, { 3: { ts: 1 }, 4: { ts: 2 } });

  // No filters -> no excludedMatches reported.
  assert.deepEqual(gridView.value.excludedMatches, { total: 0, filtered: 0, hidden: 0 });
  assert.deepEqual(ids(), [2, 5]);

  // Non-search filters also report excludedMatches and let the user show them.
  setView({ priceMax: 35 });
  assert.deepEqual(ids(), [2, 5]);
  assert.deepEqual(gridView.value.excludedMatches, { total: 1, filtered: 1, hidden: 0 });
  includeExcluded.value = true;
  assert.deepEqual(ids().toSorted(), [1, 2, 5]);
  assert.deepEqual(gridView.value.excludedMatches, { total: 1, filtered: 1, hidden: 0 });

  // Clearing the last filter resets includeExcluded.
  setView({ priceMax: null });
  assert.equal(includeExcluded.value, false);
  assert.deepEqual(gridView.value.excludedMatches, { total: 0, filtered: 0, hidden: 0 });

  // Search matching visible, filtered (1, 3), and hidden (3, 4) lots; lot 3 is counted once.
  setView({ search: 'cordless' });
  assert.deepEqual(ids(), [2, 5]);
  assert.deepEqual(gridView.value.excludedMatches, { total: 3, filtered: 2, hidden: 2 });

  // Active view filters also constrain excludedMatches so the count matches what Show will add.
  setView({ priceMax: 35 });
  assert.deepEqual(ids(), [2, 5]);
  assert.deepEqual(gridView.value.excludedMatches, { total: 1, filtered: 1, hidden: 0 });

  // Showing excluded lots includes the matching filtered lot while keeping other view filters.
  includeExcluded.value = true;
  assert.deepEqual(ids().toSorted(), [1, 2, 5]);
  assert.deepEqual(gridView.value.excludedMatches, { total: 1, filtered: 1, hidden: 0 });

  // Changing a non-search filter preserves includeExcluded.
  setView({ priceMax: null });
  assert.equal(includeExcluded.value, true);
  assert.deepEqual(ids().toSorted(), [1, 2, 3, 4, 5]);
  assert.deepEqual(gridView.value.excludedMatches, { total: 3, filtered: 2, hidden: 2 });

  // Changing the search query resets includeExcluded; exact matches in excluded lots prevent false spell-correction (e.g. "drill" -> "grill").
  setView({ search: 'drill' });
  assert.equal(includeExcluded.value, false);
  assert.deepEqual(ids(), []);
  assert.equal(gridView.value.correctedSearch, null);
  assert.deepEqual(gridView.value.excludedMatches, { total: 1, filtered: 1, hidden: 0 });

  // Showing reveals the filtered drill.
  includeExcluded.value = true;
  assert.deepEqual(ids(), [1]);

  // Clearing the search resets includeExcluded.
  setView({ search: '' });
  assert.equal(includeExcluded.value, false);
  assert.deepEqual(gridView.value.excludedMatches, { total: 0, filtered: 0, hidden: 0 });

  // Filtered-only reports matching hidden rule-matches and lets the user show them; bid view without matching hidden bids reports none.
  setView({ search: 'drill' });
  openFiltered();
  assert.deepEqual(gridView.value.excludedMatches, { total: 0, filtered: 0, hidden: 0 });
  setView({ search: 'saw' });
  assert.deepEqual(ids(), []);
  assert.deepEqual(gridView.value.excludedMatches, { total: 1, filtered: 0, hidden: 1 });
  includeExcluded.value = true;
  assert.deepEqual(ids(), [3]);
  openFiltered(false);
  setView({ mine: 'bid' });
  assert.deepEqual(gridView.value.excludedMatches, { total: 0, filtered: 0, hidden: 0 });
});

test('LotModal navigates prev/next lots via buttons and ArrowLeft/ArrowRight, and Shift+arrows step images', async () => {
  const { LotModal } = await vite.ssrLoadModule('/src/app/ui/LotModal.tsx');
  const { nextHistoryAction } = await vite.ssrLoadModule('/src/app/logic/history.ts');
  const { rowOf } = await vite.ssrLoadModule('/src/app/ui/state.ts');
  globalThis.HTMLInputElement = class {};
  globalThis.HTMLTextAreaElement = class {};
  globalThis.HTMLSelectElement = class {};

  const nodes = node => {
    if (node == null || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
  };
  const renderModal = props => {
    const dialogTree = LotModal(props);
    const content = dialogTree.props.children;
    content.__c = new Component(content.props);
    content.__c.__h = [];
    options.__r(content);
    const tree = content.type(content.props);
    options.diffed(content);
    options.unmount?.(content);
    // The content is a LotDialogShell (no hooks) around the details; its box handles the keys.
    return tree.type(tree.props);
  };

  const item = lot(2, 'Garden rake', {
    images: [
      { image_large: 'a.jpg', image_thumb: 'a-t.jpg' },
      { image_large: 'b.jpg', image_thumb: 'b-t.jpg' },
    ],
  });
  let prevCalls = 0;
  let nextCalls = 0;
  const tree = renderModal({
    row: rowOf(item),
    onClose() {},
    onPrev: undefined,
    onNext: () => nextCalls++,
    position: { index: 0, total: 3 },
  });

  const all = nodes(tree);
  const prevBtn = all.find(n => n.type === 'button' && n.props?.['aria-label'] === 'Previous lot');
  const nextBtn = all.find(n => n.type === 'button' && n.props?.['aria-label'] === 'Next lot');
  const pos = all.find(n => n.props?.class === 'modal-pos muted small');
  assert.ok(prevBtn);
  assert.ok(nextBtn);
  assert.ok(pos);
  assert.equal(prevBtn.props.disabled, true);
  assert.equal(nextBtn.props.disabled, false);
  assert.deepEqual(pos.props.children, ['1', ' / ', '3']);

  nextBtn.props.onClick();
  assert.equal(nextCalls, 1);

  const keyEvent = (key, extra = {}) => ({
    key,
    target: {},
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault() {
      this.prevented = true;
    },
    ...extra,
  });

  // ArrowRight advances lot; Shift+ArrowRight steps images instead of lots; Alt+ArrowRight is ignored.
  const right = keyEvent('ArrowRight');
  tree.props.onKeyDown(right);
  assert.equal(nextCalls, 2);
  assert.equal(right.prevented, true);

  const shiftRight = keyEvent('ArrowRight', { shiftKey: true });
  tree.props.onKeyDown(shiftRight);
  assert.equal(nextCalls, 2);
  assert.equal(shiftRight.prevented, true);

  const altRight = keyEvent('ArrowRight', { altKey: true });
  tree.props.onKeyDown(altRight);
  assert.equal(nextCalls, 2);
  assert.equal(altRight.prevented, undefined);

  const withPrev = renderModal({
    row: rowOf(item),
    onClose() {},
    onPrev: () => prevCalls++,
    onNext: undefined,
    position: { index: 2, total: 3 },
  });
  const left = keyEvent('ArrowLeft');
  withPrev.props.onKeyDown(left);
  assert.equal(prevCalls, 1);

  // Stepping between lots inside the modal replaces history even if pagination advances.
  const prevEntry = {
    tlx: true,
    kind: 'lot',
    view: DEFAULT_VIEW,
    page: 1,
    openId: 60,
    closed: null,
    filteredOnly: false,
    filteredPattern: null,
    scrollY: 420,
  };
  const action = nextHistoryAction(prevEntry, {
    view: DEFAULT_VIEW,
    page: 2,
    openId: 61,
    closed: null,
    filteredOnly: false,
    filteredPattern: null,
  });
  assert.equal(action.mode, 'replace');
  assert.equal(action.entry.kind, 'lot');
  assert.equal(action.entry.scrollY, 420);
});

test('LotCard flips through multiple images with wrap-around and omits controls for single-image lots', async () => {
  const { LotCard } = await vite.ssrLoadModule('/src/app/ui/LotCard.tsx');
  const { rowOf } = await vite.ssrLoadModule('/src/app/ui/state.ts');
  const nodes = node => {
    if (node == null || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
  };
  const mountCard = row => {
    const vnode = h(LotCard.type, { row });
    const comp = new Component(vnode.props);
    comp.__h = [];
    const renderTree = () => {
      vnode.__c = comp;
      options.__r(vnode);
      const tree = vnode.type(vnode.props);
      options.diffed(vnode);
      return tree;
    };
    return { renderTree, unmount: () => options.unmount?.(vnode) };
  };

  // Single-image lot has no image navigation controls.
  const single = mountCard(rowOf(lot(10, 'Single', { images: [{ image_card: 'only.jpg' }] })));
  const singleAll = nodes(single.renderTree());
  assert.equal(
    singleAll.find(n => n.props?.class?.includes('card-img-next')),
    undefined,
  );
  assert.equal(
    singleAll.find(n => n.props?.class === 'card-img-count'),
    undefined,
  );
  single.unmount();

  // Multi-image lot flips forward and wraps backward.
  const multi = mountCard(
    rowOf(
      lot(11, 'Multi', {
        images: [{ image_card: 'one.jpg' }, { image_card: 'two.jpg' }, { image_card: 'three.jpg' }],
      }),
    ),
  );
  let tree = multi.renderTree();
  let all = nodes(tree);
  assert.ok(all.find(n => n.type === 'img').props.src.endsWith('/one.jpg'));
  assert.deepEqual(all.find(n => n.props?.class === 'card-img-count').props.children, [
    1,
    ' / ',
    3,
  ]);

  all.find(n => n.props?.['aria-label'] === 'Next image').props.onClick();
  all = nodes(multi.renderTree());
  assert.ok(all.find(n => n.type === 'img').props.src.endsWith('/two.jpg'));
  assert.deepEqual(all.find(n => n.props?.class === 'card-img-count').props.children, [
    2,
    ' / ',
    3,
  ]);

  all.find(n => n.props?.['aria-label'] === 'Previous image').props.onClick();
  all = nodes(multi.renderTree());
  assert.ok(all.find(n => n.type === 'img').props.src.endsWith('/one.jpg'));

  all.find(n => n.props?.['aria-label'] === 'Previous image').props.onClick();
  all = nodes(multi.renderTree());
  assert.ok(all.find(n => n.type === 'img').props.src.endsWith('/three.jpg'));
  assert.deepEqual(all.find(n => n.props?.class === 'card-img-count').props.children, [
    3,
    ' / ',
    3,
  ]);
  multi.unmount();
});

test('FiltersSection renders My lots as toggleable buttons that clear other filters on select', async () => {
  const { FiltersSection } = await vite.ssrLoadModule('/src/app/ui/Sidebar/FiltersSection.tsx');
  const { sidebarFacets, storedView } = await vite.ssrLoadModule('/src/app/ui/state.ts');
  const nodes = node => {
    if (node == null || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
  };
  const render = authed => {
    const vnode = h(FiltersSection, {
      view: storedView.value,
      facets: sidebarFacets.value,
      pickup: 'Raleigh',
      authed,
    });
    vnode.__c = new Component(vnode.props);
    vnode.__c.__h = [];
    options.__r(vnode);
    const tree = vnode.type(vnode.props);
    options.diffed(vnode);
    options.unmount?.(vnode);
    return tree;
  };
  const mineButtons = authed => {
    const group = nodes(render(authed)).find(
      n => n.type === 'div' && n.props?.['aria-label'] === 'My lots',
    );
    assert.ok(group);
    return nodes(group).filter(n => n.type === 'button');
  };

  // Logged out: all My lots buttons are disabled.
  const disabledBtns = mineButtons(false);
  assert.deepEqual(
    disabledBtns.map(b => b.props.children),
    ['Watchlist & bids', 'Lots I bid on', 'I’m winning', 'I’m outbid', 'Watchlist'],
  );
  assert.ok(disabledBtns.every(b => b.props.disabled));

  // Selecting one clears other filters (preserving sort) and marks it pressed; clicking again clears mine.
  setView({ sort: 'newly-listed', search: 'drill', priceMax: 50 });
  const bidBtn = mineButtons(true).find(b => b.props.children === 'Lots I bid on');
  bidBtn.props.onClick();
  assert.equal(storedView.value.mine, 'bid');
  assert.equal(storedView.value.search, '');
  assert.equal(storedView.value.priceMax, null);
  assert.equal(storedView.value.sort, 'newly-listed');

  const activeBidBtn = mineButtons(true).find(b => b.props.children === 'Lots I bid on');
  assert.equal(activeBidBtn.props['aria-pressed'], true);
  activeBidBtn.props.onClick();
  assert.equal(storedView.value.mine, '');
});

test('setSearchDraft debounces both typeahead suggestions and committed grid search', async t => {
  const { resetSearch, searchDraft, setSearchDraft, storedView, suggestions } =
    await vite.ssrLoadModule('/src/app/ui/state.ts');
  resetSearch('');
  const pending = [];
  let nextTimer = 1;
  t.mock.method(globalThis, 'setTimeout', (fn, delay) => {
    const id = nextTimer++;
    pending.push({ id, fn, delay, cleared: false });
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', id => {
    const entry = pending.find(p => p.id === id);
    if (entry) {
      entry.cleared = true;
    }
  });

  setSearchDraft('drill');
  assert.equal(searchDraft.value, 'drill');
  assert.equal(suggestions.value.query, '', 'suggestions do not scan synchronously on keystroke');
  assert.equal(storedView.value.search, '', 'grid search does not commit synchronously');

  // Fire the shorter typeahead timer first: suggestions update while grid search is still pending.
  const active = pending.filter(p => !p.cleared).toSorted((a, b) => a.delay - b.delay);
  assert.equal(active.length, 2);
  assert.ok(active[0].delay < active[1].delay);
  active[0].fn();
  assert.equal(suggestions.value.query, 'drill');
  assert.equal(suggestions.value.lots.length, 1);
  assert.equal(storedView.value.search, '');

  // Fire the grid search timer: storedView updates.
  active[1].fn();
  assert.equal(storedView.value.search, 'drill');

  // Clearing the input clears suggestions immediately so recent searches can appear without delay.
  setSearchDraft('');
  assert.equal(suggestions.value.query, '');
  assert.equal(storedView.value.search, 'drill');

  // resetSearch syncs both signals immediately and cancels pending timers.
  resetSearch('rake');
  assert.equal(searchDraft.value, 'rake');
  assert.equal(suggestions.value.query, 'rake');
  assert.ok(pending.every(p => p.cleared || p === active[0] || p === active[1]));
});

test('goHome clears all filters, search draft, special views, and open overlays', async () => {
  const { goHome, highlight, modal, openId, searchDraft, storedView } =
    await vite.ssrLoadModule('/src/app/ui/state.ts');

  setView({ search: 'drill', categories: ['tools'], priceMax: 50, sort: 'price-asc' });
  filteredOnly.value = true;
  filteredPattern.value = 'saw';
  includeExcluded.value = true;
  closed.value = 'won';
  highlight.value = { id: 'saved-1', since: 123 };
  openId.value = 1;
  modal.value = { kind: 'shortcuts' };
  sidebarOpen.value = true;

  goHome();

  assert.deepEqual(storedView.value, DEFAULT_VIEW);
  assert.equal(searchDraft.value, '');
  assert.equal(filteredOnly.value, false);
  assert.equal(filteredPattern.value, null);
  assert.equal(includeExcluded.value, false);
  assert.equal(closed.value, null);
  assert.equal(highlight.value, null);
  assert.equal(openId.value, null);
  assert.equal(modal.value, null);
  assert.equal(sidebarOpen.value, false);
  assert.equal(page.value, 1);
});
