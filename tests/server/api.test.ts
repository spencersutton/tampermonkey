import { describe, expect, test } from 'bun:test';

// This server's own /api endpoints.
import { rawLot } from '../raw-lot.mjs';
import { setup } from './harness';
import { testDb } from './pg';

testDb();

const lot = (id: number, title = 'Drill', fields: Partial<Lot> = {}): Lot => ({
  ...rawLot({ id, title }),
  ...fields,
});

test('brand management protects edits, preserves original spellings and respects pinned lots', async () => {
  const { request, send, store } = await setup();
  const edit = (body: unknown) => send('PUT', '/api/brands', body);
  expect((await request('/api/brands', { method: 'PUT' })).status).toBe(403);
  await store.replaceAll([lot(1), lot(2)]);
  for (const id of [1, 2]) await store.saveLotDetail({ id, brand: 'Acm&amp;e' });
  await store.replaceAll([lot(1)]);
  const source = 'Acm&amp;e';
  const create = { action: 'create', name: 'Acme' };
  const { id: target } = await (await edit(create)).json();
  expect((await edit(create)).status).toBe(400);
  const rate = { action: 'rate', target, rating: 4, notes: 'Reliable' };
  expect((await edit(rate)).status).toBe(200);
  expect((await edit({ ...rate, rating: 6 })).status).toBe(400);
  expect(await store.brandRatings()).toEqual([{ name: 'Acme', rating: 4, notes: 'Reliable' }]);
  const pin = { action: 'pin', source, target, lotIds: [2] };
  expect((await edit({ ...pin, source: 'Other' })).status).toBe(400);
  expect((await edit({ ...pin, lotIds: [] })).status).toBe(400);
  const alias = { action: 'alias', source, target };
  expect((await edit(alias)).status).toBe(200);
  expect((await store.brandLots(source, 1))[1]).toMatchObject({ id: 2, manual: false, target });
  expect((await edit(pin)).status).toBe(200);
  expect((await store.lot(1))?.brand).toBe('Acme');
  const directory = await (await request('/api/brands')).json();
  expect(directory.sources).toEqual([
    { source, total: 2, open: 1, pinned: 1, targets: [target], unresolved: 0 },
  ]);
  expect(directory.aliases).toEqual([{ source, target }]);
  expect((await edit({ ...alias, target: null })).status).toBe(200);
  const lots = await (
    await request(`/api/brands/lots?source=${encodeURIComponent(source)}`)
  ).json();
  expect(lots[0]).toMatchObject({ open: true, manual: false, id: 1 });
  expect(lots[1]).toMatchObject({ open: false, manual: true, id: 2, target });
  expect((await edit({ ...pin, target: null })).status).toBe(200);
  expect((await store.lotMetadata(2))?.brand).toBe(source);
});

test('POST /api/brands/rate triggers manual brand rating and reports configuration state', async () => {
  const unconfigured = await setup();
  expect((await (await unconfigured.request('/api/brands')).json()).canAutoRate).toBe(false);
  expect((await unconfigured.request('/api/brands/rate', { method: 'POST' })).status).toBe(403);
  expect((await unconfigured.post('/api/brands/rate', {})).status).toBe(503);

  const llm = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const ids = [...String(body.messages[1].content).matchAll(/id=(\d+)/g)].map(m => Number(m[1]));
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              ratings: ids.map(id => ({ id, rating: 4, notes: 'Solid maker' })),
            }),
          },
        },
      ],
    });
  }) as typeof fetch;

  const { request, post, store } = await setup({ brandRaterFetch: llm });
  expect((await (await request('/api/brands')).json()).canAutoRate).toBe(true);
  expect((await post('/api/brands/rate', { brandId: 0 })).status).toBe(400);
  expect((await post('/api/brands/rate', { brandId: 'bad' })).status).toBe(400);

  await store.replaceAll([lot(1, 'Acme Drill'), lot(2, 'Bravo Saw')]);
  await store.saveLotDetail({ id: 1, brand: 'Acme' });
  await store.saveLotDetail({ id: 2, brand: 'Bravo' });
  const dir = await store.brandDirectory();
  const acme = dir.brands.find(b => b.display === 'Acme')!;

  // Rate one specific brand first.
  const single = await post('/api/brands/rate', { brandId: acme.id });
  expect(single.status).toBe(200);
  expect(await single.json()).toEqual({ total: 1, rated: 1, skipped: 0, error: null });

  // Then rate all remaining unrated brands on open lots.
  const batch = await post('/api/brands/rate', {});
  expect(batch.status).toBe(200);
  expect(await batch.json()).toEqual({ total: 1, rated: 1, skipped: 0, error: null });
  expect((await store.brandRatings()).map(r => r.name)).toEqual(['Acme', 'Bravo']);
});

test('aliasing a brand merges pinned lots, aliases and metadata and deletes the obsolete brand row', async () => {
  const { request, send, store } = await setup();
  const edit = (body: unknown) => send('PUT', '/api/brands', body);
  await store.replaceAll([lot(1), lot(2), lot(3)]);
  await store.saveLotDetail({ id: 1, brand: 'Ac-me', model: 'M1' });
  await store.saveLotDetail({ id: 2, brand: 'Unbranded', model: 'M2' });
  await store.saveLotDetail({ id: 3, brand: 'Acme', model: 'M3' });
  const before = await store.brandDirectory();
  const acme = before.brands.find(b => b.display === 'Acme')!;
  const acMe = before.brands.find(b => b.display === 'Ac-me')!;
  expect(acme).toBeDefined();
  expect(acMe).toBeDefined();

  // Pin an unrelated lot to Ac-me, and add item_types + manual_attrs on Ac-me.
  expect(
    (await edit({ action: 'pin', source: 'Unbranded', lotIds: [2], target: acMe.id })).status,
  ).toBe(200);
  await store.sql`INSERT INTO item_types (brand,model,type,at,manual) VALUES ('ac-me','m1','drill',1,true)`;
  await store.sql`INSERT INTO manual_attrs (brand,model,name,value) VALUES ('Ac-me','M1','Color','Blue')`;

  // Alias Ac-me -> Acme: Ac-me should disappear from brands, and all 3 lots should resolve to Acme.
  expect((await edit({ action: 'alias', source: 'Ac-me', target: acme.id })).status).toBe(200);
  const after = await store.brandDirectory();
  expect(after.brands.find(b => b.id === acMe.id)).toBeUndefined();
  expect(after.brands.find(b => b.id === acme.id)).toMatchObject({ total: 3, open: 3, pinned: 1 });
  expect(after.aliases).toEqual([{ source: 'Ac-me', target: acme.id }]);

  const brandLots = await (await request(`/api/brands/lots?brandId=${acme.id}`)).json();
  expect(brandLots).toHaveLength(3);
  expect(brandLots.map((l: { rawBrand: string }) => l.rawBrand).sort()).toEqual([
    'Ac-me',
    'Acme',
    'Unbranded',
  ]);
  expect(await store.sql`SELECT brand FROM item_types WHERE model = 'm1'`).toEqual([
    { brand: 'acme' },
  ]);
  expect(await store.sql`SELECT brand FROM manual_attrs WHERE model = 'M1'`).toEqual([
    { brand: 'Acme' },
  ]);

  // Direct SQL casing update on brands.name bumps seq and reflects in brandDirectory immediately.
  const seqBefore = await store.seq();
  await store.sql`UPDATE brands SET name = 'ACME' WHERE id = ${acme.id}`;
  expect(await store.seq()).toBeGreaterThan(seqBefore);
  expect((await store.brandDirectory()).brands.find(b => b.id === acme.id)?.display).toBe('ACME');
});

