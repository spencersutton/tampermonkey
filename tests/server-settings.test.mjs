import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { Component, h, options } from 'preact';

import { createTestServer } from './vite.mjs';

const servers = [];
after(() => Promise.all(servers.map(server => server.close())));
const patchServer = await createTestServer();
servers.push(patchServer);
const { applySettingPatch } = await patchServer.ssrLoadModule('/src/shared/settingPatch.ts');
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
};

async function setup(t, values = {}) {
  const storage = new Map([
    ['tlx:filterWords', JSON.stringify(['stale-local'])],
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
  const vite = await createTestServer();
  servers.push(vite);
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
    filterWords: [],
    tlxSyncMinutes: 15,
    tlxSavedSearches: [{ id: 'server', name: 'Server', lastViewedAt: 456 }],
    tlxView: { search: 'must stay browser-local' },
  });
  source.startCatalog();
  await source.settingsReady;
  assert.equal(source.settingsLoaded.value, true);
  assert.deepEqual(settings.getSetting(KEYS.words), []);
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
  const values = { filterWords: [] };
  const { settings, source, KEYS, writes, requests } = await setup(t, values);
  source.startCatalog();
  await source.settingsReady;
  settings.setSetting(KEYS.words, ['drill']);
  settings.setSetting(KEYS.syncMinutes, 15);
  settings.setSetting(KEYS.savedSearches, [
    { id: 'new', name: 'New', view: {}, lastViewedAt: 456 },
  ]);
  await settle();
  assert.deepEqual(values.filterWords, ['drill']);
  assert.equal(values.tlxSyncMinutes, 15);
  assert.equal(values.tlxSavedSearches[0].lastViewedAt, 456);
  assert.equal(requests.filter(({ method }) => method === 'PUT').length, 3);
  // Settings saved together go in one request.
  settings.setSettings([
    [KEYS.words, ['saw']],
    [KEYS.syncMinutes, 30],
  ]);
  await settle();
  assert.deepEqual(values.filterWords, ['saw']);
  assert.equal(values.tlxSyncMinutes, 30);
  assert.deepEqual(requests.filter(({ method }) => method === 'PUT').at(-1).body, {
    patches: {
      filterWords: { put: [['saw', 'saw']], remove: ['drill'] },
      tlxSyncMinutes: { value: 30 },
    },
  });
  assert.equal(requests.filter(({ method }) => method === 'PUT').length, 4);
  assert.deepEqual(writes, []);
});

test('saves send only the change, so edits made meanwhile on another device survive', async t => {
  const values = { filterWords: ['a'], hiddenLots: { 1: { ts: 1 } } };
  const { settings, source, KEYS, requests } = await setup(t, values);
  source.startCatalog();
  await source.settingsReady;
  // Another device adds a word and hides a lot before this tab hears about it.
  values.filterWords = ['a', 'b'];
  values.hiddenLots = { 1: { ts: 1 }, 2: { ts: 2 } };
  settings.setSetting(KEYS.words, ['a', 'c']);
  settings.setSetting(KEYS.hidden, {});
  await settle();
  assert.deepEqual(values.filterWords.toSorted(), ['a', 'b', 'c']);
  assert.deepEqual(values.hiddenLots, { 2: { ts: 2 } });
  assert.deepEqual(settings.getSetting(KEYS.words).toSorted(), ['a', 'b', 'c']);
  assert.deepEqual(settings.getSetting(KEYS.hidden), { 2: { ts: 2 } });
  const bodies = requests.filter(({ method }) => method === 'PUT').map(({ body }) => body);
  assert.deepEqual(bodies, [
    { patches: { filterWords: { put: [['c', 'c']], remove: [] } } },
    { patches: { hiddenLots: { put: [], remove: ['1'] } } },
  ]);
});

test('queued edits preserve additions and removals merged from another device', async t => {
  const values = { filterWords: ['old'] };
  const { settings, source, KEYS } = await setup(t, values);
  source.startCatalog();
  await source.settingsReady;
  values.filterWords = ['phone'];
  settings.setSetting(KEYS.words, ['old', 'first']);
  settings.setSetting(KEYS.words, ['old', 'first', 'second']);
  await settle();
  assert.deepEqual(values.filterWords, ['phone', 'first', 'second']);
  assert.deepEqual(settings.getSetting(KEYS.words), values.filterWords);
});

