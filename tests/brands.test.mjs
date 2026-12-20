import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { Component, h, options, render } from 'preact';

import { createTestServer } from './vite.mjs';

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const vite = await createTestServer();
after(() => vite.close());
const { indexBrands, brandMatches, mappingChoices, toggleLotSelection } = await vite.ssrLoadModule(
  '/src/app/logic/brandManager.ts',
);

const { lotBrands, lotModels, lotQuantities, lots } = await vite.ssrLoadModule(
  '/src/app/server/catalog.ts',
);
const { onScreen, rowOf } = await vite.ssrLoadModule('/src/app/ui/state.ts');
const { BrandModel, CardBrandModel } = await vite.ssrLoadModule('/src/app/ui/Brands.tsx');
const { LotCard } = await vite.ssrLoadModule('/src/app/ui/LotCard.tsx');
const { LocationText, TimeLeft } = await vite.ssrLoadModule('/src/app/ui/LotInfo.tsx');
const { WatchButton } = await vite.ssrLoadModule('/src/app/ui/WatchButton.tsx');

test('brand review puts unresolved names first, suggests variants and drops resolved aliases', () => {
  const brands = ['Acme', 'Ac-me', 'Halo (Lighting)', 'Halo (Baby)'].map((display, index) => ({
    display,
    id: index + 1,
    name: display.split(' (')[0],
    rating: null,
    notes: null,
  }));
  const sources = ['Acme', 'Ac-me', 'Halo', 'A&amp;B'].map((source, index) => ({
    source,
    open: 1,
    total: 1,
    pinned: 0,
    unresolved: index === 2 ? 1 : 0,
    targets: index < 2 ? [index + 1] : [],
  }));
  const data = { brands, sources, aliases: [], rules: [] };
  const { Review } = indexBrands(data).groups;
  assert.deepEqual(
    Review.map(row => row.source),
    ['Halo', 'Acme', 'Ac-me', 'A&amp;B'],
  );
  assert.deepEqual(
    Review[0].options.map(brand => brand.id),
    [3, 4],
  );
  assert.equal(Review[3].issue, 'Check spelling');
  assert.equal(brandMatches(brands, 'ac me').length, 2);
  data.aliases.push({ source: 'Ac-me', target: 1 });
  assert.deepEqual(
    indexBrands(data).groups.Review.map(row => row.source),
    ['Halo', 'A&amp;B'],
  );
});

test('either direction can be aliased, including 0-lot spellings and incoming aliases', () => {
  const brands = ['Noah & Paw', 'Noah Paw', 'Halo (Baby)'].map((display, index) => ({
    id: index + 1,
    name: display.split(' (')[0],
    display,
  }));
  const sources = ['Noah & Paw', 'NOAH PAW'].map((source, index) => ({
    source,
    total: index ? 5 : 14,
    pinned: index,
    unresolved: 0,
    targets: [index + 1],
  }));
  const data = { brands, sources, aliases: [], rules: [] };
  const choices = (index, selected = brands[index]) => {
    const { rows, byKey } = indexBrands(data);
    return mappingChoices(rows[index], selected, byKey);
  };
  const forward = { source: 'Noah & Paw', target: brands[1], count: 14 };
  const reverse = { source: 'NOAH PAW', target: brands[0], count: 4 };
  assert.deepEqual(choices(0), [forward, reverse]);
  assert.deepEqual(choices(1), [reverse, forward]);
  assert.deepEqual(choices(0, brands[1]), [forward, reverse]);
  // Qualified brand can be targeted, but not aliased away from its qualified display name.
  assert.deepEqual(choices(0, brands[2]), [{ source: 'Noah & Paw', target: brands[2], count: 14 }]);
  data.rules.push({ source: 'NOAH PAW', target: 2 });
  assert.deepEqual(choices(0), [forward]);
  data.rules.pop();
  data.aliases.push({ source: 'NOAH PAW', target: 1 });
  assert.deepEqual(choices(0, brands[1]), []);
  assert.deepEqual(indexBrands(data).byKey.get('noah & paw').incomingAliases, ['NOAH PAW']);
  data.aliases.pop();
  // Even when a spelling has 0 lots, both alias directions remain available.
  sources.pop();
  const zeroReverse = { source: 'Noah Paw', target: brands[0], count: 0 };
  assert.deepEqual(choices(0), [forward, zeroReverse]);
  const { byKey } = indexBrands(data);
  assert.deepEqual(mappingChoices(byKey.get('noah paw'), brands[0], byKey), [zeroReverse, forward]);
});

