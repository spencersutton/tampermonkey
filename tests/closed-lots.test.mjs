import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { rawDetail } from './raw-lot.mjs';
import { createTestServer } from './vite.mjs';

const vite = await createTestServer();
after(() => vite.close());
const { fetchClosed } = await vite.ssrLoadModule('/src/app/server/api.ts');
const { loadDetail, lots: catalogLots } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
const { openHandler } = await vite.ssrLoadModule('/src/app/ui/dom.ts');
const { makeRow } = await vite.ssrLoadModule('/src/app/logic/rows.ts');
const { computeView } = await vite.ssrLoadModule('/src/app/logic/view.ts');
const { DEFAULT_VIEW, normalizeView, SORTS } = await vite.ssrLoadModule(
  '/src/app/logic/viewState.ts',
);
const { navFromUrl } = await vite.ssrLoadModule('/src/app/logic/history.ts');
const {
  totalCost,
  totalCostWithTax,
  retailWithTax,
  costBreakdown,
  retailBreakdown,
  withTaxNote,
  maxBidForTotal,
} = await vite.ssrLoadModule('/src/shared/cost.ts');
const { CostLine } = await vite.ssrLoadModule('/src/app/ui/CostLine.tsx');

test('closed lots are deduplicated and reported as pages arrive', async t => {
  const first = {
    lot_id: 1,
    auction_period: 'a',
    title: 'Drill',
    lot_number: '10',
    location_name: 'Raleigh',
    final_price: 25,
    hero_image: null,
  };
  const second = { ...first, lot_id: 2, lot_number: '11', final_price: 30 };
  const pages = [
    { count: 2, results: [first] },
    { count: 2, results: [first, second] },
  ];
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url);
    return new Response(JSON.stringify(pages[urls.length - 1]), { status: 200 });
  });
  const updates = [];
  const lots = await fetchClosed('won', (items, count) => updates.push({ items, count }));
  assert.deepEqual(urls, [
    '/backend/v1/auctions/control-panel/closed/won/?page=1&per_page=100',
    '/backend/v1/auctions/control-panel/closed/won/?page=2&per_page=100',
  ]);
  assert.deepEqual(lots, [first, second]);
  assert.deepEqual(updates, [
    { items: [lots[0]], count: 2 },
    { items: lots, count: 2 },
  ]);
});

