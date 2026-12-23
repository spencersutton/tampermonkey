// A whole server in memory for HTTP tests: the real store, catalog, history and
// app, with the site faked (next-auth by FakeSite, the API by real captured
// replies unless a test answers itself).
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createApp } from '../../src/server/app';
import { BrandRater } from '../../src/server/brandrater';
import { Catalog } from '../../src/server/catalog';
import { History } from '../../src/server/history';
import { SiteSession } from '../../src/server/session';
import { SiteApi } from '../../src/server/site';
import { FakeSite } from './fake-site';
import { fakeFetch } from './helpers';
import { openTestStore } from './pg';

export interface Captured {
  request: { path: string };
  status: number;
  contentType: string;
  body: unknown;
}
export const fixture = (name: string): Captured =>
  JSON.parse(readFileSync(new URL(`../fixtures/site/${name}`, import.meta.url), 'utf8'));
const CAPTURED = [
  'lots-newly-listed.json',
  'lots-ending-soonest.json',
  'lot-detail-with-brand-model.json',
  'lot-detail-without-brand-model.json',
].map(fixture);
const NOT_FOUND = fixture('lot-detail-not-found.json');

export const staticRoot = mkdtempSync(join(tmpdir(), 'tlx-app-'));
const staticDir = join(staticRoot, 'static');
mkdirSync(join(staticDir, 'assets'), { recursive: true });
writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>TL Catalog</title>');
writeFileSync(join(staticDir, 'tags.html'), '<!doctype html><title>Tags</title>');
writeFileSync(
  join(staticDir, 'assets', 'app-1234.js'),
  `console.log(${JSON.stringify('x'.repeat(5000))});\n//# sourceMappingURL=app-1234.js.map\n`,
);
writeFileSync(
  join(staticDir, 'assets', 'app-1234.js.map'),
  JSON.stringify({ version: 3, file: 'app-1234.js', sources: ['src/web.tsx'], mappings: '' }),
);
writeFileSync(join(staticRoot, 'secret.txt'), 'not for the web');

interface SiteCall {
  method: string;
  path: string;
  headers: Headers;
  body: string;
}

export interface Options {
  password?: string;
  loggedIn?: boolean;
  /** Answer the site's API; by default, captured replies for their paths and a 404 otherwise. */
  site?: (call: SiteCall) => Response;
  /** Custom fetch for BrandRater; when provided, wires a BrandRater into the app. */
  brandRaterFetch?: typeof fetch;
}

export async function setup(options: Options = {}) {
  const store = await openTestStore();
  const fake = new FakeSite();
  const siteCalls: SiteCall[] = [];
  const siteFetch = fakeFetch(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (!url.pathname.startsWith('/backend/')) {
      return fake.fetch(input, init);
    }
    const call = {
      method: init?.method ?? 'GET',
      path: url.pathname + url.search,
      headers: new Headers(init?.headers),
      body: init?.body ? new TextDecoder().decode(init.body as ArrayBuffer) : '',
    };
    siteCalls.push(call);
    if (options.site) {
      return options.site(call);
    }
    const captured = CAPTURED.find(c => c.request.path === call.path) ?? NOT_FOUND;
    return new Response(JSON.stringify(captured.body), {
      status: captured.status,
      headers: { 'Content-Type': captured.contentType },
    });
  });
  if (options.loggedIn) {
    await (await SiteSession.create(store, fake.fetch)).login('user@example.test', 'right');
  }
  // As after a restart: the login is in the database, and no refresh has run yet.
  const session = await SiteSession.create(store, fake.fetch);
  const site = new SiteApi(siteFetch);
  const history = new History(store, site, () => Promise.resolve());
  const catalog = new Catalog(store, session, history, site);
  const pulls: string[] = [];
  const requestPull = catalog.requestPull.bind(catalog);
  catalog.requestPull = async () => {
    const result = await requestPull();
    pulls.push(result);
    return result;
  };
  const brandRater = options.brandRaterFetch
    ? new BrandRater(store, 'test-key', undefined, undefined, options.brandRaterFetch)
    : null;
  const app = createApp({
    store,
    session,
    catalog,
    history,
    brandRater,
    password: options.password ?? null,
    staticDir,
    siteFetch,
    wrongPasswordDelay: new Duration(),
  });
  const request = (path: string, init: RequestInit & { host?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Host', init.host ?? '127.0.0.1:8765');
    return app.request(`http://${init.host ?? '127.0.0.1:8765'}${path}`, { ...init, headers });
  };
  const send = (
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    request(path, {
      method,
      headers: { 'X-TLX-Client': '1', 'Content-Type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    send('POST', path, body, headers);
  return { store, fake, session, site, history, catalog, pulls, siteCalls, request, send, post };
}