test('toggleLotSelection handles single clicks and shift-click ranges', () => {
  const ids = [10, 20, 30, 40, 50];
  let selected = toggleLotSelection(new Set(), ids, 20, undefined, false);
  assert.deepEqual([...selected], [20]);
  selected = toggleLotSelection(selected, ids, 40, 20, true);
  assert.deepEqual([...selected], [20, 30, 40]);
  selected = toggleLotSelection(selected, ids, 30, 40, true);
  assert.deepEqual([...selected], [20]);
  selected = toggleLotSelection(selected, ids, 50, 999, true);
  assert.deepEqual([...selected], [20, 50]);
});

const lot = id => ({
  id,
  auction_period: 'test',
  title: `Item ${id}`,
  images: [],
  version: 2,
  category: { value: 'tools', label: 'Tools' },
  condition: { value: 1, display_name: 'New' },
  location: { id: 1, name: 'Raleigh' },
  current_price: 20,
  estimated_retail_price: 0,
  bid_count: 0,
  ends_at: '2030-01-01T00:00:00Z',
});
const settle = () => new Promise(resolve => setImmediate(resolve));
function nodes(node) {
  if (node == null || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  return [node, ...nodes(node.props?.children)];
}
// BrandModel renders a BrandModelList (no hooks) with catalog links; expand it.
const brandModel = props => {
  const list = BrandModel(props);
  return list && list.type(list.props);
};
const identity = id => nodes(CardBrandModel({ id })).find(node => node.type === BrandModel)?.props;
function text(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(text).join('');
  return typeof node === 'object' ? text(node.props?.children) : String(node);
}

function card(row, deferred = false) {
  const vnode = LotCard.call({}, { row, deferred });
  vnode.__c = new Component(vnode.props);
  return () => {
    options.__r(vnode);
    const tree = vnode.type(vnode.props);
    options.diffed(vnode);
    return tree;
  };
}

test('card and popup watchlist controls disappear after bidding, without a stale star', async t => {
  const { me } = await vite.ssrLoadModule('/src/app/server/auth.ts');
  const previous = me.peek();
  t.after(() => {
    me.value = previous;
  });
  me.value = { site: { loggedIn: true } };
  const star = item => {
    const node = nodes(card(rowOf(item))()).find(node => node.type.name === 'WatchStar');
    assert.ok(node);
    return node.type(node.props);
  };

  for (const isWatchlisted of [false, true]) {
    const item = { ...lot(90), is_watchlisted: isWatchlisted, bid_count: 3 };
    assert.equal(star(item).type, 'button', 'other bidders do not hide the control');
    assert.equal(WatchButton({ lot: item }).props['aria-pressed'], isWatchlisted);
    for (const bid of [
      { has_bid: true },
      { your_standing: { is_leading: true, your_max_bid: 30 } },
      { your_standing: { is_leading: false, your_max_bid: 15 } },
    ]) {
      const bidOn = { ...item, ...bid };
      assert.equal(star(bidOn), null);
      assert.equal(WatchButton({ lot: bidOn }), null);
    }
  }
});

test('mounted cards retain independent viewport observers without fetching details on scroll', async t => {
  class Element {
    childNodes = [];
    /** @type {Element | null} */
    parentNode = null;
    attributes = [];
    dataset = {};
    matches() {
      return false;
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
    }
    get isConnected() {
      return this.parentNode != null;
    }
    insertBefore(child, before) {
      child.parentNode?.removeChild(child);
      const index = before ? this.childNodes.indexOf(before) : -1;
      this.childNodes.splice(index < 0 ? this.childNodes.length : index, 0, child);
      child.parentNode = this;
    }
    removeChild(child) {
      this.childNodes.splice(this.childNodes.indexOf(child), 1);
      child.parentNode = null;
    }
    setAttribute(name, value) {
      if (name === 'data-lot') this.dataset.lot = String(value);
    }
    removeAttribute() {}
  }
  const observed = new Set();
  let intersect;
  globalThis.IntersectionObserver = class {
    constructor(callback) {
      intersect = callback;
    }
    observe(element) {
      observed.add(element);
    }
    unobserve(element) {
      observed.delete(element);
    }
  };
  globalThis.document = { createElementNS: () => new Element() };
  const root = new Element();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  lots.value = new Map([20, 21, 22].map(id => [id, lot(id)]));
  onScreen.value = [];
  t.after(() => {
    render(null, root);
    onScreen.value = [];
    delete globalThis.document;
    delete globalThis.IntersectionObserver;
  });
  const cards = [20, 21, 22].map(id => card(rowOf(lots.peek().get(id)), id !== 20));
  assert.equal(cards[1]().props.children, undefined);
  const refs = cards.map(draw => draw().ref);
  assert.equal(new Set(refs).size, 3, 'each card owns its ref cleanup');
  const drawArticles = () =>
    cards.map((draw, index) => {
      const tree = draw();
      assert.equal(tree.ref, refs[index], 'the ref stays stable on rerender');
      return h('article', { key: index, ref: tree.ref, 'data-lot': tree.props['data-lot'] });
    });
  render(drawArticles(), root);
  assert.equal(observed.size, 3, 'mounting later cards must not unobserve earlier ones');
  intersect([...observed].map(target => ({ target, isIntersecting: target.dataset.lot !== '22' })));
  t.mock.timers.tick(150);
  await settle();
  assert.deepEqual(onScreen.peek(), [20, 21]);
  assert.ok(cards[1]().props.children);
  assert.equal(cards[2]().props.children, undefined);
  intersect([
    { target: root.childNodes[0], isIntersecting: false, boundingClientRect: { height: 472 } },
  ]);
  await settle();
  assert.equal(cards[0]().props.children, undefined);
  assert.equal(cards[0]().props.style.height, 472);
  render(drawArticles(), root);
  assert.equal(observed.size, 3);
  render(drawArticles().slice(1), root);
  assert.deepEqual(
    [...observed].map(element => element.dataset.lot),
    ['21', '22'],
  );
  t.mock.timers.tick(150);
  assert.deepEqual(onScreen.peek(), [21], 'unmount only removes its own card');
});

test('brands and known missing brands survive a fresh app module load without detail requests', async t => {
  const fresh = await createTestServer();
  t.after(() => fresh.close());
  const catalog = await fresh.ssrLoadModule('/src/app/server/catalog.ts');
  const brandsUi = await fresh.ssrLoadModule('/src/app/ui/Brands.tsx');
  const source = await fresh.ssrLoadModule('/src/app/server/source.ts');
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    throw new Error('Unexpected detail request');
  });
  const now = Date.now();
  source.applyCatalog({
    now,
    nextPullAt: now + 60_000,
    meta: { fetchedAt: now },
    progress: null,
    error: null,
    seq: 1,
    full: true,
    ids: null,
    lots: [90, 91].map(id => ({
      ...lot(id),
      ends_at: lot(id).ends_at,
      brand: id === 90 ? 'Persisted' : null,
      model: id === 90 ? 'D-90' : null,
    })),
  });
  await settle();
  assert.equal(requests, 0);
  assert.equal(catalog.lotBrands.peek().get(90), 'Persisted');
  assert.equal(catalog.lotBrands.peek().get(91), null);
  assert.equal(catalog.lotModels.peek().get(90), 'D-90');
  assert.equal(catalog.lotModels.peek().get(91), null);
  const savedIdentity = nodes(brandsUi.CardBrandModel({ id: 90 })).find(
    node => node.type === brandsUi.BrandModel,
  );
  assert.deepEqual(savedIdentity.props, { brand: 'Persisted', model: 'D-90' });
  assert.equal(brandsUi.CardBrandModel({ id: 91 }), null);
  source.applyCatalog({
    now,
    nextPullAt: now + 60_000,
    meta: { fetchedAt: now },
    progress: null,
    error: null,
    seq: 2,
    full: false,
    ids: [90, 91],
    lots: [
      {
        ...lot(90),
        version: 1,
        ends_at: lot(90).ends_at,
        brand: 'Updated on another device',
        model: 'D-91',
      },
    ],
  });
  assert.equal(
    catalog.lots.peek().get(90).version,
    2,
    'older catalog prices cannot replace newer live prices',
  );
  assert.equal(
    catalog.lotBrands.peek().get(90),
    'Updated on another device',
    'cached brands still update through deltas',
  );
  assert.equal(catalog.lotBrands.peek().get(91), null, 'unchanged brands survive delta replies');
  assert.equal(
    catalog.lotModels.peek().get(90),
    'D-91',
    'models update even when live prices are newer',
  );
  source.applyCatalog({
    now,
    nextPullAt: now + 60_000,
    meta: { fetchedAt: now },
    progress: null,
    error: null,
    seq: 3,
    full: false,
    ids: [90, 91],
    lots: [
      {
        ...lot(90),
        ends_at: lot(90).ends_at,
        brand: 'Updated on another device',
        model: null,
      },
    ],
  });
  assert.equal(catalog.lotModels.peek().get(90), null, 'removed models disappear from cards');
  assert.equal(requests, 0, 'known missing models do not trigger more requests');
});