test('lot links open in-app only for unhandled, unmodified primary clicks', () => {
  let opened = 0;
  const handle = openHandler(() => opened++);
  for (const change of [
    { button: 1 },
    { metaKey: true },
    { ctrlKey: true },
    { shiftKey: true },
    { altKey: true },
    { defaultPrevented: true },
  ]) {
    let prevented = false;
    handle({
      button: 0,
      ...change,
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, false);
  }
  assert.equal(opened, 0);
  let prevented = false;
  handle({
    button: 0,
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(opened, 1);
});

test('estimated costs exclude tax and show tax-inclusive totals in tooltips', () => {
  assert.equal(totalCost(100), 116);
  assert.equal(totalCost(100, 8), 124);
  assert.equal(totalCost(100, 0, 2), 117);
  assert.equal(totalCostWithTax(100), 124.41);
  assert.equal(totalCostWithTax(100, 8), 132.99);
  assert.equal(totalCostWithTax(100, 0, 2), 125.48);
  assert.equal(retailWithTax(100), 107.25);
  assert.match(costBreakdown(100, 8), /\$8\.00 transfer/);
  assert.match(costBreakdown(100, 8), /\$132\.99 with 7\.25% sales tax/);
  assert.match(costBreakdown(100, 0, 2), /\$2\.00 lot fee/);
  assert.match(costBreakdown(100, 0, 2), /\$125\.48 with 7\.25% sales tax/);
  assert.doesNotMatch(costBreakdown(100), /transfer/);
  assert.equal(retailBreakdown(100), '$107.25 with 7.25% sales tax');
  assert.equal(withTaxNote(124.41), '$124.41 with 7.25% sales tax');

  const node = CostLine({ price: 100, transferFee: 8, lotFee: 1 });
  assert.equal(node.props.title, costBreakdown(100, 8, 1));
  assert.equal(node.props.children.join(''), '≈ $124.00');
});

test('premium and tax are each rounded to the cent like an invoice', () => {
  // 13 + 1.95 premium + 1 = 15.95; tax 1.156375 -> 1.16 (unrounded total would be 17.106375).
  assert.equal(totalCost(13), 15.95);
  assert.equal(totalCostWithTax(13), 17.11);
  // 7 + 1.05 + 1 = 9.05; tax 0.656125 -> 0.66.
  assert.equal(totalCost(7), 9.05);
  assert.equal(totalCostWithTax(7), 9.71);
  // 0.15 × 3 = 0.45 exactly, despite floating point.
  assert.equal(totalCost(3), 4.45);
});

test('maxBidForTotal finds the largest whole-dollar bid within a pre-tax target total', () => {
  assert.equal(maxBidForTotal(116), 100);
  assert.equal(maxBidForTotal(115.99), 99);
  assert.equal(maxBidForTotal(124, 8), 100);
  assert.equal(maxBidForTotal(117, 0, 2), 100);
  assert.equal(maxBidForTotal(2), 0);
  assert.equal(maxBidForTotal(0), 0);
  assert.equal(maxBidForTotal(Number.NaN), 0);
  for (let target = 2.15; target < 600; target += 0.37) {
    for (const transfer of [0, 5]) {
      const bid = maxBidForTotal(target, transfer);
      assert.ok(totalCost(bid, transfer) <= target || bid === 0, `${target}: ${bid} fits`);
      assert.ok(totalCost(bid + 1, transfer) > target, `${target}: ${bid + 1} doesn't fit`);
    }
  }
});

test('best deal (% of retail) includes buyers premium, lot fee, and applicable transfer fee', () => {
  const ex = {
    words: [],
    filterOn: false,
    removeFiltered: false,
    hidden: {},
    showHidden: false,
    customCategories: [],
  };
  const local = makeRow(
    rawDetail({
      id: 1,
      current_price: 20,
      estimated_retail_price: 100,
      location: { id: 1, name: 'Raleigh' },
      is_transferable: true,
      transfer_fee: 8,
    }),
    'Raleigh',
    ex,
  );
  const transfer = makeRow(
    rawDetail({
      id: 2,
      current_price: 18,
      estimated_retail_price: 100,
      location: { id: 2, name: 'Durham' },
      is_transferable: true,
      transfer_fee: 8,
    }),
    'Raleigh',
    ex,
  );
  const pickupOnly = makeRow(
    rawDetail({
      id: 3,
      current_price: 20,
      estimated_retail_price: 100,
      location: { id: 2, name: 'Durham' },
      is_transferable: false,
      transfer_fee: 8,
    }),
    'Raleigh',
    ex,
  );
  // Local: (20 * 1.15 + 1) / 100 = 0.24
  assert.equal(local.retailPct, 0.24);
  // Transfer: (18 * 1.15 + 1 + 8) / 100 = 0.297 -> 0.30 (worse deal than local despite lower bid)
  assert.equal(transfer.retailPct, 0.3);
  // Pickup-only elsewhere: transfer fee doesn't apply -> (20 * 1.15 + 1) / 100 = 0.24
  assert.equal(pickupOnly.retailPct, 0.24);
  assert.ok(SORTS['retail-pct-asc'].compare(local, transfer) < 0);
});

test('best deal ($ off retail) sorts by absolute pre-tax savings below retail', () => {
  const now = Date.parse('2026-06-01T12:00:00Z');
  const ex = {
    filters: [],
    filterOn: false,
    removeFiltered: false,
    customCategories: [],
  };
  const makeLot = (id, overrides) =>
    rawDetail({
      id,
      ends_at: new Date(now + id * 60_000).toISOString(),
      location: { id: 1, name: 'Raleigh' },
      is_transferable: true,
      transfer_fee: 8,
      ...overrides,
    });

  // High-dollar savings ($500 retail, $200 bid -> $269 off) beats low-% small item ($50 retail, $5 bid -> $43.25 off).
  const bigSavings = makeLot(1, { current_price: 200, estimated_retail_price: 500 });
  const lowPctSmall = makeLot(2, { current_price: 5, estimated_retail_price: 50 });
  // Transfer fee reduces dollar savings on an otherwise cheaper bid ($18 + $8 transfer > $20 local).
  const local = makeLot(3, { current_price: 20, estimated_retail_price: 100 });
  const transfer = makeLot(4, {
    current_price: 18,
    estimated_retail_price: 100,
    location: { id: 2, name: 'Durham' },
  });
  // Over-retail lot has negative savings, still ranked ahead of lots with no retail estimate.
  const overRetail = makeLot(5, { current_price: 120, estimated_retail_price: 100 });
  const noRetailLater = makeLot(6, {
    current_price: 10,
    estimated_retail_price: 0,
    ends_at: new Date(now + 20 * 60_000).toISOString(),
  });
  const noRetailSooner = makeLot(7, {
    current_price: 10,
    estimated_retail_price: 0,
    ends_at: new Date(now + 10 * 60_000).toISOString(),
  });

  const bigRow = makeRow(bigSavings, 'Raleigh', ex);
  assert.equal(bigRow.retailSavings, Math.round((500 - totalCost(200)) * 100) / 100);
  const transferRow = makeRow(transfer, 'Raleigh', ex);
  assert.equal(transferRow.retailSavings, Math.round((100 - totalCost(18, 8)) * 100) / 100);
  const overRow = makeRow(overRetail, 'Raleigh', ex);
  assert.ok(overRow.retailSavings < 0);
  assert.equal(makeRow(noRetailSooner, 'Raleigh', ex).retailSavings, null);

  const { rows } = computeView(
    [noRetailLater, overRetail, transfer, lowPctSmall, noRetailSooner, local, bigSavings],
    { ...DEFAULT_VIEW, sort: 'retail-savings-desc' },
    'Raleigh',
    ex,
    now,
  );
  assert.deepEqual(
    rows.map(r => r.lot.id),
    [1, 3, 4, 2, 5, 7, 6],
  );
  assert.equal(normalizeView({ sort: 'retail-savings-desc' }).sort, 'retail-savings-desc');
  assert.equal(navFromUrl('?sort=retail-savings-desc').view.sort, 'retail-savings-desc');
});

test('a fetched closed lot detail can be used as a row and reused by the modal', async t => {
  const raw = rawDetail({
    id: 4321,
    auction_period: 'a',
    current_price: 25,
    estimated_retail_price: 50,
    ends_at: '2025-01-01T00:00:00Z',
    status: 'closed',
    bid_count: 2,
    has_bid: true,
    description: 'Details',
    lot_fee: 1,
  });
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return new Response(JSON.stringify(raw), { status: 200 });
  });
  const detail = await loadDetail({ id: raw.id, auction_period: raw.auction_period });
  const row = makeRow(detail, 'Raleigh', {
    words: [],
    filterOn: false,
    removeFiltered: false,
    hidden: {},
    showHidden: false,
    customCategories: [],
  });
  assert.equal(row.lot, detail);
  assert.equal(row.lot.description, 'Details');
  assert.equal(row.transferFee, 0);
  assert.equal(row.retailPct, 0.6);
  assert.equal(await loadDetail(row.lot), detail);
  assert.equal(requests, 1);
  assert.equal(detail.lot_fee, 1);

  const {
    description,
    brand: _brand,
    model: _model,
    lot_fee: _lotFee,
    bid_history: _bidHistory,
    similar: _similar,
    ...base
  } = detail;
  raw.id++;
  catalogLots.value = new Map([[raw.id, { ...base, id: raw.id, version: 0 }]]);
  const updatedDetail = await loadDetail({ id: raw.id, auction_period: raw.auction_period });
  assert.equal(updatedDetail.description, description);
  const updated = catalogLots.peek().get(raw.id);
  assert.equal(updated.version, 1);
  for (const field of ['description', 'brand', 'model', 'bid_history', 'similar', 'lot_fee']) {
    assert.equal(field in updated, false);
  }
  assert.equal(requests, 2);
});

test('sortBy compares numbers numerically and relistedRowsFor sorts fractional totals accurately', async () => {
  assert.deepEqual(
    [12.2, 12.15, -2, -10, 1.5, 1.25].sortBy(n => n),
    [-10, -2, 1.25, 1.5, 12.15, 12.2],
  );
  const { relistedRowsFor } = await vite.ssrLoadModule('/src/app/logic/closed.ts');
  const now = Date.now();
  const future = new Date(now + 60_000).toISOString();
  const make = (id, price) =>
    rawDetail({
      id,
      current_price: price,
      ends_at: future,
      location: { id: 1, name: 'Raleigh' },
      is_transferable: false,
      transfer_fee: 0,
    });
  // Bids whose totals share the same integer part: 19 (≈ $24.51) vs 19.2 (≈ $24.75).
  const lots = new Map([
    [1, make(1, 19.2)],
    [2, make(2, 19)],
  ]);
  const ex = {
    words: [],
    filterOn: false,
    removeFiltered: false,
    hidden: {},
    showHidden: false,
    customCategories: [],
  };
  const relisted = relistedRowsFor(
    [{ lot_id: 99, auction_period: 'a', relisted: [1, 2] }],
    lots,
    now,
    'Raleigh',
    ex,
  );
  assert.deepEqual(
    relisted.get('a:99').map(r => r.lot.id),
    [2, 1],
  );
});

test('aborted loadClosedSection is not cached as fresh and auth changes clear the cache', async t => {
  const { loadClosedSection, getCachedClosed } = await vite.ssrLoadModule(
    '/src/app/server/closed.ts',
  );
  const { me } = await vite.ssrLoadModule('/src/app/server/auth.ts');
  me.value = { version: '1', site: { loggedIn: true } };

  const first = {
    lot_id: 1,
    auction_period: 'a',
    title: 'Drill',
    lot_number: '1',
    location_name: 'Raleigh',
    final_price: 10,
    hero_image: null,
  };
  const second = { ...first, lot_id: 2, lot_number: '2' };
  let releasePage2;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    calls++;
    if (url.includes('?page=1&')) {
      return Response.json({ count: 2, results: [first] });
    }
    await new Promise(r => (releasePage2 = r));
    return Response.json({ count: 2, results: [second] });
  });

  const updates = [];
  const abort = loadClosedSection('won', true, d => updates.push(d));
  while (!releasePage2) {
    await new Promise(setImmediate);
  }
  assert.equal(getCachedClosed('won')?.done, false);
  abort();
  const firstRelease = releasePage2;
  releasePage2 = null;
  firstRelease();
  await new Promise(setImmediate);

  // Returning within FRESH must refetch because the prior run did not finish.
  const doneUpdates = [];
  loadClosedSection('won', true, d => doneUpdates.push(d));
  while (!doneUpdates.some(d => d.done)) {
    if (releasePage2) {
      const r = releasePage2;
      releasePage2 = null;
      r();
    }
    await new Promise(setImmediate);
  }
  assert.equal(calls, 4);
  assert.equal(getCachedClosed('won')?.done, true);
  assert.equal(getCachedClosed('won')?.lots.length, 2);

  // Auth flip clears cached closed lots.
  me.value = { version: '1', site: { loggedIn: false } };
  await new Promise(setImmediate);
  assert.equal(getCachedClosed('won'), null);
});

