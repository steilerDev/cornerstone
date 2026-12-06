/**
 * Migration tests for 0050_api_tokens.sql (#2394): the personal API token table.
 *
 * Mutations these tests catch:
 *  - dropping UNIQUE on token_hash, the cascade on user delete, or the user_id index;
 *  - making expires_at / last_used_at NOT NULL (no-expiry tokens would not fit);
 *  - a missing NOT NULL on a required column.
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
const TARGET_MIGRATION = '0050_api_tokens.sql';

function setupPreMigrationDb(db: Database.Database): void {
  const preFiles = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .filter((f) => f < TARGET_MIGRATION);
  const tempDir = mkdtempSync(join(tmpdir(), 'cs-mig-0050-test-'));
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

function applyTarget(db: Database.Database): void {
  db.exec(readFileSync(join(MIGRATIONS_DIR, TARGET_MIGRATION), 'utf-8'));
}

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  pk: number;
}

function insertUser(db: Database.Database, id: string): void {
  db.prepare(
    `INSERT INTO users (id, email, display_name, role, auth_provider, created_at, updated_at)
     VALUES (?, ?, 'Test', 'member', 'local', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
  ).run(id, `${id}@example.com`);
}

function insertToken(
  db: Database.Database,
  overrides: Partial<{ id: string; userId: string; hash: string; expiresAt: string | null }> = {},
): void {
  db.prepare(
    `INSERT INTO api_tokens (id, user_id, name, token_hash, token_hint, created_at, expires_at)
     VALUES (?, ?, 'ci', ?, 'abcd', '2026-01-01T00:00:00.000Z', ?)`,
  ).run(
    overrides.id ?? 't1',
    overrides.userId ?? 'u1',
    overrides.hash ?? 'hash-1',
    overrides.expiresAt === undefined ? null : overrides.expiresAt,
  );
}

describe('migration 0050_api_tokens', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    setupPreMigrationDb(db);
  });

  afterEach(() => {
    db.close();
  });

  it('does not exist before the migration and exists after it', () => {
    const exists = () =>
      db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='api_tokens'").get();
    expect(exists()).toBeUndefined();
    applyTarget(db);
    expect(exists()).toBeDefined();
  });

  it('creates exactly the specified columns', () => {
    applyTarget(db);
    const cols = db.prepare('PRAGMA table_info(api_tokens)').all() as ColumnInfo[];
    expect(cols.map((c) => [c.name, c.type, c.notnull === 1, c.pk === 1])).toEqual([
      ['id', 'TEXT', false, true],
      ['user_id', 'TEXT', true, false],
      ['name', 'TEXT', true, false],
      ['token_hash', 'TEXT', true, false],
      ['token_hint', 'TEXT', true, false],
      ['created_at', 'TEXT', true, false],
      ['expires_at', 'TEXT', false, false],
      ['last_used_at', 'TEXT', false, false],
    ]);
  });

  it('creates the user_id index', () => {
    applyTarget(db);
    const indexes = db.prepare('PRAGMA index_list(api_tokens)').all() as { name: string }[];
    expect(indexes.map((i) => i.name)).toContain('idx_api_tokens_user_id');
    const cols = db.prepare("PRAGMA index_info('idx_api_tokens_user_id')").all() as {
      name: string;
    }[];
    expect(cols.map((c) => c.name)).toEqual(['user_id']);
  });

  it('stores a token without expiry and without a last use', () => {
    applyTarget(db);
    insertUser(db, 'u1');
    insertToken(db, { expiresAt: null });
    const row = db.prepare('SELECT expires_at, last_used_at FROM api_tokens').get() as {
      expires_at: string | null;
      last_used_at: string | null;
    };
    expect(row).toEqual({ expires_at: null, last_used_at: null });
  });

  it('refuses a second token with the same hash', () => {
    applyTarget(db);
    insertUser(db, 'u1');
    insertToken(db, { id: 't1', hash: 'same' });
    expect(() => insertToken(db, { id: 't2', hash: 'same' })).toThrow(/UNIQUE/);
  });

  it('refuses a token for an unknown user', () => {
    applyTarget(db);
    expect(() => insertToken(db, { userId: 'ghost' })).toThrow(/FOREIGN KEY/);
  });

  it('refuses a missing name, hash, hint or created_at', () => {
    applyTarget(db);
    insertUser(db, 'u1');
    for (const column of ['name', 'token_hash', 'token_hint', 'created_at']) {
      const values: Record<string, string | null> = {
        id: 'x',
        user_id: 'u1',
        name: 'n',
        token_hash: 'h',
        token_hint: 'abcd',
        created_at: '2026-01-01T00:00:00.000Z',
      };
      values[column] = null;
      expect(() =>
        db
          .prepare(
            `INSERT INTO api_tokens (id, user_id, name, token_hash, token_hint, created_at)
             VALUES (@id, @user_id, @name, @token_hash, @token_hint, @created_at)`,
          )
          .run(values),
      ).toThrow(/NOT NULL/);
    }
  });

  it('deletes the tokens of a user when the user is deleted, and only theirs', () => {
    applyTarget(db);
    insertUser(db, 'u1');
    insertUser(db, 'u2');
    insertToken(db, { id: 't1', userId: 'u1', hash: 'h1' });
    insertToken(db, { id: 't2', userId: 'u1', hash: 'h2' });
    insertToken(db, { id: 't3', userId: 'u2', hash: 'h3' });
    db.prepare('DELETE FROM users WHERE id = ?').run('u1');
    const left = db.prepare('SELECT id FROM api_tokens').all() as { id: string }[];
    expect(left).toEqual([{ id: 't3' }]);
  });

  it('is recorded by the migration runner and does not run twice', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cs-mig-0050-runner-'));
    const link = join(dir, TARGET_MIGRATION);
    symlinkSync(join(MIGRATIONS_DIR, TARGET_MIGRATION), link);
    try {
      runMigrations(db, dir);
      runMigrations(db, dir);
      const applied = db
        .prepare('SELECT name FROM _migrations WHERE name = ?')
        .all(TARGET_MIGRATION);
      expect(applied).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
