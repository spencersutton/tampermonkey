import type { BrandRateResult } from '../shared/brands';
import { ms } from '../shared/time';
import { DEFAULT_MODEL, DEFAULT_URL } from './itemtypes';
import { isRecord, prop } from './json';
import { log, Waker } from './log';
import { USER_AGENT } from './site';
import type { Store } from './store';
import type { UnratedBrand } from './store/brandManager';

export const BRAND_BATCH = 20; // brands per request
export const BRAND_BATCH_WINDOW = Duration.from({ minutes: 15 }); // max wait before flushing a partial batch
const RETRY = Duration.from({ minutes: 15 }); // how often to try again after a failure, with no wake
const TIMEOUT = Duration.from({ minutes: 1 });

const PROMPT = `You rate product brands (1-5) for buyer confidence & provenance in a liquidation auction (Home Depot, Lowe's, Target, Amazon returns/overstock).

Scale:
- 5 — Pro / top tier: Undisputed trade, commercial, or heirloom leaders where parts, manuals, and strong resale value exist (e.g. Milwaukee, Knipex Tools, Klipsch, Fluke, Zurn, Kamado Joe, VELUX, Pelican, LEGO). Reserve 5 strictly for undisputed leaders — solid mainstream manufacturers belong at 4, not 5.
- 4 — Real manufacturer: Established company with real engineering, QC, major distribution, and warranty support—even if not a household name (e.g. Steves & Sons, Armstrong Flooring, Generac, Maxim Lighting, Eaton, 3M, Southwire, Carhartt).
- 3 — Store / value brand: Retailer house brands or known budget/value specialists; predictable quality for the price, limited parts/resale (e.g. Husky, LifeProof, Home Decorators Collection, Amazon Basics, Threshold, RYOBI, VEVOR, Champion Power Equipment, ComfortBilt).
- 2 — Marketplace white-label: Rebranded OEM imports or Amazon/Wayfair/HD Marketplace DTC brands with a substantial, recognizable catalog; mixed QC, little/no parts support — bid low (e.g. Koolmore, LANBO, CAMPLUX, ALEKO, Vesgantti, YITAHOME, Costway, SeeSii).
- 1 — Disposable / generic: Alphabet-soup drop-shippers, random one-off marketplace names, or unbranded/generic; treat as zero brand value (e.g. Nipus, Beaugreen, waykar, GarveeLife, X AUTOHAUX, Generic, Unbranded, No Brand). Default obscure Amazon/marketplace names to 1 unless you specifically recognize a substantial known catalog.

Rules:
- If a brand is genuinely ambiguous and you are not confident in its tier, set rating to null.
- Write concise, scannable notes in the format: "<Type / origin> · <Channel / parent> · <Key caveat>"

Reply ONLY with valid JSON: {"ratings":[{"id":123,"rating":4,"notes":"..."}]}`;

export class BrandRateError extends Error {}

export interface ParsedBrandRating {
  id: number;
  rating: number | null;
  notes: string | null;
}

/** Parse JSON `{ ratings: [{ id, rating, notes }] }` from a model reply, keeping only `validIds`. */
export function parseBrandRatings(
  reply: string,
  validIds: ReadonlySet<number>,
): Map<number, ParsedBrandRating> {
  const out = new Map<number, ParsedBrandRating>();
  const trimmed = reply
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start < 0 || end <= start) {
      return out;
    }
    try {
      parsed = JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return out;
    }
  }
  const list = prop(parsed, 'ratings');
  if (!Array.isArray(list)) {
    return out;
  }
  for (const entry of list) {
    if (!isRecord(entry)) {
      continue;
    }
    const id = Number(entry['id']);
    if (!Number.isSafeInteger(id) || !validIds.has(id)) {
      continue;
    }
    const rawRating = entry['rating'];
    let rating: number | null;
    if (rawRating === null) {
      rating = null;
    } else if (
      typeof rawRating === 'number' &&
      Number.isInteger(rawRating) &&
      rawRating >= 1 &&
      rawRating <= 5
    ) {
      rating = rawRating;
    } else {
      continue;
    }
    const rawNotes = typeof entry['notes'] === 'string' ? entry['notes'].trim() : '';
    const notes = rawNotes ? rawNotes.slice(0, 400) : null;
    out.set(id, { id, rating, notes });
  }
  return out;
}

