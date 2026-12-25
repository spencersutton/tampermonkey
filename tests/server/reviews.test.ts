import { describe, expect, test } from 'bun:test';

import {
  buildReviewQuery,
  extractAmazonProductUrl,
  extractHomeDepotProductUrl,
  matchTrustedRetailer,
  pickBestReview,
  pickFallbackProduct,
  ReviewFetcher,
} from '../../src/server/reviews';
import { normalizeReviewKey, reviewMapKey } from '../../src/shared/reviews';
import { rawLot } from '../raw-lot.mjs';
import { fakeFetch } from './helpers';
import { testDb } from './pg';

const db = testDb();

const lot = (id: number, fields: Partial<Lot> = {}): Lot => ({
  ...rawLot({
    id,
    title: `Item ${id}`,
    auction_period: 'p1',
    ends_at: `2030-01-0${id}T00:00:00Z`,
  }),
  ...fields,
});

describe('review key normalization & query building', () => {
  test('requires a non-generic model and allows brandless items with valid models', () => {
    expect(normalizeReviewKey('DeWalt', 'DCH172B')).toEqual({ brand: 'dewalt', model: 'dch172b' });
    expect(normalizeReviewKey(null, 'HT1912')).toEqual({ brand: '', model: 'ht1912' });
    expect(normalizeReviewKey('Unbranded', 'CY2602RM-7R')).toEqual({
      brand: '',
      model: 'cy2602rm-7r',
    });
    expect(normalizeReviewKey('N/A', 'W10272068')).toEqual({ brand: '', model: 'w10272068' });

    expect(normalizeReviewKey('DeWalt', null)).toBeNull();
    expect(normalizeReviewKey('DeWalt', '')).toBeNull();
    expect(normalizeReviewKey('DeWalt', 'N/A')).toBeNull();
    expect(normalizeReviewKey('N/A', 'NO')).toBeNull();
    expect(normalizeReviewKey('DeWalt', 'X')).toBeNull();
  });

  test('builds brand+model queries for branded items and model+title words for brandless items', () => {
    expect(buildReviewQuery('DeWalt', 'DCH172B', '20V Rotary Hammer')).toBe('DeWalt DCH172B');
    expect(buildReviewQuery('Unbranded', 'HT1912', 'Deluxe Milkhouse Utility Heater (Qty 2)')).toBe(
      'HT1912 deluxe milkhouse utility heater',
    );
  });
});

