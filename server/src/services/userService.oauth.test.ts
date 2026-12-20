/**
 * updateUserById and OAuth admin scope (ADR-043 §9, AC 37).
 * Mutations caught: stripping on the wrong role, stripping outside the transaction, stripping
 * other users' grants, restoring admin on re-promotion.
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { runMigrations } from '../db/migrate.js';
import * as schema from '../db/schema.js';
import * as userService from './userService.js';

const TS = '2026-12-01T10:00:00.000Z';

describe('userService.updateUserById and OAuth scopes', () => {
  let sqlite: Database.Database;
  let db: BetterSQLite3Database<typeof schema>;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    runMigrations(sqlite);
    db = drizzle(sqlite, { schema });
    for (const [id, role] of [
      ['root', 'admin'],
      ['other', 'admin'],
      ['plain', 'member'],
    ] as const) {
      sqlite
        .prepare(
          `INSERT INTO users (id, email, display_name, role, auth_provider, created_at, updated_at) VALUES (?, ?, ?, ?, 'local', ?, ?)`,
        )
        .run(id, `${id}@example.com`, id, role, TS, TS);
    }
    sqlite
      .prepare(
        `INSERT INTO oauth_clients (id, redirect_uris, grant_types, created_at) VALUES ('c1','[]','[]',?)`,
      )
      .run(TS);
    for (const [gid, uid] of [
      ['g-root', 'root'],
      ['g-other', 'other'],
    ]) {
      sqlite
        .prepare(
          `INSERT INTO oauth_grants (id, user_id, client_id, scope, resource, redirect_uri, redirect_uri_given, code_challenge, created_at, activated_at) VALUES (?, ?, 'c1', 'project admin', 'r', 'https://app.example.com/cb', 1, 'c', ?, ?)`,
        )
        .run(gid, uid, TS, TS);
      sqlite
        .prepare(
          `INSERT INTO oauth_tokens (id, grant_id, kind, token_hash, scope, created_at, expires_at) VALUES (?, ?, 'access', ?, 'project admin', ?, ?)`,
        )
        .run(`t-${gid}`, gid, `h-${gid}`, TS, TS);
    }
  });

  afterEach(() => {
    sqlite.close();
  });

  const scopes = () => ({
    grants: Object.fromEntries(
      (
        sqlite.prepare('SELECT id, scope FROM oauth_grants').all() as {
          id: string;
          scope: string;
        }[]
      ).map((r) => [r.id, r.scope]),
    ),
    tokens: Object.fromEntries(
      (
        sqlite.prepare('SELECT id, scope FROM oauth_tokens').all() as {
          id: string;
          scope: string;
        }[]
      ).map((r) => [r.id, r.scope]),
    ),
  });
  const roleOf = (id: string) =>
    db.select().from(schema.users).where(eq(schema.users.id, id)).get()?.role;

  it('removes admin from the grants and tokens of a demoted user, and only theirs', () => {
    const row = userService.updateUserById(db, 'root', { role: 'member' });
    expect(row.role).toBe('member');
    expect(scopes()).toEqual({
      grants: { 'g-root': 'project', 'g-other': 'project admin' },
      tokens: { 't-g-root': 'project', 't-g-other': 'project admin' },
    });
  });

  // Mutation caught: restoring admin when the role goes back to admin.
  it('does not restore admin on re-promotion', () => {
    userService.updateUserById(db, 'root', { role: 'member' });
    userService.updateUserById(db, 'root', { role: 'admin' });
    expect(roleOf('root')).toBe('admin');
    expect(scopes().grants['g-root']).toBe('project');
    expect(scopes().tokens['t-g-root']).toBe('project');
  });

  it('changes no scopes on a promotion, a name change or an email change', () => {
    const before = scopes();
    userService.updateUserById(db, 'root', { displayName: 'Renamed' });
    userService.updateUserById(db, 'root', { email: 'renamed@example.com' });
    userService.updateUserById(db, 'root', { role: 'admin' });
    userService.updateUserById(db, 'plain', { role: 'admin' });
    expect(scopes()).toEqual(before);
  });

  it('demotes a user without any grants', () => {
    expect(userService.updateUserById(db, 'other', { role: 'member' }).role).toBe('member');
    userService.updateUserById(db, 'plain', { role: 'member' });
    expect(roleOf('plain')).toBe('member');
  });

  // Mutation caught: running the strip outside the transaction (a failure would leave admin demoted
  // while the scopes stay).
  it('rolls the role change back when stripping fails (same transaction)', () => {
    sqlite.exec(
      `CREATE TRIGGER boom BEFORE UPDATE ON oauth_grants BEGIN SELECT RAISE(ABORT, 'boom'); END`,
    );
    expect(() => userService.updateUserById(db, 'root', { role: 'member' })).toThrow(/boom/);
    expect(roleOf('root')).toBe('admin');
    expect(scopes().tokens['t-g-root']).toBe('project admin');
  });

  it('keeps the email conflict check', () => {
    expect(() => userService.updateUserById(db, 'root', { email: 'other@example.com' })).toThrow(
      /Email already in use/,
    );
  });
});
