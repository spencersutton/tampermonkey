// Normalizes lot_details.description values that differ only in letter case.
//
// Only words that differ between the variants of a group are considered, and
// each must be settled by a rule below (which picks one of the existing
// spellings); groups with any unsettled word are left alone. Dry run (rolled
// back) unless --apply is passed.
//
//   bun scripts/query.ts [--apply] [--verbose]
//   TLX_DB=postgres://localhost:5432/other bun scripts/query.ts
import { parseArgs } from 'node:util';

import { SQL } from 'bun';

const {
  values: { apply, verbose },
} = parseArgs({
  options: {
    apply: { type: 'boolean', default: false },
    verbose: { type: 'boolean', default: false },
  },
});

const ACRONYMS = new Set(['3d', 'btu', 'diy', 'gm', 'hd', 'led', 'pvc', 'psi', 'usb', 'uv', 'uvb']);
const UNIT_ABBREVIATIONS = new Set(['in', 'ft', 'vs']);
const FUNCTION_WORDS = new Set(
  'a an and are as at be by for from in is it its of on or our the their they this to we with you your'.split(
    ' ',
  ),
);
// A trailing "." on these doesn't end a sentence.
const ABBREVIATION = /(?:^|[\d(])(?:in|ft|oz|lbs?|no|vs|etc|approx|e\.g|i\.e)\.$/i;
// Corpus vote: the winning spelling needs this share of mid-sentence uses...
const CORPUS_SHARE = 0.8;
// ...out of at least this many.
const CORPUS_MIN = 5;

const core = (token: string) => /^[^\p{L}\p{N}]*(.*?)[^\p{L}\p{N}]*$/u.exec(token)?.[1] ?? '';
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
const words = (text: string) => text.split(/\s+/).filter(Boolean);
const onlyFirstLetterDiffers = (cores: string[]) => new Set(cores.map(c => c.slice(1))).size === 1;

function startsSentence(prev: string | undefined): boolean {
  return prev === undefined || (/[.!?]["')]*$/.test(prev) && !ABBREVIATION.test(prev));
}

/** Counts how each word is spelled when it isn't starting a sentence. */
function corpusCounts(texts: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const text of texts) {
    const ws = words(text);
    for (let i = 1; i < ws.length; i++) {
      if (!startsSentence(ws[i - 1])) {
        const c = core(ws[i]);
        counts.set(c, (counts.get(c) ?? 0) + 1);
      }
    }
  }
  return counts;
}

type Rule = (cores: string[], prev: string | undefined) => string | undefined;

function makeRules(corpus: Map<string, number>): Record<string, Rule> {
  return {
    acronym: cores => {
      const lower = cores[0].toLowerCase();
      return ACRONYMS.has(lower) || /^\d+k$/.test(lower) || /^[a-z]\d{2}$/.test(lower)
        ? lower.toUpperCase()
        : undefined;
    },
    unit: cores => {
      const lower = cores[0].toLowerCase();
      return UNIT_ABBREVIATIONS.has(lower) ? lower : undefined;
    },
    // Capitalized vs not at a sentence start; doesn't touch inner capitals (HeadLOK).
    sentenceStart: (cores, prev) =>
      startsSentence(prev) && onlyFirstLetterDiffers(cores) ? capitalize(cores[0]) : undefined,
    functionWord: cores => {
      const lower = cores[0].toLowerCase();
      return FUNCTION_WORDS.has(lower) ? lower : undefined;
    },
    // Ordinary word vs stray capitals: how the word is usually written elsewhere.
    // Abstains between brand stylings (Torx/TORX) where neither is all lowercase.
    corpus: cores => {
      if (!cores.some(c => c === c.toLowerCase())) {
        return undefined;
      }
      const counts = cores.map(c => corpus.get(c) ?? 0);
      const total = counts.reduce((a, b) => a + b, 0);
      const best = counts.indexOf(Math.max(...counts));
      return total >= CORPUS_MIN && counts[best] / total >= CORPUS_SHARE ? cores[best] : undefined;
    },
  };
}

interface Resolution {
  canonical?: string;
  decisions: string[];
  unresolved: string[];
}

function resolve(variants: string[], rules: Record<string, Rule>): Resolution {
  const tokenized = variants.map(words);
  const out = tokenized[0].slice();
  const decisions: string[] = [];
  const unresolved: string[] = [];
  if (tokenized.some(ws => ws.length !== out.length)) {
    return { decisions, unresolved: ['(word boundaries differ)'] };
  }
  for (let i = 0; i < out.length; i++) {
    const tokens = [...new Set(tokenized.map(ws => ws[i]))];
    if (tokens.length === 1) {
      continue;
    }
    const cores = tokens.map(core);
    const prev = out[i - 1];
    let chosen: string | undefined;
    for (const [name, rule] of Object.entries(rules)) {
      const form = rule(cores, prev);
      const index = form === undefined ? -1 : cores.indexOf(form);
      if (index !== -1) {
        chosen = tokens[index]!;
        decisions.push(`${tokens.join('/')} → ${chosen} (${name})`);
        break;
      }
    }
    if (chosen === undefined) {
      unresolved.push(tokens.join('/'));
    } else {
      out[i] = chosen;
    }
  }
  if (unresolved.length > 0) {
    return { decisions, unresolved };
  }
  // Rebuild from the first variant so its original whitespace is kept.
  let i = 0;
  const canonical = variants[0].replace(/\S+/g, () => out[i++]);
  return { canonical, decisions, unresolved };
}

const sql = new SQL(
  process.env.TLX_DB ?? process.env.DATABASE_URL ?? 'postgres://localhost:5432/tlx',
);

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