describe('retailer allowlist & pickBestReview', () => {
  test('accepts major retailers and tool distributors while excluding brand sites, Amazon, and resellers', () => {
    expect(matchTrustedRetailer('https://www.homedepot.com/p/foo/123')).toEqual({
      host: 'homedepot.com',
      tier: 1,
    });
    expect(matchTrustedRetailer('https://business.walmart.com/ip/foo/123')).toEqual({
      host: 'walmart.com',
      tier: 1,
    });
    expect(matchTrustedRetailer('https://www.acmetools.com/shop/tools/dewalt-dch172b')).toEqual({
      host: 'acmetools.com',
      tier: 2,
    });
    expect(matchTrustedRetailer('https://www.ohiopowertool.com/milwaukee-49-66-7025')).toEqual({
      host: 'ohiopowertool.com',
      tier: 2,
    });

    // Brand-owned sites, Amazon, and resellers/social must be excluded.
    expect(matchTrustedRetailer('https://www.vevor.com/pipe-stand-p_0101', 'VEVOR')).toBeNull();
    expect(matchTrustedRetailer('https://www.ryobitools.com/products/p21011k', 'RYOBI')).toBeNull();
    expect(matchTrustedRetailer('https://www.amazon.com/dp/B0H88DRCLV')).toBeNull();
    expect(matchTrustedRetailer('https://www.amazon.sg/dp/B0H88DRCLV')).toBeNull();
    expect(matchTrustedRetailer('https://www.ebay.com/itm/123456')).toBeNull();
    expect(matchTrustedRetailer('https://www.pinterest.com/pin/123')).toBeNull();
  });

  test('ranks major retailers above tool distributors and ignores brand sites and mismatched products', () => {
    const picked = pickBestReview(
      [
        {
          position: 1,
          title: 'VEVOR V Head Pipe Stand GJ1107BGJ',
          link: 'https://www.vevor.com/pipe-stand-gj1107bgj',
          rating: 4.9,
          ratingCount: 500,
        },
        {
          position: 2,
          title: 'DeWalt DCH172B Rotary Hammer',
          link: 'https://www.grainger.com/product/DEWALT-DCH172B',
          rating: 4.3,
          ratingCount: 498,
        },
        {
          position: 3,
          title: 'ATOMIC 20V MAX Brushless Rotary Hammer',
          link: 'https://www.homedepot.com/p/DEWALT-ATOMIC-DCH172B/317012345',
          rating: 4.5,
          ratingCount: 749,
        },
      ],
      { brand: 'DeWalt', model: 'DCH172B', title: 'ATOMIC 20V MAX Brushless Rotary Hammer' },
    );
    expect(picked).toEqual({
      rating: 4.5,
      reviewCount: 749,
      source: 'homedepot.com',
      url: 'https://www.homedepot.com/p/DEWALT-ATOMIC-DCH172B/317012345',
      matchedTitle: 'ATOMIC 20V MAX Brushless Rotary Hammer',
    });

    // Rejects a result on a trusted retailer that does not match the item.
    const mismatch = pickBestReview(
      [
        {
          position: 1,
          title: 'Totally Unrelated Wrench Set',
          link: 'https://www.homedepot.com/p/Wrench-Set/999',
          rating: 4.8,
          ratingCount: 200,
        },
      ],
      { brand: 'DeWalt', model: 'DCH172B', title: 'ATOMIC 20V MAX Brushless Rotary Hammer' },
    );
    expect(mismatch).toBeNull();
  });

  test('falls back to tool distributors when no major retailer has a rating', () => {
    const picked = pickBestReview(
      [
        {
          position: 1,
          title: 'Milwaukee 49-66-7025 Socket Set',
          link: 'https://www.toolnut.com/milwaukee-49-66-7025',
          rating: 5,
          ratingCount: 1,
        },
        {
          position: 2,
          title: 'Milwaukee 49-66-7025 3pc Metric Deep Socket Set',
          link: 'https://www.ohiopowertool.com/milwaukee-49-66-7025',
          rating: 5,
          ratingCount: 44,
        },
      ],
      { brand: 'Milwaukee', model: '49-66-7025', title: 'SHOCKWAVE Impact Duty Socket Set' },
    );
    expect(picked?.source).toBe('ohiopowertool.com');
    expect(picked?.reviewCount).toBe(44);
  });
});

