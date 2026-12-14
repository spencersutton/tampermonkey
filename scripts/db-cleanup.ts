// oxlint-disable typescript/dot-notation

import { parseArgs } from 'node:util';

// Scratchpad for running SQL against the tlx database and playing with the result.
//
//   bun scripts/db-cleanup.ts
//   bun scripts/db-cleanup.ts --log-sql
//   TLX_DB=postgres://localhost:5432/other bun scripts/db-cleanup.ts
import { SQL } from 'bun';

const { values: args } = parseArgs({ options: { 'log-sql': { type: 'boolean' } } });

const sql = new SQL(
  process.env['TLX_DB'] ?? process.env['DATABASE_URL'] ?? 'postgres://localhost:5432/tlx',
);

// With --log-sql, every query logs its SQL ($n placeholders) and parameters before running.
const logged =
  (db: SQL) =>
  (strings: TemplateStringsArray, ...values: unknown[]) => {
    if (args['log-sql']) {
      console.log(
        strings.reduce((acc, part, i) => `${acc}$${i}${part}`),
        values,
      );
    }
    return db(strings, ...values);
  };

const brands = ['Dreo', 'Heat Storm', 'Living Zone', 'Handy Heater', 'Eagle Peak'] as const;
const attrs = [
  ['Ceramic\\y.+\\yHeater', 'Heater Type', 'Ceramic'],
  ['Infrared\\y.+\\yHeater', 'Heater Type', 'Infrared'],
  ['Convection\\y.+\\yHeater', 'Heater Type', 'Convection'],
  ['Forced Air\\y.+\\yHeater', 'Heater Type', 'Forced Air'],
  ['Ultrasonic\\y.+\\yHumidifier', 'Humidification Method', 'Ultrasonic'],
  ['Humidifier\\y.+\\yUltrasonic', 'Humidification Method', 'Ultrasonic'],
] as const;

try {
  await sql.begin(async txn => {
    const tx = logged(txn);
    let changed = 0;

    const result =
      await tx`UPDATE live_lots ll SET title = regexp_replace(title, '\s+$','') WHERE title ~ '\s+$'`;
    if (result.length !== 0) {
      console.table(result);
    }
    changed += result.length;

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

    const localBrandUpdates = [
      'Parachute for Target',
      'The Hollister Collection at Target',
      'Figmint',
      'Threshold',
      'Casaluna',
      'Gigglescape',
      'Pillowfort',
    ];
    for (const brand of localBrandUpdates) {
      const rows1 = await tx`UPDATE live_lots ll
        SET brand = ${brand}
        WHERE title ~ ('\\s*-\\s*' || ${brand} || '$') AND (brand IS NULL OR brand = 'NA')
        RETURNING OLD.brand, NEW.brand as new_brand`;
      if (rows1.length !== 0) {
        console.table(rows1);
      }

      const rows2 = await tx`UPDATE live_lots ll
        SET title = regexp_replace(title, '\\s*-\\s*' || ${brand} || '$', '')
        WHERE title ~ ('\\s*-\\s*' || ${brand} || '$') AND (brand IS NULL OR brand = 'NA')
        RETURNING OLD.title, NEW.title as new_title`;
      if (rows2.length !== 0) {
        console.table(rows2);
      }
    }

    console.log(`Rows changed: ${changed}`);
  });
} finally {
  await sql.close();
}
