// Fetches retailer review scores via Serper.dev Google organic search (/search).
// Only major retailers and tool/industrial/specialty distributors are accepted —
// brand-owned sites, Amazon, and resellers/social sites are excluded.
import {
  type ItemReview,
  normalizeReviewKey,
  type ReviewLookupResult,
  reviewMapKey,
} from '../shared/reviews';
import { ms, sleep as pause } from '../shared/time';
import { isRecord, prop } from './json';
import { log, Waker } from './log';
import type { Store } from './store';

export const SERPER_SEARCH_URL = 'https://google.serper.dev/search';
const REQUEST_PAUSE = Duration.from({ milliseconds: 250 });
const RETRY = Duration.from({ minutes: 15 });
const TIMEOUT = Duration.from({ seconds: 15 });

/** Tier 1: major home improvement, mass-market, electronics, auto, outdoor & home retailers. */
export const MAJOR_RETAILERS: ReadonlySet<string> = new Set([
  'homedepot.com',
  'lowes.com',
  'walmart.com',
  'target.com',
  'bestbuy.com',
  'menards.com',
  'acehardware.com',
  'costco.com',
  'samsclub.com',
  'tractorsupply.com',
  'harborfreight.com',
  'wayfair.com',
  'kohls.com',
  'macys.com',
  'nordstrom.com',
  'rei.com',
  'dickssportinggoods.com',
  'chewy.com',
  'petco.com',
  'petsmart.com',
  'autozone.com',
  'oreillyauto.com',
  'advanceautoparts.com',
  'napaonline.com',
  'bhphotovideo.com',
  'adorama.com',
  'crutchfield.com',
  'newegg.com',
  'microcenter.com',
  'staples.com',
  'officedepot.com',
  'crateandbarrel.com',
  'williams-sonoma.com',
  'potterybarn.com',
  'westelm.com',
  'containerstore.com',
  'worldmarket.com',
  'sephora.com',
  'ulta.com',
  'cvs.com',
  'walgreens.com',
  'michaels.com',
  'sweetwater.com',
  'guitarcenter.com',
  'cabelas.com',
  'basspro.com',
  'scheels.com',
  'sportsmans.com',
  'backcountry.com',
  'campingworld.com',
  'ruralking.com',
  'fleetfarm.com',
  'farmandfleet.com',
  'blainfarmandfleet.com',
  'runnings.com',
  'abt.com',
  'ajmadison.com',
  'rcwilley.com',
  'overstock.com',
  'bedbathandbeyond.com',
]);

/** Tier 2: authorized tool dealers, industrial/MRO, plumbing/HVAC, commercial & parts distributors. */
export const DISTRIBUTOR_RETAILERS: ReadonlySet<string> = new Set([
  'acmetools.com',
  'grainger.com',
  'zoro.com',
  'northerntool.com',
  'hdsupplysolutions.com',
  'ohiopowertool.com',
  'greatlakespowertools.com',
  'toolnut.com',
  'redtoolstore.com',
  'acetool.com',
  'toolup.com',
  '1toptools.com',
  'tannerbolt.com',
  'industrialsafety.com',
  'amleo.com',
  'supplyhouse.com',
  'build.com',
  'ferguson.com',
  'fergusonhome.com',
  'fastenal.com',
  'mscdirect.com',
  'globalindustrial.com',
  'uline.com',
  'webstaurantstore.com',
  'restaurantsupply.com',
  'katom.com',
  'jbtools.com',
  'cpooutlets.com',
  'toolbarn.com',
  'factoryauthorizedoutlet.com',
  'maxtool.com',
  'rockler.com',
  'woodcraft.com',
  'leevalley.com',
  'kctool.com',
  'dkhardware.com',
  'summitracing.com',
  'revzilla.com',
  'cyclegear.com',
  'carid.com',
  'realtruck.com',
  'rockauto.com',
  'partsselect.com',
  'appliancepartspros.com',
  'repairclinic.com',
  'ereplacementparts.com',
  'jackssmallengines.com',
  'partstree.com',
  'digikey.com',
  'mouser.com',
  'sallybeauty.com',
  'iherb.com',
  'vitacost.com',
]);

export interface SerperOrganicItem {
  title?: string;
  link?: string;
  snippet?: string;
  rating?: number;
  ratingCount?: number;
  position?: number;
}

export interface ReviewTarget {
  brand: string | null;
  model: string;
  title?: string | null | undefined;
}