test('an older settings poll cannot overwrite a completed save', async t => {
  const { settings, source, KEYS, callbacks } = await setup(t, { filterWords: [] });
  source.startCatalog();
  await source.settingsReady;
  await settle();
  const poll = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    if (path.startsWith('/api/catalog?')) {
      return Response.json({ meta: {}, seq: 1, settingsRev: 1, lots: [] });
    }
    if (init.method === 'PUT') {
      return Response.json({ rev: 2, values: { filterWords: ['phone', 'local'] } });
    }
    return poll.promise;
  });
  callbacks.shift()();
  await settle();
  settings.setSetting(KEYS.words, ['local']);
  await settle();
  poll.resolve(Response.json({ rev: 1, values: { filterWords: ['phone'] } }));
  await settle();
  assert.deepEqual(settings.getSetting(KEYS.words), ['phone', 'local']);
});

test('failed saves show an explicit error and are not silently queued or persisted locally', async t => {
  const { settings, source, KEYS, writes, callbacks, vite } = await setup(t, { filterWords: [] });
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
  settings.setSetting(KEYS.words, ['drill']);
  await settle();
  const { Toasts } = await vite.ssrLoadModule('/src/app/ui/Toasts.tsx');
  const vnode = h(Toasts, {});
  vnode.__c = new Component(vnode.props);
  vnode.__c.__h = [];
  options.__r(vnode);
  const tree = vnode.type(vnode.props);
  assert.match(
    tree.props.children[0].props.children,
    /Couldn’t save filterWords: Database unavailable.*not been saved/,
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
        : Response.json({ values: { filterWords: [] } });
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  source.startCatalog();
  await settle();
  const { error } = await vite.ssrLoadModule('/src/app/server/catalog.ts');
  assert.equal(source.settingsLoaded.value, false);
  assert.equal(error.value, 'Settings unavailable');
  assert.deepEqual(settings.getSetting(KEYS.words), []);
  callbacks.shift()();
  await source.settingsReady;
  assert.equal(source.settingsLoaded.value, true);
  assert.equal(attempts, 2);
});

test('subsequent polls sync remote setting updates and serialize per-key writes without churning detail maps', async t => {
  const { source, settings, KEYS, callbacks, vite } = await setup(t);
  let serverRev = 1;
  let remoteWords = ['initial'];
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
      const { filterWords: patch } = JSON.parse(init.body).patches;
      const value = applySettingPatch('filterWords', remoteWords, patch);
      putOrder.push(['start', value]);
      if (putOrder.length === 1) {
        await new Promise(r => (releaseFirstPut = r));
      }
      serverRev += 1;
      remoteWords = value;
      putOrder.push(['end', value]);
      return Response.json({ rev: serverRev, values: { filterWords: value } });
    }
    if (path === '/api/settings' || path.startsWith('/api/settings?')) {
      settingsCalls.push(path);
      return Response.json({ rev: serverRev, values: { filterWords: remoteWords } });
    }
    throw new Error(`Unexpected request: ${path}`);
  });

  const { lotBrands, lotModels, lotDescriptions, lotQuantities } = await vite.ssrLoadModule(
    '/src/app/server/catalog.ts',
  );
  source.startCatalog();
  await source.settingsReady;
  await settle();
  assert.deepEqual(settings.getSetting(KEYS.words), ['initial']);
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
  remoteWords = ['from-phone'];
  callbacks.shift()();
  await settle();
  assert.deepEqual(settingsCalls, ['/api/settings', '/api/settings?since=1']);
  assert.deepEqual(settings.getSetting(KEYS.words), ['from-phone']);

  // Rapid local writes to the same key serialize strictly in order.
  settings.setSetting(KEYS.words, ['first']);
  settings.setSetting(KEYS.words, ['second']);
  await settle();
  assert.deepEqual(putOrder, [['start', ['first']]]);
  releaseFirstPut();
  await settle();
  assert.deepEqual(putOrder, [
    ['start', ['first']],
    ['end', ['first']],
    ['start', ['second']],
    ['end', ['second']],
  ]);
  assert.deepEqual(remoteWords, ['second']);
});
