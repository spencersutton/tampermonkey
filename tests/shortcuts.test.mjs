import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';

import { Component, h, options, render as mount } from 'preact';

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
const { me } = await vite.ssrLoadModule('/src/app/server/auth.ts');
const { lots, lotBrands, lotModels } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
const { DEFAULT_VIEW } = await vite.ssrLoadModule('/src/app/logic/viewState.ts');
const { closed, filteredOnly, includeExcluded, modal, openId, page, rowOf } =
  await vite.ssrLoadModule('/src/app/ui/state.ts');
const { catalogShortcuts } = await vite.ssrLoadModule('/src/app/ui/Sidebar/shortcuts.ts');
const { LotCard } = await vite.ssrLoadModule('/src/app/ui/LotCard.tsx');
const { LotGroupCard } = await vite.ssrLoadModule('/src/app/ui/LotGroupCard.tsx');
const { LotModal } = await vite.ssrLoadModule('/src/app/ui/LotModal.tsx');
const { LotAttrs } = await vite.ssrLoadModule('/src/app/ui/LotAttrs.tsx');
const { toasts } = await vite.ssrLoadModule('/src/app/server/toast.ts');
const { attrValueSuggestions } = await vite.ssrLoadModule('/src/app/logic/lotDetails.ts');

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
  setSaveHook(entries => saves.push(...entries));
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
  applySetting(KEYS.removeFiltered, false);
  applySetting(KEYS.filters, []);
  lots.value = new Map();
  closed.value = null;
  filteredOnly.value = false;
  includeExcluded.value = false;
  page.value = 1;
  modal.value = null;
  openId.value = null;
  me.value = null;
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

test('Alt+Shift+R, V, and X toggle filter settings, filtered view, and clear filters', t => {
  const scrollCalls = [];
  globalThis.window = { scrollTo: (...args) => scrollCalls.push(args) };
  t.after(() => delete globalThis.window);
  const view = { ...DEFAULT_VIEW, search: 'drill', categories: ['tools'], priceMax: 50 };
  const keys = attachShortcuts(t, view);

  assert.equal(keys.press({ code: 'KeyR' }), true);
  assert.equal(getSetting(KEYS.removeFiltered), true);
  assert.equal(keys.press({ code: 'KeyR' }), true);
  assert.equal(getSetting(KEYS.removeFiltered), false);

  assert.equal(keys.press({ code: 'KeyV' }), true);
  assert.equal(filteredOnly.value, true);
  assert.equal(keys.press({ code: 'KeyV' }), true);
  assert.equal(filteredOnly.value, false);

  assert.equal(keys.press({ code: 'KeyX' }), true);
  assert.deepEqual(getSetting(KEYS.view), DEFAULT_VIEW);
});

