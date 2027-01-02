// Unified multi-property exclusion filters. Each rule matches a lot when every
// configured property matches (AND semantics):
// - title / description: whole-word, case-insensitive regex
// - brand / model / itemType / condition / category / location: exact,
//   case-insensitive (whitespace-collapsed) match
// - lotId: exact positive integer lot ID match (also manipulated by the Hide button)

const EDGE = '(?:(?<!\\w)|(?!\\w))';
const SIMPLE_WORD_ALT = /^[A-Za-z0-9_]+(?:\|[A-Za-z0-9_]+)*$/;
const STARTS_WITH_WORD = /^[A-Za-z0-9_](?![?*{])/;
const ENDS_WITH_WORD = /(?:^|[^\\])(?:\\\\)*[A-Za-z0-9_]$/;
const MAX_REGEX_CACHE = 4096;
const compiledRegexCache = new Map<string, RegExp | null>();

/** Compile a whole-word, case-insensitive regex for lot titles/descriptions, or null if invalid. */
export function compileFilter(pattern: string): RegExp | null {
  const cached = compiledRegexCache.get(pattern);
  if (cached !== undefined) {
    return cached;
  }
  let left = EDGE;
  let right = EDGE;
  if (SIMPLE_WORD_ALT.test(pattern)) {
    left = '\\b';
    right = '\\b';
  } else if (!pattern.includes('|')) {
    if (STARTS_WITH_WORD.test(pattern)) {
      left = '\\b';
    }
    if (ENDS_WITH_WORD.test(pattern)) {
      right = '\\b';
    }
  }
  let re: RegExp | null;
  try {
    re = new RegExp(`${left}(?:${pattern})${right}`, 'i');
  } catch {
    re = null;
  }
  if (compiledRegexCache.size >= MAX_REGEX_CACHE) {
    compiledRegexCache.clear();
  }
  compiledRegexCache.set(pattern, re);
  return re;
}

export type FilterPropKind =
  | 'title'
  | 'description'
  | 'brand'
  | 'model'
  | 'itemType'
  | 'condition'
  | 'category'
  | 'location'
  | 'lotId';

export interface FilterRule {
  id: string;
  title?: string | undefined;
  description?: string | undefined;
  brand?: string | undefined;
  model?: string | undefined;
  itemType?: string | undefined;
  condition?: string | undefined;
  category?: string | undefined;
  location?: string | undefined;
  lotId?: number | undefined;
  createdAt?: number | undefined;
}

export type FilterRuleInput = Omit<FilterRule, 'id'>;

/** What a unified filter rule is tested against for a lot. */
export interface FilterTarget {
  id?: number | undefined;
  title: string;
  description?: Nullable<string> | undefined;
  brand?: Nullable<string> | undefined;
  model?: Nullable<string> | undefined;
  itemType?: Nullable<string> | undefined;
  condition?: Nullable<string> | undefined;
  categoryValue?: Nullable<string> | undefined;
  categoryLabel?: Nullable<string> | undefined;
  categories?: readonly string[] | undefined;
  siteCategoryValue?: Nullable<string> | undefined;
  siteCategoryLabel?: Nullable<string> | undefined;
  location?: Nullable<string> | undefined;
}

export interface FilterPropEntry {
  kind: FilterPropKind;
  key: string;
  value: string;
  raw: string;
  mono?: boolean;
}

const STRING_PROP_KEYS = [
  'title',
  'description',
  'brand',
  'model',
  'itemType',
  'condition',
  'category',
  'location',
] as const;

/** Normalize a string value for case-insensitive exact comparisons. */
export function normFilterValue(value: Nullable<string>): string {
  return value ? value.trim().replace(/\s+/g, ' ').toLowerCase() : '';
}

/** Extract the inner regex pattern when `itemType` opts into `/pattern/` syntax, else null. */
export function parseItemTypeRegex(value: Nullable<string>): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length < 2 || !trimmed.startsWith('/') || !trimmed.endsWith('/')) {
    return null;
  }
  return trimmed.slice(1, -1);
}

/** Deterministic ID for a single-lot hide rule created by the Hide button. */
export const lotIdRuleId = (lotId: number): string => `lot:${lotId}`;

/** Deterministic ID for a single-item-type rule created by the item-type hide button. */
export const itemTypeRuleId = (type: string): string => `type:${normFilterValue(type)}`;

/** Deterministic ID for a single-brand rule created by the quick brand filter button. */
export const brandRuleId = (brand: string): string => `brand:${normFilterValue(brand)}`;

/** Deterministic ID for a pure brand + model rule created by the quick brand + model shortcut. */
export const brandModelRuleId = (brand: string, model: string): string =>
  `brand-model:${encodeURIComponent(normFilterValue(brand))}:${encodeURIComponent(normFilterValue(model))}`;