test('canonical name corrections retain identity, item metadata and future spellings', async () => {
  const { store, send } = await setup();
  await store.replaceAll([lot(1), lot(2), lot(3)]);
  await store.saveLotDetail({ id: 1, brand: 'Typoo', model: 'Kit' });
  await store.sql`INSERT INTO item_types (brand,model,type,at,manual) VALUES ('typoo','kit','drill',1,true)`;
  await store.sql`INSERT INTO manual_attrs (brand,model,name,value) VALUES ('Typoo','Kit','Color','Red')`;
  const target = (await store.brandDirectory()).brands[0]!.id;
  const before = await store.seq();
  const rename = (name: string) => send('PUT', '/api/brands', { action: 'rename', target, name });
  expect((await rename('Typo')).status).toBe(200);
  expect((await store.changes(before)).lots[0]).toMatchObject({ brand: 'Typo', itemType: 'drill' });
  expect(await store.sql`SELECT brand FROM manual_attrs`).toEqual([{ brand: 'Typo' }]);
  await store.saveLotDetail({ id: 2, brand: 'Typoo' });
  await store.saveLotDetail({ id: 3, brand: 'Other' });
  expect((await rename('Other')).status).toBe(400);
  expect(
    await store.sql`SELECT brand_id::int AS id, brand FROM lot_details WHERE lot_id IN (1,2)`,
  ).toEqual([
    { id: target, brand: 'Typoo' },
    { id: target, brand: 'Typoo' },
  ]);
});

test('brand manager splits ambiguous names with rules and rejects invalid patterns atomically', async () => {
  const { store, send } = await setup();
  await store.replaceAll([lot(1, 'Table lamp'), lot(2, 'Blanket')]);
  const source = 'Halo';
  for (const id of [1, 2]) await store.saveLotDetail({ id, brand: source });
  const edit = (body: unknown) => send('PUT', '/api/brands', body);
  const { id: target } = await (
    await edit({ action: 'create', name: source, qualifier: 'Lighting' })
  ).json();
  expect((await store.brandDirectory()).sources[0]?.unresolved).toBe(2);
  const rule = { action: 'rule', source, target };
  expect((await edit(rule)).status).toBe(400);
  expect((await edit({ ...rule, title: '[' })).status).toBe(400);
  expect((await store.brandDirectory()).rules).toHaveLength(0);
  expect((await edit({ ...rule, title: 'lamp' })).status).toBe(200);
  expect((await edit({ action: 'alias', source, target })).status).toBe(400);
  const result = await store.brandLots(source, 1);
  expect(result[0]).toMatchObject({ id: 2, target: null });
  expect(result[1]).toMatchObject({ id: 1, target });
  const id = (await store.brandDirectory()).rules[0]?.id;
  expect((await edit({ action: 'removeRule', source, id })).status).toBe(200);
  expect((await store.brandDirectory()).sources[0]?.unresolved).toBe(2);
});

test('brand manager pins many lots at once and resolves all unresolved lots for a spelling', async () => {
  const { store, send } = await setup();
  await store.replaceAll([lot(1), lot(2), lot(3), lot(4)]);
  const source = 'Halo';
  for (const id of [1, 2, 3]) await store.saveLotDetail({ id, brand: source });
  await store.saveLotDetail({ id: 4, brand: 'Other' });
  const edit = (body: unknown) => send('PUT', '/api/brands', body);
  const { id: lighting } = await (
    await edit({ action: 'create', name: source, qualifier: 'Lighting' })
  ).json();
  const { id: baby } = await (
    await edit({ action: 'create', name: source, qualifier: 'Baby' })
  ).json();
  expect((await store.brandDirectory()).sources[0]?.unresolved).toBe(3);

  // Rejects atomically if any lot belongs to another spelling.
  expect((await edit({ action: 'pin', source, lotIds: [1, 4], target: lighting })).status).toBe(
    400,
  );
  expect((await store.brandDirectory()).sources[0]?.unresolved).toBe(3);

  // Bulk pin a subset, then resolve all remaining unresolved lots in one call.
  expect((await edit({ action: 'pin', source, lotIds: [1, 1], target: baby })).status).toBe(200);
  expect((await edit({ action: 'pinUnresolved', source, target: lighting })).status).toBe(200);
  expect((await edit({ action: 'pinUnresolved', source, target: lighting })).status).toBe(400);
  const afterPin = await store.brandLots(source, 1);
  expect(afterPin.map(item => [item.id, item.target, item.manual])).toEqual([
    [1, baby, true],
    [3, lighting, true],
    [2, lighting, true],
  ]);

  // Bulk unpin restores automatic resolution (unresolved because qualified).
  expect((await edit({ action: 'pin', source, lotIds: [2, 3], target: null })).status).toBe(200);
  expect((await store.brandDirectory()).sources[0]?.unresolved).toBe(2);
});

