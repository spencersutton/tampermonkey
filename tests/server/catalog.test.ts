import { describe, expect, test } from 'bun:test';

import { BRAND_BATCH, BrandRater, parseBrandRatings } from '../../src/server/brandrater';
import { Catalog, type CatalogStore } from '../../src/server/catalog';
import { History } from '../../src/server/history';
import { BATCH, Labeller, parseReply } from '../../src/server/itemtypes';
import { ApiError, type LotPage, SiteApi } from '../../src/server/site';
import { cleanType } from '../../src/shared/itemtype';
// Catalog pulls and their load rules (src/server/catalog.ts), and the item type
// labeller's parsing and requests (src/server/itemtypes.ts).
import { rawLot } from '../raw-lot.mjs';
import { fixture } from './harness';
import { fakeFetch, until } from './helpers';
import { testDb } from './pg';

const db = testDb();
const NOW = 1_800_000_000_000;
const session = (token: string | null = null) => ({
  token: () => Promise.resolve(token),
  rejected: () => Promise.resolve(null),
});
const noHistory = { annotate: () => Promise.resolve(), wake: () => {} };

describe('first seen', () => {
  async function pull(previous: Map<number, Lot>, lots: Lot[]) {
    let stored: Lot[] = [];
    const store = {
      meta: () =>
        Promise.resolve({ fetchedAt: null, pullStartedAt: null, count: 0, authed: false }),
      writeMeta: () =>
        Promise.resolve({ fetchedAt: null, pullStartedAt: null, count: 0, authed: false }),
      setting: () => Promise.resolve(undefined),
      allLots: () => Promise.resolve(previous),
      annotateItems: () => Promise.resolve(),
      replaceAll: (pulled: Iterable<Lot>) => {
        stored = [...pulled];
        return Promise.resolve(1);
      },
    } satisfies CatalogStore;
    const site = {
      fetchLotPage: () => Promise.resolve({ count: lots.length, results: lots } as LotPage),
    };
    await new Catalog(store, session(), noHistory, site, () => 12345).pull();
    return new Map(stored.map(lot => [lot.id, lot]));
  }

  test('the first pull marks no lot as new', async () => {
    const pulled = await pull(new Map(), [rawLot({ id: 1, title: 'Drill' })]);
    expect(pulled.get(1)?.firstSeenAt).toBe(0);
  });

  test('later pulls keep existing times, mark new lots, and keep account fields when logged out', async () => {
    const previous = new Map<number, Lot>([
      [1, { ...rawLot({ id: 1, has_bid: true }), firstSeenAt: 99 }],
      [2, rawLot({ id: 2 })],
      [3, { ...rawLot({ id: 3 }), firstSeenAt: 0 }],
    ]);
    const pulled = await pull(
      previous,
      [1, 2, 3, 4, 5].map(id => rawLot({ id, title: `Lot ${id}`, has_bid: false })),
    );
    expect([1, 2, 3, 4, 5].map(id => pulled.get(id)?.firstSeenAt)).toEqual([
      99, 0, 0, 12345, 12345,
    ]);
    expect(pulled.get(1)?.has_bid).toBe(true);
  });

  test('later pulls keep static DB fields and only take changing fields from the site', async () => {
    const previous = new Map<number, Lot>([
      [
        1,
        rawLot({
          id: 1,
          title: 'DB Edited Title',
          estimated_retail_price: 250,
          current_price: 10,
          bid_count: 1,
          version: 1,
        }),
      ],
    ]);
    const pulled = await pull(previous, [
      rawLot({
        id: 1,
        title: 'Site Raw Title',
        estimated_retail_price: 999,
        current_price: 45,
        bid_count: 6,
        version: 4,
      }),
    ]);
    expect(pulled.get(1)).toMatchObject({
      title: 'DB Edited Title',
      estimated_retail_price: 250,
      current_price: 45,
      bid_count: 6,
      version: 4,
    });
  });
});

