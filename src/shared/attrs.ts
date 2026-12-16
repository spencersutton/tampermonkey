/**
 * Deterministic, code-only item attribute extractors.
 *
 * Parses normalized specifications (hose length, rug/item dimensions, battery platform, finish,
 * PSI, etc.) from auction lot titles and trailing `Key: Value.` specification blocks in lot
 * descriptions without database tables or rule editors.
 *
 * How extraction works:
 *
 * 1. Declarative {@link RULES} are evaluated in order against the lot title. Each rule may specify an
 *    optional guard regex (`when`) to scope extraction to relevant item types and reduce false
 *    positives.
 * 2. Derived attributes are inferred from extracted specs (e.g. any `Battery system` implies `Power
 *    source: Battery`; `Engine (cc)` implies `Power source: Gas`).
 * 3. Multi-dimensional sizes (`L × W` / `L × W × H`, plus rug sizes) are extracted separately via
 *    {@link extractSize}.
 * 4. Trailing `Key: Value.` specification blocks appended to lot descriptions are extracted via
 *    {@link extractDescriptionAttrs}.
 * 5. Attribute names and values are deduplicated case-insensitively while preserving first-seen
 *    display casing.
 *
 * Consumed by facet filtering (`src/app/logic/predicates.ts`, `src/app/logic/facets.ts`) and
 * active-filter chips (`src/app/logic/refinements.ts`), which identify selections using canonical
 * lowercase keys produced by {@link AttrKey}.
 */

/**
 * Extracted attributes for a single lot, keyed by display group name (e.g. `"Hose length"`,
 * `"Finish"`) to deduplicated display values (e.g. `["50 ft"]`, `["Matte Black", "Gold"]`).
 */
export type Attrs = Record<string, string[]>;

const NONE = '__none__';

/**
 * Canonical lowercase attribute selection keys (`"<name>:<value>"`), used in filter state, URL
 * params, and case-insensitive matching.
 */
export const AttrKey = {
  /** Sentinel value for the special "None" option matching lots without an attribute. */
  NONE,

  /**
   * Build the key for an attribute value.
   *
   * @example
   *   AttrKey.of('Hose length', '50 ft'); // => 'hose length:50 ft'
   */
  of: (name: string, value: string) => `${name.toLowerCase()}:${value.toLowerCase()}`,

  /** Build the key for lots missing the named attribute. */
  none: (name: string) => AttrKey.of(name, NONE),

  /** Whether a key represents the special "None" (missing attribute) option. */
  isNone: (key: string) => AttrKey.parse(key)?.value === NONE,

  /**
   * Split a key back into its lowercase attribute `name` and `value` on the first `:` delimiter.
   *
   * Returns `null` if the key has no `:` or if either side is empty.
   */
  parse(key: string): { name: string; value: string } | null {
    const i = key.indexOf(':');
    if (i <= 0 || i === key.length - 1) {
      return null;
    }
    return {
      name: key.slice(0, i).toLowerCase(),
      value: key.slice(i + 1).toLowerCase(),
    };
  },
};

/**
 * Comparator for sorting attribute facet values in natural order.
 *
 * Values with leading numbers or fractions are compared numerically first (e.g. `"1/4 in"` < `"1/2
 * in"`, `"25 ft"` < `"50 ft"` < `"100 ft"`). Ties and non-numeric values fall back to
 * case-insensitive, numeric-aware locale comparison.
 */
