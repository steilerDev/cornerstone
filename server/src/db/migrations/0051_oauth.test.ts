/**
 * Migration tests for 0051_oauth.sql (#2421).
 *
 * Mutations these tests catch: dropped CHECKs (refresh <=> NULL expires_at, kind, application_type,
 * registration_type, redirect_uri_given), dropped UNIQUE on token_hash, missing cascades, missing
 * indexes (incl. the partial one on used refresh tokens).
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import Database from 'better-sqlite3';
import {
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  existsSync,
  readFileSync,
  readdirSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../migrate.js';

const MIGRATIONS_DIR = dirname(fileURLToPath(import.meta.url));
const TARGET_MIGRATION = '0051_oauth.sql';
const TS = '2026-01-01T00:00:00.000Z';

function setupPreMigrationDb(db: Database.Database): void {
  const preFiles = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .filter((f) => f < TARGET_MIGRATION);
  const tempDir = mkdtempSync(join(tmpdir(), 'cs-mig-0051-test-'));
  const symlinks: string[] = [];
  for (const file of preFiles) {
    const linkPath = join(tempDir, file);
    symlinkSync(join(MIGRATIONS_DIR, file), linkPath);
    symlinks.push(linkPath);
  }
  try {
    runMigrations(db, tempDir);
  } finally {
    for (const linkPath of symlinks) {
      if (existsSync(linkPath)) unlinkSync(linkPath);
    }
    rmSync(tempDir, { recursive: true, force: true });
  }
}

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  pk: number;
}

function columns(db: Database.Database, table: string): [string, string, boolean, boolean][] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as ColumnInfo[]).map((c) => [
    c.name,
    c.type,
    c.notnull === 1,
    c.pk === 1,
  ]);
}

function insertUser(db: Database.Database, id: string): void {
  db.prepare(
    `INSERT INTO users (id, email, display_name, role, auth_provider, created_at, updated_at)
     VALUES (?, ?, 'Test', 'member', 'local', ?, ?)`,
  ).run(id, `${id}@example.com`, TS, TS);
}

function insertClient(db: Database.Database, id = 'c1', extra: Record<string, unknown> = {}): void {
  const v = { application_type: 'native', registration_type: 'dynamic', ...extra };
  db.prepare(
    `INSERT INTO oauth_clients (id, redirect_uris, grant_types, application_type, registration_type, created_at)
     VALUES (?, '[]', '[]', ?, ?, ?)`,
  ).run(id, v.application_type, v.registration_type, TS);
}

function insertGrant(
  db: Database.Database,
  id = 'g1',
  userId = 'u1',
  clientId = 'c1',
  given: number = 1,
): void {
  db.prepare(
    `INSERT INTO oauth_grants (id, user_id, client_id, scope, resource, redirect_uri, redirect_uri_given, code_challenge, created_at)
     VALUES (?, ?, ?, 'project', 'https://cornerstone.example.com/mcp', 'http://127.0.0.1/cb', ?, 'ch', ?)`,
  ).run(id, userId, clientId, given, TS);
}

function insertToken(
  db: Database.Database,
  o: {
    id?: string;
    grantId?: string;
    kind?: string;
    hash?: string;
    expiresAt?: string | null;
  } = {},
): void {
  db.prepare(
    `INSERT INTO oauth_tokens (id, grant_id, kind, token_hash, scope, created_at, expires_at)
     VALUES (?, ?, ?, ?, 'project', ?, ?)`,
  ).run(
    o.id ?? 't1',
    o.grantId ?? 'g1',
    o.kind ?? 'access',
    o.hash ?? 'h1',
    TS,
    o.expiresAt === undefined ? TS : o.expiresAt,
  );
}

function insertRequest(db: Database.Database, id = 'r1', given: number = 0): void {
  db.prepare(
    `INSERT INTO oauth_authorization_requests (id, client_id, redirect_uri, redirect_uri_given, scope, code_challenge, resource, created_at, expires_at)
     VALUES (?, 'c1', 'http://127.0.0.1/cb', ?, 'project', 'ch', 'https://cornerstone.example.com/mcp', ?, ?)`,
  ).run(id, given, TS, TS);
}

describe('migration 0051_oauth', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    setupPreMigrationDb(db);
  });

  afterEach(() => {
    db.close();
  });

  function apply(): void {
    db.exec(readFileSync(join(MIGRATIONS_DIR, TARGET_MIGRATION), 'utf-8'));
  }

  it('creates the four tables only after the migration', () => {
    const exists = (n: string) =>
      db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(n);
    expect(exists('oauth_clients')).toBeUndefined();
    apply();
    for (const t of [
      'oauth_clients',
      'oauth_authorization_requests',
      'oauth_grants',
      'oauth_tokens',
    ]) {
      expect(exists(t)).toBeDefined();
    }
  });

  it('creates exactly the specified columns', () => {
    apply();
    expect(columns(db, 'oauth_clients')).toEqual([
      ['id', 'TEXT', false, true],
      ['client_name', 'TEXT', false, false],
      ['redirect_uris', 'TEXT', true, false],
      ['grant_types', 'TEXT', true, false],
      ['application_type', 'TEXT', true, false],
      ['registration_type', 'TEXT', true, false],
      ['created_at', 'TEXT', true, false],
      ['last_used_at', 'TEXT', false, false],
    ]);
    expect(columns(db, 'oauth_authorization_requests')).toEqual([
      ['id', 'TEXT', false, true],
      ['client_id', 'TEXT', true, false],
      ['user_id', 'TEXT', false, false],
      ['redirect_uri', 'TEXT', true, false],
      ['redirect_uri_given', 'INTEGER', true, false],
      ['scope', 'TEXT', true, false],
      ['state', 'TEXT', false, false],
      ['code_challenge', 'TEXT', true, false],
      ['resource', 'TEXT', true, false],
      ['created_at', 'TEXT', true, false],
      ['expires_at', 'TEXT', true, false],
    ]);
    expect(columns(db, 'oauth_grants')).toEqual([
      ['id', 'TEXT', false, true],
      ['user_id', 'TEXT', true, false],
      ['client_id', 'TEXT', true, false],
      ['scope', 'TEXT', true, false],
      ['resource', 'TEXT', true, false],
      ['redirect_uri', 'TEXT', true, false],
      ['redirect_uri_given', 'INTEGER', true, false],
      ['code_challenge', 'TEXT', true, false],
      ['created_at', 'TEXT', true, false],
      ['activated_at', 'TEXT', false, false],
      ['last_used_at', 'TEXT', false, false],
    ]);
    expect(columns(db, 'oauth_tokens')).toEqual([
      ['id', 'TEXT', false, true],
      ['grant_id', 'TEXT', true, false],
      ['kind', 'TEXT', true, false],
      ['token_hash', 'TEXT', true, false],
      ['scope', 'TEXT', true, false],
      ['created_at', 'TEXT', true, false],
      ['expires_at', 'TEXT', false, false],
      ['used_at', 'TEXT', false, false],
    ]);
  });

  it('creates all 6 indexes, including the partial one', () => {
    apply();
    const idx = (
      db
        .prepare(
          "SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND name LIKE 'idx_oauth_%'",
        )
        .all() as { name: string; tbl_name: string; sql: string }[]
    ).sort((a, b) => a.name.localeCompare(b.name));
    expect(idx.map((i) => [i.name, i.tbl_name])).toEqual([
      ['idx_oauth_authorization_requests_expires_at', 'oauth_authorization_requests'],
      ['idx_oauth_grants_client_id', 'oauth_grants'],
      ['idx_oauth_grants_user_id', 'oauth_grants'],
      ['idx_oauth_tokens_expires_at', 'oauth_tokens'],
      ['idx_oauth_tokens_grant_id', 'oauth_tokens'],
      ['idx_oauth_tokens_used_at', 'oauth_tokens'],
    ]);
    const partial = idx.find((i) => i.name === 'idx_oauth_tokens_used_at');
    expect(partial?.sql).toMatch(/WHERE kind = 'refresh' AND used_at IS NOT NULL/);
  });

  it('defaults a client to native/dynamic and refuses other values', () => {
    apply();
    db.prepare(
      `INSERT INTO oauth_clients (id, redirect_uris, grant_types, created_at) VALUES ('c0', '[]', '[]', ?)`,
    ).run(TS);
    expect(
      db.prepare('SELECT application_type, registration_type FROM oauth_clients').get(),
    ).toEqual({ application_type: 'native', registration_type: 'dynamic' });
    expect(() => insertClient(db, 'c1', { application_type: 'desktop' })).toThrow(/CHECK/);
    expect(() => insertClient(db, 'c2', { registration_type: 'static' })).toThrow(/CHECK/);
    expect(() => insertClient(db, 'c3', { application_type: 'web' })).not.toThrow();
  });

  it('allows only 0 or 1 for redirect_uri_given on requests and grants', () => {
    apply();
    insertUser(db, 'u1');
    insertClient(db);
    expect(() => insertRequest(db, 'r2', 2)).toThrow(/CHECK/);
    expect(() => insertRequest(db, 'r0', 0)).not.toThrow();
    expect(() => insertRequest(db, 'r1x', 1)).not.toThrow();
    expect(() => insertGrant(db, 'g2', 'u1', 'c1', 2)).toThrow(/CHECK/);
    expect(() => insertGrant(db, 'g0', 'u1', 'c1', 0)).not.toThrow();
  });

  it('allows a request without a user (unbound) and with a null state', () => {
    apply();
    insertClient(db);
    insertRequest(db);
    expect(db.prepare('SELECT user_id, state FROM oauth_authorization_requests').get()).toEqual({
      user_id: null,
      state: null,
    });
  });

  it('refuses a token kind outside code/access/refresh', () => {
    apply();
    insertUser(db, 'u1');
    insertClient(db);
    insertGrant(db);
    expect(() => insertToken(db, { kind: 'bearer' })).toThrow(/CHECK/);
  });

  // Mutation caught: dropping the (kind = 'refresh') = (expires_at IS NULL) CHECK.
  it('requires refresh tokens to have no expiry and all others to have one', () => {
    apply();
    insertUser(db, 'u1');
    insertClient(db);
    insertGrant(db);
    expect(() => insertToken(db, { id: 'a', kind: 'refresh', hash: 'ha', expiresAt: TS })).toThrow(
      /CHECK/,
    );
    expect(() => insertToken(db, { id: 'b', kind: 'access', hash: 'hb', expiresAt: null })).toThrow(
      /CHECK/,
    );
    expect(() => insertToken(db, { id: 'c', kind: 'code', hash: 'hc', expiresAt: null })).toThrow(
      /CHECK/,
    );
    expect(() =>
      insertToken(db, { id: 'd', kind: 'refresh', hash: 'hd', expiresAt: null }),
    ).not.toThrow();
    expect(() =>
      insertToken(db, { id: 'e', kind: 'code', hash: 'he', expiresAt: TS }),
    ).not.toThrow();
  });

  it('refuses a second token with the same hash', () => {
    apply();
    insertUser(db, 'u1');
    insertClient(db);
    insertGrant(db);
    insertToken(db, { id: 'a', hash: 'same' });
    expect(() => insertToken(db, { id: 'b', hash: 'same' })).toThrow(/UNIQUE/);
  });

  it('refuses a grant for an unknown user or client', () => {
    apply();
    insertUser(db, 'u1');
    insertClient(db);
    expect(() => insertGrant(db, 'g1', 'ghost', 'c1')).toThrow(/FOREIGN KEY/);
    expect(() => insertGrant(db, 'g1', 'u1', 'ghost')).toThrow(/FOREIGN KEY/);
  });

  it('refuses NOT NULL violations on a token', () => {
    apply();
    insertUser(db, 'u1');
    insertClient(db);
    insertGrant(db);
    expect(() =>
      db
        .prepare(
          `INSERT INTO oauth_tokens (id, grant_id, kind, token_hash, scope, created_at, expires_at) VALUES ('x','g1','access',NULL,'project',?,?)`,
        )
        .run(TS, TS),
    ).toThrow(/NOT NULL/);
  });

  it('cascades: deleting a user removes their grants, tokens and bound requests', () => {
    apply();
    insertUser(db, 'u1');
    insertUser(db, 'u2');
    insertClient(db);
    insertGrant(db, 'g1', 'u1');
    insertGrant(db, 'g2', 'u2');
    insertToken(db, { id: 't1', grantId: 'g1', hash: 'h1' });
    insertToken(db, { id: 't2', grantId: 'g2', hash: 'h2' });
    insertRequest(db, 'r1');
    db.prepare("UPDATE oauth_authorization_requests SET user_id = 'u1'").run();
    db.prepare('DELETE FROM users WHERE id = ?').run('u1');
    expect(db.prepare('SELECT id FROM oauth_grants').all()).toEqual([{ id: 'g2' }]);
    expect(db.prepare('SELECT id FROM oauth_tokens').all()).toEqual([{ id: 't2' }]);
    expect(db.prepare('SELECT id FROM oauth_authorization_requests').all()).toEqual([]);
  });

  it('cascades: deleting a client removes its grants, tokens and requests', () => {
    apply();
    insertUser(db, 'u1');
    insertClient(db, 'c1');
    insertClient(db, 'c2');
    insertGrant(db, 'g1', 'u1', 'c1');
    insertGrant(db, 'g2', 'u1', 'c2');
    insertToken(db, { id: 't1', grantId: 'g1', hash: 'h1' });
    insertToken(db, { id: 't2', grantId: 'g2', hash: 'h2' });
    insertRequest(db, 'r1');
    db.prepare('DELETE FROM oauth_clients WHERE id = ?').run('c1');
    expect(db.prepare('SELECT id FROM oauth_grants').all()).toEqual([{ id: 'g2' }]);
    expect(db.prepare('SELECT id FROM oauth_tokens').all()).toEqual([{ id: 't2' }]);
    expect(db.prepare('SELECT id FROM oauth_authorization_requests').all()).toEqual([]);
  });

  it('cascades: deleting a grant removes only its tokens', () => {
    apply();
    insertUser(db, 'u1');
    insertClient(db);
    insertGrant(db, 'g1');
    insertGrant(db, 'g2');
    insertToken(db, { id: 't1', grantId: 'g1', hash: 'h1' });
    insertToken(db, { id: 't2', grantId: 'g2', hash: 'h2' });
    db.prepare('DELETE FROM oauth_grants WHERE id = ?').run('g1');
    expect(db.prepare('SELECT id FROM oauth_tokens').all()).toEqual([{ id: 't2' }]);
  });

  it('is recorded by the migration runner and does not run twice', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cs-mig-0051-runner-'));
    const link = join(dir, TARGET_MIGRATION);
    symlinkSync(join(MIGRATIONS_DIR, TARGET_MIGRATION), link);
    try {
      runMigrations(db, dir);
      runMigrations(db, dir);
      expect(
        db.prepare('SELECT name FROM _migrations WHERE name = ?').all(TARGET_MIGRATION),
      ).toHaveLength(1);
    } finally {
      unlinkSync(link);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
