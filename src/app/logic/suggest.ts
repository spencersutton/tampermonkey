// Typeahead for the search box: item types, brands and categories whose names
// match what's being typed, plus the best-matching lots, like a shop's search
// dropdown.
import { isLotItemType } from '../../shared/itemtype';
import type { CustomCategory, HiddenLot } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import type { ItemDetails } from '../../shared/names';
import { matchQuality, stem } from '../../shared/search';
import { categoryOf, compileCategories, inHiddenCategory } from './categoryTree';
import type { Facet, Facets } from './facets';
import { makeSearch } from './predicates';

export type SearchOption =
  | { kind: 'search'; text: string }
  | { kind: 'recent'; text: string }
  | { kind: 'type' | 'brand' | 'category'; facet: Facet<string> }
  | { kind: 'lot'; lot: Lot };

/** Options to list for the text in the search box, in display order. */
export function searchOptionsFor(
  draft: string,
  recentSearches: string[],
  suggestions: Suggestions,
): SearchOption[] {
  const q = draft.trim();
  if (!q) {
    return recentSearches.map(text => ({ kind: 'recent', text }));
  }
  return [
    { kind: 'search', text: q },
    ...suggestions.types.map(facet => ({ kind: 'type' as const, facet })),
    ...suggestions.brands.map(facet => ({ kind: 'brand' as const, facet })),
    ...suggestions.categories.map(facet => ({ kind: 'category' as const, facet })),
    ...suggestions.lots.map(lot => ({ kind: 'lot' as const, lot })),
  ];
}

export interface Suggestions {
  query: string; // trimmed
  types: Facet<string>[];
  brands: Facet<string>[];
  categories: Facet<string>[];
  lots: Lot[];
}

const MAX_TYPES = 5;
const MAX_BRANDS = 3;
const MAX_CATEGORIES = 3;
const MAX_LOTS = 4;

/** How well a facet name answers the query: every word must start a word in it. 0 = not at all. */
function nameScore(label: string, words: string[], query: string): number {
  const name = label.toLowerCase();
  let score = 0;
  for (const w of words) {
    const q = Math.max(matchQuality(name, w), matchQuality(name, stem(w)));
    if (q < 0.7) {
      return 0;
    }
    score += q;
  }
  if (name === query) {
    score += 3;
  } else if (name.startsWith(query)) {
    score += 1.5;
  }
  return score;
}

/** The best facet names for the query, best match then most lots first. */
function matchFacets(
  facets: Facet<string>[],
  words: string[],
  query: string,
  max: number,
  nameOf: (f: Facet<string>) => string = f => f.label,
) {
  return facets
    .map(f => ({ f, s: nameScore(nameOf(f), words, query) }))
    .filter(({ s, f }) => s > 0 && f.count > 0)
    .toSorted((a, b) => b.s - a.s || b.f.count - a.f.count)
    .slice(0, max)
    .map(({ f }) => f);
}

/** Suggestions for the search box text (nothing for a blank query). */
export function suggest(
  text: string,
  facets: Facets,
  lots: Iterable<Lot>,
  now: number,
  hidden: Record<string, HiddenLot>,
  details?: ItemDetails,
  searchDescriptions = false,
  hiddenCategories: string[] = [],
  customCategories: CustomCategory[] = [],
): Suggestions {
  const query = text.trim().toLowerCase().replace(/\s+/g, ' ');
  const none = { query, types: [], brands: [], tags: [], categories: [], lots: [] };
  // Qualifiers and phrases are precise searches already; suggest only for plain words.
  if (!query || /[":]/.test(query) || /(?:^|\s)-/.test(query)) {
    return none;
  }
  const words = query.split(' ');
  const hiddenCatSet = hiddenCategories.toSet();
  const byValue = hiddenCatSet.size ? compileCategories(customCategories).byValue : null;

  const score = makeSearch({ search: query, searchRegex: false, searchDescriptions }, details);
  const top: { lot: Lot; s: number }[] = [];
  for (const lot of lots) {
    if (endsAtMs(lot) <= now || hidden[lot.id]) {
      continue;
    }
    if (
      byValue &&
      inHiddenCategory(categoryOf(lot, customCategories).value, byValue, hiddenCatSet)
    ) {
      continue;
    }
    const s = score(lot);
    if (s == null) {
      continue;
    }
    top.push({ lot, s });
  }
  top.sort((a, b) => b.s - a.s || endsAtMs(a.lot) - endsAtMs(b.lot) || a.lot.id - b.lot.id);
  // One card per duplicate group.
  const seen = new Set<number>();
  const best: Lot[] = [];
  for (const { lot } of top) {
    const group = isLotItemType(lot.itemType) ? lot.id : (lot.groupId ?? lot.id);
    if (seen.has(group)) {
      continue;
    }
    seen.add(group);
    best.push(lot);
    if (best.length === MAX_LOTS) {
      break;
    }
  }

  return {
    query,
    types: matchFacets(facets.types, words, query, MAX_TYPES),
    brands: matchFacets(facets.brands, words, query, MAX_BRANDS),
    // Tags match on their value ("nickel" finds "finish: satin nickel").
    categories: matchFacets(facets.categories, words, query, MAX_CATEGORIES),
    lots: best,
  };
}