const alnum = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'pack',
  'piece',
  'set',
  'new',
  'inch',
  'inches',
  'feet',
  'foot',
  'black',
  'white',
  'gray',
  'grey',
  'silver',
  'blue',
  'red',
  'green',
  'brown',
]);

function significantWords(text: string): string[] {
  return (
    text
      .replace(/\s*\(Qty[^)]*\)?\s*$/i, '')
      .toLowerCase()
      .match(/[a-z0-9]{3,}/g) ?? []
  ).filter(w => !STOP_WORDS.has(w));
}

/** Resolve a URL's hostname to a trusted retailer/distributor domain and tier (1 or 2), or null. */
export function matchTrustedRetailer(
  url: string,
  brand?: string | null,
): { host: string; tier: 1 | 2 } | null {
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  const parts = hostname.split('.');
  if (parts.length < 2) {
    return null;
  }
  const root = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  let tier: 1 | 2 | null = null;
  if (MAJOR_RETAILERS.has(root)) {
    tier = 1;
  } else if (DISTRIBUTOR_RETAILERS.has(root)) {
    tier = 2;
  }
  if (!tier) {
    return null;
  }
  // Never accept a brand's own site, even if a brand name collides with a distributor domain.
  if (brand && tier === 2) {
    const brandCompact = alnum(brand);
    const domainCompact = alnum(parts[parts.length - 2] ?? '');
    if (brandCompact.length >= 4 && domainCompact === brandCompact) {
      return null;
    }
  }
  return { host: root, tier };
}

/** Build the Google search query for an item that has a valid model number. */
export function buildReviewQuery(
  brand: string | null | undefined,
  model: string,
  title?: string | null,
): string {
  const norm = normalizeReviewKey(brand, model);
  const cleanModel = model.trim().replace(/\s+/g, ' ');
  if (norm && norm.brand) {
    const cleanBrand = (brand ?? '').trim().replace(/\s+/g, ' ');
    return `${cleanBrand} ${cleanModel}`;
  }
  // Brandless item with a model number: include a few significant title words so short model codes
  // disambiguate cleanly on Home Depot / other retailers.
  const words = title ? significantWords(title).slice(0, 4) : [];
  const modelCompact = alnum(cleanModel);
  const extra = words.filter(w => !modelCompact.includes(w));
  return extra.length ? `${cleanModel} ${extra.join(' ')}` : cleanModel;
}

function matchesItem(
  item: SerperOrganicItem,
  model: string,
  brand: string,
  title: string | null | undefined,
): boolean {
  const haystack = `${item.link ?? ''} ${item.title ?? ''} ${item.snippet ?? ''}`;
  const compactHay = alnum(haystack);
  const compactModel = alnum(model);
  if (compactModel.length >= 3 && compactHay.includes(compactModel)) {
    return true;
  }
  // Try stripping a short trailing retailer/pack suffix (e.g. "CF408F1625/E" -> "cf408f1625").
  const baseToken = model.split(/[/-]/)[0] ?? '';
  const compactBase = alnum(baseToken);
  if (compactBase.length >= 5 && /\d/.test(compactBase) && compactHay.includes(compactBase)) {
    return true;
  }
  // Fallback: if the retailer omitted the model code from the snippet/slug, require strong title
  // overlap (at least 2 significant words, plus brand match when branded).
  if (!title) {
    return false;
  }
  const resultText = `${item.title ?? ''} ${item.snippet ?? ''}`.toLowerCase();
  if (brand && !compactHay.includes(alnum(brand))) {
    return false;
  }
  const words = significantWords(title);
  if (words.length < 2) {
    return false;
  }
  let hits = 0;
  for (const w of words) {
    if (resultText.includes(w)) {
      hits += 1;
      if (hits >= 2) {
        return true;
      }
    }
  }
  return false;
}

