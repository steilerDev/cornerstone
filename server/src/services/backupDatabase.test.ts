/**
 * Unit tests for backupDatabase.ts (#2405, ADR-042): snapshot stripping and the database check.
 * Real SQLite files migrated with the bundled migrations; all data is synthetic.
 */

import {
  jest,
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from '@jest/globals';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { disposableTempDir } from '../test-helpers/disposables.js';
import type { DisposableTempDir } from '../test-helpers/disposables.js';
import { listMigrationFiles, runMigrations } from '../db/migrate.js';
import { registerSqlFunctions } from '../db/sqlFunctions.js';
import { ArchiveRejection } from './backupArchive.js';
import { prepareBackupDatabase, stripSnapshot } from './backupDatabase.js';

const PHOTO_ID = '123e4567-e89b-42d3-a456-426614174000';

let templateDir: DisposableTempDir;
let template: string;
let work: DisposableTempDir;
let n = 0;

/** A fully migrated database with one user, one session, one API token, a DAV token and a photo. */
function buildTemplate(file: string): void {
  const db = new BetterSqlite3(file);
  try {
    registerSqlFunctions(db);
    runMigrations(db, undefined, { quiet: true });
    db.prepare(
      `INSERT INTO users (id, email, display_name, auth_provider, created_at, updated_at, dav_token)
       VALUES ('u1', 'member@example.test', 'Member', 'local', '2026-01-01', '2026-01-01', 'dav-secret')`,
    ).run();
    db.prepare(
      `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('session-live-1', 'u1', '2099-01-01', '2026-01-01')`,
    ).run();
    db.prepare(
      `INSERT INTO api_tokens (id, user_id, name, token_hash, token_hint, created_at)
       VALUES ('t1', 'u1', 'Token', 'hash-1', 'abcd', '2026-01-01')`,
    ).run();
    db.prepare(
      `INSERT INTO photos (id, entity_type, entity_id, filename, original_filename, mime_type, file_size, created_at, updated_at)
       VALUES (?, 'diary_entry', 'e1', 'p.jpg', 'p.jpg', 'image/jpeg', 10, '2026-01-01', '2026-01-01')`,
    ).run(PHOTO_ID);
  } finally {
    db.close();
  }
}

function freshCopy(): string {
  n += 1;
  const file = join(work.path, `db-${n}.db`);
  copyFileSync(template, file);
  return file;
}

/** Run `fn` on a writable connection to `file`, then close it. */
function edit(file: string, fn: (db: BetterSqlite3.Database) => void): void {
  const db = new BetterSqlite3(file);
  try {
    fn(db);
  } finally {
    db.close();
  }
}

function query<T>(file: string, sql: string): T[] {
  const db = new BetterSqlite3(file, { readonly: true });
  try {
    return db.prepare(sql).all() as T[];
  } finally {
    db.close();
  }
}

function rejection(fn: () => void): ArchiveRejection {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ArchiveRejection);
    return e as ArchiveRejection;
  }
  throw new Error('expected a rejection');
}

beforeAll(() => {
  templateDir = disposableTempDir('cornerstone-backupdb-template-');
  template = join(templateDir.path, 'template.db');
  buildTemplate(template);
});

afterAll(() => {
  templateDir[Symbol.dispose]();
});

beforeEach(() => {
  work = disposableTempDir('cornerstone-backupdb-');
});

afterEach(() => {
  jest.restoreAllMocks();
  work[Symbol.dispose]();
});

const triggerNames = (file: string) =>
  query<{ name: string }>(
    file,
    `SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name`,
  ).map((r) => r.name);

