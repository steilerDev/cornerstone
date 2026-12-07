/**
 * Database handling for backups (#2405, ADR-042).
 *
 * - `stripSnapshot`: copy a raw snapshot into a clean file without sessions
 * - `prepareBackupDatabase`: check a backup's database, run pending migrations on it and
 *   remove credentials; used at restore for every archive and at upload for the temporary copy
 *
 * A database from outside is untrusted input for SQLite (ADR-042 §5). Messages here are fixed
 * strings: no paths and no archive content.
 */

import { promises as fs } from 'node:fs';
import Database from 'better-sqlite3';
import { listMigrationFiles, runMigrations } from '../db/migrate.js';
import { registerSqlFunctions } from '../db/sqlFunctions.js';
import { ArchiveRejection, isDiskFullError, type ArchiveRejectionReason } from './backupArchive.js';
import { ALLOWED_MIME_TYPES } from './photoService.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Quote an identifier taken from a file we do not trust. */
function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/** A rejection or a full disk stays as it is (callers tell the user); anything else is wrapped. */
function wrap(e: unknown, reason: ArchiveRejectionReason, message: string): unknown {
  return e instanceof ArchiveRejection || isDiskFullError(e)
    ? e
    : new ArchiveRejection(reason, message, e);
}

function hasTable(db: Database.Database, name: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
}

/**
 * Copy a raw snapshot (made with SQLite's backup API) into `target`, which must not exist yet:
 * rollback journal mode, all sessions deleted, then `VACUUM INTO` a new file so that no deleted
 * session id stays readable in free pages (`secure_delete` does not guarantee that).
 * The raw file and its sidecars are the caller's to remove.
 */
export async function stripSnapshot(rawPath: string, targetPath: string): Promise<void> {
  const raw = new Database(rawPath, { fileMustExist: true });
  try {
    raw.pragma('journal_mode = DELETE');
    if (hasTable(raw, 'sessions')) {
      raw.exec('DELETE FROM sessions');
    }
    // VACUUM INTO accepts an existing empty file; create it with owner-only access first
    await fs.rm(targetPath, { force: true });
    await fs.writeFile(targetPath, '', { mode: 0o600, flag: 'wx' });
    raw.prepare('VACUUM INTO ?').run(targetPath);
  } finally {
    raw.close();
  }
}

/** Tables and columns plus trigger statements of a freshly migrated in-memory database. */
function buildReference(): {
  columns: Map<string, string[]>;
  triggers: string[];
} {
  const ref = new Database(':memory:');
  try {
    registerSqlFunctions(ref);
    runMigrations(ref, undefined, { quiet: true });
    const columns = new Map<string, string[]>();
    const tables = ref
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
      .all() as { name: string }[];
    for (const { name } of tables) {
      const cols = ref.prepare('SELECT name FROM pragma_table_info(?)').all(name) as {
        name: string;
      }[];
      columns.set(
        name,
        cols.map((c) => c.name),
      );
    }
    const triggers = (
      ref.prepare(`SELECT sql FROM sqlite_master WHERE type = 'trigger'`).all() as {
        sql: string;
      }[]
    ).map((t) => t.sql);
    return { columns, triggers };
  } finally {
    ref.close();
  }
}

function dropTriggersAndViews(db: Database.Database): void {
  const objects = db
    .prepare(`SELECT type, name FROM sqlite_master WHERE type IN ('trigger', 'view')`)
    .all() as { type: string; name: string }[];
  for (const { type, name } of objects) {
    db.exec(`DROP ${type === 'view' ? 'VIEW' : 'TRIGGER'} IF EXISTS ${quoteIdentifier(name)}`);
  }
}

/**
 * Check the database file at `dbPath`, run its pending migrations and remove credentials.
 * `untrusted` (an uploaded backup) adds the checks and removals of ADR-042 §5 marked U.
 * Throws `ArchiveRejection` with `reason` `invalid`, `damaged` or `newer`; a failing migration
 * is an `invalid` rejection whose message is `Backup database could not be upgraded`.
 */