test('card and detail rating pills open the brand editor in a new tab', () => {
  const brand = 'B&B + Co';
  lotBrands.value = new Map(lotBrands.peek()).set(81, brand);
  for (const props of [identity(81), { brand, model: 'Pro' }]) {
    const pill = nodes(brandModel(props)).find(node => node.props.class === 'brand-rating');
    assert.equal(pill.type, 'a');
    assert.equal(pill.props.href, '/brands?brand=B%26B+%2B+Co');
    assert.equal(pill.props.target, '_blank');
    assert.equal(pill.props.rel, 'noopener');
  }
});

test('brand reputation uses exact normalized names and distinguishes unknown from generic', async t => {
  const { setBrandRatings } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
  t.after(() => setBrandRatings([]));
  setBrandRatings(
    ['Generic', 'Huanuo', 'Hampton Bay', 'Ryobi', 'DeWalt'].map((name, index) => ({
      name,
      rating: index + 1,
    })),
  );
  const badge = brand =>
    nodes(brandModel({ brand, model: 'Pro' })).find(node => node.props.class === 'brand-rating');
  for (const [brand, score] of [
    ['  dEWaLt ', 5],
    ['Ryobi', 4],
    ['Hampton   Bay', 3],
    ['Huanuo', 2],
    ['Generic', 1],
  ]) {
    assert.equal(badge(brand).props['data-score'], score);
    assert.ok(text(badge(brand)).startsWith(`${score}/5`));
  }
  assert.equal(text(badge('Apple Accessories')), 'N/A · Not rated');
  setBrandRatings([{ name: '  RYOBI ', rating: 2 }]);
  assert.equal(text(badge('Ryobi')), '2/5 · Marketplace white-label');
  assert.equal(text(badge('DeWalt')), 'N/A · Not rated');
  for (const brand of [null, 'NA', 'N/A', 'Unknown', 'Mixed']) {
    assert.equal(badge(brand), undefined);
  }
});

