/**
 * Synthetic backup archives for the backup transfer tests (#2405).
 *
 * `tarBytes` writes a tar by hand, so a test can make entries that `tar.create` would never
 * produce (symbolic links, devices, odd types, names with backslashes). `migratedDatabase`
 * returns the bytes of a fully migrated database with one user, session, API token, DAV token
 * and photo; every value is invented.
 */

import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import BetterSqlite3 from 'better-sqlite3';
import { listMigrationFiles, runMigrations } from '../db/migrate.js';
import { registerSqlFunctions } from '../db/sqlFunctions.js';

/** A well-formed stored password hash (never verifiable): what login accepts the shape of. */
export const VALID_SCRYPT_HASH = `$scrypt$n=131072,r=8,p=1$${Buffer.alloc(16, 1).toString('base64')}$${Buffer.alloc(64, 2).toString('base64')}`;

export const PHOTO_ID = '123e4567-e89b-42d3-a456-426614174000';
export const SNAPSHOT_NAME = 'cornerstone-backup-2026-03-22T020000Z.db';
export const MANIFEST_NAME = 'cornerstone-backup-manifest.json';

export interface RawEntry {
  name: string;
  /** tar type flag: '0' file (default), '5' directory, '2' symlink, '1' hard link, '6' FIFO,
   *  '3' character device, '4' block device, 'S' sparse, 'Z' unknown */
  type?: string;
  data?: Buffer | string;
  linkname?: string;
  /** Extended (PAX) header records for this entry, e.g. { path, linkpath } */
  pax?: Record<string, string>;
  /** Global extended header records, written before this entry and valid for all after it */
  globalPax?: Record<string, string>;
}

function octal(value: number, length: number): string {
  return value.toString(8).padStart(length - 1, '0') + '\0';
}

/** A ustar archive with exactly the given entries. */
export function tarBytes(entries: RawEntry[]): Buffer {
  const blocks: Buffer[] = [];
  const expanded: RawEntry[] = [];
  // A PAX record is "<length> <key>=<value>\n", the length counting itself
  const records = (fields: Record<string, string>): string =>
    Object.entries(fields)
      .map(([key, value]) => {
        const body = ` ${key}=${value}\n`;
        let length = Buffer.byteLength(body) + 1;
        while (String(length).length + Buffer.byteLength(body) !== length) {
          length = String(length).length + Buffer.byteLength(body);
        }
        return `${length}${body}`;
      })
      .join('');
  for (const entry of entries) {
    if (entry.globalPax) {
      expanded.push({ name: 'GlobalHead/g', type: 'g', data: records(entry.globalPax) });
    }
    if (entry.pax) {
      expanded.push({ name: 'PaxHeader/x', type: 'x', data: records(entry.pax) });
    }
    expanded.push(entry);
  }
  for (const entry of expanded) {
    const data =
      entry.data === undefined
        ? Buffer.alloc(0)
        : Buffer.isBuffer(entry.data)
          ? entry.data
          : Buffer.from(entry.data);
    const header = Buffer.alloc(512);
    header.write(entry.name, 0, 100, 'utf-8');
    header.write(octal(entry.type === '5' ? 0o755 : 0o644, 8), 100, 8, 'ascii');
    header.write(octal(0, 8), 108, 8, 'ascii');
    header.write(octal(0, 8), 116, 8, 'ascii');
    header.write(octal(data.length, 12), 124, 12, 'ascii');
    header.write(octal(1_700_000_000, 12), 136, 12, 'ascii');
    header.write('        ', 148, 8, 'ascii');
    header.write(entry.type ?? '0', 156, 1, 'ascii');
    if (entry.linkname) header.write(entry.linkname, 157, 100, 'utf-8');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    blocks.push(header);
    if (data.length > 0) {
      blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512));
    }
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

export const gzip = (buf: Buffer): Buffer => zlib.gzipSync(buf);

let template: Buffer | undefined;

