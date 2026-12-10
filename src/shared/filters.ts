// Each filter is a case-insensitive regex tested against the lot title and
// brand. In the title every pattern is implicitly whole-word: a match may not
// start or end inside a word. Unlike \b, this also holds next to punctuation,
// so `\(Gold\)` can match at the end of a title. The brand must match the
// whole pattern exactly, not just contain a match.
// Returns null for an invalid pattern.
const EDGE = '(?:(?<!\\w)|(?!\\w))';
export function compileFilter(pattern: string): RegExp | null {
  try {
    return new RegExp(`${EDGE}(?:${pattern})${EDGE}`, 'i');
  } catch {
    return null;
  }
}

function compileBrandFilter(pattern: string): RegExp | null {
  try {
    return new RegExp(`^(?:${pattern})$`, 'i');
  } catch {
    return null;
  }
}

/** What filters are tested against: a lot's title and, when known, its brand. */
export interface FilterTarget {
  title: string;
  brand?: Nullable<string> | undefined;
}

interface CompiledFilter {
  word: string;
  re: RegExp | null; // tested against the title
  brandRe: RegExp | null; // tested against the whole brand
}

function buildRegex(word: string): CompiledFilter {
  return { word, re: compileFilter(word), brandRe: compileBrandFilter(word) };
}

/** Compile every non-blank filter word; invalid patterns keep `re: null` so the UI can flag them. */
export function buildRegexes(words: string[]): CompiledFilter[] {
  return words.filter(w => w.trim()).map(buildRegex);
}

/** Whether a compiled filter matches a lot's title or exactly matches its brand. */
export function filterMatches(
  { re, brandRe }: CompiledFilter,
  { title, brand }: FilterTarget,
): boolean {
  const b = brand?.trim();
  return Boolean(re?.test(title) || (b && brandRe?.test(b)));
}

/** Count how many lots match `pattern`, or null when `pattern` is not a valid regex. */
export function countFilterMatches(pattern: string, lots: Iterable<FilterTarget>): number | null {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return 0;
  }
  const f = buildRegex(trimmed);
  if (!f.re) {
    return null;
  }
  let count = 0;
  for (const lot of lots) {
    if (filterMatches(f, lot)) {
      count += 1;
    }
  }
  return count;
}

export interface PruneResult {
  kept: string[];
  removed: string[];
}

/**
 * Iteratively remove fully redundant filters while preserving exact open-lot coverage. Unmatched
 * (0-match) and invalid patterns are kept untouched.
 */
export function pruneRedundantFilters(patterns: string[], lots: FilterTarget[]): PruneResult {
  const uniquePatterns: string[] = [];
  const seen = new Set<string>();
  for (const raw of patterns) {
    if (raw.trim() && !seen.has(raw)) {
      seen.add(raw);
      uniquePatterns.push(raw);
    }
  }

  const valid = buildRegexes(uniquePatterns).filter(f => f.re !== null);
  const matchedByFilter = new Map<string, Set<number>>();
  const lotCoverCount = new Int32Array(lots.length);

  for (const f of valid) {
    const matched = new Set<number>();
    for (const [i, lot] of lots.entries()) {
      if (filterMatches(f, lot)) {
        matched.add(i);
        lotCoverCount[i] = (lotCoverCount[i] ?? 0) + 1;
      }
    }
    if (matched.size > 0) {
      matchedByFilter.set(f.word, matched);
    }
  }

  const isStrictSuperset = (sub: Set<number>, sup: Set<number>): boolean => {
    if (sup.size <= sub.size) {
      return false;
    }
    for (const id of sub) {
      if (!sup.has(id)) {
        return false;
      }
    }
    return true;
  };

  const removedSet = new Set<string>();
  const removed: string[] = [];

  for (;;) {
    const candidates: { pattern: string; total: number; strictSubsumed: boolean }[] = [];
    for (const [pattern, matched] of matchedByFilter) {
      let redundant = true;
      for (const id of matched) {
        if ((lotCoverCount[id] ?? 0) <= 1) {
          redundant = false;
          break;
        }
      }
      if (!redundant) {
        continue;
      }
      let strictSubsumed = false;
      for (const [other, theirs] of matchedByFilter) {
        if (other !== pattern && isStrictSuperset(matched, theirs)) {
          strictSubsumed = true;
          break;
        }
      }
      candidates.push({ pattern, total: matched.size, strictSubsumed });
    }

    if (candidates.length === 0) {
      break;
    }

    candidates.sort(
      (a, b) =>
        Number(b.strictSubsumed) - Number(a.strictSubsumed) ||
        a.total - b.total ||
        b.pattern.length - a.pattern.length ||
        a.pattern.localeCompare(b.pattern),
    );

    const pick = candidates.at(0);
    if (!pick) {
      break;
    }

    const matched = matchedByFilter.get(pick.pattern);
    if (matched) {
      for (const id of matched) {
        lotCoverCount[id] = (lotCoverCount[id] ?? 0) - 1;
      }
    }
    matchedByFilter.delete(pick.pattern);
    removedSet.add(pick.pattern);
    removed.push(pick.pattern);
  }

  return {
    kept: patterns.filter(p => !removedSet.has(p)),
    removed,
  };
}