test('/api/brand-ratings reflects database edits without overwriting them on import', async () => {
  const { request, store } = await setup();
  const ratings = async () => (await request('/api/brand-ratings')).json();
  await store.replaceAll([lot(1), lot(2), lot(3)]);
  await store.saveLotDetail({ id: 1, brand: '  Test   Brand ' });
  await store.saveLotDetail({ id: 2, brand: 'N/A' });
  expect(await ratings()).toEqual([]);
  expect(await store.sql`SELECT name, rating, rated_at FROM brands`).toEqual([
    { name: 'Test Brand', rating: null, rated_at: null },
  ]);
  await store.sql`UPDATE brands SET rating = 4, notes = 'keep'`;
  await store.saveLotDetail({ id: 3, brand: 'test brand' });
  expect(await ratings()).toEqual([{ name: 'Test Brand', rating: 4, notes: 'keep' }]);
  expect(await store.sql`SELECT notes, rated_at IS NOT NULL AS stamped FROM brands`).toEqual([
    { notes: 'keep', stamped: true },
  ]);
  await expect(store.sql`UPDATE brands SET rating = 6`).rejects.toThrow();
  await store.sql`UPDATE brands SET rating = NULL`;
  expect(await ratings()).toEqual([{ name: 'Test Brand', rating: null, notes: 'keep' }]);
  expect(await store.sql`SELECT rated_at FROM brands`).toEqual([{ rated_at: null }]);
  await store.sql`UPDATE brands SET notes = NULL`;
  expect(await ratings()).toEqual([]);
});

test('aliases resolve existing and incoming lots without rewriting the original brand', async () => {
  const { store } = await setup();
  await store.replaceAll([lot(1), lot(2)]);
  await store.saveLotDetail({ id: 1, brand: 'A + B', model: 'X' });
  const before = await store.seq();
  await store.sql`INSERT INTO brands (name, rating) VALUES ('A&B', 4)`;
  await store.sql`INSERT INTO brand_aliases (alias, brand_id) SELECT 'a  + b', id FROM brands WHERE name = 'A&B'`;
  expect((await store.changes(before)).lots[0]?.brand).toBe('A&B');
  expect((await store.saveLotDetail({ id: 2, brand: 'A + B' })).brand).toBe('A&B');
  await store.sql`UPDATE all_lots_view SET quantity = 3 WHERE id = 1`;
  expect(
    await store.sql`SELECT raw_brand, brand, quantity FROM all_lots_view WHERE id = 1`,
  ).toEqual([{ raw_brand: 'A + B', brand: 'A&B', quantity: 3 }]);
  await store.sql`DELETE FROM brand_aliases`;
  expect((await store.lotMetadata(1))?.brand).toBe('A + B');
  await store.sql`UPDATE all_lots_view SET brand = 'Corrected' WHERE id = 1`;
  expect(await store.sql`SELECT raw_brand, brand FROM all_lots_view WHERE id = 1`).toEqual([
    { raw_brand: 'A + B', brand: 'Corrected' },
  ]);
});

test('shared names require one matching identity and manual choices survive rule edits', async () => {
  const { store } = await setup();
  await store.replaceAll([lot(1, 'Lamp'), lot(2, 'Lamp or crib'), lot(3, 'Assorted')]);
  await store.sql`INSERT INTO brands (name, qualifier, rating) VALUES ('Halo','Lighting',4), ('Halo','Baby',3)`;
  await store.sql`INSERT INTO brand_rules (alias, brand_id, title_pattern)
    SELECT name, id, CASE qualifier WHEN 'Lighting' THEN 'lamp' ELSE 'crib' END FROM brands`;
  for (const id of [1, 2, 3]) await store.saveLotDetail({ id, brand: 'HALO' });
  expect((await store.lotMetadata(1))?.brand).toBe('Halo (Lighting)');
  expect(await store.sql`SELECT raw_brand, open_lots::int AS total FROM brand_review_view`).toEqual(
    [{ raw_brand: 'HALO', total: 2 }],
  );
  await store.sql`UPDATE all_lots_view SET brand_id = (SELECT id FROM brands WHERE qualifier = 'Baby') WHERE id = 2`;
  await store.sql`UPDATE brand_rules SET title_pattern = 'lamp|assorted' WHERE title_pattern = 'lamp'`;
  expect((await store.lotMetadata(2))?.brand).toBe('Halo (Baby)');
  expect((await store.lotMetadata(3))?.brand).toBe('Halo (Lighting)');
  await store.sql`UPDATE all_lots_view SET brand_id = NULL WHERE id = 2`;
  expect((await store.lotMetadata(2))?.brand).toBe('HALO');
  await store.sql`UPDATE all_lots_view SET title = 'Crib' WHERE id = 2`;
  expect((await store.lotMetadata(2))?.brand).toBe('Halo (Baby)');
  await store.sql`UPDATE brand_rules SET title_pattern = NULL, item_type_pattern = '^bassinet$' WHERE title_pattern = 'crib'`;
  expect((await store.lotMetadata(2))?.brand).toBe('HALO');
  await store.sql`INSERT INTO item_types (title, type, at) VALUES ('Crib', 'Bassinet', 1)`;
  expect((await store.lotMetadata(2))?.brand).toBe('Halo (Baby)');
  await store.sql`DELETE FROM item_types`;
  expect((await store.lotMetadata(2))?.brand).toBe('HALO');
});

test('deleting unused brands cascades to brand_rules and brand_aliases', async () => {
  const { store } = await setup();
  await store.replaceAll([lot(1, 'Hardcover Book')]);
  await store.sql`INSERT INTO brands (name, qualifier) VALUES ('DK', 'Publishing'), ('DK Bicycles', NULL), ('Unused', NULL)`;
  await store.sql`INSERT INTO brand_rules (alias, brand_id, title_pattern)
    SELECT 'DK Bicycles', id, CASE WHEN qualifier = 'Publishing' THEN 'book' ELSE 'bike' END
    FROM brands WHERE name IN ('DK', 'DK Bicycles')`;
  await store.sql`INSERT INTO brand_aliases (alias, brand_id)
    SELECT 'Old Unused', id FROM brands WHERE name = 'Unused'`;
  await store.saveLotDetail({ id: 1, brand: 'DK Bicycles' });
  expect((await store.lotMetadata(1))?.brand).toBe('DK (Publishing)');

  await store.sql`DELETE FROM brands b WHERE NOT EXISTS (SELECT 1 FROM all_lots_view l WHERE l.brand_id = b.id)`;
  expect(await store.sql`SELECT display_name FROM brands`).toEqual([
    { display_name: 'DK (Publishing)' },
  ]);
  expect(await store.sql`SELECT alias FROM brand_rules`).toEqual([{ alias: 'DK Bicycles' }]);
  expect(await store.sql`SELECT alias FROM brand_aliases`).toEqual([]);
  expect((await store.lotMetadata(1))?.brand).toBe('DK (Publishing)');
});

