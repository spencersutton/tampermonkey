import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { rawDetail } from './raw-lot.mjs';
import { createTestServer } from './vite.mjs';

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const vite = await createTestServer();
after(() => vite.close());
const {
  cachedDetail,
  cachedMetadata,
  invalidateDetail,
  loadDetail,
  loadMetadata,
  lotBrands,
  lotDescriptions,
  lotModels,
  lotQuantities,
  lots,
  syncMetadataFromCatalog,
  updateLot,
} = await vite.ssrLoadModule('/src/app/server/catalog.ts');
const { mergeCatalogLots } = await vite.ssrLoadModule('/src/app/logic/catalog.ts');
const { me } = await vite.ssrLoadModule('/src/app/server/auth.ts');
/** A detail as the catalog lists the lot: without the detail-only fields. */
// oxlint-disable-next-line no-unused-vars
const catalogLot = ({ description, brand, model, lot_fee, bid_history, similar, ...lot }) => lot;
const raw = (id, patch = {}) =>
  rawDetail({
    id,
    ends_at: '2030-01-01T00:00:00Z',
    images: [],
    version: 2,
    current_price: 20,
    bid_count: 1,
    next_min_increment: 21,
    description: 'Fresh description',
    brand: 'Acme',
    model: 'D1',
    lot_fee: 2,
    bid_history: [{ bidder_label: 'Bidder', amount: 20, is_you: false }],
    ...patch,
  });
const saved = {
  description: 'Saved description',
  brand: 'Acme',
  model: 'D1',
};
const lot = id => ({ id, auction_period: 'test' });

test('a live outbid during a max raise never flashes a losing standing', async t => {
  globalThis.location = new URL('http://localhost');
  const { onUserPublication } = await vite.ssrLoadModule('/src/app/server/live.ts');
  const { toasts } = await vite.ssrLoadModule('/src/app/server/toast.ts');
  const winning = { is_leading: true, your_max_bid: 30 };
  const current = catalogLot(raw(108, { has_bid: true, your_standing: winning }));
  lots.value = new Map([[108, current]]);
  const raised = { ...winning, your_max_bid: 40 };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(raw(108, { has_bid: true, your_standing: raised })),
  );
  const check = onUserPublication({ lot_id: 108, type: 'outbid' });
  assert.deepEqual(lots.peek().get(108).your_standing, winning);
  await check;
  assert.deepEqual(lots.peek().get(108).your_standing, raised);
  assert.deepEqual(toasts.peek(), []);
});

test('saved metadata arrives before live details, and live details only update changing fields', async t => {
  let live;
  const requests = [];
  t.mock.method(globalThis, 'fetch', url => {
    requests.push(url);
    if (url.startsWith('/api/lot-metadata?'))
      return Promise.resolve(Response.json({ metadata: saved }));
    return new Promise(resolve => {
      live = resolve;
    });
  });
  const current = catalogLot(raw(101, { version: 1, current_price: 10, title: 'DB Title' }));
  lots.value = new Map([[101, current]]);
  const metadata = loadMetadata(lot(101));
  assert.equal(loadMetadata(lot(101)), metadata, 'concurrent metadata requests are shared');
  const fresh = loadDetail(lot(101));
  assert.deepEqual(await metadata, saved);
  assert.equal(lots.peek().get(101), current);
  assert.equal(cachedDetail(101), undefined);
  assert.equal(cachedMetadata(101).description, 'Saved description');
  live(Response.json(raw(101, { title: 'Site Title', description: 'Fresh description' })));
  await fresh;
  assert.equal(cachedMetadata(101).description, 'Saved description');
  assert.equal(lotDescriptions.peek().get(101), 'Saved description');
  assert.equal(lots.peek().get(101).title, 'DB Title');
  assert.equal(lots.peek().get(101).current_price, 20);
  assert.equal(cachedDetail(101).bid_history.length, 1);
  assert.deepEqual(requests, ['/api/lot-metadata?id=101', '/backend/v1/auctions/lots/test/101/']);
});

test('auction expiry and bid invalidation retain reusable metadata but not stale bid history', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json(raw(102)));
  await loadDetail(lot(102));
  const item = cachedMetadata(102);
  const later = Temporal.Now.instant().add({ seconds: 121 });
  t.mock.method(Temporal.Now, 'instant', () => later);
  assert.equal(cachedDetail(102), undefined);
  assert.equal(await loadMetadata(lot(102)), item);
  invalidateDetail(102);
  assert.equal(cachedMetadata(102), item);
  assert.equal(cachedDetail(102), undefined);
});

test('new live versions bypass the short-lived auction cache and never roll prices backward', async t => {
  let version = 2;
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return Response.json(raw(103, { version }));
  });
  lots.value = new Map([[103, catalogLot(raw(103))]]);
  await loadDetail(lot(103));
  await loadDetail(lot(103));
  assert.equal(requests, 1);
  updateLot(103, { version: 3, current_price: 40 });
  assert.equal(cachedDetail(103), undefined);
  await loadDetail(lot(103));
  assert.equal(requests, 2);
  assert.equal(lots.peek().get(103).current_price, 40);
  assert.equal(cachedDetail(103), undefined);
  version = 4;
  await loadDetail(lot(103));
  assert.equal(cachedDetail(103).version, 4);
});