test('Alt+Shift+S toggles showing matching filtered lots when excluded matches exist', t => {
  applySetting(KEYS.removeFiltered, true);
  applySetting(KEYS.filters, [{ id: 'r-drill', title: 'drill' }]);
  lots.value = new Map([
    [
      1,
      rawLot({
        id: 1,
        title: 'Cordless Drill',
        ends_at: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    ],
  ]);

  // No active view filters -> no excludedMatches, so Alt+Shift+S is a no-op.
  const keys = attachShortcuts(t, DEFAULT_VIEW);
  assert.equal(keys.press({ code: 'KeyS' }), false);
  assert.equal(includeExcluded.value, false);

  // Active filter matching the filtered lot -> Alt+Shift+S toggles includeExcluded and resets page.
  applySetting(KEYS.view, { ...DEFAULT_VIEW, search: 'drill' });
  page.value = 3;
  assert.equal(keys.press({ code: 'KeyS' }), true);
  assert.equal(includeExcluded.value, true);
  assert.equal(page.value, 1);

  // Inactive while closed view is open.
  closed.value = 'won';
  assert.equal(keys.press({ code: 'KeyS' }), false);
  assert.equal(includeExcluded.value, true);
  closed.value = null;

  page.value = 2;
  assert.equal(keys.press({ code: 'KeyS' }), true);
  assert.equal(includeExcluded.value, false);
  assert.equal(page.value, 1);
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
  modal.value = null;
  assert.equal(keys.press({ ...question, key: undefined }), true);
});

test('lot popup shortcuts navigate lots, hide, edit item type, and open on site', t => {
  const lot1 = rawLot({
    id: 1,
    auction_period: 'p1',
    ends_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  const lot2 = rawLot({
    id: 2,
    auction_period: 'p1',
    ends_at: new Date(Date.now() + 7_200_000).toISOString(),
  });
  lots.value = new Map([
    [1, lot1],
    [2, lot2],
  ]);
  const openedUrls = [];
  globalThis.window = { open: (...args) => openedUrls.push(args), setInterval: () => 0 };
  t.after(() => delete globalThis.window);

  const renderLotContent = props => {
    const dialog = LotModal(props);
    const contentVnode = dialog.props.children;
    contentVnode.__c = new Component(contentVnode.props);
    contentVnode.__c.__h = [];
    options.__r(contentVnode);
    const rendered = contentVnode.type(contentVnode.props);
    options.diffed(contentVnode);
    options.unmount?.(contentVnode);
    // The content is a LotDialogShell (no hooks) around the details; its box handles the keys.
    return rendered.type(rendered.props);
  };

  const openedLots = [];
  const tree = renderLotContent({
    row: rowOf(lot1),
    onClose: () => {},
    onNext: () => openedLots.push(lot2.id),
    onOpenLot: l => openedLots.push(l.id),
  });

  const onKeyDown = tree.props.onKeyDown;
  const press = (key, extra = {}) => {
    let prevented = false;
    onKeyDown({
      key,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      target: null,
      preventDefault: () => {
        prevented = true;
      },
      ...extra,
    });
    return prevented;
  };

  // Ignored while typing in an input.
  assert.equal(press('h', { target: { closest: () => ({}) } }), false);
  assert.deepEqual(getSetting(KEYS.filters), []);

  // Next / previous lot.
  assert.equal(press('k'), false);
  assert.equal(press('j'), true);
  assert.deepEqual(openedLots, [2]);

  // Pressing h hides the lot (creates id=1 filter) and automatically switches to the next lot.
  assert.equal(press('h'), true);
  assert.ok(getSetting(KEYS.filters).some(r => r.lotId === 1));
  assert.deepEqual(openedLots, [2, 2]);

  // Pressing f opens the unified filter modal seeded with this lot.
  assert.equal(press('f'), true);
  assert.deepEqual(modal.value, { kind: 'filters', lot: lot1 });
  modal.value = null;

  // Open on Triangle Liquidators.
  assert.equal(press('o'), true);
  assert.equal(openedUrls.length, 1);
  assert.match(openedUrls[0][0], /\/lots\/p1\/1$/);

  // Edit brand & title opens nested modal, which then blocks further lot shortcuts.
  assert.equal(press('e'), true);
  assert.deepEqual(modal.value, { kind: 'lotInfo', lot: lot1 });
  assert.equal(press('h'), false);
  modal.value = null;

  // Edit item type opens nested modal, which then blocks further lot shortcuts.
  assert.equal(press('c'), false);
  assert.equal(press('t'), true);
  assert.deepEqual(modal.value, { kind: 'itemType', lot: lot1 });
  assert.equal(press('h'), false);
  assert.equal(press('a'), false);
  modal.value = null;

  // Pressing a triggers the add-attribute form only when the lot is editable.
  assert.equal(press('a', { target: { closest: () => ({}) } }), false);
  assert.equal(press('a'), true);
  lots.value = new Map();
  assert.equal(press('a'), false);
  lots.value = new Map([
    [1, lot1],
    [2, lot2],
  ]);

  // Clicking Unhide on a hidden lot removes the id=1 filter without advancing.
  const hiddenTree = renderLotContent({
    row: rowOf(lot1),
    onClose: () => {},
    onNext: () => openedLots.push(lot2.id),
  });
  const unhideBtn = nodes(hiddenTree).find(
    n => n.type === 'button' && n.props?.['aria-keyshortcuts'] === 'h',
  );
  assert.ok(unhideBtn);
  unhideBtn.props.onClick();
  assert.equal(
    getSetting(KEYS.filters).some(r => r.lotId === 1),
    false,
  );
  assert.deepEqual(openedLots, [2, 2]);

  // Clicking Hide hides the lot and switches to the next lot.
  const visibleTree = renderLotContent({
    row: rowOf(lot1),
    onClose: () => {},
    onNext: () => openedLots.push(lot2.id),
  });
  const hideBtn = nodes(visibleTree).find(
    n => n.type === 'button' && n.props?.['aria-keyshortcuts'] === 'h',
  );
  assert.ok(hideBtn);
  hideBtn.props.onClick();
  assert.ok(getSetting(KEYS.filters).some(r => r.lotId === 1));
  assert.deepEqual(openedLots, [2, 2, 2]);

  // Hiding the last lot falls back to onPrev, or closes when it's the only lot.
  applySetting(KEYS.filters, []);
  const prevLots = [];
  const lastTree = renderLotContent({
    row: rowOf(lot2),
    onClose: () => {},
    onPrev: () => prevLots.push(lot1.id),
  });
  nodes(lastTree)
    .find(n => n.type === 'button' && n.props?.['aria-keyshortcuts'] === 'h')
    .props.onClick();
  assert.ok(getSetting(KEYS.filters).some(r => r.lotId === 2));
  assert.deepEqual(prevLots, [1]);

  applySetting(KEYS.filters, []);
  let closedCount = 0;
  const onlyTree = renderLotContent({
    row: rowOf(lot2),
    onClose: () => {
      closedCount++;
    },
  });
  nodes(onlyTree)
    .find(n => n.type === 'button' && n.props?.['aria-keyshortcuts'] === 'h')
    .props.onClick();
  assert.ok(getSetting(KEYS.filters).some(r => r.lotId === 2));
  assert.equal(closedCount, 1);

  // Clicking Hide item type in the lot modal filters the type and advances (or falls back / closes).
  const typedLot1 = { ...lot1, itemType: 'drill' };
  const typedLot2 = { ...lot2, itemType: 'saw' };
  lots.value = new Map([
    [1, typedLot1],
    [2, typedLot2],
  ]);
  applySetting(KEYS.filters, []);
  const nextAfterType = [];
  const typedTree = renderLotContent({
    row: rowOf(typedLot1),
    onClose: () => {},
    onNext: () => nextAfterType.push(typedLot2.id),
  });
  const itemTypeActionsVnode = nodes(typedTree).find(n => n.type?.name === 'ItemTypeActions');
  assert.ok(itemTypeActionsVnode);
  const itemTypeTree = itemTypeActionsVnode.type(itemTypeActionsVnode.props);
  const previousView = getSetting(KEYS.view);
  applySetting(KEYS.view, { ...DEFAULT_VIEW, search: 'tools', excludedTypes: ['drill', 'saw'] });
  openId.value = typedLot1.id;
  nodes(itemTypeTree)
    .find(node => node.props?.class === 'item-type')
    .props.onClick();
  assert.equal(openId.value, null);
  assert.deepEqual(getSetting(KEYS.view).types, ['drill']);
  assert.deepEqual(getSetting(KEYS.view).excludedTypes, ['saw']);
  assert.equal(getSetting(KEYS.view).search, 'tools');
  applySetting(KEYS.view, previousView);
  const hideTypeBtn = nodes(itemTypeTree).find(
    n => n.type === 'button' && n.props?.['aria-label'] === 'Hide item type: drill',
  );
  assert.ok(hideTypeBtn);
  assert.equal(hideTypeBtn.props['aria-keyshortcuts'], 'x');
  const hideViewBtn = nodes(itemTypeTree).find(
    n =>
      n.type === 'button' && n.props?.['aria-label'] === 'Hide item type for this view only: drill',
  );
  assert.ok(hideViewBtn);
  assert.equal(hideViewBtn.props['aria-keyshortcuts'], 'Shift+X');
  hideTypeBtn.props.onClick();
  assert.deepEqual(
    getSetting(KEYS.filters).map(r => r.itemType),
    ['drill'],
  );
  assert.deepEqual(nextAfterType, [2]);

  // Clicking the button again (or pressing x) while already hidden unhides without advancing.
  const hiddenTypedTree = renderLotContent({
    row: rowOf(typedLot1),
    onClose: () => {},
    onNext: () => nextAfterType.push(typedLot2.id),
  });
  const hiddenItemTypeActions = nodes(hiddenTypedTree).find(
    n => n.type?.name === 'ItemTypeActions',
  );
  const unhideTypeBtn = nodes(hiddenItemTypeActions.type(hiddenItemTypeActions.props)).find(
    n => n.type === 'button' && n.props?.['aria-label'] === 'Unhide item type: drill',
  );
  assert.ok(unhideTypeBtn);
  unhideTypeBtn.props.onClick();
  assert.deepEqual(getSetting(KEYS.filters), []);
  assert.deepEqual(nextAfterType, [2]);

  // Pressing x / Shift+X in the lot modal hides the item type and advances.
  applySetting(KEYS.filters, []);
  applySetting(KEYS.view, null);
  const pressTyped = (key, extra = {}) => {
    let prevented = false;
    typedTree.props.onKeyDown({
      key,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      target: null,
      preventDefault: () => {
        prevented = true;
      },
      ...extra,
    });
    return prevented;
  };
  const categoryButton = nodes(itemTypeTree).find(n => n.props?.['aria-keyshortcuts'] === 'c');
  assert.equal(categoryButton.props['aria-label'], 'Make a category of this item type');
  assert.equal(pressTyped('c'), true);
  assert.deepEqual(modal.value, { kind: 'typeCategory', lot: typedLot1 });
  modal.value = null;
  assert.equal(pressTyped('x'), true);
  assert.deepEqual(
    getSetting(KEYS.filters).map(r => r.itemType),
    ['drill'],
  );
  assert.deepEqual(nextAfterType, [2, 2]);
  applySetting(KEYS.filters, []);
  assert.equal(pressTyped('X', { shiftKey: true }), true);
  assert.deepEqual(getSetting(KEYS.filters), []);
  assert.deepEqual(getSetting(KEYS.view)?.excludedTypes, ['drill']);
  assert.deepEqual(nextAfterType, [2, 2, 2]);

  // Clicking the Hide for this view only button excludes from the current view only and advances.
  applySetting(KEYS.filters, []);
  applySetting(KEYS.view, null);
  hideViewBtn.props.onClick();
  assert.deepEqual(getSetting(KEYS.filters), []);
  assert.deepEqual(getSetting(KEYS.view)?.excludedTypes, ['drill']);
  assert.deepEqual(nextAfterType, [2, 2, 2, 2]);

  // When it is the only lot, hiding the item type (via button or x) closes the modal.
  applySetting(KEYS.filters, []);
  applySetting(KEYS.view, null);
  let typeClosedCount = 0;
  const onlyTypedTree = renderLotContent({
    row: rowOf(typedLot1),
    onClose: () => {
      typeClosedCount++;
    },
  });
  const onlyTypeActions = nodes(onlyTypedTree).find(n => n.type?.name === 'ItemTypeActions');
  nodes(onlyTypeActions.type(onlyTypeActions.props))
    .find(n => n.type === 'button' && n.props?.['aria-label'] === 'Hide item type: drill')
    .props.onClick();
  assert.deepEqual(
    getSetting(KEYS.filters).map(r => r.itemType),
    ['drill'],
  );
  assert.equal(typeClosedCount, 1);

  // onAfterHideType overrides default advancing (used by AppDialogs to skip same-type lots).
  applySetting(KEYS.filters, []);
  const customHiddenTypes = [];
  const customAdvanceTree = renderLotContent({
    row: rowOf(typedLot1),
    onClose: () => {
      typeClosedCount++;
    },
    onNext: () => nextAfterType.push(99),
    onAfterHideType: type => customHiddenTypes.push(type),
  });
  const customTypeActions = nodes(customAdvanceTree).find(n => n.type?.name === 'ItemTypeActions');
  nodes(customTypeActions.type(customTypeActions.props))
    .find(n => n.type === 'button' && n.props?.['aria-label'] === 'Hide item type: drill')
    .props.onClick();
  assert.deepEqual(customHiddenTypes, ['drill']);
  assert.deepEqual(nextAfterType, [2, 2, 2, 2]);
});

test('toggling watch in the lot modal advances when the lot leaves the view', async t => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    json: async () => ({}),
    text: async () => '{}',
  });
  globalThis.window = { setInterval: () => 0 };
  t.after(() => {
    globalThis.fetch = prevFetch;
    delete globalThis.window;
  });

  me.value = {
    version: 'test',
    site: { loggedIn: true, email: 'a@b.c', name: 'Test' },
  };

  const makeLot = (id, is_watchlisted) =>
    rawLot({
      id,
      auction_period: 'p1',
      ends_at: new Date(Date.now() + id * 3_600_000).toISOString(),
      is_watchlisted,
    });

  const renderLotContent = props => {
    const dialog = LotModal(props);
    const contentVnode = dialog.props.children;
    contentVnode.__c = new Component(contentVnode.props);
    contentVnode.__c.__h = [];
    options.__r(contentVnode);
    const rendered = contentVnode.type(contentVnode.props);
    options.diffed(contentVnode);
    options.unmount?.(contentVnode);
    // The content is a LotDialogShell (no hooks) around the details; its box handles the keys.
    return rendered.type(rendered.props);
  };

  const clickWatch = tree => {
    const watchVnode = nodes(tree).find(n => n.type?.name === 'WatchButton');
    assert.ok(watchVnode);
    const btn = watchVnode.type(watchVnode.props);
    btn.props.onClick();
  };

  const pressW = tree => {
    let prevented = false;
    tree.props.onKeyDown({
      key: 'w',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      target: null,
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  };

  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  // On a normal page, unwatchlisting does not advance.
  applySetting(KEYS.view, { ...DEFAULT_VIEW, mine: '' });
  const lot1 = makeLot(1, true);
  const lot2 = makeLot(2, true);
  lots.value = new Map([
    [1, lot1],
    [2, lot2],
  ]);
  const moved = [];
  clickWatch(
    renderLotContent({
      row: rowOf(lot1),
      onClose: () => moved.push('close'),
      onNext: () => moved.push('next'),
    }),
  );
  await flush();
  assert.equal(lots.value.get(1).is_watchlisted, false);
  assert.deepEqual(moved, []);

  // On the watchlist page, clicking the watch button to unwatch advances to next.
  applySetting(KEYS.view, { ...DEFAULT_VIEW, mine: 'watch' });
  lots.value = new Map([
    [1, makeLot(1, true)],
    [2, makeLot(2, true)],
  ]);
  clickWatch(
    renderLotContent({
      row: rowOf(lots.value.get(1)),
      onClose: () => moved.push('close'),
      onNext: () => moved.push('next'),
    }),
  );
  await flush();
  assert.equal(lots.value.get(1).is_watchlisted, false);
  assert.deepEqual(moved, ['next']);

  // Pressing w on the watchlist page also unwatches and advances.
  lots.value = new Map([
    [1, makeLot(1, true)],
    [2, makeLot(2, true)],
  ]);
  assert.equal(
    pressW(
      renderLotContent({
        row: rowOf(lots.value.get(1)),
        onClose: () => moved.push('close'),
        onNext: () => moved.push('next'),
      }),
    ),
    true,
  );
  await flush();
  assert.equal(lots.value.get(1).is_watchlisted, false);
  assert.deepEqual(moved, ['next', 'next']);

  // Last lot falls back to onPrev; only lot closes.
  applySetting(KEYS.view, { ...DEFAULT_VIEW, mine: 'tracked' });
  lots.value = new Map([[2, makeLot(2, true)]]);
  clickWatch(
    renderLotContent({
      row: rowOf(lots.value.get(2)),
      onClose: () => moved.push('close'),
      onPrev: () => moved.push('prev'),
    }),
  );
  await flush();
  assert.deepEqual(moved, ['next', 'next', 'prev']);

  lots.value = new Map([[2, makeLot(2, true)]]);
  clickWatch(
    renderLotContent({
      row: rowOf(lots.value.get(2)),
      onClose: () => moved.push('close'),
    }),
  );
  await flush();
  assert.deepEqual(moved, ['next', 'next', 'prev', 'close']);

  // Adding to watchlist while on the watchlist page does not advance.
  applySetting(KEYS.view, { ...DEFAULT_VIEW, mine: 'watch' });
  lots.value = new Map([[3, makeLot(3, false)]]);
  clickWatch(
    renderLotContent({
      row: rowOf(lots.value.get(3)),
      onClose: () => moved.push('close'),
      onNext: () => moved.push('next'),
    }),
  );
  await flush();
  assert.equal(lots.value.get(3).is_watchlisted, true);
  assert.deepEqual(moved, ['next', 'next', 'prev', 'close']);

  // On the Closed page (even if view.mine is still 'watch'), unwatchlisting does not advance or close.
  closed.value = 'won';
  lots.value = new Map([[4, makeLot(4, true)]]);
  clickWatch(
    renderLotContent({
      row: rowOf(lots.value.get(4)),
      onClose: () => moved.push('close'),
      onNext: () => moved.push('next'),
    }),
  );
  await flush();
  assert.equal(lots.value.get(4).is_watchlisted, false);
  assert.deepEqual(moved, ['next', 'next', 'prev', 'close']);

  // With excludeWatchlisted active, adding a lot to watchlist advances to next.
  closed.value = null;
  applySetting(KEYS.view, { ...DEFAULT_VIEW, excludeWatchlisted: true });
  lots.value = new Map([
    [5, makeLot(5, false)],
    [6, makeLot(6, false)],
  ]);
  clickWatch(
    renderLotContent({
      row: rowOf(lots.value.get(5)),
      onClose: () => moved.push('close'),
      onNext: () => moved.push('next'),
    }),
  );
  await flush();
  assert.equal(lots.value.get(5).is_watchlisted, true);
  assert.deepEqual(moved, ['next', 'next', 'prev', 'close', 'next']);
});

test('LotAttrs opens and focuses the add-attribute form on openAddRequest and restores focus on Escape', async t => {
  class FakeNode {
    childNodes = [];
    parentNode = null;
    attrs = new Map();
    listeners = new Map();
    className = '';
    onkeydown = null;
    scrollHeight = 60;
    clientHeight = 60;
    focusCount = 0;
    scrollIntoViewCount = 0;
    constructor(tag = '') {
      this.tagName = tag.toUpperCase();
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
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
    }
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    removeEventListener(type) {
      this.listeners.delete(type);
    }
    focus() {
      this.focusCount++;
    }
    scrollIntoView() {
      this.scrollIntoViewCount++;
    }
    find(pred) {
      if (pred(this)) return this;
      for (const c of this.childNodes) {
        const hit = c.find?.(pred);
        if (hit) return hit;
      }
      return null;
    }
  }
  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement: tag => new FakeNode(tag),
    createElementNS: (_ns, tag) => new FakeNode(tag),
    createTextNode: data => ({ nodeType: 3, data: String(data), parentNode: null }),
  };
  const root = new FakeNode('div');
  t.after(() => {
    mount(null, root);
    if (prevDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDocument;
    }
  });

  const sample = rawLot({ id: 1, title: 'Drill' });
  mount(h(LotAttrs, { lot: sample, allowEdit: true, openAddRequest: 0, onSelect() {} }), root);

  const addBtn = root.find(n => n.tagName === 'BUTTON' && n.className.includes('lot-attrs-add'));
  assert.ok(addBtn);
  assert.equal(addBtn.attrs.get('aria-keyshortcuts'), 'a');
  assert.equal(
    root.find(n => n.tagName === 'FORM'),
    null,
  );

  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  // Incrementing openAddRequest opens the form and focuses the attribute name input.
  mount(h(LotAttrs, { lot: sample, allowEdit: true, openAddRequest: 1, onSelect() {} }), root);
  await flush();
  const nameInput = root.find(
    n => n.tagName === 'INPUT' && n.attrs.get('aria-label') === 'Attribute name',
  );
  assert.ok(nameInput);
  assert.equal(nameInput.focusCount, 1);
  assert.equal(nameInput.scrollIntoViewCount, 1);

  // Another openAddRequest while already open re-focuses the attribute name input.
  mount(h(LotAttrs, { lot: sample, allowEdit: true, openAddRequest: 2, onSelect() {} }), root);
  await flush();
  assert.equal(nameInput.focusCount, 2);

  // Pressing Escape inside the form closes it and restores focus to the + Add attribute button.
  const form = root.find(n => n.tagName === 'FORM');
  assert.ok(form);
  let prevented = false;
  let stopped = false;
  form.listeners.get('keydown').call(form, {
    type: 'keydown',
    key: 'Escape',
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    },
  });
  await flush();
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(
    root.find(n => n.tagName === 'FORM'),
    null,
  );
  const restoredAddBtn = root.find(
    n => n.tagName === 'BUTTON' && n.className.includes('lot-attrs-add'),
  );
  assert.ok(restoredAddBtn);
  assert.equal(restoredAddBtn.focusCount, 1);
});

test('attrValueSuggestions returns sorted values from lots with the same item type and feeds LotAttrs datalist', async t => {
  const future = new Date(Date.now() + 3_600_000).toISOString();
  const drill1 = rawLot({
    id: 1,
    title: 'Drill 1',
    itemType: 'Drill',
    ends_at: future,
    manualAttrs: { Voltage: ['20V'], Color: ['black'] },
  });
  const drill2 = rawLot({
    id: 2,
    title: 'Drill 2',
    itemType: 'drill',
    ends_at: future,
    description: 'Voltage: 12V. Power source: Battery. Color: Black.',
  });
  const drill3 = rawLot({
    id: 3,
    title: 'Drill 3',
    itemType: 'Drill',
    ends_at: future,
    manualAttrs: { Voltage: ['18V'], Color: ['Black', 'Red'] },
  });
  const saw = rawLot({
    id: 4,
    title: 'Saw',
    itemType: 'Saw',
    ends_at: future,
    manualAttrs: { Voltage: ['60V'], Color: ['Yellow'] },
  });
  const untyped = rawLot({ id: 5, title: 'Unknown', ends_at: future });

  const all = [drill1, drill2, drill3, saw, untyped];
  assert.deepEqual(attrValueSuggestions(drill1, 'voltage', all), ['12V', '18V', '20V']);
  assert.deepEqual(attrValueSuggestions(drill1, 'Color', all), ['Black', 'Red']);
  assert.deepEqual(attrValueSuggestions(drill1, '  ', all), []);
  assert.deepEqual(attrValueSuggestions(untyped, 'Voltage', all), []);

  // Also uses cached descriptions from details.
  const cachedDesc = new Map([[2, 'Voltage: 24V. Power source: Battery. Color: Black.']]);
  assert.deepEqual(attrValueSuggestions(drill1, 'Voltage', all, { descriptions: cachedDesc }), [
    '18V',
    '20V',
    '24V',
  ]);

  // LotAttrs renders matching value suggestions in #lot-attr-values when an attribute name is entered.
  class FakeNode {
    childNodes = [];
    parentNode = null;
    attrs = new Map();
    listeners = new Map();
    className = '';
    oninput = null;
    scrollHeight = 60;
    clientHeight = 60;
    constructor(tag = '') {
      this.tagName = tag.toUpperCase();
    }
    get firstChild() {
      return this.childNodes[0] ?? null;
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
    }
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    removeEventListener(type) {
      this.listeners.delete(type);
    }
    focus() {}
    scrollIntoView() {}
    find(pred) {
      if (pred(this)) return this;
      for (const c of this.childNodes) {
        const hit = c.find?.(pred);
        if (hit) return hit;
      }
      return null;
    }
  }
  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement: tag => new FakeNode(tag),
    createElementNS: (_ns, tag) => new FakeNode(tag),
    createTextNode: data => ({ nodeType: 3, data: String(data), parentNode: null }),
  };
  const root = new FakeNode('div');
  t.after(() => {
    mount(null, root);
    if (prevDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDocument;
    }
  });

  lots.value = new Map(all.map(l => [l.id, l]));
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));
  mount(h(LotAttrs, { lot: drill1, allowEdit: true, openAddRequest: 0, onSelect() {} }), root);
  mount(h(LotAttrs, { lot: drill1, allowEdit: true, openAddRequest: 1, onSelect() {} }), root);
  await flush();

  const nameInput = root.find(
    n => n.tagName === 'INPUT' && n.attrs.get('aria-label') === 'Attribute name',
  );
  const valueInput = root.find(
    n => n.tagName === 'INPUT' && n.attrs.get('aria-label') === 'Attribute value',
  );
  assert.equal(valueInput.attrs.get('list'), 'lot-attr-values');

  nameInput.listeners.get('input').call(nameInput, {
    type: 'input',
    currentTarget: { value: 'Voltage' },
  });
  await flush();

  const datalist = root.find(
    n => n.tagName === 'DATALIST' && n.attrs.get('id') === 'lot-attr-values',
  );
  assert.ok(datalist);
  assert.deepEqual(
    datalist.childNodes.map(o => o.value ?? o.attrs.get('value')),
    ['12V', '18V', '20V'],
  );
});