/** Bytes of the migrated template database, after `edit` ran on a copy of it. */
export function migratedDatabase(edit?: (db: BetterSqlite3.Database) => void): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'cornerstone-archive-fixture-'));
  try {
    const file = join(dir, 'fixture.db');
    if (template === undefined) {
      const db = new BetterSqlite3(file);
      try {
        registerSqlFunctions(db);
        runMigrations(db, undefined, { quiet: true });
        db.prepare(
          `INSERT INTO users (id, email, display_name, role, auth_provider, password_hash, created_at, updated_at, dav_token)
           VALUES ('u1', 'admin@example.test', 'Admin', 'admin', 'local', ?, '2026-01-01', '2026-01-01', 'dav-secret')`,
        ).run(VALID_SCRYPT_HASH);
        db.prepare(
          `INSERT INTO sessions (id, user_id, expires_at, created_at)
           VALUES ('session-from-archive-1', 'u1', '2099-01-01', '2026-01-01')`,
        ).run();
        db.prepare(
          `INSERT INTO api_tokens (id, user_id, name, token_hash, token_hint, created_at)
           VALUES ('t1', 'u1', 'Token', 'hash-1', 'abcd', '2026-01-01')`,
        ).run();
        db.prepare(
          `INSERT INTO oauth_clients (id, client_name, redirect_uris, grant_types, created_at, last_used_at)
           VALUES ('csc_00000000000000000000000000000001', 'Agent', '["https://app.example.com/cb"]', '["authorization_code","refresh_token"]', '2026-01-01', '2026-01-01')`,
        ).run();
        db.prepare(
          `INSERT INTO oauth_grants (id, user_id, client_id, scope, resource, redirect_uri, redirect_uri_given, code_challenge, created_at, activated_at)
           VALUES ('g1', 'u1', 'csc_00000000000000000000000000000001', 'project', 'https://cornerstone.example.com/mcp', 'https://app.example.com/cb', 1, 'challenge', '2026-01-01', '2026-01-01')`,
        ).run();
        db.prepare(
          `INSERT INTO oauth_tokens (id, grant_id, kind, token_hash, scope, created_at, expires_at)
           VALUES ('ot-access', 'g1', 'access', 'oauth-hash-access', 'project', '2026-01-01', '2099-01-01')`,
        ).run();
        db.prepare(
          `INSERT INTO oauth_tokens (id, grant_id, kind, token_hash, scope, created_at)
           VALUES ('ot-refresh', 'g1', 'refresh', 'oauth-hash-refresh', 'project', '2026-01-01')`,
        ).run();
        db.prepare(
          `INSERT INTO oauth_authorization_requests (id, client_id, redirect_uri, redirect_uri_given, scope, code_challenge, resource, created_at, expires_at)
           VALUES ('csq_pending', 'csc_00000000000000000000000000000001', 'https://app.example.com/cb', 1, 'project', 'challenge', 'https://cornerstone.example.com/mcp', '2026-01-01', '2099-01-01')`,
        ).run();
        db.prepare(
          `INSERT INTO photos (id, entity_type, entity_id, filename, original_filename, mime_type, file_size, created_at, updated_at)
           VALUES (?, 'diary_entry', 'e1', 'p.jpg', 'p.jpg', 'image/jpeg', 10, '2026-01-01', '2026-01-01')`,
        ).run(PHOTO_ID);
      } finally {
        db.close();
      }
      template = readFileSync(file);
      rmSync(file);
    }
    const target = join(dir, 'copy.db');
    const src = join(dir, 'template.db');
    writeFileSync(src, template);
    copyFileSync(src, target);
    if (edit) {
      const db = new BetterSqlite3(target);
      try {
        edit(db);
      } finally {
        db.close();
      }
    }
    return readFileSync(target);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface BackupArchiveOptions {
  /** Database bytes (default: the migrated template) */
  database?: Buffer;
  /** Manifest text; null leaves the manifest out (a v1 archive) */
  manifest?: string | null;
  snapshot?: string;
  /** Extra entries after the database */
  extra?: RawEntry[];
  /** Name of the root directory */
  root?: string;
}

/** The entries of a valid backup: root directory, manifest, snapshot. */
export function backupEntries(options: BackupArchiveOptions = {}): RawEntry[] {
  const root = options.root ?? 'data';
  const snapshot = options.snapshot ?? SNAPSHOT_NAME;
  const manifest =
    options.manifest === undefined
      ? JSON.stringify({
          formatVersion: 2,
          database: snapshot,
          createdAt: '2026-03-22T02:00:00.000Z',
          appVersion: '1.0.0',
        })
      : options.manifest;
  const entries: RawEntry[] = [{ name: `${root}/`, type: '5' }];
  if (manifest !== null) entries.push({ name: `${root}/${MANIFEST_NAME}`, data: manifest });
  entries.push({ name: `${root}/${snapshot}`, data: options.database ?? migratedDatabase() });
  entries.push(...(options.extra ?? []));
  return entries;
}

/** A valid backup archive as .tar.gz bytes. */
export function backupArchive(options: BackupArchiveOptions = {}): Buffer {
  return gzip(tarBytes(backupEntries(options)));
}

/**
 * A migrated database in which the unique index `idx_users_oidc_lookup` disagrees with its
 * table: looking up `sub-a` through the index finds user `u2`, while the table says `u3`.
 * `quick_check` does not compare an index with its table, so it still reports "ok".
 * The index row is taken out of the schema, the table is changed while SQLite does not know
 * the index, and the row is put back.
 */
export function forgedIndexDatabase(): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'cornerstone-forged-index-'));
  try {
    const file = join(dir, 'forged.db');
    writeFileSync(file, migratedDatabase());
    let db = new BetterSqlite3(file);
    const insert = db.prepare(
      `INSERT INTO users (id, email, display_name, auth_provider, oidc_subject, created_at, updated_at)
       VALUES (?, ?, ?, 'oidc', ?, '2026-01-01', '2026-01-01')`,
    );
    insert.run('u2', 'a@example.test', 'A', 'sub-a');
    insert.run('u3', 'b@example.test', 'B', 'sub-b');
    const row = db
      .prepare(`SELECT type, name, tbl_name, rootpage, sql FROM sqlite_master WHERE name = ?`)
      .get('idx_users_oidc_lookup') as Record<string, unknown>;
    db.unsafeMode(true);
    db.pragma('writable_schema = ON');
    db.prepare(`DELETE FROM sqlite_master WHERE name = 'idx_users_oidc_lookup'`).run();
    db.close();

    db = new BetterSqlite3(file);
    db.prepare(
      `UPDATE users SET oidc_subject = CASE id WHEN 'u2' THEN 'sub-b' ELSE 'sub-a' END WHERE id IN ('u2', 'u3')`,
    ).run();
    db.close();

    db = new BetterSqlite3(file);
    db.unsafeMode(true);
    db.pragma('writable_schema = ON');
    db.prepare(
      `INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql) VALUES (?, ?, ?, ?, ?)`,
    ).run(row.type, row.name, row.tbl_name, row.rootpage, row.sql);
    db.close();
    return readFileSync(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const MIGRATIONS_DIR = fileURLToPath(new URL('../db/migrations/', import.meta.url));

/** File name of the newest migration, whatever it is. */
export function lastMigrationName(): string {
  return listMigrationFiles().at(-1)!;
}

/** The tables the newest migration creates, in file order. */
export function lastMigrationTables(): string[] {
  const text = readFileSync(join(MIGRATIONS_DIR, lastMigrationName()), 'utf-8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
  const names = [...text.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?"?(\w+)"?/gi)].map(
    (m) => m[1]!,
  );
  if (names.length === 0) {
    throw new Error(`${lastMigrationName()} creates no table`);
  }
  return names;
}

/** Puts a migrated database back one migration: drops its tables and forgets its record. */
export function undoLastMigration(db: BetterSqlite3.Database): void {
  for (const table of [...lastMigrationTables()].reverse()) {
    db.exec(`DROP TABLE ${table}`);
  }
  db.prepare('DELETE FROM _migrations WHERE name = ?').run(lastMigrationName());
}