describe('/api/catalog', () => {
  test('a full reply, then only what changed, with the id list for deltas', async () => {
    const { request, store } = await setup();
    await store.replaceAll([lot(1), lot(2, 'Saw')]);
    const first = await (await request('/api/catalog')).json();
    expect(first).toMatchObject({ seq: 1, full: true, ids: null, progress: null, error: null });
    expect(first.lots.map((l: Lot) => l.id)).toEqual([1, 2]);
    expect(first.meta).toEqual({ fetchedAt: null, pullStartedAt: null, count: 0, authed: false });
    expect(first.nextPullAt).toBe(0);
    await store.replaceAll([lot(1, 'Drill', { current_price: 5 })]);
    const delta = await (await request('/api/catalog?since=1')).json();
    expect(delta).toMatchObject({ seq: 2, full: false, ids: [1] });
    expect(delta.lots.map((l: Lot) => [l.id, l.current_price])).toEqual([[1, 5]]);
    expect((await (await request('/api/catalog?since=99')).json()).full).toBe(true);
    expect((await (await request('/api/catalog?since=bad')).json()).full).toBe(true);
  });

  test('caches full replies as gzip and invalidates when seq or item types change', async () => {
    const { request, store } = await setup();
    await store.replaceAll([lot(1, 'Drill')]);
    const gzRes = await request('/api/catalog', { headers: { 'Accept-Encoding': 'gzip' } });
    expect(gzRes.headers.get('Content-Encoding')).toBe('gzip');
    const first = JSON.parse(
      new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await gzRes.arrayBuffer()))),
    );
    expect(first.seq).toBe(1);
    expect(first.lots.map((l: Lot) => [l.id, l.current_price])).toEqual([[1, 0]]);

    await store.replaceAll([lot(1, 'Drill', { current_price: 9 })]);
    const afterPrice = await (await request('/api/catalog')).json();
    expect(afterPrice.seq).toBe(2);
    expect(afterPrice.lots[0].current_price).toBe(9);

    await store.saveLotTypes([[lot(1, 'Drill'), 'power drill']], { manual: true });
    const afterType = await (await request('/api/catalog')).json();
    expect(afterType.lots[0].itemType).toBe('power drill');
  });

  test('the Refresh button starts a pull only when one is allowed', async () => {
    const { post, store } = await setup();
    expect((await (await post('/api/pull')).json()).result).toBe('started');
    await store.writeMeta({ pullStartedAt: Date.now() });
    const body = await (await post('/api/pull')).json();
    expect(body.result).toBe('not-due');
    expect(body.nextPullAt).toBe(body.meta.pullStartedAt + 5 * 60_000);
  });
});

describe('/api/settings', () => {
  async function checkSetting(
    send: Awaited<ReturnType<typeof setup>>['send'],
    key: string,
    input: unknown,
    expected: unknown,
    invalid: unknown[],
  ) {
    const save = (value: unknown) =>
      send('PUT', '/api/settings', { patches: { [key]: { value } } });
    const reply = { rev: 1, values: { [key]: expected } };
    expect(await (await save(input)).json()).toEqual(reply);
    for (const value of invalid) {
      expect((await save(value)).status).toBe(400);
    }
    expect(await (await send('GET', '/api/settings')).json()).toEqual(reply);
  }

  test('settings are saved by key and read back with the revision', async () => {
    const { request, send } = await setup();
    const save = (patches: unknown) => send('PUT', '/api/settings', { patches });
    await save({ tlxSyncMinutes: { value: 2 } });
    expect(await (await request('/api/settings')).json()).toEqual({
      rev: 1,
      values: { tlxSyncMinutes: 2 },
    });
    expect(await (await request('/api/settings?since=1')).json()).toEqual({ rev: 1, values: {} });
    expect((await (await request('/api/catalog')).json()).settingsRev).toBe(1);
    expect((await save({ x: { other: 1 } })).status).toBe(400);
  });

  test('patches merge into the saved value, and are validated after merging', async () => {
    const { send } = await setup();
    const save = (filters: unknown) => send('PUT', '/api/settings', { patches: { filters } });
    await save({
      value: [
        { id: 'r1', title: 'saw', createdAt: 1 },
        { id: 'r2', title: 'drill', createdAt: 2 },
      ],
    });
    const res = await save({
      put: [['r3', { id: 'r3', brand: 'Acme', itemType: 'bit', createdAt: 3 }]],
      remove: ['r1'],
    });
    expect(await res.json()).toEqual({
      rev: 2,
      values: {
        filters: [
          { id: 'r2', title: 'drill', createdAt: 2 },
          { id: 'r3', brand: 'Acme', itemType: 'bit', createdAt: 3 },
        ],
      },
    });
    expect((await save({ put: [['x', { id: 'x' }]], remove: [] })).status).toBe(400);
    expect((await save({ put: 1 })).status).toBe(400);
  });

  test('several settings save together under one revision, validated as a whole', async () => {
    const { request, send } = await setup();
    const rule = { id: 'r1', title: 'saw' };
    const res = await send('PUT', '/api/settings', {
      patches: { filters: { value: [rule] }, tlxSyncMinutes: { value: 3 } },
    });
    expect(await res.json()).toEqual({
      rev: 1,
      values: { filters: [rule], tlxSyncMinutes: 3 },
    });
    expect(
      (
        await send('PUT', '/api/settings', {
          patches: { tlxSyncMinutes: { value: 4 }, filters: { value: 'bad' } },
        })
      ).status,
    ).toBe(400);
    expect(
      (await send('PUT', '/api/settings', { patches: { 'bad-key': { value: 1 } } })).status,
    ).toBe(400);
    expect((await send('PUT', '/api/settings', { value: 1 })).status).toBe(400);
    expect(await (await request('/api/settings')).json()).toEqual({
      rev: 1,
      values: { filters: [rule], tlxSyncMinutes: 3 },
    });
  });

  test('filters validates rule shapes and persists to filters table', async () => {
    const { send, store } = await setup();
    await store.replaceAll([lot(55)]);
    const sample = [
      { id: 'r1', title: 'Drill\\S+', brand: 'Acme', itemType: 'drill', createdAt: 1 },
      { id: 'lot:55', lotId: 55, createdAt: 2 },
    ];
    await checkSetting(send, 'filters', sample, sample, [
      'bad',
      [1],
      [{ id: '' }],
      [{ id: 'empty' }],
      [{ id: 'bad-lot', lotId: -1 }],
      [{ id: 'bad-brand', brand: 123 }],
    ]);
    expect(await store.filters()).toEqual(sample);
  });

  test('customCategories validates its shape and persists to custom_categories tables', async () => {
    const { send, store } = await setup();
    const sample = [
      {
        id: 'drills',
        name: 'Drills',
        parent: 'tools',
        types: ['drill', 'impact driver'],
        pinnedAttrs: ['voltage'],
      },
    ];
    await checkSetting(send, 'tlxCustomCategories', sample, sample, [
      {},
      [{ name: '', types: [] }],
      [{ name: 'Drills', types: 'drill' }],
      [{ name: 'Drills', types: [], pinnedAttrs: [1] }],
    ]);
    expect(await store.customCategories()).toEqual(sample);
  });
});