test('brand and model names link to the catalog and a separate Google icon retains web search', () => {
  lotBrands.value = new Map(lotBrands.peek()).set(80, null);
  lotModels.value = new Map(lotModels.peek()).set(80, 'D/80 & XL');
  assert.deepEqual(identity(80), { brand: null, model: 'D/80 & XL' });
  for (const [brand, model, query] of [
    [null, 'D/80 & XL', 'D/80 & XL'],
    ['Acme', null, 'Acme'],
    ['Acme', 'D-80', 'Acme D-80'],
  ]) {
    const tree = brandModel({ brand, model });
    const links = nodes(tree).filter(node => node.type === 'a');
    const link = links.find(node => node.props.children?.props?.name === 'google');
    assert.equal(link.props.target, '_blank');
    assert.equal(link.props.href, `https://www.google.com/search?q=${encodeURIComponent(query)}`);
    assert.equal(text(link).trim(), '');
    assert.equal(link.props['aria-label'], `Search Google for “${query}”`);
    assert.equal(link.props.rel, 'noopener');
    assert.equal(link.props.children.props.name, 'google');
    const catalog = links.filter(node => !node.props.target);
    assert.deepEqual(catalog.map(text), [brand, model].filter(Boolean));
    assert.deepEqual(
      catalog.map(node => new URLSearchParams(node.props.href.slice(1)).get('search')),
      [
        brand && `brand:"${brand}"`,
        model && [brand && `brand:"${brand}"`, `model:"${model}"`].filter(Boolean).join(' '),
      ].filter(Boolean),
    );
    assert.deepEqual(
      nodes(tree)
        .filter(node => node.type === 'dt')
        .map(text),
      [brand && 'Brand', model && 'Model'].filter(Boolean),
    );
  }
  assert.equal(BrandModel({ brand: null, model: null }), null);
});

