import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { Component, h, options } from 'preact';

import { createTestServer } from './vite.mjs';

const vite = await createTestServer();
after(() => vite.close());
const { applySettingPatch, diffSetting, isSettingPatch } = await vite.ssrLoadModule(
  '/src/shared/settingPatch.ts',
);
const { KEYS: SHARED_KEYS } = await vite.ssrLoadModule('/src/shared/keys.ts');
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
};

async function setup(t, values = {}) {
  const storage = new Map([
    ['tlx:filters', JSON.stringify([{ id: 'stale', title: 'stale-local' }])],
    [
      'tlx:tlxSavedSearches',
      JSON.stringify([{ id: 'old', lastViewedAt: '1970-01-01T00:00:00.123Z' }]),
    ],
    ['tlx:tlxCustomCategories', JSON.stringify([{ name: 'Stale', types: ['drill'] }])],
    ['tlx:tlxView', JSON.stringify({ search: 'local view' })],
  ]);
  const reads = [],
    writes = [],
    requests = [],
    callbacks = [];
  globalThis.localStorage = {
    getItem(key) {
      reads.push(key);
      return storage.get(key) ?? null;
    },
    setItem(key, value) {
      writes.push(key);
      storage.set(key, value);
    },
  };
  globalThis.window = {
    addEventListener() {},
    setInterval: () => 0,
    setTimeout(fn) {
      callbacks.push(fn);
      return 1;
    },
  };
  globalThis.document = { visibilityState: 'visible', addEventListener() {} };
  globalThis.location = { protocol: 'http:', host: 'localhost' };
  const status = {
    now: Date.now(),
    nextPullAt: Date.now(),
    meta: { fetchedAt: 0 },
    progress: null,
    error: null,
  };
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    requests.push({ path, method: init.method, body: init.body && JSON.parse(init.body) });
    if (path.startsWith('/api/catalog?'))
      return Response.json({ ...status, seq: 1, full: true, ids: null, lots: [] });
    if (path === '/api/settings' && init.method === 'PUT') {
      const saved = {};
      for (const [key, patch] of Object.entries(JSON.parse(init.body).patches)) {
        saved[key] = values[key] = applySettingPatch(key, values[key], patch);
      }
      return Response.json({ rev: 1, values: saved });
    }
    if (path === '/api/settings') return Response.json({ values });
    throw new Error(`Unexpected request: ${path}`);
  });
  vite.moduleGraph.invalidateAll();
  const settings = await vite.ssrLoadModule('/src/app/server/settings.ts');
  const keys = await vite.ssrLoadModule('/src/shared/keys.ts');
  const source = await vite.ssrLoadModule('/src/app/server/source.ts');
  return { vite, settings, ...keys, source, storage, reads, writes, requests, callbacks };
}

test('shared settings never read or write localStorage, while browser-only UI state still does', async t => {
  const { settings, SERVER_KEYS, KEYS, reads, writes, storage } = await setup(t);
  const { DEFAULTS } = settings;
  for (const key of SERVER_KEYS) {
    assert.deepEqual(settings.getSetting(key), DEFAULTS[key]);
    settings.applySetting(key, DEFAULTS[key]);
  }
  assert.deepEqual(reads, []);
  assert.deepEqual(writes, []);
  assert.deepEqual(settings.getSetting(KEYS.view), { search: 'local view' });
  settings.setSetting(KEYS.view, { search: 'new local view' });
  assert.deepEqual(JSON.parse(storage.get(`tlx:${KEYS.view}`)), { search: 'new local view' });
});

test('startup uses server values and defaults without uploading stale browser settings', async t => {
  const { settings, source, KEYS, reads, writes, requests } = await setup(t, {
    filters: [],
    tlxSyncMinutes: 15,
    tlxSavedSearches: [{ id: 'server', name: 'Server', lastViewedAt: 456 }],
    tlxView: { search: 'must stay browser-local' },
  });
  source.startCatalog();
  await source.settingsReady;
  assert.equal(source.settingsLoaded.value, true);
  assert.deepEqual(settings.getSetting(KEYS.filters), []);
  assert.equal(settings.getSetting(KEYS.syncMinutes), 15);
  assert.equal(settings.getSetting(KEYS.savedSearches)[0].lastViewedAt, 456);
  assert.deepEqual(settings.getSetting(KEYS.view), { search: 'local view' });
  assert.deepEqual(reads, [`tlx:${KEYS.view}`]);
  assert.deepEqual(writes, []);
  assert.deepEqual(
    requests.map(({ method, path }) => [method, path]),
    [
      ['GET', '/api/catalog?since=0'],
      ['GET', '/api/settings'],
    ],
  );
});

