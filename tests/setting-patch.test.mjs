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

test('hidden lots merge by lot id', () => {
  const base = { 1: { ts: 1 }, 2: { ts: 2 } };
  const mine = { 1: { ts: 1 }, 3: { ts: 3 } }; // unhid 2, hid 3
  const theirs = { 1: { ts: 1 }, 2: { ts: 2 }, 4: { ts: 4 } }; // hid 4
  assert.deepEqual(merge(KEYS.hidden, base, mine, theirs), {
    1: { ts: 1 },
    3: { ts: 3 },
    4: { ts: 4 },
  });
});

test('string sets keep additions and removals from both sides', () => {
  for (const key of [KEYS.words, KEYS.filterTypes, KEYS.hiddenCategories]) {
    assert.deepEqual(
      merge(key, ['a', 'b'], ['a', 'c'], ['a', 'b', 'd']).toSorted(),
      ['a', 'c', 'd'],
      key,
    );
  }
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
  assert.equal(diffSetting(KEYS.words, ['a'], ['a']), null);
  assert.deepEqual(diffSetting(KEYS.words, undefined, ['a']), { put: [['a', 'a']], remove: [] });
  assert.deepEqual(
    applySettingPatch(KEYS.hidden, undefined, { put: [['7', { ts: 1 }]], remove: [] }),
    {
      7: { ts: 1 },
    },
  );
});

test('patch bodies are validated', () => {
  assert.ok(isSettingPatch({ value: 1 }));
  assert.ok(isSettingPatch({ put: [['a', 1]], remove: ['b'] }));
  for (const bad of [null, 1, {}, { put: [['a']], remove: [] }, { put: [], remove: [1] }]) {
    assert.equal(isSettingPatch(bad), false, JSON.stringify(bad));
  }
});
