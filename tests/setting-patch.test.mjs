// Shared-setting patches (src/shared/settingPatch.ts).
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { createTestServer } from './vite.mjs';

const vite = await createTestServer();
after(() => vite.close());
const { applySettingPatch, diffSetting, isSettingPatch } = await vite.ssrLoadModule(
  '/src/shared/settingPatch.ts',
);
const { KEYS } = await vite.ssrLoadModule('/src/shared/keys.ts');

/** What the server ends up with when one device's edit lands after another's. */
const merge = (key, base, mine, theirs) =>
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
  assert.deepEqual(merge(KEYS.filters, base, mine, theirs), [
    r('lot:1', { lotId: 1 }),
    r('f1', { title: 'drill', brand: 'Acme' }),
    r('lot:4', { lotId: 4 }),
    r('lot:3', { lotId: 3 }),
  ]);
});

test('lists merge by id, keeping order and putting new entries last', () => {
  const s = (id, name) => ({ id, name, view: {}, lastViewedAt: 0 });
  const base = [s('a', 'A'), s('b', 'B'), s('c', 'C')];
  const mine = [s('a', 'A2'), s('c', 'C'), s('e', 'E')]; // renamed a, deleted b, added e
  const theirs = [s('a', 'A'), s('b', 'B'), s('c', 'C3'), s('d', 'D')]; // renamed c, added d
  assert.deepEqual(merge(KEYS.savedSearches, base, mine, theirs), [
    s('a', 'A2'),
    s('c', 'C3'),
    s('d', 'D'),
    s('e', 'E'),
  ]);
  // Custom categories without an id go by name.
  const cats = merge(
    KEYS.customCategories,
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
  assert.deepEqual(diffSetting(KEYS.syncMinutes, 5, 10), { value: 10 });
  assert.equal(applySettingPatch(KEYS.syncMinutes, 5, { value: 10 }), 10);
  const rule = { id: 'f1', title: 'a' };
  assert.equal(diffSetting(KEYS.filters, [rule], [rule]), null);
  assert.deepEqual(diffSetting(KEYS.filters, undefined, [rule]), {
    put: [['f1', rule]],
    remove: [],
  });
  assert.deepEqual(
    applySettingPatch(KEYS.filters, undefined, {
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
