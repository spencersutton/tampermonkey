import { timingSafeEqual, createHash, randomBytes } from 'node:crypto';
import { resolve, sep } from 'node:path';

import type { Server } from 'bun';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { getCookie } from 'hono/cookie';

import type {
  ClosedLotDetailReply,
  ClosedOpenMatch,
  ClosedSort,
  SoldFilter,
} from '../shared/closed';
import { SITE } from '../shared/constants';
import { isValidFilterRule } from '../shared/filters';
import { cleanType, MAX_TYPE_LENGTH } from '../shared/itemtype';
import { KEYS } from '../shared/keys';
import { endsAtMs, parseLotDescription, softCloseEndsAt, type RawLotDetail } from '../shared/lot';
import { normalizeReviewKey } from '../shared/reviews';
import { isSettingPatch, type SettingPatch } from '../shared/settingPatch';
// The HTTP side: serves the web app and everything it talks to. The app can't
// talk to the site directly: the site's API sends no CORS headers and its
// websocket only accepts its own Origin. So this server stands in for the site:
//
//   /backend/v1/...  the site's JSON API, with the server's login token added
//                    (refreshed and retried once on a 401, like the site's client)
//   /ws              the site's live-updates websocket, relayed (relay.ts)
//   /api/...         this server's own endpoints:
//     GET  /api/me                login state (this app's and the site's)
//     POST /api/app-login         {"password"}; sets the session cookie
//     POST /api/app-logout
//     POST /api/site-login        {"email", "password"}; the server signs in to the site
//     POST /api/site-logout
//     GET  /api/catalog?since=N   lots changed after sequence N, the id list, and pull status
//     POST /api/pull              start a full pull if one is allowed
//     GET  /api/lot-metadata?id=N   saved item details, without asking the site
//     GET  /api/settings          every synced setting, with the revision
//     PUT  /api/settings          {"patches": {"<key>": patch, ...}} merged in one transaction under one revision
//     PUT  /api/item-type         {"lotId", "itemType"}; correct every listing of the same item; replies with their lotIds
//     PUT  /api/lot-info          {"lotId", "title", "brand"}; edit a lot's title and brand
//     GET  /api/history?id=N      closed lots matching item N, most recent first
//     GET  /api/health
//
// Because the server is logged in to your account (and can bid), every request
// except the app's static files needs this app's own password (a session
// cookie, SameSite=Strict) once one is set. State-changing requests also need
// an `X-TLX-Client` header, which another site can't add without a CORS
// preflight that's never answered; websocket upgrades must come from this
// server's own Origin. Without a password, the Host header must be a local name
// (stops DNS rebinding).
import { ms, sleep } from '../shared/time';
import type { BrandRater } from './brandrater';
import type { Catalog } from './catalog';
import { HISTORY_LIMIT, type History } from './history';
import { field, isRecord, prop } from './json';
import { log } from './log';
import { connectUpstream, relayData, type RelayData } from './relay';
import { extractAmazonProductUrl, matchAllowedReviewSource, type ReviewFetcher } from './reviews';
import type { SiteSession } from './session';
import { VERSION, WS_URL } from './site';
import { BrandInputError, type LotPatch, parseBrandEdit, type Store } from './store';

const MAX_BODY = 4 * 1024 * 1024;
const SESSION_COOKIE = 'tlx_session';
const SESSION_MAX_AGE = Duration.from({ days: 90 });
const WRONG_PASSWORD_DELAY = Duration.from({ seconds: 1 });
const SITE_TIMEOUT = Duration.from({ seconds: 30 });
export const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1'];
const PUBLIC_PATHS = ['/api/me', '/api/app-login', '/api/health'].toSet();
// Request headers passed through to the site's API (the rest are dropped).
const PROXY_HEADERS = [
  'Accept',
  'Content-Type',
  'X-CSRF-Protection',
  'X-Bid-Surface',
  'X-Bid-Type',
];
// /backend replies the server keeps data from: lot details, Won/Lost pages, watchlist, and bids.
const LOT_DETAIL_PATH = /^\/backend\/v1\/auctions\/lots\/[^/]+\/\d+\/$/;
const CLOSED_PATH = /^\/backend\/v1\/auctions\/control-panel\/closed\/(won|lost)\/$/;
const WATCHLIST_PATH = /^\/backend\/v1\/auctions\/control-panel\/lots\/[^/]+\/(\d+)\/watchlist\/?$/;
const BID_PATH = /^\/backend\/v1\/auctions\/lots\/(\d+)\/bids\/?$/;
const SETTING_KEY = /^[A-Za-z0-9_]{1,64}$/;

function isValidFilters(value: unknown): boolean {
  return Array.isArray(value) && value.every(isValidFilterRule);
}

function isValidCustomCategories(value: unknown): boolean {
  if (!Array.isArray(value)) {
    return false;
  }
  return value.every(
    v =>
      isRecord(v) &&
      (v['id'] === undefined || typeof v['id'] === 'string') &&
      typeof v['name'] === 'string' &&
      v['name'].trim().length > 0 &&
      (v['parent'] === undefined || v['parent'] === null || typeof v['parent'] === 'string') &&
      Array.isArray(v['types']) &&
      v['types'].every(t => typeof t === 'string') &&
      (v['pinnedAttrs'] === undefined ||
        (Array.isArray(v['pinnedAttrs']) && v['pinnedAttrs'].every(a => typeof a === 'string'))),
  );
}
/** Reject a merged setting value that has the wrong shape for its key. */
function checkSetting(key: string, value: unknown) {
  if (key === KEYS.filters && !isValidFilters(value)) {
    throw new BadRequest(
      'Expected an array of filter rules with at least one property for filters',
    );
  }
  if (key === KEYS.customCategories && !isValidCustomCategories(value)) {
    throw new BadRequest(
      'Expected an array of { id?, name, parent?, types, pinnedAttrs? } for tlxCustomCategories',
    );
  }
}

