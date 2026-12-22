import { KNOWN_ATTR_KEYS, matchKnownAttrSuffix } from './knownAttrs';
import { collator } from './sortKey';

/**
 * Deterministic, code-only item attribute extractors.
 *
 * Parses specification attributes from trailing `Key: Value` specification blocks in lot
 * descriptions (handling Home Depot period-delimited, Lowe's/Target/Sam's Club space-delimited,
 * JCPenney zero-space, pipe-delimited, semicolon-delimited, and newline-delimited blocks) and
 * merges them with any manually-assigned model attributes.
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

interface UnitSpec {
  dim: 'mass' | 'length' | 'volume' | 'power' | 'current' | 'time';
  factor: number;
}

const UNIT_SPECS: Record<string, UnitSpec> = {
  // mass (base: lb)
  mg: { dim: 'mass', factor: 1 / 453592.37 },
  milligram: { dim: 'mass', factor: 1 / 453592.37 },
  milligrams: { dim: 'mass', factor: 1 / 453592.37 },
  g: { dim: 'mass', factor: 1 / 453.59237 },
  gram: { dim: 'mass', factor: 1 / 453.59237 },
  grams: { dim: 'mass', factor: 1 / 453.59237 },
  kg: { dim: 'mass', factor: 1000 / 453.59237 },
  kilogram: { dim: 'mass', factor: 1000 / 453.59237 },
  kilograms: { dim: 'mass', factor: 1000 / 453.59237 },
  oz: { dim: 'mass', factor: 1 / 16 },
  ounce: { dim: 'mass', factor: 1 / 16 },
  ounces: { dim: 'mass', factor: 1 / 16 },
  lb: { dim: 'mass', factor: 1 },
  lbs: { dim: 'mass', factor: 1 },
  pound: { dim: 'mass', factor: 1 },
  pounds: { dim: 'mass', factor: 1 },
  ton: { dim: 'mass', factor: 2000 },
  tons: { dim: 'mass', factor: 2000 },
  // length (base: in)
  mm: { dim: 'length', factor: 1 / 25.4 },
  millimeter: { dim: 'length', factor: 1 / 25.4 },
  millimeters: { dim: 'length', factor: 1 / 25.4 },
  cm: { dim: 'length', factor: 1 / 2.54 },
  centimeter: { dim: 'length', factor: 1 / 2.54 },
  centimeters: { dim: 'length', factor: 1 / 2.54 },
  m: { dim: 'length', factor: 100 / 2.54 },
  meter: { dim: 'length', factor: 100 / 2.54 },
  meters: { dim: 'length', factor: 100 / 2.54 },
  in: { dim: 'length', factor: 1 },
  inch: { dim: 'length', factor: 1 },
  inches: { dim: 'length', factor: 1 },
  '"': { dim: 'length', factor: 1 },
  ft: { dim: 'length', factor: 12 },
  foot: { dim: 'length', factor: 12 },
  feet: { dim: 'length', factor: 12 },
  "'": { dim: 'length', factor: 12 },
  yd: { dim: 'length', factor: 36 },
  yds: { dim: 'length', factor: 36 },
  yard: { dim: 'length', factor: 36 },
  yards: { dim: 'length', factor: 36 },
  // volume (base: gal)
  ml: { dim: 'volume', factor: 1 / 3785.411784 },
  milliliter: { dim: 'volume', factor: 1 / 3785.411784 },
  milliliters: { dim: 'volume', factor: 1 / 3785.411784 },
  l: { dim: 'volume', factor: 1 / 3.785411784 },
  liter: { dim: 'volume', factor: 1 / 3.785411784 },
  liters: { dim: 'volume', factor: 1 / 3.785411784 },
  litre: { dim: 'volume', factor: 1 / 3.785411784 },
  litres: { dim: 'volume', factor: 1 / 3.785411784 },
  'fl oz': { dim: 'volume', factor: 1 / 128 },
  'fluid ounce': { dim: 'volume', factor: 1 / 128 },
  'fluid ounces': { dim: 'volume', factor: 1 / 128 },
  cup: { dim: 'volume', factor: 1 / 16 },
  cups: { dim: 'volume', factor: 1 / 16 },
  pt: { dim: 'volume', factor: 1 / 8 },
  pint: { dim: 'volume', factor: 1 / 8 },
  pints: { dim: 'volume', factor: 1 / 8 },
  qt: { dim: 'volume', factor: 1 / 4 },
  quart: { dim: 'volume', factor: 1 / 4 },
  quarts: { dim: 'volume', factor: 1 / 4 },
  gal: { dim: 'volume', factor: 1 },
  gallon: { dim: 'volume', factor: 1 },
  gallons: { dim: 'volume', factor: 1 },
  // power (base: w)
  w: { dim: 'power', factor: 1 },
  watt: { dim: 'power', factor: 1 },
  watts: { dim: 'power', factor: 1 },
  kw: { dim: 'power', factor: 1000 },
  kilowatt: { dim: 'power', factor: 1000 },
  kilowatts: { dim: 'power', factor: 1000 },
  // current (base: a)
  ma: { dim: 'current', factor: 0.001 },
  milliamp: { dim: 'current', factor: 0.001 },
  milliamps: { dim: 'current', factor: 0.001 },
  a: { dim: 'current', factor: 1 },
  amp: { dim: 'current', factor: 1 },
  amps: { dim: 'current', factor: 1 },
  // time (base: min)
  s: { dim: 'time', factor: 1 / 60 },
  sec: { dim: 'time', factor: 1 / 60 },
  secs: { dim: 'time', factor: 1 / 60 },
  second: { dim: 'time', factor: 1 / 60 },
  seconds: { dim: 'time', factor: 1 / 60 },
  min: { dim: 'time', factor: 1 },
  mins: { dim: 'time', factor: 1 },
  minute: { dim: 'time', factor: 1 },
  minutes: { dim: 'time', factor: 1 },
  hr: { dim: 'time', factor: 60 },
  hrs: { dim: 'time', factor: 60 },
  hour: { dim: 'time', factor: 60 },
  hours: { dim: 'time', factor: 60 },
};

function parseLeadingUnit(rest: string): UnitSpec | null {
  const quote = /^[\s-]*("|')/.exec(rest);
  if (quote) {
    return UNIT_SPECS[quote[1]!] ?? null;
  }
  const m = /^[\s-]*(fl\.?\s+oz\.?|fluid\s+ounces?|[a-z]+\.?)(?![a-z/])/i.exec(rest);
  if (!m) {
    return null;
  }
  const token = m[1]!.toLowerCase().replaceAll('.', '').replace(/\s+/g, ' ').trim();
  return UNIT_SPECS[token] ?? null;
}

function parseGroupUnit(groupLabel?: string): UnitSpec | null {
  if (!groupLabel) {
    return null;
  }
  const m = /\(\s*([^)]+?)\s*\)\s*$/.exec(groupLabel);
  if (!m) {
    return null;
  }
  const token = m[1]!.toLowerCase().replaceAll('.', '').replace(/\s+/g, ' ').trim();
  return UNIT_SPECS[token] ?? null;
}

interface AttrQuantity {
  value: number;
  unit: UnitSpec | null;
}

function parseAttrQuantity(s: string, defaultUnit: UnitSpec | null = null): AttrQuantity | null {
  const trimmed = s.trimStart();
  const mixed = /^([+-]?\d+)\s*[-\s]\s*(\d+)\s*\/\s*(\d+)(?=$|[^\d/])/.exec(trimmed);
  if (mixed) {
    const den = Number(mixed[3]);
    if (!den) {
      return null;
    }
    const whole = Number(mixed[1]);
    const frac = Number(mixed[2]) / den;
    const value = mixed[1]!.startsWith('-') ? whole - frac : whole + frac;
    const rest = trimmed.slice(mixed[0].length);
    return { value, unit: parseLeadingUnit(rest) ?? defaultUnit };
  }
  const frac = /^([+-]?\d+)\s*\/\s*(\d+)(?=$|[^\d/])/.exec(trimmed);
  if (frac) {
    const den = Number(frac[2]);
    if (!den) {
      return null;
    }
    const rest = trimmed.slice(frac[0].length);
    return { value: Number(frac[1]) / den, unit: parseLeadingUnit(rest) ?? defaultUnit };
  }
  const commaNum = /^([+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?)(?=$|[^\d,])/.exec(trimmed);
  if (commaNum) {
    const rest = trimmed.slice(commaNum[0].length);
    return {
      value: Number(commaNum[1]!.replaceAll(',', '')),
      unit: parseLeadingUnit(rest) ?? defaultUnit,
    };
  }
  const num = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))/.exec(trimmed);
  if (num) {
    const rest = trimmed.slice(num[0].length);
    return { value: Number(num[1]), unit: parseLeadingUnit(rest) ?? defaultUnit };
  }
  return null;
}

/**
 * Build a transitive comparator for a group of attribute facet labels.
 *
 * Parses leading numbers (integers, decimals, leading-dot decimals, thousands-grouped numbers,
 * negative numbers, simple and mixed fractions) and converts compatible units to a common base when
 * every numeric value in the group shares one physical dimension (falling back to the unit in
 * `groupLabel`, e.g. `(ft.)`, for bare numbers).
 */