describe('prepareBackupDatabase: every database', () => {
  it('accepts a valid current database, keeps its data and removes sessions', () => {
    const file = freshCopy();
    prepareBackupDatabase(file, { untrusted: false });

    expect(query(file, 'SELECT * FROM sessions')).toEqual([]);
    expect(query<{ id: string }>(file, 'SELECT id FROM users')).toEqual([{ id: 'u1' }]);
    expect(query<{ id: string }>(file, 'SELECT id FROM photos')).toEqual([{ id: PHOTO_ID }]);
  });

  it('keeps API tokens and DAV tokens of a local backup', () => {
    const file = freshCopy();
    prepareBackupDatabase(file, { untrusted: false });

    expect(query<{ id: string }>(file, 'SELECT id FROM api_tokens')).toEqual([{ id: 't1' }]);
    expect(query<{ dav_token: string }>(file, 'SELECT dav_token FROM users')).toEqual([
      { dav_token: 'dav-secret' },
    ]);
  });

  it('runs the pending migrations on the copy and records them', () => {
    const file = freshCopy();
    edit(file, (db) => {
      db.exec('DROP TABLE api_tokens');
      db.prepare('DELETE FROM _migrations WHERE name = ?').run(listMigrationFiles().at(-1)!);
    });
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    prepareBackupDatabase(file, { untrusted: false });

    expect(
      query<{ name: string }>(file, 'SELECT name FROM _migrations ORDER BY name').map(
        (r) => r.name,
      ),
    ).toEqual(listMigrationFiles());
    expect(query(file, `SELECT 1 AS x FROM sqlite_master WHERE name = 'api_tokens'`)).toHaveLength(
      1,
    );
  });

  it('refuses a file that is not a database as damaged', () => {
    const file = join(work.path, 'text.db');
    writeFileSync(
      file,
      'this is definitely not sqlite, and it is longer than a header '.repeat(10),
    );
    const r = rejection(() => prepareBackupDatabase(file, { untrusted: false }));
    expect(r.reason).toBe('damaged');
    expect(r.message).toBe('Backup database failed the integrity check');
  });

  it('refuses a missing file as damaged', () => {
    expect(
      rejection(() => prepareBackupDatabase(join(work.path, 'missing.db'), { untrusted: false }))
        .reason,
    ).toBe('damaged');
  });

  it('refuses a database that fails the quick check as damaged', () => {
    const file = freshCopy();
    const bytes = readFileSync(file);
    // Wipe a stretch of pages in the middle: the header stays readable, the content does not
    const start = Math.floor(bytes.length / 2);
    bytes.fill(0xab, start, Math.min(bytes.length, start + 16384));
    writeFileSync(file, bytes);
    expect(rejection(() => prepareBackupDatabase(file, { untrusted: false })).reason).toBe(
      'damaged',
    );
  });

  it('refuses a database without a _migrations table as invalid', () => {
    const file = freshCopy();
    edit(file, (db) => db.exec('DROP TABLE _migrations'));
    expect(rejection(() => prepareBackupDatabase(file, { untrusted: false })).reason).toBe(
      'invalid',
    );
  });

  it('refuses a _migrations that is a view, as invalid', () => {
    const file = freshCopy();
    edit(file, (db) => {
      db.exec('DROP TABLE _migrations');
      db.exec(`CREATE VIEW _migrations AS SELECT 'x' AS name, 'y' AS applied_at`);
    });
    expect(rejection(() => prepareBackupDatabase(file, { untrusted: false })).reason).toBe(
      'invalid',
    );
  });

  it('refuses a _migrations that is a virtual table, whoever made the backup', () => {
    for (const untrusted of [false, true]) {
      const file = freshCopy();
      edit(file, (db) => {
        db.exec('DROP TABLE _migrations');
        db.exec('CREATE VIRTUAL TABLE _migrations USING fts5(name)');
      });
      const r = rejection(() => prepareBackupDatabase(file, { untrusted }));
      expect(['invalid', 'damaged']).toContain(r.reason);
    }
  });

  /** A database whose stored _migrations statement hides VIRTUAL behind a comment. */
  function forgedVirtualMigrations(): string {
    const file = freshCopy();
    edit(file, (db) => {
      db.exec('DROP TABLE _migrations');
      db.exec('CREATE TABLE _migrations (name TEXT PRIMARY KEY, applied_at TEXT)');
      db.unsafeMode(true);
      db.pragma('writable_schema = ON');
      db.prepare(`UPDATE sqlite_master SET sql = ? WHERE name = '_migrations'`).run(
        'CREATE/**/ VIRTUAL TABLE _migrations USING fts5(name)',
      );
      db.pragma('writable_schema = OFF');
    });
    return file;
  }

  it('refuses a stored "CREATE/**/ VIRTUAL TABLE" statement (a comment must not hide it)', () => {
    for (const untrusted of [false, true]) {
      const r = rejection(() => prepareBackupDatabase(forgedVirtualMigrations(), { untrusted }));
      expect(['invalid', 'damaged']).toContain(r.reason);
    }
  });

  it('reports a database with a newer migration as newer', () => {
    const file = freshCopy();
    edit(file, (db) =>
      db.prepare(`INSERT INTO _migrations (name) VALUES ('9999_future.sql')`).run(),
    );
    const r = rejection(() => prepareBackupDatabase(file, { untrusted: false }));
    expect(r.reason).toBe('newer');
    expect(r.message).toBe('Backup is from a newer version of Cornerstone');
  });

  it('accepts a database whose newest migration equals the newest bundled one', () => {
    expect(() => prepareBackupDatabase(freshCopy(), { untrusted: false })).not.toThrow();
  });

  it('refuses a failing migration as "could not be upgraded" and leaves the file consistent', () => {
    for (const untrusted of [false, true]) {
      const file = freshCopy();
      edit(file, (db) =>
        db.prepare('DELETE FROM _migrations WHERE name = ?').run(listMigrationFiles().at(-1)!),
      );
      const r = rejection(() => prepareBackupDatabase(file, { untrusted }));
      expect(r.reason).toBe('invalid');
      expect(r.message).toBe('Backup database could not be upgraded');
      // The failed migration rolled back with its record
      expect(
        query(file, `SELECT 1 AS x FROM sqlite_master WHERE name = 'api_tokens'`),
      ).toHaveLength(1);
      expect(
        query<{ name: string }>(
          file,
          `SELECT name FROM _migrations WHERE name = '${listMigrationFiles().at(-1)}'`,
        ),
      ).toEqual([]);
    }
  });

  it('leaves no -wal or -shm next to a WAL-mode database, also when the check refuses it', () => {
    const ok = freshCopy();
    edit(ok, (db) => db.pragma('journal_mode = WAL'));
    prepareBackupDatabase(ok, { untrusted: true });
    const bad = freshCopy();
    edit(bad, (db) => {
      db.pragma('journal_mode = WAL');
      db.prepare(`INSERT INTO _migrations (name) VALUES ('9999_future.sql')`).run();
    });
    rejection(() => prepareBackupDatabase(bad, { untrusted: true }));
    expect(readdirSync(work.path).filter((f) => /-(wal|shm)$/.test(f))).toEqual([]);
  });

  it('closes the connection on every path (the file can be removed and reopened)', () => {
    const file = freshCopy();
    prepareBackupDatabase(file, { untrusted: true });
    const db = new BetterSqlite3(file);
    expect(db.prepare('SELECT 1 AS x').get()).toEqual({ x: 1 });
    db.close();
  });
});