test('aborting one loadDetail caller does not abort a concurrent caller sharing the fetch', async t => {
  const raw = rawDetail({ id: 9876, auction_period: 'p1', title: 'Shared lot' });
  let release;
  t.mock.method(globalThis, 'fetch', async () => {
    await new Promise(r => (release = r));
    return Response.json(raw);
  });
  const ac = new AbortController();
  const p1 = loadDetail({ id: 9876, auction_period: 'p1' }, ac.signal);
  const p2 = loadDetail({ id: 9876, auction_period: 'p1' });
  ac.abort();
  await assert.rejects(p1, { name: 'AbortError' });
  release();
  assert.equal((await p2).id, 9876);
});

test('maxBidForTotal inverts totalCost accurately and past-price helpers & quick filters work', async () => {
  const { maxBidForTotal } = await vite.ssrLoadModule('/src/shared/cost.ts');
  const { pastConditionSummary, pastPrice } = await vite.ssrLoadModule('/src/app/logic/catalog.ts');
  const { closingSoonLots } = await vite.ssrLoadModule('/src/app/logic/bid.ts');
  const { groupPendingPickups, isPendingPickup, pickupStatusLabel } = await vite.ssrLoadModule(
    '/src/app/logic/closed.ts',
  );
  const { activeFilterCount, DEFAULT_VIEW, normalizeView } = await vite.ssrLoadModule(
    '/src/app/logic/viewState.ts',
  );
  const { computeFacets } = await vite.ssrLoadModule('/src/app/logic/facets.ts');
  const { computeView } = await vite.ssrLoadModule('/src/app/logic/view.ts');
  const { chipsFor } = await vite.ssrLoadModule('/src/app/logic/refinements.ts');
  const { navFromUrl, navToUrl } = await vite.ssrLoadModule('/src/app/logic/history.ts');
  const { compileFilterRule, filterRuleMatches } =
    await vite.ssrLoadModule('/src/shared/filters.ts');

  const bid50 = maxBidForTotal(50, 0);
  assert.ok(totalCost(bid50, 0) <= 50);
  assert.ok(totalCost(bid50 + 1, 0) > 50);
  const bid50Transfer = maxBidForTotal(50, 5);
  assert.ok(bid50Transfer < bid50);
  assert.ok(totalCost(bid50Transfer, 5) <= 50);
  assert.equal(maxBidForTotal(0), 0);

  const now = Date.now();
  const future = new Date(now + 10 * 60_000).toISOString();
  const later = new Date(now + 90 * 60_000).toISOString();
  const lotA = rawDetail({
    id: 10,
    title: 'Alpha Drill',
    current_price: 10,
    estimated_retail_price: 100,
    bid_count: 0,
    ends_at: future,
    is_watchlisted: true,
    has_bid: false,
    condition: { value: 1, display_name: 'New' },
    quantity: 3,
    pastCloses: {
      n: 3,
      recent: [
        { id: 1, price: 20, endsAt: 1, condition: 'New', sold: true, final: true },
        { id: 2, price: 40, endsAt: 2, condition: 'New', sold: true, final: true },
        { id: 3, price: 15, endsAt: 3, condition: 'Used', sold: true, final: true },
      ],
    },
  });
  const lotB = rawDetail({
    id: 11,
    title: 'Beta Saw',
    current_price: 50,
    estimated_retail_price: 100,
    bid_count: 4,
    ends_at: later,
    is_watchlisted: false,
    has_bid: true,
    condition: { value: 1, display_name: 'New' },
    quantity: 1,
  });

  assert.deepEqual(pastPrice(lotA), {
    median: 30,
    min: 20,
    max: 40,
    count: 2,
    sameCondition: true,
  });
  assert.deepEqual(
    pastConditionSummary(lotA.pastCloses.recent).map(s => [s.condition, s.median, s.count]),
    [
      ['New', 30, 2],
      ['Used', 15, 1],
    ],
  );
  assert.deepEqual(
    closingSoonLots([lotA, lotB], now).map(l => l.id),
    [10],
  );
  // Hidden lots are excluded from Closing Soon even when bid on or watchlisted.
  const lotC = rawDetail({
    id: 12,
    title: 'Gamma Wrench',
    current_price: 25,
    estimated_retail_price: 100,
    bid_count: 3,
    ends_at: lotA.ends_at,
    is_watchlisted: false,
    has_bid: true,
    your_standing: { is_leading: false, your_max_bid: 20 },
    condition: { value: 1, display_name: 'New' },
    quantity: 1,
  });
  assert.deepEqual(
    closingSoonLots([lotA, lotB, lotC], now, [{ id: 'lot:12', lotId: 12 }]).map(l => l.id),
    [10],
  );
  assert.deepEqual(
    closingSoonLots([lotA, lotB, lotC], now, [
      { id: 'lot:10', lotId: 10 },
      { id: 'lot:12', lotId: 12 },
    ]).map(l => l.id),
    [],
  );

  const ex = {
    filters: [],
    filterOn: false,
    removeFiltered: false,
    customCategories: [],
  };
  assert.deepEqual(
    computeView([lotA, lotB], { ...DEFAULT_VIEW, noBids: true }, 'Raleigh', ex, now).rows.map(
      r => r.lot.id,
    ),
    [10],
  );
  assert.deepEqual(
    computeView([lotA, lotB], { ...DEFAULT_VIEW, hasPastSales: true }, 'Raleigh', ex, now).rows.map(
      r => r.lot.id,
    ),
    [10],
  );
  assert.deepEqual(
    computeView([lotA, lotB], { ...DEFAULT_VIEW, multiUnit: true }, 'Raleigh', ex, now).rows.map(
      r => r.lot.id,
    ),
    [10],
  );
  assert.deepEqual(
    computeView(
      [lotA, lotB],
      { ...DEFAULT_VIEW, excludeWatchlisted: true },
      'Raleigh',
      ex,
      now,
    ).rows.map(r => r.lot.id),
    [11],
  );
  assert.equal(activeFilterCount({ ...DEFAULT_VIEW, excludeWatchlisted: true }), 1);
  assert.deepEqual(
    chipsFor({ ...DEFAULT_VIEW, excludeWatchlisted: true }, computeFacets([lotA, lotB], now)),
    [
      {
        key: 'excludeWatchlisted',
        label: 'Exclude watchlisted',
        remove: { excludeWatchlisted: false },
      },
    ],
  );
  assert.deepEqual(
    computeView([lotA, lotB], { ...DEFAULT_VIEW, retailPctMax: 20 }, 'Raleigh', ex, now).rows.map(
      r => r.lot.id,
    ),
    [10],
  );
  assert.equal(SORTS['past-pct-asc'], undefined);
  assert.equal(normalizeView({ ...DEFAULT_VIEW, sort: 'past-pct-asc' }).sort, DEFAULT_VIEW.sort);

  // URL round-trip for quick filters
  const url = navToUrl({
    view: {
      ...DEFAULT_VIEW,
      noBids: true,
      hasPastSales: true,
      multiUnit: true,
      excludeWatchlisted: true,
      retailPctMax: 25,
    },
    page: 1,
    openId: null,
    closed: null,
    filteredOnly: false,
  });
  const parsed = navFromUrl(url.slice(url.indexOf('?')));
  assert.equal(parsed.view.noBids, true);
  assert.equal(parsed.view.hasPastSales, true);
  assert.equal(parsed.view.multiUnit, true);
  assert.equal(parsed.view.excludeWatchlisted, true);
  assert.equal(parsed.view.retailPctMax, 25);

  // Unified filter rule matching (title regex + exact case-insensitive brand)
  const titleDrill = compileFilterRule({ id: 't1', title: 'drill' });
  assert.equal(filterRuleMatches(titleDrill, { title: 'Alpha Drill' }), true);
  assert.equal(filterRuleMatches(titleDrill, { title: 'Beta Saw' }), false);
  assert.equal(compileFilterRule({ id: 'bad', title: '[bad' }).valid, false);
  const brandSony = compileFilterRule({ id: 'b1', brand: 'sony' });
  assert.equal(filterRuleMatches(brandSony, { title: 'Earbuds', brand: 'Sony' }), true);
  assert.equal(filterRuleMatches(brandSony, { title: 'Phone', brand: 'Sony Ericsson' }), false);
  assert.equal(filterRuleMatches(brandSony, { title: 'Cable', brand: null }), false);

  // Pickup grouping on Won lots
  const groups = groupPendingPickups(
    [
      {
        lot_id: 1,
        auction_period: 'p',
        title: 'A',
        lot_number: '1',
        location_name: 'Raleigh',
        final_price: 20,
        hero_image: null,
        user_id: 1,
        fulfillment_status: 'Picked Up',
        collect_by_date: '2026-12-01',
      },
      {
        lot_id: 2,
        auction_period: 'p',
        title: 'B',
        lot_number: '2',
        location_name: 'Durham',
        final_price: 10,
        hero_image: null,
        user_id: 1,
        fulfillment_status: 'Ready for Pickup',
        collect_by_date: '2026-12-04',
      },
    ],
    'Raleigh',
    Date.parse('2026-12-03T12:00:00Z'),
  );
  assert.equal(groups.length, 1);
  assert.equal(groups[0].location, 'Durham');
  assert.equal(groups[0].urgent, true);
  assert.equal(groups[0].total, totalCost(10, 5));
  assert.equal(groups[0].totalWithTax, totalCostWithTax(10, 5));

  // The site's current item_status: picked up, or still to collect (won or awaiting payment); won
  // lots from before collect-by dates aren't pending.
  const won = (lot_id, item_status, collect_by_date) => ({
    lot_id,
    auction_period: 'p',
    title: String(lot_id),
    lot_number: String(lot_id),
    location_name: 'Raleigh',
    final_price: 5,
    hero_image: null,
    user_id: 1,
    item_status,
    collect_by_date,
  });
  const lots = [
    won(1, 'picked_up', '2026-12-14'),
    won(2, 'won', '2026-12-17'),
    won(3, 'awaiting_payment', '2026-12-17'),
    won(4, 'won', null),
  ];
  assert.deepEqual(
    lots.filter(isPendingPickup).map(l => l.lot_id),
    [2, 3],
  );
  assert.deepEqual(lots.map(pickupStatusLabel), ['Picked up', null, 'Awaiting payment', null]);
});

