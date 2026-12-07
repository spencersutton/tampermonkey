// oxlint-disable typescript/dot-notation

// Scratchpad for running SQL against the tlx database and playing with the result.
//
//   bun scripts/query.ts
//   TLX_DB=postgres://localhost:5432/other bun scripts/query.ts
import { SQL } from 'bun';

const sql = new SQL(
  process.env['TLX_DB'] ?? process.env['DATABASE_URL'] ?? 'postgres://localhost:5432/tlx',
);

try {
  const rows: unknown[] = await sql``;

  console.log(`${rows.length} rows`);
  const rollback = new Error('Intentional rollback');
  try {
    // oxlint-disable-next-line no-unused-vars
    await sql.begin(async _tx => {
      // Do something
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
