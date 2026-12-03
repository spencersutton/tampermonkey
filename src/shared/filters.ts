// Each filter is a case-insensitive regex tested against the lot title.
// Every pattern is implicitly whole-word: a match may not start or end inside
// a word. Unlike \b, this also holds next to punctuation, so `\(Gold\)` can
// match at the end of a title.
// Returns null for an invalid pattern.
const EDGE = '(?:(?<!\\w)|(?!\\w))';
export function compileFilter(pattern: string): RegExp | null {
  try {
    return new RegExp(`${EDGE}(?:${pattern})${EDGE}`, 'i');
  } catch {
    return null;
  }
}

interface CompiledFilter {
  word: string;
  re: RegExp | null; // tested against the title
}

/** Compile every non-blank filter word; invalid patterns keep `re: null` so the UI can flag them. */
export function buildRegexes(words: string[]): CompiledFilter[] {
  return words.filter(w => w.trim()).map(w => ({ word: w, re: compileFilter(w) }));
}

/** Whether a compiled filter matches a lot's title. */
export function filterMatches({ re }: CompiledFilter, title: string): boolean {
  return Boolean(re?.test(title));
}

/** Count how many titles match `pattern`, or null when `pattern` is not a valid regex. */
export function countFilterMatches(pattern: string, titles: Iterable<string>): number | null {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return 0;
  }
  const re = compileFilter(trimmed);
  if (!re) {
    return null;
  }
  let count = 0;
  for (const title of titles) {
    if (re.test(title)) {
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
 * Iteratively remove fully redundant and unmatched (0-match) filters while preserving exact
 * open-lot coverage. Invalid patterns are kept untouched.
 */
export function pruneRedundantFilters(patterns: string[], titles: string[]): PruneResult {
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
  const lotCoverCount = new Int32Array(titles.length);
  const unmatched: string[] = [];

  for (const f of valid) {
    const matched = new Set<number>();
    for (let i = 0; i < titles.length; i++) {
      if (filterMatches(f, titles[i] ?? '')) {
        matched.add(i);
        lotCoverCount[i] = (lotCoverCount[i] ?? 0) + 1;
      }
    }
    if (matched.size > 0) {
      matchedByFilter.set(f.word, matched);
    } else {
      unmatched.push(f.word);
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

  for (const pattern of unmatched.toSorted((a, b) => a.localeCompare(b))) {
    removedSet.add(pattern);
    removed.push(pattern);
  }

  return {
    kept: patterns.filter(p => !removedSet.has(p)),
    removed,
  };
}
