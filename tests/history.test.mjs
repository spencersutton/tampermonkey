import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { createTestServer } from './vite.mjs';

const vite = await createTestServer();
after(() => vite.close());

const { nextClosedHistoryAction } = await vite.ssrLoadModule('/src/app/logic/closedBrowse.ts');
const { DEFAULT_VIEW } = await vite.ssrLoadModule('/src/app/logic/viewState.ts');

function createBrowserEnv(initialUrl = '/') {
  const stack = [{ state: null, url: initialUrl }];
  let index = 0;
  const listeners = new Map();
  let scrollY = 0;
  const scrollCalls = [];
  const pendingBacks = [];

  const dispatch = (type, event) => {
    for (const fn of listeners.get(type) ?? []) {
      fn(event);
    }
  };

  const setUrl = url => {
    const parsed = new URL(url, 'http://127.0.0.1');
    globalThis.location.pathname = parsed.pathname;
    globalThis.location.search = parsed.search;
  };

  globalThis.location = { pathname: '/', search: '' };
  setUrl(initialUrl);

  globalThis.history = {
    scrollRestoration: 'auto',
    get state() {
      return stack[index].state;
    },
    get length() {
      return stack.length;
    },
    pushState(state, _title, url) {
      stack.splice(index + 1);
      stack.push({ state, url });
      index = stack.length - 1;
      setUrl(url);
    },
    replaceState(state, _title, url) {
      stack[index] = { state, url: url ?? stack[index].url };
      if (url != null) setUrl(url);
    },
    back() {
      pendingBacks.push(() => {
        if (index === 0) return;
        index--;
        setUrl(stack[index].url);
        dispatch('popstate', { state: stack[index].state });
      });
    },
  };

  globalThis.window = {
    get scrollY() {
      return scrollY;
    },
    set scrollY(v) {
      scrollY = v;
    },
    scrollTo(_x, y) {
      scrollY = y;
      scrollCalls.push(y);
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
  };

  globalThis.requestAnimationFrame = cb => {
    cb(0);
    return 1;
  };

  return {
    stack,
    scrollCalls,
    get index() {
      return index;
    },
    get pendingBackCount() {
      return pendingBacks.length;
    },
    flushBack() {
      const next = pendingBacks.shift();
      next?.();
    },
    dispatchScroll() {
      dispatch('scroll', {});
    },
    cleanup() {
      delete globalThis.history;
      delete globalThis.location;
      delete globalThis.window;
      delete globalThis.requestAnimationFrame;
    },
  };
}

test('nextClosedHistoryAction mirrors modal lot visit and search replacement semantics', () => {
  const init = nextClosedHistoryAction(null, { openId: null }, 'init');
  assert.equal(init.mode, 'replace');
  assert.deepEqual(init.entry, { tlxClosed: true, kind: 'other', openId: null });

  const opened = nextClosedHistoryAction(init.entry, { openId: 10 }, 'lot');
  assert.equal(opened.mode, 'push');
  assert.deepEqual(opened.entry, { tlxClosed: true, kind: 'lot', openId: 10 });

  const switched = nextClosedHistoryAction(opened.entry, { openId: 11 }, 'lot');
  assert.equal(switched.mode, 'replace');
  assert.equal(switched.entry.kind, 'lot');
  assert.equal(switched.entry.openId, 11);

  const directInit = nextClosedHistoryAction(null, { openId: 42 }, 'init');
  assert.equal(directInit.entry.kind, 'other');
  const directSwitch = nextClosedHistoryAction(directInit.entry, { openId: 43 }, 'lot');
  assert.equal(directSwitch.mode, 'replace');
  assert.equal(directSwitch.entry.kind, 'other');

  const firstSearch = nextClosedHistoryAction(init.entry, { openId: null }, 'search');
  assert.equal(firstSearch.mode, 'push');
  assert.equal(firstSearch.entry.kind, 'search');

  const secondSearch = nextClosedHistoryAction(firstSearch.entry, { openId: null }, 'search');
  assert.equal(secondSearch.mode, 'replace');
  assert.equal(secondSearch.entry.kind, 'search');
});

test('closeLot ignores repeated Escape while history.back is pending and restores scrollY', async t => {
  const env = createBrowserEnv('/?search=drill');
  t.after(() => env.cleanup());

  const { startHistory, closeLot } = await vite.ssrLoadModule('/src/app/ui/history.ts');
  const { modal, openId, setView } = await vite.ssrLoadModule('/src/app/ui/state.ts');

  setView({ ...DEFAULT_VIEW, search: 'drill' });
  startHistory();

  assert.equal(env.stack.length, 1);
  assert.equal(env.stack[0].state.kind, 'other');

  // Scroll right before opening a lot (before the 200ms scroll debounce fires).
  globalThis.window.scrollY = 1450;
  env.dispatchScroll();
  openId.value = 123;

  assert.equal(env.stack.length, 2);
  assert.equal(env.stack[0].state.scrollY, 1450, 'previous entry captures scrollY before push');
  assert.equal(env.stack[1].state.kind, 'lot');
  assert.equal(env.stack[1].state.openId, 123);

  // Open an overlay modal on top of the lot modal, then press Escape twice before popstate fires.
  modal.value = { kind: 'shortcuts' };
  globalThis.window.scrollY = 0;
  closeLot();
  closeLot();
  assert.equal(
    env.pendingBackCount,
    1,
    'second closeLot while back is pending must not double-back',
  );

  env.flushBack();
  assert.equal(env.index, 0);
  assert.equal(openId.value, null);
  assert.equal(modal.value, null, 'popstate closes any stacked overlay modal');
  assert.equal(env.scrollCalls.at(-1), 1450, 'popstate restores pre-lot scroll position');
});

test('restores serialized new-since filters and compares/formats epoch-ms timestamps', async () => {
  const { computeView } = await vite.ssrLoadModule('/src/app/logic/view.ts');
  const { DEFAULT_VIEW, NEW_WINDOW, newWindowSince, normalizeView } = await vite.ssrLoadModule(
    '/src/app/logic/viewState.ts',
  );
  const { firstSeenAfter } = await vite.ssrLoadModule('/src/app/logic/predicates.ts');
  const { ago, timeLabel, countdown } = await vite.ssrLoadModule('/src/app/logic/util.ts');
  const { ms } = await vite.ssrLoadModule('/src/shared/time.ts');
  const { rawLot } = await import('./raw-lot.mjs');

  assert.equal(normalizeView({ newSince: 123 }).newSince, 123);
  assert.equal(normalizeView({ newSince: 'recent' }).newSince, 'recent');
  assert.equal(normalizeView({ newSince: '12h' }).newSince, 'recent');
  assert.equal(normalizeView({ newSince: '1970-01-01T00:00:00.123Z' }).newSince, null);

  const S = 1000;
  const M = 60 * S;
  const H = 60 * M;
  const now = 120_000;
  assert.equal(firstSeenAfter({ firstSeenAt: now }, now), false);
  assert.equal(firstSeenAfter({ firstSeenAt: now + 1 }, now), true);
  assert.deepEqual(timeLabel(now + 61 * S, now), { text: '1m 1s', soon: true });
  assert.equal(ago(now - 59 * S, now), 'now');
  assert.equal(ago(now - 2 * M, now), '2 minutes ago');
  assert.equal(ago(now - (5 * H + 59 * M), now), '5 hours ago');
  assert.equal(ago(now - 24 * H, now), 'yesterday');
  assert.equal(ago(now - 72 * H, now), '3 days ago');
  assert.equal(countdown(61_000), '1:01');

  const t0 = 1_700_000_000_000;
  const windowMs = ms(NEW_WINDOW);
  assert.equal(windowMs, 12 * 3_600_000);
  assert.equal(newWindowSince(t0, 24), t0 - 24 * H);
  assert.equal(newWindowSince(t0, 0), null);
  const endsAt = new Date(t0 + 86_400_000).toISOString();
  const lots = [
    {
      ...rawLot({ id: 1, title: 'Fresh', current_end_time: endsAt }),
      firstSeenAt: t0 - windowMs + 1,
    },
    {
      ...rawLot({ id: 2, title: 'Boundary', current_end_time: endsAt }),
      firstSeenAt: t0 - windowMs,
    },
    {
      ...rawLot({ id: 3, title: 'Older', current_end_time: endsAt }),
      firstSeenAt: t0 - 18 * H,
    },
    { ...rawLot({ id: 4, title: 'Initial', current_end_time: endsAt }), firstSeenAt: 0 },
  ];
  const ex = { filters: [], filterOn: true, removeFiltered: false, customCategories: [] };
  const result = computeView(lots, { ...DEFAULT_VIEW, newSince: 'recent' }, 'Raleigh', ex, t0);
  assert.deepEqual(
    result.rows.map(r => r.lot.id),
    [1],
  );
  assert.deepEqual(
    computeView(lots, { ...DEFAULT_VIEW, newSince: 'recent' }, 'Raleigh', ex, t0 + 1).rows,
    [],
  );
  assert.deepEqual(
    computeView(
      lots,
      { ...DEFAULT_VIEW, newSince: 'recent' },
      'Raleigh',
      ex,
      t0,
      undefined,
      false,
      null,
      false,
      24,
    ).rows.map(r => r.lot.id),
    [1, 2, 3],
  );
  assert.deepEqual(
    computeView(
      lots,
      { ...DEFAULT_VIEW, newSince: 'recent' },
      'Raleigh',
      ex,
      t0,
      undefined,
      false,
      null,
      false,
      0,
    ).rows,
    [],
  );
});
