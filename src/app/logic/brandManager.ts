import type { Brand, BrandDirectory } from '../../shared/brands';

export const nameKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, ' ');
const spelling = (name: string) => nameKey(name).replace(/[^\p{L}\p{N}]/gu, '');

export function indexBrands(data: BrandDirectory) {
  const byId = new Map(data.brands.map(brand => [brand.id, brand]));
  const names = new Map(data.brands.map(brand => [nameKey(brand.display), brand]));
  const similar = Map.groupBy(data.brands, brand => spelling(brand.name));
  const aliases = new Map(data.aliases.map(alias => [nameKey(alias.source), alias.target]));
  const rules = Map.groupBy(data.rules, rule => nameKey(rule.source));
  const sources = new Map(data.sources.map(row => [nameKey(row.source), row]));
  function include(source: string) {
    const key = nameKey(source);
    if (!sources.has(key)) {
      sources.set(key, { source, open: 0, total: 0, pinned: 0, unresolved: 0, targets: [] });
    }
  }
  for (const mapping of data.aliases) {
    include(mapping.source);
  }
  for (const mapping of data.rules) {
    include(mapping.source);
  }
  for (const brand of data.brands) {
    include(brand.display);
  }
  const rows = Array.from(sources, ([key, row]) => {
    const alias = aliases.get(key);
    const matches = rules.get(key) ?? [];
    const exact = names.get(key);
    const current = alias ?? exact?.id;
    const suggestions = (similar.get(spelling(key)) ?? []).filter(
      brand => brand.id !== current && !aliases.has(nameKey(brand.display)),
    );
    const choices = new Set([
      ...row.targets,
      ...matches.map(rule => rule.target),
      ...suggestions.map(brand => brand.id),
    ]);
    if (current) {
      choices.add(current);
    }
    const options = Array.from(choices, id => byId.get(id)).filter((brand): brand is Brand =>
      Boolean(brand),
    );
    const mapped = Boolean(alias) || Boolean(matches.length) || Boolean(row.pinned);
    const suspicious =
      /\uFFFD|Ã.|â€|&(?:amp|quot|#\d+);|\b(?:model|quantity|brand)\s*:|https?:\/\/|^n\/a\.|[,;].*[,;]|\ba brand of\b/i.test(
        key,
      ) || key.length > 40;
    let issue = '';
    if (row.unresolved) {
      issue = `${row.unresolved} unresolved`;
    } else if (row.total > row.pinned && !alias && !matches.length) {
      if (suspicious) {
        issue = 'Check spelling';
      } else if (suggestions.length) {
        issue = 'Possible duplicate';
      }
    }
    const profile = current ? byId.get(current) : undefined;
    return {
      ...row,
      key,
      alias,
      rules: matches,
      duplicate: suggestions.length === 1 ? suggestions[0] : undefined,
      options,
      mapped,
      issue,
      profile,
      search: [key, ...options.map(brand => nameKey(brand.display))].join('\n'),
    };
  });
  const review = rows
    .filter(row => row.issue)
    .toSorted((left, right) => right.unresolved - left.unresolved);
  return {
    byId,
    byKey: new Map(rows.map(row => [row.key, row])),
    rows,
    groups: {
      Review: review,
      All: rows,
      Unrated: rows.filter(row => row.profile?.rating === null && !row.alias),
      Mapped: rows.filter(row => row.mapped),
    },
  };
}

export type BrandRow = ReturnType<typeof indexBrands>['rows'][number];
export type BrandGroup = keyof ReturnType<typeof indexBrands>['groups'];

export function spellingRow(row: BrandRow, selected: Brand, byKey: Map<string, BrandRow>) {
  const exact = byKey.get(nameKey(selected.display));
  return exact?.total ? exact : (byKey.get(nameKey(selected.name)) ?? exact ?? row);
}

export function mappingChoices(
  row: BrandRow,
  selected: Brand | undefined,
  byKey: Map<string, BrandRow>,
) {
  const choices: { source: string; target: Brand; count: number }[] = [];
  const automatic = selected === row.profile;
  const other = automatic ? row.duplicate : selected;
  if (!other || row.rules.length || (automatic && (row.alias || row.unresolved || !row.profile))) {
    return choices;
  }
  const alternate = byKey.get(nameKey(other.display));
  if (!alternate || alternate.alias || alternate.key === row.key) {
    return choices;
  }
  if (row.total) {
    choices.push({ source: row.source, target: other, count: row.total - row.pinned });
  }
  if (
    row.profile &&
    !row.alias &&
    !row.unresolved &&
    alternate.total &&
    !alternate.rules.length &&
    !alternate.unresolved
  ) {
    choices.push({
      source: alternate.source,
      target: row.profile,
      count: alternate.total - alternate.pinned,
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
