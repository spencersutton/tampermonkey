// oxlint-disable typescript/dot-notation

// Find nonempty subsets (including equal sets) and zero-match filters across all stored lots.
//
//   bun scripts/query.ts
//   TLX_DB=postgres://localhost:5432/other bun scripts/query.ts
import { SQL } from 'bun';

import { buildRegexes, filterMatches, type FilterTarget } from '../src/shared/filters';

const sql = new SQL(
  process.env['TLX_DB'] ?? process.env['DATABASE_URL'] ?? 'postgres://localhost:5432/tlx',
);

try {
  const words = await sql<{ word: string }[]>`SELECT word FROM filter_words ORDER BY word`;
  const lots = await sql<FilterTarget[]>`
    SELECT lots.title, lot_details.brand FROM lots
    LEFT JOIN lot_details ON lot_details.lot_id = lots.id`;
  const filters = buildRegexes(words.map(row => row.word)).map(filter => ({
    word: filter.word,
    matches: new Set(lots.filter(lot => filterMatches(filter, lot))),
  }));

  const result = [];
  const unmatched = [];
  for (const subset of filters) {
    if (!subset.matches.size) {
      unmatched.push({ word: subset.word });
      continue;
    }
    for (const superset of filters) {
      const sameSize = subset.matches.size === superset.matches.size;
      if (
        (subset.matches.size < superset.matches.size ||
          (sameSize && subset.word < superset.word)) &&
        subset.matches.isSubsetOf(superset.matches)
      ) {
        result.push({
          subset: subset.word,
          matches: subset.matches.size,
          superset: superset.word,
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