export function attrValueComparator(
  labels: readonly string[],
  groupLabel?: string,
): (a: string, b: string) => number {
  const defaultUnit = parseGroupUnit(groupLabel);
  const parsed = new Map<string, AttrQuantity | null>();
  let sharedDim: UnitSpec['dim'] | null = null;
  let allSameDim = true;
  for (const label of labels) {
    if (parsed.has(label)) {
      continue;
    }
    const q = parseAttrQuantity(label, defaultUnit);
    parsed.set(label, q);
    if (q) {
      if (!q.unit) {
        allSameDim = false;
      } else if (sharedDim == null) {
        sharedDim = q.unit.dim;
      } else if (q.unit.dim !== sharedDim) {
        allSameDim = false;
      }
    }
  }
  const useUnits = allSameDim && sharedDim != null;
  const keyOf = (s: string): number | null => {
    const q = parsed.has(s) ? (parsed.get(s) ?? null) : parseAttrQuantity(s, defaultUnit);
    if (!q) {
      return null;
    }
    return useUnits && q.unit ? q.value * q.unit.factor : q.value;
  };
  return (a: string, b: string) => {
    const na = keyOf(a);
    const nb = keyOf(b);
    if (na != null && nb != null && na !== nb) {
      return na - nb;
    }
    return collator.compare(a, b);
  };
}

/**
 * Comparator for sorting attribute facet values in natural order.
 *
 * Values with leading numbers, fractions, or compatible units are compared numerically first (e.g.
 * `"1/4 in"` < `"1/2 in"`, `"1 lb"` < `"2 lb"` < `"10 lb"`, `"20 oz"` < `"2 lb"`). Ties and
 * non-numeric values fall back to case-insensitive, numeric-aware locale comparison.
 */