test('m in LotModal creates a brand + model filter or falls back to exact title when either is null', t => {
  const saves = [];
  setSaveHook(entries => saves.push(...entries));
  t.after(() => {
    setSaveHook(() => {});
    applySetting(KEYS.filters, []);
    lots.value = new Map();
    toasts.value = [];
  });

  const future = new Date(Date.now() + 3_600_000).toISOString();
  const fullLot = rawLot({
    id: 1,
    title: 'Drill',
    brand: 'DeWalt',
    model: 'DCD771',
    ends_at: future,
  });
  const noModelLot = rawLot({
    id: 2,
    title: 'Bit Set (20-Pc) + Case',
    brand: 'DeWalt',
    model: null,
    ends_at: future,
  });
  const noBrandLot = rawLot({
    id: 3,
    title: 'Generic [New]',
    brand: null,
    model: 'X-100',
    ends_at: future,
  });
  const neitherLot = rawLot({ id: 4, title: 'Mystery', brand: null, model: null, ends_at: future });
  lots.value = new Map([
    [1, fullLot],
    [2, noModelLot],
    [3, noBrandLot],
    [4, neitherLot],
  ]);

  const renderLotContent = props => {
    const dialog = LotModal(props);
    const contentVnode = dialog.props.children;
    contentVnode.__c = new Component(contentVnode.props);
    contentVnode.__c.__h = [];
    options.__r(contentVnode);
    const rendered = contentVnode.type(contentVnode.props);
    options.diffed(contentVnode);
    options.unmount?.(contentVnode);
    return rendered.type(rendered.props);
  };

  const pressM = tree => {
    let prevented = false;
    tree.props.onKeyDown({
      key: 'm',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      target: null,
      preventDefault: () => {
        prevented = true;
      },
    });
    return prevented;
  };

  // Creates brand + model filter and advances when both are present.
  applySetting(KEYS.filters, []);
  toasts.value = [];
  const advanced = [];
  const fullTree = renderLotContent({
    row: rowOf(fullLot),
    onClose: () => advanced.push('close'),
    onNext: () => advanced.push('next'),
  });
  assert.equal(pressM(fullTree), true);
  assert.deepEqual(
    getSetting(KEYS.filters).map(({ brand, model }) => ({ brand, model })),
    [{ brand: 'DeWalt', model: 'DCD771' }],
  );
  assert.deepEqual(advanced, ['next']);
  assert.equal(toasts.value.at(-1)?.kind, 'info');

  // Pressing m again removes the filter without advancing.
  assert.equal(pressM(fullTree), true);
  assert.deepEqual(getSetting(KEYS.filters), []);
  assert.deepEqual(advanced, ['next']);
  assert.equal(toasts.value.at(-1)?.kind, 'info');

  // Uses onAfterHideBrandModel when provided.
  applySetting(KEYS.filters, []);
  const afterBrandModel = [];
  const callbackTree = renderLotContent({
    row: rowOf(fullLot),
    onClose: () => {},
    onAfterHideBrandModel: result => afterBrandModel.push(result),
  });
  assert.equal(pressM(callbackTree), true);
  assert.deepEqual(afterBrandModel, [{ kind: 'brandModel', brand: 'DeWalt', model: 'DCD771' }]);

  // Falls back to an exact title regex filter when model, brand, or both are null.
  for (const [lot, expectedPattern] of [
    [noModelLot, '^Bit Set \\(20-Pc\\) \\+ Case$'],
    [noBrandLot, '^Generic \\[New\\]$'],
    [neitherLot, '^Mystery$'],
  ]) {
    applySetting(KEYS.filters, []);
    toasts.value = [];
    const moved = [];
    const tree = renderLotContent({
      row: rowOf(lot),
      onClose: () => moved.push('close'),
      onNext: () => moved.push('next'),
    });
    assert.equal(pressM(tree), true);
    assert.deepEqual(
      getSetting(KEYS.filters).map(({ title, brand, model }) => ({ title, brand, model })),
      [{ title: expectedPattern, brand: undefined, model: undefined }],
    );
    assert.deepEqual(moved, ['next']);
    assert.equal(toasts.value.at(-1)?.kind, 'info');

    // Pressing m again removes the exact title filter without advancing.
    assert.equal(pressM(tree), true);
    assert.deepEqual(getSetting(KEYS.filters), []);
    assert.deepEqual(moved, ['next']);
    assert.equal(toasts.value.at(-1)?.kind, 'info');
  }

  // Calls onAfterHideBrandModel with the exact title result on fallback.
  applySetting(KEYS.filters, []);
  const afterTitle = [];
  const titleCallbackTree = renderLotContent({
    row: rowOf(noModelLot),
    onClose: () => {},
    onAfterHideBrandModel: result => afterTitle.push(result),
  });
  assert.equal(pressM(titleCallbackTree), true);
  assert.deepEqual(afterTitle, [
    {
      kind: 'title',
      title: 'Bit Set (20-Pc) + Case',
      pattern: '^Bit Set \\(20-Pc\\) \\+ Case$',
    },
  ]);
});

