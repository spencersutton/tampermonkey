// Pure logic for the /filters management page: route/tab parsing, regex filter
// statistics and live match previews, item type filter management, and hidden
// lots filtering/sorting.

import { buildRegexes, compileFilter, filterMatches } from '../../shared/filters';
import type { HiddenLot } from '../../shared/keys';
import { endsAtMs } from '../../shared/lot';
import { collator } from '../../shared/sortKey';

export const FILTERS_PATH = '/filters';

export const isFiltersPath = (pathname: string): boolean =>
  pathname === '/filters' || pathname === '/filters/';

export type FiltersTab = 'regex' | 'types' | 'hidden';

export function filtersTabFromUrl(search: string): FiltersTab {
  const tab = new URLSearchParams(search).get('tab');
  if (tab === 'types' || tab === 'hidden') {
    return tab;
  }
  return 'regex';
}

export function filtersTabUrl(tab: FiltersTab): string {
  return tab === 'regex' ? FILTERS_PATH : `${FILTERS_PATH}?tab=${tab}`;
}

// ---------------------------------------------------------------------------
// Regex filters
// ---------------------------------------------------------------------------

export type RegexSort = 'matches' | 'alpha' | 'fewest';
export type RegexFilterMode = 'all' | 'zero' | 'invalid';

export interface RegexFilterEntry {
  pattern: string;
  count: number;
  valid: boolean;
}

/** Compute open-lot match counts and validity for every saved regex filter. */
export function buildRegexEntries(
  words: readonly string[],
  openLots: readonly Lot[],
): RegexFilterEntry[] {
  const compiled = buildRegexes([...words]);
  const byWord = new Map(compiled.map(c => [c.word, c]));
  const counts = new Map<string, number>();
  for (const w of words) {
    counts.set(w, 0);
  }
  for (const lot of openLots) {
    const target = { title: lot.title, brand: lot.brand };
    for (const f of compiled) {
      if (filterMatches(f, target)) {
        counts.set(f.word, (counts.get(f.word) ?? 0) + 1);
      }
    }
  }
  return words.map(pattern => ({
    pattern,
    count: counts.get(pattern) ?? 0,
    valid: byWord.get(pattern)?.re != null,
  }));
}

/** Filter and sort regex filter entries for display. */
export function filterAndSortRegexes(
  entries: readonly RegexFilterEntry[],
  query: string,
  sort: RegexSort,
  mode: RegexFilterMode = 'all',
): RegexFilterEntry[] {
  const q = query.trim().toLowerCase();
  const filtered = entries.filter(e => {
    if (mode === 'zero' && (e.count !== 0 || !e.valid)) {
      return false;
    }
    if (mode === 'invalid' && e.valid) {
      return false;
    }
    return !q || e.pattern.toLowerCase().includes(q);
  });
  return filtered.toSorted((a, b) => {
    if (sort === 'matches') {
      return b.count - a.count || collator.compare(a.pattern, b.pattern);
    }
    if (sort === 'fewest') {
      return a.count - b.count || collator.compare(a.pattern, b.pattern);
    }
    return collator.compare(a.pattern, b.pattern);
  });
}

/** Return open lots matched by `pattern`, sorted by ending soonest, or null if invalid regex. */
export function matchingLotsForPattern(pattern: string, openLots: readonly Lot[]): Lot[] | null {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return [];
  }
  const [compiled] = buildRegexes([trimmed]);
  if (!compiled?.re) {
    return null;
  }
  return openLots
    .filter(lot => filterMatches(compiled, { title: lot.title, brand: lot.brand }))
    .toSorted((a, b) => endsAtMs(a) - endsAtMs(b) || a.id - b.id);
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/** Split `text` into matched/unmatched segments for highlighting a regex filter in lot titles. */
export function highlightPatternParts(text: string, pattern: string): HighlightSegment[] {
  const base = compileFilter(pattern.trim());
  if (!base) {
    return [{ text, match: false }];
  }
  const re = new RegExp(base.source, 'gi');
  const out: HighlightSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const start = m.index;
    const hit = m[0];
    if (!hit) {
      continue;
    }
    if (start > last) {
      out.push({ text: text.slice(last, start), match: false });
    }
    out.push({ text: hit, match: true });
    last = start + hit.length;
  }
  if (last < text.length) {
    out.push({ text: text.slice(last), match: false });
  }
  return out.length ? out : [{ text, match: false }];
}

// ---------------------------------------------------------------------------
// Item type filters
// ---------------------------------------------------------------------------

export type TypeSort = 'matches' | 'alpha' | 'fewest';

export interface TypeFilterEntry {
  type: string;
  count: number;
}

/** Parse comma-separated item types, trimmed, lowercased, and deduplicated. */
export function parseTypeInput(input: string): string[] {
  return input
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean)
    .toUnique();
}