test('saved DB metadata always beats a concurrent live detail response', async t => {
  let resolveSaved;
  t.mock.method(globalThis, 'fetch', url =>
    url.startsWith('/api/')
      ? new Promise(resolve => {
          resolveSaved = resolve;
        })
      : Promise.resolve(Response.json(raw(104))),
  );
  const pending = loadMetadata(lot(104));
  await loadDetail(lot(104));
  resolveSaved(Response.json({ metadata: saved }));
  assert.equal((await pending).description, 'Saved description');
  assert.equal(cachedMetadata(104).description, 'Saved description');
  assert.equal(lotDescriptions.peek().get(104), 'Saved description');
});

test('catalog updates sync cached metadata and keep DB static fields over newer live versions', () => {
  const mine = catalogLot(
    raw(108, { version: 5, current_price: 55, bid_count: 9, title: 'Old Title' }),
  );
  const fresh = {
    ...catalogLot(raw(108, { version: 3, current_price: 20, bid_count: 2, title: 'DB Title' })),
    description: 'Updated DB description',
    brand: 'DB Brand',
    model: 'DB Model',
    quantity: 3,
  };
  const merged = mergeCatalogLots(
    new Map([[108, mine]]),
    { full: false, ids: null, lots: [fresh] },
    [],
  );
  assert.equal(merged.get(108).title, 'DB Title');
  assert.equal(merged.get(108).description, 'Updated DB description');
  assert.equal(merged.get(108).current_price, 55);
  assert.equal(merged.get(108).bid_count, 9);
  assert.equal(merged.get(108).version, 5);

  syncMetadataFromCatalog([
    {
      ...fresh,
      id: 104,
      description: 'Edited in DB',
      brand: 'Edited Brand',
      model: 'Edited Model',
      quantity: 2,
    },
  ]);
  assert.deepEqual(cachedMetadata(104), {
    description: 'Edited in DB',
    brand: 'Edited Brand',
    model: 'Edited Model',
    quantity: 2,
  });
});

test('partial catalog edits preserve missing fields and clear explicit nulls in both caches', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ metadata: saved }));
  await loadMetadata(lot(109));
  const descriptions = lotDescriptions.peek();
  syncMetadataFromCatalog([{ id: 109, brand: null, quantity: 2 }]);
  assert.deepEqual(cachedMetadata(109), { ...saved, brand: null, quantity: 2 });
  assert.equal(lotBrands.peek().get(109), null);
  assert.equal(lotQuantities.peek().get(109), 2);
  assert.equal(lotDescriptions.peek(), descriptions);
});

test('metadata errors are explicit, retryable, and do not erase saved details after a live refresh failure', async t => {
  let failCache = true;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.startsWith('/api/'))
      return failCache
        ? new Response('Unavailable', { status: 503 })
        : Response.json({ metadata: saved });
    throw new Error('Offline');
  });
  await assert.rejects(loadMetadata(lot(105)), /503/);
  failCache = false;
  await loadMetadata(lot(105));
  await assert.rejects(loadDetail(lot(105)), /Offline/);
  assert.equal(cachedMetadata(105).description, 'Saved description');
  assert.equal(cachedDetail(105), undefined);
});

test('login changes invalidate auction data and late requests without losing static details', async t => {
  const replies = [];
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => replies.push(resolve)));
  const initial = loadDetail(lot(106));
  await new Promise(resolve => setImmediate(resolve));
  replies.shift()(Response.json(raw(106)));
  await initial;
  const item = cachedMetadata(106);
  me.value = { app: { locked: false, password: false }, site: { loggedIn: true }, version: 'test' };
  assert.equal(cachedDetail(106), undefined);
  assert.equal(cachedMetadata(106), item);
  const old = loadDetail(lot(106));
  await new Promise(resolve => setImmediate(resolve));
  me.value = { ...me.peek(), site: { loggedIn: false } };
  replies.shift()(
    Response.json(raw(106, { your_standing: { is_leading: true, your_max_bid: 100 } })),
  );
  await old;
  assert.equal(cachedDetail(106), undefined, 'an old account response cannot repopulate the cache');
});

test('loadDetail handles null brand and model from the site API and parses quantity', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(
      raw(107, { brand: null, model: null, description: 'Quantity: 4,\n\nPack of 4.' }),
    ),
  );
  const detail = await loadDetail(lot(107));
  assert.equal(detail.brand, null);
  assert.equal(detail.model, null);
  assert.equal(lotBrands.peek().get(107), null);
  assert.equal(lotModels.peek().get(107), null);
  assert.equal(lotQuantities.peek().get(107), 4);
  assert.equal(cachedMetadata(107).brand, null);
  assert.equal(cachedMetadata(107).quantity, 4);
});