test('LotCard hide button defaults to brand + model (or exact title) and Alt/Option+click hides by lot ID', t => {
  t.after(() => {
    applySetting(KEYS.filters, []);
    lots.value = new Map();
    lotBrands.value = new Map();
    lotModels.value = new Map();
    toasts.value = [];
  });

  const future = new Date(Date.now() + 3_600_000).toISOString();
  const fullLot = rawLot({
    id: 10,
    title: 'Saw',
    brand: 'Makita',
    model: 'XSH03Z',
    ends_at: future,
  });
  const cachedLot = rawLot({ id: 11, title: 'Driver', brand: null, model: null, ends_at: future });
  const missingModel = rawLot({
    id: 12,
    title: 'Blade (10")',
    brand: 'Makita',
    model: null,
    ends_at: future,
  });
  lots.value = new Map([
    [10, fullLot],
    [11, cachedLot],
    [12, missingModel],
  ]);
  lotBrands.value = new Map([[11, 'Milwaukee']]);
  lotModels.value = new Map([[11, '2853-20']]);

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
  const hideBtnOf = lot =>
    nodes(renderCard(rowOf(lot))).find(
      n => n.type === 'button' && n.props?.class?.includes('hide-btn'),
    );

  // Alt/Option+click toggles the single-lot hide rule.
  applySetting(KEYS.filters, []);
  hideBtnOf(fullLot).props.onClick({ altKey: true });
  assert.deepEqual(
    getSetting(KEYS.filters).map(r => r.lotId),
    [10],
  );
  hideBtnOf(fullLot).props.onClick({ altKey: true });
  assert.deepEqual(getSetting(KEYS.filters), []);

  // Plain click creates a brand + model rule without toggling lotId, and clicking again removes it.
  applySetting(KEYS.filters, []);
  toasts.value = [];
  hideBtnOf(fullLot).props.onClick({ altKey: false });
  assert.deepEqual(
    getSetting(KEYS.filters).map(({ brand, model }) => ({ brand, model })),
    [{ brand: 'Makita', model: 'XSH03Z' }],
  );
  assert.equal(toasts.value.at(-1)?.kind, 'info');
  assert.equal(
    hideBtnOf(fullLot).props['aria-label'],
    'Remove brand + model, or exact title filter',
  );
  hideBtnOf(fullLot).props.onClick({ altKey: false });
  assert.deepEqual(getSetting(KEYS.filters), []);
  assert.equal(toasts.value.at(-1)?.kind, 'info');

  // Plain click uses cached brand/model when lot fields are null.
  applySetting(KEYS.filters, []);
  toasts.value = [];
  hideBtnOf(cachedLot).props.onClick({ altKey: false });
  assert.deepEqual(
    getSetting(KEYS.filters).map(({ brand, model }) => ({ brand, model })),
    [{ brand: 'Milwaukee', model: '2853-20' }],
  );

  // Plain click falls back to an exact title filter when model or brand is missing, and clicking again removes it.
  applySetting(KEYS.filters, []);
  toasts.value = [];
  hideBtnOf(missingModel).props.onClick({ altKey: false });
  assert.deepEqual(
    getSetting(KEYS.filters).map(({ title, brand, model }) => ({ title, brand, model })),
    [{ title: '^Blade \\(10"\\)$', brand: undefined, model: undefined }],
  );
  assert.equal(toasts.value.at(-1)?.kind, 'info');
  hideBtnOf(missingModel).props.onClick({ altKey: false });
  assert.deepEqual(getSetting(KEYS.filters), []);
  assert.equal(toasts.value.at(-1)?.kind, 'info');
});