describe('/api/lot-metadata', () => {
  test('saved item details only, never from the site', async () => {
    const { request, store, siteCalls } = await setup();
    await store.replaceAll([lot(1)]);
    await store.saveLotDetail({
      id: 1,
      description: 'Saved',
      brand: 'Acme',
      model: 'D1',
    });
    const get = async (query: string) => {
      const res = await request(`/api/lot-metadata?${query}`);
      return [res.status, await res.json()];
    };
    expect(await get('id=1')).toEqual([
      200,
      { metadata: { description: 'Saved', brand: 'Acme', model: 'D1' } },
    ]);
    expect(await get('id=99')).toEqual([200, { metadata: null }]);
    for (const query of ['', 'id=0', 'id=bad']) {
      expect((await get(query))[0]).toBe(400);
    }
    expect(siteCalls).toEqual([]);
  });

  test('it obeys the Host guard', async () => {
    const { request } = await setup();
    expect((await request('/api/lot-metadata?id=1')).status).toBe(200);
    expect((await request('/api/lot-metadata?id=1', { host: 'untrusted.example' })).status).toBe(
      403,
    );
  });
});

describe('/api/item-type', () => {
  const put = async (
    s: Awaited<ReturnType<typeof setup>>,
    body: unknown,
    headers: Record<string, string> = {},
  ) => {
    const res = await s.send('PUT', '/api/item-type', body, headers);
    return [res.status, await res.json()];
  };

  test('saves the tidied type and replies with the changed lots and catalog sequence', async () => {
    const s = await setup();
    await s.store.replaceAll([lot(1), lot(2)]);
    const before = await s.store.seq();
    expect(await put(s, { lotId: 1, itemType: '  "Drill   Driver."  ' })).toEqual([
      200,
      { lotIds: [1, 2], itemType: 'drill driver', seq: before + 1 },
    ]);
    expect(
      new Set(
        (await s.store.allLots())
          .values()
          .toArray()
          .map(l => l.itemType),
      ),
    ).toEqual(new Set(['drill driver']));
    await s.store.saveLotTypes([[{ title: 'Drill', category: { value: 'tools' } }, 'battery']]);
    expect((await s.store.lot(1))?.itemType).toBe('drill driver');
  });

  test('corrections follow the same identity, not the same title of another model', async () => {
    const s = await setup();
    await s.store.replaceAll([lot(1), lot(2, 'Different title'), lot(3)]);
    await s.store.saveLotDetail({ id: 1, brand: 'Acme', model: 'D-100' });
    await s.store.saveLotDetail({ id: 2, brand: 'Acme', model: 'D-100' });
    await s.store.saveLotDetail({ id: 3, brand: 'Acme', model: 'D-200' });
    const [status, body] = await put(s, { lotId: 1, itemType: 'driver' });
    expect(status).toBe(200);
    expect(body.lotIds).toEqual([1, 2]);
    expect(await s.store.lot(3)).not.toHaveProperty('itemType');
  });

  test('a missing lot is a 404', async () => {
    const s = await setup();
    expect(await put(s, { lotId: 99, itemType: 'drill' })).toEqual([
      404,
      { error: 'No such catalog lot' },
    ]);
  });

  test('bad ids, types and JSON shapes are refused without changes', async () => {
    const s = await setup();
    await s.store.replaceAll([lot(1), lot(2)]);
    const before = await s.store.seq();
    for (const body of [
      [],
      null,
      {},
      { lotId: true, itemType: 'drill' },
      { lotId: '1', itemType: 'drill' },
      { lotId: 0, itemType: 'drill' },
      { lotId: -1, itemType: 'drill' },
      { lotId: 2 ** 64, itemType: 'drill' },
      { lotId: 1.5, itemType: 'drill' },
      { lotId: 1, itemType: null },
      { lotId: 1, itemType: 3 },
      { lotId: 1, itemType: '   ' },
      { lotId: 1, itemType: '...' },
      { lotId: 1, itemType: 'drill\x00' },
      { lotId: 1, itemType: 'x'.repeat(61) },
    ]) {
      const [status, data] = await put(s, body);
      expect([JSON.stringify(body), status]).toEqual([JSON.stringify(body), 400]);
      expect(data.error).toBeTruthy();
    }
    expect(await s.store.seq()).toBe(before);
  });

  test('the CSRF header guards corrections', async () => {
    const s = await setup();
    await s.store.replaceAll([lot(1)]);
    const res = await s.request('/api/item-type', { method: 'PUT', body: '{}' });
    expect(res.status).toBe(403);
    expect((await s.store.lot(1))?.itemType).toBeUndefined();
    expect((await put(s, { lotId: 1, itemType: 'drill driver' }))[0]).toBe(200);
  });
});

describe('/api/manual-attr', () => {
  const send = async (
    s: Awaited<ReturnType<typeof setup>>,
    method: 'POST' | 'DELETE',
    body: unknown,
  ) => {
    const r = await s.request('/api/manual-attr', {
      method,
      headers: { 'Content-Type': 'application/json', 'X-TLX-Client': '1' },
      body: JSON.stringify(body),
    });
    return [r.status, await r.json()] as const;
  };

  test('adds and removes manual attributes across matching brand+model and title lots', async () => {
    const s = await setup();
    await s.store.replaceAll([
      lot(1, 'DeWalt Drill A'),
      lot(2, 'DeWalt Drill B'),
      lot(3, 'Welding Cable'),
    ]);
    await s.store.saveLotDetail({ id: 1, brand: 'DeWalt', model: 'DCD771' });
    await s.store.saveLotDetail({ id: 2, brand: 'DeWalt', model: 'DCD771' });

    const [addStatus, addBody] = await send(s, 'POST', {
      lotId: 1,
      name: 'Chuck size',
      value: '1/2 in',
    });
    expect(addStatus).toBe(200);
    expect(addBody.lots).toEqual([
      { id: 1, manualAttrs: { 'Chuck size': ['1/2 in'] } },
      { id: 2, manualAttrs: { 'Chuck size': ['1/2 in'] } },
    ]);

    const [wireStatus, wireBody] = await send(s, 'POST', {
      lotId: 3,
      name: 'Wire Gauge',
      value: '1/0',
    });
    expect(wireStatus).toBe(200);
    expect(wireBody.lots).toEqual([{ id: 3, manualAttrs: { 'Wire Gauge': ['1/0'] } }]);

    const [delStatus, delBody] = await send(s, 'DELETE', {
      lotId: 2,
      name: 'Chuck size',
      value: '1/2 in',
    });
    expect(delStatus).toBe(200);
    expect(delBody.lots).toEqual([
      { id: 1, manualAttrs: null },
      { id: 2, manualAttrs: null },
    ]);

    expect((await send(s, 'POST', { lotId: 99, name: 'Color', value: 'Red' }))[0]).toBe(404);
    expect((await send(s, 'POST', { lotId: 1, name: '   ', value: 'Red' }))[0]).toBe(400);
  });
});