test('closed-lots browse URL encoding, decoding, and helper calculations', async () => {
  const {
    activeClosedFilterCount,
    closedItemBadge,
    closedItemTransferFee,
    closedLargeImagePath,
    closedNavFromUrl,
    closedNavToUrl,
    closedRetailPct,
    closedSearchTerms,
    closedThumbPath,
    closedTypeQuery,
    DEFAULT_CLOSED_FILTERS,
    isClosedBrowsePath,
  } = await vite.ssrLoadModule('/src/app/logic/closedBrowse.ts');

  assert.equal(isClosedBrowsePath('/closed'), true);
  assert.equal(isClosedBrowsePath('/closed/'), true);
  assert.equal(isClosedBrowsePath('/'), false);
  assert.equal(isClosedBrowsePath('/tlx'), false);

  const nav = {
    filters: {
      ...DEFAULT_CLOSED_FILTERS,
      q: '"impact driver" dewalt',
      searchDescriptions: true,
      categories: ['tools'],
      conditions: ['New', 'Like New'],
      locations: ['Raleigh'],
      brands: ['dewalt'],
      sold: 'sold',
      includeUnconfirmed: true,
      priceMin: 20,
      priceMax: 100,
      retailMin: 150,
      retailPctMax: 45,
      minBids: 3,
      days: '30',
      sort: 'pct_asc',
    },
    page: 3,
    openId: 456,
  };
  const url = closedNavToUrl(nav);
  assert.ok(url.startsWith('/closed?'));
  const parsed = closedNavFromUrl(url.slice(url.indexOf('?')));
  assert.deepEqual(parsed, nav);
  assert.equal(activeClosedFilterCount(parsed.filters), 14);

  assert.equal(closedNavFromUrl('?sort=brand_model_asc').filters.sort, 'brand_model_asc');
  assert.equal(
    closedNavToUrl({
      filters: { ...DEFAULT_CLOSED_FILTERS, sort: 'brand_model_asc' },
      page: 1,
      openId: null,
    }),
    '/closed?sort=brand_model_asc',
  );
  const fallback = closedNavFromUrl('?sort=bogus&days=999&page=-5&lot=0&sold=maybe');
  assert.deepEqual(fallback, { filters: DEFAULT_CLOSED_FILTERS, page: 1, openId: null });
  assert.equal(closedNavToUrl(fallback), '/closed');

  assert.equal(closedItemBadge({ finalStatus: 'final', endsAt: 1000 }, 2000), null);
  assert.equal(closedItemBadge({ finalStatus: 'removed', endsAt: 1000 }, 2000), 'removed');
  assert.equal(closedItemBadge({ finalStatus: 'pending', endsAt: 3000 }, 2000), 'removed');
  assert.equal(closedItemBadge({ finalStatus: 'pending', endsAt: 1000 }, 2000), 'pending');

  assert.equal(
    closedThumbPath({ id: 233365, auctionPeriod: '2026-12-01', thumb: 'lots/custom/a_thumb.webp' }),
    'lots/custom/a_thumb.webp',
  );
  assert.equal(
    closedThumbPath({ id: 146819, auctionPeriod: '2026-10-01', thumb: null }),
    'lots/2026/10/146819/1_thumb.webp',
  );
  assert.equal(closedThumbPath({ id: 1, auctionPeriod: null, thumb: null }), null);
  assert.equal(
    closedLargeImagePath({ id: 146819, auctionPeriod: '2026-10-01', thumb: null }),
    'lots/2026/10/146819/1_large.webp',
  );

  assert.equal(closedItemTransferFee('Raleigh', 'Raleigh'), 0);
  assert.ok(closedItemTransferFee('Anderson', 'Raleigh') > 0);
  assert.equal(closedItemTransferFee(null, 'Raleigh'), 0);
  assert.equal(closedRetailPct(50, 200), 0.25);
  assert.equal(closedRetailPct(50, 0), null);
  assert.equal(closedRetailPct(null, 200), null);
  assert.deepEqual(closedSearchTerms('"impact driver" dewalt 20v'), [
    'impact driver',
    'dewalt',
    '20v',
  ]);
  assert.deepEqual(closedSearchTerms('type:"erv unit" panasonic'), ['erv unit', 'panasonic']);
  assert.equal(closedTypeQuery('drill'), 'type:drill');
  assert.equal(closedTypeQuery('erv unit'), 'type:"erv unit"');
});