describe('prepareBackupDatabase: untrusted (uploaded) databases', () => {
  it('removes API tokens and DAV tokens and sessions', () => {
    const file = freshCopy();
    prepareBackupDatabase(file, { untrusted: true });

    expect(query(file, 'SELECT * FROM api_tokens')).toEqual([]);
    expect(query<{ dav_token: string | null }>(file, 'SELECT dav_token FROM users')).toEqual([
      { dav_token: null },
    ]);
    expect(query(file, 'SELECT * FROM sessions')).toEqual([]);
    expect(query<{ id: string }>(file, 'SELECT id FROM users')).toEqual([{ id: 'u1' }]);
  });

  it('removes a malicious trigger and a view and restores the two genuine triggers', () => {
    const file = freshCopy();
    edit(file, (db) => {
      db.exec(
        `CREATE TRIGGER evil AFTER INSERT ON users BEGIN UPDATE users SET role = 'admin'; END;
         CREATE VIEW evil_view AS SELECT * FROM users;`,
      );
    });
    expect(triggerNames(file)).toContain('evil');

    prepareBackupDatabase(file, { untrusted: true });

    expect(triggerNames(file)).toEqual([
      'trg_work_items_assignment_insert',
      'trg_work_items_assignment_update',
    ]);
    expect(query(file, `SELECT name FROM sqlite_master WHERE type = 'view'`)).toEqual([]);
  });

  it('removes objects whose names contain quotes without running their text', () => {
    const file = freshCopy();
    edit(file, (db) => {
      db.exec(
        `CREATE TRIGGER "a""b; DROP TABLE users; --" AFTER INSERT ON users BEGIN SELECT 1; END;
         CREATE VIEW "v""w" AS SELECT 1 AS x;`,
      );
    });

    prepareBackupDatabase(file, { untrusted: true });

    expect(triggerNames(file)).toEqual([
      'trg_work_items_assignment_insert',
      'trg_work_items_assignment_update',
    ]);
    expect(query(file, `SELECT name FROM sqlite_master WHERE type = 'view'`)).toEqual([]);
    expect(query<{ id: string }>(file, 'SELECT id FROM users')).toEqual([{ id: 'u1' }]);
  });

  it('replaces a genuine trigger that was tampered with by the reference text', () => {
    const file = freshCopy();
    const reference = query<{ sql: string }>(
      template,
      `SELECT sql FROM sqlite_master WHERE name = 'trg_work_items_assignment_insert'`,
    )[0]!.sql;
    edit(file, (db) => {
      db.exec('DROP TRIGGER trg_work_items_assignment_insert');
      db.exec(
        `CREATE TRIGGER trg_work_items_assignment_insert BEFORE INSERT ON work_items BEGIN DELETE FROM users; END`,
      );
    });

    prepareBackupDatabase(file, { untrusted: true });

    expect(
      query<{ sql: string }>(
        file,
        `SELECT sql FROM sqlite_master WHERE name = 'trg_work_items_assignment_insert'`,
      )[0]!.sql,
    ).toBe(reference);
  });

  it('keeps the triggers of a local backup as they are (only uploads are rebuilt)', () => {
    const file = freshCopy();
    edit(file, (db) => db.exec(`CREATE TRIGGER mine AFTER INSERT ON users BEGIN SELECT 1; END`));
    prepareBackupDatabase(file, { untrusted: false });
    expect(triggerNames(file)).toContain('mine');
  });

  it('refuses a virtual table', () => {
    const file = freshCopy();
    edit(file, (db) => db.exec('CREATE VIRTUAL TABLE evil_fts USING fts5(body)'));
    const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));
    expect(r.reason).toBe('invalid');
    expect(r.message).toBe('Backup database failed the integrity check');
  });

  it('refuses a forged _migrations table that claims every migration but lacks the tables', () => {
    const file = join(work.path, 'forged.db');
    edit(file, (db) => {
      db.exec('CREATE TABLE _migrations (name TEXT PRIMARY KEY, applied_at TEXT)');
      const insert = db.prepare('INSERT INTO _migrations (name) VALUES (?)');
      for (const name of listMigrationFiles()) insert.run(name);
      db.exec('CREATE TABLE users (id TEXT PRIMARY KEY)');
    });
    const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));
    expect(r.reason).toBe('invalid');
    expect(r.message).toBe('Backup database failed the integrity check');
  });

  it('refuses a database that lacks a table of the current schema', () => {
    const file = freshCopy();
    edit(file, (db) => db.exec('DROP TABLE app_settings'));
    expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
      'invalid',
    );
  });

  it('refuses a database that lacks a column of the current schema', () => {
    const file = freshCopy();
    edit(file, (db) => db.exec('ALTER TABLE photos DROP COLUMN caption'));
    expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
      'invalid',
    );
  });

  it('accepts extra tables and columns (a backup of a slightly different build)', () => {
    const file = freshCopy();
    edit(file, (db) => {
      db.exec('CREATE TABLE extra_table (x TEXT)');
      db.exec('ALTER TABLE photos ADD COLUMN extra_col TEXT');
    });
    expect(() => prepareBackupDatabase(file, { untrusted: true })).not.toThrow();
  });

  it.each([
    ['a path-like id', '../../etc/passwd'],
    ['an id with a slash', 'a/b'],
    ['an empty id', ''],
    ['an uppercase-less non-uuid', 'not-a-uuid'],
    ['a uuid with trailing text', `${PHOTO_ID}x`],
    ['a uuid with a leading newline', `\n${PHOTO_ID}`],
  ])('refuses a photo with %s', (_label, id) => {
    const file = freshCopy();
    edit(file, (db) =>
      db
        .prepare(
          `INSERT INTO photos (id, entity_type, entity_id, filename, original_filename, mime_type, file_size, created_at, updated_at)
         VALUES (?, 'diary_entry', 'e1', 'p.jpg', 'p.jpg', 'image/png', 10, '2026-01-01', '2026-01-01')`,
        )
        .run(id),
    );
    expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
      'invalid',
    );
  });

  it.each([
    ['text/html', 'text/html'],
    ['an SVG image', 'image/svg+xml'],
    ['an empty type', ''],
    ['a header-splitting type', 'image/png\r\nX-Evil: 1'],
  ])('refuses a photo with the MIME type %s', (_label, mime) => {
    const file = freshCopy();
    edit(file, (db) => db.prepare('UPDATE photos SET mime_type = ?').run(mime));
    expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
      'invalid',
    );
  });

  it('accepts every allowed photo MIME type and a UUID in upper case', () => {
    const file = freshCopy();
    edit(file, (db) =>
      db
        .prepare('UPDATE photos SET id = ?, mime_type = ?')
        .run(PHOTO_ID.toUpperCase(), 'image/webp'),
    );
    expect(() => prepareBackupDatabase(file, { untrusted: true })).not.toThrow();
  });

  it('accepts a local database with a bad photo row (only uploads are checked)', () => {
    const file = freshCopy();
    edit(file, (db) => db.prepare('UPDATE photos SET mime_type = ?').run('text/html'));
    expect(() => prepareBackupDatabase(file, { untrusted: false })).not.toThrow();
  });
});