/** Build match counts for filtered item types and unfiltered open item types. */
export function buildTypeEntries(
  filterTypes: readonly string[],
  openLots: readonly Lot[],
): { filtered: TypeFilterEntry[]; available: TypeFilterEntry[] } {
  const openCounts = new Map<string, number>();
  for (const lot of openLots) {
    const key = lot.itemType?.trim().toLowerCase();
    if (key) {
      openCounts.set(key, (openCounts.get(key) ?? 0) + 1);
    }
  }
  const filteredKeys = filterTypes.map(t => t.trim().toLowerCase()).toSet();
  const filtered = filterTypes.map(type => ({
    type,
    count: openCounts.get(type.trim().toLowerCase()) ?? 0,
  }));
  const available = [...openCounts.entries()]
    .filter(([key]) => !filteredKeys.has(key))
    .map(([type, count]) => ({ type, count }))
    .toSorted((a, b) => b.count - a.count || collator.compare(a.type, b.type));
  return { filtered, available };
}

/** Filter and sort item type entries for display. */
export function filterAndSortTypes(
  entries: readonly TypeFilterEntry[],
  query: string,
  sort: TypeSort,
  zeroOnly = false,
): TypeFilterEntry[] {
  const q = query.trim().toLowerCase();
  const filtered = entries.filter(e => {
    if (zeroOnly && e.count !== 0) {
      return false;
    }
    return !q || e.type.toLowerCase().includes(q);
  });
  return filtered.toSorted((a, b) => {
    if (sort === 'matches') {
      return b.count - a.count || collator.compare(a.type, b.type);
    }
    if (sort === 'fewest') {
      return a.count - b.count || collator.compare(a.type, b.type);
    }
    return collator.compare(a.type, b.type);
  });
}

/** Return open lots matching `type` (case-insensitive), sorted by ending soonest. */
export function matchingLotsForType(type: string, openLots: readonly Lot[]): Lot[] {
  const key = type.trim().toLowerCase();
  if (!key) {
    return [];
  }
  return openLots
    .filter(lot => lot.itemType?.trim().toLowerCase() === key)
    .toSorted((a, b) => endsAtMs(a) - endsAtMs(b) || a.id - b.id);
}

// ---------------------------------------------------------------------------
// Hidden lots
// ---------------------------------------------------------------------------

export type HiddenSort = 'recent' | 'oldest' | 'ending' | 'title';
export type HiddenStatusFilter = 'all' | 'open' | 'closed';

export interface HiddenLotEntry {
  id: string;
  lotId: number;
  ts: number;
  lot: Lot | null;
  open: boolean;
  title: string;
}

/** Build display entries for manually hidden lots joined against the open catalog. */
export function buildHiddenEntries(
  hidden: Record<string, HiddenLot>,
  catalog: ReadonlyMap<number, Lot>,
  now: number,
): HiddenLotEntry[] {
  return Object.entries(hidden).map(([id, meta]) => {
    const lotId = Number(id);
    const lot = catalog.get(lotId) ?? null;
    const open = lot != null && endsAtMs(lot) > now;
    return {
      id,
      lotId,
      ts: meta.ts,
      lot,
      open,
      title: lot?.title ?? `Lot ${id}`,
    };
  });
}

/** Filter and sort hidden lot entries for display. */
export function filterAndSortHidden(
  entries: readonly HiddenLotEntry[],
  query: string,
  sort: HiddenSort,
  status: HiddenStatusFilter = 'all',
): HiddenLotEntry[] {
  const q = query.trim().toLowerCase();
  const filtered = entries.filter(e => {
    if (status === 'open' && !e.open) {
      return false;
    }
    if (status === 'closed' && e.open) {
      return false;
    }
    if (!q) {
      return true;
    }
    return (
      e.id.includes(q) ||
      e.title.toLowerCase().includes(q) ||
      (e.lot?.brand?.toLowerCase().includes(q) ?? false) ||
      (e.lot?.itemType?.toLowerCase().includes(q) ?? false) ||
      (e.lot?.lot_number.toLowerCase().includes(q) ?? false)
    );
  });
  return filtered.toSorted((a, b) => {
    if (sort === 'oldest') {
      return a.ts - b.ts || a.lotId - b.lotId;
    }
    if (sort === 'ending') {
      const aEnd = a.lot ? endsAtMs(a.lot) : Number.POSITIVE_INFINITY;
      const bEnd = b.lot ? endsAtMs(b.lot) : Number.POSITIVE_INFINITY;
      return aEnd - bEnd || b.ts - a.ts;
    }
    if (sort === 'title') {
      return collator.compare(a.title, b.title) || b.ts - a.ts;
    }
    return b.ts - a.ts || b.lotId - a.lotId;
  });
}
