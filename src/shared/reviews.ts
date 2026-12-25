// Shared item review score types, normalization keys, and display helpers.
import { identityKey } from './identity';

export interface ItemReview {
  rating: number;
  reviewCount: number | null;
  source: string;
  url: string;
  matchedTitle: string | null;
  fetchedAt: number; // epoch ms
}

export interface ReviewFallback {
  source: string;
  url: string;
}

export interface ReviewLookupResult {
  status: 'found' | 'none' | 'ineligible' | 'unconfigured';
  review: ItemReview | null;
  fallback?: ReviewFallback | null | undefined;
}

export interface ReviewsReply {
  enabled: boolean;
  reviews: Record<string, ItemReview>;
  fallbacks?: Record<string, ReviewFallback> | undefined;
}

export const MISSING_BRAND_KEYS: ReadonlySet<string> = new Set([
  '',
  '-',
  'n/a',
  'na',
  'none',
  'unknown',
  'unbranded',
  'generic',
  'no brand',
  'mixed',
  'various',
  'assorted',
  'other',
]);

export const MISSING_MODEL_KEYS: ReadonlySet<string> = new Set([
  '',
  '-',
  '--',
  '0',
  'n/a',
  'na',
  'none',
  'no',
  'null',
  'unknown',
  'unbranded',
  'generic',
  'tbd',
  'does not apply',
  'not applicable',
]);

/**
 * Normalize `(brand, model)` into a stable cache key. Requires a non-generic model number;
 * missing/generic brands normalize to `''` so brandless items with valid model numbers still work.
 */
export function normalizeReviewKey(
  brand: string | null | undefined,
  model: string | null | undefined,
): { brand: string; model: string } | null {
  const normModel = identityKey(model ?? '');
  if (normModel.length < 2 || MISSING_MODEL_KEYS.has(normModel)) {
    return null;
  }
  const rawBrand = identityKey(brand ?? '');
  const normBrand = MISSING_BRAND_KEYS.has(rawBrand) ? '' : rawBrand;
  return { brand: normBrand, model: normModel };
}

export function reviewMapKey(brand: string, model: string): string {
  return `${brand}\n${model}`;
}

export function reviewKeyForItem(
  brand: string | null | undefined,
  model: string | null | undefined,
): string | null {
  const key = normalizeReviewKey(brand, model);
  return key ? reviewMapKey(key.brand, key.model) : null;
}