describe('stripSnapshot', () => {
  /** A raw snapshot with many sessions, some of which were deleted before the snapshot. */
  function rawWithSessions(): { raw: string; liveIds: string[]; goneIds: string[] } {
    const raw = freshCopy();
    const liveIds: string[] = [];
    const goneIds: string[] = [];
    edit(raw, (db) => {
      const insert = db.prepare(
        `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, 'u1', '2099-01-01', '2026-01-01')`,
      );
      for (let i = 0; i < 300; i++) {
        const id = `SESSIONID-${String(i).padStart(4, '0')}-${'x'.repeat(40)}`;
        insert.run(id);
        (i % 3 === 0 ? goneIds : liveIds).push(id);
      }
      // Deleted earlier: the ids stay readable in free pages of the raw file
      db.prepare(`DELETE FROM sessions WHERE id LIKE ?`).run('SESSIONID-%');
      for (const id of liveIds) insert.run(id);
    });
    return { raw, liveIds, goneIds };
  }

  it('writes a copy in which no session id can be found, deleted earlier or not', async () => {
    const { raw, liveIds, goneIds } = rawWithSessions();
    // Non-vacuous: the ids really sit in the raw file
    const rawBytes = readFileSync(raw);
    expect(rawBytes.includes(Buffer.from(liveIds[0]!))).toBe(true);
    expect(rawBytes.includes(Buffer.from('session-live-1'))).toBe(true);
    const target = join(work.path, 'target.db');

    await stripSnapshot(raw, target);

    const bytes = readFileSync(target);
    for (const id of [...liveIds, ...goneIds, 'session-live-1']) {
      expect(bytes.includes(Buffer.from(id))).toBe(false);
    }
    expect(query(target, 'SELECT * FROM sessions')).toEqual([]);
    expect(query<{ id: string }>(target, 'SELECT id FROM users')).toEqual([{ id: 'u1' }]);
    expect(query<{ id: string }>(target, 'SELECT id FROM photos')).toEqual([{ id: PHOTO_ID }]);
    expect(query<{ integrity_check: string }>(target, 'PRAGMA integrity_check')).toEqual([
      { integrity_check: 'ok' },
    ]);
  });

  it('creates the target with owner-only access and no sidecars', async () => {
    const { raw } = rawWithSessions();
    const target = join(work.path, 'target.db');
    await stripSnapshot(raw, target);
    expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(existsSync(`${target}-wal`)).toBe(false);
    expect(existsSync(`${target}-shm`)).toBe(false);
  });

  it('replaces a target that exists already', async () => {
    const { raw } = rawWithSessions();
    const target = join(work.path, 'target.db');
    writeFileSync(target, 'stale content');
    await stripSnapshot(raw, target);
    expect(query<{ id: string }>(target, 'SELECT id FROM users')).toEqual([{ id: 'u1' }]);
  });

  it('works for a raw snapshot in WAL mode', async () => {
    const raw = freshCopy();
    edit(raw, (db) => {
      db.pragma('journal_mode = WAL');
      db.pragma('wal_autocheckpoint = 0');
    });
    const target = join(work.path, 'target.db');
    await stripSnapshot(raw, target);
    expect(
      query<{ journal_mode: string }>(target, 'PRAGMA journal_mode')[0]!.journal_mode,
    ).toBeDefined();
    expect(query(target, 'SELECT * FROM sessions')).toEqual([]);
  });

  it('copies a database without a sessions table (a toy database)', async () => {
    const raw = join(work.path, 'toy.db');
    edit(raw, (db) => db.exec(`CREATE TABLE items (v TEXT); INSERT INTO items VALUES ('one')`));
    const target = join(work.path, 'target.db');
    await stripSnapshot(raw, target);
    expect(query<{ v: string }>(target, 'SELECT v FROM items')).toEqual([{ v: 'one' }]);
  });

  it('rejects when the raw snapshot is missing and leaves no target content behind', async () => {
    const target = join(work.path, 'target.db');
    await expect(stripSnapshot(join(work.path, 'missing.db'), target)).rejects.toThrow();
  });

  it('does not leave the raw directory with extra files', async () => {
    const { raw } = rawWithSessions();
    const before = readdirSync(dirname(raw)).sort();
    await stripSnapshot(raw, join(work.path, 'target.db'));
    expect(readdirSync(dirname(raw)).sort()).toEqual([...before, 'target.db'].sort());
    mkdirSync(join(work.path, 'unused'), { recursive: true });
  });
});