const MAX_ID = Number.MAX_SAFE_INTEGER;
const PAGES: Record<string, string> = {
  '/': 'index.html',
  '/tlx': 'index.html',
  '/tlx/': 'index.html',
  '/closed': 'index.html',
  '/closed/': 'index.html',
  '/brands': 'index.html',
  '/brands/': 'index.html',
  '/filters': 'index.html',
  '/filters/': 'index.html',
};

const CLOSED_SORT_LIST: readonly ClosedSort[] = [
  'ended_desc',
  'ended_asc',
  'price_asc',
  'price_desc',
  'retail_desc',
  'pct_asc',
  'bids_desc',
  'brand_model_asc',
];

function parseClosedSort(raw: string | undefined): ClosedSort {
  return CLOSED_SORT_LIST.find(s => s === raw) ?? 'ended_desc';
}

function finiteNum(v: string | undefined): number | null {
  if (v === undefined || v.trim() === '') {
    return null;
  }
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const DAY_MS = Duration.from({ days: 1 }).total('milliseconds');

export interface Deps {
  store: Store;
  session: SiteSession;
  catalog: Catalog;
  history: History;
  brandRater?: BrandRater | null;
  reviewFetcher?: ReviewFetcher | null;
  password: string | null;
  allowHosts?: string[];
  tls?: boolean;
  staticDir: string;
  siteFetch?: typeof fetch;
  wsUrl?: string;
  /** Pause after a wrong app password, to slow down guessing. */
  wrongPasswordDelay?: Duration;
}

type Env = { Bindings: Server<RelayData> }; // Bun passes its server to fetch

class BadRequest extends Error {}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
const error = (status: number, message: string) => json({ error: message }, status);

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const body = await req.arrayBuffer();
  let d: unknown;
  try {
    d = body.byteLength ? JSON.parse(new TextDecoder().decode(body)) : null;
  } catch {
    throw new BadRequest('Invalid JSON');
  }
  if (!isRecord(d)) {
    throw new BadRequest('Expected a JSON object');
  }
  return d;
}

/** The hostname of a Host header, lowercase and without IPv6 brackets ('' if unreadable). */
function hostname(host: string | undefined): string {
  try {
    return new URL(`http://${host ?? ''}`).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return '';
  }
}

/** Parse a query parameter as an integer, or null. */
function integer(v: string | undefined): number | null {
  return v !== undefined && /^\s*[+-]?\d+\s*$/.test(v) ? Number(v) : null;
}

// Control/non-printable characters other than whitespace.
const UNPRINTABLE = /(?!\s)\p{C}/u;

const digest = (s: string) => createHash('sha256').update(s).digest();
const samePassword = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