test('LotGroupCard Hide all button creates a brand + model filter or falls back to exact title', t => {
  t.after(() => {
    applySetting(KEYS.filters, []);
    lots.value = new Map();
    lotBrands.value = new Map();
    lotModels.value = new Map();
    toasts.value = [];
  });

  const future = new Date(Date.now() + 3_600_000).toISOString();
  const branded1 = rawLot({
    id: 20,
    title: 'Impact Driver',
    brand: 'DeWalt',
    model: 'DCF850',
    ends_at: future,
  });
  const branded2 = rawLot({
    id: 21,
    title: 'Impact Driver',
    brand: 'DeWalt',
    model: 'DCF850',
    ends_at: future,
  });
  const untitledModel1 = rawLot({
    id: 22,
    title: 'Socket Set (40-Pc)',
    brand: 'Kobalt',
    model: null,
    ends_at: future,
  });
  const untitledModel2 = rawLot({
    id: 23,
    title: 'Socket Set (40-Pc)',
    brand: 'Kobalt',
    model: null,
    ends_at: future,
  });
  lots.value = new Map([
    [20, branded1],
    [21, branded2],
    [22, untitledModel1],
    [23, untitledModel2],
  ]);

  const renderGroup = (title, groupLots) => {
    const groupRows = groupLots.map(rowOf);
    const vnode = h(LotGroupCard.type, {
      title,
      lead: groupRows[0],
      retailPrice: 100,
      rows: groupRows,
      isNew: () => false,
    });
    vnode.__c = new Component(vnode.props);
    vnode.__c.__h = [];
    options.__r(vnode);
    const tree = vnode.type(vnode.props);
    options.diffed(vnode);
    options.unmount?.(vnode);
    return tree;
  };
  const hideAllBtnOf = (title, groupLots) =>
    nodes(renderGroup(title, groupLots)).find(
      n => n.type === 'button' && n.props?.class?.includes('hide-all-chip'),
    );

  // Creates a brand + model filter when both are present, and clicking again removes it.
  applySetting(KEYS.filters, []);
  toasts.value = [];
  hideAllBtnOf('Impact Driver', [branded1, branded2]).props.onClick({});
  assert.deepEqual(
    getSetting(KEYS.filters).map(({ brand, model }) => ({ brand, model })),
    [{ brand: 'DeWalt', model: 'DCF850' }],
  );
  assert.equal(toasts.value.at(-1)?.kind, 'info');
  hideAllBtnOf('Impact Driver', [branded1, branded2]).props.onClick({});
  assert.deepEqual(getSetting(KEYS.filters), []);
  assert.equal(toasts.value.at(-1)?.kind, 'info');

  // Falls back to an exact title filter when brand or model is missing, and clicking again removes it.
  applySetting(KEYS.filters, []);
  toasts.value = [];
  hideAllBtnOf('Socket Set (40-Pc)', [untitledModel1, untitledModel2]).props.onClick({});
  assert.deepEqual(
    getSetting(KEYS.filters).map(({ title, brand, model }) => ({ title, brand, model })),
    [{ title: '^Socket Set \\(40-Pc\\)$', brand: undefined, model: undefined }],
  );
  assert.equal(toasts.value.at(-1)?.kind, 'info');
  hideAllBtnOf('Socket Set (40-Pc)', [untitledModel1, untitledModel2]).props.onClick({});
  assert.deepEqual(getSetting(KEYS.filters), []);
  assert.equal(toasts.value.at(-1)?.kind, 'info');
});