export class BrandRater {
  private readonly url: string;
  private readonly waker = new Waker();
  private readonly skipped = new Set<number>(); // brands the model declined to rate in this process
  private pendingSince: Instant | null = null;
  private inFlight: Promise<unknown> = Promise.resolve();
  private manualRun: Promise<BrandRateResult> | null = null;

  constructor(
    private readonly store: Pick<Store, 'unratedBrands' | 'unratedBrand' | 'saveBrandRatings'>,
    private readonly key: string,
    url = DEFAULT_URL,
    private readonly model = DEFAULT_MODEL,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly batchWindow = BRAND_BATCH_WINDOW,
  ) {
    this.url = `${url.replace(/\/+$/, '')}/chat/completions`;
  }

  wake(): void {
    this.waker.wake();
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.inFlight.then(fn, fn);
    this.inFlight = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async runForever(signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted) {
        return;
      }
      let nextWait: Duration | null = null;
      try {
        nextWait = await this.rateAll();
      } catch (e) {
        log.error('brand rating crashed', e); // keep the loop alive no matter what
      }
      const wait = nextWait && ms(nextWait) < ms(RETRY) ? nextWait : RETRY;
      await this.waker.wait(wait, signal);
    }
  }

  /**
   * Rate unrated brands on open lots. Full batches (`BRAND_BATCH` brands) send immediately; smaller
   * remainders wait up to `batchWindow` to accumulate more brands unless `flush` is true. Returns
   * the remaining wait for deferred brands, or null.
   */
  rateAll({ flush = false } = {}): Promise<Duration | null> {
    return this.serialize(async () => {
      const { nextWait } = await this.runBatch({ flush, retrySkipped: false });
      return nextWait;
    });
  }

  /**
   * Immediately rate all unrated brands on open lots (flushing any partial batch and retrying
   * skipped ones).
   */
  rateNow(): Promise<BrandRateResult> {
    if (this.manualRun) {
      return this.manualRun;
    }
    const run = this.serialize(async () => {
      const { result } = await this.runBatch({ flush: true, retrySkipped: true });
      return result;
    }).finally(() => {
      if (this.manualRun === run) {
        this.manualRun = null;
      }
    });
    this.manualRun = run;
    return run;
  }

  /** Immediately rate one unrated brand by id. */
  rateBrand(id: number): Promise<BrandRateResult> {
    return this.serialize(async () => {
      const brand = await this.store.unratedBrand(id);
      if (!brand) {
        return { total: 0, rated: 0, skipped: 0, error: null };
      }
      this.skipped.delete(id);
      log.info(`rating brand ${brand.name} (#${id})`);
      try {
        const parsed = await this.ask([brand]);
        const item = parsed.get(id);
        if (!item || item.rating === null) {
          this.skipped.add(id);
          log.info(`skipped brand ${brand.name} (#${id}) as ambiguous`);
          return { total: 1, rated: 0, skipped: 1, error: null };
        }
        const rated = await this.store.saveBrandRatings([
          { id: item.id, rating: item.rating, notes: item.notes },
        ]);
        log.info(`rated brand ${brand.name} (#${id}): ${item.rating}/5`);
        return { total: 1, rated, skipped: 0, error: null };
      } catch (e) {
        if (!(e instanceof BrandRateError)) {
          throw e;
        }
        log.warn(`brand rating for ${brand.name} (#${id}) failed: ${e.message}`);
        return { total: 1, rated: 0, skipped: 0, error: e.message };
      }
    });
  }

  private async runBatch({
    flush,
    retrySkipped,
  }: {
    flush: boolean;
    retrySkipped: boolean;
  }): Promise<{ nextWait: Duration | null; result: BrandRateResult }> {
    if (retrySkipped) {
      this.skipped.clear();
    }
    const allUnrated = await this.store.unratedBrands();
    const unratedIds = new Set(allUnrated.map(b => b.id));
    for (const id of this.skipped) {
      if (!unratedIds.has(id)) {
        this.skipped.delete(id);
      }
    }
    const pending = allUnrated.filter(b => !this.skipped.has(b.id));
    if (!pending.length) {
      this.pendingSince = null;
      return { nextWait: null, result: { total: 0, rated: 0, skipped: 0, error: null } };
    }

    const now = Temporal.Now.instant();
    const windowMs = ms(this.batchWindow);
    const toSend: { batch: UnratedBrand[]; clearsPending: boolean }[] = [];
    let start = 0;
    for (; start + BRAND_BATCH <= pending.length; start += BRAND_BATCH) {
      toSend.push({ batch: pending.slice(start, start + BRAND_BATCH), clearsPending: false });
    }
    const remainder = pending.slice(start);
    let nextWait: Duration | null = null;
    if (!remainder.length) {
      this.pendingSince = null;
    } else {
      const firstSeen = (this.pendingSince ??= now);
      const elapsedMs = now.epochMilliseconds - firstSeen.epochMilliseconds;
      if (flush || elapsedMs >= windowMs) {
        toSend.push({ batch: remainder, clearsPending: true });
      } else {
        nextWait = Duration.from({ milliseconds: Math.max(1, windowMs - elapsedMs) });
      }
    }

    const total = toSend.sumBy(entry => entry.batch.length);
    if (!total) {
      return { nextWait, result: { total: 0, rated: 0, skipped: 0, error: null } };
    }
    log.info(`rating ${total} unrated brands`);
    let rated = 0;
    let skipped = 0;
    try {
      for (const { batch, clearsPending } of toSend) {
        const parsed = await this.ask(batch);
        const toSave: { id: number; rating: number; notes: string | null }[] = [];
        for (const item of parsed.values()) {
          if (item.rating === null) {
            this.skipped.add(item.id);
            skipped += 1;
          } else {
            toSave.push({ id: item.id, rating: item.rating, notes: item.notes });
          }
        }
        if (toSave.length) {
          rated += await this.store.saveBrandRatings(toSave);
        }
        if (clearsPending) {
          this.pendingSince = null;
        }
      }
    } catch (e) {
      if (!(e instanceof BrandRateError)) {
        throw e;
      }
      log.warn(`brand rating stopped after ${rated} of ${total} brands: ${e.message}`);
      return { nextWait: RETRY, result: { total, rated, skipped, error: e.message } };
    }
    log.info(
      `rated ${rated} of ${total} brands${skipped ? ` (${skipped} skipped as ambiguous)` : ''}`,
    );
    return { nextWait, result: { total, rated, skipped, error: null } };
  }

  /** Ask the model to rate one batch of brands. */
  async ask(brands: UnratedBrand[]): Promise<Map<number, ParsedBrandRating>> {
    const lines = brands.map(b => {
      const samples = b.samples.length ? ` | Samples: ${b.samples.join(' ; ')}` : '';
      return `id=${b.id} | Brand: ${b.name}${samples}`;
    });
    const body = {
      model: this.model,
      messages: [
        { role: 'system', content: PROMPT },
        { role: 'user', content: `Rate these brands:\n${lines.join('\n')}` },
      ],
      temperature: 0,
      max_tokens: 120 * brands.length + 512,
      response_format: { type: 'json_object' },
    };
    const { content, raw } = await this.complete(body);
    const parsed = parseBrandRatings(content, new Set(brands.map(b => b.id)));
    if (!parsed.size && brands.length) {
      log.warn(
        `brand rating for ${brands.length} brands with ${this.model} returned no ratings; content=${JSON.stringify(content)} response=${JSON.stringify(raw).slice(0, 1000)}`,
      );
    }
    return parsed;
  }

  private async complete(body: unknown): Promise<{ content: string; raw: unknown }> {
    let res: Response;
    try {
      res = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.key}`,
          'Content-Type': 'application/json',
          'User-Agent': USER_AGENT,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ms(TIMEOUT)),
      });
    } catch (e) {
      throw new BrandRateError(String(e));
    }
    if (!res.ok) {
      throw new BrandRateError(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    }
    let d: unknown;
    try {
      d = await res.json();
    } catch (e) {
      throw new BrandRateError(String(e));
    }
    const choices = prop(d, 'choices');
    const content = prop(prop(Array.isArray(choices) ? choices[0] : null, 'message'), 'content');
    if (content === null || typeof content === 'string') {
      return { content: content ?? '', raw: d };
    }
    throw new BrandRateError(`unexpected reply shape: ${JSON.stringify(d).slice(0, 500)}`);
  }
}