const SOURCE_LABELS: Readonly<Record<string, string>> = {
  'amazon.com': 'Amazon',
  'homedepot.com': 'Home Depot',
  'lowes.com': 'Lowe’s',
  'walmart.com': 'Walmart',
  'target.com': 'Target',
  'bestbuy.com': 'Best Buy',
  'menards.com': 'Menards',
  'acehardware.com': 'Ace Hardware',
  'costco.com': 'Costco',
  'samsclub.com': 'Sam’s Club',
  'tractorsupply.com': 'Tractor Supply',
  'harborfreight.com': 'Harbor Freight',
  'wayfair.com': 'Wayfair',
  'kohls.com': 'Kohl’s',
  'macys.com': 'Macy’s',
  'nordstrom.com': 'Nordstrom',
  'rei.com': 'REI',
  'dickssportinggoods.com': 'Dick’s Sporting Goods',
  'chewy.com': 'Chewy',
  'petco.com': 'Petco',
  'petsmart.com': 'PetSmart',
  'autozone.com': 'AutoZone',
  'oreillyauto.com': 'O’Reilly Auto Parts',
  'advanceautoparts.com': 'Advance Auto Parts',
  'napaonline.com': 'NAPA Auto Parts',
  'bhphotovideo.com': 'B&H Photo',
  'adorama.com': 'Adorama',
  'crutchfield.com': 'Crutchfield',
  'newegg.com': 'Newegg',
  'microcenter.com': 'Micro Center',
  'staples.com': 'Staples',
  'officedepot.com': 'Office Depot',
  'crateandbarrel.com': 'Crate & Barrel',
  'williams-sonoma.com': 'Williams Sonoma',
  'potterybarn.com': 'Pottery Barn',
  'westelm.com': 'West Elm',
  'containerstore.com': 'The Container Store',
  'worldmarket.com': 'World Market',
  'sephora.com': 'Sephora',
  'ulta.com': 'Ulta',
  'cvs.com': 'CVS',
  'walgreens.com': 'Walgreens',
  'michaels.com': 'Michaels',
  'sweetwater.com': 'Sweetwater',
  'guitarcenter.com': 'Guitar Center',
  'cabelas.com': 'Cabela’s',
  'basspro.com': 'Bass Pro Shops',
  'scheels.com': 'SCHEELS',
  'sportsmans.com': 'Sportsman’s Warehouse',
  'backcountry.com': 'Backcountry',
  'campingworld.com': 'Camping World',
  'ruralking.com': 'Rural King',
  'fleetfarm.com': 'Fleet Farm',
  'farmandfleet.com': 'Blain’s Farm & Fleet',
  'blainfarmandfleet.com': 'Blain’s Farm & Fleet',
  'runnings.com': 'Runnings',
  'abt.com': 'Abt',
  'ajmadison.com': 'AJ Madison',
  'rcwilley.com': 'RC Willey',
  'overstock.com': 'Overstock',
  'bedbathandbeyond.com': 'Bed Bath & Beyond',
  'acmetools.com': 'Acme Tools',
  'grainger.com': 'Grainger',
  'zoro.com': 'Zoro',
  'northerntool.com': 'Northern Tool',
  'hdsupplysolutions.com': 'HD Supply',
  'ohiopowertool.com': 'Ohio Power Tool',
  'greatlakespowertools.com': 'Great Lakes Power Tools',
  'toolnut.com': 'Tool Nut',
  'redtoolstore.com': 'Red Tool Store',
  'acetool.com': 'Ace Tool',
  'toolup.com': 'ToolUp',
  '1toptools.com': '1TopTools',
  'tannerbolt.com': 'Tanner Bolt',
  'industrialsafety.com': 'Industrial Safety',
  'amleo.com': 'A.M. Leonard',
  'supplyhouse.com': 'SupplyHouse',
  'build.com': 'Build.com',
  'ferguson.com': 'Ferguson',
  'fergusonhome.com': 'Ferguson Home',
  'fastenal.com': 'Fastenal',
  'mscdirect.com': 'MSC Industrial',
  'globalindustrial.com': 'Global Industrial',
  'uline.com': 'Uline',
  'webstaurantstore.com': 'WebstaurantStore',
  'restaurantsupply.com': 'RestaurantSupply',
  'katom.com': 'KaTom',
  'jbtools.com': 'JB Tools',
  'cpooutlets.com': 'CPO Outlets',
  'toolbarn.com': 'ToolBarn',
  'factoryauthorizedoutlet.com': 'Factory Authorized Outlet',
  'maxtool.com': 'MaxTool',
  'rockler.com': 'Rockler',
  'woodcraft.com': 'Woodcraft',
  'leevalley.com': 'Lee Valley',
  'kctool.com': 'KC Tool',
  'dkhardware.com': 'DK Hardware',
  'summitracing.com': 'Summit Racing',
  'revzilla.com': 'RevZilla',
  'cyclegear.com': 'Cycle Gear',
  'carid.com': 'CARiD',
  'realtruck.com': 'RealTruck',
  'rockauto.com': 'RockAuto',
  'partsselect.com': 'PartSelect',
  'appliancepartspros.com': 'AppliancePartsPros',
  'repairclinic.com': 'RepairClinic',
  'ereplacementparts.com': 'eReplacementParts',
  'jackssmallengines.com': 'Jacks Small Engines',
  'partstree.com': 'PartsTree',
  'digikey.com': 'DigiKey',
  'mouser.com': 'Mouser',
  'sallybeauty.com': 'Sally Beauty',
  'iherb.com': 'iHerb',
  'vitacost.com': 'Vitacost',
};

export function formatReviewSource(host: string): string {
  return SOURCE_LABELS[host] ?? host;
}

export function formatReviewCount(count: number): string {
  if (count >= 10_000) {
    return `${Math.round(count / 1000)}k`;
  }
  if (count >= 1000) {
    return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return count.toLocaleString('en-US');
}
