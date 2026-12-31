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
  filteredRuleId,
  gridView,
  includeExcluded,
  modal,
  openFiltered,
  openFilteredRule,
  openClosed,
  closed,
  page,
  setView,
  sidebarOpen,
  toggleHide,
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
  filteredRuleId.value = null;
  includeExcluded.value = false;
  closed.value = null;
  modal.value = null;
  applySetting(KEYS.view, DEFAULT_VIEW);
  applySetting(KEYS.filters, [
    { id: 'r-drill', title: 'drill' },
    { id: 'r-saw', title: 'saw' },
  ]);
  applySetting(KEYS.filterOn, true);
  applySetting(KEYS.removeFiltered, true);
  applySetting(KEYS.customCategories, []);
  applySetting(KEYS.lastFilter, null);
  applySetting(KEYS.filterSort, 'matches');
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

test('filtered page shows all unified rule matches (including id= hides) and restores the catalog', () => {
  assert.deepEqual(ids(), [2]);
  // Hiding lot 2 creates an id=2 filter rule with identical behavior to every other filter.
  toggleHide(lots.peek().get(2));
  assert.deepEqual(ids(), []);
  page.value = 4;
  sidebarOpen.value = true;
  openFiltered();
  assert.equal(page.value, 1);
  assert.equal(sidebarOpen.value, false);
  assert.deepEqual(ids(), [1, 2, 3]);
  assert.deepEqual(
    gridView.value.rows.map(row => row.matched),
    ['title: /drill/', 'id: 2', 'title: /saw/'],
  );
  // Toggling hide again removes the id=2 rule.
  toggleHide(lots.peek().get(2));
  assert.deepEqual(ids(), [1, 3]);
  openFiltered(false);
  assert.deepEqual(ids(), [2]);
});

test('reviewing rule matches works while Apply filters is off and updates when rules change', () => {
  applySetting(KEYS.filterOn, false);
  openFiltered();
  assert.deepEqual(ids(), [1, 3]);
  applySetting(KEYS.filters, [{ id: 'r-saw', title: 'saw' }]);
  assert.deepEqual(ids(), [3]);
  applySetting(KEYS.filters, []);
  assert.deepEqual(ids(), []);
});