/** Pick the best trusted-retailer review from Serper organic results, or null if none qualify. */
export function pickBestReview(
  organic: readonly SerperOrganicItem[],
  target: ReviewTarget,
): Omit<ItemReview, 'fetchedAt'> | null {
  const norm = normalizeReviewKey(target.brand, target.model);
  if (!norm) {
    return null;
  }
  interface Candidate {
    tier: 1 | 2;
    host: string;
    rating: number;
    reviewCount: number | null;
    url: string;
    title: string | null;
    position: number;
  }
  const candidates: Candidate[] = [];
  for (let i = 0; i < organic.length; i++) {
    const entry = organic[i]!;
    if (
      typeof entry.rating !== 'number' ||
      !Number.isFinite(entry.rating) ||
      entry.rating < 1 ||
      entry.rating > 5 ||
      typeof entry.link !== 'string' ||
      !entry.link
    ) {
      continue;
    }
    const retailer = matchTrustedRetailer(entry.link, norm.brand || null);
    if (!retailer) {
      continue;
    }
    if (!matchesItem(entry, norm.model, norm.brand, target.title)) {
      continue;
    }
    const reviewCount =
      typeof entry.ratingCount === 'number' &&
      Number.isFinite(entry.ratingCount) &&
      entry.ratingCount >= 0
        ? Math.round(entry.ratingCount)
        : null;
    candidates.push({
      tier: retailer.tier,
      host: retailer.host,
      rating: Math.round(entry.rating * 10) / 10,
      reviewCount,
      url: entry.link,
      title: typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : null,
      position: typeof entry.position === 'number' ? entry.position : i + 1,
    });
  }
  if (!candidates.length) {
    return null;
  }
  candidates.sort((a, b) => {
    if (a.tier !== b.tier) {
      return a.tier - b.tier;
    }
    const ca = a.reviewCount ?? 0;
    const cb = b.reviewCount ?? 0;
    if (ca !== cb) {
      return cb - ca;
    }
    return a.position - b.position;
  });
  const best = candidates[0]!;
  return {
    rating: best.rating,
    reviewCount: best.reviewCount,
    source: best.host,
    url: best.url,
    matchedTitle: best.title,
  };
}

const AMAZON_PRODUCT_ASIN = /\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?#]|$)/i;
const HOMEDEPOT_PRODUCT_PATH = /^\/p\/.+\/\d+\/?$/;

/** Canonicalize an `amazon.com` product URL to `https://www.amazon.com/dp/<ASIN>`, or null. */
export function extractAmazonProductUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'amazon.com' && !host.endsWith('.amazon.com')) {
    return null;
  }
  const m = AMAZON_PRODUCT_ASIN.exec(parsed.pathname);
  return m ? `https://www.amazon.com/dp/${m[1]!.toUpperCase()}` : null;
}

/** Validate and strip query/hash from a `homedepot.com/p/.../<id>` product URL, or null. */
export function extractHomeDepotProductUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== 'homedepot.com' && !host.endsWith('.homedepot.com')) {
    return null;
  }
  if (!HOMEDEPOT_PRODUCT_PATH.test(parsed.pathname)) {
    return null;
  }
  return `https://www.homedepot.com${parsed.pathname.replace(/\/+$/, '')}`;
}

/**
 * Pick the best matching browser-assisted fallback URL from Serper organic results, preferring
 * `homedepot.com/p/...` over `amazon.com/dp/<ASIN>`.
 */
export function pickFallbackProduct(
  organic: readonly SerperOrganicItem[],
  target: ReviewTarget,
): { source: 'homedepot.com' | 'amazon.com'; url: string; matchedTitle: string | null } | null {
  const norm = normalizeReviewKey(target.brand, target.model);
  if (!norm) {
    return null;
  }
  let amazonMatch: {
    source: 'amazon.com';
    url: string;
    matchedTitle: string | null;
  } | null = null;
  for (const entry of organic) {
    if (typeof entry.link !== 'string' || !entry.link) {
      continue;
    }
    const hdUrl = extractHomeDepotProductUrl(entry.link);
    if (hdUrl && matchesItem(entry, norm.model, norm.brand, target.title)) {
      return {
        source: 'homedepot.com',
        url: hdUrl,
        matchedTitle:
          typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : null,
      };
    }
    if (!amazonMatch) {
      const amzUrl = extractAmazonProductUrl(entry.link);
      if (amzUrl && matchesItem(entry, norm.model, norm.brand, target.title)) {
        amazonMatch = {
          source: 'amazon.com',
          url: amzUrl,
          matchedTitle:
            typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : null,
        };
      }
    }
  }
  return amazonMatch;
}

/** Validate a URL submitted by the browser-assisted fallback (`amazon.com` or trusted retailer). */
export function matchAllowedReviewSource(url: string): string | null {
  if (extractAmazonProductUrl(url)) {
    return 'amazon.com';
  }
  return matchTrustedRetailer(url)?.host ?? null;
}

export type ReviewFetcherStore = Pick<
  Store,
  'reviewFor' | 'saveReview' | 'pendingWatchedReviews' | 'lotReviewTarget'
>;

export class ReviewFetcher {
  private readonly waker = new Waker();
  private readonly inFlight = new Map<string, Promise<ReviewLookupResult>>();

  constructor(
    private readonly store: ReviewFetcherStore,
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly sleep: (d: Duration) => Promise<unknown> = pause,
    private readonly searchUrl = SERPER_SEARCH_URL,
  ) {}

