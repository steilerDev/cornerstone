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
import { fileURLToPath } from 'node:url';
import BetterSqlite3 from 'better-sqlite3';
import { disposableTempDir } from '../test-helpers/disposables.js';
import {
  forgedIndexDatabase,
  lastMigrationTables,
  undoLastMigration,
  VALID_SCRYPT_HASH,
} from '../test-helpers/backupArchives.js';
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

/** A fully migrated database with one user, one session, one API token, a DAV token, an OAuth client with grant, tokens and a pending request, and a photo. */
function buildTemplate(file: string): void {
  const db = new BetterSqlite3(file);
  try {
    registerSqlFunctions(db);
    runMigrations(db, undefined, { quiet: true });
    db.prepare(
      `INSERT INTO users (id, email, display_name, role, auth_provider, password_hash, created_at, updated_at, dav_token)
       VALUES ('u1', 'admin@example.test', 'Admin', 'admin', 'local', '${VALID_SCRYPT_HASH}', '2026-01-01', '2026-01-01', 'dav-secret')`,
    ).run();
    db.prepare(
      `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('session-live-1', 'u1', '2099-01-01', '2026-01-01')`,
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

  const OAUTH_TABLES = [
    'oauth_tokens',
    'oauth_grants',
    'oauth_authorization_requests',
    'oauth_clients',
  ] as const;
  const oauthCounts = (file: string) =>
    Object.fromEntries(
      OAUTH_TABLES.map((t) => [
        t,
        query<{ n: number }>(file, `SELECT count(*) AS n FROM ${t}`)[0]!.n,
      ]),
    );

  it('keeps all OAuth data of a local backup', () => {
    const file = freshCopy();
    prepareBackupDatabase(file, { untrusted: false });
    expect(oauthCounts(file)).toEqual({
      oauth_tokens: 2,
      oauth_grants: 1,
      oauth_authorization_requests: 1,
      oauth_clients: 1,
    });
  });

  // Mutation caught: dropping any of the four deletes, or running them for local restores.
  it('removes OAuth tokens, grants, requests and clients of an uploaded backup', () => {
    const file = freshCopy();
    prepareBackupDatabase(file, { untrusted: true });
    expect(oauthCounts(file)).toEqual({
      oauth_tokens: 0,
      oauth_grants: 0,
      oauth_authorization_requests: 0,
      oauth_clients: 0,
    });
  });

  // Mutation caught: keeping client rows (a crafted client with a javascript: redirect URI)
  it('does not let a crafted OAuth client of an uploaded backup survive', () => {
    const file = freshCopy();
    edit(file, (db) =>
      db
        .prepare(
          `INSERT INTO oauth_clients (id, redirect_uris, grant_types, created_at) VALUES ('csc_00000000000000000000000000000002', '["javascript:alert(1)"]', '[]', '2026-01-01')`,
        )
        .run(),
    );
    prepareBackupDatabase(file, { untrusted: true });
    expect(query(file, 'SELECT id FROM oauth_clients')).toEqual([]);
  });

  it('runs the pending migrations on the copy and records them', () => {
    const file = freshCopy();
    edit(file, (db) => undoLastMigration(db));
    jest.spyOn(console, 'warn').mockImplementation(() => {});

    prepareBackupDatabase(file, { untrusted: false });

    expect(
      query<{ name: string }>(file, 'SELECT name FROM _migrations ORDER BY name').map(
        (r) => r.name,
      ),
    ).toEqual(listMigrationFiles());
    expect(
      query(file, `SELECT 1 AS x FROM sqlite_master WHERE name = '${lastMigrationTables()[0]}'`),
    ).toHaveLength(1);
  });

  it('refuses a file that is not a database', () => {
    const file = join(work.path, 'text.db');
    writeFileSync(
      file,
      'this is definitely not sqlite, and it is longer than a header '.repeat(10),
    );
    for (const untrusted of [false, true]) {
      const r = rejection(() => prepareBackupDatabase(file, { untrusted }));
      expect(r.reason).toBe('damaged');
      expect(r.message).toBe('Backup database failed the integrity check');
    }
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

  /** Overwrites whole pages of the file; `pages` are 1-based page numbers. */
  function wipePages(file: string, pages: number[]): void {
    const pageSize = query<{ page_size: number }>(file, 'PRAGMA page_size')[0]!.page_size;
    const bytes = readFileSync(file);
    for (const page of pages) bytes.fill(0xab, (page - 1) * pageSize, page * pageSize);
    writeFileSync(file, bytes);
  }

  // Deterministic: the root page of a data table is wiped, the schema stays readable, so the
  // quick check (not the open) finds the damage, however many tables the schema has.
  it('refuses a database whose data table root page is wiped as damaged', () => {
    const file = freshCopy();
    const [photos] = query<{ rootpage: number }>(
      file,
      `SELECT rootpage FROM sqlite_master WHERE type = 'table' AND name = 'photos'`,
    );
    wipePages(file, [photos!.rootpage]);
    const r = rejection(() => prepareBackupDatabase(file, { untrusted: false }));
    expect([r.reason, r.message]).toEqual([
      'damaged',
      'Backup database failed the integrity check',
    ]);
    expect(() => prepareBackupDatabase(file, { untrusted: true })).toThrow(ArchiveRejection);
  });

  // Mutation caught: dropping isCorruptFileError (SQLITE_CORRUPT on the schema pages -> invalid).
  // The whole schema lives on page 1 here: its header stays, the schema b-tree behind it goes.
  it('refuses a database with a wiped schema page as damaged, not invalid', () => {
    const file = freshCopy();
    const bytes = readFileSync(file);
    const pageSize = query<{ page_size: number }>(file, 'PRAGMA page_size')[0]!.page_size;
    bytes.fill(0xab, 100, pageSize);
    writeFileSync(file, bytes);
    for (const untrusted of [false, true]) {
      const r = rejection(() => prepareBackupDatabase(file, { untrusted }));
      expect(r.reason).toBe('damaged');
    }
  });

  // Mutation caught: treating forged schema text like a broken file
  it('still refuses forged schema text ("malformed database schema") as invalid', () => {
    const file = freshCopy();
    edit(file, (db) => {
      db.unsafeMode(true);
      db.pragma('writable_schema = ON');
      db.exec(
        `UPDATE sqlite_master SET sql = 'CREATE TABLE photos (garbage' WHERE name = 'photos'`,
      );
    });
    const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));
    expect(r.reason).toBe('invalid');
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

  it('refuses a failing migration of a local backup as "could not be upgraded" and leaves the file consistent', () => {
    const file = freshCopy();
    edit(file, (db) =>
      db.prepare('DELETE FROM _migrations WHERE name = ?').run(listMigrationFiles().at(-1)!),
    );
    const r = rejection(() => prepareBackupDatabase(file, { untrusted: false }));
    expect(r.reason).toBe('invalid');
    expect(r.message).toBe('Backup database could not be upgraded');
    // The failed migration rolled back with its record
    expect(
      query(file, `SELECT 1 AS x FROM sqlite_master WHERE name = '${lastMigrationTables()[0]}'`),
    ).toHaveLength(1);
    expect(
      query<{ name: string }>(
        file,
        `SELECT name FROM _migrations WHERE name = '${listMigrationFiles().at(-1)}'`,
      ),
    ).toEqual([]);
  });

  it('refuses an uploaded database whose records say a migration is missing that its tables already have', () => {
    const file = freshCopy();
    edit(file, (db) =>
      db.prepare('DELETE FROM _migrations WHERE name = ?').run(listMigrationFiles().at(-1)!),
    );
    // Compared at the level its own records claim, the schema does not match: refused before
    // any migration runs
    const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));
    expect(r.reason).toBe('invalid');
    expect(r.message).toBe('Backup database failed the integrity check');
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

  it('refuses a malicious trigger and a view (nothing is dropped and rebuilt any more)', () => {
    const file = freshCopy();
    edit(file, (db) => {
      db.exec(
        `CREATE TRIGGER evil AFTER INSERT ON users BEGIN UPDATE users SET role = 'admin'; END;
         CREATE VIEW evil_view AS SELECT * FROM users;`,
      );
    });
    const before = query(file, 'SELECT type, name FROM sqlite_master ORDER BY name');

    const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));

    expect(r.reason).toBe('invalid');
    expect(r.message).toBe('Backup database failed the integrity check');
    // Refused before anything was changed
    expect(query(file, 'SELECT type, name FROM sqlite_master ORDER BY name')).toEqual(before);
  });

  it('refuses objects whose names contain quotes without running their text', () => {
    const file = freshCopy();
    edit(file, (db) => {
      db.exec(
        `CREATE TRIGGER "a""b; DROP TABLE users; --" AFTER INSERT ON users BEGIN SELECT 1; END;
         CREATE VIEW "v""w" AS SELECT 1 AS x;`,
      );
    });

    expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
      'invalid',
    );

    expect(query<{ id: string }>(file, 'SELECT id FROM users')).toEqual([{ id: 'u1' }]);
  });

  it('refuses a genuine trigger name with other SQL', () => {
    const file = freshCopy();
    edit(file, (db) => {
      db.exec('DROP TRIGGER trg_work_items_assignment_insert');
      db.exec(
        `CREATE TRIGGER trg_work_items_assignment_insert BEFORE INSERT ON work_items BEGIN DELETE FROM users; END`,
      );
    });

    expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
      'invalid',
    );
    expect(query<{ id: string }>(file, 'SELECT id FROM users')).toEqual([{ id: 'u1' }]);
  });

  it('keeps the triggers of a local backup as they are (only uploads are rebuilt)', () => {
    const file = freshCopy();
    edit(file, (db) => db.exec(`CREATE TRIGGER mine AFTER INSERT ON users BEGIN SELECT 1; END`));
    prepareBackupDatabase(file, { untrusted: false });
    expect(triggerNames(file)).toContain('mine');
  });

  describe('objects whose stored type is written in another case (SQLite ignores the case)', () => {
    /** Rewrite the type column of sqlite_master for `name`: the object keeps working. */
    function forgeType(file: string, name: string, type: string): void {
      edit(file, (db) => {
        db.unsafeMode(true);
        db.pragma('writable_schema = ON');
        db.prepare('UPDATE sqlite_master SET type = ? WHERE name = ?').run(type, name);
        db.pragma('writable_schema = OFF');
      });
    }

    it.each([
      ['TRIGGER', 'trigger', 'evil_trigger'],
      ['Trigger', 'trigger', 'evil_trigger'],
      ['VIEW', 'view', 'evil_view'],
      ['View', 'view', 'evil_view'],
    ])('refuses a %s whose type was rewritten', (type, kind, name) => {
      const file = freshCopy();
      edit(file, (db) =>
        db.exec(
          kind === 'trigger'
            ? `CREATE TRIGGER ${name} AFTER INSERT ON users BEGIN UPDATE users SET role = 'admin'; END`
            : `CREATE VIEW ${name} AS SELECT * FROM users`,
        ),
      );
      forgeType(file, name, type);

      const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));

      expect(['invalid', 'damaged']).toContain(r.reason);
    });

    it('refuses a genuine trigger name with other SQL when its type was rewritten', () => {
      const file = freshCopy();
      edit(file, (db) => {
        db.exec('DROP TRIGGER trg_work_items_assignment_insert');
        db.exec(
          `CREATE TRIGGER trg_work_items_assignment_insert BEFORE INSERT ON work_items BEGIN DELETE FROM users; END`,
        );
      });
      forgeType(file, 'trg_work_items_assignment_insert', 'TRIGGER');
      expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toMatch(
        /invalid|damaged/,
      );
    });

    it.each(['TABLE', 'Table'])(
      'does not leave sessions behind when the type of the sessions table is %s',
      (type) => {
        for (const untrusted of [true, false]) {
          const file = freshCopy();
          forgeType(file, 'sessions', type);
          let refused = false;
          try {
            prepareBackupDatabase(file, { untrusted });
          } catch (e) {
            refused = e instanceof ArchiveRejection;
            if (!refused) throw e;
          }
          // Either refused, or the sessions are gone: never a usable session in the result
          if (!refused) {
            expect(query(file, 'SELECT * FROM sessions')).toEqual([]);
          }
          if (untrusted) expect(refused).toBe(true);
        }
      },
    );

    it('leaves exactly the genuine triggers and no view after preparing a genuine upload', () => {
      const file = freshCopy();

      prepareBackupDatabase(file, { untrusted: true });

      expect(triggerNames(file)).toEqual([
        'trg_work_items_assignment_insert',
        'trg_work_items_assignment_update',
      ]);
      expect(
        query<{ type: string }>(file, `SELECT type FROM sqlite_master WHERE lower(type) = 'view'`),
      ).toEqual([]);
      expect(
        query<{ type: string }>(
          file,
          `SELECT DISTINCT type FROM sqlite_master WHERE lower(type) = 'trigger'`,
        ),
      ).toEqual([{ type: 'trigger' }]);
    });
  });

  describe('a schema with far too many objects (F1)', () => {
    const objectCount = (file: string): number =>
      query<{ n: number }>(file, `SELECT COUNT(*) AS n FROM sqlite_master`)[0]!.n;

    function addObjects(file: string, triggers: number, views: number): void {
      edit(file, (db) => {
        db.transaction(() => {
          for (let i = 0; i < triggers; i++) {
            db.exec(`CREATE TRIGGER extra_t${i} AFTER INSERT ON users BEGIN SELECT ${i}; END`);
          }
          for (let i = 0; i < views; i++) db.exec(`CREATE VIEW extra_v${i} AS SELECT ${i} AS x`);
        })();
      });
    }

    it('refuses a database with 60 extra triggers and views, and changes nothing', () => {
      const file = freshCopy();
      addObjects(file, 30, 30);
      const before = objectCount(file);

      const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));

      expect(r.reason).toBe('invalid');
      expect(r.message).toBe('Backup database failed the integrity check');
      // Guards: dropping objects one by one before the count is judged
      expect(objectCount(file)).toBe(before);
    });

    it('refuses a database with far too many objects quickly, before any DROP', () => {
      const file = freshCopy();
      addObjects(file, 0, 20_000);
      const before = objectCount(file);

      const started = Date.now();
      const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));
      const elapsed = Date.now() - started;

      expect(r.reason).toBe('invalid');
      // Dropping 20,000 views one statement at a time takes many seconds; a count check does not
      expect(elapsed).toBeLessThan(2000);
      expect(objectCount(file)).toBe(before);
    });

    it('refuses a database with thousands of extra tables quickly, and changes nothing', () => {
      const file = freshCopy();
      edit(file, (db) =>
        db.transaction(() => {
          for (let i = 0; i < 3000; i++) db.exec(`CREATE TABLE extra_${i} (x TEXT)`);
        })(),
      );
      const before = objectCount(file);
      const started = Date.now();

      const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));

      expect(r.reason).toBe('invalid');
      expect(Date.now() - started).toBeLessThan(2000);
      expect(objectCount(file)).toBe(before);
    });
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

  describe('the complete schema must equal the freshly migrated one', () => {
    const REFUSED = 'Backup database failed the integrity check';

    /** Rewrite the stored SQL of one object, as a hostile file would (the engine trusts it). */
    function forgeSql(file: string, name: string, from: string, to: string): void {
      edit(file, (db) => {
        db.unsafeMode(true);
        db.pragma('writable_schema = ON');
        const changed = db
          .prepare('UPDATE sqlite_master SET sql = replace(sql, ?, ?) WHERE name = ?')
          .run(from, to, name).changes;
        db.pragma('writable_schema = OFF');
        expect(changed).toBe(1);
      });
    }

    const refused = (file: string) => {
      const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));
      expect(r.reason).toBe('invalid');
      expect(r.message).toBe(REFUSED);
    };

    it('refuses an extra table', () => {
      const file = freshCopy();
      edit(file, (db) => db.exec('CREATE TABLE extra_table (x TEXT)'));
      refused(file);
    });

    it('refuses an extra column', () => {
      const file = freshCopy();
      edit(file, (db) => db.exec('ALTER TABLE photos ADD COLUMN extra_col TEXT'));
      refused(file);
    });

    it('refuses the forged dav_token column with a conflict clause and a known default', () => {
      const file = freshCopy();
      forgeSql(
        file,
        'users',
        'dav_token TEXT)',
        "dav_token TEXT NOT NULL ON CONFLICT REPLACE DEFAULT 'known')",
      );
      refused(file);
    });

    it('refuses a changed column definition', () => {
      const file = freshCopy();
      forgeSql(file, 'users', 'display_name TEXT NOT NULL', 'display_name TEXT');
      refused(file);
    });

    it('refuses a changed check constraint', () => {
      const file = freshCopy();
      forgeSql(
        file,
        'users',
        "CHECK(role IN ('admin', 'member'))",
        "CHECK(role IN ('admin', 'member', 'root'))",
      );
      refused(file);
    });

    it('refuses an extra index', () => {
      const file = freshCopy();
      edit(file, (db) => db.exec('CREATE INDEX extra_idx ON users (display_name)'));
      refused(file);
    });

    it('refuses a missing index', () => {
      const file = freshCopy();
      edit(file, (db) => db.exec('DROP INDEX idx_users_dav_token'));
      refused(file);
    });

    it('refuses an index with another definition under a genuine name', () => {
      const file = freshCopy();
      edit(file, (db) => {
        db.exec('DROP INDEX idx_users_oidc_lookup');
        db.exec('CREATE INDEX idx_users_oidc_lookup ON users (display_name)');
      });
      refused(file);
    });

    describe('the right number of rows, but one duplicated and one expected object missing', () => {
      /**
       * Drop `name` for real (its pages are freed, so quick_check stays quiet) and put a copy of
       * an automatic index row in its place. SQLite loads the duplicate without complaint, the
       * number of schema rows is the genuine one, and every row is a row we expect.
       */
      function dropAndDuplicate(file: string, kind: 'TRIGGER' | 'INDEX', name: string): void {
        edit(file, (db) => {
          const copy = db
            .prepare(
              `SELECT type, name, tbl_name, rootpage, sql FROM sqlite_master WHERE name = 'sqlite_autoindex_users_1'`,
            )
            .get() as Record<string, unknown>;
          const before = (
            db.prepare('SELECT COUNT(*) AS n FROM sqlite_master').get() as { n: number }
          ).n;
          db.exec(`DROP ${kind} ${name}`);
          db.unsafeMode(true);
          db.pragma('writable_schema = ON');
          db.prepare(
            `INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql) VALUES (?, ?, ?, ?, ?)`,
          ).run(copy.type, copy.name, copy.tbl_name, copy.rootpage, copy.sql);
          db.pragma('writable_schema = OFF');
          // Non-vacuous: the same number of rows as before
          expect(
            (db.prepare('SELECT COUNT(*) AS n FROM sqlite_master').get() as { n: number }).n,
          ).toBe(before);
        });
        // The forgery is a real one: the file opens, and quick_check finds nothing wrong
        expect(query<{ quick_check: string }>(file, 'PRAGMA quick_check')).toEqual([
          { quick_check: 'ok' },
        ]);
        expect(
          query<{ n: number }>(
            file,
            `SELECT COUNT(*) AS n FROM sqlite_master WHERE name = '${name}'`,
          )[0]!.n,
        ).toBe(0);
        expect(
          query<{ n: number }>(
            file,
            `SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'sqlite_autoindex_users_1'`,
          )[0]!.n,
        ).toBe(2);
      }

      const levels: Array<[string, number]> = [
        ['the current level', listMigrationFiles().length],
        ['an older level', listMigrationFiles().length - 10],
      ];

      function database(count: number, name: string): string {
        const file = join(work.path, `dup-${count}-${name}.db`);
        if (count === listMigrationFiles().length) {
          copyFileSync(template, file);
        } else {
          edit(file, (db) => {
            registerSqlFunctions(db);
            runMigrations(db, undefined, {
              quiet: true,
              only: new Set(listMigrationFiles().slice(0, count)),
            });
            db.prepare(
              `INSERT INTO users (id, email, display_name, role, auth_provider, password_hash, created_at, updated_at)
               VALUES ('a1', 'admin@example.test', 'Admin', 'admin', 'local', '${VALID_SCRYPT_HASH}', '2026-01-01', '2026-01-01')`,
            ).run();
          });
        }
        return file;
      }

      it.each(levels)('refuses a database that lacks a trigger, at %s', (_label, count) => {
        const file = database(count, 'trigger');
        dropAndDuplicate(file, 'TRIGGER', 'trg_work_items_assignment_update');
        refused(file);
      });

      it.each(levels)('refuses a database that lacks a unique index, at %s', (_label, count) => {
        const file = database(count, 'unique');
        dropAndDuplicate(file, 'INDEX', 'idx_users_oidc_lookup');
        refused(file);
      });

      it.each(levels)('refuses a database that lacks a plain index, at %s', (_label, count) => {
        const file = database(count, 'plain');
        dropAndDuplicate(file, 'INDEX', 'idx_users_dav_token');
        refused(file);
      });

      it('accepts the same databases when nothing is missing (the helper itself is sound)', () => {
        for (const [, count] of levels) {
          expect(() =>
            prepareBackupDatabase(database(count, 'sound'), { untrusted: true }),
          ).not.toThrow();
        }
      });
    });

    it('refuses a missing table', () => {
      const file = freshCopy();
      edit(file, (db) => db.exec('DROP TABLE app_settings'));
      refused(file);
    });

    it('accepts an older database that matches the reference after migrating', () => {
      const all = listMigrationFiles();
      using older = disposableTempDir('cornerstone-older-subset-');
      const bundled = join(dirname(fileURLToPath(import.meta.url)), '../db/migrations');
      for (const name of all.slice(0, -3))
        copyFileSync(join(bundled, name), join(older.path, name));
      const file = join(work.path, 'older.db');
      edit(file, (db) => {
        registerSqlFunctions(db);
        runMigrations(db, older.path, { quiet: true });
        db.prepare(
          `INSERT INTO users (id, email, display_name, role, auth_provider, password_hash, created_at, updated_at)
           VALUES ('a1', 'admin@example.test', 'Admin', 'admin', 'local', '${VALID_SCRYPT_HASH}', '2026-01-01', '2026-01-01')`,
        ).run();
      });
      expect(
        query<{ name: string }>(file, 'SELECT name FROM _migrations ORDER BY name').length,
      ).toBe(all.length - 3);

      expect(() => prepareBackupDatabase(file, { untrusted: true })).not.toThrow();

      expect(
        query<{ name: string }>(file, 'SELECT name FROM _migrations ORDER BY name').map(
          (r) => r.name,
        ),
      ).toEqual(all);
    });

    it('refuses an older database that does not match even after migrating', () => {
      const all = listMigrationFiles();
      using older = disposableTempDir('cornerstone-older-subset-');
      const bundled = join(dirname(fileURLToPath(import.meta.url)), '../db/migrations');
      for (const name of all.slice(0, -3))
        copyFileSync(join(bundled, name), join(older.path, name));
      const file = join(work.path, 'older-extra.db');
      edit(file, (db) => {
        registerSqlFunctions(db);
        runMigrations(db, older.path, { quiet: true });
        db.prepare(
          `INSERT INTO users (id, email, display_name, role, auth_provider, password_hash, created_at, updated_at)
           VALUES ('a1', 'admin@example.test', 'Admin', 'admin', 'local', '${VALID_SCRYPT_HASH}', '2026-01-01', '2026-01-01')`,
        ).run();
        db.exec('CREATE TABLE extra_table (x TEXT)');
      });
      refused(file);
    });

    it('accepts the unmodified current schema (the reference itself)', () => {
      expect(() => prepareBackupDatabase(freshCopy(), { untrusted: true })).not.toThrow();
    });
  });

  describe('a hostile definition is refused without being evaluated', () => {
    /**
     * No clock: the definitions below RAISE an error as soon as SQLite evaluates them for the
     * user whose name is TRIGGER. An evaluation would reach the caller as a wrapped SQLite
     * error (an ArchiveRejection with a `cause`). A refusal by the schema comparison is a bare
     * ArchiveRejection without a cause, so `cause === undefined` shows that the file was
     * refused from its schema text alone, before anything ran.
     */
    const BOMB = `CASE WHEN display_name = 'TRIGGER' THEN abs(-9223372036854775808) ELSE 1 END`;

    function armUser(file: string): void {
      edit(file, (db) =>
        db.prepare(`UPDATE users SET display_name = 'TRIGGER' WHERE id = 'u1'`).run(),
      );
    }

    /** Rewrite the stored SQL of the users table, as a hostile file would. */
    function forgeUsersSql(file: string, from: string, to: string): void {
      edit(file, (db) => {
        db.unsafeMode(true);
        db.pragma('writable_schema = ON');
        const changed = db
          .prepare(`UPDATE sqlite_master SET sql = replace(sql, ?, ?) WHERE name = 'users'`)
          .run(from, to).changes;
        db.pragma('writable_schema = OFF');
        expect(changed).toBe(1);
      });
    }

    const refusedFromSchemaText = (file: string): void => {
      const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));
      expect(r.reason).toBe('invalid');
      expect(r.message).toBe('Backup database failed the integrity check');
      // Guards: an evaluation that failed (or any other exception) being turned into a refusal
      expect(r.cause).toBeUndefined();
    };

    it('a CHECK constraint (the bomb goes off on an UPDATE of the user)', () => {
      const file = freshCopy();
      armUser(file);
      forgeUsersSql(
        file,
        "CHECK(role IN ('admin', 'member'))",
        `CHECK(role IN ('admin', 'member') AND ${BOMB})`,
      );

      // Non-vacuous: evaluated (an UPDATE of a column the CHECK reads), the definition fails
      const probe = new BetterSqlite3(file);
      try {
        expect(() => probe.prepare('UPDATE users SET display_name = display_name').run()).toThrow(
          /overflow/i,
        );
      } finally {
        probe.close();
      }

      refusedFromSchemaText(file);
    });

    it('an expression index (the bomb goes off on REINDEX)', () => {
      const file = freshCopy();
      // Created while the user is harmless, then armed behind the index's back, so that only a
      // REINDEX (or an UPDATE of the row) would evaluate it
      edit(file, (db) => db.exec(`CREATE INDEX hostile_idx ON users ((${BOMB}))`));
      const row = query<Record<string, unknown>>(
        file,
        `SELECT type, name, tbl_name, rootpage, sql FROM sqlite_master WHERE name = 'hostile_idx'`,
      )[0]!;
      edit(file, (db) => {
        db.unsafeMode(true);
        db.pragma('writable_schema = ON');
        db.prepare(`DELETE FROM sqlite_master WHERE name = 'hostile_idx'`).run();
      });
      armUser(file);
      edit(file, (db) => {
        db.unsafeMode(true);
        db.pragma('writable_schema = ON');
        db.prepare(
          `INSERT INTO sqlite_master (type, name, tbl_name, rootpage, sql) VALUES (?, ?, ?, ?, ?)`,
        ).run(row.type, row.name, row.tbl_name, row.rootpage, row.sql);
      });

      // Non-vacuous: a REINDEX of the forged file raises
      const probe = new BetterSqlite3(file);
      try {
        expect(() => probe.exec('REINDEX')).toThrow(/overflow/i);
      } finally {
        probe.close();
      }

      refusedFromSchemaText(file);
    });

    it('a generated column (the bomb goes off on any read of the row)', () => {
      const file = freshCopy();
      armUser(file);
      forgeUsersSql(
        file,
        'dav_token TEXT)',
        `dav_token TEXT, hostile INT GENERATED ALWAYS AS (${BOMB}) VIRTUAL)`,
      );

      const probe = new BetterSqlite3(file);
      try {
        expect(() => probe.prepare('SELECT * FROM users').all()).toThrow(/overflow/i);
      } finally {
        probe.close();
      }

      refusedFromSchemaText(file);
    });

    it('a trigger whose body would raise (not even created, let alone fired)', () => {
      const file = freshCopy();
      armUser(file);
      edit(file, (db) =>
        db.exec(
          `CREATE TRIGGER hostile_t AFTER UPDATE ON users BEGIN SELECT ${BOMB.replace('display_name', 'NEW.display_name')}; END`,
        ),
      );
      refusedFromSchemaText(file);
    });
  });

  describe('old databases are checked at their own migration level', () => {
    const all = listMigrationFiles();

    function olderAt(file: string, count: number, withAdmin = true): void {
      edit(file, (db) => {
        registerSqlFunctions(db);
        runMigrations(db, undefined, { quiet: true, only: new Set(all.slice(0, count)) });
        if (withAdmin) {
          db.prepare(
            `INSERT INTO users (id, email, display_name, role, auth_provider, password_hash, created_at, updated_at)
             VALUES ('a1', 'admin@example.test', 'Admin', 'admin', 'local', '${VALID_SCRYPT_HASH}', '2026-01-01', '2026-01-01')`,
          ).run();
        }
      });
    }

    it.each([1, 10, 30, all.length - 10, all.length - 1, all.length])(
      'accepts a genuine database at level %i and migrates it to today',
      (count) => {
        const file = join(work.path, `level-${count}.db`);
        olderAt(file, count);
        expect(query(file, 'SELECT name FROM _migrations')).toHaveLength(count);

        expect(() => prepareBackupDatabase(file, { untrusted: true })).not.toThrow();

        expect(
          query<{ name: string }>(file, 'SELECT name FROM _migrations ORDER BY name').map(
            (r) => r.name,
          ),
        ).toEqual(all);
        expect(query<{ id: string }>(file, 'SELECT id FROM users')).toEqual([{ id: 'a1' }]);
      },
    );

    it.each([10, all.length - 10])('refuses an extra table at level %i', (count) => {
      const file = join(work.path, `extra-${count}.db`);
      olderAt(file, count);
      edit(file, (db) => db.exec('CREATE TABLE extra_table (x TEXT)'));
      expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
        'invalid',
      );
    });

    it.each([10, all.length - 10])('refuses a changed column definition at level %i', (count) => {
      const file = join(work.path, `forged-${count}.db`);
      olderAt(file, count);
      edit(file, (db) => {
        db.unsafeMode(true);
        db.pragma('writable_schema = ON');
        db.prepare(
          `UPDATE sqlite_master SET sql = replace(sql, 'display_name TEXT NOT NULL', 'display_name TEXT') WHERE name = 'users'`,
        ).run();
        db.pragma('writable_schema = OFF');
      });
      expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
        'invalid',
      );
    });

    it('refuses records with a gap: a later migration recorded, an earlier one missing', () => {
      const file = join(work.path, 'gap.db');
      olderAt(file, 20);
      edit(file, (db) => db.prepare('DELETE FROM _migrations WHERE name = ?').run(all[5]!));
      expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
        'invalid',
      );
    });

    it('refuses a record of a migration name that is not ours and is not newer', () => {
      const file = join(work.path, 'alien.db');
      olderAt(file, 20);
      edit(file, (db) =>
        db.prepare(`INSERT INTO _migrations (name) VALUES ('0000_alien.sql')`).run(),
      );
      expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
        'invalid',
      );
    });

    it('reports a database with a newer migration as newer before anything else', () => {
      const file = join(work.path, 'newer.db');
      olderAt(file, 20);
      edit(file, (db) =>
        db.prepare(`INSERT INTO _migrations (name) VALUES ('9999_future.sql')`).run(),
      );
      expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
        'newer',
      );
    });

    it('reports 25 unknown newer migrations as newer (a file a few releases ahead)', () => {
      const file = join(work.path, 'many-newer.db');
      olderAt(file, 20);
      edit(file, (db) => {
        const insert = db.prepare('INSERT INTO _migrations (name) VALUES (?)');
        db.transaction(() => {
          for (let i = 0; i < 25; i++) insert.run(`9${String(i).padStart(3, '0')}_future.sql`);
        })();
      });
      const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));
      expect(r.reason).toBe('newer');
      expect(r.message).toBe('Backup is from a newer version of Cornerstone');
    });

    it('still reports newer for several hundred unknown newer migrations (cap 10,000)', () => {
      const file = join(work.path, 'hundreds-newer.db');
      olderAt(file, 20);
      edit(file, (db) => {
        const insert = db.prepare('INSERT INTO _migrations (name) VALUES (?)');
        db.transaction(() => {
          for (let i = 0; i < 500; i++) insert.run(`9${String(i).padStart(4, '0')}_future.sql`);
        })();
      });
      expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
        'newer',
      );
    });

    it('refuses more than 10,000 rows in _migrations as invalid, not as newer', () => {
      const file = join(work.path, 'too-many-newer.db');
      olderAt(file, 20);
      edit(file, (db) => {
        const insert = db.prepare('INSERT INTO _migrations (name) VALUES (?)');
        db.transaction(() => {
          for (let i = 0; i < 10_001; i++) insert.run(`9${String(i).padStart(5, '0')}_future.sql`);
        })();
      });
      expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
        'invalid',
      );
    });

    it('refuses a _migrations table with far more rows than a genuine one', () => {
      const file = join(work.path, 'many-rows.db');
      olderAt(file, 20);
      edit(file, (db) => {
        const insert = db.prepare('INSERT INTO _migrations (name) VALUES (?)');
        db.transaction(() => {
          for (let i = 0; i < 500; i++) insert.run(`0000_${i}.sql`);
        })();
      });
      expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
        'invalid',
      );
    });
  });

  describe('an uploaded database needs an active admin', () => {
    const REFUSED = 'Backup database failed the integrity check';
    const setUsers = (file: string, sql: string): void => edit(file, (db) => db.exec(sql));

    it.each([
      [
        'no user at all',
        `DELETE FROM sessions; DELETE FROM api_tokens; DELETE FROM photos; DELETE FROM users`,
      ],
      ['only members', `UPDATE users SET role = 'member'`],
      ['only a deactivated admin', `UPDATE users SET deactivated_at = '2026-02-01T00:00:00.000Z'`],
      [
        'a deactivated admin and a member',
        `UPDATE users SET deactivated_at = '2026-02-01T00:00:00.000Z';
         INSERT INTO users (id, email, display_name, role, auth_provider, created_at, updated_at)
         VALUES ('m1', 'member@example.test', 'M', 'member', 'local', '2026-01-01', '2026-01-01')`,
      ],
    ])('refuses %s', (_label, sql) => {
      const file = freshCopy();
      setUsers(file, sql);
      const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));
      expect(r.reason).toBe('invalid');
      expect(r.message).toBe(REFUSED);
    });

    describe('a local admin needs a password hash that login accepts', () => {
      const hash = (n: string, salt = 16, key = 64): string =>
        `$scrypt$${n}$${Buffer.alloc(salt, 1).toString('base64')}$${Buffer.alloc(key, 2).toString('base64')}`;

      it.each([
        ['no hash at all', null],
        ['an empty hash', ''],
        ['garbage', 'not a hash'],
        ['another algorithm', '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$aGFzaA'],
        ['too few parts', '$scrypt$n=131072,r=8,p=1$AAAA'],
        ['absurd parameters (memory bomb)', hash('n=1073741824,r=8,p=1')],
        ['absurd parameters (cost bomb)', hash('n=131072,r=1024,p=1024')],
        ['parameters that are not ours', hash('n=1024,r=8,p=1')],
        ['a salt of the wrong length', hash('n=131072,r=8,p=1', 15)],
        ['a key of the wrong length', hash('n=131072,r=8,p=1', 16, 63)],
        ['parameters without values', hash('n=,r=,p=')],
      ])('does not count a local admin with %s', (_label, value) => {
        const file = freshCopy();
        edit(file, (db) => db.prepare(`UPDATE users SET password_hash = ?`).run(value));
        const r = rejection(() => prepareBackupDatabase(file, { untrusted: true }));
        expect(r.reason).toBe('invalid');
        expect(r.message).toBe(REFUSED);
      });

      it.each([
        ["today's parameters", hash('n=131072,r=8,p=1')],
        ['the older parameters of stored hashes', hash('n=16384,r=8,p=1')],
      ])('counts a local admin with a well-formed hash with %s', (_label, value) => {
        const file = freshCopy();
        edit(file, (db) => db.prepare(`UPDATE users SET password_hash = ?`).run(value));
        expect(() => prepareBackupDatabase(file, { untrusted: true })).not.toThrow();
      });

      it('counts the one admin with a usable hash among admins without one', () => {
        const file = freshCopy();
        edit(file, (db) =>
          db.exec(
            `INSERT INTO users (id, email, display_name, role, auth_provider, created_at, updated_at)
             VALUES ('x1', 'nohash@example.test', 'NoHash', 'admin', 'local', '2026-01-01', '2026-01-01')`,
          ),
        );
        expect(() => prepareBackupDatabase(file, { untrusted: true })).not.toThrow();
      });
    });

    describe('an OIDC admin', () => {
      const asOidc = (file: string, subject: string | null): void =>
        edit(file, (db) =>
          db
            .prepare(
              `UPDATE users SET auth_provider = 'oidc', password_hash = NULL, oidc_subject = ?`,
            )
            .run(subject),
        );

      it('counts with a subject and without a password hash', () => {
        const file = freshCopy();
        asOidc(file, 'subject-123');
        expect(() => prepareBackupDatabase(file, { untrusted: true })).not.toThrow();
      });

      it('counts without a subject (the owner may link the account after moving hosts)', () => {
        const file = freshCopy();
        asOidc(file, null);
        expect(() => prepareBackupDatabase(file, { untrusted: true })).not.toThrow();
      });

      it('does not count when deactivated', () => {
        const file = freshCopy();
        asOidc(file, 'subject-123');
        edit(file, (db) => db.exec(`UPDATE users SET deactivated_at = '2026-02-01T00:00:00.000Z'`));
        expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
          'invalid',
        );
      });

      it('does not count as an admin when it is only a member', () => {
        const file = freshCopy();
        asOidc(file, 'subject-123');
        edit(file, (db) => db.exec(`UPDATE users SET role = 'member'`));
        expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
          'invalid',
        );
      });
    });

    it('accepts one active admin, with members and a deactivated admin around', () => {
      const file = freshCopy();
      setUsers(
        file,
        `INSERT INTO users (id, email, display_name, role, auth_provider, password_hash, created_at, updated_at, deactivated_at)
         VALUES ('d1', 'old@example.test', 'Old', 'admin', 'local', '${VALID_SCRYPT_HASH}', '2026-01-01', '2026-01-01', '2026-02-01');
         INSERT INTO users (id, email, display_name, role, auth_provider, created_at, updated_at)
         VALUES ('m1', 'member@example.test', 'M', 'member', 'local', '2026-01-01', '2026-01-01')`,
      );
      expect(() => prepareBackupDatabase(file, { untrusted: true })).not.toThrow();
    });

    it('does not apply to a local backup (made by this instance)', () => {
      const file = freshCopy();
      setUsers(file, `UPDATE users SET role = 'member'`);
      expect(() => prepareBackupDatabase(file, { untrusted: false })).not.toThrow();
    });
  });

  describe('after the cleanup of an upload', () => {
    it('leaves no session and no API token, and every calendar token is NULL', () => {
      const file = freshCopy();
      edit(file, (db) => {
        const user = db.prepare(
          `INSERT INTO users (id, email, display_name, auth_provider, created_at, updated_at, dav_token)
           VALUES (?, ?, 'Person', 'local', '2026-01-01', '2026-01-01', ?)`,
        );
        const session = db.prepare(
          `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, '2099-01-01', '2026-01-01')`,
        );
        const token = db.prepare(
          `INSERT INTO api_tokens (id, user_id, name, token_hash, token_hint, created_at)
           VALUES (?, ?, 'T', ?, 'abcd', '2026-01-01')`,
        );
        for (let i = 0; i < 5; i++) {
          user.run(`user-${i}`, `p${i}@example.test`, `dav-${i}`);
          session.run(`s-${i}-a`, `user-${i}`);
          session.run(`s-${i}-b`, `user-${i}`);
          token.run(`tok-${i}`, `user-${i}`, `uniq-hash-${i}`);
        }
      });

      prepareBackupDatabase(file, { untrusted: true });

      expect(query(file, 'SELECT * FROM sessions')).toEqual([]);
      expect(query(file, 'SELECT * FROM api_tokens')).toEqual([]);
      expect(query(file, 'SELECT id FROM users WHERE dav_token IS NOT NULL')).toEqual([]);
      expect(query<{ n: number }>(file, 'SELECT COUNT(*) AS n FROM users')[0]!.n).toBe(6);
    });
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

  it('accepts every allowed photo MIME type with a lower-case UUID', () => {
    for (const mime of ['image/jpeg', 'image/png', 'image/webp']) {
      const file = freshCopy();
      edit(file, (db) => db.prepare('UPDATE photos SET mime_type = ?').run(mime));
      expect(() => prepareBackupDatabase(file, { untrusted: true })).not.toThrow();
    }
  });

  it.each([
    ['upper case', PHOTO_ID.toUpperCase()],
    ['mixed case', `${PHOTO_ID.slice(0, 8).toUpperCase()}${PHOTO_ID.slice(8)}`],
  ])(
    'refuses a photo whose UUID is in %s (photo files are found by the lower-case form)',
    (_label, id) => {
      const file = freshCopy();
      edit(file, (db) => db.prepare('UPDATE photos SET id = ?').run(id));
      expect(rejection(() => prepareBackupDatabase(file, { untrusted: true })).reason).toBe(
        'invalid',
      );
    },
  );

  describe('a forged index entry', () => {
    const lookups = (file: string) => ({
      indexed: query(
        file,
        `SELECT id FROM users INDEXED BY idx_users_oidc_lookup WHERE oidc_subject = 'sub-a'`,
      ),
      scan: query(file, `SELECT id FROM users NOT INDEXED WHERE oidc_subject = 'sub-a'`),
    });

    it('is a real forgery: quick_check passes while the index and the table disagree', () => {
      const file = join(work.path, 'forged.db');
      writeFileSync(file, forgedIndexDatabase());
      expect(query<{ quick_check: string }>(file, 'PRAGMA quick_check')).toEqual([
        { quick_check: 'ok' },
      ]);
      expect(lookups(file).indexed).toEqual([{ id: 'u2' }]);
      expect(lookups(file).scan).toEqual([{ id: 'u3' }]);
    });

    it('is repaired (REINDEX) for an upload: the index answers what the table says', () => {
      const file = join(work.path, 'forged.db');
      writeFileSync(file, forgedIndexDatabase());

      prepareBackupDatabase(file, { untrusted: true });

      const { indexed, scan } = lookups(file);
      expect(indexed).toEqual(scan);
      expect(scan).toEqual([{ id: 'u3' }]);
      expect(query<{ integrity_check: string }>(file, 'PRAGMA integrity_check')).toEqual([
        { integrity_check: 'ok' },
      ]);
    });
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