describe('ReviewFetcher & ReviewStore', () => {
  test('auto-fetches only watched/bid open lots with a model, caches hits and misses, and dedupes', async () => {
    const store = await db.openStore();
    await store.replaceAll([
      lot(1, { title: 'Rotary Hammer', is_watchlisted: true }),
      lot(2, { title: 'Milkhouse Heater', has_bid: true }),
      lot(3, { title: 'Unwatched Drill', is_watchlisted: false, has_bid: false }),
      lot(4, { title: 'Watched No Model', is_watchlisted: true }),
      lot(5, { title: 'Watched Miss', is_watchlisted: true }),
    ]);
    await store.saveLotDetail({ id: 1, brand: 'DeWalt', model: 'DCH172B' });
    await store.saveLotDetail({ id: 2, brand: 'Unbranded', model: 'HT1912' });
    await store.saveLotDetail({ id: 3, brand: 'Milwaukee', model: '49-66-7025' });
    await store.saveLotDetail({ id: 4, brand: 'RYOBI', model: null });
    await store.saveLotDetail({ id: 5, brand: 'Heywork', model: 'RY-DC2605' });

    const queries: string[] = [];
    const fetcher = new ReviewFetcher(
      store,
      'test-key',
      fakeFetch(async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { q?: string };
        const q = body.q ?? '';
        queries.push(q);
        if (q.includes('DCH172B')) {
          return Response.json({
            organic: [
              {
                position: 1,
                title: 'DeWalt DCH172B Rotary Hammer',
                link: 'https://www.homedepot.com/p/DeWalt-DCH172B/123',
                rating: 4.5,
                ratingCount: 749,
              },
            ],
          });
        }
        if (q.includes('HT1912')) {
          return Response.json({
            organic: [
              {
                position: 1,
                title: 'Deluxe Milkhouse Utility Heater HT1912',
                link: 'https://www.homedepot.com/p/Milkhouse-Heater-HT1912/456',
                rating: 4.2,
                ratingCount: 180,
              },
            ],
          });
        }
        return Response.json({
          organic: [
            {
              position: 1,
              title: 'Heywork RY-DC2605 Snow Shovel',
              link: 'https://www.amazon.com/dp/B0H88DRCLV',
            },
          ],
        });
      }),
      () => Promise.resolve(),
    );

    expect(await fetcher.fetchPendingWatched()).toBe(3);
    // Bid-on lot (2) comes first, then watched lots (1, 5); unwatched (3) and model-less (4) skipped.
    expect(queries.length).toBe(3);
    expect(queries[0]).toContain('HT1912');
    expect(queries[1]).toBe('DeWalt DCH172B');
    expect(queries[2]).toBe('Heywork RY-DC2605');

    // Second pass is a no-op because both hits and misses are cached.
    expect(await fetcher.fetchPendingWatched()).toBe(0);
    expect(queries.length).toBe(3);

    const all = await store.allReviews();
    expect(all[reviewMapKey('dewalt', 'dch172b')]?.rating).toBe(4.5);
    expect(all[reviewMapKey('', 'ht1912')]?.rating).toBe(4.2);
    expect(all[reviewMapKey('heywork', 'ry-dc2605')]).toBeUndefined();

    // On-demand lookup returns cached negative result + fallback URL without calling Serper again.
    const cachedMiss = await fetcher.lookup({ brand: 'Heywork', model: 'RY-DC2605' });
    expect(cachedMiss).toEqual({
      status: 'none',
      review: null,
      fallback: { source: 'amazon.com', url: 'https://www.amazon.com/dp/B0H88DRCLV' },
    });
    expect(queries.length).toBe(3);

    // Fallback URL is listed until a browser-captured review replaces it.
    expect(await store.allFallbacks()).toEqual({
      [reviewMapKey('heywork', 'ry-dc2605')]: {
        source: 'amazon.com',
        url: 'https://www.amazon.com/dp/B0H88DRCLV',
      },
    });
    await store.saveReview('heywork', 'ry-dc2605', {
      rating: 4.4,
      reviewCount: 82,
      source: 'amazon.com',
      url: 'https://www.amazon.com/dp/B0H88DRCLV',
      matchedTitle: 'Heywork RY-DC2605 Snow Shovel',
    });
    expect(await store.allFallbacks()).toEqual({});
    expect((await store.allReviews())[reviewMapKey('heywork', 'ry-dc2605')]?.rating).toBe(4.4);

    // On-demand lookup for unwatched lot (3) fetches once and caches.
    const [r1, r2] = await Promise.all([
      fetcher.lookup({ brand: 'Milwaukee', model: '49-66-7025', title: 'Unwatched Drill' }),
      fetcher.lookup({ brand: 'Milwaukee', model: '49-66-7025', title: 'Unwatched Drill' }),
    ]);
    expect(r1.status).toBe('none');
    expect(r2.status).toBe('none');
    expect(queries.length).toBe(4);
  });

  test('pickFallbackProduct canonicalizes and prefers Home Depot over Amazon', () => {
    expect(
      extractAmazonProductUrl('https://www.amazon.com/Heywork-Snow-Shovel/dp/b0h88drclv?th=1'),
    ).toBe('https://www.amazon.com/dp/B0H88DRCLV');
    expect(extractAmazonProductUrl('https://www.amazon.de/dp/B0H88DRCLV')).toBeNull();
    expect(
      extractHomeDepotProductUrl(
        'https://www.homedepot.com/p/Husky-Shelving-Unit-N2W772472W4B/333882209?foo=1',
      ),
    ).toBe('https://www.homedepot.com/p/Husky-Shelving-Unit-N2W772472W4B/333882209');
    expect(
      pickFallbackProduct(
        [
          {
            position: 1,
            title: 'Husky 4-Shelf Shelving Unit N2W772472W4B',
            link: 'https://www.amazon.com/Husky-Shelving-Unit/dp/B0TEST1234',
          },
          {
            position: 2,
            title: 'Husky 4-Shelf Metal Industrial Duty Shelving Unit N2W772472W4B',
            link: 'https://www.homedepot.com/p/Husky-Shelving-Unit-N2W772472W4B/333882209',
          },
        ],
        { brand: 'Husky', model: 'N2W772472W4B', title: '4-Shelf Metal Shelving Unit' },
      ),
    ).toEqual({
      source: 'homedepot.com',
      url: 'https://www.homedepot.com/p/Husky-Shelving-Unit-N2W772472W4B/333882209',
      matchedTitle: 'Husky 4-Shelf Metal Industrial Duty Shelving Unit N2W772472W4B',
    });
  });
});
