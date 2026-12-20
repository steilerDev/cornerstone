/**
 * Database handling for backups (#2405, ADR-042).
 *
 * - `stripSnapshot`: copy a raw snapshot into a clean file without sessions
 * - `prepareBackupDatabase`: check a backup's database, run pending migrations on it and
 *   remove credentials. A local backup is checked in-process. An uploaded one is untrusted
 *   input for SQLite and is checked in a child process (`backupCheckRunner.ts`), which calls
 *   this function with `untrusted: true`.
 *
 * Untrusted order (ADR-042 §5): read the migration names, compare the file's whole schema with
 * the one the bundled migrations build at that level, then quick_check, REINDEX, the pending
 * migrations, the comparison with today's schema, photo rows, credentials, WAL mode. Nothing
 * of the file's own SQL is evaluated before the first comparison has passed.
 *
 * Messages are fixed strings: no paths and no archive content.
 */

import { promises as fs } from 'node:fs';
import Database from 'better-sqlite3';
import { listMigrationFiles, runMigrations } from '../db/migrate.js';
import { registerSqlFunctions } from '../db/sqlFunctions.js';
import { ArchiveRejection, isDiskFullError, type ArchiveRejectionReason } from './backupArchive.js';
import { ALLOWED_MIME_TYPES, PHOTO_ID_PATTERN } from './photoConstants.js';
import { isUsablePasswordHash } from './scryptHash.js';

/** A rejection or a full disk stays as it is (callers tell the user); anything else is wrapped. */
function wrap(e: unknown, reason: ArchiveRejectionReason, message: string): unknown {
  if (isCorruptFileError(e)) return new ArchiveRejection('damaged', INTEGRITY, e);
  return e instanceof ArchiveRejection || isDiskFullError(e)
    ? e
    : new ArchiveRejection(reason, message, e);
}

const INTEGRITY = 'Backup database failed the integrity check';

/** A broken file (not a forged schema): SQLite cannot read its pages. */
function isCorruptFileError(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  // No `instanceof Error`: the native addon's errors can come from another realm (Jest VM)
  const rawMessage = (e as { message?: unknown } | null)?.message;
  const text = typeof rawMessage === 'string' ? rawMessage : '';
  return (
    code === 'SQLITE_NOTADB' ||
    (typeof code === 'string' &&
      code.startsWith('SQLITE_CORRUPT') &&
      !text.includes('malformed database schema'))
  );
}

