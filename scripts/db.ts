// Backup and restore the tlx PostgreSQL database using pg_dump / pg_restore.
//
//   npm run db:backup
//   npm run db:backup -- my-backup.dump
//   npm run db:backup -- --table closed_lots
//   npm run db:restore                          # restores latest <db>-*.dump after confirmation
//   npm run db:restore -- tlx-2026-12-08.dump --yes
//   bun scripts/db.ts list
import { existsSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';

const env = (name: string) => process.env[name];
const DEFAULT_DB_URL = 'postgres://localhost:5432/tlx';
const REPO = new URL('../', import.meta.url).pathname;
const PG_BIN_DIR = '/opt/homebrew/opt/postgresql@19/bin';
const DEFAULT_DB = env('TLX_DB') ?? env('DATABASE_URL') ?? DEFAULT_DB_URL;

const HELP = `Usage: bun scripts/db.ts <command> [file] [options]

Commands:
  backup [file]    Dump the database to a custom-format .dump file
                   (default: <db>-YYYY-MM-DD.dump in repo root)
  restore [file]   Restore a .dump file into the database
                   (default: latest <db>-*.dump in repo root)
  list             List .dump files in the repo root

Options:
  --db URL         PostgreSQL connection URL (or TLX_DB / DATABASE_URL; default ${DEFAULT_DB_URL})
  -t, --table NAME Back up or restore only this table (repeatable)
  -y, --yes        Skip confirmation prompt on restore
  -h, --help       Show this help
`;

function fail(message: string): never {
  console.error(`db: ${message}`);
  process.exit(1);
}

function findPgTool(name: 'pg_dump' | 'pg_restore'): string {
  const homebrew = join(PG_BIN_DIR, name);
  if (existsSync(homebrew)) {
    return homebrew;
  }
  const onPath = Bun.which(name);
  if (onPath) {
    return onPath;
  }
  fail(`Could not find ${name} in ${PG_BIN_DIR} or on PATH`);
}

function dbNameFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const name = parsed.pathname.replace(/^\/+/, '');
    if (name) {
      return name;
    }
  } catch {
    // Plain database name or libpq conninfo string.
  }
  return 'tlx';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

function localDateStamp(now = new Date()): { date: string; time: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return { date, time };
}

function defaultBackupPath(dbName: string, tables: string[]): string {
  const prefix = tables.length === 1 ? (tables[0] ?? dbName) : dbName;
  const { date, time } = localDateStamp();
  const base = join(REPO, `${prefix}-${date}.dump`);
  if (!existsSync(base)) {
    return base;
  }
  return join(REPO, `${prefix}-${date}-${time}.dump`);
}

function listDumpFiles(): { name: string; path: string; size: number; mtimeMs: number }[] {
  return readdirSync(REPO)
    .filter(name => name.endsWith('.dump'))
    .map(name => {
      const path = join(REPO, name);
      const stat = statSync(path);
      return { name, path, size: stat.size, mtimeMs: stat.mtimeMs };
    })
    .toSorted((a, b) => b.mtimeMs - a.mtimeMs);
}

async function inspectDump(pgRestore: string, file: string): Promise<{ tocEntries: number }> {
  const proc = Bun.spawn([pgRestore, '--list', file], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    fail(`Invalid dump archive ${file}: ${stderr.trim()}`);
  }
  const match = /TOC Entries:\s+(\d+)/.exec(stdout);
  return { tocEntries: match ? Number(match[1]) : 0 };
}

async function confirm(prompt: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    fail('Refusing to restore non-interactively without --yes');
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(prompt);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function backup(dbUrl: string, fileArg: string | undefined, tables: string[]) {
  const pgDump = findPgTool('pg_dump');
  const pgRestore = findPgTool('pg_restore');
  const outPath = fileArg ? resolve(fileArg) : defaultBackupPath(dbNameFromUrl(dbUrl), tables);
  const tmpPath = `${outPath}.tmp`;

  const cmd = [
    pgDump,
    '-Fc',
    '--no-owner',
    '--no-privileges',
    '-d',
    dbUrl,
    ...tables.flatMap(t => ['-t', t]),
    '-f',
    tmpPath,
  ];

  console.log(`Backing up ${dbUrl} -> ${outPath}`);
  const proc = Bun.spawn(cmd, { stdout: 'inherit', stderr: 'inherit' });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    if (existsSync(tmpPath)) {
      unlinkSync(tmpPath);
    }
    fail(`pg_dump failed with exit code ${exitCode}`);
  }

  renameSync(tmpPath, outPath);
  const { size } = statSync(outPath);
  const { tocEntries } = await inspectDump(pgRestore, outPath);
  console.log(`Done: ${outPath} (${formatBytes(size)}, ${tocEntries} TOC entries)`);
}

async function restore(
  dbUrl: string,
  fileArg: string | undefined,
  tables: string[],
  skipConfirm: boolean,
) {
  const pgRestore = findPgTool('pg_restore');
  const dbName = dbNameFromUrl(dbUrl);

  let inPath: string;
  if (fileArg) {
    inPath = resolve(fileArg);
  } else {
    const prefix = tables.length === 1 ? `${tables[0]}-` : `${dbName}-`;
    const latest = listDumpFiles().find(f => f.name.startsWith(prefix));
    if (!latest) {
      fail(`No ${prefix}*.dump files found in ${REPO}`);
    }
    inPath = latest.path;
  }

  if (!existsSync(inPath)) {
    fail(`Dump file not found: ${inPath}`);
  }

  const { size, mtime } = statSync(inPath);
  const { tocEntries } = await inspectDump(pgRestore, inPath);
  console.log(
    `Archive: ${basename(inPath)} (${formatBytes(size)}, ${tocEntries} TOC entries, modified ${mtime.toLocaleString()})`,
  );
  console.log(`Target:  ${dbUrl}`);
  if (tables.length > 0) {
    console.log(`Tables:  ${tables.join(', ')}`);
  }

  if (!skipConfirm) {
    const ok = await confirm('Overwrite existing database contents? [y/N] ');
    if (!ok) {
      console.log('Aborted.');
      process.exit(0);
    }
  }

  const cmd = [
    pgRestore,
    '-d',
    dbUrl,
    '--clean',
    '--if-exists',
    '--no-owner',
    '--no-privileges',
    '--single-transaction',
    ...tables.flatMap(t => ['-t', t]),
    inPath,
  ];

  const proc = Bun.spawn(cmd, { stdout: 'inherit', stderr: 'inherit' });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    fail(`pg_restore failed with exit code ${exitCode}`);
  }
  console.log('Restore complete.');
}

function list() {
  const dumps = listDumpFiles();
  if (dumps.length === 0) {
    console.log('No .dump files found.');
    return;
  }
  for (const d of dumps) {
    const date = new Date(d.mtimeMs).toLocaleString();
    console.log(`${d.name.padEnd(36)} ${formatBytes(d.size).padStart(9)}   ${date}`);
  }
}

async function main() {
  const { values: args, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      db: { type: 'string', default: DEFAULT_DB },
      table: { type: 'string', short: 't', multiple: true, default: [] },
      yes: { type: 'boolean', short: 'y', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (args.help || positionals.length === 0) {
    console.log(HELP);
    process.exit(0);
  }

  const [command, fileArg] = positionals;
  if (command === 'backup') {
    await backup(args.db, fileArg, args.table);
  } else if (command === 'restore') {
    await restore(args.db, fileArg, args.table, args.yes);
  } else if (command === 'list') {
    list();
  } else {
    fail(`Unknown command: ${command}\n\n${HELP}`);
  }
}

await main();
