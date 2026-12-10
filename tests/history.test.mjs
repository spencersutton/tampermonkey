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
