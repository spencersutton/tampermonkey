// Bid guards (src/app/logic/bid.ts) and amount parsing (src/app/logic/util.ts).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { Component, h, options } from 'preact';

import { rawLot } from './raw-lot.mjs';
import { createTestServer } from './vite.mjs';

globalThis.localStorage = { getItem: () => null, setItem: () => {} };

const vite = await createTestServer();
after(() => vite.close());
const { bidBlocker, bidOutcomePatch, closingSoonLots, maxBidError, newlyOutbid, overRetail } =
  await vite.ssrLoadModule('/src/app/logic/bid.ts');
const { mergeServerLot } = await vite.ssrLoadModule('/src/app/logic/catalog.ts');
const { parseNum, timeLabel } = await vite.ssrLoadModule('/src/app/logic/util.ts');
const {
  lifecycleRev,
  lots: catalogLots,
  updateLot,
} = await vite.ssrLoadModule('/src/app/server/catalog.ts');
const { SOFT_CLOSE_GRACE_MS, SOFT_CLOSE_MS } = await vite.ssrLoadModule('/src/shared/lot.ts');

test('amounts parse only when typed exactly, so typos are refused rather than misread', () => {
  for (const [text, n] of [
    ['12', 12],
    [' $1,200 ', 1200],
    ['$ 15', 15],
    ['7.50', 7.5],
    ['1,234,567', 1234567],
  ]) {
    assert.equal(parseNum(text), n, text);
  }
  for (const text of ['', '150 200', '1,50', '15O', '1e3', '12,34', '-5', '$', '.', 'abc']) {
    assert.equal(parseNum(text), null, text);
  }
});

test('bids over the listed retail price are refused; lots without one have no cap', () => {
  const lot = { estimated_retail_price: 40 };
  assert.equal(overRetail(lot, 40), null);
  assert.match(overRetail(lot, 41), /\$40\.00 retail price/);
  assert.equal(overRetail({ estimated_retail_price: 0 }, 1000), null);

  assert.equal(maxBidError('', null, 10, lot), null);
  assert.equal(maxBidError('15O', parseNum('15O'), 10, lot), 'Enter a dollar amount');
  assert.equal(maxBidError('12.5', 12.5, 10, lot), 'Whole dollars only');
  assert.equal(maxBidError('8', 8, 10, lot), 'Must be at least $10');
  assert.match(maxBidError('45', 45, 10, lot), /retail price/);
  assert.equal(maxBidError('40', 40, 10, lot), null);
});

