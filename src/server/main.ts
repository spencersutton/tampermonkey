// Runs the tlx server: the web app (phones included), backed by its own catalog
// pulls, synced settings and login to the site.
//
//   npm run server                                             # this computer only: http://127.0.0.1:8765
//   TLX_PASSWORD='pick-one' npm run server -- --host 0.0.0.0   # also your phone
//   npm run server -- --help
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import '../shared/monkeypatch';
import '../shared/globals';
import { ms } from '../shared/time';
import { createApp, LOCAL_HOSTS } from './app';
import { AttrExtractor } from './attrextractor';
import { BrandRater } from './brandrater';
import { Catalog } from './catalog';
import { Details } from './details';
import { History } from './history';
import { DEFAULT_MODEL, DEFAULT_URL, Labeller } from './itemtypes';
import { log, setVerbose } from './log';
import { relayHandler, type RelayData } from './relay';
import { ReviewFetcher } from './reviews';
import { SiteSession } from './session';
import { SiteApi } from './site';
import { SmartHomeTagger } from './smarthome';
import { DEFAULT_DB_URL, Store } from './store';
import { TypeCategorizer } from './typecategorizer';

const env = (name: string) => process.env[name];
const REPO = new URL('../../', import.meta.url).pathname;
const STATIC_DIR = join(REPO, 'dist');
const DEFAULT_DB = env('TLX_DB') ?? env('DATABASE_URL') ?? DEFAULT_DB_URL;
const TOKEN_CHECK = Duration.from({ minutes: 1 }); // refresh the token before it expires, for background pulls too

const HELP = `Usage: npm run server -- [options]

The /tlx catalog as a web app (phones included), backed by its own catalog
pulls, synced settings and login to the site.

  --host HOST                 address to listen on (default 127.0.0.1; 0.0.0.0 for your phone)
  --port PORT                 (default 8765)
  --db URL                    PostgreSQL connection URL (or TLX_DB / DATABASE_URL; default ${DEFAULT_DB_URL})
  --password PASSWORD         password for the app (or set TLX_PASSWORD); required unless listening on loopback only
  --llm-key KEY               API key for LLM workers: item types, custom categories, brand ratings, attributes & smart home tags (or set TLX_LLM_KEY)
  --llm-url URL               OpenAI-compatible API base URL (or TLX_LLM_URL; default ${DEFAULT_URL})
  --llm-model MODEL           model for LLM workers (or TLX_LLM_MODEL; default ${DEFAULT_MODEL})
  --serper-key KEY            Serper.dev API key for item review scores (or set SERPER_API_KEY)
  --tls-cert FILE             serve HTTPS with this certificate (PEM)
  --tls-key FILE              private key for --tls-cert
  --allow-host NAME           extra Host name to accept when there's no password (repeatable)
  -v, --verbose               log every request
`;

function fail(message: string): never {
  console.error(`tlx-server: ${message}`);
  process.exit(2);
}

const isLoopback = (host: string) =>
  LOCAL_HOSTS.includes(host) || /^127\.\d+\.\d+\.\d+$/.test(host) || host === '[::1]';

