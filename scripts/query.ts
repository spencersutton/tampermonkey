// Scratchpad for running SQL against the tlx database and playing with the result.
//
//   bun scripts/query.ts
//   TLX_DB=postgres://localhost:5432/other bun scripts/query.ts
import { SQL } from 'bun';

const sql = new SQL(
  process.env.TLX_DB ?? process.env.DATABASE_URL ?? 'postgres://localhost:5432/tlx',
);

try {
  const rows: Record<string, unknown>[] = await sql`SELECT * FROM lot_details`;

  console.log(`${rows.length} rows`);
  console.table(rows.slice(0, 20));
} finally {
  await sql.close();
}