describe('a pull', () => {
  const page = fixture('lots-newly-listed.json');
  const raw = (page.body as { results: Record<string, unknown>[] }).results;

  function siteServing(
    pages: Record<number, unknown[]>,
    count: number,
    onRequest?: (url: URL, init?: RequestInit) => Response | null,
  ) {
    const requests: URL[] = [];
    const site = new SiteApi(
      fakeFetch(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        requests.push(url);
        const custom = onRequest?.(url, init);
        if (custom) {
          return custom;
        }
        return Response.json({ count, results: pages[Number(url.searchParams.get('page'))] ?? [] });
      }),
    );
    return { site, requests };
  }

  test('walks every page one at a time, stores the lots and the pull, and wakes the history', async () => {
    const store = await db.openStore();
    const lots = Array.from({ length: 150 }, (_, i) => ({ ...raw[i % raw.length], id: 1000 + i }));
    const { site, requests } = siteServing({ 1: lots.slice(0, 100), 2: lots.slice(100) }, 150);
    let woken = 0;
    const history = new History(store, site, () => Promise.resolve());
    history.wake = () => void woken++;
    const catalog = new Catalog(store, session(), history, site, () => NOW);
    let after = 0;
    catalog.afterPull = () => void after++;
    await catalog.pull();
    expect(
      requests.map(u => [
        u.searchParams.get('page'),
        u.searchParams.get('per_page'),
        u.searchParams.get('order_by'),
      ]),
    ).toEqual([
      ['1', '100', 'newly-listed'],
      ['2', '100', 'newly-listed'],
    ]);
    expect((await store.allLots()).size).toBe(150);
    expect(await store.meta()).toEqual({
      fetchedAt: NOW,
      pullStartedAt: NOW,
      count: 150,
      authed: false,
    });
    expect([woken, after, catalog.progress, catalog.error]).toEqual([1, 1, null, null]);
    const lot = (await store.lot(1000))!;
    expect(lot.title).toBe(raw[0]!['title'] as string);
    expect(lot.ends_at).toBe(raw[0]!['ends_at'] as string);
  });

  test('a rejected token is refreshed and the pull starts over; a failure is reported, not thrown', async () => {
    const store = await db.openStore();
    let first = true;
    const { site, requests } = siteServing({ 1: raw }, raw.length, (_url, init) => {
      const auth = new Headers(init?.headers).get('Authorization');
      if (auth === 'Bearer old' && first) {
        first = false;
        return Response.json({}, { status: 401 });
      }
      return null;
    });
    const rejected: string[] = [];
    const catalog = new Catalog(
      store,
      {
        token: () => Promise.resolve('old'),
        rejected: t => (rejected.push(t), Promise.resolve('new')),
      },
      noHistory,
      site,
      () => NOW,
    );
    await catalog.pull();
    expect(rejected).toEqual(['old']);
    expect(requests.length).toBe(2);
    expect((await store.meta()).authed).toBe(true);

    const failing = new Catalog(
      store,
      session(),
      noHistory,
      siteServing({}, 0, () => Response.json({}, { status: 503 })).site,
      () => NOW,
    );
    await failing.pull();
    expect(failing.error).toStartWith('Catalog refresh failed: 503');
    expect((await store.allLots()).size).toBe(raw.length); // the last good pull stays
  });

  test('lots skipped by pages shifting mid-pull are kept while still open', async () => {
    const store = await db.openStore();
    await store.replaceAll([
      rawLot({ id: 1, title: 'Open', ends_at: new Date(NOW + 60_000).toISOString() }),
      rawLot({ id: 2, title: 'Ended', ends_at: new Date(NOW - 1).toISOString() }),
    ]);
    const { site } = siteServing({ 1: [{ ...raw[0], id: 3 }] }, 3);
    await new Catalog(store, session(), noHistory, site, () => NOW).pull();
    expect([...(await store.allLots()).keys()].toSorted()).toEqual([1, 3]);
  });

  test('ApiError is what the site client throws for HTTP failures', async () => {
    const site = new SiteApi(fakeFetch(() => Promise.resolve(new Response('no', { status: 502 }))));
    expect(site.fetchLotPage(1, null)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('load rules', () => {
  async function catalogAt(now: { t: number }) {
    const store = await db.openStore();
    const catalog = new Catalog(store, session(), noHistory, new SiteApi(), () => now.t);
    return { store, catalog };
  }

  test('pulls are at most once per interval from the last start, never under a minute', async () => {
    const now = { t: NOW };
    const { store, catalog } = await catalogAt(now);
    expect(await catalog.due()).toBe(true);
    await store.writeMeta({ pullStartedAt: NOW });
    expect(await catalog.nextPullAt()).toBe(NOW + 5 * 60_000);
    await store.putSetting('tlxSyncMinutes', 2);
    expect(await catalog.nextPullAt()).toBe(NOW + 2 * 60_000);
    await store.putSetting('tlxSyncMinutes', 0);
    expect(await catalog.nextPullAt()).toBe(NOW + 60_000);
    await store.putSetting('tlxSyncMinutes', 'x');
    expect(await catalog.nextPullAt()).toBe(NOW + 5 * 60_000);
    expect(await catalog.requestPull()).toBe('not-due');
    now.t += 5 * 60_000;
    expect(await catalog.requestPull()).toBe('started');
    catalog.progress = { done: 1, total: 2 };
    expect(await catalog.requestPull()).toBe('busy');
  });

  test('pulls happen on their own once due', async () => {
    const now = { t: NOW };
    const { catalog } = await catalogAt(now);
    let pulls = 0;
    catalog.pull = () => (pulls++, Promise.resolve());
    const stop = new AbortController();
    const loop = catalog.runForever(stop.signal, Duration.from({ milliseconds: 1 }));
    await until(() => pulls > 0);
    stop.abort();
    await loop; // and the loop stops when asked
  });
});

describe('item type labeller', () => {
  test('replies are parsed into tidy types, ignoring other lines and numbers out of range', () => {
    expect(
      parseReply(
        '1: Area Rug\n2. "Drill Driver."\n3) mini   fridge\nnote: none\n9: extra\n4 - ',
        4,
      ),
    ).toEqual(
      new Map([
        [1, 'area rug'],
        [2, 'drill driver'],
        [3, 'mini fridge'],
      ]),
    );
    expect(cleanType(' `*Ceiling  Fan*`  ')).toBe('ceiling fan');
    expect(cleanType('Ceiling Fan.;')).toBe('ceiling fan');
    expect(cleanType('x'.repeat(80)).length).toBe(60);
  });

  test('labels batch titles by category with the types already in use, and save them', async () => {
    const store = await db.openStore();
    await store.replaceAll([
      rawLot({ id: 1, title: 'Zeta Saw' }),
      rawLot({ id: 2, title: 'alpha drill' }),
      rawLot({ id: 3, title: 'Rug', category: { value: 'misc', label: '' } }),
    ]);
    for (const id of [1, 2, 3]) {
      await store.saveLotDetail({ id });
    }
    await store.saveLotTypes([[{ title: 'Old', category: { value: 'tools' } }, 'saw']]);
    const bodies: { messages: { content: string }[]; model: string }[] = [];
    const llm = fakeFetch(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const reply = body.messages[1].content.includes('Rug')
        ? '1: area rug'
        : '1: drill driver\n2: saw';
      return Response.json({ choices: [{ message: { content: reply } }] });
    });
    await new Labeller(store, 'key', 'https://llm.example/v1/', 'm', llm).labelAll({ flush: true });
    expect(bodies.map(b => b.messages[1]!.content)).toEqual([
      'Site category: Tools\nTypes already in use: saw\n\nTitles:\n1: alpha drill\n2: Zeta Saw',
      'Site category: Other\nTypes already in use: (none yet)\n\nTitles:\n1: Rug',
    ]);
    expect(bodies[0]?.model).toBe('m');
    expect(await Promise.all([1, 2, 3].map(async id => (await store.lot(id))?.itemType))).toEqual([
      'saw',
      'drill driver',
      'area rug',
    ]);
  });

  test('skips lots whose lot_details have not been fetched yet', async () => {
    const store = await db.openStore();
    await store.replaceAll([
      rawLot({ id: 1, title: 'Fetched Drill' }),
      rawLot({ id: 2, title: 'Unfetched Saw' }),
    ]);
    await store.saveLotDetail({ id: 1, brand: 'DeWalt', model: 'DCD771' });
    expect((await store.untypedItems()).map(l => l.id)).toEqual([1]);

    const prompts: string[] = [];
    const llm = fakeFetch(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      prompts.push(body.messages[1].content);
      const reply = body.messages[1].content.includes('Unfetched Saw')
        ? '1: saw'
        : '1: drill driver';
      return Response.json({ choices: [{ message: { content: reply } }] });
    });
    const labeller = new Labeller(store, 'key', undefined, undefined, llm);
    await labeller.labelAll({ flush: true });
    expect((await store.lot(1))?.itemType).toBe('drill driver');
    expect((await store.lot(2))?.itemType).toBeUndefined();

    await store.saveLotDetail({ id: 2, brand: 'Makita', model: 'XSH06' });
    await labeller.labelAll({ flush: true });
    expect((await store.lot(2))?.itemType).toBe('saw');
    expect(prompts.length).toBe(2);
  });

  test('sends full batches immediately and holds partial leftovers until the batch window expires', async () => {
    const store = await db.openStore();
    const total = BATCH + 2;
    const lots = Array.from({ length: total }, (_, i) =>
      rawLot({ id: i + 1, title: `Tool ${String(i + 1).padStart(2, '0')}` }),
    );
    await store.replaceAll(lots);
    for (const lot of lots) {
      await store.saveLotDetail({ id: lot.id });
    }

    const batchSizes: number[] = [];
    const llm = fakeFetch(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const lines = (body.messages[1].content as string)
        .split('\n')
        .filter((l: string) => /^\d+: /.test(l));
      batchSizes.push(lines.length);
      const reply = lines.map((_: string, i: number) => `${i + 1}: hand tool`).join('\n');
      return Response.json({ choices: [{ message: { content: reply } }] });
    });

    const labeller = new Labeller(
      store,
      'key',
      undefined,
      undefined,
      llm,
      Duration.from({ milliseconds: 50 }),
    );
    const wait = await labeller.labelAll();
    expect(batchSizes).toEqual([BATCH]);
    expect(wait).not.toBeNull();
    expect((await store.untypedItems()).length).toBe(2);

    // Leftover items flush automatically once the window expires in runForever().
    const stop = new AbortController();
    const loop = labeller.runForever(stop.signal);
    await until(() => batchSizes.length === 2);
    stop.abort();
    await loop;
    expect(batchSizes).toEqual([BATCH, 2]);
    expect(await store.untypedItems()).toEqual([]);
  });

  test('batch labelling includes brand, model, and truncated description snippet when available', async () => {
    const store = await db.openStore();
    await store.replaceAll([rawLot({ id: 1, title: 'Compact Kit' })]);
    await store.saveLotDetail({
      id: 1,
      brand: 'DeWalt',
      model: 'DCD771',
      description: `Line one.\nLine two. ${'x'.repeat(200)}`,
    });
    const bodies: { messages: { content: string }[] }[] = [];
    const llm = fakeFetch(async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ choices: [{ message: { content: '1: drill driver' } }] });
    });
    await new Labeller(store, 'key', undefined, undefined, llm).labelAll({ flush: true });
    const userPrompt = bodies[0]?.messages[1]?.content ?? '';
    expect(userPrompt).toContain(
      '1: Compact Kit [Brand: DeWalt | Model: DCD771] — Line one. Line two.',
    );
    expect(userPrompt).toContain('…');
    expect((await store.lot(1))?.itemType).toBe('drill driver');
  });

  test('a failed request stops the run and leaves the rest untyped', async () => {
    const store = await db.openStore();
    await store.replaceAll([rawLot({ id: 1, title: 'Saw' })]);
    await store.saveLotDetail({ id: 1 });
    const llm = fakeFetch(() => Promise.resolve(new Response('busy', { status: 429 })));
    await new Labeller(store, 'key', undefined, undefined, llm).labelAll({ flush: true });
    expect((await store.untypedItems()).length).toBe(1);
  });
});

