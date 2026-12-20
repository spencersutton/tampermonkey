// Bid guards (src/app/logic/bid.ts) and amount parsing (src/app/logic/util.ts).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { Component, h, options } from 'preact';

import { rawLot } from './raw-lot.mjs';
import { createTestServer } from './vite.mjs';

globalThis.localStorage = { getItem: () => null, setItem: () => {} };

const vite = await createTestServer();
after(() => vite.close());
const { maxBidError, newlyOutbid, overRetail } = await vite.ssrLoadModule('/src/app/logic/bid.ts');
const { parseNum } = await vite.ssrLoadModule('/src/app/logic/util.ts');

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

test('BidPanel renders filtered-lot blockers in a truncatable container with a full tooltip', async () => {
  const { BidPanel } = await vite.ssrLoadModule('/src/app/ui/BidPanel.tsx');
  const { makeRow } = await vite.ssrLoadModule('/src/app/logic/rows.ts');
  const { me } = await vite.ssrLoadModule('/src/app/server/auth.ts');
  const prevMe = me.value;
  me.value = {
    version: '1',
    app: { locked: false, password: false },
    site: { loggedIn: true, email: null, name: null },
  };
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
    const props = { row: makeRow(lot, 'Raleigh', ex) };
    const vnode = h(BidPanel, props);
    vnode.__c = new Component(props);
    vnode.__c.__h = [];
    options.__r(vnode);
    const tree = vnode.type(props);
    options.diffed(vnode);
    options.unmount?.(vnode);

    const blocker = tree.props.children;
    const expected = 'Bidding is disabled for filtered lots (title: /very|long|filter|pattern/)';
    assert.equal(blocker.type, 'span');
    assert.equal(blocker.props.class, 'btn bid-blocker');
    assert.equal(blocker.props['aria-disabled'], 'true');
    assert.equal(blocker.props.title, expected);
    assert.equal(blocker.props.children.type, 'span');
    assert.equal(blocker.props.children.props.children, expected);
  } finally {
    me.value = prevMe;
  }
});