export function createApp(deps: Deps) {
  const { store, session, catalog, history, password } = deps;
  const hosts = [...LOCAL_HOSTS, ...(deps.allowHosts ?? []).map(hostname)].toSet();
  const siteFetch = deps.siteFetch ?? fetch;
  const staticDir = resolve(deps.staticDir);
  const app = new Hono<Env>();

  const sessionId = (c: Context) => getCookie(c, SESSION_COOKIE) ?? null;
  const unlocked = async (c: Context) => {
    if (!password) {
      return true;
    }
    const sid = sessionId(c);
    return sid !== null && (await store.hasSession(sid, SESSION_MAX_AGE));
  };
  const secure = (c: Context) => Boolean(deps.tls) || c.req.header('X-Forwarded-Proto') === 'https';
  const cookie = (c: Context, value: string, maxAge: number) =>
    `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure(c) ? '; Secure' : ''}`;
  const me = async (c: Context, locked?: boolean) => {
    const isLocked = locked ?? !(await unlocked(c));
    return {
      version: VERSION,
      app: { locked: isLocked, password: Boolean(password) },
      site: isLocked ? null : session.status(),
    };
  };
  const status = async () => {
    const meta = await store.meta();
    return {
      now: Date.now(),
      meta,
      nextPullAt: await catalog.nextPullAt(meta),
      progress: catalog.progress && { ...catalog.progress },
      error: catalog.error,
    };
  };

  app.onError(e => {
    if (e instanceof BadRequest || e instanceof BrandInputError) {
      return error(400, e.message);
    }
    console.error(e);
    return error(500, 'Internal error');
  });
  app.notFound(() => error(404, 'Not found'));

  // Headers on every reply.
  app.use(async (c, next) => {
    await next();
    c.res.headers.set('X-Content-Type-Options', 'nosniff');
    c.res.headers.set('Referrer-Policy', 'no-referrer');
    if (!c.res.headers.has('Cache-Control')) {
      c.res.headers.set('Cache-Control', 'no-store');
    }
  });
  app.use(compress({ encoding: 'gzip' }));
  app.use(bodyLimit({ maxSize: MAX_BODY, onError: () => error(400, 'Request body too large') }));

  // Host, CSRF and password checks.
  app.use(async (c, next) => {
    const path = c.req.path;
    const host = hostname(c.req.header('Host'));
    if (!password && !hosts.has(host)) {
      return error(403, `Host '${host}' not allowed (use --allow-host, or set a password)`);
    }
    if (!['GET', 'HEAD'].includes(c.req.method) && !c.req.header('X-TLX-Client')) {
      return error(403, 'Missing X-TLX-Client header');
    }
    const guarded = ['/api/', '/backend/', '/ws'].some(p => path.startsWith(p));
    if (guarded && !PUBLIC_PATHS.has(path) && !(await unlocked(c))) {
      return error(401, 'app_locked');
    }
    return next();
  });

  // -- this server's API ------------------------------------------------------
  app.get('/api/health', () => json({ ok: true, version: VERSION }));
  app.get('/api/me', async c => json(await me(c)));
  app.post('/api/app-login', async c => {
    const given = field(await readJson(c.req.raw), 'password') ?? '';
    if (!password || samePassword(given, password)) {
      const sid = randomBytes(32).toString('base64url');
      await store.addSession(sid);
      const res = json(await me(c, false));
      res.headers.set('Set-Cookie', cookie(c, sid, SESSION_MAX_AGE.total('seconds')));
      return res;
    }
    await sleep(deps.wrongPasswordDelay ?? WRONG_PASSWORD_DELAY);
    return error(401, 'Wrong password.');
  });
  app.post('/api/app-logout', async c => {
    const sid = sessionId(c);
    if (sid) {
      await store.dropSession(sid);
    }
    const res = json(await me(c, Boolean(password)));
    res.headers.set('Set-Cookie', cookie(c, '', 0));
    return res;
  });
  app.post('/api/site-login', async c => {
    const d = await readJson(c.req.raw);
    const failed = await session.login(
      (field(d, 'email') ?? '').trim(),
      field(d, 'password') ?? '',
    );
    if (!failed) {
      await catalog.requestPull(); // pick up your standings and watchlist when allowed
    }
    return json({ error: failed, ...(await me(c)) });
  });
  app.post('/api/site-logout', async c => {
    await session.logout();
    return json(await me(c));
  });

  const metaInt = (map: Map<string, unknown>, key: string) => {
    const v = map.get(key);
    return typeof v === 'number' ? Math.trunc(v) : 0;
  };
  let fullLotsCache: { key: string; lotsJson: string } | null = null;
  let fullReplyCache: {
    key: string;
    at: number;
    json: string;
    gz: Uint8Array<ArrayBuffer> | null;
  } | null = null;
  const FULL_REPLY_TTL_MS = 5_000;

  app.get('/api/catalog', async c => {
    const since = Math.max(0, Number.parseInt(c.req.query('since') ?? '0', 10) || 0);
    const force = c.req.query('force') === '1';
    const metaMap = await store.getMetaMany(['seq', 'typesRev', 'settingsRev']);
    const seq = metaInt(metaMap, 'seq');
    const typesRev = metaInt(metaMap, 'typesRev');
    const settingsRev = metaInt(metaMap, 'settingsRev');
    const full = force || since === 0 || since > seq;
    if (full) {
      const st = await status();
      const lotsKey = `${seq}:${typesRev}`;
      const progressKey = st.progress ? `${st.progress.done}/${st.progress.total}` : '';
      const replyKey = `${lotsKey}:${settingsRev}:${st.meta.fetchedAt ?? ''}:${st.nextPullAt}:${progressKey}:${st.error ?? ''}`;
      const now = Date.now();
      if (
        force ||
        !fullReplyCache ||
        fullReplyCache.key !== replyKey ||
        now - fullReplyCache.at > FULL_REPLY_TTL_MS
      ) {
        let loadedSeq = seq;
        if (force || fullLotsCache?.key !== lotsKey) {
          const changes = await store.changes(0);
          loadedSeq = changes.seq;
          fullLotsCache = {
            key: `${loadedSeq}:${typesRev}`,
            lotsJson: JSON.stringify(changes.lots),
          };
        }
        const header = JSON.stringify({
          seq: loadedSeq,
          settingsRev,
          full: true,
          ids: null,
          ...st,
        });
        fullReplyCache = {
          key: replyKey,
          at: now,
          json: `${header.slice(0, -1)},"lots":${fullLotsCache.lotsJson}}`,
          gz: null,
        };
      }
      const acceptsGzip = /\bgzip\b/i.test(c.req.header('Accept-Encoding') ?? '');
      if (acceptsGzip) {
        fullReplyCache.gz ??= Bun.gzipSync(fullReplyCache.json);
        return new Response(fullReplyCache.gz, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Encoding': 'gzip',
            Vary: 'Accept-Encoding',
          },
        });
      }
      return new Response(fullReplyCache.json, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Vary: 'Accept-Encoding',
        },
      });
    }
    const [changes, st] = await Promise.all([store.changes(since), status()]);
    const isFull = since > changes.seq;
    return json({
      seq: changes.seq,
      settingsRev,
      full: isFull,
      ids: isFull ? null : changes.ids,
      ...st,
      lots: changes.lots,
    });
  });
  app.get('/api/brand-ratings', async () => json(await store.brandRatings()));
  app.get('/api/reviews', async () =>
    json({
      enabled: Boolean(deps.reviewFetcher),
      reviews: await store.allReviews(),
      fallbacks: await store.allFallbacks(),
    }),
  );
  app.put('/api/reviews', async c => {
    const body = await readJson(c.req.raw);
    const brand = typeof body['brand'] === 'string' ? body['brand'] : null;
    const model = typeof body['model'] === 'string' ? body['model'] : null;
    const norm = normalizeReviewKey(brand, model);
    if (!norm) {
      throw new BadRequest('Expected a valid model number');
    }
    const rawRating = body['rating'];
    if (
      typeof rawRating !== 'number' ||
      !Number.isFinite(rawRating) ||
      rawRating < 1 ||
      rawRating > 5
    ) {
      throw new BadRequest('Rating must be a number between 1 and 5');
    }
    const rawCount = body['reviewCount'];
    let reviewCount: number | null = null;
    if (rawCount !== undefined && rawCount !== null) {
      if (typeof rawCount !== 'number' || !Number.isFinite(rawCount) || rawCount < 0) {
        throw new BadRequest('reviewCount must be a non-negative integer');
      }
      reviewCount = Math.round(rawCount);
    }
    const rawUrl = body['url'];
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      throw new BadRequest('Expected a product url');
    }
    const source = matchAllowedReviewSource(rawUrl.trim());
    if (!source) {
      throw new BadRequest('URL must be from Amazon or an allowed retailer');
    }
    const canonicalUrl =
      source === 'amazon.com'
        ? (extractAmazonProductUrl(rawUrl.trim()) ?? rawUrl.trim())
        : rawUrl.trim();
    const rawTitle = body['matchedTitle'];
    const matchedTitle =
      typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim().slice(0, 300) : null;
    const saved = await store.saveReview(norm.brand, norm.model, {
      rating: Math.round(rawRating * 10) / 10,
      reviewCount,
      source,
      url: canonicalUrl,
      matchedTitle,
    });
    return json({ review: saved });
  });
  app.post('/api/reviews/lookup', async c => {
    const body = await readJson(c.req.raw);
    const force = body['force'] === true;
    let target: { brand: string | null; model: string | null; title?: string | null };
    const rawLotId = body['lotId'];
    if (rawLotId !== undefined) {
      if (
        typeof rawLotId !== 'number' ||
        !Number.isInteger(rawLotId) ||
        rawLotId <= 0 ||
        rawLotId > MAX_ID
      ) {
        throw new BadRequest('Expected a positive integer lotId');
      }
      const found = await store.lotReviewTarget(rawLotId);
      if (!found) {
        return error(404, 'No such lot');
      }
      target = found;
    } else {
      const brand = typeof body['brand'] === 'string' ? body['brand'] : null;
      const model = typeof body['model'] === 'string' ? body['model'] : null;
      const title = typeof body['title'] === 'string' ? body['title'] : null;
      target = { brand, model, title };
    }
    const norm = normalizeReviewKey(target.brand, target.model);
    if (!norm) {
      return json({ status: 'ineligible', review: null });
    }
    if (!force) {
      const cached = await store.reviewFor(norm.brand, norm.model);
      if (cached.fetched) {
        return json({
          status: cached.review ? 'found' : 'none',
          review: cached.review,
          ...(cached.fallback ? { fallback: cached.fallback } : {}),
        });
      }
    }
    if (!deps.reviewFetcher) {
      return json({ status: 'unconfigured', review: null });
    }
    try {
      return json(await deps.reviewFetcher.lookup(target, { force }));
    } catch (e) {
      log.warn(`review lookup failed: ${String(e)}`);
      return error(502, `Review lookup failed: ${String(e)}`);
    }
  });
  app.get('/api/brands', async () =>
    json({ ...(await store.brandDirectory()), canAutoRate: Boolean(deps.brandRater) }),
  );
  app.post('/api/brands/rate', async c => {
    if (!deps.brandRater) {
      return error(503, 'Brand rating is not configured (set TLX_LLM_KEY).');
    }
    const body = await readJson(c.req.raw);
    const rawBrandId = body['brandId'];
    if (rawBrandId !== undefined) {
      if (
        typeof rawBrandId !== 'number' ||
        !Number.isSafeInteger(rawBrandId) ||
        rawBrandId < 1 ||
        rawBrandId > MAX_ID
      ) {
        throw new BadRequest('Expected a valid brandId');
      }
      return json(await deps.brandRater.rateBrand(rawBrandId));
    }
    return json(await deps.brandRater.rateNow());
  });
  app.get('/api/brands/lots', async c => {
    const brandIdParam = c.req.query('brandId');
    const source = c.req.query('source');
    const page = integer(c.req.query('page') ?? '1');
    if (!page || page < 1 || page > MAX_ID) {
      throw new BadRequest('Expected a positive page number');
    }
    if (brandIdParam !== undefined) {
      const brandId = integer(brandIdParam);
      if (!brandId || brandId < 1 || brandId > MAX_ID) {
        throw new BadRequest('Expected a valid brandId');
      }
      return json(await store.brandLotsByBrand(brandId, page));
    }
    if (!source?.trim()) {
      throw new BadRequest('Expected a brandId or source name');
    }
    return json(await store.brandLots(source, page));
  });
  app.put('/api/brands', async c => {
    const edit = parseBrandEdit(await readJson(c.req.raw));
    try {
      const id = await store.editBrand(edit);
      if (edit.action !== 'rate') {
        history.wake();
      }
      return json({ id });
    } catch (reason) {
      if (prop(reason, 'errno') === '23505' || prop(reason, 'code') === '23505') {
        throw new BadRequest(
          'An existing brand or item conflicts with this change. Nothing was saved.',
        );
      }
      if (prop(reason, 'errno') === '2201B' || prop(reason, 'code') === '2201B') {
        throw new BadRequest('Invalid regular expression.');
      }
      throw reason;
    }
  });
  app.get('/api/lot-metadata', async c => {
    const id = integer(c.req.query('id'));
    if (id === null || id <= 0 || id > MAX_ID) {
      throw new BadRequest('Expected a positive lot id');
    }
    return json({ metadata: await store.lotMetadata(id) });
  });
  app.post('/api/pull', async () =>
    json({ result: await catalog.requestPull(), ...(await status()) }),
  );
  app.get('/api/settings', async c => {
    const since = Math.max(0, Number.parseInt(c.req.query('since') ?? '0', 10) || 0);
    return json(await store.settings(since));
  });
  app.put('/api/settings', async c => {
    const patches = (await readJson(c.req.raw))['patches'];
    if (!isRecord(patches)) {
      throw new BadRequest('Expected {"patches": {"<key>": <patch>, ...}}');
    }
    const entries: [string, SettingPatch][] = [];
    for (const [key, patch] of Object.entries(patches)) {
      if (!SETTING_KEY.test(key)) {
        throw new BadRequest(`Bad setting key '${key}'`);
      }
      if (!isSettingPatch(patch)) {
        throw new BadRequest(`Bad patch for ${key}`);
      }
      entries.push([key, patch]);
    }
    return json(await store.patchSettings(entries, checkSetting));
  });
  app.get('/api/history', async c => {
    const id = integer(c.req.query('id'));
    const lot = id === null ? null : await store.lot(id);
    if (!lot) {
      throw new BadRequest(id === null ? 'Expected a lot id' : 'No such open lot');
    }
    return json({ closes: (await history.closesFor(lot)).slice(0, HISTORY_LIMIT) });
  });
  app.get('/api/closed-lots', async c => {
    const sort = parseClosedSort(c.req.query('sort'));
    const rawSold = c.req.query('sold') ?? 'all';
    const sold: SoldFilter = rawSold === 'sold' || rawSold === 'unsold' ? rawSold : 'all';
    const days = finiteNum(c.req.query('days'));
    const sinceMs = days !== null && days > 0 ? Date.now() - days * DAY_MS : null;
    const minBidsRaw = integer(c.req.query('minBids'));
    const result = await store.browseClosedLots({
      q: c.req.query('q') ?? '',
      searchDescriptions: c.req.query('desc') === '1',
      categories: c.req.queries('category')?.filter(Boolean) ?? [],
      conditions: c.req.queries('condition')?.filter(Boolean) ?? [],
      locations: c.req.queries('location')?.filter(Boolean) ?? [],
      brands: c.req.queries('brand')?.filter(Boolean) ?? [],
      sold,
      includeUnconfirmed: c.req.query('includeUnconfirmed') === '1',
      priceMin: finiteNum(c.req.query('priceMin')),
      priceMax: finiteNum(c.req.query('priceMax')),
      retailMin: finiteNum(c.req.query('retailMin')),
      retailPctMax: finiteNum(c.req.query('retailPctMax')),
      minBids: minBidsRaw !== null && minBidsRaw >= 0 ? minBidsRaw : null,
      sinceMs,
      sort,
      page: integer(c.req.query('page')) ?? 1,
      perPage: integer(c.req.query('perPage')) ?? 60,
      includeFacets: c.req.query('facets') !== '0',
    });
    return json(result);
  });
  app.get('/api/closed-lots/:id', async c => {
    const id = integer(c.req.param('id'));
    if (id === null || id <= 0 || id > MAX_ID) {
      throw new BadRequest('Expected a positive integer lot id');
    }
    const lot = await store.closedLot(id);
    if (!lot) {
      return error(404, 'No such closed lot');
    }
    const relatedIds = (await history.closesFor(lot)).slice(0, HISTORY_LIMIT).map(r => r.id);
    const [otherCloses, openLots] = await Promise.all([
      store.closedBrowseItemsByIds(relatedIds),
      history.openMatchesFor(lot),
    ]);
    const openMatches: ClosedOpenMatch[] = openLots.map(l => ({
      id: l.id,
      title: l.title,
      auctionPeriod: l.auction_period,
      price: l.current_price,
      endsAt: l.endsAt,
      condition: l.condition.display_name,
      location: l.location.name,
      bidCount: l.bid_count,
      retail: l.estimated_retail_price,
      thumb: l.images[0]?.image_thumb ?? null,
    }));
    const reply: ClosedLotDetailReply = { lot, otherCloses, openMatches };
    return json(reply);
  });
  app.put('/api/item-type', async c => {
    const body = await readJson(c.req.raw);
    const id = prop(body, 'lotId');
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0 || id > MAX_ID) {
      throw new BadRequest('Expected a positive integer lotId');
    }
    const given = prop(body, 'itemType');
    const itemType = typeof given === 'string' ? cleanType(given) : '';
    if (
      typeof given !== 'string' ||
      given.length > MAX_TYPE_LENGTH ||
      UNPRINTABLE.test(given) ||
      !itemType
    ) {
      throw new BadRequest(`Item type must be 1 to ${MAX_TYPE_LENGTH} characters`);
    }
    const lot = await store.lot(id);
    if (!lot) {
      return error(404, 'No such catalog lot');
    }
    const changed = await store.saveLotTypes([[lot, itemType]], { manual: true });
    if (changed.size) {
      history.wake();
    }
    const ids = [
      id,
      ...changed
        .entries()
        .filter(([, t]) => t === itemType)
        .map(([i]) => i),
    ].toSet();
    return json({
      lotIds: ids
        .values()
        .toArray()
        .sortBy(n => n),
      itemType,
      seq: await store.seq(),
    });
  });
  const parseManualAttrBody = async (req: Request) => {
    const body = await readJson(req);
    const id = prop(body, 'lotId');
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0 || id > MAX_ID) {
      throw new BadRequest('Expected a positive integer lotId');
    }
    const rawName = prop(body, 'name');
    const rawValue = prop(body, 'value');
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    const value = typeof rawValue === 'string' ? rawValue.trim() : '';
    if (!name || name.length > 65 || UNPRINTABLE.test(name)) {
      throw new BadRequest('Attribute name must be 1 to 65 characters');
    }
    if (!value || value.length > 100 || UNPRINTABLE.test(value)) {
      throw new BadRequest('Attribute value must be 1 to 100 characters');
    }
    const lot = await store.lot(id);
    return { lot, name, value };
  };
  app.post('/api/manual-attr', async c => {
    const { lot, name, value } = await parseManualAttrBody(c.req.raw);
    if (!lot) {
      return error(404, 'No such catalog lot');
    }
    return json(await store.addManualAttr(lot, name, value));
  });
  app.delete('/api/manual-attr', async c => {
    const { lot, name, value } = await parseManualAttrBody(c.req.raw);
    if (!lot) {
      return error(404, 'No such catalog lot');
    }
    return json(await store.deleteManualAttr(lot, name, value));
  });
  app.put('/api/lot-info', async c => {
    const body = await readJson(c.req.raw);
    const id = prop(body, 'lotId');
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0 || id > MAX_ID) {
      throw new BadRequest('Expected a positive integer lotId');
    }
    const rawTitle = prop(body, 'title');
    const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
    if (!title || title.length > 500 || UNPRINTABLE.test(title) || /[\r\n]/.test(title)) {
      throw new BadRequest('Title must be 1 to 500 characters');
    }
    const rawBrand = prop(body, 'brand');
    let brand: string | null = null;
    if (rawBrand !== undefined && rawBrand !== null) {
      if (typeof rawBrand !== 'string') {
        throw new BadRequest('Brand must be a string or null');
      }
      const trimmed = rawBrand.trim();
      if (trimmed.length > 200 || UNPRINTABLE.test(trimmed) || /[\r\n]/.test(trimmed)) {
        throw new BadRequest('Brand must be at most 200 characters');
      }
      brand = trimmed || null;
    }
    const rawModel = prop(body, 'model');
    let model: string | null | undefined;
    if (rawModel !== undefined) {
      if (rawModel === null) {
        model = null;
      } else if (typeof rawModel !== 'string') {
        throw new BadRequest('Model must be a string or null');
      } else {
        const trimmed = rawModel.trim();
        if (trimmed.length > 200 || UNPRINTABLE.test(trimmed) || /[\r\n]/.test(trimmed)) {
          throw new BadRequest('Model must be at most 200 characters');
        }
        model = trimmed || null;
      }
    }
    const updated = await store.updateLotInfo(id, { title, brand, model });
    if (!updated) {
      return error(404, 'No such lot');
    }
    if (updated.changed) {
      history.wake();
    }
    return json({
      id: updated.id,
      title: updated.title,
      brand: updated.brand,
      model: updated.model,
      lot: updated.lot,
      seq: updated.seq,
    });
  });
  app.all('/api/*', () => error(404, 'Not found'));

  // -- the site's API ---------------------------------------------------------
  app.all('/backend/v1/*', async c => {
    const url = new URL(c.req.url);
    if (url.pathname.split('/').includes('..')) {
      return error(404, 'Not found');
    }
    const method = c.req.method;
    let body: ArrayBuffer | null = null;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      body = await c.req.raw.arrayBuffer();
    }
    // Never bid more than a lot's listed retail price (the app refuses too; this holds for any client).
    const bidOn = method === 'POST' ? BID_PATH.exec(url.pathname) : null;
    const bidLot = bidOn ? await store.lot(Number(bidOn[1])) : null;
    if (bidLot && body) {
      const refusal = overRetailBid(bidLot.estimated_retail_price, body);
      if (refusal) {
        return error(422, refusal);
      }
    }
    const send = async (token: string | null) => {
      const headers = new Headers();
      for (const h of PROXY_HEADERS) {
        const v = c.req.header(h);
        if (v) {
          headers.set(h, v);
        }
      }
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      return siteFetch(SITE + url.pathname + url.search, {
        method,
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(ms(SITE_TIMEOUT)),
        ...(body ? { body } : {}),
      });
    };
    let res: Response;
    let authed = false;
    try {
      const token = await session.token();
      authed = token !== null;
      res = await send(token);
      // A 401 means the request wasn't processed, so retrying is safe even for bids.
      if (res.status === 401 && token) {
        const fresh = await session.rejected(token);
        if (fresh) {
          res = await send(fresh);
        }
        if (res.status === 401 && method === 'GET') {
          authed = false;
          res = await send(null); // fall back to anonymous data
        }
      }
    } catch (e) {
      return error(502, `Couldn’t reach the site: ${String(e)}`);
    }
    let data: ArrayBuffer | string = await res.arrayBuffer();
    if (method === 'GET' && res.status === 200) {
      data = await keep(url.pathname, data, authed);
    } else if (res.ok && (method === 'POST' || method === 'DELETE')) {
      data = await keepMutation(method, url.pathname, body, data, bidLot);
    }
    return new Response(method === 'HEAD' ? null : data, {
      status: res.status,
      headers: { 'Content-Type': res.headers.get('Content-Type') ?? 'application/json' },
    });
  });

  function detailLotPatch(raw: Record<string, unknown>, authed: boolean): LotPatch {
    const patch: LotPatch = { requireFreshVersion: true };
    if (typeof raw['version'] === 'number') {
      patch.version = raw['version'];
    }
    if (typeof raw['current_price'] === 'number') {
      patch.current_price = raw['current_price'];
    }
    if (typeof raw['bid_count'] === 'number') {
      patch.bid_count = raw['bid_count'];
    }
    if (typeof raw['next_min_increment'] === 'number') {
      patch.next_min_increment = raw['next_min_increment'];
    }
    if (typeof raw['ends_at'] === 'string') {
      patch.ends_at = raw['ends_at'];
    }
    if (typeof raw['status'] === 'string') {
      patch.status = raw['status'];
    }
    if (authed) {
      if (typeof raw['is_watchlisted'] === 'boolean') {
        patch.is_watchlisted = raw['is_watchlisted'];
      }
      if (typeof raw['has_bid'] === 'boolean') {
        patch.has_bid = raw['has_bid'];
      }
      const standing = raw['your_standing'];
      if (standing === null) {
        patch.your_standing = null;
      } else if (isRecord(standing) && typeof standing['is_leading'] === 'boolean') {
        patch.your_standing = {
          is_leading: standing['is_leading'],
          your_max_bid:
            typeof standing['your_max_bid'] === 'number' ? standing['your_max_bid'] : null,
        };
      }
    }
    return patch;
  }

  /** Why a bid request goes over its retail price, or null if it doesn't. */
  function overRetailBid(retail: number, body: ArrayBuffer): string | null {
    let amount: unknown;
    try {
      amount = prop(JSON.parse(new TextDecoder().decode(body)), 'amount');
    } catch {
      return null; // not JSON: the site will refuse it
    }
    return typeof amount === 'number' && retail > 0 && amount > retail
      ? `Bid of $${amount} is more than the $${retail} retail price: bidding more isn’t allowed.`
      : null;
  }

  /**
   * Keep what the server wants from a site reply (lot details, closed lots' identities); returns
   * the reply to send on.
   */
  async function keep(
    path: string,
    data: ArrayBuffer,
    authed: boolean,
  ): Promise<ArrayBuffer | string> {
    try {
      if (LOT_DETAIL_PATH.test(path)) {
        const raw: unknown = JSON.parse(new TextDecoder().decode(data));
        if (isRecord(raw) && typeof raw['id'] === 'number') {
          const id = raw['id'];
          raw['similar'] = undefined;
          let open = await store.lot(id);
          const closed = open ? null : await store.closedLot(id);
          if (!open && !closed) {
            const parsed = parseLotDescription(
              typeof raw['description'] === 'string' ? raw['description'] : null,
            );
            raw['description'] = parsed.description ?? '';
            if (parsed.quantity !== null) {
              raw['quantity'] = parsed.quantity;
            }
            return JSON.stringify(raw);
          }
          if (
            !open &&
            closed &&
            raw['status'] === 'live' &&
            typeof raw['ends_at'] === 'string' &&
            endsAtMs({ ends_at: raw['ends_at'] }) > Date.now()
          ) {
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the site's lot detail (see tests/fixtures/site)
            await store.reopenLot(raw as unknown as RawLotDetail);
            open = await store.lot(id);
          } else {
            await store.patchLot(id, detailLotPatch(raw, authed));
          }
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the site's lot detail (see tests/fixtures/site)
          const saved = await store.saveLotDetail(raw as unknown as RawLotDetail);
          if (saved.identityChanged) {
            history.wake();
          }
          // Always serve the DB's versions of static fields (title, description, brand, model, etc.).
          raw['brand'] = saved.brand;
          raw['model'] = saved.model;
          raw['description'] = saved.description ?? '';
          if (saved.quantity !== null) {
            raw['quantity'] = saved.quantity;
          }
          if (open) {
            raw['title'] = open.title;
            raw['lot_number'] = open.lot_number;
            raw['auction_period'] = open.auction_period;
            raw['category'] = open.category;
            raw['condition'] = open.condition;
            raw['location'] = open.location;
            raw['is_transferable'] = open.is_transferable;
            raw['transfer_fee'] = open.transfer_fee;
            raw['estimated_retail_price'] = open.estimated_retail_price;
            if (open.images.length) {
              raw['images'] = open.images;
            }
          } else if (closed) {
            raw['title'] = closed.title;
            if (closed.retail !== null) {
              raw['estimated_retail_price'] = closed.retail;
            }
          }
          return JSON.stringify(raw);
        }
      } else {
        const closedMatch = CLOSED_PATH.exec(path);
        if (closedMatch) {
          const section = closedMatch[1] === 'won' ? 'won' : 'lost';
          const payload: unknown = JSON.parse(new TextDecoder().decode(data));
          const results = prop(payload, 'results');
          if (Array.isArray(results)) {
            const closed = results.filter(isRecord);
            await store.saveWonLost(section, closed);
            await store.annotateIdentities(closed, 'lot_id');
            await history.relisted(closed);
            return JSON.stringify(payload);
          }
        }
      }
    } catch (e) {
      log.warn(`couldn't keep data from ${path}: ${String(e)}`);
    }
    return data;
  }

  /** Persist accepted bid and watchlist mutations to the stored catalog row right away. */
  async function keepMutation(
    method: string,
    path: string,
    reqBody: ArrayBuffer | null,
    resData: ArrayBuffer,
    bidLot: Lot | null,
  ): Promise<ArrayBuffer | string> {
    let data: ArrayBuffer | string = resData;
    try {
      const watchMatch = WATCHLIST_PATH.exec(path);
      if (watchMatch) {
        await store.patchLot(Number(watchMatch[1]), { is_watchlisted: method === 'POST' });
        if (method === 'POST') {
          deps.reviewFetcher?.wake();
        }
        return data;
      }
      const bidMatch = method === 'POST' ? BID_PATH.exec(path) : null;
      if (bidMatch && reqBody) {
        const prior = bidLot?.your_standing;
        const req: unknown = JSON.parse(new TextDecoder().decode(reqBody));
        const reply: unknown = JSON.parse(new TextDecoder().decode(resData));
        const amount = prop(req, 'amount');
        if (typeof amount === 'number' && Number.isFinite(amount) && isRecord(reply)) {
          const price = reply['current_price'];
          if (
            prior?.is_leading &&
            prior.your_max_bid !== null &&
            amount > prior.your_max_bid &&
            !reply['is_max_collision'] &&
            reply['is_leading'] !== true &&
            (typeof price === 'number' ? price < amount : reply['is_leading'] == null)
          ) {
            reply['is_leading'] = true;
            data = JSON.stringify(reply);
          }
          const patch: LotPatch = {
            has_bid: true,
            your_standing: {
              is_leading: Boolean(reply['is_leading']),
              your_max_bid: amount,
            },
          };
          if (typeof reply['version'] === 'number') {
            patch.version = reply['version'];
            if (typeof reply['current_price'] === 'number') {
              patch.current_price = reply['current_price'];
            }
            if (typeof reply['min_next_bid'] === 'number') {
              patch.next_min_increment = reply['min_next_bid'];
            }
          }
          const replyEndsAt = typeof reply['ends_at'] === 'string' ? reply['ends_at'] : null;
          const advanced =
            (typeof reply['version'] === 'number' &&
              (!bidLot || reply['version'] > bidLot.version)) ||
            (typeof price === 'number' && bidLot != null && price > bidLot.current_price) ||
            !prior?.is_leading;
          let nextEndsAt: string | undefined;
          if (!bidLot) {
            nextEndsAt = replyEndsAt ?? undefined;
          } else if (replyEndsAt || advanced) {
            nextEndsAt = softCloseEndsAt(bidLot.ends_at, Date.now(), replyEndsAt);
          }
          if (nextEndsAt) {
            patch.ends_at = nextEndsAt;
            patch.status = 'live';
          }
          await store.patchLot(Number(bidMatch[1]), patch);
          deps.reviewFetcher?.wake();
        }
      }
    } catch (e) {
      log.warn(`couldn't keep mutation from ${method} ${path}: ${String(e)}`);
    }
    return data;
  }

  // -- the site's websocket -----------------------------------------------------
  app.get('/ws', async c => {
    const server = c.env as Server<RelayData> | undefined; // absent outside Bun.serve (tests)
    if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket' || !server) {
      return error(400, 'Expected a websocket upgrade');
    }
    const origin = c.req.header('Origin');
    if (origin) {
      let originHost = '';
      try {
        originHost = new URL(origin).host.toLowerCase();
      } catch {
        // an unreadable Origin is cross-origin
      }
      if (originHost !== (c.req.header('Host') ?? '').toLowerCase()) {
        return error(403, 'Cross-origin websocket');
      }
    }
    const protocols = (c.req.header('Sec-WebSocket-Protocol') ?? '')
      .split(',')
      .map(p => p.trim())
      .filter(Boolean);
    let upstream: WebSocket;
    try {
      upstream = await connectUpstream(deps.wsUrl ?? WS_URL, protocols);
    } catch (e) {
      return error(502, `Couldn’t reach the live-updates server: ${String(e)}`);
    }
    const headers = upstream.protocol ? { 'Sec-WebSocket-Protocol': upstream.protocol } : undefined;
    if (
      !server.upgrade(c.req.raw, { data: relayData(upstream), ...(headers ? { headers } : {}) })
    ) {
      upstream.close();
      return error(400, 'Websocket upgrade failed');
    }
    return new Response(null); // Bun answers the upgrade itself
  });

  // -- the app itself -----------------------------------------------------------
  app.on(['GET', 'HEAD'], '*', async c => {
    const name = PAGES[c.req.path] ?? c.req.path.replace(/^\/+/, '');
    const path = resolve(staticDir, name);
    const file = Bun.file(path);
    if (!path.startsWith(staticDir + sep) || !(await file.exists())) {
      return error(404, 'Not found');
    }
    // Built assets have content hashes in their names; the page itself must always be fresh.
    const cache = name.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    return new Response(c.req.method === 'HEAD' ? null : file, {
      headers: { 'Content-Type': file.type, 'Cache-Control': cache },
    });
  });

  return app;
}
