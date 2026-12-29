// Force the item type classifier to label all currently untyped open lots
// (flushing partial batches immediately instead of waiting for BATCH_WINDOW).
// Loads the repo root .env automatically when present.
//
//   bun scripts/label-types.ts
//   bun scripts/label-types.ts --db postgres://opc@localhost:5432/tlx
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';

import '../src/shared/monkeypatch';
import '../src/shared/globals';
import { DEFAULT_MODEL, DEFAULT_URL, Labeller } from '../src/server/itemtypes';
import { DEFAULT_DB_URL, Store } from '../src/server/store';

const ENV_FILE = join(new URL('../', import.meta.url).pathname, '.env');
if (existsSync(ENV_FILE)) {
  process.loadEnvFile(ENV_FILE);
}

const env = (name: string) => process.env[name];
const DEFAULT_DB = env('TLX_DB') ?? env('DATABASE_URL') ?? DEFAULT_DB_URL;

const HELP = `Usage: bun scripts/label-types.ts [options]

Force the item type classifier to run immediately on all untyped open lots
with fetched lot_details, flushing partial batches without waiting 15 minutes.
Loads .env from the repo root automatically when present.

Options:
  --db URL           PostgreSQL connection URL (or TLX_DB / DATABASE_URL; default ${DEFAULT_DB_URL})
  --llm-key KEY      API key for the LLM (or TLX_LLM_KEY; required)
  --llm-url URL      OpenAI-compatible API base URL (or TLX_LLM_URL; default ${DEFAULT_URL})
  --llm-model MODEL  model for item types (or TLX_LLM_MODEL; default ${DEFAULT_MODEL})
  -h, --help         Show this help
`;

function fail(message: string): never {
  console.error(`label-types: ${message}`);
  process.exit(2);
}

const { values: args } = parseArgs({
  options: {
    db: { type: 'string', default: DEFAULT_DB },
    'llm-key': { type: 'string' },
    'llm-url': { type: 'string' },
    'llm-model': { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (args.help) {
  console.log(HELP);
  process.exit(0);
}

const llmKey = args['llm-key'] ?? env('TLX_LLM_KEY');
if (!llmKey) {
  fail('set --llm-key or TLX_LLM_KEY.');
}

const llmUrl = args['llm-url'] ?? env('TLX_LLM_URL') ?? DEFAULT_URL;
const llmModel = args['llm-model'] ?? env('TLX_LLM_MODEL') ?? DEFAULT_MODEL;

const store = await Store.open(args.db);
try {
  const labeller = new Labeller(store, llmKey, llmUrl, llmModel);
  const retry = await labeller.labelAll({ flush: true });
  if (retry) {
    process.exitCode = 1;
  }
} finally {
  await store.close();
}