describe('/api/lot-info', () => {
  test('edits title and brand on open and closed lots, resolves brands, and validates input', async () => {
    const s = await setup();
    await s.store.replaceAll([lot(1, 'Original Drill'), lot(2, 'Closed Lamp')]);
    await s.store.saveLotDetail({ id: 1, brand: 'Dewalt', model: 'DCD771' });
    await s.store.replaceAll([lot(1, 'Original Drill')]); // lot 2 closes

    // Create a qualified brand so we can verify ambiguity rejection and qualified resolution.
    await s.send('PUT', '/api/brands', { action: 'create', name: 'Delta', qualifier: 'faucets' });
    await s.send('PUT', '/api/brands', { action: 'create', name: 'Delta', qualifier: 'tools' });

    const edit = (body: unknown) => s.send('PUT', '/api/lot-info', body);

    // Rejects ambiguous brand name with helpful message.
    const ambig = await edit({ lotId: 1, title: 'Original Drill', brand: 'Delta' });
    expect(ambig.status).toBe(400);
    expect((await ambig.json()).error).toContain('Delta (faucets)');

    // Accepts qualified brand name + new title + model, bumps seq, and survives a later catalog pull.
    const seqBefore = await s.store.seq();
    const ok = await edit({
      lotId: 1,
      title: 'Updated Drill Kit',
      brand: 'Delta (tools)',
      model: 'DT-900',
    });
    expect(ok.status).toBe(200);
    const okBody = await ok.json();
    expect(okBody.title).toBe('Updated Drill Kit');
    expect(okBody.brand).toBe('Delta (tools)');
    expect(okBody.model).toBe('DT-900');
    expect(okBody.lot.title).toBe('Updated Drill Kit');
    expect(okBody.lot.brand).toBe('Delta (tools)');
    expect(okBody.lot.model).toBe('DT-900');
    expect(okBody.seq).toBeGreaterThan(seqBefore);

    // Upstream pull must not overwrite the edited title, brand, or model.
    await s.store.replaceAll([lot(1, 'Site Reverted Title')]);
    const afterPull = await s.store.lot(1);
    expect(afterPull?.title).toBe('Updated Drill Kit');
    expect(afterPull?.brand).toBe('Delta (tools)');
    expect(afterPull?.model).toBe('DT-900');

    // Clearing brand and model sets them to null.
    const cleared = await edit({ lotId: 1, title: 'Updated Drill Kit', brand: '', model: '' });
    expect(cleared.status).toBe(200);
    const clearedBody = await cleared.json();
    expect(clearedBody.lot.brand).toBeNull();
    expect(clearedBody.lot.model).toBeNull();

    // Closed lot can also be edited.
    const closedRes = await edit({
      lotId: 2,
      title: 'Brass Table Lamp',
      brand: 'Acme Lighting',
      model: 'TL-42',
    });
    expect(closedRes.status).toBe(200);
    const closedBody = await closedRes.json();
    expect(closedBody.title).toBe('Brass Table Lamp');
    expect(closedBody.brand).toBe('Acme Lighting');
    expect(closedBody.model).toBe('TL-42');
    expect(closedBody.lot).toBeNull();
    const closedDetail = await (await s.request('/api/closed-lots/2')).json();
    expect(closedDetail.lot.title).toBe('Brass Table Lamp');
    expect(closedDetail.lot.brand).toBe('Acme Lighting');
    expect(closedDetail.lot.model).toBe('TL-42');

    // Validation & 404.
    expect((await edit({ lotId: 1, title: '   ', brand: null })).status).toBe(400);
    expect((await edit({ lotId: 999, title: 'Missing', brand: null })).status).toBe(404);
  });

  test('direct SQL updates to lot_details.brand resolve brand_id even when brand_manual is true', async () => {
    const { store } = await setup();
    await store.replaceAll([lot(1, 'Trail Camera')]);
    await store.saveLotDetail({ id: 1, brand: null });

    // Setting brand + brand_manual = true directly in lot_details resolves brand_id immediately.
    const seq1 = await store.seq();
    await store.sql.unsafe(
      `UPDATE lot_details SET brand = 'Muddy', brand_manual = TRUE WHERE lot_id = 1`,
    );
    expect((await store.lot(1))?.brand).toBe('Muddy');
    expect(await store.seq()).toBeGreaterThan(seq1);
    const dir1 = await store.brandDirectory();
    expect(dir1.sources.find(s => s.source === 'Muddy')?.unresolved).toBe(0);

    // Updating brand again on an already-manual row re-resolves to the new brand.
    const seq2 = await store.seq();
    await store.sql.unsafe(`UPDATE lot_details SET brand = 'Milwaukee' WHERE lot_id = 1`);
    expect((await store.lot(1))?.brand).toBe('Milwaukee');
    expect(await store.seq()).toBeGreaterThan(seq2);

    // Clearing brand on a manual row clears brand_id and resets brand_manual.
    await store.sql.unsafe(`UPDATE lot_details SET brand = NULL WHERE lot_id = 1`);
    expect((await store.lot(1))?.brand).toBeNull();
    const [row] = await store.sql.unsafe(
      `SELECT brand_id, brand_manual FROM lot_details WHERE lot_id = 1`,
    );
    expect(row).toEqual({ brand_id: null, brand_manual: false });
  });

  test('allows editing to a canonical target brand that also has brand_rules, while still rejecting ambiguous rule aliases', async () => {
    const s = await setup();
    await s.store.replaceAll([lot(1, 'BMX Bike'), lot(2, 'Oil Heater')]);
    await s.store.saveLotDetail({ id: 1, brand: 'Unbranded' });
    await s.store.saveLotDetail({ id: 2, brand: 'Unbranded' });

    await s.store
      .sql`INSERT INTO brands (name) VALUES ('DK Bicycles'), ('Foo Lighting'), ('Foo Tools')`;
    await s.store.sql`INSERT INTO brands (name, qualifier) VALUES ('DK', 'Publishing')`;
    await s.store.sql`INSERT INTO brand_rules (alias, brand_id, title_pattern)
      SELECT 'DK Bicycles', id, 'bike' FROM brands WHERE display_name = 'DK Bicycles'`;
    await s.store.sql`INSERT INTO brand_rules (alias, brand_id, title_pattern)
      SELECT 'DK Bicycles', id, 'book' FROM brands WHERE display_name = 'DK (Publishing)'`;
    await s.store.sql`INSERT INTO brand_rules (alias, brand_id, title_pattern)
      SELECT 'Foo', id, 'lamp' FROM brands WHERE display_name = 'Foo Lighting'`;
    await s.store.sql`INSERT INTO brand_rules (alias, brand_id, title_pattern)
      SELECT 'Foo', id, 'drill' FROM brands WHERE display_name = 'Foo Tools'`;

    const edit = (body: unknown) => s.send('PUT', '/api/lot-info', body);

    const ok = await edit({ lotId: 1, title: 'BMX Bike', brand: 'DK Bicycles' });
    expect(ok.status).toBe(200);
    expect((await ok.json()).brand).toBe('DK Bicycles');

    await s.store.sql`UPDATE all_lots_view SET brand = 'DK Bicycles' WHERE id = 2`;
    expect((await s.store.lot(2))?.brand).toBe('DK Bicycles');

    const ambig = await edit({ lotId: 1, title: 'BMX Bike', brand: 'Foo' });
    expect(ambig.status).toBe(400);
    expect((await ambig.json()).error).toBe(
      'Ambiguous brand. Choose a specific target brand name.',
    );

    await expect(s.store.sql`UPDATE all_lots_view SET brand = 'Foo' WHERE id = 2`).rejects.toThrow(
      /Ambiguous brand/,
    );
  });
});

