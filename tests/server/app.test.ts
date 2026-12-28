// The server's HTTP side (src/server/app.ts): guards, logins, the /backend
// proxy (fed real captured site replies) and what it keeps from them, and
// static files. The rest of the API is in api.test.ts.
import { afterAll, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';

import { rawLot } from '../raw-lot.mjs';
import { jwt } from './fake-site';
import { fixture, setup, staticRoot } from './harness';
import { testDb } from './pg';

testDb();

const LOTS = fixture('lots-newly-listed.json');
const NOT_FOUND = fixture('lot-detail-not-found.json');
const ANONYMOUS_ME = fixture('auth-me-anonymous.json');
const DETAIL = fixture('lot-detail-with-brand-model.json');
afterAll(() => rmSync(staticRoot, { recursive: true }));

describe('guards', () => {
  test('without a password only local Host names are served, plus --allow-host', async () => {
    const { request } = await setup();
    expect((await request('/api/health')).status).toBe(200);
    const res = await request('/api/health', { host: 'evil.example:8765' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "Host 'evil.example' not allowed (use --allow-host, or set a password)",
    });
    expect((await request('/', { host: '[::1]:8765' })).status).toBe(200);
  });

  test('state-changing requests need X-TLX-Client', async () => {
    const { request, post } = await setup();
    expect((await request('/api/settings', { method: 'PUT', body: '{}' })).status).toBe(403);
    expect((await post('/api/pull')).status).toBe(200);
  });

  test("with a password, the API, proxy and websocket need this app's session cookie", async () => {
    const { request, post, store } = await setup({ password: 'pw' });
    for (const path of ['/api/catalog', '/backend/v1/auctions/lots/', '/ws']) {
      const res = await request(path);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'app_locked' });
    }
    expect((await request('/')).status).toBe(200);
    expect(await (await request('/api/me')).json()).toEqual({
      version: '1.0.0',
      app: { locked: true, password: true },
      site: null,
    });

    expect((await post('/api/app-login', { password: 'nope' })).status).toBe(401);
    const login = await post('/api/app-login', { password: 'pw' });
    expect(login.status).toBe(200);
    const setCookie = login.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toMatch(
      /^tlx_session=[\w-]{43}; Path=\/; Max-Age=7776000; HttpOnly; SameSite=Strict$/,
    );
    const cookie = setCookie.split(';')[0]!;
    expect((await request('/api/catalog', { headers: { Cookie: cookie } })).status).toBe(200);
    expect(await store.hasSession(cookie.split('=')[1]!, Duration.from({ minutes: 1 }))).toBe(true);

    const logout = await post('/api/app-logout', undefined, { Cookie: cookie });
    expect(logout.headers.get('Set-Cookie')).toContain('Max-Age=0');
    expect((await request('/api/catalog', { headers: { Cookie: cookie } })).status).toBe(401);
  });

  test('the session cookie is Secure behind TLS or an HTTPS proxy', async () => {
    const { post } = await setup({ password: 'pw' });
    const res = await post('/api/app-login', { password: 'pw' }, { 'X-Forwarded-Proto': 'https' });
    expect(res.headers.get('Set-Cookie')).toEndWith('; Secure');
  });
});

describe('site login', () => {
  test('logging in reports the site status and asks for a pull', async () => {
    const { post, pulls } = await setup();
    const res = await post('/api/site-login', { email: ' user@example.test ', password: 'right' });
    expect(await res.json()).toEqual({
      error: null,
      version: '1.0.0',
      app: { locked: false, password: false },
      site: { loggedIn: true, email: 'user@example.test', name: 'Test User' },
    });
    expect(pulls).toEqual(['started']);
  });

  test('a failed login is reported and asks for nothing', async () => {
    const { post, pulls } = await setup();
    const body = await (await post('/api/site-login', { email: 'a', password: 'wrong' })).json();
    expect(body.error).toBe('Wrong email or password.');
    expect(body.site.loggedIn).toBe(false);
    expect(pulls).toEqual([]);
  });

  test('logging out', async () => {
    const { post, session } = await setup({ loggedIn: true });
    const body = await (await post('/api/site-logout')).json();
    expect(body.site.loggedIn).toBe(false);
    expect(session.loggedIn()).toBe(false);
  });
});

