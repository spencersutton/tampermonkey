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
const { resolveVisit } = await vite.ssrLoadModule('/src/app/logic/catalog.ts');
const { normalizeView, firstSeenAfter } = await vite.ssrLoadModule('/src/app/logic/view.ts');
const { ago, timeLabel, countdown } = await vite.ssrLoadModule('/src/app/logic/util.ts');

test('ignores browser copies of server-backed timestamp settings', () => {
  storage.set(`tlx:${KEYS.lastVisit}`, JSON.stringify('1970-01-01T00:00:00.123Z'));
  storage.set(
    `tlx:${KEYS.savedSearches}`,
    JSON.stringify([{ id: 'one', lastViewedAt: '1970-01-01T00:00:00.456Z' }]),
  );
  assert.equal(getSetting(KEYS.lastVisit), null);
  assert.deepEqual(getSetting(KEYS.savedSearches), []);
});

test('restores serialized new-since filters', () => {
  assert.equal(normalizeView({ newSince: 123 }).newSince, 123);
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

test('resolveVisit keeps `since` across reloads within the gap and advances it after a gap away', () => {
  const gap = Duration.from({ minutes: 30 });
  const M = 60_000;
  const t0 = 1_000_000_000;

  // First visit ever: starts at `now` when there are no lots.
  const first = resolveVisit(null, [], t0, gap);
  assert.deepEqual(first, { since: t0, at: t0 });

  // Refresh 5 minutes later: stays in the same visit, keeping `since`.
  const reloaded = resolveVisit(first, [], t0 + 5 * M, gap);
  assert.deepEqual(reloaded, { since: t0, at: t0 + 5 * M });

  // Come back 35 minutes after last activity: starts a new visit from previous `at`.
  const next = resolveVisit(reloaded, [], t0 + 40 * M, gap);
  assert.deepEqual(next, { since: t0 + 5 * M, at: t0 + 40 * M });

  // Legacy plain-number stored value upgrades cleanly.
  assert.deepEqual(resolveVisit(t0, [], t0 + 5 * M, gap), { since: t0, at: t0 + 5 * M });
  assert.deepEqual(resolveVisit(t0, [], t0 + 35 * M, gap), { since: t0, at: t0 + 35 * M });
});