  wake(): void {
    this.waker.wake();
  }

  async runForever(signal?: AbortSignal): Promise<void> {
    for (;;) {
      await this.waker.wait(RETRY, signal);
      if (signal?.aborted) {
        return;
      }
      try {
        await this.fetchPendingWatched(signal);
      } catch (e) {
        log.error('fetching watched/bid review scores crashed', e);
      }
    }
  }

  /** Fetch review scores for watchlisted and bid-on open lots that have a model number. */
  async fetchPendingWatched(signal?: AbortSignal): Promise<number> {
    const pending = await this.store.pendingWatchedReviews();
    if (!pending.length) {
      return 0;
    }
    log.info(`fetching review scores for ${pending.length} watched/bid items`);
    let done = 0;
    for (const item of pending) {
      if (signal?.aborted) {
        return done;
      }
      try {
        await this.lookup(item);
        done += 1;
      } catch (e) {
        log.warn(`review lookup stopped after ${done} of ${pending.length}: ${String(e)}`);
        return done;
      }
      if (done < pending.length) {
        await this.sleep(REQUEST_PAUSE);
      }
    }
    log.info(`fetched ${done} review scores for watched/bid items`);
    return done;
  }

  /** Look up a review score on demand (returns cached result if already fetched). */
  async lookup(
    target: { brand: string | null; model: string | null; title?: string | null | undefined },
    options: { force?: boolean } = {},
  ): Promise<ReviewLookupResult> {
    const norm = normalizeReviewKey(target.brand, target.model);
    if (!norm) {
      return { status: 'ineligible', review: null };
    }
    if (!options.force) {
      const cached = await this.store.reviewFor(norm.brand, norm.model);
      if (cached.fetched) {
        return {
          status: cached.review ? 'found' : 'none',
          review: cached.review,
          ...(cached.fallback ? { fallback: cached.fallback } : {}),
        };
      }
    }
    const key = reviewMapKey(norm.brand, norm.model);
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing;
    }
    const run = this.fetchAndSave(
      norm.brand,
      norm.model,
      target.brand,
      target.model!,
      target.title,
    ).finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, run);
    return run;
  }

  private async fetchAndSave(
    normBrand: string,
    normModel: string,
    rawBrand: string | null,
    rawModel: string,
    title: string | null | undefined,
  ): Promise<ReviewLookupResult> {
    const q = buildReviewQuery(rawBrand, rawModel, title);
    const res = await this.fetchImpl(this.searchUrl, {
      method: 'POST',
      headers: {
        'X-API-KEY': this.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ q, gl: 'us', hl: 'en', num: 10 }),
      signal: AbortSignal.timeout(ms(TIMEOUT)),
    });
    if (!res.ok) {
      throw new Error(`Serper API returned ${res.status}`);
    }
    const body: unknown = await res.json();
    const rawOrganic = prop(body, 'organic');
    const organic: SerperOrganicItem[] = Array.isArray(rawOrganic)
      ? rawOrganic.filter(isRecord).map(entry => ({
          ...(typeof entry['title'] === 'string' ? { title: entry['title'] } : {}),
          ...(typeof entry['link'] === 'string' ? { link: entry['link'] } : {}),
          ...(typeof entry['snippet'] === 'string' ? { snippet: entry['snippet'] } : {}),
          ...(typeof entry['rating'] === 'number' ? { rating: entry['rating'] } : {}),
          ...(typeof entry['ratingCount'] === 'number'
            ? { ratingCount: entry['ratingCount'] }
            : {}),
          ...(typeof entry['position'] === 'number' ? { position: entry['position'] } : {}),
        }))
      : [];
    const picked = pickBestReview(organic, {
      brand: rawBrand,
      model: rawModel,
      title,
    });
    if (picked) {
      const saved = await this.store.saveReview(normBrand, normModel, picked);
      return {
        status: saved ? 'found' : 'none',
        review: saved,
      };
    }
    const fallback = pickFallbackProduct(organic, {
      brand: rawBrand,
      model: rawModel,
      title,
    });
    await this.store.saveReview(
      normBrand,
      normModel,
      fallback
        ? {
            rating: null,
            reviewCount: null,
            source: fallback.source,
            url: fallback.url,
            matchedTitle: fallback.matchedTitle,
          }
        : null,
    );
    return {
      status: 'none',
      review: null,
      ...(fallback ? { fallback: { source: fallback.source, url: fallback.url } } : {}),
    };
  }
}