async function main() {
  const { values: args } = parseArgs({
    options: {
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: '8765' },
      db: { type: 'string', default: DEFAULT_DB },
      password: { type: 'string' },
      'llm-key': { type: 'string' },
      'llm-url': { type: 'string' },
      'llm-model': { type: 'string' },
      'serper-key': { type: 'string' },
      'tls-cert': { type: 'string' },
      'tls-key': { type: 'string' },
      'allow-host': { type: 'string', multiple: true, default: [] },
      verbose: { type: 'boolean', short: 'v', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (args.help) {
    console.log(HELP);
    process.exit(0);
  }
  setVerbose(args.verbose);
  const password = args.password ?? env('TLX_PASSWORD') ?? null;
  if (!password && !isLoopback(args.host)) {
    fail(
      'set --password (or TLX_PASSWORD) to listen beyond this machine; the server can bid as you.',
    );
  }
  if (Boolean(args['tls-cert']) !== Boolean(args['tls-key'])) {
    fail('--tls-cert and --tls-key go together.');
  }
  if (!existsSync(join(STATIC_DIR, 'index.html'))) {
    log.warn(
      `the web app isn't built (${STATIC_DIR}/index.html is missing): run \`npm run build\``,
    );
  }

  const store = await Store.open(args.db);
  const site = new SiteApi();
  const session = await SiteSession.create(store);
  const history = new History(store, site);
  const details = new Details(store, site);
  const catalog = new Catalog(store, session, history, site);
  const shutdown = new AbortController();
  const loops: Promise<void>[] = [
    catalog.runForever(shutdown.signal),
    history.runForever(shutdown.signal),
    details.runForever(shutdown.signal),
  ];
  history.wake(); // finish what the last run left
  details.wake(); // finish what the last run left
  const llmKey = args['llm-key'] ?? env('TLX_LLM_KEY');
  let labeller: Labeller | null = null;
  let brandRater: BrandRater | null = null;
  let typeCategorizer: TypeCategorizer | null = null;
  let attrExtractor: AttrExtractor | null = null;
  let smartHomeTagger: SmartHomeTagger | null = null;
  if (llmKey) {
    const llmUrl = args['llm-url'] ?? env('TLX_LLM_URL') ?? DEFAULT_URL;
    const llmModel = args['llm-model'] ?? env('TLX_LLM_MODEL') ?? DEFAULT_MODEL;
    labeller = new Labeller(store, llmKey, llmUrl, llmModel);
    typeCategorizer = new TypeCategorizer(store, llmKey, llmUrl, llmModel);
    brandRater = new BrandRater(store, llmKey, llmUrl, llmModel);
    attrExtractor = new AttrExtractor(store, llmKey, llmUrl, llmModel);
    smartHomeTagger = new SmartHomeTagger(store, llmKey, llmUrl, llmModel);
    labeller.onNewTypes = items => typeCategorizer?.enqueue(items);
    labeller.afterLabel = () => {
      history.wake();
      attrExtractor?.wake();
      smartHomeTagger?.wake();
    };
    loops.push(
      labeller.runForever(shutdown.signal),
      typeCategorizer.runForever(shutdown.signal),
      brandRater.runForever(shutdown.signal),
      attrExtractor.runForever(shutdown.signal),
      smartHomeTagger.runForever(shutdown.signal),
    );
  }
  const serperKey = args['serper-key'] ?? env('SERPER_API_KEY');
  let reviewFetcher: ReviewFetcher | null = null;
  if (serperKey) {
    reviewFetcher = new ReviewFetcher(store, serperKey);
    loops.push(reviewFetcher.runForever(shutdown.signal));
    reviewFetcher.wake();
  }
  catalog.afterPull = () => {
    details.wake();
    labeller?.wake();
    brandRater?.wake();
    attrExtractor?.wake();
    smartHomeTagger?.wake();
    reviewFetcher?.wake();
  };
  details.afterFetch = () => {
    history.wake();
    labeller?.wake();
    brandRater?.wake();
    attrExtractor?.wake();
    smartHomeTagger?.wake();
    reviewFetcher?.wake();
  };
  const tokenTimer = setInterval(
    () => void session.token().catch((e: unknown) => log.error('site token refresh failed', e)),
    ms(TOKEN_CHECK),
  );

  const app = createApp({
    store,
    session,
    catalog,
    history,
    brandRater,
    reviewFetcher,
    password,
    allowHosts: args['allow-host'],
    tls: Boolean(args['tls-cert']),
    staticDir: STATIC_DIR,
  });
  let tlsOpt: { tls?: { cert: ReturnType<typeof Bun.file>; key: ReturnType<typeof Bun.file> } } =
    {};
  if (args['tls-cert'] && args['tls-key']) {
    tlsOpt = { tls: { cert: Bun.file(args['tls-cert']), key: Bun.file(args['tls-key']) } };
  }
  const server = Bun.serve<RelayData>({
    hostname: args.host,
    port: Number(args.port),
    idleTimeout: 120, // seconds; site logins and slow pages take a while
    fetch: async (req, srv) => {
      const res = await app.fetch(req, srv);
      log.debug(`${req.method} ${new URL(req.url).pathname} ${res.status}`);
      return res;
    },
    websocket: relayHandler,
    ...tlsOpt,
  });
  log.info(`serving the app on ${server.url.href}`);
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (stopping) {
        return;
      }
      stopping = true;
      clearInterval(tokenTimer);
      shutdown.abort();
      void server.stop(true);
      const drain = Promise.allSettled(loops);
      const timeout = new Promise<void>(resolve => setTimeout(resolve, 3_000));
      void Promise.race([drain, timeout])
        .then(() => store.close())
        .finally(() => process.exit(0));
    });
  }
}

// A stray rejected promise (say, a query during a Postgres restart) is logged rather than ending
// the process, which Bun does by default and nothing would restart.
process.on('unhandledRejection', e => log.error('unhandled rejection (still running)', e));

await main();
