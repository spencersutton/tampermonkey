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
