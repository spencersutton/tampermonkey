// Scratchpad for running SQL against the tlx database and playing with the result.
//
//   bun scripts/query.ts
//   TLX_DB=postgres://localhost:5432/other bun scripts/query.ts
import { SQL } from 'bun';

const isLetter = (ch: string) => ch.toLowerCase() !== ch.toUpperCase();

// Share of letters that are uppercase (0 when there are no letters).
function upperRatio(s: string): number {
  const letters = Array.from(s).filter(isLetter);
  if (letters.length === 0) {
    return 0;
  }
  return letters.filter(ch => ch !== ch.toLowerCase()).length / letters.length;
}

// Ties keep the earlier value.
const mostUppercase = (values: string[]): string =>
  values.reduce((best, v) => (upperRatio(v) > upperRatio(best) ? v : best));

const sql = new SQL(
  process.env.TLX_DB ?? process.env.DATABASE_URL ?? 'postgres://localhost:5432/tlx',
);

try {
  const rows: {
    lb: string;
    b: string[];
  }[] = await sql`select
	LOWER(description) as lb,
	array_agg(distinct description) as b
from
	lot_details ld
group by
	lb
having
	count(distinct description) > 1
`;

  console.log(`${rows.length} rows`);
  const rollback = new Error('Intentional rollback');
  try {
    await sql.begin(async tx => {
      for (const row of rows) {
        const best = mostUppercase(row.b);
        for (const other of row.b) {
          if (other !== best) {
            console.log(`${best}\n${other}\n`);
          }
        }
      }
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) {
      throw error;
    }
    console.log('Transaction rolled back');
  }
} finally {
  await sql.close();
}