test('edits save directly to the server with timestamps encoded and no local copy', async t => {
  const values = { filters: [] };
  const { settings, source, KEYS, writes, requests } = await setup(t, values);
  source.startCatalog();
  await source.settingsReady;
  const drill = { id: 'f1', title: 'drill' };
  const saw = { id: 'f2', title: 'saw' };
  settings.setSetting(KEYS.filters, [drill]);
  settings.setSetting(KEYS.syncMinutes, 15);
  settings.setSetting(KEYS.savedSearches, [
    { id: 'new', name: 'New', view: {}, lastViewedAt: 456 },
  ]);
  await settle();
  assert.deepEqual(values.filters, [drill]);
  assert.equal(values.tlxSyncMinutes, 15);
  assert.equal(values.tlxSavedSearches[0].lastViewedAt, 456);
  assert.equal(requests.filter(({ method }) => method === 'PUT').length, 3);
  // Settings saved together go in one request.
  settings.setSettings([
    [KEYS.filters, [saw]],
    [KEYS.syncMinutes, 30],
  ]);
  await settle();
  assert.deepEqual(values.filters, [saw]);
  assert.equal(values.tlxSyncMinutes, 30);
  assert.deepEqual(requests.filter(({ method }) => method === 'PUT').at(-1).body, {
    patches: {
      filters: { put: [['f2', saw]], remove: ['f1'] },
      tlxSyncMinutes: { value: 30 },
    },
  });
  assert.equal(requests.filter(({ method }) => method === 'PUT').length, 4);
  assert.deepEqual(writes, []);
});

test('saves send only the change, so edits made meanwhile on another device survive', async t => {
  const a = { id: 'a', title: 'a' };
  const b = { id: 'b', title: 'b' };
  const c = { id: 'c', title: 'c' };
  const lot1 = { id: 'lot:1', lotId: 1 };
  const lot2 = { id: 'lot:2', lotId: 2 };
  const values = { filters: [a, lot1] };
  const { settings, source, KEYS, requests } = await setup(t, values);
  source.startCatalog();
  await source.settingsReady;
  // Another device adds rule b and hides lot 2 before this tab hears about it.
  values.filters = [a, lot1, b, lot2];
  settings.setSetting(KEYS.filters, [a, c]);
  await settle();
  assert.deepEqual(values.filters, [a, b, lot2, c]);
  assert.deepEqual(settings.getSetting(KEYS.filters), [a, b, lot2, c]);
  const bodies = requests.filter(({ method }) => method === 'PUT').map(({ body }) => body);
  assert.deepEqual(bodies, [{ patches: { filters: { put: [['c', c]], remove: ['lot:1'] } } }]);
});

test('queued edits preserve additions and removals merged from another device', async t => {
  const old = { id: 'old', title: 'old' };
  const phone = { id: 'phone', title: 'phone' };
  const first = { id: 'first', title: 'first' };
  const second = { id: 'second', title: 'second' };
  const values = { filters: [old] };
  const { settings, source, KEYS } = await setup(t, values);
  source.startCatalog();
  await source.settingsReady;
  values.filters = [phone];
  settings.setSetting(KEYS.filters, [old, first]);
  settings.setSetting(KEYS.filters, [old, first, second]);
  await settle();
  assert.deepEqual(values.filters, [phone, first, second]);
  assert.deepEqual(settings.getSetting(KEYS.filters), values.filters);
});