describe('/backend proxy', () => {
  test("passes real site replies through, with the login token and only the site's headers", async () => {
    const { request, siteCalls, fake } = await setup({ loggedIn: true });
    const res = await request(LOTS.request.path, {
      headers: { Accept: 'application/json', Cookie: 'tlx_session=x', 'X-Other': 'y' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/json');
    expect(await res.json()).toEqual(LOTS.body);
    const [call] = siteCalls;
    expect(call?.headers.get('Authorization')).toBe(`Bearer ${fake.token}`);
    expect([...call!.headers.keys()].toSorted()).toEqual(['accept', 'authorization']);

    const missing = await request(NOT_FOUND.request.path.replace('/1/', '/1/x'));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual(NOT_FOUND.body);
  });

  test('bids go through with their body and headers', async () => {
    const { post, siteCalls } = await setup({
      loggedIn: true,
      site: () => Response.json({ is_leading: true }, { status: 201 }),
    });
    const res = await post(
      '/backend/v1/auctions/lots/5/bids',
      { amount: 7, type: 'next_increment' },
      { 'X-CSRF-Protection': '1', 'X-Bid-Type': 'next_increment' },
    );
    expect(res.status).toBe(201);
    expect(siteCalls[0]).toMatchObject({
      method: 'POST',
      body: '{"amount":7,"type":"next_increment"}',
    });
    expect(siteCalls[0]?.headers.get('X-Bid-Type')).toBe('next_increment');
    expect(siteCalls[0]?.headers.has('X-TLX-Client')).toBe(false);
  });

  test('a rejected token is refreshed and the request retried once', async () => {
    let rejected = '';
    const { request, fake, siteCalls } = await setup({
      loggedIn: true,
      site: call =>
        call.headers.get('Authorization') === `Bearer ${rejected}`
          ? Response.json(ANONYMOUS_ME.body, { status: 401 })
          : Response.json({ pickup_location: null }),
    });
    rejected = fake.token;
    fake.token = jwt(Date.now() / 1000 + 7200);
    const res = await request('/backend/v1/auth/me/');
    expect(res.status).toBe(200);
    expect(siteCalls.map(c => c.headers.get('Authorization'))).toEqual([
      `Bearer ${rejected}`,
      `Bearer ${fake.token}`,
    ]);
  });

  test('still rejected, a GET falls back to anonymous data but a POST does not', async () => {
    const { request, post, siteCalls, fake } = await setup({
      loggedIn: true,
      site: call =>
        call.headers.has('Authorization')
          ? Response.json(ANONYMOUS_ME.body, { status: 401 })
          : Response.json({ anonymous: true }),
    });
    fake.token = jwt(Date.now() / 1000 + 7200); // the refresh gets a new token, rejected too
    expect(await (await request('/backend/v1/auth/me/')).json()).toEqual({ anonymous: true });
    expect(siteCalls.map(c => c.headers.has('Authorization'))).toEqual([true, true, false]);
    const res = await post('/backend/v1/auctions/lots/5/bids', { amount: 1 });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual(ANONYMOUS_ME.body);
  });

  test('lot details are kept, and the history woken to use them', async () => {
    const { request, store } = await setup();
    const { similar, ...raw } = DETAIL.body as {
      similar: unknown[];
      id: number;
      auction_period: string;
      brand: string;
      description: string;
      title: string;
    };
    const cleanedDesc = raw.description
      .replace(/^Quantity:\s*1,\s*/, '')
      .replace(/\s+Lot Number:[^\n]*\nBrand:[^\n]*$/, '');
    const res = await request(DETAIL.request.path);
    expect(similar.length).toBeGreaterThan(0);
    expect(await res.json()).toStrictEqual({
      ...raw,
      description: cleanedDesc,
      quantity: 1,
    });
    expect(await store.lotMetadata(raw.id)).toBeNull();
    await store.replaceAll([rawLot(raw)]);
    await request(DETAIL.request.path);
    expect(await store.lotMetadata(raw.id)).toMatchObject({
      brand: raw.brand,
      quantity: 1,
      description: cleanedDesc,
    });

    // Subsequent detail fetches serve the DB's static fields without overwriting them.
    await store.sql`UPDATE lots SET title = 'DB Edited Title' WHERE id = ${raw.id}`;
    await store.sql.unsafe(
      `UPDATE lot_details SET description = 'DB Edited Description', brand = 'DB Brand', model = 'DB Model', quantity = 3 WHERE lot_id = $1`,
      [raw.id],
    );
    const second = await (await request(DETAIL.request.path)).json();
    expect(second.title).toBe('DB Edited Title');
    expect(second.description).toBe('DB Edited Description');
    expect(second.brand).toBe('DB Brand');
    expect(second.model).toBe('DB Model');
    expect(second.quantity).toBe(3);
    expect(await store.lotMetadata(raw.id)).toEqual({
      description: 'DB Edited Description',
      brand: 'DB Brand',
      model: 'DB Model',
      quantity: 3,
    });
  });

  test('Won/Lost pages get saved identities and the open lots relisting each item', async () => {
    const closedPage = (results: unknown[]) => Response.json({ count: results.length, results });
    const { request, store } = await setup({
      site: call =>
        call.path.startsWith('/backend/v1/auctions/control-panel/closed/won/')
          ? closedPage([
              { lot_id: 90, title: 'Something else' },
              { lot_id: 91, title: 'Cordless Drill' },
            ])
          : Response.json({}, { status: 404 }),
    });
    await store.replaceAll([
      rawLot({
        id: 1,
        title: 'Cordless drill',
        ends_at: new Date(Date.now() + 60_000).toISOString(),
      }),
      rawLot({ id: 2, title: 'Saw', ends_at: new Date(Date.now() + 60_000).toISOString() }),
    ]);
    await store.finishClose(90, rawLot({ id: 90, title: 'Something else' }));
    await store.saveLotDetail({ id: 90, brand: 'Acme', model: 'D-1' });
    const body = await (
      await request('/backend/v1/auctions/control-panel/closed/won/?page=1')
    ).json();
    expect(body.results).toEqual([
      { lot_id: 90, title: 'Something else', brand: 'Acme', model: 'D-1', relisted: [] },
      { lot_id: 91, title: 'Cordless Drill', relisted: [1] },
    ]);
  });

  test('Won/Lost pages upsert raw rows into won_lost', async () => {
    let status = 'awaiting_payment';
    const { request, store } = await setup({
      site: call => {
        if (call.path.startsWith('/backend/v1/auctions/control-panel/closed/won/')) {
          return Response.json({
            count: 1,
            results: [
              {
                lot_id: 90,
                auction_period: '2026-12',
                title: 'Cordless Drill',
                lot_number: 'A-1',
                location_name: 'Raleigh',
                final_price: 42,
                item_status: status,
                collect_by_date: '2026-12-22',
              },
            ],
          });
        }
        if (call.path.startsWith('/backend/v1/auctions/control-panel/closed/lost/')) {
          return Response.json({
            count: 1,
            results: [{ lot_id: 91, title: 'Saw', final_price: 15 }],
          });
        }
        return Response.json({}, { status: 404 });
      },
    });
    await request('/backend/v1/auctions/control-panel/closed/won/?page=1');
    await request('/backend/v1/auctions/control-panel/closed/lost/?page=1');
    status = 'picked_up';
    await request('/backend/v1/auctions/control-panel/closed/won/?page=1');

    const saved = await store.sql.unsafe<
      {
        lot_id: string;
        section: string;
        title: string;
        final_price: number;
        item_status: string | null;
        collect_by_date: string | null;
        raw_title: string;
      }[]
    >(
      `SELECT lot_id, section, title, final_price, item_status, collect_by_date, raw->>'title' AS raw_title
       FROM won_lost ORDER BY lot_id`,
    );
    expect([...saved]).toEqual([
      {
        lot_id: '90',
        section: 'won',
        title: 'Cordless Drill',
        final_price: 42,
        item_status: 'picked_up',
        collect_by_date: '2026-12-22',
        raw_title: 'Cordless Drill',
      },
      {
        lot_id: '91',
        section: 'lost',
        title: 'Saw',
        final_price: 15,
        item_status: null,
        collect_by_date: null,
        raw_title: 'Saw',
      },
    ]);
  });

  test('an unreachable site is a 502', async () => {
    const { request } = await setup({
      site: () => {
        throw new TypeError('fetch failed');
      },
    });
    const res = await request('/backend/v1/auctions/filter-config/');
    expect(res.status).toBe(502);
    expect((await res.json()).error).toStartWith('Couldn’t reach the site');
  });

  test('bids over the lot’s retail price are refused without reaching the site', async () => {
    const { post, siteCalls, store } = await setup({
      loggedIn: true,
      site: () => Response.json({ is_leading: true }, { status: 201 }),
    });
    await store.replaceAll([rawLot({ id: 5, estimated_retail_price: 40 })]);
    const bid = (amount: number) =>
      post('/backend/v1/auctions/lots/5/bids', { amount }, { 'X-CSRF-Protection': '1' });
    const refused = await bid(41);
    expect(refused.status).toBe(422);
    expect((await refused.json()).error).toContain('retail price');
    expect(siteCalls).toEqual([]);
    expect((await bid(40)).status).toBe(201);
    expect(siteCalls).toHaveLength(1);
  });

  test('accepted watchlist toggles and bids persist to the catalog store', async () => {
    const { request, post, store } = await setup({
      loggedIn: true,
      site: call => {
        if (call.path.endsWith('/watchlist/')) {
          return new Response(null, { status: call.method === 'DELETE' ? 204 : 201 });
        }
        if (call.path === '/backend/v1/auctions/lots/5/bids') {
          return Response.json(
            { is_leading: true, current_price: 12, min_next_bid: 14, version: 3 },
            { status: 201 },
          );
        }
        return Response.json({}, { status: 404 });
      },
    });
    await store.replaceAll([
      rawLot({
        id: 5,
        auction_period: 'p1',
        current_price: 10,
        next_min_increment: 12,
        version: 2,
        is_watchlisted: true,
        has_bid: false,
        your_standing: null,
      }),
    ]);
    const seq0 = await store.seq();

    // Unwatching persists to the store and bumps seq.
    const unwatch = await request('/backend/v1/auctions/control-panel/lots/p1/5/watchlist/', {
      method: 'DELETE',
      headers: { 'X-TLX-Client': '1', 'X-CSRF-Protection': '1' },
    });
    expect(unwatch.status).toBe(204);
    expect((await store.lot(5))?.is_watchlisted).toBe(false);
    const seq1 = await store.seq();
    expect(seq1).toBeGreaterThan(seq0);

    // Re-watching persists too.
    const watch = await post('/backend/v1/auctions/control-panel/lots/p1/5/watchlist/', {});
    expect(watch.status).toBe(201);
    expect((await store.lot(5))?.is_watchlisted).toBe(true);

    // Bidding persists standing, has_bid, and newer version/price.
    const bid = await post('/backend/v1/auctions/lots/5/bids', { amount: 25 });
    expect(bid.status).toBe(201);
    const afterBid = await store.lot(5);
    expect(afterBid).toMatchObject({
      has_bid: true,
      your_standing: { is_leading: true, your_max_bid: 25 },
      current_price: 12,
      next_min_increment: 14,
      version: 3,
    });
    expect((await store.changes(seq1)).lots.map(l => l.id)).toContain(5);
  });

  test('raising a winning max keeps the bid reply and catalog winning unless beaten', async () => {
    let reply: Record<string, unknown> = { current_price: 12, is_leading: false };
    const { post, store } = await setup({
      loggedIn: true,
      site: () => Response.json(reply, { status: 201 }),
    });
    await store.replaceAll([
      rawLot({
        id: 5,
        current_price: 12,
        has_bid: true,
        your_standing: { is_leading: true, your_max_bid: 20 },
      }),
    ]);
    const raise = async (amount: number, leading: boolean) => {
      const response = await post('/backend/v1/auctions/lots/5/bids', { amount });
      expect(await response.json()).toMatchObject({ is_leading: leading });
      expect((await store.lot(5))?.your_standing).toEqual({
        is_leading: leading,
        your_max_bid: amount,
      });
    };
    await raise(25, true);
    reply = {};
    await raise(30, true);
    reply = { current_price: 35, is_leading: false, is_max_collision: true };
    await raise(35, false);
  });

  test('soft-close bids extend ends_at in the store and live detail fetches reopen prematurely closed lots', async () => {
    const soon = new Date(Date.now() + 30_000).toISOString();
    const reopenedEnd = new Date(Date.now() + 120_000).toISOString();
    const detailBody = {
      ...(DETAIL.body as Record<string, unknown>),
      id: 99,
      auction_period: 'p1',
      status: 'live',
      ends_at: reopenedEnd,
      version: 9,
    };
    const { post, request, store } = await setup({
      loggedIn: true,
      site: call => {
        if (call.path === '/backend/v1/auctions/lots/5/bids') {
          return Response.json(
            { is_leading: true, current_price: 15, min_next_bid: 16, version: 4 },
            { status: 201 },
          );
        }
        if (call.path === '/backend/v1/auctions/lots/p1/99/') {
          return Response.json(detailBody);
        }
        return Response.json({}, { status: 404 });
      },
    });
    await store.replaceAll([
      rawLot({ id: 5, version: 3, current_price: 10, ends_at: soon }),
      rawLot({ id: 99, auction_period: 'p1', version: 8, ends_at: soon }),
    ]);

    // Bidding within 2 minutes extends stored ends_at by ~2 minutes even when the reply omits ends_at.
    const beforeBid = Date.now();
    const bidRes = await post('/backend/v1/auctions/lots/5/bids', { amount: 20 });
    expect(bidRes.status).toBe(201);
    const updated = await store.lot(5);
    expect(Date.parse(updated!.ends_at)).toBeGreaterThanOrEqual(beforeBid + 2 * 60_000 - 1_000);

    // If lot 99 was prematurely closed, fetching its still-live detail reopens it in the store.
    await store.replaceAll([
      rawLot({ id: 5, version: 4, current_price: 15, ends_at: updated!.ends_at }),
    ]);
    expect(await store.lot(99)).toBeNull();
    const detailRes = await request('/backend/v1/auctions/lots/p1/99/');
    expect(detailRes.status).toBe(200);
    expect(await store.lot(99)).toMatchObject({ status: 'live', ends_at: reopenedEnd });
  });

  test('authenticated lot details persist account fields, anonymous details do not wipe them', async () => {
    const raw = DETAIL.body as Record<string, unknown> & { id: number; auction_period: string };
    let detailPayload: Record<string, unknown> = {
      ...raw,
      version: 4,
      current_price: 18,
      is_watchlisted: false,
      has_bid: true,
      your_standing: { is_leading: false, your_max_bid: 15 },
    };
    const { request, store } = await setup({
      loggedIn: true,
      site: () => Response.json(detailPayload),
    });
    await store.replaceAll([
      rawLot({
        id: raw.id,
        auction_period: raw.auction_period,
        version: 4,
        current_price: 18,
        is_watchlisted: true,
        has_bid: false,
        your_standing: null,
      }),
    ]);

    // Equal-version authenticated detail updates account fields in the store.
    expect((await request(DETAIL.request.path)).status).toBe(200);
    expect(await store.lot(raw.id)).toMatchObject({
      version: 4,
      is_watchlisted: false,
      has_bid: true,
      your_standing: { is_leading: false, your_max_bid: 15 },
    });

    // An older-version detail response does not roll back stored state.
    detailPayload = {
      ...raw,
      version: 3,
      current_price: 10,
      is_watchlisted: true,
      has_bid: false,
      your_standing: null,
    };
    expect((await request(DETAIL.request.path)).status).toBe(200);
    expect(await store.lot(raw.id)).toMatchObject({
      version: 4,
      current_price: 18,
      is_watchlisted: false,
      has_bid: true,
      your_standing: { is_leading: false, your_max_bid: 15 },
    });

    // An anonymous detail fetch never wipes existing account fields, though it can update live price.
    const anon = await setup({
      loggedIn: false,
      site: () =>
        Response.json({
          ...raw,
          version: 5,
          current_price: 22,
          is_watchlisted: false,
          has_bid: false,
          your_standing: null,
        }),
    });
    await anon.store.replaceAll([
      rawLot({
        id: raw.id,
        auction_period: raw.auction_period,
        version: 4,
        current_price: 18,
        is_watchlisted: true,
        has_bid: true,
        your_standing: { is_leading: true, your_max_bid: 30 },
      }),
    ]);
    expect((await anon.request(DETAIL.request.path)).status).toBe(200);
    expect(await anon.store.lot(raw.id)).toMatchObject({
      version: 5,
      current_price: 22,
      is_watchlisted: true,
      has_bid: true,
      your_standing: { is_leading: true, your_max_bid: 30 },
    });
  });
});

describe('requests', () => {
  test('oversized bodies are refused', async () => {
    const { request, store } = await setup();
    const res = await request('/api/settings', {
      method: 'PUT',
      headers: { 'X-TLX-Client': '1' },
      body: JSON.stringify({ value: 'x'.repeat(4 * 1024 * 1024) }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Request body too large' });
    expect((await store.settings()).rev).toBe(0);
  });

  test('bad JSON is a 400, and unknown API paths a 404', async () => {
    const { request, send } = await setup();
    const res = await request('/api/settings', {
      method: 'PUT',
      headers: { 'X-TLX-Client': '1' },
      body: '{',
    });
    expect(res.status).toBe(400);
    expect((await send('PUT', '/api/settings', [1])).status).toBe(400);
    expect((await request('/api/nope')).status).toBe(404);
  });

  test('GET /api/catalog?force=1 bypasses full-catalog caches', async () => {
    const { request, store } = await setup();
    await store.replaceAll([rawLot({ id: 1, estimated_retail_price: 100 })], { fetchedAt: 1 });
    const first = (await (await request('/api/catalog?since=0')).json()) as {
      full: boolean;
      lots: Lot[];
    };
    expect(first.full).toBe(true);
    expect(first.lots[0]?.estimated_retail_price).toBe(100);

    // Direct SQL edit on lots does not bump meta.seq, so a normal cached full fetch stays stale.
    await store.sql.unsafe('UPDATE lots SET estimated_retail_price = 250 WHERE id = 1');
    const cached = (await (await request('/api/catalog?since=0')).json()) as { lots: Lot[] };
    expect(cached.lots[0]?.estimated_retail_price).toBe(100);

    const forced = (await (await request('/api/catalog?since=1&force=1')).json()) as {
      full: boolean;
      lots: Lot[];
    };
    expect(forced.full).toBe(true);
    expect(forced.lots[0]?.estimated_retail_price).toBe(250);
  });
});

describe('static files', () => {
  test('pages are always fresh, hashed assets cached for good, and nothing outside is served', async () => {
    const { request } = await setup();
    for (const path of [
      '/',
      '/tlx',
      '/tlx/',
      '/closed',
      '/closed/',
      '/brands',
      '/brands/',
      '/filters',
      '/filters/',
    ]) {
      const res = await request(path);
      expect(await res.text()).toContain('TL Catalog');
      expect(res.headers.get('Cache-Control')).toBe('no-cache');
      expect(res.headers.get('Content-Type')).toStartWith('text/html');
    }
    const asset = await request('/assets/app-1234.js', { headers: { 'Accept-Encoding': 'gzip' } });
    expect(asset.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(asset.headers.get('Content-Encoding')).toBe('gzip');
    const map = await request('/assets/app-1234.js.map');
    expect(map.status).toBe(200);
    expect(map.headers.get('Content-Type')).toStartWith('application/json');
    expect(map.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(await map.json()).toMatchObject({ version: 3, file: 'app-1234.js' });
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets', '/nope.js']) {
      expect((await request(path)).status).toBe(404);
    }
  });

  test('every reply says nosniff, no-referrer, and no-store unless cacheable', async () => {
    const { request } = await setup();
    const res = await request('/api/health');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});