test('brand/model navigation clears filters and the popup, with quoted field-specific searches', async t => {
  const { DEFAULT_VIEW } = await vite.ssrLoadModule('/src/app/logic/viewState.ts');
  const { makeMatcher } = await vite.ssrLoadModule('/src/app/logic/predicates.ts');
  const { navFromUrl } = await vite.ssrLoadModule('/src/app/ui/history.ts');
  const { setView, storedView, searchDraft, openId, closed, filteredOnly, page, sidebarOpen } =
    await vite.ssrLoadModule('/src/app/ui/state.ts');
  const previousWindow = globalThis.window;
  let scrolls = 0;
  globalThis.window = {
    scrollTo: () => {
      scrolls++;
    },
  };
  t.after(() => {
    globalThis.window = previousWindow;
  });
  const brand = 'Black & "Decker" \\ Tools';
  const model = 'D\\80 "XL" kit';
  for (const label of [brand, model]) {
    setView({
      ...DEFAULT_VIEW,
      search: 'unrelated',
      searchRegex: true,
      categories: ['garden'],
      priceMax: 1,
      mine: 'watch',
      newSince: Date.now(),
      sort: 'total-desc',
    });
    openId.value = 90;
    closed.value = 'won';
    filteredOnly.value = true;
    sidebarOpen.value = true;
    page.value = 3;
    const link = nodes(brandModel({ brand, model })).find(
      node => node.type === 'a' && text(node) === label,
    );
    const nav = navFromUrl(link.props.href);
    const before = storedView.value;
    link.props.onClick({ button: 0, ctrlKey: true });
    assert.equal(storedView.value, before, 'modified clicks use the catalog URL in a new tab');
    let prevented = false;
    link.props.onClick({
      button: 0,
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.deepEqual(storedView.value, {
      ...DEFAULT_VIEW,
      sort: 'total-desc',
      search: nav.view.search,
    });
    assert.deepEqual(storedView.value, nav.view, 'normal clicks and new-tab URLs agree');
    assert.equal(searchDraft.value, nav.view.search);
    assert.equal(openId.value, null);
    assert.equal(closed.value, null);
    assert.equal(filteredOnly.value, false);
    assert.equal(sidebarOpen.value, false);
    assert.equal(page.value, 1);
    const matches = makeMatcher(storedView.value, Date.now());
    assert.equal(matches(rowOf({ ...lot(90), brand, model })), true);
    assert.equal(matches(rowOf({ ...lot(91), brand, model: 'Different model' })), label === brand);
    assert.equal(matches(rowOf({ ...lot(92), brand: 'Other brand', model })), false);
  }
  assert.equal(scrolls, 2);
});

test('cards and popup headings drop complete and truncated quantity suffixes', async () => {
  const { LotTitle } = await vite.ssrLoadModule('/src/app/ui/LotDialog.tsx');
  for (const [raw, expected] of [
    ['Clamps (Qty', 'Clamps'],
    ['Clamps (QTY  ', 'Clamps'],
    ['Clamps (Qty 2)', 'Clamps'],
    ['Clamps (Qty 2', 'Clamps'],
    ['Clamps (QTY12) ', 'Clamps'],
    ['Clamps (3-Pack) (Qty 2)', 'Clamps (3-Pack)'],
    ['Clamps (Qty 2) red', 'Clamps (Qty 2) red'],
  ]) {
    const item = { ...lot(88), title: raw };
    const link = nodes(card(rowOf(item))()).find(node => node.props?.class === 'card-title');
    assert.equal(link.props.title, expected);
    assert.equal(link.props.children.props.text, expected);
    assert.equal(text(LotTitle({ title: raw })), expected);
    assert.equal(item.title, raw);
  }
});

test('cards show condition, location, lot number, pricing, retail comparison and time compactly', () => {
  const item = {
    ...lot(82),
    lot_number: 'A-82',
    condition: { value: 1, display_name: 'Like New' },
    location: { id: 1, name: 'Raleigh' },
    estimated_retail_price: 100,
    bid_count: 3,
  };
  const tree = card(rowOf(item))();
  const all = nodes(tree);
  const byClass = name => all.find(node => node.props?.class === name);
  assert.equal(text(byClass('card-condition')), 'Like New');
  const location = nodes(byClass('card-location')).find(node => node.type === LocationText);
  assert.equal(text(LocationText(location.props)), 'Raleigh');
  assert.equal(byClass('price').props.title, 'Current bid');
  const total = byClass('card-total');
  assert.match(text(total.type(total.props)), /total$/);
  const retail = byClass('card-retail');
  assert.match(text(retail), /^Retail \$107\.25/);
  assert.equal(retail.props.title, '$100.00 + 7.25% sales tax');
  assert.equal(text(byClass('card-retail-pct')).trim(), '(24%)');
  assert.match(text(byClass('card-sub')), /3 bids/);
  assert.ok(nodes(byClass('card-sub')).some(node => node.type === TimeLeft));
  const sparse = card(rowOf(lot(83)))();
  assert.match(text(sparse), /No retail estimate/);
});

function shallow(vnode) {
  vnode.__c = new Component(vnode.props);
  options.__r(vnode);
  const tree = vnode.type(vnode.props);
  options.diffed(vnode);
  options.unmount?.(vnode);
  return tree;
}

test('past sales appear below bidding in the popup, not on the card', async () => {
  const { LotModal } = await vite.ssrLoadModule('/src/app/ui/LotModal.tsx');
  const { PastCloses } = await vite.ssrLoadModule('/src/app/ui/PastCloses.tsx');
  const recent = [30, 50].map(price => ({ id: price, price, sold: true, condition: 'New' }));
  const row = rowOf({ ...lot(87), pastCloses: { n: 2, recent } });
  assert.ok(!nodes(card(row)()).some(node => node.type?.name === 'PastCloses'));
  const modal = LotModal({ row, onClose() {} });
  const all = nodes(shallow(modal.props.children));
  const history = all.find(node => node.type === PastCloses);
  const bidding = all.find(node => node.props?.class === 'auction-summary');
  assert.ok(bidding && history && all.indexOf(bidding) < all.indexOf(history));
  const summary = shallow(history);
  assert.match(text(summary), /Sold before for \$40/);
  assert.match(text(summary), /Median of 2.*New.*50% of usual/);
  assert.equal(nodes(summary).find(node => node.type === 'button').props['aria-expanded'], false);
});

test('cards show a quantity pill only for multi-unit lots and detail modal always shows quantity when known', async t => {
  const { LotModal } = await vite.ssrLoadModule('/src/app/ui/LotModal.tsx');
  const previous = lotQuantities.peek();
  t.after(() => {
    lotQuantities.value = previous;
  });

  const cardQty = item => {
    const node = nodes(card(rowOf(item))()).find(n => n.type?.name === 'CardQuantity');
    assert.ok(node);
    return node.type(node.props);
  };

  lotQuantities.value = new Map([
    [84, 6],
    [85, 1],
    [86, null],
  ]);

  const multi = cardQty(lot(84));
  assert.equal(multi.props.class, 'pill pill-qty');
  assert.equal(text(multi), 'Qty 6');
  assert.equal(cardQty(lot(85)), null, 'single-unit lots omit the card pill');
  assert.equal(cardQty(lot(86)), null, 'unknown quantities omit the card pill');

  const modalQuantity = item => {
    const modal = LotModal({ row: rowOf(item), onClose: () => {} });
    const shell = shallow(modal.props.children);
    const tree = shell.type(shell.props);
    const bar = nodes(tree).find(node => node.props?.class === 'modal-bar');
    const title = nodes(bar).find(node => node.props?.id === 'lot-title');
    const actions = nodes(bar).find(node => node.props?.class === 'modal-bar-actions');
    assert.ok(actions && nodes(bar).indexOf(title) < nodes(bar).indexOf(actions));
    const heading = title.type(title.props);
    assert.equal(heading.type, 'h2');
    assert.ok(text(heading).endsWith(item.title));
    return nodes(heading).find(node => node.props?.class?.startsWith('lot-quantity'));
  };

  const bundle = modalQuantity(lot(84));
  assert.equal(text(bundle), 'Qty 6');
  assert.equal(bundle.props.class, 'lot-quantity multi');
  const single = modalQuantity(lot(85));
  assert.equal(text(single), 'Qty 1');
  assert.equal(single.props.class, 'lot-quantity');
  assert.equal(modalQuantity(lot(86)), undefined);
});