test('an older settings poll cannot overwrite a completed save', async t => {
  const phone = { id: 'phone', title: 'phone' };
  const local = { id: 'local', title: 'local' };
  const { settings, source, KEYS, callbacks } = await setup(t, { filters: [] });
  source.startCatalog();
  await source.settingsReady;
  await settle();
  const poll = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    if (path.startsWith('/api/catalog?')) {
      return Response.json({ meta: {}, seq: 1, settingsRev: 1, lots: [] });
    }
    if (init.method === 'PUT') {
      return Response.json({ rev: 2, values: { filters: [phone, local] } });
    }
    return poll.promise;
  });
  callbacks.shift()();
  await settle();
  settings.setSetting(KEYS.filters, [local]);
  await settle();
  poll.resolve(Response.json({ rev: 1, values: { filters: [phone] } }));
  await settle();
  assert.deepEqual(settings.getSetting(KEYS.filters), [phone, local]);
});

test('failed saves show an explicit error and are not silently queued or persisted locally', async t => {
  const { settings, source, KEYS, writes, callbacks, vite } = await setup(t, { filters: [] });
  source.startCatalog();
  await source.settingsReady;
  await settle();
  let saves = 0;
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    if (path === '/api/settings' && init.method === 'PUT') {
      saves++;
      return Response.json({ error: 'Database unavailable' }, { status: 500 });
    }
    if (path.startsWith('/api/catalog?')) {
      return Response.json({
        now: Date.now(),
        nextPullAt: Date.now(),
        meta: { fetchedAt: 0 },
        progress: null,
        error: null,
        seq: 1,
        full: true,
        lots: [],
      });
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  t.mock.method(globalThis, 'setTimeout', () => 1);
  settings.setSetting(KEYS.filters, [{ id: 'f1', title: 'drill' }]);
  await settle();
  const { Toasts } = await vite.ssrLoadModule('/src/app/ui/Toasts.tsx');
  const vnode = h(Toasts, {});
  vnode.__c = new Component(vnode.props);
  vnode.__c.__h = [];
  options.__r(vnode);
  const tree = vnode.type(vnode.props);
  assert.match(
    tree.props.children[0].props.children,
    /Couldn’t save filters: Database unavailable.*not been saved/,
  );
  callbacks.shift()();
  await settle();
  assert.equal(saves, 1);
  assert.deepEqual(writes, []);
});

test('failed startup leaves settings unready and retries the server instead of using browser copies', async t => {
  const { source, settings, KEYS, callbacks, vite } = await setup(t);
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async path => {
    if (path.startsWith('/api/catalog?')) {
      return Response.json({
        now: Date.now(),
        nextPullAt: Date.now(),
        meta: { fetchedAt: 0 },
        progress: null,
        error: null,
        seq: 1,
        full: true,
        lots: [],
      });
    }
    if (path === '/api/settings') {
      attempts++;
      return attempts === 1
        ? Response.json({ error: 'Settings unavailable' }, { status: 503 })
        : Response.json({ values: { filters: [] } });
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  source.startCatalog();
  await settle();
  const { error } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
  assert.equal(source.settingsLoaded.value, false);
  assert.equal(error.value, 'Settings unavailable');
  assert.deepEqual(settings.getSetting(KEYS.filters), []);
  callbacks.shift()();
  await source.settingsReady;
  assert.equal(source.settingsLoaded.value, true);
  assert.equal(attempts, 2);
});

test('subsequent polls sync remote setting updates and serialize per-key writes without churning detail maps', async t => {
  const { source, settings, KEYS, callbacks, vite } = await setup(t);
  let serverRev = 1;
  const initial = { id: 'initial', title: 'initial' };
  const fromPhone = { id: 'from-phone', title: 'from-phone' };
  const first = { id: 'first', title: 'first' };
  const second = { id: 'second', title: 'second' };
  let remoteFilters = [initial];
  let releaseFirstPut;
  const putOrder = [];
  const settingsCalls = [];
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    if (path.startsWith('/api/catalog?')) {
      return Response.json({
        now: Date.now(),
        nextPullAt: Date.now(),
        meta: { fetchedAt: 0 },
        progress: null,
        error: null,
        seq: 1,
        settingsRev: serverRev,
        full: false,
        ids: [],
        lots: [],
      });
    }
    if (path === '/api/settings' && init.method === 'PUT') {
      const { filters: patch } = JSON.parse(init.body).patches;
      const value = applySettingPatch('filters', remoteFilters, patch);
      putOrder.push(['start', value]);
      if (putOrder.length === 1) {
        await new Promise(r => (releaseFirstPut = r));
      }
      serverRev += 1;
      remoteFilters = value;
      putOrder.push(['end', value]);
      return Response.json({ rev: serverRev, values: { filters: value } });
    }
    if (path === '/api/settings' || path.startsWith('/api/settings?')) {
      settingsCalls.push(path);
      return Response.json({ rev: serverRev, values: { filters: remoteFilters } });
    }
    throw new Error(`Unexpected request: ${path}`);
  });

  const { lotBrands, lotModels, lotDescriptions, lotQuantities } = await vite.ssrLoadModule(
    '/src/app/server/catalog.ts',
  );
  source.startCatalog();
  await source.settingsReady;
  await settle();
  assert.deepEqual(settings.getSetting(KEYS.filters), [initial]);
  assert.deepEqual(settingsCalls, ['/api/settings']);

  // Idle poll (same settingsRev, empty lots) keeps detail map references and skips /api/settings.
  const brandsBefore = lotBrands.peek();
  const modelsBefore = lotModels.peek();
  const descsBefore = lotDescriptions.peek();
  const qtysBefore = lotQuantities.peek();
  callbacks.shift()();
  await settle();
  assert.equal(lotBrands.peek(), brandsBefore);
  assert.equal(lotModels.peek(), modelsBefore);
  assert.equal(lotDescriptions.peek(), descsBefore);
  assert.equal(lotQuantities.peek(), qtysBefore);
  assert.deepEqual(settingsCalls, ['/api/settings']);

  // Remote change on another device bumps settingsRev -> next poll pulls incremental settings.
  serverRev = 2;
  remoteFilters = [fromPhone];
  callbacks.shift()();
  await settle();
  assert.deepEqual(settingsCalls, ['/api/settings', '/api/settings?since=1']);
  assert.deepEqual(settings.getSetting(KEYS.filters), [fromPhone]);

  // Rapid local writes to the same key serialize strictly in order.
  settings.setSetting(KEYS.filters, [first]);
  settings.setSetting(KEYS.filters, [second]);
  await settle();
  assert.deepEqual(putOrder, [['start', [first]]]);
  releaseFirstPut();
  await settle();
  assert.deepEqual(putOrder, [
    ['start', [first]],
    ['end', [first]],
    ['start', [second]],
    ['end', [second]],
  ]);
  assert.deepEqual(remoteFilters, [second]);
});

test('IndexedDB cache rejects old schema versions or snapshots missing any SERVER_KEYS', async t => {
  let cachedRecord = null;
  const origIndexedDB = globalThis.indexedDB;
  t.after(() => {
    globalThis.indexedDB = origIndexedDB;
  });
  globalThis.indexedDB = {
    open() {
      const req = {};
      queueMicrotask(() => {
        req.result = {
          objectStoreNames: { contains: () => true },
          transaction() {
            const tx = {
              objectStore() {
                return {
                  get() {
                    const getReq = {};
                    queueMicrotask(() => {
                      getReq.result = cachedRecord;
                      getReq.onsuccess?.();
                    });
                    return getReq;
                  },
                  put(val) {
                    cachedRecord = val;
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                  delete() {
                    cachedRecord = null;
                    queueMicrotask(() => tx.oncomplete?.());
                  },
                };
              },
            };
            return tx;
          },
        };
        req.onsuccess?.();
      });
      return req;
    },
  };

  const serverRule = { id: 'f1', title: 'gold' };
  const baseCache = {
    v: 2,
    seq: 5,
    fetchedAt: 1000,
    lots: [{ id: 1, title: 'Lot 1', images: [] }],
    settingsRev: 10,
    brandRatings: [],
  };

  // Missing `filters` in v2 cache (or stale v1 cache) must NOT hydrate [] at settingsRev 10.
  for (const stale of [
    { ...baseCache, v: 1, settings: { filterWords: ['old'] } },
    {
      ...baseCache,
      v: 2,
      settings: {
        filterEnabled: true,
        removeFiltered: false,
        tlxSyncMinutes: 5,
        tlxSavedSearches: [],
        tlxCustomCategories: [],
      },
    },
  ]) {
    cachedRecord = stale;
    const { source, settings, KEYS, requests } = await setup(t, { filters: [serverRule] });
    t.mock.method(globalThis, 'fetch', async (path, init) => {
      requests.push({ path, method: init.method });
      if (path.startsWith('/api/catalog?')) {
        return Response.json({
          now: Date.now(),
          nextPullAt: Date.now(),
          meta: { fetchedAt: 0 },
          progress: null,
          error: null,
          seq: 5,
          settingsRev: 10,
          full: true,
          ids: null,
          lots: [],
        });
      }
      if (path === '/api/settings') {
        return Response.json({ rev: 10, values: { filters: [serverRule] } });
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    source.startCatalog();
    await source.settingsReady;
    assert.deepEqual(settings.getSetting(KEYS.filters), [serverRule]);
    assert.ok(requests.some(r => r.path === '/api/settings'));
  }
});

test('catalog polling and manual refresh preserve the visible pull status', async t => {
  const { source, vite } = await setup(t);
  const { error, fetchedAt, loaded, progress } = await vite.ssrLoadModule(
    '/src/app/server/catalog.ts',
  );
  const now = Date.now();
  const status = {
    now,
    nextPullAt: now + 60_000,
    meta: { fetchedAt: 12_000, pullStartedAt: 10_000, count: 3, authed: false },
    progress: null,
    error: null,
  };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    requests.push([path, init.method]);
    if (path === '/api/catalog?since=0')
      return Response.json({ ...status, seq: 1, full: true, ids: null, lots: [] });
    if (path === '/api/settings') return Response.json({ rev: 0, values: {} });
    if (path === '/api/pull') return Response.json({ ...status, progress: { done: 2, total: 3 } });
    throw new Error(`Unexpected request: ${path}`);
  });

  source.startCatalog();
  await source.settingsReady;
  assert.equal(loaded.peek(), true);
  assert.equal(fetchedAt.peek(), 12_000);
  assert.equal(progress.peek(), null);
  assert.equal(error.peek(), null);
  assert.ok(source.nextPullAt() > now);
  await source.pullCatalog();
  assert.deepEqual(progress.peek(), { done: 2, total: 3 });
  assert.deepEqual(requests, [
    ['/api/catalog?since=0', 'GET'],
    ['/api/settings', 'GET'],
    ['/api/pull', 'POST'],
  ]);
});

test('forceResync reloads the full catalog, settings, brand ratings, and reviews', async t => {
  const { source, settings, KEYS, vite } = await setup(t);
  const { brandRatings, lots } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
  const { itemReviews } = await vite.ssrLoadModule('/src/app/server/reviews.ts');
  const { rawLot } = await import('./raw-lot.mjs');
  const status = {
    now: Date.now(),
    nextPullAt: Date.now() + 60_000,
    meta: { fetchedAt: 12_000 },
    progress: null,
    error: null,
  };
  let retail = 100;
  let remoteFilters = [];
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    requests.push([path, init.method]);
    if (path.startsWith('/api/catalog?')) {
      return Response.json({
        ...status,
        seq: 1,
        settingsRev: 1,
        full: true,
        ids: null,
        lots: [rawLot({ id: 7, estimated_retail_price: retail })],
      });
    }
    if (path === '/api/settings') {
      return Response.json({ rev: 1, values: { filters: remoteFilters } });
    }
    if (path === '/api/brand-ratings') {
      return Response.json([{ name: 'Shark', rating: 4, notes: 'Good' }]);
    }
    if (path === '/api/reviews') {
      return Response.json({
        enabled: true,
        reviews: {
          'shark\nhp302': {
            rating: 4.6,
            reviewCount: 42,
            url: 'https://example.com/hp302',
            source: 'Example',
            fetchedAt: 1000,
          },
        },
        fallbacks: {},
      });
    }
    throw new Error(`Unexpected request: ${path}`);
  });

  source.startCatalog();
  await source.settingsReady;
  assert.equal(lots.peek().get(7)?.estimated_retail_price, 100);

  retail = 35;
  remoteFilters = [{ id: 'f1', title: 'broken' }];
  requests.length = 0;
  await source.forceResync();

  assert.equal(lots.peek().get(7)?.estimated_retail_price, 35);
  assert.deepEqual(settings.getSetting(KEYS.filters), remoteFilters);
  assert.equal(brandRatings.peek().get('shark'), 4);
  assert.equal(itemReviews.peek().get('shark\nhp302')?.rating, 4.6);
  assert.deepEqual(requests.map(([p]) => p).sort(), [
    '/api/brand-ratings',
    '/api/catalog?since=0&force=1',
    '/api/reviews',
    '/api/settings',
  ]);
});

const mergePatch = (key, base, mine, theirs) =>
  applySettingPatch(key, theirs, diffSetting(key, base, mine));

test('unified filters merge by rule id across devices', () => {
  const r = (id, props) => ({ id, ...props });
  const base = [r('lot:1', { lotId: 1 }), r('lot:2', { lotId: 2 }), r('f1', { title: 'drill' })];
  const mine = [
    r('lot:1', { lotId: 1 }),
    r('f1', { title: 'drill', brand: 'Acme' }),
    r('lot:3', { lotId: 3 }),
  ];
  const theirs = [
    r('lot:1', { lotId: 1 }),
    r('lot:2', { lotId: 2 }),
    r('f1', { title: 'drill' }),
    r('lot:4', { lotId: 4 }),
  ];
  assert.deepEqual(mergePatch(SHARED_KEYS.filters, base, mine, theirs), [
    r('lot:1', { lotId: 1 }),
    r('f1', { title: 'drill', brand: 'Acme' }),
    r('lot:4', { lotId: 4 }),
    r('lot:3', { lotId: 3 }),
  ]);
});

test('lists merge by id, keeping order and putting new entries last', () => {
  const s = (id, name) => ({ id, name, view: {}, lastViewedAt: 0 });
  const base = [s('a', 'A'), s('b', 'B'), s('c', 'C')];
  const mine = [s('a', 'A2'), s('c', 'C'), s('e', 'E')];
  const theirs = [s('a', 'A'), s('b', 'B'), s('c', 'C3'), s('d', 'D')];
  assert.deepEqual(mergePatch(SHARED_KEYS.savedSearches, base, mine, theirs), [
    s('a', 'A2'),
    s('c', 'C3'),
    s('d', 'D'),
    s('e', 'E'),
  ]);
  const cats = mergePatch(
    SHARED_KEYS.customCategories,
    [{ name: 'Saws', types: ['saw'] }],
    [{ name: 'Saws', types: ['saw', 'jigsaw'] }],
    [
      { name: 'Saws', types: ['saw'] },
      { id: 'x', name: 'Drills', types: ['drill'] },
    ],
  );
  assert.deepEqual(cats, [
    { name: 'Saws', types: ['saw', 'jigsaw'] },
    { id: 'x', name: 'Drills', types: ['drill'] },
  ]);
});

test('other settings are replaced whole, and unchanged ones send nothing', () => {
  assert.deepEqual(diffSetting(SHARED_KEYS.syncMinutes, 5, 10), { value: 10 });
  assert.equal(applySettingPatch(SHARED_KEYS.syncMinutes, 5, { value: 10 }), 10);
  const rule = { id: 'f1', title: 'a' };
  assert.equal(diffSetting(SHARED_KEYS.filters, [rule], [rule]), null);
  assert.deepEqual(diffSetting(SHARED_KEYS.filters, undefined, [rule]), {
    put: [['f1', rule]],
    remove: [],
  });
  assert.deepEqual(
    applySettingPatch(SHARED_KEYS.filters, undefined, {
      put: [['lot:7', { id: 'lot:7', lotId: 7 }]],
      remove: [],
    }),
    [{ id: 'lot:7', lotId: 7 }],
  );
});

test('patch bodies are validated', () => {
  assert.ok(isSettingPatch({ value: 1 }));
  assert.ok(isSettingPatch({ put: [['a', 1]], remove: ['b'] }));
  for (const bad of [null, 1, {}, { put: [['a']], remove: [] }, { put: [], remove: [1] }]) {
    assert.equal(isSettingPatch(bad), false, JSON.stringify(bad));
  }
});
