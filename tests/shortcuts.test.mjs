import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

import { Component, h, options } from 'preact';

import { rawLot } from './raw-lot.mjs';
import { createTestServer } from './vite.mjs';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
};
globalThis.location = { protocol: 'http:', host: 'localhost' };

const vite = await createTestServer();
after(() => vite.close());

const { KEYS } = await vite.ssrLoadModule('/src/shared/keys.ts');
const { applySetting, getSetting, setSaveHook } = await vite.ssrLoadModule(
  '/src/app/server/settings.ts',
);
const { lots } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
const { DEFAULT_VIEW } = await vite.ssrLoadModule('/src/app/logic/view.ts');
const { modal, openId } = await vite.ssrLoadModule('/src/app/ui/state.ts');
const { catalogShortcuts } = await vite.ssrLoadModule('/src/app/ui/Sidebar/shortcuts.ts');
const { App } = await vite.ssrLoadModule('/src/app/ui/App.tsx');

const nodes = v => {
  if (!v || typeof v !== 'object') {
    return [];
  }
  if (Array.isArray(v)) {
    return v.flatMap(nodes);
  }
  return [v, ...nodes(v.props?.children)];
};

function attachShortcuts(t, view = DEFAULT_VIEW) {
  applySetting(KEYS.view, view);
  const saves = [];
  setSaveHook((key, value) => saves.push([key, value]));
  let listener = null;
  let searchEl = null;
  const ownerDocument = {
    activeElement: null,
    addEventListener: (type, fn) => {
      if (type === 'keydown') {
        listener = fn;
      }
    },
    removeEventListener: (type, fn) => {
      if (type === 'keydown' && listener === fn) {
        listener = null;
      }
    },
    querySelector: sel => (sel === 'input.search' ? searchEl : null),
  };
  const cleanup = catalogShortcuts({ ownerDocument });
  t.after(() => {
    cleanup?.();
    setSaveHook(() => {});
    modal.value = null;
    openId.value = null;
  });
  const press = (overrides = {}) => {
    let prevented = false;
    listener?.({
      code: '',
      key: '',
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      preventDefault: () => {
        prevented = true;
      },
      ...overrides,
    });
    return prevented;
  };
  return {
    ownerDocument,
    saves,
    press,
    setSearch: el => {
      searchEl = el;
    },
  };
}

beforeEach(() => {
  storage.clear();
  applySetting(KEYS.view, DEFAULT_VIEW);
  applySetting(KEYS.collapsed, {});
  applySetting(KEYS.customCategories, []);
  applySetting(KEYS.filterOn, true);
  lots.value = new Map();
  modal.value = null;
  openId.value = null;
});

test('slash jumps to the search box outside text fields', t => {
  const keys = attachShortcuts(t);
  let focused = 0;
  let selected = 0;
  keys.setSearch({
    focus: () => focused++,
    select: () => selected++,
  });
  const slash = { code: 'Slash', key: '/', altKey: false, shiftKey: false };
  keys.ownerDocument.activeElement = { closest: () => ({}) };
  assert.equal(keys.press(slash), false);
  assert.equal(focused, 0);

  keys.ownerDocument.activeElement = null;
  assert.equal(keys.press(slash), true);
  assert.equal(focused, 1);
  assert.equal(selected, 1);

  openId.value = 10;
  assert.equal(keys.press(slash), false);
  assert.equal(focused, 1);
});

test('Alt+Shift+F toggles the Apply filters setting and is inactive while a popup is open', t => {
  const keys = attachShortcuts(t);
  assert.equal(getSetting(KEYS.filterOn), true);

  assert.equal(keys.press({ code: 'KeyF' }), true);
  assert.equal(getSetting(KEYS.filterOn), false);

  assert.equal(keys.press({ code: 'KeyF' }), true);
  assert.equal(getSetting(KEYS.filterOn), true);
  assert.deepEqual(keys.saves, [
    [KEYS.filterOn, false],
    [KEYS.filterOn, true],
  ]);

  modal.value = { kind: 'shortcuts' };
  assert.equal(keys.press({ code: 'KeyF' }), false);
  assert.equal(getSetting(KEYS.filterOn), true);

  modal.value = null;
  openId.value = 99;
  assert.equal(keys.press({ code: 'KeyF' }), false);
  assert.equal(getSetting(KEYS.filterOn), true);
});