export function compareAttrValues(a: string, b: string): number {
  /**
   * Parse a leading fraction (e.g. `"1/4 in"` -> `0.25`) or integer/decimal (e.g. `"50 ft"` ->
   * `50`) for natural numeric ordering.
   *
   * Returns `null` when the string does not start with a number or has a zero denominator.
   */
  function numericPrefix(s: string): number | null {
    const frac = /^(\d+)\s*\/\s*(\d+)/.exec(s);
    if (frac) {
      const den = Number(frac[2]);
      return den ? Number(frac[1]) / den : null;
    }
    const num = /^(\d+(?:\.\d+)?|\.\d+)/.exec(s);
    return num ? Number(num[1]) : null;
  }

  const na = numericPrefix(a);
  const nb = numericPrefix(b);
  if (na != null && nb != null && na !== nb) {
    return na - nb;
  }
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

// ---------------------------------------------------------------------------
// Dimension / size extraction
// ---------------------------------------------------------------------------

/**
 * Append one or more trimmed, non-empty values to `out[name]`, matching existing attribute names
 * and values case-insensitively while preserving the first-seen casing.
 */
export function addAttr(out: Attrs, name: string, value: string | string[]) {
  const items = (Array.isArray(value) ? value : [value]).map(v => v.trim()).filter(Boolean);
  if (!items.length) {
    return;
  }
  name = name.trim();
  if (!name) {
    return;
  }
  const lower = name.toLowerCase();
  const key = Object.keys(out).find(k => k.toLowerCase() === lower) ?? name;
  const list = (out[key] ??= []);
  for (const v of items) {
    if (!list.some(x => x.toLowerCase() === v.toLowerCase())) {
      list.push(v);
    }
  }
}

// ---------------------------------------------------------------------------
// Trailing specification block extraction from descriptions
// ---------------------------------------------------------------------------

/** Minimum consecutive trailing `Key: Value.` fields required to treat a suffix as a spec block. */
const MIN_DESC_SPEC_FIELDS = 3;
const MAX_DESC_KEY_LEN = 65;
const MAX_DESC_VAL_LEN = 100;

/**
 * Split comma-separated attribute values (with or without a following space, e.g. `Indoor,Outdoor`)
 * outside parentheses, preserving numbers like `1,000`.
 */
function splitDescValues(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const tokens = /(?<!\d|\d,)\d{1,3}(?:,\d{3})+(?!\d|,\d)|[(),]/g;
  for (const { 0: ch, index } of raw.matchAll(tokens)) {
    if (ch === '(') {
      depth++;
    } else if (ch === ')' && depth > 0) {
      depth--;
    } else if (ch === ',' && depth === 0) {
      const part = raw.slice(start, index).trim();
      if (part) {
        parts.push(part);
      }
      start = index + 1;
    }
  }
  const tail = raw.slice(start).trim();
  if (tail) {
    parts.push(tail);
  }
  return parts;
}

/**
 * Extract trailing `Key: Value.` specification pairs from a product description.
 *
 * Retailer descriptions (e.g. Home Depot) frequently append a flattened specification list at the
 * end of the prose (`Application: Potable Water. Color Family: Orange. ...`). This scans backward
 * from the end of the description to collect the contiguous trailing run of valid fields, requiring
 * at least {@link MIN_DESC_SPEC_FIELDS} entries so isolated prose colons are ignored.
 */
export function extractDescriptionAttrs(description: Nullable<string>): Attrs {
  const out: Attrs = {};
  const text = description?.trim();
  if (!text) {
    return out;
  }

  /**
   * Matches a candidate `Key: ` field header at the start of the text or after a sentence/line
   * boundary. Periods inside keys are allowed inside parentheses (e.g. `(in.)`, `(lb.)`, `(sq.
   * ft.)`) or when not starting a new capitalized word (e.g. `No. of Pieces`), preventing
   * multi-sentence text from being misread as a single key.
   */
  const DESC_FIELD_HEADER_RE =
    /(?:^|[.!?]\s+|\r?\n\s*)((?:M(?:ax|in)\. +)?[A-Z0-9](?:[A-Za-z0-9 /&',#%+|°@–—-]|\.(?!\s+[A-Z])|\([^():\r\n]{1,30}\)){1,64}\??):\s+/g;

  const headers: { key: string; start: number; valStart: number }[] = [];
  for (const m of text.matchAll(DESC_FIELD_HEADER_RE)) {
    const key = m[1]!.trim();
    if (key.length <= MAX_DESC_KEY_LEN && /[A-Za-z]/.test(key)) {
      headers.push({ key, start: m.index, valStart: m.index + m[0].length });
    }
  }
  if (headers.length < MIN_DESC_SPEC_FIELDS) {
    return out;
  }

  // Walk backward from the last header to collect only the contiguous trailing spec block.
  const entries: [string, string[]][] = [];
  for (let i = headers.length - 1; i >= 0; i--) {
    const { key, valStart } = headers[i]!;
    const valEnd = i + 1 < headers.length ? headers[i + 1]!.start : text.length;
    const rawVal = text.slice(valStart, valEnd).trim().replace(/\.$/, '').trim();
    /**
     * Detects a prose sentence boundary or an unparsed `Key: Value` pair inside a candidate value
     * (excludes Title-Case abbreviations like `Mr.`/`St.` and single-letter dimension labels like
     * `12 in. H x 10 in. W`).
     */
    const PROSE_SENTENCE_BREAK_RE =
      /(?:\b[a-z]{2,}|[a-z]{3,}|[\d"')\]])\.\s+[A-Z][a-z]|\.\s+[A-Z][a-z]+\s+[a-z]|\.\s+[^:]+:\s+/;

    /** Keys that introduce prose notes or auction boilerplate rather than product attributes. */
    const IGNORED_DESC_KEY_RE =
      /^(?:note|notes|warning|caution|tip|important|attention|disclaimer|notice|lot number|quantity)$/i;

    if (
      !rawVal ||
      /[\r\n]/.test(rawVal) ||
      IGNORED_DESC_KEY_RE.test(key) ||
      PROSE_SENTENCE_BREAK_RE.test(rawVal)
    ) {
      break;
    }
    const values = splitDescValues(rawVal);
    if (!values.length || values.some(value => value.length > MAX_DESC_VAL_LEN)) {
      break;
    }
    entries.push([key, values]);
  }

  if (entries.length < MIN_DESC_SPEC_FIELDS) {
    return out;
  }
  for (const [key, values] of entries.toReversed()) {
    addAttr(out, key, values);
  }
  return out;
}

/**
 * Extract normalized item attributes from a lot title and any trailing specification block in its
 * description.
 *
 * Runs all declarative {@link RULES}, adds inferred `Power source` values when `Battery system` or
 * `Engine (cc)` is present, attaches a normalized `Size` attribute if {@link extractSize} matches,
 * and merges trailing `Key: Value.` fields from the description via {@link extractDescriptionAttrs}.
 */
export function extractAttrs(lot: Lot, description: Nullable<string> = lot.description): Attrs {
  const out: Attrs = {};

  for (const [name, values] of Object.entries(extractDescriptionAttrs(description))) {
    addAttr(out, name, values);
  }
  if (lot.manualAttrs) {
    for (const [name, values] of Object.entries(lot.manualAttrs)) {
      addAttr(out, name, values);
    }
  }
  return out;
}