describe('/api/history', () => {
  test('closed lots matching an open lot, most recent first', async () => {
    const { request, store } = await setup();
    await store.replaceAll([
      lot(1, 'Cordless drill', { ends_at: new Date(100).toISOString() }),
      lot(2, 'Cordless drill', { ends_at: new Date(200).toISOString() }),
      lot(3, 'Saw'),
    ]);
    await store.replaceAll([lot(3, 'Saw'), lot(4, 'Cordless drill')]);
    const body = await (await request('/api/history?id=4')).json();
    expect(body.closes.map((c: { id: number }) => c.id)).toEqual([2, 1]);
    expect(body.closes[0]).toMatchObject({
      title: 'Cordless drill',
      endsAt: 200,
      final: false,
      sold: false,
    });
    expect((await request('/api/history?id=99')).status).toBe(400);
    expect((await request('/api/history')).status).toBe(400);
  });
});

describe('/api/closed-lots', () => {
  test('paginates, filters, sorts, summarizes, and computes contextual facets over closed lots', async () => {
    const { request, store } = await setup();
    const now = Date.now();
    const day = 86_400_000;
    const closedInput = [
      lot(101, 'DeWalt 20V Cordless Drill', {
        category: { value: 'tools', label: 'Tools' },
        condition: { value: 1, display_name: 'New' },
        location: { id: 1, name: 'Raleigh' },
        current_price: 80,
        estimated_retail_price: 200,
        bid_count: 12,
        status: 'sold',
        ends_at: new Date(now - 2 * day).toISOString(),
        images: [
          {
            position: 1,
            image_thumb: 'lots/2026/12/101/1_thumb.webp',
            image_card: 'lots/2026/12/101/1_card.webp',
            image_large: 'lots/2026/12/101/1_large.webp',
          },
        ],
      }),
      lot(102, 'DeWalt 20V Cordless Drill Kit', {
        category: { value: 'tools', label: 'Tools' },
        condition: { value: 2, display_name: 'Used' },
        location: { id: 2, name: 'Anderson' },
        current_price: 40,
        estimated_retail_price: 200,
        bid_count: 6,
        status: 'sold',
        ends_at: new Date(now - 10 * day).toISOString(),
      }),
      lot(103, 'Milwaukee Impact Driver', {
        category: { value: 'tools', label: 'Tools' },
        condition: { value: 1, display_name: 'New' },
        location: { id: 1, name: 'Raleigh' },
        current_price: 0,
        estimated_retail_price: 150,
        bid_count: 0,
        status: 'unsold',
        ends_at: new Date(now - 40 * day).toISOString(),
      }),
      lot(104, 'Area Rug 8x10', {
        category: { value: 'home', label: 'Home' },
        condition: { value: 3, display_name: 'Like New' },
        location: { id: 1, name: 'Raleigh' },
        current_price: 25,
        estimated_retail_price: 100,
        bid_count: 4,
        status: 'sold',
        ends_at: new Date(now - 1 * day).toISOString(),
      }),
    ];
    await store.replaceAll(closedInput);
    await store.saveLotDetail({
      id: 101,
      brand: 'DeWalt',
      model: 'DCD771',
      description: 'Quantity: 2, Brushless motor included',
    });
    await store.saveLotDetail({
      id: 102,
      brand: 'DEWALT',
      model: 'DCD771',
      description: 'Includes charger',
    });
    await store.saveLotDetail({
      id: 103,
      brand: 'Milwaukee',
      model: '2853-20',
      description: 'Bare tool only',
    });
    await store.saveLotTypes([
      [{ title: 'Area Rug 8x10', category: { value: 'home' } }, 'area rug'],
    ]);

    // Close all 4 lots: 101, 103, 104 confirmed final (1); 102 removed (-1).
    await store.replaceAll([]);
    await store.finishClose(101, closedInput[0]!);
    await store.finishClose(102, null);
    await store.finishClose(103, closedInput[2]!);
    await store.finishClose(104, closedInput[3]!);

    // By default, removed/unconfirmed lots (102) are hidden.
    const confirmedOnly = await (await request('/api/closed-lots?perPage=10')).json();
    expect(confirmedOnly.items.map((i: { id: number }) => i.id)).toEqual([104, 101, 103]);
    expect(confirmedOnly.summary).toEqual({
      total: 3,
      soldCount: 2,
      avgPrice: (80 + 25) / 2,
      medianPrice: 52.5,
      minPrice: 25,
      maxPrice: 80,
    });

    // With includeUnconfirmed=1, removed and pending lots appear with finalStatus set.
    const all = await (
      await request('/api/closed-lots?includeUnconfirmed=1&perPage=2&page=1')
    ).json();
    expect(all.items.map((i: { id: number }) => i.id)).toEqual([104, 101]);
    expect(all.items[0]).toMatchObject({
      id: 104,
      categoryLabel: 'Home',
      itemType: 'area rug',
      final: true,
      finalStatus: 'final',
      sold: true,
    });
    expect(all.items[1]).toMatchObject({
      id: 101,
      brand: 'DeWalt',
      model: 'DCD771',
      quantity: 2,
      thumb: 'lots/2026/12/101/1_thumb.webp',
    });
    expect(all.totalPages).toBe(2);
    expect(all.summary).toEqual({
      total: 4,
      soldCount: 3,
      avgPrice: (80 + 40 + 25) / 3,
      medianPrice: 40,
      minPrice: 25,
      maxPrice: 80,
    });
    // Case-insensitive brand merging: DeWalt + DEWALT -> one facet of count 2.
    expect(
      all.facets.brands.map((b: { value: string; count: number }) => [b.value, b.count]),
    ).toEqual([
      ['dewalt', 2],
      ['milwaukee', 1],
    ]);
    expect(all.facets.brands[0].label.toLowerCase()).toBe('dewalt');

    // Search + description toggle + exact lot id + removed finalStatus.
    const byModel = await (
      await request('/api/closed-lots?includeUnconfirmed=1&q=DCD771&sort=price_asc')
    ).json();
    expect(byModel.items.map((i: { id: number }) => i.id)).toEqual([102, 101]);
    expect(byModel.items[0]).toMatchObject({ id: 102, final: false, finalStatus: 'removed' });

    const descOff = await (await request('/api/closed-lots?q=brushless')).json();
    expect(descOff.items).toEqual([]);
    const descOn = await (await request('/api/closed-lots?q=brushless&desc=1')).json();
    expect(descOn.items.map((i: { id: number }) => i.id)).toEqual([101]);

    const byId = await (await request('/api/closed-lots?q=103')).json();
    expect(byId.items.map((i: { id: number }) => i.id)).toEqual([103]);

    // Item-type matching: search finds lots by resolved item type even when absent from the title.
    await store.saveLotTypes([
      [{ title: 'Milwaukee Impact Driver', category: { value: 'tools' } }, 'erv unit'],
    ]);
    const byTypePlain = await (await request('/api/closed-lots?q=erv+unit')).json();
    expect(byTypePlain.items.map((i: { id: number }) => i.id)).toEqual([103]);
    const byTypeQuoted = await (await request('/api/closed-lots?q=%22erv+unit%22')).json();
    expect(byTypeQuoted.items.map((i: { id: number }) => i.id)).toEqual([103]);
    const byTypeQualifier = await (
      await request('/api/closed-lots?q=type%3A%22erv+unit%22')
    ).json();
    expect(byTypeQualifier.items.map((i: { id: number }) => i.id)).toEqual([103]);
    const byTypeMiss = await (await request('/api/closed-lots?q=type%3Amilwaukee')).json();
    expect(byTypeMiss.items).toEqual([]);

    // Category, brand, sold, price, retailPctMax, minBids, days filters.
    const filtered = await (
      await request(
        '/api/closed-lots?category=tools&brand=dewalt&sold=sold&priceMin=50&retailPctMax=45&minBids=10&days=7',
      )
    ).json();
    expect(filtered.items.map((i: { id: number }) => i.id)).toEqual([101]);
    // Contextual facets: filtering by category=tools still shows 'home' if it matches other filters
    const catCtx = await (await request('/api/closed-lots?category=tools')).json();
    expect(catCtx.facets.categories.map((f: { value: string }) => f.value).toSorted()).toEqual([
      'home',
      'tools',
    ]);

    const unsold = await (await request('/api/closed-lots?sold=unsold')).json();
    expect(unsold.items.map((i: { id: number }) => i.id)).toEqual([103]);

    // Sort by lowest % of retail: 102 (40/200=20%), 104 (25/100=25%), 101 (80/200=40%).
    const byPct = await (
      await request('/api/closed-lots?includeUnconfirmed=1&sold=sold&sort=pct_asc')
    ).json();
    expect(byPct.items.map((i: { id: number }) => i.id)).toEqual([102, 104, 101]);

    // Sort by brand + model A-Z (falling back to title when missing, newest first within same model):
    // 104 ("Area Rug 8x10", no brand/model) -> 101 (DeWalt DCD771, newer) -> 102 (DEWALT DCD771, older) -> 103 (Milwaukee 2853-20).
    const byBrandModel = await (
      await request('/api/closed-lots?includeUnconfirmed=1&sort=brand_model_asc')
    ).json();
    expect(byBrandModel.items.map((i: { id: number }) => i.id)).toEqual([104, 101, 102, 103]);
  });

  test('/api/closed-lots/:id returns details, other closed sales, and open matches', async () => {
    const { request, store } = await setup();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    await store.replaceAll([
      lot(201, 'DeWalt 20V Drill', {
        current_price: 55,
        bid_count: 5,
        ends_at: new Date(1000).toISOString(),
      }),
      lot(202, 'DeWalt 20V Drill', {
        current_price: 65,
        bid_count: 8,
        ends_at: new Date(2000).toISOString(),
      }),
    ]);
    await store.saveLotDetail({ id: 201, brand: 'DeWalt', model: 'DCD771', description: 'First' });
    await store.saveLotDetail({ id: 202, brand: 'DeWalt', model: 'DCD771', description: 'Second' });
    // Close 201 and 202, open 203 of the same item.
    await store.replaceAll([
      lot(203, 'DeWalt 20V Drill Open', { current_price: 30, ends_at: future }),
    ]);
    await store.saveLotDetail({ id: 203, brand: 'DeWalt', model: 'DCD771' });

    const res = await request('/api/closed-lots/202');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.lot).toMatchObject({
      id: 202,
      brand: 'DeWalt',
      model: 'DCD771',
      description: 'Second',
    });
    expect(body.otherCloses.map((c: { id: number }) => c.id)).toEqual([201]);
    expect(body.openMatches.map((m: { id: number }) => m.id)).toEqual([203]);

    expect((await request('/api/closed-lots/999999')).status).toBe(404);
    expect((await request('/api/closed-lots/notanumber')).status).toBe(400);
  });
});