test('default filter shortcuts Alt+D and Alt+Shift+D are removed', t => {
  const keys = attachShortcuts(t);
  assert.equal(keys.press({ code: 'KeyD', altKey: true, shiftKey: false }), false);
  assert.equal(keys.press({ code: 'KeyD', altKey: true, shiftKey: true }), false);
  assert.deepEqual(keys.saves, []);
});

test('Alt+Shift+E and Alt+Shift+C expand and collapse all nested categories without changing filters', t => {
  const view = { ...DEFAULT_VIEW, categories: ['tools'], search: 'drill', conditions: [2] };
  const keys = attachShortcuts(t, view);
  applySetting(KEYS.customCategories, [
    { id: 'drills', name: 'Drills', parent: 'tools', types: [] },
    { id: 'cordless', name: 'Cordless', parent: 'custom:drills', types: ['drill'] },
  ]);
  lots.value = new Map([
    [
      1,
      rawLot({
        id: 1,
        ends_at: new Date(Date.now() + 3_600_000).toISOString(),
        category: { value: 'tools', label: 'Tools' },
        condition: { value: 2, display_name: 'Used' },
        itemType: 'drill',
      }),
    ],
  ]);
  const collapsed = {
    'f-category': true,
    'f-condition': true,
    'cat:tools': true,
    'cat:custom:drills': true,
  };
  applySetting(KEYS.collapsed, collapsed);

  assert.equal(keys.press({ code: 'KeyE' }), true);
  const expanded = {
    ...collapsed,
    'f-category': false,
    'cat:tools': false,
    'cat:custom:drills': false,
  };
  assert.deepEqual(getSetting(KEYS.collapsed), expanded);

  assert.equal(keys.press({ code: 'KeyC' }), true);
  assert.deepEqual(getSetting(KEYS.collapsed), { ...collapsed, 'f-category': false });
  assert.deepEqual(getSetting(KEYS.view), view);
});

test('question mark opens the shortcuts guide with the current shortcuts', t => {
  const keys = attachShortcuts(t);
  const question = { code: 'Slash', key: '?', altKey: false };
  keys.ownerDocument.activeElement = { closest: () => ({}) };
  assert.equal(keys.press(question), false);
  assert.equal(modal.value, null);

  keys.ownerDocument.activeElement = null;
  for (const overrides of [{ repeat: true }, { isComposing: true }, { ctrlKey: true }]) {
    assert.equal(keys.press({ ...question, ...overrides }), false);
  }
  openId.value = 42;
  assert.equal(keys.press(question), false);
  openId.value = null;
  modal.value = { kind: 'categories' };
  assert.equal(keys.press(question), false);
  modal.value = null;

  assert.equal(keys.press(question), true);
  assert.deepEqual(modal.value, { kind: 'shortcuts' });
  assert.equal(keys.press({ code: 'KeyE' }), false);
  assert.equal(keys.press({ code: 'KeyC' }), false);

  globalThis.window = { setInterval: () => 0 };
  t.after(() => delete globalThis.window);
  const vnode = h(App, {});
  vnode.__c = new Component(vnode.props);
  vnode.__c.__h = [];
  options.__r(vnode);
  const tree = App(vnode.props);
  options.diffed(vnode);
  options.unmount?.(vnode);
  const dialogs = nodes(tree).find(n => n.type?.name === 'AppDialogs');
  const guide = nodes(dialogs.type(dialogs.props)).find(
    n => n.props?.['aria-labelledby'] === 'shortcuts-title',
  );
  assert.ok(guide);
  const labels = nodes(guide)
    .filter(n => n.type === 'kbd')
    .map(n => n.props.children);
  assert.deepEqual(labels, ['/', 'Alt+Shift+F', 'Alt+Shift+E', 'Alt+Shift+C', '?', 'Esc']);
  guide.props.onClose();
  assert.equal(modal.value, null);
  assert.equal(keys.press({ ...question, key: undefined }), true);
});
