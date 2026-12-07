// Normalizes lot_details.description values that differ only in letter case,
// using the rules in description-case.ts; groups with any unsettled word are
// left alone. Dry run (rolled back) unless --apply is passed. See also
// scripts/review-descriptions.ts to review groups by hand.
//
//   bun scripts/query.ts [--apply] [--verbose]
//   TLX_DB=postgres://localhost:5432/other bun scripts/query.ts
import { parseArgs } from 'node:util';

import { connect, corpusCounts, makeRules, resolve } from './description-case';

const {
  values: { apply, verbose },
} = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
  },
});

const sql = connect();

try {
  const texts: { description: string }[] =
    await sql`SELECT DISTINCT description FROM lot_details WHERE description IS NOT NULL`;
  const rules = makeRules(corpusCounts(texts.map(t => t.description)));

  const groups: { variants: string[] }[] = await sql`
    SELECT array_agg(DISTINCT description) AS variants
    FROM lot_details
    WHERE description IS NOT NULL
    GROUP BY lower(description)
    HAVING count(DISTINCT description) > 1`;

  const plan: string[] = [];
  let skipped = 0;
  for (const { variants } of groups) {
    const { canonical, decisions, unresolved } = resolve(variants, rules);
    if (canonical === undefined) {
      skipped++;
      if (verbose) {
        console.log(`✗ unresolved: ${unresolved.join(', ')}`);
      }
    } else {
      plan.push(canonical);
      const synthesized = variants.includes(canonical) ? '' : ' [new combination]';
      console.log(`✓ ${decisions.join('; ')}${synthesized}`);
    }
  }
  console.log(`\n${plan.length} groups resolvable, ${skipped} left alone`);

  const rollback = new Error('Intentional rollback');
  try {
    await sql.begin(async tx => {
      let updated = 0;
      for (const canonical of plan) {
        const result = await tx`
          UPDATE lot_details SET description = ${canonical}
          WHERE lower(description) = lower(${canonical}) AND description <> ${canonical}`;
        updated += result.count;
      }
      console.log(`${updated} rows updated`);
      if (!apply) {
        throw rollback;
      }
    });
    console.log('Committed');
  } catch (error) {
    if (error !== rollback) {
      throw error;
    }
    console.log('Dry run: rolled back (pass --apply to commit)');
  }
} finally {
  await sql.close();
}
