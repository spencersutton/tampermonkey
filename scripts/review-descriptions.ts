// Little web app for reviewing lot_details.description values that differ only
// in letter case: shows each group's variants with differences highlighted
// (plus the rule-based suggestion from description-case.ts, if any) and
// rewrites every variant to the one you pick.
//
//   bun scripts/review-descriptions.ts [--port 4321]
import { parseArgs } from 'node:util';

import { connect, corpusCounts, makeRules, resolve } from './description-case';

const {
  values: { port },
} = parseArgs({ options: { port: { type: 'string', default: '4321' } } });

const sql = connect();

interface Group {
  key: string;
  variants: { text: string; count: number }[];
  suggestion: { text: string; decisions: string[] } | null;
  unresolved: string[];
}

// Building the corpus takes seconds, and choices here barely change it.
const rulesPromise = (async () => {
  const texts: { description: string }[] =
    await sql`SELECT DISTINCT description FROM lot_details WHERE description IS NOT NULL`;
  return makeRules(corpusCounts(texts.map(t => t.description)));
})();

async function loadGroups(): Promise<Group[]> {
  const ruleset = await rulesPromise;
  const rows: { key: string; texts: string[]; counts: number[] }[] = await sql`
    SELECT key, array_agg(description ORDER BY n DESC, description) AS texts,
           array_agg(n ORDER BY n DESC, description) AS counts
    FROM (
      SELECT lower(description) AS key, description, count(*)::int AS n
      FROM lot_details WHERE description IS NOT NULL
      GROUP BY description
    ) d
    GROUP BY key
    HAVING count(*) > 1
    ORDER BY key`;
  return rows.map(({ key, texts: variants, counts }) => {
    const { canonical, decisions, unresolved } = resolve(variants, ruleset);
    return {
      key,
      variants: variants.map((text, i) => ({ text, count: counts[i] ?? 0 })),
      suggestion: canonical === undefined ? null : { text: canonical, decisions },
      unresolved,
    };
  });
}

const server = Bun.serve({
  port: Number(port),
  routes: {
    '/': new Response(Bun.file(new URL('review-descriptions.html', import.meta.url))),
    '/api/groups': async () => Response.json(await loadGroups()),
    '/api/choose': {
      POST: async req => {
        const { key, choice } = (await req.json()) as { key: string; choice: string };
        const [check]: { ok: boolean }[] = await sql`SELECT lower(${choice}) = ${key} AS ok`;
        if (!check.ok) {
          return Response.json(
            { error: 'Choice must match the group ignoring case' },
            { status: 400 },
          );
        }
        const result = await sql`
          UPDATE lot_details SET description = ${choice}
          WHERE lower(description) = ${key} AND description <> ${choice}`;
        return Response.json({ updated: result.count });
      },
    },
  },
});

console.log(`Reviewing descriptions at ${server.url}`);
