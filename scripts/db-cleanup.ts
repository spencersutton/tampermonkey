// oxlint-disable typescript/dot-notation

// Scratchpad for running SQL against the tlx database and playing with the result.
//
//   bun scripts/query.ts
//   TLX_DB=postgres://localhost:5432/other bun scripts/query.ts
import { SQL } from 'bun';

const sql = new SQL(
  process.env['TLX_DB'] ?? process.env['DATABASE_URL'] ?? 'postgres://localhost:5432/tlx',
);

const brands = ['Living Zone', 'Handy Heater', 'Eagle Peak'] as const;
const attrs = [
  ['Ceramic\\y.+\\yHeater', 'Heater Type', 'Ceramic'],
  ['Infrared\\y.+\\yHeater', 'Heater Type', 'Infrared'],
  ['Convection\\y.+\\yHeater', 'Heater Type', 'Convection'],
] as const;

try {
  await sql.begin(async tx => {
    let changed = 0;
    for (const brand of brands) {
      const rows = await tx`UPDATE live_lots SET brand = ${brand} 
        WHERE brand ILIKE ${brand} and brand != ${brand} 
        RETURNING OLD.brand, NEW.brand as new_brand`;
      if (rows.length !== 0) {
        console.table(rows);
      }
      changed += rows.length;
    }

    for (const [regex, name, value] of attrs) {
      const rows = await tx`WITH f AS (
          SELECT DISTINCT brand, model
          FROM live_lots ll
          WHERE ll.title ~* ${regex} AND brand IS NOT NULL AND model IS NOT NULL
        )
        INSERT INTO manual_attrs (brand, model, name, value)
        SELECT brand, model, ${name}, ${value}
        FROM f ON CONFLICT DO NOTHING
        RETURNING brand, model, name, value;`;
      changed += rows.length;
      if (rows.length !== 0) {
        console.table(rows);
      }
    }

    const brand_model = [['DuraHeat', 'EUH5000', 'Heater Type', 'Forced Air']] as const;
    for (const [brand, model, name, value] of brand_model) {
      let rows = await tx`INSERT INTO manual_attrs (brand, model, name, value)
        VALUES (${brand}, ${model}, ${name}, ${value})
        ON CONFLICT DO NOTHING
        RETURNING brand, model, name, value;`;
      if (rows.length !== 0) {
        console.table(rows);
      }
      changed += rows.length;
    }
    console.log(`Rows changed: ${changed}`);
  });
} finally {
  await sql.close();
}