/** Generate a unique ID for a new multi-property or custom filter rule. */
export function newFilterRuleId(): string {
  return `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

/** Clean and normalize a filter rule, dropping blank optional fields. */
export function normalizeFilterRule(rule: FilterRule): FilterRule {
  const out: FilterRule = { id: rule.id.trim() };
  const title = rule.title?.trim();
  if (title) {
    out.title = title;
  }
  const description = rule.description?.trim();
  if (description) {
    out.description = description;
  }
  const brand = rule.brand?.trim();
  if (brand) {
    out.brand = brand;
  }
  const model = rule.model?.trim();
  if (model) {
    out.model = model;
  }
  const rawItemType = rule.itemType?.trim();
  if (rawItemType) {
    out.itemType =
      parseItemTypeRegex(rawItemType) !== null ? rawItemType : normFilterValue(rawItemType);
  }
  const condition = rule.condition?.trim();
  if (condition) {
    out.condition = condition;
  }
  const category = rule.category?.trim();
  if (category) {
    out.category = category;
  }
  const location = rule.location?.trim();
  if (location) {
    out.location = location;
  }
  if (typeof rule.lotId === 'number' && Number.isSafeInteger(rule.lotId) && rule.lotId > 0) {
    out.lotId = rule.lotId;
  }
  if (typeof rule.createdAt === 'number' && Number.isFinite(rule.createdAt)) {
    out.createdAt = Math.trunc(rule.createdAt);
  }
  return out;
}

/** Active properties of a filter rule in canonical display order. */
export function ruleProps(rule: Partial<FilterRule>): FilterPropEntry[] {
  const props: FilterPropEntry[] = [];
  const title = rule.title?.trim();
  if (title) {
    props.push({ kind: 'title', key: 'title', value: `/${title}/`, raw: title, mono: true });
  }
  const description = rule.description?.trim();
  if (description) {
    props.push({
      kind: 'description',
      key: 'desc',
      value: `/${description}/`,
      raw: description,
      mono: true,
    });
  }
  const brand = rule.brand?.trim();
  if (brand) {
    props.push({ kind: 'brand', key: 'brand', value: brand, raw: brand });
  }
  const model = rule.model?.trim();
  if (model) {
    props.push({ kind: 'model', key: 'model', value: model, raw: model, mono: true });
  }
  const itemType = rule.itemType?.trim();
  if (itemType) {
    const pattern = parseItemTypeRegex(itemType);
    if (pattern !== null) {
      props.push({ kind: 'itemType', key: 'type', value: itemType, raw: pattern, mono: true });
    } else {
      props.push({ kind: 'itemType', key: 'type', value: itemType, raw: itemType });
    }
  }
  const condition = rule.condition?.trim();
  if (condition) {
    props.push({ kind: 'condition', key: 'cond', value: condition, raw: condition });
  }
  const category = rule.category?.trim();
  if (category) {
    props.push({ kind: 'category', key: 'cat', value: category, raw: category });
  }
  const location = rule.location?.trim();
  if (location) {
    props.push({ kind: 'location', key: 'loc', value: location, raw: location });
  }
  if (rule.lotId != null) {
    const raw = String(rule.lotId);
    props.push({ kind: 'lotId', key: 'id', value: raw, raw, mono: true });
  }
  return props;
}

/** Compact one-line summary of a rule for badges and tooltips. */
export function formatRuleLabel(rule: Partial<FilterRule>): string {
  return ruleProps(rule)
    .map(p => `${p.key}: ${p.value}`)
    .join(' · ');
}

/** Canonical signature of a rule's matching properties, for duplicate detection. */
export function ruleSignature(rule: Partial<FilterRule>): string {
  const itemTypeKey =
    parseItemTypeRegex(rule.itemType) !== null
      ? rule.itemType!.trim()
      : normFilterValue(rule.itemType);
  return JSON.stringify([
    rule.title?.trim() ?? '',
    rule.description?.trim() ?? '',
    normFilterValue(rule.brand),
    normFilterValue(rule.model),
    itemTypeKey,
    normFilterValue(rule.condition),
    normFilterValue(rule.category),
    normFilterValue(rule.location),
    rule.lotId ?? null,
  ]);
}

const hasText = (v: string | undefined): boolean => Boolean(v && v.trim());

/** Whether a rule is a pure lot-ID hide rule (`id=[lotId]` and no other properties). */
export function isPureLotIdRule(rule: Partial<FilterRule>): boolean {
  return (
    rule.lotId != null &&
    !hasText(rule.title) &&
    !hasText(rule.description) &&
    !hasText(rule.brand) &&
    !hasText(rule.model) &&
    !hasText(rule.itemType) &&
    !hasText(rule.condition) &&
    !hasText(rule.category) &&
    !hasText(rule.location)
  );
}

/** Whether a rule is a pure exact item-type rule (`type=[itemType]` and no other properties). */
export function isPureItemTypeRule(rule: Partial<FilterRule>): boolean {
  return (
    hasText(rule.itemType) &&
    parseItemTypeRegex(rule.itemType) === null &&
    rule.lotId == null &&
    !hasText(rule.title) &&
    !hasText(rule.description) &&
    !hasText(rule.brand) &&
    !hasText(rule.model) &&
    !hasText(rule.condition) &&
    !hasText(rule.category) &&
    !hasText(rule.location)
  );
}

/** Whether a rule is a pure brand rule (`brand=[brand]` and no other properties). */
export function isPureBrandRule(rule: Partial<FilterRule>): boolean {
  return (
    hasText(rule.brand) &&
    rule.lotId == null &&
    !hasText(rule.title) &&
    !hasText(rule.description) &&
    !hasText(rule.model) &&
    !hasText(rule.itemType) &&
    !hasText(rule.condition) &&
    !hasText(rule.category) &&
    !hasText(rule.location)
  );
}

/** Whether a rule is a pure brand + model rule (`brand` and `model` and no other properties). */
export function isPureBrandModelRule(rule: Partial<FilterRule>): boolean {
  return (
    hasText(rule.brand) &&
    hasText(rule.model) &&
    rule.lotId == null &&
    !hasText(rule.title) &&
    !hasText(rule.description) &&
    !hasText(rule.itemType) &&
    !hasText(rule.condition) &&
    !hasText(rule.category) &&
    !hasText(rule.location)
  );
}

/** Whether a rule is a pure title rule (`title` and no other properties). */
export function isPureTitleRule(rule: Partial<FilterRule>): boolean {
  return (
    hasText(rule.title) &&
    rule.lotId == null &&
    !hasText(rule.description) &&
    !hasText(rule.brand) &&
    !hasText(rule.model) &&
    !hasText(rule.itemType) &&
    !hasText(rule.condition) &&
    !hasText(rule.category) &&
    !hasText(rule.location)
  );
}

/** Escape regex metacharacters and anchor `title` for an exact title regex filter. */
export function exactTitlePattern(title: string): string {
  const clean = title.trim();
  return clean ? `^${clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$` : '';
}

/** Validate a rule's fields and regex patterns; returns an error message or null when valid. */
export function ruleError(rule: Partial<FilterRule>): string | null {
  const props = ruleProps(rule);
  if (!props.length) {
    return 'Fill at least one property';
  }
  const title = rule.title?.trim();
  if (title && !compileFilter(title)) {
    return 'Invalid title regex';
  }
  const description = rule.description?.trim();
  if (description && !compileFilter(description)) {
    return 'Invalid description regex';
  }
  const itemTypePattern = parseItemTypeRegex(rule.itemType);
  if (
    itemTypePattern !== null &&
    (!itemTypePattern.trim() || !compileFilter(itemTypePattern.trim()))
  ) {
    return 'Invalid item type regex';
  }
  if (
    rule.lotId !== undefined &&
    (typeof rule.lotId !== 'number' || !Number.isSafeInteger(rule.lotId) || rule.lotId <= 0)
  ) {
    return 'Lot ID must be a positive integer';
  }
  return null;
}

/** Runtime shape check for a persisted FilterRule object. */
export function isValidFilterRule(value: unknown): value is FilterRule {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const fields = new Map<string, unknown>(Object.entries(value));
  const id = fields.get('id');
  if (typeof id !== 'string' || !id.trim()) {
    return false;
  }
  let hasProp = false;
  for (const key of STRING_PROP_KEYS) {
    const v = fields.get(key);
    if (v !== undefined) {
      if (typeof v !== 'string') {
        return false;
      }
      if (v.trim()) {
        hasProp = true;
      }
    }
  }
  const lotId = fields.get('lotId');
  if (lotId !== undefined) {
    if (typeof lotId !== 'number' || !Number.isSafeInteger(lotId) || lotId <= 0) {
      return false;
    }
    hasProp = true;
  }
  const createdAt = fields.get('createdAt');
  if (createdAt !== undefined && (typeof createdAt !== 'number' || !Number.isFinite(createdAt))) {
    return false;
  }
  return hasProp;
}

export interface CompiledFilterRule {
  index: number;
  rule: FilterRule;
  valid: boolean;
  titleRe: RegExp | null;
  descRe: RegExp | null;
  brand: string | null;
  model: string | null;
  itemType: string | null;
  itemTypeRe: RegExp | null;
  condition: string | null;
  category: string | null;
  location: string | null;
  lotId: number | null;
}

/** Compile one FilterRule for repeated evaluation against lots. */
export function compileFilterRule(rule: FilterRule, index = 0): CompiledFilterRule {
  const title = rule.title?.trim() || null;
  const desc = rule.description?.trim() || null;
  const titleRe = title ? compileFilter(title) : null;
  const descRe = desc ? compileFilter(desc) : null;
  const brand = normFilterValue(rule.brand) || null;
  const model = normFilterValue(rule.model) || null;
  const itemTypePattern = parseItemTypeRegex(rule.itemType);
  const itemType = itemTypePattern === null ? normFilterValue(rule.itemType) || null : null;
  const itemTypeRe =
    itemTypePattern !== null && itemTypePattern.trim()
      ? compileFilter(itemTypePattern.trim())
      : null;
  const condition = normFilterValue(rule.condition) || null;
  const category = normFilterValue(rule.category) || null;
  const location = normFilterValue(rule.location) || null;
  const lotId =
    typeof rule.lotId === 'number' && Number.isSafeInteger(rule.lotId) && rule.lotId > 0
      ? rule.lotId
      : null;
  const hasAny = Boolean(
    title ||
    desc ||
    brand ||
    model ||
    itemType ||
    itemTypePattern !== null ||
    condition ||
    category ||
    location ||
    lotId,
  );
  const valid =
    hasAny &&
    (!title || titleRe != null) &&
    (!desc || descRe != null) &&
    (itemTypePattern === null || itemTypeRe != null);
  return {
    index,
    rule,
    valid,
    titleRe,
    descRe,
    brand,
    model,
    itemType,
    itemTypeRe,
    condition,
    category,
    location,
    lotId,
  };
}

/** Whether a single compiled rule matches `target`. */
export function filterRuleMatches(compiled: CompiledFilterRule, target: FilterTarget): boolean {
  if (!compiled.valid) {
    return false;
  }
  if (compiled.lotId !== null && target.id !== compiled.lotId) {
    return false;
  }
  if (compiled.itemType !== null && normFilterValue(target.itemType) !== compiled.itemType) {
    return false;
  }
  if (compiled.itemTypeRe) {
    const text = normFilterValue(target.itemType);
    if (!text || !compiled.itemTypeRe.test(text)) {
      return false;
    }
  }
  if (compiled.brand !== null && normFilterValue(target.brand) !== compiled.brand) {
    return false;
  }
  if (compiled.model !== null && normFilterValue(target.model) !== compiled.model) {
    return false;
  }
  if (compiled.condition !== null && normFilterValue(target.condition) !== compiled.condition) {
    return false;
  }
  if (compiled.location !== null && normFilterValue(target.location) !== compiled.location) {
    return false;
  }
  if (compiled.category !== null) {
    const want = compiled.category;
    const ok = target.categories
      ? target.categories.some(c => normFilterValue(c) === want)
      : normFilterValue(target.categoryValue) === want ||
        normFilterValue(target.categoryLabel) === want ||
        normFilterValue(target.siteCategoryValue) === want ||
        normFilterValue(target.siteCategoryLabel) === want;
    if (!ok) {
      return false;
    }
  }
  if (compiled.titleRe && !compiled.titleRe.test(target.title)) {
    return false;
  }
  if (compiled.descRe) {
    const text = target.description?.trim();
    if (!text || !compiled.descRe.test(text)) {
      return false;
    }
  }
  return true;
}

/** Pre-normalized target for fast repeated evaluation with zero per-check allocations. */
export interface PreparedFilterTarget {
  id: number | undefined;
  title: string;
  description: string;
  brand: string;
  model: string;
  itemType: string;
  condition: string;
  location: string;
  categoryKeys: ReadonlySet<string>;
}

/** Whether `compiled` matches an already-normalized target (zero allocations). */
export function filterRuleMatchesPrepared(
  compiled: CompiledFilterRule,
  target: PreparedFilterTarget,
): boolean {
  if (!compiled.valid) {
    return false;
  }
  if (compiled.lotId !== null && target.id !== compiled.lotId) {
    return false;
  }
  if (compiled.itemType !== null && target.itemType !== compiled.itemType) {
    return false;
  }
  if (compiled.itemTypeRe && (!target.itemType || !compiled.itemTypeRe.test(target.itemType))) {
    return false;
  }
  if (compiled.brand !== null && target.brand !== compiled.brand) {
    return false;
  }
  if (compiled.model !== null && target.model !== compiled.model) {
    return false;
  }
  if (compiled.condition !== null && target.condition !== compiled.condition) {
    return false;
  }
  if (compiled.location !== null && target.location !== compiled.location) {
    return false;
  }
  if (compiled.category !== null && !target.categoryKeys.has(compiled.category)) {
    return false;
  }
  if (compiled.titleRe && !compiled.titleRe.test(target.title)) {
    return false;
  }
  if (compiled.descRe && (!target.description || !compiled.descRe.test(target.description))) {
    return false;
  }
  return true;
}

/** Cached result of evaluating a full rule list against a fixed `FilterTargetIndex`. */
export interface FilterEvaluation {
  firstMatch: readonly (FilterRule | null)[];
  matchCounts: Map<string, number>;
  matchedTotal: number;
  matchedLotIds: ReadonlySet<number>;
}

/** Inverted indices + per-rule match cache over a fixed snapshot of open-lot targets. */
export interface FilterTargetIndex {
  targets: readonly PreparedFilterTarget[];
  byLotId: ReadonlyMap<number, number[]>;
  byItemType: ReadonlyMap<string, number[]>;
  byBrand: ReadonlyMap<string, number[]>;
  byModel: ReadonlyMap<string, number[]>;
  byCondition: ReadonlyMap<string, number[]>;
  byLocation: ReadonlyMap<string, number[]>;
  byCategory: ReadonlyMap<string, number[]>;
  titleTokens?: Map<string, number[]> | undefined;
  ruleCache: Map<string, readonly number[]>;
  compiledCache: Map<string, CompiledFilterRule>;
  evalCache: WeakMap<readonly FilterRule[], FilterEvaluation>;
}

const EMPTY_INDICES: readonly number[] = [];
const WORD_TOKEN_RE = /[A-Za-z0-9_]+/g;
const SIMPLE_PHRASE_RE =
  /^\^?(?:[A-Za-z0-9_]+|\\s\+?|\\[^A-Za-z0-9_\s]|[\s\-,:;/'&"#@!~=%<>])+\$?$/;

function getTitleTokens(index: FilterTargetIndex): Map<string, number[]> {
  if (index.titleTokens) {
    return index.titleTokens;
  }
  const tokens = new Map<string, number[]>();
  const { targets } = index;
  for (let i = 0; i < targets.length; i++) {
    const words = targets[i]!.title.toLowerCase().match(WORD_TOKEN_RE);
    if (!words) {
      continue;
    }
    for (const w of words) {
      let arr = tokens.get(w);
      if (!arr) {
        arr = [i];
        tokens.set(w, arr);
      } else if (arr[arr.length - 1] !== i) {
        arr.push(i);
      }
    }
  }
  index.titleTokens = tokens;
  return tokens;
}

/** Build inverted indices over `targets` once per catalog snapshot. */
export function createFilterTargetIndex(
  targets: readonly PreparedFilterTarget[],
): FilterTargetIndex {
  const byLotId = new Map<number, number[]>();
  const byItemType = new Map<string, number[]>();
  const byBrand = new Map<string, number[]>();
  const byModel = new Map<string, number[]>();
  const byCondition = new Map<string, number[]>();
  const byLocation = new Map<string, number[]>();
  const byCategory = new Map<string, number[]>();

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i]!;
    if (t.id !== undefined) {
      byLotId.getOrInsertComputed(t.id, () => []).push(i);
    }
    if (t.itemType) {
      byItemType.getOrInsertComputed(t.itemType, () => []).push(i);
    }
    if (t.brand) {
      byBrand.getOrInsertComputed(t.brand, () => []).push(i);
    }
    if (t.model) {
      byModel.getOrInsertComputed(t.model, () => []).push(i);
    }
    if (t.condition) {
      byCondition.getOrInsertComputed(t.condition, () => []).push(i);
    }
    if (t.location) {
      byLocation.getOrInsertComputed(t.location, () => []).push(i);
    }
    for (const key of t.categoryKeys) {
      byCategory.getOrInsertComputed(key, () => []).push(i);
    }
  }

  return {
    targets,
    byLotId,
    byItemType,
    byBrand,
    byModel,
    byCondition,
    byLocation,
    byCategory,
    ruleCache: new Map(),
    compiledCache: new Map(),
    evalCache: new WeakMap(),
  };
}

/**
 * Evaluate all `rules` against `index`, caching the combined result (`firstMatch`, `matchCounts`,
 * `matchedTotal`, `matchedLotIds`) by the `rules` array reference so repeated view/saved-search
 * passes do O(1) work.
 */
export function evaluateFilterRules(
  index: FilterTargetIndex,
  rules: readonly FilterRule[],
): FilterEvaluation {
  const cached = index.evalCache.get(rules);
  if (cached) {
    return cached;
  }
  const count = index.targets.length;
  const firstMatch: (FilterRule | null)[] = Array.from({ length: count }, () => null);
  const matchCounts = new Map<string, number>();
  const matchedLotIds = new Set<number>();
  let matchedTotal = 0;

  if (count > 0) {
    for (const rule of rules) {
      const hits = matchingTargetIndices(index, rule);
      matchCounts.set(rule.id, hits.length);
      for (const idx of hits) {
        if (firstMatch[idx] === null) {
          firstMatch[idx] = rule;
          matchedTotal++;
          const lotId = index.targets[idx]!.id;
          if (lotId !== undefined) {
            matchedLotIds.add(lotId);
          }
        }
      }
    }
  } else {
    for (const rule of rules) {
      matchCounts.set(rule.id, 0);
    }
  }

  const evaluation: FilterEvaluation = { firstMatch, matchCounts, matchedTotal, matchedLotIds };
  index.evalCache.set(rules, evaluation);
  return evaluation;
}

/**
 * Return the indices into `index.targets` that match `rule`, using inverted indices to narrow
 * candidates to the smallest exact-property bucket first and caching by `ruleSignature`.
 */
export function matchingTargetIndices(
  index: FilterTargetIndex,
  rule: FilterRule,
  useCache = true,
): readonly number[] {
  const sig = ruleSignature(rule);
  if (useCache) {
    const cached = index.ruleCache.get(sig);
    if (cached !== undefined) {
      return cached;
    }
  }
  let compiled = index.compiledCache.get(sig);
  if (!compiled) {
    compiled = compileFilterRule(rule, 0);
    if (useCache) {
      index.compiledCache.set(sig, compiled);
    }
  }
  if (!compiled.valid) {
    if (useCache) {
      index.ruleCache.set(sig, EMPTY_INDICES);
    }
    return EMPTY_INDICES;
  }

  // Pick the smallest exact-property posting list as our candidate set.
  const buckets: (readonly number[])[] = [];
  if (compiled.lotId !== null) {
    buckets.push(index.byLotId.get(compiled.lotId) ?? EMPTY_INDICES);
  }
  if (compiled.model !== null) {
    buckets.push(index.byModel.get(compiled.model) ?? EMPTY_INDICES);
  }
  if (compiled.itemType !== null) {
    buckets.push(index.byItemType.get(compiled.itemType) ?? EMPTY_INDICES);
  }
  if (compiled.brand !== null) {
    buckets.push(index.byBrand.get(compiled.brand) ?? EMPTY_INDICES);
  }
  if (compiled.category !== null) {
    buckets.push(index.byCategory.get(compiled.category) ?? EMPTY_INDICES);
  }
  if (compiled.condition !== null) {
    buckets.push(index.byCondition.get(compiled.condition) ?? EMPTY_INDICES);
  }
  if (compiled.location !== null) {
    buckets.push(index.byLocation.get(compiled.location) ?? EMPTY_INDICES);
  }

  const hasRegex = Boolean(compiled.titleRe || compiled.descRe || compiled.itemTypeRe);
  let result: readonly number[];
  if (buckets.length > 0) {
    let smallest = buckets[0]!;
    for (let i = 1; i < buckets.length; i++) {
      const b = buckets[i]!;
      if (b.length < smallest.length) {
        smallest = b;
      }
    }
    if (buckets.length === 1 && !hasRegex) {
      // Single exact property: the posting list IS the exact result.
      result = smallest;
    } else if (smallest.length === 0) {
      result = EMPTY_INDICES;
    } else {
      const hits: number[] = [];
      for (const i of smallest) {
        if (filterRuleMatchesPrepared(compiled, index.targets[i]!)) {
          hits.push(i);
        }
      }
      result = hits;
    }
  } else if (compiled.itemTypeRe) {
    // Match against the distinct itemType keys once instead of scanning every lot.
    const { targets } = index;
    const { itemTypeRe, titleRe, descRe } = compiled;
    const hits: number[] = [];
    let matchedKeys = 0;
    for (const [typeKey, list] of index.byItemType) {
      if (!itemTypeRe.test(typeKey)) {
        continue;
      }
      matchedKeys++;
      if (!titleRe && !descRe) {
        for (const i of list) {
          hits.push(i);
        }
      } else {
        for (const i of list) {
          const t = targets[i]!;
          if (titleRe && !titleRe.test(t.title)) {
            continue;
          }
          if (descRe && (!t.description || !descRe.test(t.description))) {
            continue;
          }
          hits.push(i);
        }
      }
    }
    if (matchedKeys > 1) {
      hits.sort((a, b) => a - b);
    }
    result = hits.length > 0 ? hits : EMPTY_INDICES;
  } else {
    // Regex-only rule (title and/or description).
    const { targets } = index;
    const { titleRe, descRe } = compiled;
    const rawTitle = rule.title?.trim() ?? '';
    let tokenHandled = false;
    result = EMPTY_INDICES;

    if (titleRe && rawTitle) {
      if (SIMPLE_WORD_ALT.test(rawTitle)) {
        tokenHandled = true;
        const tokens = getTitleTokens(index);
        const words = rawTitle.toLowerCase().split('|');
        let candidates: readonly number[];
        if (words.length === 1) {
          candidates = tokens.get(words[0]!) ?? EMPTY_INDICES;
        } else {
          const seen = new Set<number>();
          for (const w of words) {
            const list = tokens.get(w);
            if (list) {
              for (const idx of list) {
                seen.add(idx);
              }
            }
          }
          candidates = seen.size > 0 ? [...seen].toSorted((a, b) => a - b) : EMPTY_INDICES;
        }
        if (!descRe) {
          result = candidates;
        } else if (candidates.length > 0) {
          const hits: number[] = [];
          for (const i of candidates) {
            const t = targets[i]!;
            if (t.description && descRe.test(t.description)) {
              hits.push(i);
            }
          }
          result = hits;
        }
      } else if (SIMPLE_PHRASE_RE.test(rawTitle)) {
        const words = rawTitle
          .replace(/\\s\+?/g, ' ')
          .replace(/\\[^A-Za-z0-9_\s]/g, ' ')
          .toLowerCase()
          .match(WORD_TOKEN_RE);
        if (words && words.length > 0) {
          tokenHandled = true;
          const tokens = getTitleTokens(index);
          let smallest: readonly number[] | undefined;
          for (const w of words) {
            const list = tokens.get(w) ?? EMPTY_INDICES;
            if (!smallest || list.length < smallest.length) {
              smallest = list;
              if (smallest.length === 0) {
                break;
              }
            }
          }
          if (smallest && smallest.length > 0) {
            const hits: number[] = [];
            for (const i of smallest) {
              const t = targets[i]!;
              if (!titleRe.test(t.title)) {
                continue;
              }
              if (descRe && (!t.description || !descRe.test(t.description))) {
                continue;
              }
              hits.push(i);
            }
            result = hits;
          }
        }
      }
    }

    if (!tokenHandled) {
      const hits: number[] = [];
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i]!;
        if (titleRe && !titleRe.test(t.title)) {
          continue;
        }
        if (descRe && (!t.description || !descRe.test(t.description))) {
          continue;
        }
        hits.push(i);
      }
      result = hits;
    }
  }

  if (useCache) {
    index.ruleCache.set(sig, result);
  }
  return result;
}

export interface CompiledFilterSet {
  all: CompiledFilterRule[];
  byId: ReadonlyMap<string, CompiledFilterRule>;
  byLotId: ReadonlyMap<number, CompiledFilterRule[]>;
  byModel: ReadonlyMap<string, CompiledFilterRule[]>;
  byItemType: ReadonlyMap<string, CompiledFilterRule[]>;
  byBrand: ReadonlyMap<string, CompiledFilterRule[]>;
  byCategory: ReadonlyMap<string, CompiledFilterRule[]>;
  byCondition: ReadonlyMap<string, CompiledFilterRule[]>;
  byLocation: ReadonlyMap<string, CompiledFilterRule[]>;
  regexOnly: CompiledFilterRule[];
}

/** Compile a list of rules into indexed lookup structures for fast catalog evaluation. */
export function compileFilters(rules: readonly FilterRule[]): CompiledFilterSet {
  const all: CompiledFilterRule[] = [];
  const byId = new Map<string, CompiledFilterRule>();
  const byLotId = new Map<number, CompiledFilterRule[]>();
  const byModel = new Map<string, CompiledFilterRule[]>();
  const byItemType = new Map<string, CompiledFilterRule[]>();
  const byBrand = new Map<string, CompiledFilterRule[]>();
  const byCategory = new Map<string, CompiledFilterRule[]>();
  const byCondition = new Map<string, CompiledFilterRule[]>();
  const byLocation = new Map<string, CompiledFilterRule[]>();
  const regexOnly: CompiledFilterRule[] = [];

  for (let i = 0; i < rules.length; i++) {
    const c = compileFilterRule(rules[i]!, i);
    all.push(c);
    byId.set(c.rule.id, c);
    if (!c.valid) {
      continue;
    }
    if (c.lotId !== null) {
      byLotId.getOrInsertComputed(c.lotId, () => []).push(c);
    } else if (c.model !== null) {
      byModel.getOrInsertComputed(c.model, () => []).push(c);
    } else if (c.itemType !== null) {
      byItemType.getOrInsertComputed(c.itemType, () => []).push(c);
    } else if (c.brand !== null) {
      byBrand.getOrInsertComputed(c.brand, () => []).push(c);
    } else if (c.category !== null) {
      byCategory.getOrInsertComputed(c.category, () => []).push(c);
    } else if (c.condition !== null) {
      byCondition.getOrInsertComputed(c.condition, () => []).push(c);
    } else if (c.location !== null) {
      byLocation.getOrInsertComputed(c.location, () => []).push(c);
    } else {
      regexOnly.push(c);
    }
  }
  return {
    all,
    byId,
    byLotId,
    byModel,
    byItemType,
    byBrand,
    byCategory,
    byCondition,
    byLocation,
    regexOnly,
  };
}

function prepareFilterTarget(target: FilterTarget): PreparedFilterTarget {
  const categoryKeys = new Set<string>();
  if (target.categories) {
    for (const c of target.categories) {
      const k = normFilterValue(c);
      if (k) {
        categoryKeys.add(k);
      }
    }
  } else {
    for (const c of [
      target.categoryValue,
      target.categoryLabel,
      target.siteCategoryValue,
      target.siteCategoryLabel,
    ]) {
      const k = normFilterValue(c);
      if (k) {
        categoryKeys.add(k);
      }
    }
  }
  return {
    id: target.id,
    title: target.title,
    description: target.description ? target.description.trim() : '',
    brand: normFilterValue(target.brand),
    model: normFilterValue(target.model),
    itemType: normFilterValue(target.itemType),
    condition: normFilterValue(target.condition),
    location: normFilterValue(target.location),
    categoryKeys,
  };
}

/** All rules in `set` that match `target`, in rule order. */
export function matchingFilterRules(set: CompiledFilterSet, target: FilterTarget): FilterRule[] {
  const prepared = prepareFilterTarget(target);
  const hits: CompiledFilterRule[] = [];
  const check = (list: readonly CompiledFilterRule[] | undefined) => {
    if (!list) {
      return;
    }
    for (const c of list) {
      if (filterRuleMatchesPrepared(c, prepared)) {
        hits.push(c);
      }
    }
  };
  if (prepared.id !== undefined) {
    check(set.byLotId.get(prepared.id));
  }
  if (prepared.model) {
    check(set.byModel.get(prepared.model));
  }
  if (prepared.itemType) {
    check(set.byItemType.get(prepared.itemType));
  }
  if (prepared.brand) {
    check(set.byBrand.get(prepared.brand));
  }
  if (set.byCategory.size > 0 && prepared.categoryKeys.size > 0) {
    for (const key of prepared.categoryKeys) {
      check(set.byCategory.get(key));
    }
  }
  if (prepared.condition) {
    check(set.byCondition.get(prepared.condition));
  }
  if (prepared.location) {
    check(set.byLocation.get(prepared.location));
  }
  check(set.regexOnly);
  if (hits.length > 1) {
    hits.sort((a, b) => a.index - b.index);
  }
  return hits.map(c => c.rule);
}

/** First rule in `set` (in rule order) that matches `target`, or null. */
export function firstMatchingFilterRule(
  set: CompiledFilterSet,
  target: FilterTarget,
): FilterRule | null {
  const prepared = prepareFilterTarget(target);
  let best: CompiledFilterRule | null = null;
  const check = (
    current: CompiledFilterRule | null,
    list: readonly CompiledFilterRule[] | undefined,
  ): CompiledFilterRule | null => {
    if (!list) {
      return current;
    }
    for (const c of list) {
      if (current && c.index >= current.index) {
        break;
      }
      if (filterRuleMatchesPrepared(c, prepared)) {
        return c;
      }
    }
    return current;
  };
  if (prepared.id !== undefined) {
    best = check(best, set.byLotId.get(prepared.id));
  }
  if (prepared.model) {
    best = check(best, set.byModel.get(prepared.model));
  }
  if (prepared.itemType) {
    best = check(best, set.byItemType.get(prepared.itemType));
  }
  if (prepared.brand) {
    best = check(best, set.byBrand.get(prepared.brand));
  }
  if (set.byCategory.size > 0 && prepared.categoryKeys.size > 0) {
    for (const key of prepared.categoryKeys) {
      best = check(best, set.byCategory.get(key));
    }
  }
  if (prepared.condition) {
    best = check(best, set.byCondition.get(prepared.condition));
  }
  if (prepared.location) {
    best = check(best, set.byLocation.get(prepared.location));
  }
  best = check(best, set.regexOnly);
  return best ? best.rule : null;
}

interface PureRuleSets {
  length: number;
  lotIds: ReadonlySet<number>;
  itemTypes: ReadonlySet<string>;
  brands: ReadonlySet<string>;
  brandModels: ReadonlySet<string>;
}

const pureRuleCache = new WeakMap<readonly FilterRule[], PureRuleSets>();

function getPureRuleSets(rules: readonly FilterRule[]): PureRuleSets {
  const cached = pureRuleCache.get(rules);
  if (cached && cached.length === rules.length) {
    return cached;
  }
  const lotIds = new Set<number>();
  const itemTypes = new Set<string>();
  const brands = new Set<string>();
  const brandModels = new Set<string>();
  for (const r of rules) {
    if (isPureLotIdRule(r)) {
      lotIds.add(r.lotId!);
    } else if (isPureItemTypeRule(r)) {
      itemTypes.add(normFilterValue(r.itemType));
    } else if (isPureBrandRule(r)) {
      brands.add(normFilterValue(r.brand));
    } else if (isPureBrandModelRule(r)) {
      brandModels.add(`${normFilterValue(r.brand)}\0${normFilterValue(r.model)}`);
    }
  }
  const entry: PureRuleSets = {
    length: rules.length,
    lotIds,
    itemTypes,
    brands,
    brandModels,
  };
  pureRuleCache.set(rules, entry);
  return entry;
}

/** Whether `rules` has a pure `lotId` rule for `lotId`. */
export function hasLotIdFilter(rules: readonly FilterRule[], lotId: number): boolean {
  return rules.length > 0 && getPureRuleSets(rules).lotIds.has(lotId);
}

/** Toggle a pure `lotId` rule for `lotId` in `rules`. */
export function toggleLotIdFilter(
  rules: readonly FilterRule[],
  lotId: number,
  now = Date.now(),
): FilterRule[] {
  if (hasLotIdFilter(rules, lotId)) {
    return rules.filter(r => !(isPureLotIdRule(r) && r.lotId === lotId));
  }
  return [...rules, { id: lotIdRuleId(lotId), lotId, createdAt: Math.trunc(now) }];
}

/**
 * Toggle pure `lotId` rules for a group of lots in one update: unhides all of them if every lot is
 * already hidden, otherwise hides every lot in `lotIds` that isn't hidden yet.
 */
export function toggleLotIdFilters(
  rules: readonly FilterRule[],
  lotIds: readonly number[],
  now = Date.now(),
): FilterRule[] {
  const uniqueIds = lotIds.toUnique();
  if (!uniqueIds.length) {
    return [...rules];
  }
  const idSet = new Set(uniqueIds);
  if (uniqueIds.every(id => hasLotIdFilter(rules, id))) {
    return rules.filter(r => !(isPureLotIdRule(r) && r.lotId != null && idSet.has(r.lotId)));
  }
  const createdAt = Math.trunc(now);
  const added: FilterRule[] = [];
  for (const lotId of uniqueIds) {
    if (!hasLotIdFilter(rules, lotId)) {
      added.push({ id: lotIdRuleId(lotId), lotId, createdAt });
    }
  }
  return added.length ? [...rules, ...added] : [...rules];
}

/** Whether `rules` has a pure `itemType` rule matching `type` (case-insensitive). */
export function hasItemTypeFilter(rules: readonly FilterRule[], type: string): boolean {
  const key = normFilterValue(type);
  return Boolean(key) && rules.length > 0 && getPureRuleSets(rules).itemTypes.has(key);
}

/** Add a pure `itemType` rule if one is not already present. */
export function addItemTypeFilter(
  rules: readonly FilterRule[],
  type: string,
  now = Date.now(),
): FilterRule[] {
  const key = normFilterValue(type);
  if (!key || hasItemTypeFilter(rules, key)) {
    return [...rules];
  }
  return [...rules, { id: itemTypeRuleId(key), itemType: key, createdAt: Math.trunc(now) }];
}

/** Remove any pure `itemType` rule matching `type` (case-insensitive). */
export function removeItemTypeFilter(rules: readonly FilterRule[], type: string): FilterRule[] {
  const key = normFilterValue(type);
  if (!key) {
    return [...rules];
  }
  const next = rules.filter(r => !(isPureItemTypeRule(r) && normFilterValue(r.itemType) === key));
  return next.length === rules.length ? [...rules] : next;
}

/** Whether `rules` has a pure `brand` rule matching `brand` (case-insensitive). */
export function hasBrandFilter(rules: readonly FilterRule[], brand: string): boolean {
  const key = normFilterValue(brand);
  return Boolean(key) && rules.length > 0 && getPureRuleSets(rules).brands.has(key);
}

/** Add a pure `brand` rule if one is not already present. */
export function addBrandFilter(
  rules: readonly FilterRule[],
  brand: string,
  now = Date.now(),
): FilterRule[] {
  const clean = brand.trim();
  if (!clean || hasBrandFilter(rules, clean)) {
    return [...rules];
  }
  return [...rules, { id: brandRuleId(clean), brand: clean, createdAt: Math.trunc(now) }];
}

/** Remove any pure `brand` rule matching `brand` (case-insensitive). */
export function removeBrandFilter(rules: readonly FilterRule[], brand: string): FilterRule[] {
  const key = normFilterValue(brand);
  if (!key) {
    return [...rules];
  }
  const next = rules.filter(r => !(isPureBrandRule(r) && normFilterValue(r.brand) === key));
  return next.length === rules.length ? [...rules] : next;
}

/** Whether `rules` has a pure brand + model rule matching `brand` and `model` (case-insensitive). */
export function hasBrandModelFilter(
  rules: readonly FilterRule[],
  brand: string,
  model: string,
): boolean {
  const brandKey = normFilterValue(brand);
  const modelKey = normFilterValue(model);
  if (!brandKey || !modelKey || rules.length === 0) {
    return false;
  }
  return getPureRuleSets(rules).brandModels.has(`${brandKey}\0${modelKey}`);
}

/** Add a pure brand + model rule if one is not already present. */
export function addBrandModelFilter(
  rules: readonly FilterRule[],
  brand: string,
  model: string,
  now = Date.now(),
): FilterRule[] {
  const cleanBrand = brand.trim();
  const cleanModel = model.trim();
  if (!cleanBrand || !cleanModel || hasBrandModelFilter(rules, cleanBrand, cleanModel)) {
    return [...rules];
  }
  return [
    ...rules,
    {
      id: brandModelRuleId(cleanBrand, cleanModel),
      brand: cleanBrand,
      model: cleanModel,
      createdAt: Math.trunc(now),
    },
  ];
}

/** Remove any pure brand + model rule matching `brand` and `model` (case-insensitive). */
export function removeBrandModelFilter(
  rules: readonly FilterRule[],
  brand: string,
  model: string,
): FilterRule[] {
  const brandKey = normFilterValue(brand);
  const modelKey = normFilterValue(model);
  if (!brandKey || !modelKey) {
    return [...rules];
  }
  const next = rules.filter(
    r =>
      !(
        isPureBrandModelRule(r) &&
        normFilterValue(r.brand) === brandKey &&
        normFilterValue(r.model) === modelKey
      ),
  );
  return next.length === rules.length ? [...rules] : next;
}

/** Whether `rules` has a pure `title` rule matching `pattern` (case-insensitive). */
export function hasTitleFilter(rules: readonly FilterRule[], pattern: string): boolean {
  const key = pattern.trim().toLowerCase();
  return (
    Boolean(key) && rules.some(r => isPureTitleRule(r) && r.title!.trim().toLowerCase() === key)
  );
}

/** Add a pure exact-title regex rule if one is not already present. */
export function addExactTitleFilter(
  rules: readonly FilterRule[],
  title: string,
  now = Date.now(),
): FilterRule[] {
  const pattern = exactTitlePattern(title);
  if (!pattern || hasTitleFilter(rules, pattern)) {
    return [...rules];
  }
  return [
    ...rules,
    {
      id: newFilterRuleId(),
      title: pattern,
      createdAt: Math.trunc(now),
    },
  ];
}

/** Remove any pure `title` rule matching `pattern` (case-insensitive). */
export function removeTitleFilter(rules: readonly FilterRule[], pattern: string): FilterRule[] {
  const key = pattern.trim().toLowerCase();
  if (!key) {
    return [...rules];
  }
  const next = rules.filter(r => !(isPureTitleRule(r) && r.title!.trim().toLowerCase() === key));
  return next.length === rules.length ? [...rules] : next;
}

/** Remove any pure exact-title regex rule matching `title` (case-insensitive). */
export function removeExactTitleFilter(rules: readonly FilterRule[], title: string): FilterRule[] {
  const pattern = exactTitlePattern(title);
  return pattern ? removeTitleFilter(rules, pattern) : [...rules];
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/** Split `text` into matched/unmatched segments for highlighting a regex filter. */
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
