import type Database from 'better-sqlite3';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { foreignKeysDisabled } from './disposables.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** List bundled (or custom) migration file names, sorted. Returns [] when the directory is missing. */
export function listMigrationFiles(customMigrationsDir?: string): string[] {
  const migrationsDir = customMigrationsDir ?? join(__dirname, 'migrations');
  if (!existsSync(migrationsDir)) {
    return [];
  }
  return readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

export function runMigrations(
  db: Database.Database,
  customMigrationsDir?: string,
  options: { quiet?: boolean; only?: ReadonlySet<string> } = {},
): void {
  // WARNING: the exact text of this statement, indentation included, must never change:
  // uploaded backups are compared with the schema it produces (ADR-042).
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  const migrationsDir = customMigrationsDir ?? join(__dirname, 'migrations');

  if (!existsSync(migrationsDir)) {
    return;
  }

  const files = listMigrationFiles(customMigrationsDir);

  const applied = new Set(
    db
      .prepare('SELECT name FROM _migrations')
      .all()
      .map((row) => (row as { name: string }).name),
  );

  for (const file of files) {
    if (applied.has(file)) continue;
    // `only` limits the run to these files (a reference schema at a given migration level)
    if (options.only && !options.only.has(file)) continue;
    const sql = readFileSync(join(migrationsDir, file), 'utf-8');

    {
      using _fk = foreignKeysDisabled(db);
      db.transaction(() => {
        db.exec(sql);
        db.prepare('INSERT INTO _migrations (name) VALUES (?)').run(file);
      })();
    } // FK re-enabled here even if transaction throws

    if (!options.quiet) console.warn(`Applied migration: ${file}`);
  }
}