export function prepareBackupDatabase(dbPath: string, options: { untrusted: boolean }): void {
  const { untrusted } = options;
  let db: Database.Database;
  try {
    db = new Database(dbPath, { fileMustExist: true });
  } catch (e) {
    throw new ArchiveRejection('damaged', 'Backup database failed the integrity check', e);
  }
  try {
    // 1. Open safely and check integrity
    try {
      registerSqlFunctions(db);
      db.pragma('trusted_schema = OFF');
      db.pragma('cell_size_check = ON');
      if (db.pragma('quick_check', { simple: true }) !== 'ok') {
        throw new ArchiveRejection('damaged', 'Backup database failed the integrity check');
      }
    } catch (e) {
      throw wrap(e, 'damaged', 'Backup database failed the integrity check');
    }

    try {
      // 2. _migrations is an ordinary table; its highest entry is not newer than ours
      const migrations = db
        .prepare(`SELECT type, sql FROM sqlite_master WHERE name = '_migrations'`)
        .get() as { type: string; sql: string | null } | undefined;
      const migrationsKind = db
        .prepare(
          `SELECT type FROM pragma_table_list WHERE schema = 'main' AND name = '_migrations'`,
        )
        .get() as { type: string } | undefined;
      if (
        !migrations ||
        migrations.type !== 'table' ||
        migrationsKind?.type !== 'table' ||
        /^\s*CREATE\s+VIRTUAL\b/i.test(migrations.sql ?? '')
      ) {
        throw new ArchiveRejection('invalid', 'Backup database failed the integrity check');
      }
      const maxApplied = (
        db.prepare('SELECT MAX(name) AS m FROM _migrations').get() as { m: string | null }
      ).m;
      const maxBundled = listMigrationFiles().at(-1) ?? null;
      if (maxApplied !== null && (maxBundled === null || maxApplied > maxBundled)) {
        throw new ArchiveRejection('newer', 'Backup is from a newer version of Cornerstone');
      }

      // 3. U: no virtual tables; no triggers or views of the file
      if (untrusted) {
        // pragma_table_list knows the real kind; a text match on the SQL can be fooled by comments
        const virtual = db
          .prepare(
            `SELECT 1 FROM pragma_table_list WHERE schema = 'main' AND type IN ('virtual', 'shadow')`,
          )
          .get();
        if (virtual) {
          throw new ArchiveRejection('invalid', 'Backup database failed the integrity check');
        }
        dropTriggersAndViews(db);
      }
    } catch (e) {
      throw wrap(e, 'invalid', 'Backup database failed the integrity check');
    }

    // 4. Upgrade the copy now, so a failing migration leaves the original data untouched
    try {
      runMigrations(db);
    } catch (e) {
      throw wrap(e, 'invalid', 'Backup database could not be upgraded');
    }

    try {
      if (untrusted) {
        // 5. Every table and column of a freshly migrated database must exist
        const reference = buildReference();
        for (const [table, columns] of reference.columns) {
          const present = new Set(
            (
              db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as { name: string }[]
            ).map((c) => c.name),
          );
          if (present.size === 0 || columns.some((c) => !present.has(c))) {
            throw new ArchiveRejection('invalid', 'Backup database failed the integrity check');
          }
        }

        // 6. Pending migrations may have created triggers: drop them again, then create the
        // triggers of the reference database
        dropTriggersAndViews(db);
        for (const sql of reference.triggers) {
          db.exec(sql);
        }

        // 7. Photo ids become directory names and mime types become Content-Type headers
        for (const row of db.prepare('SELECT id, mime_type FROM photos').iterate() as Iterable<{
          id: unknown;
          mime_type: unknown;
        }>) {
          if (
            typeof row.id !== 'string' ||
            !UUID_PATTERN.test(row.id) ||
            typeof row.mime_type !== 'string' ||
            !ALLOWED_MIME_TYPES.has(row.mime_type)
          ) {
            throw new ArchiveRejection('invalid', 'Backup database failed the integrity check');
          }
        }
      }

      // 8. Credentials: sessions never survive a restore; an uploaded file has been outside
      // the server, so its tokens are not trusted either
      if (hasTable(db, 'sessions')) {
        db.exec('DELETE FROM sessions');
      }
      if (untrusted) {
        db.exec('DELETE FROM api_tokens');
        db.exec('UPDATE users SET dav_token = NULL');
      }

      // Leave WAL mode before closing.
      // When the checkpoint on close fails (full disk), SQLite keeps the -wal without an error.
      let mode: string;
      try {
        mode = String(db.pragma('journal_mode = DELETE', { simple: true })).toLowerCase();
      } catch (e) {
        throw wrap(e, 'invalid', 'Backup database could not be finalized');
      }
      if (mode !== 'delete') {
        throw new ArchiveRejection('invalid', 'Backup database could not be finalized');
      }
    } catch (e) {
      throw wrap(e, 'invalid', 'Backup database failed the integrity check');
    }
  } finally {
    // 9.
    db.close();
  }
}