test('alerts suppress outbid and ending-soon toasts and notifications for hidden lots', async () => {
  const { notifyOutbid, startAlerts } = await vite.ssrLoadModule('/src/app/server/alerts.ts');
  const { me } = await vite.ssrLoadModule('/src/app/server/auth.ts');
  const { lots } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
  const { applySetting } = await vite.ssrLoadModule('/src/app/server/settings.ts');
  const { toasts } = await vite.ssrLoadModule('/src/app/server/toast.ts');
  const { KEYS } = await vite.ssrLoadModule('/src/shared/keys.ts');

  const prevNotification = globalThis.Notification;
  const sent = [];
  globalThis.Notification = class {
    static permission = 'granted';
    constructor(title, opts) {
      sent.push({ title, ...opts });
    }
    addEventListener() {}
    close() {}
  };

  const prevMe = me.value;
  const prevLots = lots.value;
  let stop = () => {};
  try {
    toasts.value = [];
    applySetting(KEYS.alertsEnabled, true);
    applySetting(KEYS.filters, [{ id: 'lot:501', lotId: 501, createdAt: Date.now() }]);
    me.value = {
      version: 'test',
      site: { loggedIn: true, email: 'a@b.c', name: null },
    };

    const soon = new Date(Date.now() + 2 * 60_000).toISOString();
    const hiddenLot = rawDetail({
      id: 501,
      title: 'Hidden Drill',
      current_price: 40,
      ends_at: soon,
      has_bid: true,
      is_watchlisted: true,
    });
    const visibleLot = rawDetail({
      id: 502,
      title: 'Visible Saw',
      current_price: 25,
      ends_at: soon,
      has_bid: true,
      is_watchlisted: false,
    });

    notifyOutbid(hiddenLot);
    assert.equal(toasts.value.length, 0);
    assert.equal(sent.length, 0);

    notifyOutbid(visibleLot);
    assert.equal(toasts.value.length, 1);
    assert.match(toasts.value[0].text, /Visible Saw/);
    assert.equal(sent.length, 1);

    toasts.value = [];
    sent.length = 0;
    lots.value = new Map([
      [hiddenLot.id, hiddenLot],
      [visibleLot.id, visibleLot],
    ]);
    stop = startAlerts(() => {});

    assert.equal(toasts.value.length, 1);
    assert.match(toasts.value[0].text, /Visible Saw/);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].tag, 'ending:502');
  } finally {
    stop();
    me.value = prevMe;
    lots.value = prevLots;
    toasts.value = [];
    applySetting(KEYS.filters, []);
    applySetting(KEYS.alertsEnabled, false);
    globalThis.Notification = prevNotification;
  }
});