/** SQLite compares type and table names without regard to case, so this does as well. */
function hasTable(db: Database.Database, name: string): boolean {
  return !!db
    .prepare(`SELECT 1 FROM sqlite_master WHERE lower(type) = 'table' AND lower(name) = lower(?)`)
    .get(name);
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

/** One schema row as compared: every column of sqlite_master except the root page. */
interface SchemaRow {
  type: string;
  name: string;
  tableName: string;
  sql: string | null;
}

const schemaRowKey = (r: SchemaRow): string => JSON.stringify([r.type, r.name, r.tableName, r.sql]);

/** SQLite's planner statistics: not part of the app's schema, dropped from an uploaded file. */
const SQLITE_STAT_TABLES: ReadonlySet<string> = new Set([
  'sqlite_stat1',
  'sqlite_stat2',
  'sqlite_stat3',
  'sqlite_stat4',
]);

function readSchema(db: Database.Database): SchemaRow[] {
  return db
    .prepare('SELECT type, name, tbl_name AS tableName, sql FROM sqlite_master')
    .all() as SchemaRow[];
}

/** The schema the bundled migrations build; `only` limits them to the names of a file's level. */
function buildReference(only?: ReadonlySet<string>): SchemaRow[] {
  const ref = new Database(':memory:');
  try {
    registerSqlFunctions(ref);
    runMigrations(ref, undefined, { quiet: true, only });
    return readSchema(ref);
  } finally {
    ref.close();
  }
}

/**
 * The file's whole schema must be exactly `expected`: every row (type, name, table, SQL),
 * nothing extra, nothing missing, nothing different. A genuine instance runs the same migration
 * files, so its stored SQL is identical (checked against every release tag, see ADR-042).
 * Planner statistics are left out. This closes the attacks that hide behaviour in a trigger, a
 * view or a table definition (a conflict clause or default that rewrites a value, a generated
 * column, a CHECK).
 */
function assertSchemaMatches(db: Database.Database, expected: SchemaRow[]): void {
  const rows = readSchema(db).filter(
    (r) => !(r.type === 'table' && SQLITE_STAT_TABLES.has(r.name)),
  );
  // Distinct keys in both directions: a duplicated row must not hide a missing one
  const have = new Set(rows.map(schemaRowKey));
  const want = new Set(expected.map(schemaRowKey));
  if (
    rows.length !== expected.length ||
    have.size !== want.size ||
    [...want].some((key) => !have.has(key))
  ) {
    throw new ArchiveRejection('invalid', INTEGRITY);
  }
}

/**
 * Read the migration names of an untrusted file. The definition of `_migrations` is compared
 * with the genuine one first, so that reading its rows evaluates nothing hostile; the number
 * of names is capped by the number of bundled migrations. A name above our newest bundled one
 * means a newer version; any other unknown name is invalid.
 */
function readAppliedMigrations(db: Database.Database, reference: SchemaRow[]): Set<string> {
  const genuine = reference.find((r) => r.type === 'table' && r.name === '_migrations');
  const rows = db
    .prepare(
      `SELECT type, name, tbl_name AS tableName, sql FROM sqlite_master WHERE name = '_migrations'`,
    )
    .all() as SchemaRow[];
  if (!genuine || rows.length !== 1 || schemaRowKey(rows[0]!) !== schemaRowKey(genuine)) {
    throw new ArchiveRejection('invalid', INTEGRITY);
  }
  const bundled = listMigrationFiles();
  // A genuine file has at most as many names as its version has migrations, a newer one more
  // than we do: bound the read generously, so such a file is reported as newer, not invalid
  const cap = 10_000;
  const names = db.prepare('SELECT name FROM _migrations LIMIT ?').all(cap + 1) as {
    name: unknown;
  }[];
  if (names.length > cap) {
    throw new ArchiveRejection('invalid', INTEGRITY);
  }
  const known = new Set(bundled);
  const newest = bundled.at(-1) ?? '';
  const applied = new Set<string>();
  let newer = false;
  for (const { name } of names) {
    if (typeof name !== 'string') throw new ArchiveRejection('invalid', INTEGRITY);
    if (known.has(name)) applied.add(name);
    else if (name > newest) newer = true;
    else throw new ArchiveRejection('invalid', INTEGRITY);
  }
  if (newer) {
    throw new ArchiveRejection('newer', 'Backup is from a newer version of Cornerstone');
  }
  return applied;
}

/** Leave WAL mode: the checkpoint on close can fail (full disk) and SQLite keeps the -wal. */
function leaveWalMode(db: Database.Database): void {
  let mode: string;
  try {
    mode = String(db.pragma('journal_mode = DELETE', { simple: true })).toLowerCase();
  } catch (e) {
    throw wrap(e, 'invalid', 'Backup database could not be finalized');
  }
  if (mode !== 'delete') {
    throw new ArchiveRejection('invalid', 'Backup database could not be finalized');
  }
}

const countRows = (db: Database.Database, sql: string): number =>
  (db.prepare(sql).get() as { n: number }).n;

/** Remove sessions (and, for an uploaded file, tokens) and check nothing of it is left. */
function removeCredentials(db: Database.Database, untrusted: boolean): void {
  // Sessions never survive a restore; an uploaded file has been outside the server, so its
  // API tokens, DAV tokens, OAuth grants (with their tokens) and OAuth clients are not trusted
  // either: client rows from an uploaded file bypass every registration check
  const hasSessions = hasTable(db, 'sessions');
  if (hasSessions) db.exec('DELETE FROM sessions');
  if (untrusted) {
    db.exec('DELETE FROM api_tokens');
    db.exec('DELETE FROM oauth_tokens');
    db.exec('DELETE FROM oauth_grants');
    db.exec('DELETE FROM oauth_authorization_requests');
    db.exec('DELETE FROM oauth_clients');
    db.exec('UPDATE users SET dav_token = NULL');
  }
  // Whatever the schema says, nothing of this may be left
  if (
    (hasSessions && countRows(db, 'SELECT count(*) AS n FROM sessions') !== 0) ||
    (untrusted &&
      (countRows(db, 'SELECT count(*) AS n FROM api_tokens') !== 0 ||
        countRows(db, 'SELECT count(*) AS n FROM oauth_tokens') !== 0 ||
        countRows(db, 'SELECT count(*) AS n FROM oauth_grants') !== 0 ||
        countRows(db, 'SELECT count(*) AS n FROM oauth_clients') !== 0 ||
        countRows(db, 'SELECT count(*) AS n FROM users WHERE dav_token IS NOT NULL') !== 0))
  ) {
    throw new ArchiveRejection('invalid', INTEGRITY);
  }
}

/** Photo ids become directory names and mime types become Content-Type headers. */
function checkPhotoRows(db: Database.Database): void {
  for (const row of db.prepare('SELECT id, mime_type FROM photos').iterate() as Iterable<{
    id: unknown;
    mime_type: unknown;
  }>) {
    if (
      typeof row.id !== 'string' ||
      !PHOTO_ID_PATTERN.test(row.id) ||
      typeof row.mime_type !== 'string' ||
      !ALLOWED_MIME_TYPES.has(row.mime_type)
    ) {
      throw new ArchiveRejection('invalid', INTEGRITY);
    }
  }
}

/**
 * An active admin who can sign in: a local one needs a password hash that login accepts (the
 * format and parameters our own code writes); an OIDC one always counts, whether or not OIDC is
 * configured on this server, because the owner may set that up after moving hosts.
 */
function hasUsableAdmin(db: Database.Database): boolean {
  const admins = db
    .prepare(
      `SELECT auth_provider AS provider, password_hash AS hash, oidc_subject AS subject
       FROM users WHERE role = 'admin' AND deactivated_at IS NULL`,
    )
    .iterate() as Iterable<{ provider: unknown; hash: unknown; subject: unknown }>;
  for (const admin of admins) {
    if (admin.provider === 'oidc' || (typeof admin.subject === 'string' && admin.subject !== '')) {
      return true;
    }
    if (admin.provider === 'local' && isUsablePasswordHash(admin.hash)) return true;
  }
  return false;
}

/** The untrusted flow, in the order of the file comment. */
function prepareUntrusted(db: Database.Database): void {
  const full = buildReference();
  try {
    // 1+2. migration names, then the schema at that level, before anything else is evaluated
    const applied = readAppliedMigrations(db, full);
    assertSchemaMatches(db, buildReference(applied));
    // Planner statistics of a stranger's file are not wanted: SQLite rebuilds them on demand
    for (const stat of SQLITE_STAT_TABLES) db.exec(`DROP TABLE IF EXISTS "${stat}"`);

    // 3. Integrity
    if (db.pragma('quick_check', { simple: true }) !== 'ok') {
      throw new ArchiveRejection('damaged', INTEGRITY);
    }

    // 4. quick_check does not compare an index with its table, so a forged index entry could
    // make a lookup by id find a row that a table scan never shows. The schema is genuine now:
    // rebuild every index from the table data, so none of them can be forged.
    db.exec('REINDEX');
  } catch (e) {
    throw wrap(e, 'invalid', INTEGRITY);
  }

  // 5. Upgrade the copy now, so a failing migration leaves the original data untouched
  try {
    runMigrations(db);
  } catch (e) {
    throw wrap(e, 'invalid', 'Backup database could not be upgraded');
  }

  try {
    // 6. Now exactly today's schema
    assertSchemaMatches(db, full);
    // 7-8. Data the app trusts, credentials, counts
    checkPhotoRows(db);
    // Without an administrator who can sign in, nobody could manage the instance after the
    // restore (and with no users at all, the set-up page would be open)
    if (!hasUsableAdmin(db)) {
      throw new ArchiveRejection('invalid', INTEGRITY);
    }
    removeCredentials(db, true);
    // 9.
    leaveWalMode(db);
  } catch (e) {
    throw wrap(e, 'invalid', INTEGRITY);
  }
}

/** The local flow: our own backup, checked in-process. */
function prepareLocal(db: Database.Database): void {
  try {
    if (db.pragma('quick_check', { simple: true }) !== 'ok') {
      throw new ArchiveRejection('damaged', INTEGRITY);
    }
    const migrations = db
      .prepare(`SELECT type FROM sqlite_master WHERE name = '_migrations'`)
      .get() as { type: string } | undefined;
    const migrationsKind = db
      .prepare(`SELECT type FROM pragma_table_list WHERE schema = 'main' AND name = '_migrations'`)
      .get() as { type: string } | undefined;
    if (!migrations || migrations.type !== 'table' || migrationsKind?.type !== 'table') {
      throw new ArchiveRejection('invalid', INTEGRITY);
    }
    const maxApplied = (
      db.prepare('SELECT MAX(name) AS m FROM _migrations').get() as { m: string | null }
    ).m;
    const maxBundled = listMigrationFiles().at(-1) ?? null;
    if (maxApplied !== null && (maxBundled === null || maxApplied > maxBundled)) {
      throw new ArchiveRejection('newer', 'Backup is from a newer version of Cornerstone');
    }
  } catch (e) {
    throw wrap(e, 'invalid', INTEGRITY);
  }

  try {
    runMigrations(db);
  } catch (e) {
    throw wrap(e, 'invalid', 'Backup database could not be upgraded');
  }

  try {
    removeCredentials(db, false);
    leaveWalMode(db);
  } catch (e) {
    throw wrap(e, 'invalid', INTEGRITY);
  }
}

/**
 * Check the database file at `dbPath`, run its pending migrations and remove credentials.
 * `untrusted` (an uploaded backup) takes the stricter flow of the file comment; it is meant to
 * run in the check's child process, never in the server.
 * Throws `ArchiveRejection` with `reason` `invalid`, `damaged` or `newer`; a failing migration
 * is an `invalid` rejection whose message is `Backup database could not be upgraded`.
 */
export function prepareBackupDatabase(dbPath: string, options: { untrusted: boolean }): void {
  let db: Database.Database;
  try {
    db = new Database(dbPath, { fileMustExist: true });
  } catch (e) {
    throw new ArchiveRejection('damaged', INTEGRITY, e);
  }
  try {
    try {
      registerSqlFunctions(db);
      db.pragma('trusted_schema = OFF');
      db.pragma('cell_size_check = ON');
    } catch (e) {
      throw wrap(e, 'damaged', INTEGRITY);
    }
    if (options.untrusted) prepareUntrusted(db);
    else prepareLocal(db);
  } finally {
    db.close();
  }
}
