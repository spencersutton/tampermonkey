import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { createTestServer } from './vite.mjs';

const vite = await createTestServer();
after(() => vite.close());
const { authedFetch, me, onAuthChange, refreshSession } =
  await vite.ssrLoadModule('/src/app/server/auth.ts');

test('authenticated fetch preserves request options and supports every HeadersInit form', async t => {
  const response = new Response();
  const fetch = t.mock.method(globalThis, 'fetch', async () => response);
  for (const supplied of [
    undefined,
    { Accept: 'application/json', 'x-tlx-client': '0' },
    [
      ['Accept', 'application/json'],
      ['x-tlx-client', '0'],
    ],
    new Headers({ Accept: 'application/json', 'x-tlx-client': '0' }),
  ]) {
    const original = [...new Headers(supplied)];
    const init = { method: 'POST', body: '{}', credentials: 'omit', headers: supplied };
    assert.equal(await authedFetch('/backend/test', init), response);
    const [url, options] = fetch.mock.calls.at(-1).arguments;
    assert.equal(url, '/backend/test');
    assert.equal(options.method, 'POST');
    assert.equal(options.body, '{}');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.headers.get('X-TLX-Client'), '1');
    assert.equal(options.headers.get('Accept'), supplied ? 'application/json' : null);
    assert.deepEqual([...new Headers(supplied)], original, 'caller headers are not mutated');
  }
  assert.equal(await authedFetch('/backend/test'), response);
  assert.equal(fetch.mock.calls.at(-1).arguments[1].headers.get('X-TLX-Client'), '1');
});

test('onAuthChange fires only when site login flips', async t => {
  let loggedIn = false;
  let loginChanges = 0;
  const unsubscribe = onAuthChange(() => {
    loginChanges++;
  });
  t.after(unsubscribe);
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      version: 'test',
      site: { loggedIn, email: null, name: null },
    }),
  );
  await refreshSession();
  assert.equal(me.peek().site.loggedIn, false);
  assert.equal(loginChanges, 0);

  loggedIn = true;
  await refreshSession();
  assert.equal(loginChanges, 1);
  await refreshSession();
  assert.equal(loginChanges, 1);
});