describe('brand rater', () => {
  test('parses valid JSON ratings, markdown fences, null skips, and ignores invalid entries', () => {
    const valid = new Set([10, 20, 30]);
    const parsed = parseBrandRatings(
      '```json\n{"ratings":[{"id":10,"rating":4,"notes":"US manufacturer · Retail · Solid"},{"id":20,"rating":null,"notes":"Ambiguous"},{"id":30,"rating":6,"notes":"Out of range"},{"id":99,"rating":3,"notes":"Unknown id"}]}\n```',
      valid,
    );
    expect(parsed).toEqual(
      new Map([
        [10, { id: 10, rating: 4, notes: 'US manufacturer · Retail · Solid' }],
        [20, { id: 20, rating: null, notes: 'Ambiguous' }],
      ]),
    );
  });

  test('rates unrated brands on open lots, skips null results without re-asking, and never overwrites existing ratings', async () => {
    const store = await db.openStore();
    await store.replaceAll([
      rawLot({ id: 1, title: 'Milwaukee Impact Driver' }),
      rawLot({ id: 2, title: 'Ambiguous Widget' }),
    ]);
    await store.saveLotDetail({ id: 1, brand: 'Milwaukee' });
    await store.saveLotDetail({ id: 2, brand: 'AmbiguousCo' });

    const unrated = await store.unratedBrands();
    expect(unrated.map(b => b.name)).toEqual(['AmbiguousCo', 'Milwaukee']);
    const milwaukee = unrated.find(b => b.name === 'Milwaukee')!;
    const ambiguous = unrated.find(b => b.name === 'AmbiguousCo')!;

    let calls = 0;
    const llm = fakeFetch(async (_url: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      const body = JSON.parse(String(init?.body));
      expect(body.messages[1].content).toContain('Milwaukee Impact Driver');
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                ratings: [
                  { id: milwaukee.id, rating: 5, notes: 'Pro trade leader · TTI · Top tier' },
                  { id: ambiguous.id, rating: null, notes: 'Unclear' },
                ],
              }),
            },
          },
        ],
      });
    });

    const rater = new BrandRater(store, 'key', undefined, undefined, llm);
    await rater.rateAll({ flush: true });
    expect(calls).toBe(1);
    expect(await store.brandRatings()).toEqual([
      { name: 'Milwaukee', rating: 5, notes: 'Pro trade leader · TTI · Top tier' },
    ]);

    // Second pass does not re-ask about the skipped brand.
    await rater.rateAll({ flush: true });
    expect(calls).toBe(1);

    // saveBrandRatings never overwrites an existing rating.
    expect(await store.saveBrandRatings([{ id: milwaukee.id, rating: 1, notes: 'Wrong' }])).toBe(0);
    expect((await store.brandRatings())[0]?.rating).toBe(5);
  });

  test('sends full brand batches immediately and flushes partial leftovers after the batch window', async () => {
    const store = await db.openStore();
    const total = BRAND_BATCH + 2;
    const lots = Array.from({ length: total }, (_, i) =>
      rawLot({ id: i + 1, title: `Item ${i + 1}` }),
    );
    await store.replaceAll(lots);
    for (const lot of lots) {
      await store.saveLotDetail({
        id: lot.id,
        brand: `Brand${String(lot.id).padStart(2, '0')}`,
      });
    }

    const batchSizes: number[] = [];
    const llm = fakeFetch(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const ids = [...(body.messages[1].content as string).matchAll(/id=(\d+)/g)].map(m =>
        Number(m[1]),
      );
      batchSizes.push(ids.length);
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                ratings: ids.map(id => ({ id, rating: 3, notes: 'Value brand' })),
              }),
            },
          },
        ],
      });
    });

    const rater = new BrandRater(
      store,
      'key',
      undefined,
      undefined,
      llm,
      Duration.from({ milliseconds: 50 }),
    );
    const wait = await rater.rateAll();
    expect(batchSizes).toEqual([BRAND_BATCH]);
    expect(wait).not.toBeNull();
    expect((await store.unratedBrands()).length).toBe(2);

    const stop = new AbortController();
    const loop = rater.runForever(stop.signal);
    await until(() => batchSizes.length === 2);
    stop.abort();
    await loop;
    expect(batchSizes).toEqual([BRAND_BATCH, 2]);
    expect(await store.unratedBrands()).toEqual([]);
  });

  test('rateNow flushes immediately and retries skipped brands, and rateBrand rates one brand by id', async () => {
    const store = await db.openStore();
    await store.replaceAll([
      rawLot({ id: 1, title: 'Open Widget' }),
      rawLot({ id: 2, title: 'Closed Gadget' }),
    ]);
    await store.saveLotDetail({ id: 1, brand: 'OpenCo' });
    await store.saveLotDetail({ id: 2, brand: 'ClosedCo' });
    // Close lot 2 so ClosedCo only has closed lots.
    await store.replaceAll([rawLot({ id: 1, title: 'Open Widget' })]);

    const dir = await store.brandDirectory();
    const openCo = dir.brands.find(b => b.display === 'OpenCo')!;
    const closedCo = dir.brands.find(b => b.display === 'ClosedCo')!;

    let attempt = 0;
    const llm = fakeFetch(async (_url: string | URL | Request, init?: RequestInit) => {
      attempt += 1;
      const body = JSON.parse(String(init?.body));
      const prompt = String(body.messages[1].content);
      if (prompt.includes(`id=${closedCo.id}`)) {
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  ratings: [{ id: closedCo.id, rating: 4, notes: 'Established maker' }],
                }),
              },
            },
          ],
        });
      }
      // First automatic pass skips OpenCo as ambiguous; manual rateNow retries and rates it.
      const rating = attempt === 1 ? null : 3;
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                ratings: [{ id: openCo.id, rating, notes: rating ? 'Value brand' : 'Ambiguous' }],
              }),
            },
          },
        ],
      });
    });

    const rater = new BrandRater(store, 'key', undefined, undefined, llm);
    await rater.rateAll({ flush: true });
    expect(await store.brandRatings()).toEqual([]);

    // rateNow retries the skipped open-lot brand and saves it.
    expect(await rater.rateNow()).toEqual({ total: 1, rated: 1, skipped: 0, error: null });
    // Calling rateNow again with nothing left returns zeros without calling LLM.
    expect(await rater.rateNow()).toEqual({ total: 0, rated: 0, skipped: 0, error: null });
    expect(attempt).toBe(2);

    // rateBrand rates a specific brand even when it only has closed lots.
    expect(await rater.rateBrand(closedCo.id)).toEqual({
      total: 1,
      rated: 1,
      skipped: 0,
      error: null,
    });
    // Already-rated brand returns total: 0 without another LLM call.
    expect(await rater.rateBrand(closedCo.id)).toEqual({
      total: 0,
      rated: 0,
      skipped: 0,
      error: null,
    });
    expect(attempt).toBe(3);
  });
});
