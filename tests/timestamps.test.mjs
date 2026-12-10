import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { createTestServer } from './vite.mjs';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
};

const vite = await createTestServer();
after(() => vite.close());
const { KEYS } = await vite.ssrLoadModule('/src/shared/keys.ts');
const { getSetting } = await vite.ssrLoadModule('/src/app/server/settings.ts');
const { computeView } = await vite.ssrLoadModule('/src/app/logic/view.ts');
const { DEFAULT_VIEW, NEW_WINDOW, normalizeView } = await vite.ssrLoadModule(
  '/src/app/logic/viewState.ts',
);
const { firstSeenAfter } = await vite.ssrLoadModule('/src/app/logic/predicates.ts');
const { ago, timeLabel, countdown } = await vite.ssrLoadModule('/src/app/logic/util.ts');
const { ms } = await vite.ssrLoadModule('/src/shared/time.ts');
const { rawLot } = await import('./raw-lot.mjs');

test('ignores browser copies of server-backed timestamp settings', () => {
  storage.set(
    `tlx:${KEYS.savedSearches}`,
    JSON.stringify([{ id: 'one', lastViewedAt: '1970-01-01T00:00:00.456Z' }]),
  );
  assert.deepEqual(getSetting(KEYS.savedSearches), []);
});

test('restores serialized new-since filters', () => {
  assert.equal(normalizeView({ newSince: 123 }).newSince, 123);
  assert.equal(normalizeView({ newSince: '12h' }).newSince, '12h');
  assert.equal(normalizeView({ newSince: '1970-01-01T00:00:00.123Z' }).newSince, null);
});

test('compares and formats epoch-ms timestamps', () => {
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
});

test('newSince "12h" keeps only lots first seen within the last 12 hours', () => {
  const now = 1_700_000_000_000;
  const windowMs = ms(NEW_WINDOW);
  assert.equal(windowMs, 12 * 3_600_000);
  const endsAt = new Date(now + 86_400_000).toISOString();
  const lots = [
    {
      ...rawLot({ id: 1, title: 'Fresh', current_end_time: endsAt }),
      firstSeenAt: now - windowMs + 1,
    },
    {
      ...rawLot({ id: 2, title: 'Boundary', current_end_time: endsAt }),
      firstSeenAt: now - windowMs,
    },
    {
      ...rawLot({ id: 3, title: 'Older', current_end_time: endsAt }),
      firstSeenAt: now - windowMs - 1000,
    },
    { ...rawLot({ id: 4, title: 'Initial', current_end_time: endsAt }), firstSeenAt: 0 },
  ];
  const ex = {
    words: [],
    filterTypes: [],
    filterOn: true,
    removeFiltered: false,
    hidden: {},
    showHidden: false,
    customCategories: [],
    hiddenCategories: [],
  };
  const result = computeView(lots, { ...DEFAULT_VIEW, newSince: '12h' }, 'Raleigh', ex, now);
  assert.deepEqual(
    result.rows.map(r => r.lot.id),
    [1],
  );
  // Once 12 hours have elapsed past lot 1's firstSeenAt, it drops out automatically.
  const later = computeView(lots, { ...DEFAULT_VIEW, newSince: '12h' }, 'Raleigh', ex, now + 1);
  assert.deepEqual(later.rows, []);
});