export function compareAttrValues(a: string, b: string): number {
  const pa = parseAttrQuantity(a);
  const pb = parseAttrQuantity(b);
  if (pa && pb) {
    const va =
      pa.unit && pb.unit && pa.unit.dim === pb.unit.dim ? pa.value * pa.unit.factor : pa.value;
    const vb =
      pa.unit && pb.unit && pa.unit.dim === pb.unit.dim ? pb.value * pb.unit.factor : pb.value;
    if (va !== vb) {
      return va - vb;
    }
  }
  return collator.compare(a, b);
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

/** Minimum consecutive trailing `Key: Value` fields required to treat a suffix as a spec block. */
const MIN_DESC_SPEC_FIELDS = 3;
const MAX_DESC_KEY_LEN = 65;
const MAX_DESC_VAL_LEN = 100;

/**
 * Technical acronyms that legitimately appear as all-uppercase keys inside mixed-case spec blocks.
 * All other all-uppercase headings (e.g. `POP & LOCK TM:`, `EASY TO CLEAN:`) are marketing bullets
 * and are rejected.
 */
const ALLOWED_UPPERCASE_KEYS = new Set([
  'CFM',
  'UNSPSC',
  'DWV',
  '3D',
  'AC/DC',
  'AC\\DC',
  'SKU',
  'UPC',
  'RPM',
  'GPM',
  'GPH',
  'PSI',
  'BTU',
  'HP',
  'THD',
  'SPM',
  'MPH',
  'PAR/PPF',
]);

/** Keys that introduce prose notes, disclaimers, or boilerplate rather than product attributes. */
const IGNORED_DESC_KEY_RE =
  /^(?:note|notes|please note|important note|compatibility note|warning|warnings|caution|tip|pro tip|important|attention|disclaimer|notice|lot number|california residents|highlights|what you get|about the product|product information|size guide|care guide|method \d+)$/i;

/** Wrapper headers that announce the start of a specification block without being attributes. */
const SECTION_HEADER_RE =
  /^(?:\*{0,2}(?:specifications|specs|product specifications|technical specifications|projector specifications|item specifications)\*{0,2})$/i;

/** Marketing pitch headings to reject when not in {@link KNOWN_ATTR_KEYS}. */
const MARKETING_KEY_RE =
  /^(?:easy to |perfect for |ideal for |built to |made for |designed for |great for |why |how |what |enjoy |upgrade |elevate |versatile |convenient |portable and |durable |lightweight |spacious |compact |quick set|simple to |all[- ]in[- ]one |fun for |safe and |frustration free|premium )/i;

/** Strong promotional ad-copy phrases that never appear in real specification values. */
const STRONG_PROMO_PROSE_RE =
  /\b(?:enjoy|crafted from|made from|makes it|perfect for|ideal for|great for|helps you|keeps your|stay cool|upgrade your|elevate your|gentle on your|convenient to)\b/i;

/** First/second-person or promotional prose markers used to reject unknown marketing bullet values. */
const MARKETING_PROSE_RE =
  /\b(?:you|your|our|we|enjoy|designed to|built to|crafted from|made from|makes it|perfect for|ideal for|great for|helps you|keeps your|stay cool|delivers|ensures|provides|allows you|upgrade your|elevate your)\b/i;

/**
 * Detects a prose sentence boundary or an unparsed `Key: Value` pair inside a candidate value
 * (excludes Title-Case abbreviations like `Mr.`/`St.`, single-letter dimension labels like `12 in.
 * H x 10 in. W`, and common faucet/fixture unit phrases like `4 in. Faucet Hole Spacing`).
 */
const PROSE_SENTENCE_BREAK_RE =
  /(?:\b[a-z]{2,}|[a-z]{3,}|[\d"')\]])\.\s+[A-Z][a-z]|\.\s+[A-Z][a-z]+\s+[a-z]|\.\s+[^:]+:\s+/;

/** Unit phrases that contain a period followed by a capitalized noun without being sentence breaks. */
const SAFE_UNIT_PHRASE_RE =
  /\b\d+(?:\.\d+)?\s+in\.\s+(?:Faucet Hole Spacing|Centerset|Widespread|Centers|On Center)\b/gi;

/** Key-prefix abbreviations whose period is part of the key rather than a sentence boundary. */
const KEY_ABBREV_BEFORE_DOT_RE =
  /(?:^|[\s(])(?:Max|Min|Avg|Approx|Freq|Dia|Est|Std|U\.S|Sq|Cu|Mr|Mrs|Ms|Dr|St)$/i;

/** Words that may appear lowercase inside a Title-Case attribute key. */
const KEY_CONNECTOR_WORDS = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'in',
  'is',
  'no',
  'not',
  'of',
  'on',
  'or',
  'per',
  'the',
  'to',
  'up',
  'vs',
  'with',
  'without',
  '&',
  '/',
]);

/** Productive retailer key patterns used when a space-delimited key is not in KNOWN_ATTR_KEYS. */
const PRODUCTIVE_KEY_PATTERNS: RegExp[] = [
  /(?:^|\s)(For Use (?:in|on|with) [A-Z][A-Za-z0-9 /&()-]{1,40})$/,
  /(?:^|\s)(Works with [A-Z][A-Za-z0-9 /&()-]{1,40})$/,
  /(?:^|\s)((?:Number|#)\s+of\s+[A-Z][A-Za-z0-9 /&()-]{1,40})$/,
  /(?:^|\s)(Compatible with [A-Z][A-Za-z0-9 /&()-]{1,40})$/,
  /(?:^|\s)(Fits [A-Z0-9][A-Za-z0-9 /&()-]{1,35})$/,
  /(?:^|\s)(Filters [A-Z0-9][A-Za-z0-9 /&(),-]{1,35})$/,
  /(?:^|\s)(Supports [A-Z0-9][A-Za-z0-9 /&()-]{1,35})$/,
  /(?:^|\s)((?:\d+-Hole|[A-Z][A-Za-z0-9'/-]+)(?:\s+(?:[A-Z][A-Za-z0-9'/-]+|of|with|in|on|for|and|or|to|by|per|at|from|the|&|\/)){0,5}\s*\((?:Inches|in\.?|ft\.?|Feet|lbs?\.?|lb\.?|Pounds|oz\.?|Ounces|mm|cm|Sq\.?\s*Feet|Sq\.?\s*ft\.?|Cu\.?\s*Feet|Cu\.?\s*ft\.?|CFM|GPM|PSI|Sones|Quarts|Gallons|Liters|Watts|W|V|Volts|Amps|A|K|Lumens|Hours|Minutes|Seconds|Days|Months|Years|Degrees|F|C|Overall|Volume|Model #|hh:mm|In Box|s)\))$/,
];

/** Unambiguous simple value prefixes at the start of a space-delimited gap. */
const SIMPLE_VALUE_PREFIX_RE =
  /^(Yes|No|N\/A|None|True|False|Included|Not Included|Required|Not Required|Optional|New|Imported|Indoor|Outdoor|Indoor\/Outdoor|Commercial\/Residential|\d+(?:[.,/]\d+)*(?:-\d+\/\d+)?(?:-(?:in|ft|oz|lb|lbs|gal|qt|mm|cm|m|pk))?(?:\s*(?:in\.?|ft\.?|lbs?\.?|oz\.?|watts?|volts?|amps?|W|V|A|Hz|K|mm|cm|m|%|degrees?|hours?|hrs?\.?|min\.?|pounds?|pound|inches?(?:\s*\([DHWL]\))?|feet|ounces?|quarts?|gallons?|cubic-ft|cubic feet|fl\.?\s*oz\.?(?:\s*\(US\))?|Qt\.?|sq\.?\s*ft\.?|cu\.?\s*ft\.?|gal\.?|GPM|PSI|CFM|RPM|BTU|ANSI Lumens|Lumens|Years and Up|Years|Months|Days))?)\s+(.+)$/i;

const KEY_CHARS_RE = /^[A-Za-z0-9 /&',#%+|°@–—_\\.()?:;-]+$/;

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

function hasBalancedParens(s: string): boolean {
  let depth = 0;
  for (const ch of s) {
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth < 0) {
        return false;
      }
    }
  }
  return depth === 0;
}

function isInsideShortParens(text: string, pos: number): boolean {
  let hasOpen = false;
  const minLeft = Math.max(0, pos - 45);
  for (let i = pos - 1; i >= minLeft; i--) {
    const ch = text[i];
    if (ch === ')') {
      return false;
    }
    if (ch === '(') {
      hasOpen = true;
      break;
    }
  }
  if (!hasOpen) {
    return false;
  }
  const maxRight = Math.min(text.length, pos + 45);
  for (let i = pos + 1; i < maxRight; i++) {
    const ch = text[i];
    if (ch === '(') {
      return false;
    }
    if (ch === ')') {
      return true;
    }
  }
  return false;
}

interface ColonPos {
  colonIdx: number;
  valStart: number;
}

function findColons(text: string): ColonPos[] {
  const out: ColonPos[] = [];
  for (const m of text.matchAll(/:\s+/g)) {
    const colonIdx = m.index;
    const valStart = colonIdx + m[0].length;
    if (isInsideShortParens(text, colonIdx)) {
      continue;
    }
    // Keep Lowe's `CA Residents: Prop 65 Warning(s): Yes` intact as a single key.
    if (
      colonIdx >= 12 &&
      text.slice(colonIdx - 12, colonIdx).toLowerCase() === 'ca residents' &&
      /^Prop 65 Warning\(s\):\s+/i.test(text.slice(valStart))
    ) {
      continue;
    }
    out.push({ colonIdx, valStart });
  }
  return out;
}

function isKnownKey(key: string): boolean {
  return KNOWN_ATTR_KEYS.has(key.toLowerCase()) || ALLOWED_UPPERCASE_KEYS.has(key);
}

function isValidKey(key: string, allowLowercase = false): boolean {
  if (key.length < 2 || key.length > MAX_DESC_KEY_LEN) {
    return false;
  }
  if (!/[A-Za-z]/.test(key) || /[\r\n]/.test(key)) {
    return false;
  }
  if (!allowLowercase && !/^[A-Z0-9#]/.test(key)) {
    return false;
  }
  if (allowLowercase && !/^[A-Za-z0-9#]/.test(key)) {
    return false;
  }
  // Ignore all-uppercase headings except a small allowlist of technical spec acronyms.
  if (!/[a-z]/.test(key) && !ALLOWED_UPPERCASE_KEYS.has(key)) {
    return false;
  }
  if (IGNORED_DESC_KEY_RE.test(key) || SECTION_HEADER_RE.test(key)) {
    return false;
  }
  if (!KEY_CHARS_RE.test(key) || !hasBalancedParens(key)) {
    return false;
  }
  // Reject colons inside keys except `(hh:mm)` and `CA Residents: Prop 65 Warning(s)`.
  const withoutAllowedColons = key.replace(/^CA Residents:\s+/i, '').replace(/\(hh:mm\)/gi, '');
  if (withoutAllowedColons.includes(':') || withoutAllowedColons.includes(';')) {
    return false;
  }
  // Reject sentence breaks or stray periods inside keys outside parens and prefix abbreviations.
  const withoutParens = withoutAllowedColons.replace(/\([^()]*\)/g, '');
  for (const m of withoutParens.matchAll(/\.\s+[A-Z]/g)) {
    const before = withoutParens.slice(0, m.index);
    if (!KEY_ABBREV_BEFORE_DOT_RE.test(before)) {
      return false;
    }
  }
  // Reject unspaced `.Upper` splices (e.g. `Use As Directed.Formulation`).
  if (/[a-z]\.[A-Z]/.test(withoutParens)) {
    return false;
  }
  if (!isKnownKey(key) && MARKETING_KEY_RE.test(key)) {
    return false;
  }
  return true;
}

function isTitleCaseKey(key: string): boolean {
  const words = key.split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 8) {
    return false;
  }
  let capCount = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (/^[A-Z0-9#(]/.test(w)) {
      capCount++;
    } else if (i === 0 || !KEY_CONNECTOR_WORDS.has(w.toLowerCase())) {
      return false;
    }
  }
  return capCount > 0;
}

function isValidValue(rawVal: string, key: string): string[] | null {
  if (!rawVal || /[\r\n]/.test(rawVal)) {
    return null;
  }
  const normalizedForBreakCheck = rawVal.replace(SAFE_UNIT_PHRASE_RE, '4 in Faucet');
  if (PROSE_SENTENCE_BREAK_RE.test(normalizedForBreakCheck)) {
    return null;
  }
  const values = splitDescValues(rawVal);
  if (!values.length || values.some(value => value.length > MAX_DESC_VAL_LEN)) {
    return null;
  }
  if (rawVal.length > 55 && !isKnownKey(key) && MARKETING_PROSE_RE.test(rawVal)) {
    return null;
  }
  if (rawVal.length > 60 && values.length === 1 && STRONG_PROMO_PROSE_RE.test(rawVal)) {
    return null;
  }
  return values;
}

function matchAllowedAcronymSuffix(seg: string, allowZeroSpace: boolean): number | null {
  for (const acronym of ALLOWED_UPPERCASE_KEYS) {
    if (!seg.endsWith(acronym)) {
      continue;
    }
    const pos = seg.length - acronym.length;
    if (pos === 0) {
      return 0;
    }
    const prev = seg[pos - 1]!;
    if (/[\s.;|\n\r]/.test(prev)) {
      return pos;
    }
    if (allowZeroSpace && /[a-z0-9)"'°%]/.test(prev)) {
      return pos;
    }
  }
  return null;
}

interface GapSplit {
  val: string;
  key: string;
  /** True when the text before `key` had non-spec prose or a section header, so stop walking back. */
  stopBefore: boolean;
  /** True when delimited by `;` (enables lowercase keys and trailing `;` cleanup). */
  semicolon: boolean;
  /** True when split on an explicit punctuation/newline delimiter (e.g. `. `, `\n`, `|`, `;`). */
  explicitDelimiter: boolean;
  /** True when the block started immediately after a `Specifications:` / `Specs:` header. */
  hadSectionHeader?: boolean;
}

function trimValue(raw: string): string {
  return raw.trim().replace(/\.+$/, '').trim();
}

/**
 * Strip a leading section marker like `Specifications` or `**Specifications**` from a candidate
 * key, returning the cleaned key and whether a section boundary was crossed.
 */
function stripLeadingSectionHeader(candidate: string): { key: string; hadHeader: boolean } {
  const m =
    /^(?:.*\s)?\*{0,2}(?:Specifications|Specs|Product Specifications|Technical Specifications|Projector Specifications|Item Specifications|Product Dimensions|Product Size)\*{0,2}\s+(.+)$/i.exec(
      candidate,
    );
  if (m && isValidKey(m[1]!.trim())) {
    return { key: m[1]!.trim(), hadHeader: true };
  }
  return { key: candidate, hadHeader: false };
}

/**
 * If a period-delimited candidate key is actually prose glued onto the front of a known key (e.g.
 * `Enjoyed by cats everywhere Individual Container Size (oz.)`), split off just the known key and
 * signal that the backward scan should stop before it.
 */
function trimProseBeforeKnownKey(candidate: string): { key: string; trimmed: boolean } {
  if (isKnownKey(candidate)) {
    return { key: candidate, trimmed: false };
  }
  const match = matchKnownAttrSuffix(candidate, false);
  if (!match || match.start === 0) {
    return { key: candidate, trimmed: false };
  }
  const prefix = candidate.slice(0, match.start).trim();
  const suffix = candidate.slice(match.start).trim();
  const prefixWords = prefix.split(/\s+/).filter(Boolean);
  const lastPrefixWord = prefixWords[prefixWords.length - 1] ?? '';
  // Only treat prefix as leading prose when it has enough lowercase words to clearly be prose
  // (e.g. `taste and texture that cats love`), not a short spec modifier like `Actual inside`.
  const lowerWords = prefixWords.filter(w => /^[a-z]/.test(w)).length;
  if (
    prefixWords.length >= 3 &&
    lowerWords >= 2 &&
    /^[a-z]/.test(lastPrefixWord) &&
    !KEY_CONNECTOR_WORDS.has(lastPrefixWord.toLowerCase())
  ) {
    return { key: suffix, trimmed: true };
  }
  return { key: candidate, trimmed: false };
}

/** Split the segment `seg` between two colons (or before the first colon) into `(prevVal, nextKey)`. */
function splitGap(seg: string, allowZeroSpace: boolean, isLeading: boolean): GapSplit | null {
  const trimmedSeg = seg.trim();
  if (!trimmedSeg) {
    return null;
  }

  // 1. Explicit newline delimiter
  const nlIdx = seg.lastIndexOf('\n');
  if (nlIdx >= 0) {
    const rawKey = seg.slice(nlIdx + 1).trim();
    const { key, hadHeader } = stripLeadingSectionHeader(rawKey);
    if (isValidKey(key)) {
      return {
        val: trimValue(seg.slice(0, nlIdx)),
        key,
        stopBefore: hadHeader,
        semicolon: false,
        explicitDelimiter: true,
        hadSectionHeader: hadHeader,
      };
    }
  }

  // 2. Explicit sentence delimiter (`. `, `.. `, `! `, `? `) outside parentheses and key prefixes
  const dotMatches: { start: number; end: number }[] = [];
  for (const m of seg.matchAll(/[.!?]+\s+/g)) {
    if (isInsideShortParens(seg, m.index)) {
      continue;
    }
    const before = seg.slice(0, m.index);
    if (m[0].startsWith('.') && KEY_ABBREV_BEFORE_DOT_RE.test(before)) {
      continue;
    }
    dotMatches.push({ start: m.index, end: m.index + m[0].length });
  }
  for (let d = dotMatches.length - 1; d >= 0; d--) {
    const { start, end } = dotMatches[d]!;
    const rawKey = seg.slice(end).trim();
    const val = trimValue(seg.slice(0, start));
    const { key: afterHeader, hadHeader } = stripLeadingSectionHeader(rawKey);
    // Only try stripping prose glued onto the front of a known key when `afterHeader` isn't
    // already a valid concise key or when the preceding text isn't a valid spec value (start of
    // block after prose without a period right before the first key).
    const prevIsProse = !val || val.length > 55 || PROSE_SENTENCE_BREAK_RE.test(val);
    const { key, trimmed } =
      !isValidKey(afterHeader) || prevIsProse
        ? trimProseBeforeKnownKey(afterHeader)
        : { key: afterHeader, trimmed: false };
    if (isValidKey(key)) {
      return {
        val,
        key,
        stopBefore: hadHeader || trimmed,
        semicolon: false,
        explicitDelimiter: true,
        hadSectionHeader: hadHeader,
      };
    }
  }

  // 3. Explicit pipe delimiter (` | `)
  const pipeIdx = seg.lastIndexOf('|');
  if (pipeIdx > 0 && !isInsideShortParens(seg, pipeIdx)) {
    const beforePipe = seg.slice(0, pipeIdx);
    const rawKey = seg.slice(pipeIdx + 1).trim();
    if (/\s$/.test(beforePipe) && isValidKey(rawKey)) {
      return {
        val: trimValue(beforePipe),
        key: rawKey,
        stopBefore: false,
        semicolon: false,
        explicitDelimiter: true,
      };
    }
  }

  // 4. Explicit semicolon delimiter (`; `) — allows lowercase keys in `Specs:` blocks
  const semiIdx = seg.lastIndexOf(';');
  if (semiIdx > 0 && !isInsideShortParens(seg, semiIdx)) {
    const rawKey = seg.slice(semiIdx + 1).trim();
    if (isValidKey(rawKey, true)) {
      return {
        val: trimValue(seg.slice(0, semiIdx)),
        key: rawKey,
        stopBefore: false,
        semicolon: true,
        explicitDelimiter: true,
      };
    }
  }

  // 4a. Dash delimiter (` - `) used by some Lowe's descriptions (only when right side is a known key)
  const dashIdx = seg.lastIndexOf(' - ');
  if (dashIdx > 0 && !isInsideShortParens(seg, dashIdx)) {
    const rawKey = seg.slice(dashIdx + 3).trim();
    if (isKnownKey(rawKey) && isValidKey(rawKey)) {
      return {
        val: trimValue(seg.slice(0, dashIdx)),
        key: rawKey,
        stopBefore: false,
        semicolon: false,
        explicitDelimiter: true,
      };
    }
  }

  // 4b. When at the very start of the description, if the entire segment is already a clean key
  // (e.g. `Wire Gauge: 16. Color: Black. Pack Size: 1.`), use it whole before suffix-splitting.
  if (isLeading) {
    const { key: afterHeader, hadHeader } = stripLeadingSectionHeader(trimmedSeg);
    const { key, trimmed } = trimProseBeforeKnownKey(afterHeader);
    if (isValidKey(key) && (hadHeader || trimmed || isKnownKey(key) || isTitleCaseKey(key))) {
      return {
        val: '',
        key,
        stopBefore: true,
        semicolon: false,
        explicitDelimiter: false,
        hadSectionHeader: hadHeader,
      };
    }
  }

  // 5. Known attribute key or allowed uppercase acronym suffix (handles space & zero-space blocks)
  const knownMatch = matchKnownAttrSuffix(seg, allowZeroSpace);
  const acronymPos = matchAllowedAcronymSuffix(seg, allowZeroSpace);
  let bestStart: number | null = null;
  if (knownMatch && acronymPos !== null) {
    bestStart = Math.min(knownMatch.start, acronymPos);
  } else if (knownMatch) {
    bestStart = knownMatch.start;
  } else if (acronymPos !== null) {
    bestStart = acronymPos;
  }
  if (bestStart !== null && (bestStart > 0 || isLeading)) {
    const key = seg.slice(bestStart).trim();
    if (isValidKey(key)) {
      const before = seg.slice(0, bestStart);
      const val = trimValue(before);
      const hadHeader =
        SECTION_HEADER_RE.test(val) || /\b(?:Specifications|Specs)\*{0,2}$/i.test(val);
      return {
        val,
        key,
        stopBefore: hadHeader,
        semicolon: false,
        explicitDelimiter: false,
        hadSectionHeader: hadHeader,
      };
    }
  }

  // 6. Productive retailer key patterns (e.g. `For Use with ...`, `Works with ...`, `... (Inches)`)
  for (const pat of PRODUCTIVE_KEY_PATTERNS) {
    const m = pat.exec(seg);
    if (m) {
      const key = m[1]!.trim();
      const start = seg.length - key.length;
      if ((start > 0 || isLeading) && isValidKey(key)) {
        const val = trimValue(seg.slice(0, start));
        const hadHeader = SECTION_HEADER_RE.test(val);
        return {
          val,
          key,
          stopBefore: hadHeader,
          semicolon: false,
          explicitDelimiter: false,
          hadSectionHeader: hadHeader,
        };
      }
    }
  }

  // 7. Leading segment itself (when starting at the beginning of the description or after a section header)
  if (isLeading) {
    const { key, hadHeader } = stripLeadingSectionHeader(trimmedSeg);
    if (isValidKey(key)) {
      return {
        val: '',
        key,
        stopBefore: true,
        semicolon: false,
        explicitDelimiter: false,
        hadSectionHeader: hadHeader,
      };
    }
  }

  // 8. Structural fallback: unambiguous simple value prefix + Title-Case key
  if (!isLeading) {
    const simple = SIMPLE_VALUE_PREFIX_RE.exec(trimmedSeg);
    if (simple) {
      const val = trimValue(simple[1]!);
      const key = simple[2]!.trim();
      if (isValidKey(key) && isTitleCaseKey(key)) {
        return { val, key, stopBefore: false, semicolon: false, explicitDelimiter: false };
      }
    }
  }

  // 9. Structural fallback: lowercase sentence-case value followed by Title-Case key
  const words = trimmedSeg.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    let keyStart = words.length;
    for (let w = words.length - 1; w >= 1; w--) {
      const word = words[w]!;
      if (/^[A-Z0-9#(]/.test(word)) {
        keyStart = w;
      } else if (KEY_CONNECTOR_WORDS.has(word.toLowerCase()) && w < words.length - 1) {
        keyStart = w;
      } else {
        break;
      }
    }
    // Trim any leading connector word from the candidate key
    while (keyStart < words.length && KEY_CONNECTOR_WORDS.has(words[keyStart]!.toLowerCase())) {
      keyStart++;
    }
    if (keyStart > 0 && keyStart < words.length) {
      const prevWord = words[keyStart - 1]!;
      // Only fire this fallback when the preceding word is actually lowercase (clear case boundary)
      if (/^[a-z]/.test(prevWord)) {
        const key = words.slice(keyStart).join(' ');
        const val = trimValue(words.slice(0, keyStart).join(' '));
        if (isValidKey(key) && isTitleCaseKey(key) && (val || isLeading)) {
          return { val, key, stopBefore: isLeading, semicolon: false, explicitDelimiter: false };
        }
      }
    }
  }

  // 10. Zero-space CamelCase / punctuation splice fallback (e.g. JCPenney)
  if (allowZeroSpace) {
    const splice = /[a-z0-9)"'°%.]([A-Z#][A-Za-z0-9 /&()-]{1,45})$/.exec(trimmedSeg);
    if (splice) {
      const key = splice[1]!.trim();
      const start = trimmedSeg.length - key.length;
      if (start > 0 && isValidKey(key) && isTitleCaseKey(key)) {
        return {
          val: trimValue(trimmedSeg.slice(0, start)),
          key,
          stopBefore: false,
          semicolon: false,
          explicitDelimiter: false,
        };
      }
    }
  }

  return null;
}

/**
 * Extract trailing `Key: Value` specification pairs from a product description.
 *
 * Handles period-delimited (Home Depot), space-delimited (Lowe's, Target, Sam's Club, Costco),
 * zero-space concatenated (JCPenney), pipe-delimited, semicolon-delimited, and newline-delimited
 * specification blocks. Walks backward from the end of the description to collect only the
 * contiguous trailing spec block, rejecting all-uppercase marketing headings and prose bullets.
 */
export function extractDescriptionAttrs(description: Nullable<string>): Attrs {
  const out: Attrs = {};
  const text = description?.trim();
  if (!text) {
    return out;
  }

  const colons = findColons(text);
  if (colons.length < 2) {
    return out;
  }

  // Detect zero-space concatenation (e.g. JCPenney `...ImportedBase Material: ...Care: ...`)
  let zeroSpaceHits = 0;
  for (let i = 1; i < colons.length; i++) {
    const seg = text.slice(colons[i - 1]!.valStart, colons[i]!.colonIdx);
    if (/[a-z0-9)"'.][A-Z#]/.test(seg) && !/\.\s+/.test(seg)) {
      zeroSpaceHits++;
    }
  }
  const allowZeroSpace = zeroSpaceHits >= 2;

  const entries: { key: string; rawVal: string; values: string[] }[] = [];
  let explicitDelimiterCount = 0;
  let startedAfterSectionHeader = false;
  let currentVal = trimValue(text.slice(colons[colons.length - 1]!.valStart));

  for (let i = colons.length - 1; i >= 0; i--) {
    const segStart = i > 0 ? colons[i - 1]!.valStart : 0;
    const seg = text.slice(segStart, colons[i]!.colonIdx);
    const isLeading = i === 0;

    // Special case: the previous colon was a section header (`Specifications:` / `Specs:`), so `seg`
    // itself is the entire key for colon `i`.
    let split: GapSplit | null = null;
    if (!isLeading) {
      const segTrim = seg.trim();
      const prevLeft = text.slice(
        Math.max(0, colons[i - 1]!.colonIdx - 30),
        colons[i - 1]!.colonIdx,
      );
      if (
        /(?:^|[\s.*])(?:Specifications|Specs|Product Specifications|Technical Specifications|Projector Specifications|Item Specifications)\*{0,2}$/i.test(
          prevLeft,
        ) &&
        isValidKey(segTrim)
      ) {
        split = {
          val: '',
          key: segTrim,
          stopBefore: true,
          semicolon: false,
          explicitDelimiter: false,
          hadSectionHeader: true,
        };
      }
    }

    split ??= splitGap(seg, allowZeroSpace, isLeading);
    if (!split) {
      if (!isLeading && seg.length <= 65 && !/[\r\n]|[.!?]\s+/.test(seg)) {
        // Inside an explicitly period-delimited spec block (Home Depot), a colon with no preceding
        // delimiter can belong inside a value (e.g. `AC Rating: AC3: Residential Heavy Traffic.`,
        // `Gallons Per Flush: Dual Flush: 1.0/1.6.`, or `Fits Models: Current models: ... Older
        // Models: ...`). Merge it back into the value and keep going.
        if (explicitDelimiterCount >= 1) {
          const merged = `${seg.trim()}: ${currentVal}`;
          if (merged.length <= MAX_DESC_VAL_LEN && !PROSE_SENTENCE_BREAK_RE.test(merged)) {
            currentVal = merged;
            continue;
          }
        }
        // Inside a space-delimited block, if a single short undelimited gap couldn't be split
        // unambiguously (e.g. one unseen retailer key), check whether the immediately preceding
        // colon still splits cleanly into a known spec key; if so, skip the ambiguous gap.
        if (i >= 2) {
          const prevSeg = text.slice(colons[i - 2]!.valStart, colons[i - 1]!.colonIdx);
          const prevSplit = splitGap(prevSeg, allowZeroSpace, false);
          if (prevSplit && isKnownKey(prevSplit.key) && prevSplit.val) {
            currentVal = prevSplit.val;
            i--;
            continue;
          }
        }
      }
      break;
    }

    // In semicolon-delimited `Specs:` blocks, trim trailing `; Includes ...` notes on the final value.
    let valText = currentVal;
    if (split.semicolon && entries.length === 0 && valText.includes(';')) {
      valText = trimValue(valText.slice(0, valText.indexOf(';')));
    }

    const values = isValidValue(valText, split.key);
    if (!values) {
      break;
    }

    if (split.explicitDelimiter) {
      explicitDelimiterCount++;
    }
    if (split.hadSectionHeader) {
      startedAfterSectionHeader = true;
    }
    entries.push({ key: split.key, rawVal: valText, values });

    if (split.stopBefore || !split.val) {
      break;
    }
    currentVal = split.val;
  }

  // Require at least 3 fields normally, or 2 fields when explicitly introduced by a `Specifications:`
  // header and every extracted key is a known spec attribute (e.g. Target's 2-field spec blocks).
  const allKnown = entries.length > 0 && entries.every(e => isKnownKey(e.key));
  const minFields = startedAfterSectionHeader && allKnown ? 2 : MIN_DESC_SPEC_FIELDS;
  if (entries.length < minFields) {
    return out;
  }

  // Whole-block sanity check: require mixed-case keys and concise/known spec structure so Amazon
  // marketing bullet lists are never mistaken for specifications.
  let mixedCaseCount = 0;
  let conciseCount = 0;
  let knownCount = 0;
  for (const e of entries) {
    if (/[a-z]/.test(e.key)) {
      mixedCaseCount++;
    }
    if (e.rawVal.length <= 45) {
      conciseCount++;
    }
    if (isKnownKey(e.key)) {
      knownCount++;
    }
  }
  if (mixedCaseCount < 2 || conciseCount === 0) {
    return out;
  }
  if (conciseCount * 2 < entries.length && knownCount < 2) {
    return out;
  }

  for (const { key, values } of entries.toReversed()) {
    addAttr(out, key, values);
  }
  return out;
}

/**
 * Extract normalized item attributes from any trailing specification block in a lot's description
 * and combine them with `lot.manualAttrs`. Manual attributes replace description-extracted
 * attributes of the same name (case-insensitively).
 */
export function extractAttrs(lot: Lot, description: Nullable<string> = lot.description): Attrs {
  const manual: Attrs = {};
  if (lot.manualAttrs) {
    for (const [name, values] of Object.entries(lot.manualAttrs)) {
      addAttr(manual, name, values);
    }
  }
  const manualKeys = new Set(Object.keys(manual).map(k => k.toLowerCase()));
  const out: Attrs = {};
  for (const [name, values] of Object.entries(extractDescriptionAttrs(description))) {
    if (!manualKeys.has(name.toLowerCase())) {
      addAttr(out, name, values);
    }
  }
  for (const [name, values] of Object.entries(manual)) {
    addAttr(out, name, values);
  }
  return out;
}
