// oxlint-disable typescript/dot-notation

// Find nonempty subsets (including equal sets) and zero-match filters across all stored lots.
//
//   bun scripts/query.ts
//   TLX_DB=postgres://localhost:5432/other bun scripts/query.ts
import { SQL } from 'bun';

import {
  compileFilterRule,
  filterRuleMatches,
  formatRuleLabel,
  type FilterRule,
  type FilterTarget,
} from '../src/shared/filters';

const sql = new SQL(
  process.env['TLX_DB'] ?? process.env['DATABASE_URL'] ?? 'postgres://localhost:5432/tlx',
);

try {
  const rows = await sql<
    {
      id: string;
      title: string | null;
      description: string | null;
      brand: string | null;
      model: string | null;
      item_type: string | null;
      condition: string | null;
      category: string | null;
      location: string | null;
      lot_id: string | number | null;
    }[]
  >`SELECT id, title, description, brand, model, item_type, condition, category, location, lot_id FROM filters ORDER BY id`;

  const rules: FilterRule[] = rows.map(r => ({
    id: r.id,
    ...(r.title ? { title: r.title } : {}),
    ...(r.description ? { description: r.description } : {}),
    ...(r.brand ? { brand: r.brand } : {}),
    ...(r.model ? { model: r.model } : {}),
    ...(r.item_type ? { itemType: r.item_type } : {}),
    ...(r.condition ? { condition: r.condition } : {}),
    ...(r.category ? { category: r.category } : {}),
    ...(r.location ? { location: r.location } : {}),
    ...(r.lot_id !== null ? { lotId: Number(r.lot_id) } : {}),
  }));

  const lots = await sql<
    {
      id: string | number;
      title: string;
      description: string | null;
      brand: string | null;
      model: string | null;
      item_type: string | null;
      condition: string | null;
      category: string | null;
      category_value: string | null;
      location: string | null;
    }[]
  >`SELECT id, title, description, brand, model, item_type, condition, category, category_value, location FROM all_lots_view`;

  const targets: FilterTarget[] = lots.map(l => ({
    id: Number(l.id),
    title: l.title,
    description: l.description,
    brand: l.brand,
    model: l.model,
    itemType: l.item_type,
    condition: l.condition,
    categoryLabel: l.category,
    categoryValue: l.category_value,
    siteCategoryLabel: l.category,
    siteCategoryValue: l.category_value,
    location: l.location,
  }));

  const filters = rules.map((rule, i) => {
    const compiled = compileFilterRule(rule, i);
    const label = formatRuleLabel(rule);
    return {
      label,
      matches: new Set(targets.filter(lot => filterRuleMatches(compiled, lot))),
    };
  });

  const result = [];
  const unmatched = [];
  for (const subset of filters) {
    if (!subset.matches.size) {
      unmatched.push({ filter: subset.label });
      continue;
    }
    for (const superset of filters) {
      const sameSize = subset.matches.size === superset.matches.size;
      if (
        (subset.matches.size < superset.matches.size ||
          (sameSize && subset.label < superset.label)) &&
        subset.matches.isSubsetOf(superset.matches)
      ) {
        result.push({
          subset: subset.label,
          matches: subset.matches.size,
          superset: superset.label,
          total: superset.matches.size,
        });
      }
    }
  }
  console.log('Subsets:');
  console.table(result);
  console.log('No matches:');
  console.table(unmatched);
} finally {
  await sql.close();
}
