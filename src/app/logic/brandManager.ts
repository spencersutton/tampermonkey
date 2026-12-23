import type {
  Brand,
  BrandDirectory,
  BrandRateResult,
  BrandRule,
  BrandSource,
} from '../../shared/brands';

export const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');
const spelling = (name: string) => nameKey(name).replace(/[^\p{L}\p{N}]/gu, '');

export const BRAND_GROUPS = ['Review', 'All', 'Unrated', 'Mapped'] as const;
export type BrandGroup = (typeof BRAND_GROUPS)[number];

const SUSPICIOUS_RE =
  /\uFFFD|Ã.|â€|&(?:amp|quot|#\d+);|\b(?:model|quantity|brand)\s*:|https?:\/\/|^n\/a\.|[,;].*[,;]|\ba brand of\b/i;

export interface BrandAliasInfo {
  source: string;
  open: number;
  total: number;
  pinned: number;
}

export interface BrandRow {
  kind: 'brand' | 'spelling';
  key: string;
  label: string;
  source: string;
  open: number;
  total: number;
  pinned: number;
  unresolved: number;
  profile: Brand | undefined;
  aliases: BrandAliasInfo[];
  rules: BrandRule[];
  duplicate: Brand | undefined;
  options: Brand[];
  mapped: boolean;
  issue: string;
  search: string;
}

export function parseBrandsUrl(search: string): {
  tab: BrandGroup;
  hasTab: boolean;
  q: string;
  brand: string;
} {
  const params = new URLSearchParams(search);
  const rawTab = params.get('tab')?.trim().toLowerCase() ?? '';
  const matchedTab = BRAND_GROUPS.find(g => g.toLowerCase() === rawTab);
  return {
    tab: matchedTab ?? 'Review',
    hasTab: Boolean(matchedTab),
    q: params.get('q') ?? '',
    brand: params.get('brand') ?? '',
  };
}

export function brandsPageHref(state: { tab: BrandGroup; q: string; brand: string }): string {
  const params = new URLSearchParams();
  if (state.tab !== 'Review') {
    params.set('tab', state.tab);
  }
  const q = state.q.trim();
  if (q) {
    params.set('q', q);
  }
  const brand = state.brand.trim();
  if (brand) {
    params.set('brand', brand);
  }
  const qs = params.toString();
  return qs ? `/brands?${qs}` : '/brands';
}

export function indexBrands(data: BrandDirectory) {
  const byId = new Map(data.brands.map(brand => [brand.id, brand]));
  const aliasesBySource = new Map(data.aliases.map(alias => [nameKey(alias.source), alias]));
  const incoming = Map.groupBy(data.aliases, alias => alias.target);
  const rulesBySource = Map.groupBy(data.rules, rule => nameKey(rule.source));
  const sourcesByKey = new Map(data.sources.map(row => [nameKey(row.source), row]));

  const aliasToBrand = new Map<string, string>();
  for (const alias of data.aliases) {
    const target = byId.get(alias.target);
    if (target) {
      aliasToBrand.set(nameKey(alias.source), nameKey(target.display));
    }
  }

  // Exclude legacy zombie rows in `brands` that have already been aliased away with 0 remaining lots.
  const activeBrands = data.brands.filter(brand => {
    const key = nameKey(brand.display);
    const aliased = aliasesBySource.get(key);
    return !aliased || aliased.target === brand.id || (brand.total ?? 0) > 0;
  });

  const similar = Map.groupBy(activeBrands, brand => spelling(brand.name));
  const brandKeys = new Set<string>();
  const rows: BrandRow[] = [];

  for (const brand of activeBrands) {
    const key = nameKey(brand.display);
    brandKeys.add(key);
    const raw = sourcesByKey.get(key);
    const matches = rulesBySource.get(key) ?? [];
    const open = brand.open ?? raw?.open ?? 0;
    const total = brand.total ?? raw?.total ?? 0;
    const pinned = brand.pinned ?? raw?.pinned ?? 0;
    const unresolved = raw?.unresolved ?? 0;
    const aliases: BrandAliasInfo[] = (incoming.get(brand.id) ?? [])
      .map(item => {
        const s = sourcesByKey.get(nameKey(item.source));
        return {
          source: item.source,
          open: s?.open ?? 0,
          total: s?.total ?? 0,
          pinned: s?.pinned ?? 0,
        };
      })
      .toSorted((a, b) => b.total - a.total || a.source.localeCompare(b.source));

    const suggestions = (similar.get(spelling(brand.name)) ?? []).filter(
      other =>
        other.id !== brand.id &&
        !aliasesBySource.has(nameKey(other.display)) &&
        !(brand.display !== brand.name && nameKey(other.name) === nameKey(brand.name)),
    );
    const choices = new Set<number>([
      brand.id,
      ...(raw?.targets ?? []),
      ...matches.map(rule => rule.target),
      ...suggestions.map(other => other.id),
    ]);
    const options = Array.from(choices, id => byId.get(id)).filter((item): item is Brand =>
      Boolean(item),
    );
    const suspicious = SUSPICIOUS_RE.test(key) || key.length > 40;
    let issue = '';
    if (unresolved) {
      issue = `${unresolved} unresolved`;
    } else if (total > pinned && !matches.length) {
      if (suspicious) {
        issue = 'Check spelling';
      } else if (suggestions.length) {
        issue = 'Possible duplicate';
      }
    }
    const mapped = aliases.length > 0 || matches.length > 0 || pinned > 0;
    rows.push({
      kind: 'brand',
      key,
      label: brand.display,
      source: brand.display,
      open,
      total,
      pinned,
      unresolved,
      profile: brand,
      aliases,
      rules: matches,
      duplicate: suggestions.length === 1 ? suggestions[0] : undefined,
      options,
      mapped,
      issue,
      search: [
        key,
        ...aliases.map(item => nameKey(item.source)),
        ...options.map(item => nameKey(item.display)),
      ].join('\n'),
    });
  }

  // Include ambiguous / rule-based raw spellings that are not themselves a canonical brand.
  const spellingSources = new Map<string, BrandSource>(sourcesByKey);
  for (const rule of data.rules) {
    const key = nameKey(rule.source);
    if (!spellingSources.has(key)) {
      spellingSources.set(key, {
        source: rule.source,
        open: 0,
        total: 0,
        unresolved: 0,
        pinned: 0,
        targets: [],
      });
    }
  }
  for (const [key, raw] of spellingSources) {
    if (brandKeys.has(key)) {
      continue;
    }
    const matches = rulesBySource.get(key) ?? [];
    if (!raw.unresolved && !matches.length) {
      continue;
    }
    const suggestions = (similar.get(spelling(key)) ?? []).filter(
      other => !aliasesBySource.has(nameKey(other.display)),
    );
    const choices = new Set<number>([
      ...raw.targets,
      ...matches.map(rule => rule.target),
      ...suggestions.map(other => other.id),
    ]);
    const options = Array.from(choices, id => byId.get(id)).filter((item): item is Brand =>
      Boolean(item),
    );
    const mapped = matches.length > 0 || raw.pinned > 0;
    const issue = raw.unresolved ? `${raw.unresolved} unresolved` : '';
    rows.push({
      kind: 'spelling',
      key,
      label: raw.source,
      source: raw.source,
      open: raw.open,
      total: raw.total,
      pinned: raw.pinned,
      unresolved: raw.unresolved,
      profile: undefined,
      aliases: [],
      rules: matches,
      duplicate: undefined,
      options,
      mapped,
      issue,
      search: [key, ...options.map(item => nameKey(item.display))].join('\n'),
    });
  }

  rows.sort((a, b) => b.open - a.open || b.total - a.total || a.label.localeCompare(b.label));
  const byKey = new Map(rows.map(row => [row.key, row]));
  const review = rows
    .filter(row => row.issue)
    .toSorted(
      (left, right) =>
        right.unresolved - left.unresolved || right.open - left.open || right.total - left.total,
    );

  function resolveRow(raw: string): BrandRow | undefined {
    const key = nameKey(raw);
    if (!key) {
      return undefined;
    }
    const direct = byKey.get(key);
    if (direct) {
      return direct;
    }
    const targetKey = aliasToBrand.get(key);
    return targetKey ? byKey.get(targetKey) : undefined;
  }

  return {
    byId,
    byKey,
    aliasToBrand,
    resolveRow,
    rows,
    groups: {
      Review: review,
      All: rows,
      Unrated: rows.filter(row => row.kind === 'brand' && row.profile?.rating === null),
      Mapped: rows.filter(row => row.mapped),
    },
  };
}

export function matchedAlias(row: BrandRow, filter: string): string | undefined {
  if (!filter || row.key.includes(filter)) {
    return undefined;
  }
  return row.aliases.find(alias => nameKey(alias.source).includes(filter))?.source;
}

export function mappingChoices(
  row: BrandRow,
  other: Brand | undefined,
  byKey: Map<string, BrandRow>,
) {
  const choices: { source: string; target: Brand; count: number }[] = [];
  if (!other || row.rules.length) {
    return choices;
  }
  const alternate = byKey.get(nameKey(other.display));
  if (!alternate || alternate.key === row.key) {
    return choices;
  }
  // Forward: merge `row` into `other` (allowed for spellings or unqualified canonical brands).
  if (!row.profile || row.profile.display === row.profile.name) {
    choices.push({ source: row.source, target: other, count: row.total });
  }
  // Reverse: merge `other` into `row` (allowed when `row` is an active canonical brand and `other` is unqualified with no rules/unresolved).
  if (
    row.profile &&
    !row.unresolved &&
    other.display === other.name &&
    !alternate.rules.length &&
    !alternate.unresolved
  ) {
    choices.push({
      source: alternate.source,
      target: row.profile,
      count: alternate.total,
    });
  }
  return choices;
}

export function brandMatches(brands: Brand[], query: string) {
  const key = nameKey(query);
  const compact = spelling(key);
  if (!key) {
    return [];
  }
  return brands
    .filter(
      brand =>
        nameKey(brand.display).includes(key) ||
        (compact && spelling(brand.display).includes(compact)),
    )
    .toSorted((left, right) => left.display.length - right.display.length)
    .slice(0, 8);
}

export function formatBrandRateOutcome(
  result: BrandRateResult,
  brandName?: string,
): { error?: string; notice?: string } {
  if (brandName) {
    if (result.error) {
      return { error: `Couldn’t rate ${brandName}: ${result.error}` };
    }
    if (result.total === 0) {
      return { notice: `${brandName} is already rated.` };
    }
    if (result.rated > 0) {
      return { notice: `Rated ${brandName}.` };
    }
    if (result.skipped > 0) {
      return { notice: `Skipped ${brandName} (ambiguous).` };
    }
    return { notice: `No rating returned for ${brandName}.` };
  }
  if (result.error) {
    if (result.rated > 0) {
      const noun = result.total === 1 ? 'brand' : 'brands';
      return {
        error: `Rated ${result.rated} of ${result.total} ${noun} before stopping: ${result.error}`,
      };
    }
    return { error: `Brand rating failed: ${result.error}` };
  }
  if (result.total === 0) {
    return { notice: 'No unrated brands on open lots.' };
  }
  const noun = result.total === 1 ? 'brand' : 'brands';
  const skipped = result.skipped ? ` (${result.skipped} skipped as ambiguous)` : '';
  return { notice: `Rated ${result.rated} of ${result.total} ${noun}${skipped}.` };
}

export function toggleLotSelection(
  current: ReadonlySet<number>,
  ids: readonly number[],
  id: number,
  anchor: number | undefined,
  shift: boolean,
) {
  const next = new Set(current);
  const select = !current.has(id);
  const start = shift && anchor !== undefined ? ids.indexOf(anchor) : -1;
  const end = ids.indexOf(id);
  const range =
    start >= 0 && end >= 0 ? ids.slice(Math.min(start, end), Math.max(start, end) + 1) : [id];
  for (const item of range) {
    if (select) {
      next.add(item);
    } else {
      next.delete(item);
    }
  }
  return next;
}