test('the confirm dialog focuses Cancel and refuses amounts over retail', async () => {
  const { BidConfirm } = await vite.ssrLoadModule('/src/app/ui/BidConfirm.tsx');
  const { makeRow } = await vite.ssrLoadModule('/src/app/logic/rows.ts');
  const nodes = node => {
    if (node == null || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [node, ...nodes(node.props?.children)];
  };
  const render = amount => {
    const lot = rawLot({
      id: 1,
      status: 'live',
      ends_at: new Date(Date.now() + 3_600_000).toISOString(),
      current_price: 10,
      next_min_increment: 12,
      estimated_retail_price: 40,
    });
    const ex = { words: [], filterOn: false, hidden: {}, customCategories: [] };
    const props = {
      req: { lotId: 1, amount, type: 'max_bid' },
      row: makeRow(lot, 'Raleigh', ex),
      pickup: 'Raleigh',
      onClose() {},
    };
    const vnode = h(BidConfirm, props);
    vnode.__c = new Component(props);
    vnode.__c.__h = [];
    options.__r(vnode);
    const tree = vnode.type(props);
    options.diffed(vnode);
    options.unmount?.(vnode);
    const all = nodes(tree.props.children);
    const buttons = all.filter(n => n.type === 'button');
    return { all, buttons };
  };
  const ok = render(30);
  const cancel = ok.buttons.find(b => b.props.children === 'Cancel');
  const place = ok.buttons.find(b => String(b.props.children).startsWith('Place'));
  assert.equal(cancel.props.autofocus, true);
  assert.equal(place.props.autofocus, undefined);

  const over = render(45);
  const placeOver = over.buttons.find(b => String(b.props.children).startsWith('Place'));
  assert.equal(placeOver.props['aria-disabled'], 'true');
  assert.ok(over.all.some(n => n.props?.class === 'error'));
});

test('a catalog update alerts only for lots that went from winning to outbid', () => {
  const lot = (id, standing) => rawLot({ id, has_bid: standing != null, your_standing: standing });
  const winning = { is_leading: true, your_max_bid: 10 };
  const losing = { is_leading: false, your_max_bid: 10 };
  const before = new Map([
    [1, lot(1, winning)],
    [2, lot(2, losing)],
    [3, lot(3, winning)],
    [4, lot(4, winning)],
  ]);
  const after = new Map([
    [1, lot(1, losing)], // outbid
    [2, lot(2, losing)], // already outbid
    [3, lot(3, winning)], // still winning
    [4, lot(4, null)], // logged out
    [5, lot(5, losing)], // new to this tab
  ]);
  assert.deepEqual(
    newlyOutbid(before, after, [1, 2, 3, 4, 5]).map(l => l.id),
    [1],
  );
});

test('BidPanel renders filtered-lot blockers as a clickable link to the matching filter', async () => {
  const { BidPanel } = await vite.ssrLoadModule('/src/app/ui/BidPanel.tsx');
  const { makeRow } = await vite.ssrLoadModule('/src/app/logic/rows.ts');
  const { me } = await vite.ssrLoadModule('/src/app/server/auth.ts');
  const { modal } = await vite.ssrLoadModule('/src/app/ui/state.ts');
  const prevMe = me.value;
  const prevModal = modal.value;
  me.value = {
    version: '1',
    app: { locked: false, password: false },
    site: { loggedIn: true, email: null, name: null },
  };
  modal.value = null;
  try {
    const lot = rawLot({
      id: 42,
      title: 'Very long filtered item',
      status: 'live',
      ends_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const ex = {
      filters: [{ id: 'r1', title: 'very|long|filter|pattern' }],
      filterOn: true,
      removeFiltered: false,
      customCategories: [],
    };
    const render = row => {
      const props = { row };
      const vnode = h(BidPanel, props);
      vnode.__c = new Component(props);
      vnode.__c.__h = [];
      options.__r(vnode);
      const tree = vnode.type(props);
      options.diffed(vnode);
      options.unmount?.(vnode);
      return tree.props.children;
    };

    const blocker = render(makeRow(lot, 'Raleigh', ex));
    const expected = 'Bidding is disabled for filtered lots (title: /very|long|filter|pattern/)';
    assert.equal(blocker.type, 'a');
    assert.equal(blocker.props.class, 'btn bid-blocker bid-blocker-link');
    assert.equal(blocker.props.href, '/filters?rule=r1');
    assert.equal(blocker.props.title, expected);
    assert.equal(blocker.props.children.type, 'span');
    assert.equal(blocker.props.children.props.children, expected);

    let prevented = false;
    blocker.props.onClick({
      defaultPrevented: false,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.deepEqual(modal.value, { kind: 'filters', ruleId: 'r1' });

    // Non-filter blockers (such as closed lots) remain non-clickable spans.
    const closedLot = rawLot({
      id: 43,
      title: 'Closed item',
      status: 'closed',
      ends_at: new Date(Date.now() - 60_000).toISOString(),
    });
    const closedBlocker = render(
      makeRow(closedLot, 'Raleigh', {
        filters: [],
        filterOn: true,
        removeFiltered: false,
        customCategories: [],
      }),
    );
    assert.equal(closedBlocker.type, 'span');
    assert.equal(closedBlocker.props.class, 'btn bid-blocker');
    assert.equal(closedBlocker.props['aria-disabled'], 'true');
    assert.equal(closedBlocker.props.title, 'This lot has closed');
  } finally {
    me.value = prevMe;
    modal.value = prevModal;
  }
});

test('soft-close bids reset ends_at to 2 minutes and equal-version updates apply cleanly', () => {
  const now = Date.UTC(2026, 11, 22, 20, 0, 0);
  const soon = new Date(now + 30_000).toISOString();
  const far = new Date(now + 10 * 60_000).toISOString();

  // Bidding within the last 2 minutes resets ends_at to now + 2m even if the site omits ends_at.
  const patch = bidOutcomePatch(
    rawLot({ id: 1, version: 5, current_price: 10, ends_at: soon }),
    15,
    { isLeading: true, isMaxCollision: false, currentPrice: 12, minNextBid: 13, version: 6 },
    now,
  );
  assert.equal(patch.ends_at, new Date(now + SOFT_CLOSE_MS).toISOString());
  assert.equal(patch.status, 'live');

  // Explicit ends_at from the site is used verbatim.
  const siteEnd = new Date(now + 125_000).toISOString();
  const explicit = bidOutcomePatch(
    rawLot({ id: 1, version: 5, current_price: 10, ends_at: soon }),
    15,
    {
      isLeading: true,
      isMaxCollision: false,
      currentPrice: 12,
      minNextBid: 13,
      version: 6,
      endsAt: siteEnd,
    },
    now,
  );
  assert.equal(explicit.ends_at, siteEnd);

  // Bidding with more than 2 minutes left does not extend ends_at.
  const untouched = bidOutcomePatch(
    rawLot({ id: 1, version: 5, current_price: 10, ends_at: far }),
    15,
    { isLeading: true, isMaxCollision: false, currentPrice: 12, minNextBid: 13, version: 6 },
    now,
  );
  assert.equal(untouched.ends_at, undefined);

  // Raising your own max bid while already leading with no version/price advance does not extend.
  const maxRaise = bidOutcomePatch(
    rawLot({
      id: 1,
      version: 5,
      current_price: 10,
      ends_at: soon,
      your_standing: { is_leading: true, your_max_bid: 20 },
    }),
    25,
    { isLeading: true, isMaxCollision: false, currentPrice: 10, minNextBid: 11, version: 5 },
    now,
  );
  assert.equal(maxRaise.ends_at, undefined);

  // Equal-version WS update after a bid still applies ends_at / bid_count and bumps lifecycleRev.
  const prevLots = catalogLots.value;
  try {
    const startRev = lifecycleRev.value;
    catalogLots.value = new Map([
      [1, rawLot({ id: 1, version: 6, current_price: 12, ends_at: soon })],
    ]);
    updateLot(1, { version: 6, current_price: 12, ends_at: siteEnd, bid_count: 8 });
    assert.equal(catalogLots.value.get(1)?.ends_at, siteEnd);
    assert.equal(catalogLots.value.get(1)?.bid_count, 8);
    assert.equal(lifecycleRev.value, startRev + 1);

    // Price-only updates do not bump lifecycleRev.
    updateLot(1, { version: 7, current_price: 14 });
    assert.equal(lifecycleRev.value, startRev + 1);
  } finally {
    catalogLots.value = prevLots;
  }

  // Equal-version server merge keeps the later soft-close ends_at.
  const local = rawLot({ id: 1, version: 6, ends_at: siteEnd });
  const staleServer = rawLot({ id: 1, version: 6, ends_at: soon });
  assert.equal(mergeServerLot(local, staleServer).ends_at, siteEnd);
});

test('soft-close grace window keeps live lots open briefly without masking confirmed closes', () => {
  const now = Date.UTC(2026, 11, 22, 20, 0, 0);
  const justPast = new Date(now - 5_000).toISOString();
  const longPast = new Date(now - SOFT_CLOSE_GRACE_MS - 1_000).toISOString();
  const future = new Date(now + 60_000).toISOString();

  const liveGrace = rawLot({ id: 1, status: 'live', ends_at: justPast, has_bid: true });
  const liveExpired = rawLot({ id: 2, status: 'live', ends_at: longPast, has_bid: true });
  const confirmedSold = rawLot({ id: 3, status: 'sold', ends_at: future, has_bid: true });

  assert.equal(bidBlocker({ lot: liveGrace, matched: null }, true, now), null);
  assert.equal(bidBlocker({ lot: liveExpired, matched: null }, true, now), 'This lot has closed');
  assert.equal(bidBlocker({ lot: confirmedSold, matched: null }, true, now), 'This lot has closed');

  assert.deepEqual(
    closingSoonLots([liveGrace, liveExpired, confirmedSold], now).map(l => l.id),
    [1],
  );

  assert.equal(timeLabel(now - 5_000, now, true).text, 'Closing…');
  assert.equal(timeLabel(now - SOFT_CLOSE_GRACE_MS, now, true).text, 'Closed');
  assert.equal(timeLabel(now - 5_000, now, false).text, 'Closed');
});