test('search and sort stay on the filtered page and My lots never admits nonmatching lots', () => {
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

test('multi-property filters combine all supported properties with AND semantics', () => {
  lots.value = new Map([
    [
      1,
      lot(1, 'Samsung Galaxy S25 Clear Case', {
        brand: 'Samsung',
        model: 'EF-QS938',
        itemType: 'phone case',
        description: 'Open box, missing retail sleeve.',
        condition: { value: 4, display_name: 'As-is' },
        category: { value: 'electronics', label: 'Electronics' },
        location: { id: 1, name: 'Raleigh' },
      }),
    ],
    [
      2,
      lot(2, 'Samsung 65" OLED Smart TV', {
        brand: 'Samsung',
        model: 'QN65S90D',
        itemType: 'tv',
        description: 'Factory sealed new in box.',
        condition: { value: 1, display_name: 'New' },
        category: { value: 'electronics', label: 'Electronics' },
        location: { id: 2, name: 'Durham' },
      }),
    ],
    [
      3,
      lot(3, 'Apple iPhone 16 Clear Case', {
        brand: 'Apple',
        model: 'MYY63',
        itemType: 'phone case',
        description: 'Missing retail box.',
        condition: { value: 4, display_name: 'As-is' },
        category: { value: 'electronics', label: 'Electronics' },
        location: { id: 1, name: 'Raleigh' },
      }),
    ],
  ]);

  // brand + itemType matches only Samsung phone cases (lot 1), not Samsung TV (2) or Apple case (3).
  applySetting(KEYS.filters, [{ id: 'f1', brand: 'samsung', itemType: 'Phone Case' }]);
  assert.deepEqual(ids(), [2, 3]);
  assert.equal(gridView.value.matchCounts.get('f1'), 1);

  // description regex + condition + location + category + model
  applySetting(KEYS.filters, [
    {
      id: 'f2',
      description: 'missing\\s+retail',
      condition: 'as-is',
      location: 'raleigh',
      category: 'Electronics',
      model: 'myy63',
    },
  ]);
  assert.deepEqual(ids(), [1, 2]);
  assert.equal(gridView.value.matchCounts.get('f2'), 1);

  // Grayed out rather than removed when removeFiltered is off.
  applySetting(KEYS.removeFiltered, false);
  assert.deepEqual(ids(), [1, 2, 3]);
  assert.match(gridView.value.rows.find(r => r.lot.id === 3).matched, /model: myy63/);

  // Ignored when Apply filters is off, but still shown in View filtered lots.
  applySetting(KEYS.filterOn, false);
  assert.equal(gridView.value.rows.find(r => r.lot.id === 3).matched, null);
  openFiltered();
  assert.deepEqual(ids(), [3]);
});

test('HideFilterSection renders compact stats and launches the unified Filters modal', async () => {
  const { HideFilterSection } = await vite.ssrLoadModule(
    '/src/app/ui/Sidebar/HideFilterSection.tsx',
  );
  const nodes = node => {
    if (node == null || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
  };
  applySetting(KEYS.filters, [
    { id: 'r1', title: 'drill' },
    { id: 'lot:2', lotId: 2 },
  ]);
  const vnode = h(HideFilterSection, { matchedTotal: gridView.value.matchedTotal });
  vnode.__c = new Component(vnode.props);
  vnode.__c.__h = [];
  options.__r(vnode);
  const tree = vnode.type(vnode.props);
  options.diffed(vnode);
  options.unmount?.(vnode);

  const manageBtn = nodes(tree).find(
    n => n.type === 'button' && n.props?.children === 'Manage filters…',
  );
  const newBtn = nodes(tree).find(n => n.type === 'button' && n.props?.children === '+ New');
  assert.ok(manageBtn);
  assert.ok(newBtn);

  manageBtn.props.onClick();
  assert.deepEqual(modal.value, { kind: 'filters' });
  newBtn.props.onClick();
  assert.deepEqual(modal.value, { kind: 'filters', createNew: true });
});

test('openFilteredRule narrows Filtered lots to one unified rule even when Apply filters is off', () => {
  lots.value = new Map([
    [1, lot(1, 'Cordless drill', { itemType: 'drill' })],
    [2, lot(2, 'Garden rake', { itemType: 'rake' })],
    [3, lot(3, 'Circular saw and drill kit', { itemType: 'saw' })],
  ]);
  applySetting(KEYS.filters, [
    { id: 'r-drill', title: 'drill' },
    { id: 'r-saw', title: 'saw' },
    { id: 'r-bad', title: '[bad' },
    { id: 'type:rake', itemType: 'rake' },
  ]);
  applySetting(KEYS.filterOn, false);

  openFilteredRule('r-saw');
  assert.equal(filteredOnly.value, true);
  assert.equal(filteredRuleId.value, 'r-saw');
  assert.deepEqual(ids(), [3]);
  assert.equal(gridView.value.rows[0].matched, 'title: /saw/');

  filteredRuleId.value = null;
  assert.deepEqual(ids(), [1, 2, 3]);
  openFiltered(false);
  assert.equal(filteredOnly.value, false);
  assert.equal(filteredRuleId.value, null);
});

test('LotCard is dimmed in the main catalog for any filter (including id=) and undimmed in Filtered lots', async () => {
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
  toggleHide(lots.peek().get(2));
  const row1 = gridView.value.rows.find(r => r.lot.id === 1);
  const row2 = gridView.value.rows.find(r => r.lot.id === 2);
  assert.ok(row1?.matched);
  assert.equal(row2?.matched, 'id: 2');

  assert.equal(renderCard(row1).props.class, 'card dim');
  assert.equal(renderCard(row2).props.class, 'card dim');
  openFiltered();
  assert.equal(renderCard(row1).props.class, 'card');
  assert.equal(renderCard(row2).props.class, 'card');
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

test('My lots views exclude rule matches (including id= hides) when removeFiltered is on', () => {
  applySetting(KEYS.filters, [
    { id: 'type:rake', itemType: 'rake' },
    { id: 'lot:2', lotId: 2 },
    { id: 'lot:4', lotId: 4 },
    { id: 'lot:6', lotId: 6 },
  ]);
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
    { mine: 'leading', visible: [1], all: [1, 2], excluded: 1 },
    { mine: 'outbid', visible: [3], all: [3, 4], excluded: 1 },
    { mine: 'watch', visible: [5], all: [5, 6], excluded: 1 },
    { mine: 'bid', visible: [1, 3], all: [1, 2, 3, 4], excluded: 2 },
    { mine: 'tracked', visible: [1, 3, 5], all: [1, 2, 3, 4, 5, 6], excluded: 3 },
  ];

  for (const { mine, visible, all, excluded } of cases) {
    setView({ mine });
    assert.deepEqual(ids().toSorted(), visible, `${mine} excludes matched lots`);
    assert.equal(gridView.value.excludedMatches, excluded, `${mine} counts excluded matches`);
    includeExcluded.value = true;
    assert.deepEqual(ids().toSorted(), all, `${mine} shows excluded lots when toggled`);
    assert.equal(gridView.value.excludedMatches, excluded);
  }
});

test('Watchlist & bids shows each tracked lot once', () => {
  applySetting(KEYS.filters, []);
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
});

test('watchlist excludes bid-on lots even when the site watchlist flag remains set', () => {
  applySetting(KEYS.filters, []);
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
  openFilteredRule('r-saw');
  const filteredSaw = history.state;
  assert.equal(entries.at(-1).url, '/tlx?filtered=1&filteredRule=r-saw');
  assert.equal(navFromUrl('?filtered=1&filteredRule=r-saw').filteredRuleId, 'r-saw');
  assert.equal(navFromUrl('?filtered=0&filteredRule=r-saw').filteredRuleId, null);
  listeners.popstate({ state: catalog });
  assert.equal(filteredOnly.value, false);
  assert.equal(filteredRuleId.value, null);
  assert.deepEqual(ids(), [2]);
  listeners.popstate({ state: filtered });
  assert.equal(filteredOnly.value, true);
  assert.equal(filteredRuleId.value, null);
  assert.deepEqual(ids(), [1, 3]);
  listeners.popstate({ state: filteredSaw });
  assert.equal(filteredOnly.value, true);
  assert.equal(filteredRuleId.value, 'r-saw');
  assert.deepEqual(ids(), [3]);
});

test('search reports matching filtered lots (including id= rules) and lets the user temporarily show them', () => {
  lots.value = new Map([
    [1, lot(1, 'Cordless drill', { itemType: 'drill', current_price: 20 })],
    [2, lot(2, 'Cordless vacuum', { itemType: 'vacuum', current_price: 30 })],
    [3, lot(3, 'Cordless saw', { itemType: 'saw', current_price: 40 })],
    [4, lot(4, 'Cordless sander', { itemType: 'sander', current_price: 50 })],
    [5, lot(5, 'Cordless grill', { itemType: 'grill', current_price: 15 })],
  ]);
  applySetting(KEYS.filters, [
    { id: 't-drill', title: 'drill' },
    { id: 'type:saw', itemType: 'saw' },
    { id: 'lot:3', lotId: 3 },
    { id: 'lot:4', lotId: 4 },
  ]);

  // No filters -> no excludedMatches reported.
  assert.equal(gridView.value.excludedMatches, 0);
  assert.deepEqual(ids(), [2, 5]);

  // Non-search filters also report excludedMatches and let the user show them.
  setView({ priceMax: 35 });
  assert.deepEqual(ids(), [2, 5]);
  assert.equal(gridView.value.excludedMatches, 1);
  includeExcluded.value = true;
  assert.deepEqual(ids().toSorted(), [1, 2, 5]);
  assert.equal(gridView.value.excludedMatches, 1);

  // Clearing the last filter resets includeExcluded.
  setView({ priceMax: null });
  assert.equal(includeExcluded.value, false);
  assert.equal(gridView.value.excludedMatches, 0);

  // Search matching visible (2, 5) and filtered (1, 3, 4) lots; lot 3 is counted once.
  setView({ search: 'cordless' });
  assert.deepEqual(ids(), [2, 5]);
  assert.equal(gridView.value.excludedMatches, 3);

  // Active view filters also constrain excludedMatches so the count matches what Show will add.
  setView({ priceMax: 35 });
  assert.deepEqual(ids(), [2, 5]);
  assert.equal(gridView.value.excludedMatches, 1);

  // Showing excluded lots includes the matching filtered lot while keeping other view filters.
  includeExcluded.value = true;
  assert.deepEqual(ids().toSorted(), [1, 2, 5]);
  assert.equal(gridView.value.excludedMatches, 1);

  // Changing a non-search filter preserves includeExcluded.
  setView({ priceMax: null });
  assert.equal(includeExcluded.value, true);
  assert.deepEqual(ids().toSorted(), [1, 2, 3, 4, 5]);
  assert.equal(gridView.value.excludedMatches, 3);

  // Changing the search query resets includeExcluded; exact matches in excluded lots prevent false spell-correction (e.g. "drill" -> "grill").
  setView({ search: 'drill' });
  assert.equal(includeExcluded.value, false);
  assert.deepEqual(ids(), []);
  assert.equal(gridView.value.correctedSearch, null);
  assert.equal(gridView.value.excludedMatches, 1);

  // Showing reveals the filtered drill.
  includeExcluded.value = true;
  assert.deepEqual(ids(), [1]);

  // Clearing the search resets includeExcluded.
  setView({ search: '' });
  assert.equal(includeExcluded.value, false);
  assert.equal(gridView.value.excludedMatches, 0);

  // Filtered-only shows all filtered lots directly (no separate hidden exclusion).
  setView({ search: 'saw' });
  openFiltered();
  assert.deepEqual(ids(), [3]);
  assert.equal(gridView.value.excludedMatches, 0);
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
    filteredRuleId: null,
    scrollY: 420,
  };
  const action = nextHistoryAction(prevEntry, {
    view: DEFAULT_VIEW,
    page: 2,
    openId: 61,
    closed: null,
    filteredOnly: false,
    filteredRuleId: null,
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
  filteredRuleId.value = 'r-saw';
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
  assert.equal(filteredRuleId.value, null);
  assert.equal(includeExcluded.value, false);
  assert.equal(closed.value, null);
  assert.equal(highlight.value, null);
  assert.equal(openId.value, null);
  assert.equal(modal.value, null);
  assert.equal(sidebarOpen.value, false);
  assert.equal(page.value, 1);
});

test('filtersModal helpers build counts, filter/sort rules, validate drafts, and scope model suggestions', async () => {
  const {
    buildRuleEntries,
    collectFilterSuggestions,
    countRuleCategories,
    draftError,
    draftFromLot,
    draftToRule,
    EMPTY_DRAFT,
    filterAndSortRules,
    findDuplicateRule,
    matchingLotsForDraft,
  } = await vite.ssrLoadModule('/src/app/logic/filtersModal.ts');

  const openLots = [
    lot(10, 'Samsung S25 Case', {
      brand: 'Samsung',
      model: 'EF-QS938',
      itemType: 'phone case',
      condition: { value: 1, display_name: 'New' },
      location: { id: 1, name: 'Raleigh' },
    }),
    lot(11, 'DeWalt Drill Kit', {
      brand: 'DeWalt',
      model: 'DCD771C2',
      itemType: 'cordless drill',
      condition: { value: 4, display_name: 'As-is' },
      location: { id: 2, name: 'Durham' },
    }),
  ];
  const rules = [
    { id: 'r1', brand: 'Samsung', itemType: 'phone case', createdAt: 10 },
    { id: 'r2', title: '[invalid', createdAt: 20 },
    { id: 'lot:11', lotId: 11, createdAt: 30 },
  ];

  const entries = buildRuleEntries(rules, openLots, []);
  assert.deepEqual(
    entries.map(e => [e.rule.id, e.count, e.valid, e.lot?.id ?? null]),
    [
      ['r1', 1, true, null],
      ['r2', 0, false, null],
      ['lot:11', 1, true, 11],
    ],
  );
  const counts = countRuleCategories(entries);
  assert.equal(counts.multi, 1);
  assert.equal(counts.invalid, 1);
  assert.equal(counts.lotId, 1);

  assert.deepEqual(
    filterAndSortRules(entries, 'dewalt', 'matches', 'all').map(e => e.rule.id),
    ['lot:11'],
  );
  assert.deepEqual(
    filterAndSortRules(entries, '', 'newest', 'all').map(e => e.rule.id),
    ['lot:11', 'r2', 'r1'],
  );

  // Validation and duplicate detection.
  assert.equal(draftError(EMPTY_DRAFT), 'Fill at least one property');
  assert.equal(draftError({ ...EMPTY_DRAFT, description: '[bad' }), 'Invalid description regex');
  assert.equal(draftError({ ...EMPTY_DRAFT, lotId: 'abc' }), 'Lot ID must be a positive integer');
  const dupDraft = { ...EMPTY_DRAFT, brand: 'SAMSUNG', itemType: 'Phone Case' };
  assert.equal(findDuplicateRule(dupDraft, rules)?.id, 'r1');
  assert.equal(findDuplicateRule(dupDraft, rules, 'r1'), null);

  // Lot seeding and scoped model suggestions.
  assert.deepEqual(draftFromLot(openLots[1], []), {
    ...EMPTY_DRAFT,
    brand: 'DeWalt',
    model: 'DCD771C2',
  });
  assert.deepEqual(
    matchingLotsForDraft(draftFromLot(openLots[1], []), openLots, []).map(l => l.id),
    [11],
  );
  const saved = draftToRule({ ...EMPTY_DRAFT, brand: ' DeWalt ', model: ' DCD771C2 ' });
  assert.equal(saved.brand, 'DeWalt');
  assert.equal(saved.model, 'DCD771C2');
  assert.deepEqual(collectFilterSuggestions(openLots, [], undefined, 'Samsung').models, [
    'EF-QS938',
  ]);
  assert.deepEqual(collectFilterSuggestions(openLots, [], undefined, '').models, [
    'DCD771C2',
    'EF-QS938',
  ]);
});

test('category filters match nested custom categories by leaf name, full path, or ancestor regardless of original site category', async () => {
  const { collectFilterSuggestions, EMPTY_DRAFT, matchingLotsForDraft } = await vite.ssrLoadModule(
    '/src/app/logic/filtersModal.ts',
  );
  const customCategories = [
    { id: 'lighting', name: 'Lighting & Fans', parent: 'home-improvement', types: ['lamp'] },
    { id: 'fans', name: 'Ceiling Fans', parent: 'custom:lighting', types: ['ceiling fan'] },
  ];
  const openLots = [
    lot(1, 'Hunter 52" Ceiling Fan', {
      itemType: 'ceiling fan',
      category: { value: 'home-improvement', label: 'Home Improvement' },
    }),
    lot(2, 'Minka-Aire Ceiling Fan', {
      itemType: 'ceiling fan',
      category: { value: 'appliances', label: 'Appliances' },
    }),
    lot(3, 'Table Lamp', {
      itemType: 'lamp',
      category: { value: 'home-improvement', label: 'Home Improvement' },
    }),
    lot(4, 'Toaster Oven', {
      itemType: 'toaster',
      category: { value: 'appliances', label: 'Appliances' },
    }),
  ];
  applySetting(KEYS.customCategories, customCategories);
  lots.value = new Map(openLots.map(l => [l.id, l]));

  // Both ceiling fans match regardless of whether their original site category was Home Improvement or Appliances.
  for (const cat of [
    'Ceiling Fans',
    'Lighting & Fans › Ceiling Fans',
    'Home Improvement › Lighting & Fans › Ceiling Fans',
    'custom:fans',
  ]) {
    assert.deepEqual(
      matchingLotsForDraft({ ...EMPTY_DRAFT, category: cat }, openLots, customCategories).map(
        l => l.id,
      ),
      [1, 2],
      `preview for ${cat}`,
    );
    applySetting(KEYS.filters, [{ id: 'c1', category: cat }]);
    assert.deepEqual(ids(), [3, 4], `gridView for ${cat}`);
  }

  // Filtering an ancestor custom or site category includes its custom subcategories.
  applySetting(KEYS.filters, [{ id: 'c2', category: 'Home Improvement › Lighting & Fans' }]);
  assert.deepEqual(ids(), [4]);
  applySetting(KEYS.filters, [{ id: 'c3', category: 'Home Improvement' }]);
  assert.deepEqual(ids(), [4]);

  // Filtering the overridden site category (Appliances) does NOT match lot 2 once moved to Ceiling Fans.
  applySetting(KEYS.filters, [{ id: 'c4', category: 'Appliances' }]);
  assert.deepEqual(ids(), [1, 2, 3]);

  // Suggestions expose full custom-category paths.
  const suggestions = collectFilterSuggestions(openLots, customCategories);
  assert.ok(suggestions.categories.includes('Home Improvement › Lighting & Fans › Ceiling Fans'));
  assert.ok(suggestions.categories.includes('Home Improvement › Lighting & Fans'));
});

test('resolveInitialRule prefers explicit ruleId, then remembered lastRuleId, then first rule', async () => {
  const { resolveInitialRule } = await vite.ssrLoadModule('/src/app/logic/filtersModal.ts');
  const rules = [
    { id: 'r1', title: 'drill' },
    { id: 'r2', title: 'saw' },
    { id: 'r3', title: 'rake' },
  ];

  assert.equal(resolveInitialRule(rules, { createNew: true, lastRuleId: 'r2' }), null);
  assert.equal(resolveInitialRule(rules, { hasInitialLot: true, lastRuleId: 'r2' }), null);
  assert.equal(resolveInitialRule(rules, { initialRuleId: 'r3', lastRuleId: 'r2' })?.id, 'r3');
  assert.equal(resolveInitialRule(rules, { initialRuleId: 'missing', lastRuleId: 'r2' })?.id, 'r2');
  assert.equal(resolveInitialRule(rules, { lastRuleId: 'r2' })?.id, 'r2');
  assert.equal(resolveInitialRule(rules, { lastRuleId: 'deleted' })?.id, 'r1');
  assert.equal(resolveInitialRule(rules, { lastRuleId: null })?.id, 'r1');
  assert.equal(resolveInitialRule([], { lastRuleId: 'r2' }), null);
});

test('FiltersModal remembers the last open filter across close/reopen, create, delete, and pagination', async t => {
  const { FiltersModal } = await vite.ssrLoadModule('/src/app/ui/FiltersModal.tsx');
  const { getSetting } = await vite.ssrLoadModule('/src/app/server/settings.ts');

  const scrolled = [];
  class FakeNode {
    childNodes = [];
    parentNode = null;
    attrs = new Map();
    listeners = new Map();
    className = '';
    value = '';
    checked = false;
    onclick = null;
    oninput = null;
    onsubmit = null;
    isConnected = true;
    constructor(tag = '') {
      this.tagName = tag.toUpperCase();
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get firstElementChild() {
      return this.childNodes.find(c => c.nodeType !== 3) ?? null;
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
    showModal() {}
    close() {}
    focus() {}
    scrollIntoView(opts) {
      scrolled.push({ text: this.textContent, opts });
    }
    querySelector(sel) {
      if (sel === '[autofocus]') return null;
      if (sel === '.fm-item-row.selected') {
        return (
          findAll(
            this,
            n => n.className.includes('fm-item-row') && n.className.includes('selected'),
          )[0] ?? null
        );
      }
      return null;
    }
  }

  const findAll = (node, pred) => {
    if (!node || node.nodeType === 3) return [];
    return [...(pred(node) ? [node] : []), ...node.childNodes.flatMap(c => findAll(c, pred))];
  };

  const prevDoc = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevDebounce = options.debounceRendering;
  const makeEl = tag => new FakeNode(tag);
  globalThis.HTMLElement = FakeNode;
  globalThis.document = {
    activeElement: null,
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode(data) {
      return { nodeType: 3, data: String(data), parentNode: null };
    },
  };
  options.debounceRendering = fn => fn();
  t.mock.method(globalThis, 'setTimeout', () => 0);

  const root = new FakeNode('div');
  t.after(() => {
    mount(null, root);
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
    options.debounceRendering = prevDebounce;
  });

  const openLotsList = [...lots.peek().values()];
  const baseProps = () => ({
    openLots: openLotsList,
    matchCounts: gridView.value.matchCounts,
    matchedTotal: gridView.value.matchedTotal,
    onClose() {},
  });
  const selectedRowText = () =>
    findAll(root, n => n.className.includes('fm-item-row') && n.className.includes('selected'))[0]
      ?.textContent ?? null;
  const titleInput = () =>
    findAll(root, n => n.tagName === 'INPUT' && n.attrs.get('placeholder')?.includes('batter'))[0];

  // Open modal -> defaults to first rule (r-drill), then clicking r-saw remembers it.
  mount(h(FiltersModal, baseProps()), root);
  assert.match(selectedRowText(), /drill/);
  assert.equal(titleInput().value, 'drill');

  const sawBtn = findAll(
    root,
    n =>
      n.tagName === 'BUTTON' && n.className === 'fm-item-select' && n.textContent.includes('saw'),
  )[0];
  assert.ok(sawBtn);
  sawBtn.listeners.get('click').call(sawBtn, { type: 'click' });
  assert.equal(getSetting(KEYS.lastFilter), 'r-saw');
  assert.equal(titleInput().value, 'saw');

  // Close and reopen -> r-saw is automatically selected.
  mount(null, root);
  mount(h(FiltersModal, baseProps()), root);
  assert.match(selectedRowText(), /saw/);
  assert.equal(titleInput().value, 'saw');

  // Opening with createNew: true and closing without saving keeps r-saw remembered.
  mount(null, root);
  mount(h(FiltersModal, { ...baseProps(), createNew: true }), root);
  assert.equal(selectedRowText(), null);
  assert.equal(titleInput().value, '');
  assert.equal(getSetting(KEYS.lastFilter), 'r-saw');

  // Submitting a new filter remembers the newly added rule.
  const input = titleInput();
  input.value = 'hammer';
  input.listeners.get('input').call(input, { type: 'input', currentTarget: input });
  const form = findAll(root, n => n.tagName === 'FORM')[0];
  form.listeners.get('submit').call(form, { type: 'submit', preventDefault() {} });
  const added = getSetting(KEYS.filters).find(r => r.title === 'hammer');
  assert.ok(added);
  assert.equal(getSetting(KEYS.lastFilter), added.id);

  // Reopening picks the newly added rule; deleting it falls back to r-drill and updates lastFilter.
  mount(null, root);
  mount(h(FiltersModal, baseProps()), root);
  assert.equal(titleInput().value, 'hammer');
  const deleteBtn = findAll(
    root,
    n => n.tagName === 'BUTTON' && n.className.includes('fm-btn-danger'),
  )[0];
  deleteBtn.listeners.get('click').call(deleteBtn, { type: 'click' });
  assert.equal(getSetting(KEYS.lastFilter), 'r-drill');

  // A remembered rule beyond the first 100-item page still renders selected and scrolls into view.
  mount(null, root);
  const manyRules = Array.from({ length: 120 }, (_, i) => ({
    id: `r-${String(i).padStart(3, '0')}`,
    title: `word${String(i).padStart(3, '0')}`,
  }));
  applySetting(KEYS.filters, manyRules);
  applySetting(KEYS.lastFilter, 'r-115');
  scrolled.length = 0;
  mount(h(FiltersModal, baseProps()), root);
  assert.match(selectedRowText(), /word115/);
  assert.ok(scrolled.some(s => s.text.includes('word115') && s.opts?.block === 'nearest'));
});

test('FiltersModal and FiltersWorkspace (page mode) remember the last selected sort option', async t => {
  const { FiltersModal, FiltersWorkspace } = await vite.ssrLoadModule(
    '/src/app/ui/FiltersModal.tsx',
  );
  const { getSetting } = await vite.ssrLoadModule('/src/app/server/settings.ts');

  class FakeNode {
    childNodes = [];
    parentNode = null;
    attrs = new Map();
    listeners = new Map();
    className = '';
    value = '';
    checked = false;
    onclick = null;
    oninput = null;
    onchange = null;
    isConnected = true;
    constructor(tag = '') {
      this.tagName = tag.toUpperCase();
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get firstElementChild() {
      return this.childNodes.find(c => c.nodeType !== 3) ?? null;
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
    showModal() {}
    close() {}
    focus() {}
    scrollIntoView() {}
    querySelector() {
      return null;
    }
  }

  const findAll = (node, pred) => {
    if (!node || node.nodeType === 3) return [];
    return [...(pred(node) ? [node] : []), ...node.childNodes.flatMap(c => findAll(c, pred))];
  };

  const prevDoc = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevDebounce = options.debounceRendering;
  const makeEl = tag => new FakeNode(tag);
  globalThis.HTMLElement = FakeNode;
  globalThis.document = {
    activeElement: null,
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode(data) {
      return { nodeType: 3, data: String(data), parentNode: null };
    },
  };
  options.debounceRendering = fn => fn();
  t.mock.method(globalThis, 'setTimeout', () => 0);

  const root = new FakeNode('div');
  t.after(() => {
    mount(null, root);
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
    options.debounceRendering = prevDebounce;
  });

  const openLotsList = [...lots.peek().values()];
  const baseProps = () => ({
    openLots: openLotsList,
    matchCounts: gridView.value.matchCounts,
    matchedTotal: gridView.value.matchedTotal,
    onClose() {},
  });
  const sortSelect = () =>
    findAll(root, n => n.tagName === 'SELECT' && n.className === 'fm-sort')[0];

  // Defaults to 'matches', changing to 'alpha' persists it.
  mount(h(FiltersModal, baseProps()), root);
  assert.equal(sortSelect().value, 'matches');
  sortSelect().value = 'alpha';
  sortSelect().listeners.get('change').call(sortSelect(), {
    type: 'change',
    currentTarget: sortSelect(),
  });
  assert.equal(getSetting(KEYS.filterSort), 'alpha');

  // Reopening the modal restores 'alpha'.
  mount(null, root);
  mount(h(FiltersModal, baseProps()), root);
  assert.equal(sortSelect().value, 'alpha');

  // Page mode shares the remembered sort and persists changes back.
  mount(null, root);
  mount(h(FiltersWorkspace, { ...baseProps(), mode: 'page' }), root);
  assert.equal(sortSelect().value, 'alpha');
  sortSelect().value = 'newest';
  sortSelect().listeners.get('change').call(sortSelect(), {
    type: 'change',
    currentTarget: sortSelect(),
  });
  assert.equal(getSetting(KEYS.filterSort), 'newest');

  // Invalid stored values fall back to 'matches'.
  mount(null, root);
  applySetting(KEYS.filterSort, 'bogus');
  mount(h(FiltersModal, baseProps()), root);
  assert.equal(sortSelect().value, 'matches');
});

test('FiltersModal auto-saves edits to existing filters without a Save changes button', async t => {
  const { FiltersModal } = await vite.ssrLoadModule('/src/app/ui/FiltersModal.tsx');
  const { getSetting } = await vite.ssrLoadModule('/src/app/server/settings.ts');

  class FakeNode {
    childNodes = [];
    parentNode = null;
    attrs = new Map();
    listeners = new Map();
    className = '';
    value = '';
    checked = false;
    onclick = null;
    oninput = null;
    onchange = null;
    onblur = null;
    onsubmit = null;
    isConnected = true;
    constructor(tag = '') {
      this.tagName = tag.toUpperCase();
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get firstElementChild() {
      return this.childNodes.find(c => c.nodeType !== 3) ?? null;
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
    showModal() {}
    close() {}
    focus() {}
    scrollIntoView() {}
    querySelector() {
      return null;
    }
  }

  const findAll = (node, pred) => {
    if (!node || node.nodeType === 3) return [];
    return [...(pred(node) ? [node] : []), ...node.childNodes.flatMap(c => findAll(c, pred))];
  };

  const pending = [];
  let nextTimer = 1;
  const prevDoc = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevDebounce = options.debounceRendering;
  const makeEl = tag => new FakeNode(tag);
  globalThis.HTMLElement = FakeNode;
  globalThis.document = {
    activeElement: null,
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode(data) {
      return { nodeType: 3, data: String(data), parentNode: null };
    },
  };
  options.debounceRendering = fn => fn();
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

  const root = new FakeNode('div');
  t.after(() => {
    mount(null, root);
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
    options.debounceRendering = prevDebounce;
  });

  let closedCount = 0;
  const openLotsList = [...lots.peek().values()];
  const renderModal = (extra = {}) =>
    mount(
      h(FiltersModal, {
        openLots: openLotsList,
        matchCounts: gridView.value.matchCounts,
        matchedTotal: gridView.value.matchedTotal,
        onClose: () => closedCount++,
        ...extra,
      }),
      root,
    );

  const titleInput = () =>
    findAll(root, n => n.tagName === 'INPUT' && n.attrs.get('placeholder')?.includes('batter'))[0];
  const conditionSelect = () =>
    findAll(root, n => n.tagName === 'SELECT' && n.textContent.includes('Any condition'))[0];
  const buttonTexts = () =>
    findAll(root, n => n.tagName === 'BUTTON').map(b => b.textContent.trim());
  const footerText = () =>
    findAll(root, n => n.className === 'fm-editor-footer')[0]?.textContent ?? '';
  const flushTimers = () => {
    for (const timer of pending.filter(p => !p.cleared)) {
      timer.cleared = true;
      timer.fn();
    }
  };

  renderModal();
  assert.ok(!buttonTexts().includes('Save changes'));
  assert.match(footerText(), /Saves automatically/);

  // Debounced typing saves automatically when the timer fires and preserves trailing spaces in the input.
  const input = titleInput();
  input.value = 'drill|driver ';
  input.listeners.get('input').call(input, { type: 'input', currentTarget: input });
  assert.equal(getSetting(KEYS.filters).find(r => r.id === 'r-drill')?.title, 'drill');
  assert.match(footerText(), /Saving…/);
  flushTimers();
  assert.equal(getSetting(KEYS.filters).find(r => r.id === 'r-drill')?.title, 'drill|driver');
  assert.equal(titleInput().value, 'drill|driver ');
  assert.match(footerText(), /Saved/);

  // Discrete select changes save immediately without waiting for timers.
  const select = conditionSelect();
  select.value = 'New';
  select.listeners.get('change').call(select, { type: 'change', currentTarget: select });
  assert.equal(getSetting(KEYS.filters).find(r => r.id === 'r-drill')?.condition, 'New');

  // Invalid edits do not overwrite the saved rule and offer a Revert button.
  input.value = '[broken';
  input.listeners.get('input').call(input, { type: 'input', currentTarget: input });
  flushTimers();
  assert.equal(getSetting(KEYS.filters).find(r => r.id === 'r-drill')?.title, 'drill|driver');
  assert.ok(buttonTexts().includes('Revert'));
  const revertBtn = findAll(
    root,
    n => n.tagName === 'BUTTON' && n.textContent.trim() === 'Revert',
  )[0];
  revertBtn.listeners.get('click').call(revertBtn, { type: 'click' });
  assert.equal(titleInput().value, 'drill|driver');

  // Duplicate edits do not overwrite the saved rule either.
  select.value = '';
  select.listeners.get('change').call(select, { type: 'change', currentTarget: select });
  input.value = 'saw';
  input.listeners.get('input').call(input, { type: 'input', currentTarget: input });
  flushTimers();
  assert.equal(getSetting(KEYS.filters).find(r => r.id === 'r-drill')?.title, 'drill|driver');
  assert.ok(buttonTexts().includes('Revert'));
  const revertDup = findAll(
    root,
    n => n.tagName === 'BUTTON' && n.textContent.trim() === 'Revert',
  )[0];
  revertDup.listeners.get('click').call(revertDup, { type: 'click' });

  // Switching rules flushes any pending debounced edit immediately.
  input.value = 'cordless';
  input.listeners.get('input').call(input, { type: 'input', currentTarget: input });
  const sawBtn = findAll(
    root,
    n =>
      n.tagName === 'BUTTON' && n.className === 'fm-item-select' && n.textContent.includes('saw'),
  )[0];
  sawBtn.listeners.get('click').call(sawBtn, { type: 'click' });
  assert.equal(getSetting(KEYS.filters).find(r => r.id === 'r-drill')?.title, 'cordless');

  // Closing the modal flushes a pending debounced edit immediately.
  const sawInput = titleInput();
  sawInput.value = 'miter saw';
  sawInput.listeners.get('input').call(sawInput, { type: 'input', currentTarget: sawInput });
  const closeBtn = findAll(
    root,
    n => n.tagName === 'BUTTON' && n.attrs.get('aria-label') === 'Close filters',
  )[0];
  closeBtn.listeners.get('click').call(closeBtn, { type: 'click' });
  assert.equal(closedCount, 1);
  assert.equal(getSetting(KEYS.filters).find(r => r.id === 'r-saw')?.title, 'miter saw');

  // Creating a new filter still requires Add filter (never auto-saves mid-composition).
  mount(null, root);
  renderModal({ createNew: true });
  assert.ok(buttonTexts().includes('Add filter'));
  const newInput = titleInput();
  newInput.value = 'wrench';
  newInput.listeners.get('input').call(newInput, { type: 'input', currentTarget: newInput });
  flushTimers();
  assert.equal(
    getSetting(KEYS.filters).find(r => r.title === 'wrench'),
    undefined,
  );
});

test('filtersPage helpers parse/build /filters URLs and count rule matches', async () => {
  const { countFilterMatches, filtersPageHref, isFiltersPagePath, parseFiltersPageUrl } =
    await vite.ssrLoadModule('/src/app/logic/filtersModal.ts');
  const { buildLotFilterIndex } = await vite.ssrLoadModule('/src/app/logic/rows.ts');

  assert.equal(isFiltersPagePath('/filters'), true);
  assert.equal(isFiltersPagePath('/filters/'), true);
  assert.equal(isFiltersPagePath('/filters/other'), false);

  assert.equal(filtersPageHref(), '/filters');
  assert.equal(filtersPageHref({ ruleId: 'r-saw' }), '/filters?rule=r-saw');
  assert.equal(filtersPageHref({ createNew: true }), '/filters?new=1');
  assert.equal(filtersPageHref({ lotId: 42 }), '/filters?lot=42');

  assert.deepEqual(parseFiltersPageUrl(''), {});
  assert.deepEqual(parseFiltersPageUrl('?rule=r-saw'), { initialRuleId: 'r-saw' });
  assert.deepEqual(parseFiltersPageUrl('?new=1'), { createNew: true });
  assert.deepEqual(parseFiltersPageUrl('?lot=42'), { initialLotId: 42 });
  assert.deepEqual(parseFiltersPageUrl('?lot=abc&rule=r-drill'), { initialRuleId: 'r-drill' });

  const openList = [...lots.peek().values()].filter(l => l.id !== 4);
  const index = buildLotFilterIndex(openList, []);
  const rules = [
    { id: 'r-drill', title: 'drill' },
    { id: 'r-cordless', title: 'cordless' },
    { id: 'r-saw', title: 'saw' },
  ];
  const { matchCounts, matchedTotal } = countFilterMatches(index, rules);
  assert.equal(matchCounts.get('r-drill'), 1);
  assert.equal(matchCounts.get('r-cordless'), 1);
  assert.equal(matchCounts.get('r-saw'), 1);
  assert.equal(matchedTotal, 2); // lot 1 matched by both r-drill and r-cordless is counted once
});

test('FiltersPage renders full-page workspace, syncs URL selection, and links to catalog views', async t => {
  const { FiltersPage } = await vite.ssrLoadModule('/src/app/ui/FiltersPage.tsx');

  class FakeNode {
    childNodes = [];
    parentNode = null;
    attrs = new Map();
    listeners = new Map();
    className = '';
    value = '';
    checked = false;
    onclick = null;
    oninput = null;
    onchange = null;
    onblur = null;
    onsubmit = null;
    isConnected = true;
    constructor(tag = '') {
      this.tagName = tag.toUpperCase();
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get firstElementChild() {
      return this.childNodes.find(c => c.nodeType !== 3) ?? null;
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
    focus() {}
    scrollIntoView() {}
    matches() {
      return false;
    }
    showPopover() {}
    hidePopover() {}
    querySelector() {
      return null;
    }
  }

  const findAll = (node, pred) => {
    if (!node || node.nodeType === 3) return [];
    return [...(pred(node) ? [node] : []), ...node.childNodes.flatMap(c => findAll(c, pred))];
  };

  const prevDoc = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevLocation = globalThis.location;
  const prevHistory = globalThis.history;
  const prevAdd = globalThis.window.addEventListener;
  const prevRemove = globalThis.window.removeEventListener;
  const prevDebounce = options.debounceRendering;
  const replaced = [];
  const makeEl = tag => new FakeNode(tag);
  globalThis.HTMLElement = FakeNode;
  globalThis.window.addEventListener = () => {};
  globalThis.window.removeEventListener = () => {};
  globalThis.document = {
    activeElement: null,
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode(data) {
      return { nodeType: 3, data: String(data), parentNode: null };
    },
  };
  globalThis.location = { pathname: '/filters', search: '?rule=r-saw' };
  globalThis.history = {
    state: null,
    replaceState(_state, _title, url) {
      replaced.push(url);
      const parsed = new URL(url, 'http://localhost');
      globalThis.location = { pathname: parsed.pathname, search: parsed.search };
    },
  };
  options.debounceRendering = fn => fn();

  const root = new FakeNode('div');
  t.after(() => {
    mount(null, root);
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.location = prevLocation;
    globalThis.history = prevHistory;
    globalThis.window.addEventListener = prevAdd;
    globalThis.window.removeEventListener = prevRemove;
    options.debounceRendering = prevDebounce;
  });

  mount(h(FiltersPage, {}), root);

  // Renders full-page shell (no <dialog>) with active Filters nav link.
  assert.equal(findAll(root, n => n.tagName === 'DIALOG').length, 0);
  const navLinks = findAll(root, n => n.tagName === 'A' && n.className.includes('topbar-link'));
  assert.deepEqual(
    navLinks.map(a => [a.textContent.trim(), a.attrs.get('href'), a.attrs.get('aria-current')]),
    [
      ['Open', '/', undefined],
      ['Closed', '/closed', undefined],
      ['Brands', '/brands', undefined],
      ['Filters', '/filters', 'page'],
    ],
  );

  // Respects ?rule=r-saw and renders catalog links for "View in catalog" and matching preview lots.
  const viewLink = findAll(
    root,
    n => n.tagName === 'A' && n.textContent.trim() === 'View in catalog',
  )[0];
  assert.equal(viewLink?.attrs.get('href'), '/?filtered=1&filteredRule=r-saw');
  const lotLink = findAll(root, n => n.tagName === 'A' && n.className === 'fm-lot-title')[0];
  assert.equal(lotLink?.attrs.get('href'), '/?lot=3');
  assert.equal(lotLink?.attrs.get('target'), '_blank');

  // Selecting another rule updates the URL query string via replaceState.
  const drillBtn = findAll(
    root,
    n =>
      n.tagName === 'BUTTON' && n.className === 'fm-item-select' && n.textContent.includes('drill'),
  )[0];
  drillBtn.listeners.get('click').call(drillBtn, { type: 'click' });
  assert.equal(replaced.at(-1), '/filters?rule=r-drill');
});

test('FiltersWorkspace lot seed box includes exact title pill and toggles escaped title regex', async t => {
  const { FiltersWorkspace } = await vite.ssrLoadModule('/src/app/ui/FiltersModal.tsx');
  const { exactTitlePattern } = await vite.ssrLoadModule('/src/app/logic/filtersModal.ts');
  const { compileFilter } = await vite.ssrLoadModule('/src/shared/filters.ts');

  const rawTitle = 'DeWalt 20V Drill (2-Pack) [New] $99.99 + Case';
  const pattern = exactTitlePattern(rawTitle);
  assert.equal(pattern, '^DeWalt 20V Drill \\(2-Pack\\) \\[New\\] \\$99\\.99 \\+ Case$');
  const re = compileFilter(pattern);
  assert.ok(re);
  assert.equal(re.test(rawTitle), true);
  assert.equal(re.test(rawTitle.toUpperCase()), true);
  assert.equal(re.test(`${rawTitle} Extra`), false);
  assert.equal(re.test(`Prefix ${rawTitle}`), false);
  assert.equal(exactTitlePattern('   '), '');

  const seedLot = lot(282287, rawTitle, {
    brand: 'DeWalt',
    model: 'DCD771',
    itemType: 'drill',
  });
  const openList = [seedLot, lot(282288, `${rawTitle} Extra`, { brand: 'DeWalt' })];
  lots.value = new Map(openList.map(l => [l.id, l]));

  class FakeNode {
    constructor(tag) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.childNodes = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.listeners = new Map();
      this.style = {};
      this.className = '';
      this.value = '';
      this.onclick = null;
    }
    get textContent() {
      return this.childNodes.map(c => (c.nodeType === 3 ? c.data : c.textContent)).join('');
    }
    appendChild(c) {
      c.parentNode = this;
      this.childNodes.push(c);
      return c;
    }
    insertBefore(c, ref) {
      c.parentNode = this;
      const idx = ref ? this.childNodes.indexOf(ref) : -1;
      if (idx >= 0) this.childNodes.splice(idx, 0, c);
      else this.childNodes.push(c);
      return c;
    }
    removeChild(c) {
      const idx = this.childNodes.indexOf(c);
      if (idx >= 0) this.childNodes.splice(idx, 1);
      c.parentNode = null;
      return c;
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'class') this.className = String(v);
      if (k === 'value') this.value = String(v);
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
    focus() {}
    scrollIntoView() {}
    showModal() {}
    close() {}
    matches() {
      return false;
    }
    querySelector() {
      return null;
    }
  }

  const findAll = (node, pred) => {
    if (!node || node.nodeType === 3) return [];
    return [...(pred(node) ? [node] : []), ...node.childNodes.flatMap(c => findAll(c, pred))];
  };

  const prevDoc = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevAdd = globalThis.window.addEventListener;
  const prevRemove = globalThis.window.removeEventListener;
  const prevDebounce = options.debounceRendering;
  const makeEl = tag => new FakeNode(tag);
  globalThis.HTMLElement = FakeNode;
  globalThis.window.addEventListener = () => {};
  globalThis.window.removeEventListener = () => {};
  globalThis.document = {
    activeElement: null,
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode(data) {
      return { nodeType: 3, data: String(data), parentNode: null };
    },
  };
  options.debounceRendering = fn => fn();

  const root = new FakeNode('div');
  t.after(() => {
    mount(null, root);
    globalThis.document = prevDoc;
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.window.addEventListener = prevAdd;
    globalThis.window.removeEventListener = prevRemove;
    options.debounceRendering = prevDebounce;
  });

  mount(
    h(FiltersWorkspace, {
      mode: 'modal',
      openLots: openList,
      initialLot: seedLot,
    }),
    root,
  );

  const seedBox = findAll(root, n => n.className === 'fm-seed-box')[0];
  assert.ok(seedBox);
  const titlePill = findAll(
    seedBox,
    n => n.tagName === 'BUTTON' && n.textContent === `title: ${rawTitle}`,
  )[0];
  assert.ok(titlePill);
  assert.equal(titlePill.attrs.get('aria-pressed'), 'false');

  const titleInput = findAll(
    root,
    n => n.tagName === 'INPUT' && n.className.includes('fm-mono-input'),
  )[0];
  assert.equal(titleInput.value, '');

  // Click toggles the exact-title regex on.
  titlePill.listeners.get('click').call(titlePill, { type: 'click' });
  assert.equal(titlePill.attrs.get('aria-pressed'), 'true');
  assert.equal(titleInput.value, pattern);

  // Second click clears it.
  titlePill.listeners.get('click').call(titlePill, { type: 'click' });
  assert.equal(titlePill.attrs.get('aria-pressed'), 'false');
  assert.equal(titleInput.value, '');
});

test('LotModal renders a quick brand filter button next to brand that toggles a pure brand filter', async () => {
  const { LotModal } = await vite.ssrLoadModule('/src/app/ui/LotModal.tsx');
  const { CardBrandModel, BrandModel, BrandModelList } =
    await vite.ssrLoadModule('/src/app/ui/Brands.tsx');
  const { rowOf } = await vite.ssrLoadModule('/src/app/ui/state.ts');
  const { getSetting } = await vite.ssrLoadModule('/src/app/server/settings.ts');
  const { lotBrands, lotModels } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
  const { isPureBrandRule } = await vite.ssrLoadModule('/src/shared/filters.ts');

  const expand = node => {
    if (node == null || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(expand);
    if (node.type === BrandModel || node.type === BrandModelList) {
      return expand(node.type(node.props));
    }
    return [node, ...expand(node.props?.children)];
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
    return tree.type(tree.props);
  };

  const item = lot(20, 'Acme Widget', { brand: 'Acme', model: 'W-1' });
  lots.value = new Map([[20, item]]);
  lotBrands.value = new Map([[20, 'Acme']]);
  lotModels.value = new Map([[20, 'W-1']]);

  // Cards do not show the quick brand filter button.
  const cardNodes = expand(CardBrandModel({ id: 20 }));
  assert.equal(
    cardNodes.some(n => n.type === 'button' && n.props?.class?.includes('brand-filter-btn')),
    false,
  );

  // LotModal renders the quick brand filter button next to the brand.
  let nextCalls = 0;
  let closedCalls = 0;
  const tree1 = renderModal({
    row: rowOf(item),
    onClose: () => closedCalls++,
    onNext: () => nextCalls++,
  });
  const btn1 = expand(tree1).find(
    n => n.type === 'button' && n.props?.class?.includes('brand-filter-btn'),
  );
  assert.ok(btn1);
  assert.equal(btn1.props['aria-label'], 'Filter brand: Acme');
  assert.equal(btn1.props['aria-pressed'], false);

  // Clicking adds a pure brand filter and advances to the next lot.
  btn1.props.onClick();
  const afterAdd = getSetting(KEYS.filters);
  const brandRule = afterAdd.find(r => isPureBrandRule(r) && r.brand === 'Acme');
  assert.ok(brandRule);
  assert.equal(brandRule.id, 'brand:acme');
  assert.equal(nextCalls, 1);
  assert.equal(closedCalls, 0);

  // Re-rendering shows active state; clicking again removes the filter without advancing.
  const tree2 = renderModal({
    row: rowOf(item),
    onClose: () => closedCalls++,
    onNext: () => nextCalls++,
  });
  const btn2 = expand(tree2).find(
    n => n.type === 'button' && n.props?.class?.includes('brand-filter-btn'),
  );
  assert.ok(btn2);
  assert.equal(btn2.props['aria-label'], 'Remove brand filter: Acme');
  assert.equal(btn2.props['aria-pressed'], true);

  btn2.props.onClick();
  assert.equal(
    getSetting(KEYS.filters).some(r => isPureBrandRule(r) && r.brand === 'Acme'),
    false,
  );
  assert.equal(nextCalls, 1);
  assert.equal(closedCalls, 0);
});

test('title token index and compiled filter buckets match full-scan evaluation identically', async () => {
  const {
    compileFilterRule,
    compileFilters,
    createFilterTargetIndex,
    evaluateFilterRules,
    filterRuleMatches,
    firstMatchingFilterRule,
    matchingFilterRules,
    matchingTargetIndices,
  } = await vite.ssrLoadModule('/src/shared/filters.ts');
  const { exactTitlePattern } = await vite.ssrLoadModule('/src/app/logic/filtersModal.ts');

  const rawTargets = [
    {
      id: 101,
      title: 'DeWalt Cordless Drill (20V) #2',
      description: 'Includes battery and charger',
      brand: 'DeWalt',
      model: 'DCD771',
      itemType: 'drill',
      condition: 'New',
      categoryValue: 'tools',
      categoryLabel: 'Tools',
      location: 'Raleigh',
    },
    {
      id: 102,
      title: 'C++ Programming Book & Reference',
      description: 'Hardcover edition',
      brand: 'OReilly',
      model: 'ISBN-1',
      itemType: 'book',
      condition: 'Used',
      categoryValue: 'books',
      categoryLabel: 'Books',
      location: 'Durham',
    },
    {
      id: 103,
      title: 'Makita Circular Saw Kit',
      description: 'Includes battery only',
      brand: 'Makita',
      model: 'XSS02Z',
      itemType: 'saw',
      condition: 'Open Box',
      categoryValue: 'tools',
      categoryLabel: 'Tools',
      location: 'Raleigh',
    },
  ];
  const prepared = rawTargets.map(t => ({
    id: t.id,
    title: t.title,
    description: t.description,
    brand: t.brand.toLowerCase(),
    model: t.model.toLowerCase(),
    itemType: t.itemType.toLowerCase(),
    condition: t.condition.toLowerCase(),
    location: t.location.toLowerCase(),
    categoryKeys: new Set([t.categoryValue, t.categoryLabel.toLowerCase()]),
  }));
  const index = createFilterTargetIndex(prepared);

  const rules = [
    { id: 'w1', title: 'drill' },
    { id: 'w2', title: 'drill|saw' },
    { id: 'p1', title: 'cordless drill' },
    { id: 'p2', title: 'cordless\\s+drill' },
    { id: 'exact', title: exactTitlePattern(rawTargets[0].title) },
    { id: 'punct1', title: '#2' },
    { id: 'punct2', title: 'c\\+\\+' },
    { id: 're', title: 'drill.*20v' },
    { id: 'td', title: 'drill|saw', description: 'charger' },
    { id: 'cat', category: 'Tools' },
    { id: 'bm', brand: 'DeWalt', model: 'DCD771' },
    { id: 'loc', location: 'Durham' },
    { id: 'cond', condition: 'Open Box' },
    { id: 'lot', lotId: 103 },
  ];

  for (const rule of rules) {
    const compiled = compileFilterRule(rule);
    const expected = rawTargets
      .map((t, i) => (filterRuleMatches(compiled, t) ? i : -1))
      .filter(i => i >= 0);
    assert.deepEqual(
      matchingTargetIndices(index, rule),
      expected,
      `matchingTargetIndices mismatch for rule ${rule.id}`,
    );
  }

  // CompiledFilterSet preserves exact rule ordering across all indexed buckets + regexOnly.
  const set = compileFilters(rules);
  for (const target of rawTargets) {
    const expected = rules.filter(r => filterRuleMatches(compileFilterRule(r), target));
    assert.deepEqual(
      matchingFilterRules(set, target).map(r => r.id),
      expected.map(r => r.id),
    );
    assert.equal(firstMatchingFilterRule(set, target)?.id ?? null, expected[0]?.id ?? null);
  }

  // evaluateFilterRules caches by rules array reference.
  const eval1 = evaluateFilterRules(index, rules);
  const eval2 = evaluateFilterRules(index, rules);
  assert.equal(eval1, eval2);
  assert.equal(eval1.matchedTotal, 3);
  assert.deepEqual(
    [...eval1.matchedLotIds].toSorted((a, b) => a - b),
    [101, 102, 103],
  );
});

test('savedSearchStats uses precomputed filterIndex and skips work when no searches exist', async () => {
  const { savedSearchStats } = await vite.ssrLoadModule('/src/app/logic/savedSearches.ts');
  const { buildLotFilterIndex } = await vite.ssrLoadModule('/src/app/logic/rows.ts');

  const openList = [
    lot(1, 'Cordless drill', { itemType: 'drill', firstSeenAt: now - 1000 }),
    lot(2, 'Garden rake', { itemType: 'rake', firstSeenAt: now - 1000 }),
    lot(3, 'Circular saw', { itemType: 'saw', firstSeenAt: now - 1000 }),
  ];
  const rules = [{ id: 'r-drill', title: 'drill' }];
  const filterIndex = buildLotFilterIndex(openList, [], undefined, undefined);
  const ex = {
    filters: rules,
    filterOn: true,
    removeFiltered: true,
    customCategories: [],
    filterIndex,
  };

  // Empty searches returns an empty map immediately.
  assert.equal(savedSearchStats(openList, [], 'Raleigh', ex, now).size, 0);

  const searches = [
    { id: 's1', name: 'All', view: DEFAULT_VIEW, lastViewedAt: now - 5000 },
    {
      id: 's2',
      name: 'Drill',
      view: { ...DEFAULT_VIEW, search: 'drill' },
      lastViewedAt: now - 5000,
    },
  ];
  const statsOn = savedSearchStats(openList, searches, 'Raleigh', ex, now);
  assert.deepEqual(statsOn.get('s1'), { total: 2, fresh: 2 });
  assert.deepEqual(statsOn.get('s2'), { total: 0, fresh: 0 });

  // When filterOn is false, matched lots are counted.
  const statsOff = savedSearchStats(openList, searches, 'Raleigh', { ...ex, filterOn: false }, now);
  assert.deepEqual(statsOff.get('s1'), { total: 3, fresh: 3 });
  assert.deepEqual(statsOff.get('s2'), { total: 1, fresh: 1 });
});

test('itemType supports /pattern/ whole-word regex opt-in alongside exact matching', async () => {
  const {
    addItemTypeFilter,
    compileFilterRule,
    compileFilters,
    createFilterTargetIndex,
    evaluateFilterRules,
    filterRuleMatches,
    hasItemTypeFilter,
    isPureItemTypeRule,
    matchingFilterRules,
    matchingTargetIndices,
    normalizeFilterRule,
    parseItemTypeRegex,
    removeItemTypeFilter,
    ruleError,
    ruleProps,
  } = await vite.ssrLoadModule('/src/shared/filters.ts');
  const { EMPTY_DRAFT, isDraftDirty } = await vite.ssrLoadModule('/src/app/logic/filtersModal.ts');

  assert.equal(parseItemTypeRegex('wheelchair'), null);
  assert.equal(parseItemTypeRegex('/wheelchair/'), 'wheelchair');
  assert.equal(parseItemTypeRegex('//'), '');

  // Normalization preserves regex escapes/case while still normalizing exact item types.
  assert.equal(
    normalizeFilterRule({ id: 'r1', itemType: '  Wheel Chair  ' }).itemType,
    'wheel chair',
  );
  assert.equal(
    normalizeFilterRule({ id: 'r2', itemType: ' /\\S+chair/ ' }).itemType,
    '/\\S+chair/',
  );

  // Validation and ruleProps.
  assert.equal(ruleError({ itemType: '/wheelchair/' }), null);
  assert.equal(ruleError({ itemType: '//' }), 'Invalid item type regex');
  assert.equal(ruleError({ itemType: '/  /' }), 'Invalid item type regex');
  assert.equal(ruleError({ itemType: '/[bad/' }), 'Invalid item type regex');
  assert.deepEqual(ruleProps({ itemType: '/wheelchair/' }), [
    { kind: 'itemType', key: 'type', value: '/wheelchair/', raw: 'wheelchair', mono: true },
  ]);

  // Pure item-type helpers ignore regex rules.
  const regexRule = { id: 'r-wc', itemType: '/wheelchair/' };
  assert.equal(isPureItemTypeRule(regexRule), false);
  assert.equal(isPureItemTypeRule({ id: 'type:wheelchair', itemType: 'wheelchair' }), true);
  assert.equal(hasItemTypeFilter([regexRule], 'wheelchair'), false);
  const added = addItemTypeFilter([regexRule], 'wheelchair', 100);
  assert.equal(added.length, 2);
  assert.deepEqual(removeItemTypeFilter(added, 'wheelchair'), [regexRule]);

  // Direct matching, CompiledFilterSet, and inverted FilterTargetIndex.
  const wcCompiled = compileFilterRule(regexRule);
  assert.equal(filterRuleMatches(wcCompiled, { title: 'A', itemType: 'wheelchair' }), true);
  assert.equal(
    filterRuleMatches(wcCompiled, { title: 'A', itemType: 'transport wheelchair' }),
    true,
  );
  assert.equal(
    filterRuleMatches(wcCompiled, { title: 'A', itemType: 'wheelchair footrest' }),
    true,
  );
  assert.equal(filterRuleMatches(wcCompiled, { title: 'A', itemType: 'wheelchairs' }), false);
  assert.equal(filterRuleMatches(wcCompiled, { title: 'A', itemType: null }), false);

  const brandAndRegex = { id: 'r-br', brand: 'Drive', itemType: '/wheelchair/' };
  const titleAndRegex = { id: 'r-tr', title: 'folding', itemType: '/wheelchair/' };
  const set = compileFilters([regexRule, brandAndRegex, titleAndRegex]);
  assert.deepEqual(
    matchingFilterRules(set, {
      title: 'Folding Seat',
      brand: 'Drive',
      itemType: 'transport wheelchair',
    }).map(r => r.id),
    ['r-wc', 'r-br', 'r-tr'],
  );

  const prepared = [
    {
      id: 1,
      title: 'Folding Transport',
      description: '',
      brand: 'drive',
      model: '',
      itemType: 'transport wheelchair',
      condition: '',
      location: '',
      categoryKeys: new Set(),
    },
    {
      id: 2,
      title: 'Footrest',
      description: '',
      brand: 'invacare',
      model: '',
      itemType: 'wheelchair footrest',
      condition: '',
      location: '',
      categoryKeys: new Set(),
    },
    {
      id: 3,
      title: 'Office Chair',
      description: '',
      brand: 'drive',
      model: '',
      itemType: 'office chair',
      condition: '',
      location: '',
      categoryKeys: new Set(),
    },
  ];
  const index = createFilterTargetIndex(prepared);
  assert.deepEqual(matchingTargetIndices(index, regexRule), [0, 1]);
  assert.deepEqual(matchingTargetIndices(index, brandAndRegex), [0]);
  assert.deepEqual(matchingTargetIndices(index, titleAndRegex), [0]);
  const evaluated = evaluateFilterRules(index, [regexRule]);
  assert.equal(evaluated.matchedTotal, 2);
  assert.deepEqual([...evaluated.matchedLotIds], [1, 2]);

  // isDraftDirty preserves regex escape/case differences.
  assert.equal(
    isDraftDirty(
      { ...EMPTY_DRAFT, itemType: '/\\S+chair/' },
      { id: 'r2', itemType: '/\\s+chair/' },
    ),
    true,
  );
});
