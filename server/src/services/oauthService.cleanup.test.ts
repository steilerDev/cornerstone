/**
 * cleanupExpired boundaries (AC 39, C6). Mutations caught: lt vs lte at each boundary, a dropped
 * kind filter (refresh tokens deleted by expires_at NULL logic), a dropped activated_at guard
 * (active grants deleted), a dropped NOT EXISTS (clients with grants deleted), 30-day retention
 * of used refresh tokens shortened.
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import * as schema from '../db/schema.js';
import { cleanupExpired } from './oauthService.js';

const NOW = new Date('2026-12-01T10:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();

describe('cleanupExpired', () => {
  let sqlite: Database.Database;
  let db: BetterSQLite3Database<typeof schema>;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    runMigrations(sqlite);
    db = drizzle(sqlite, { schema });
    sqlite
      .prepare(
        `INSERT INTO users (id, email, display_name, role, auth_provider, created_at, updated_at) VALUES ('u1','u1@example.com','U','member','local',?,?)`,
      )
      .run(iso(-500 * DAY), iso(-500 * DAY));
  });

  afterEach(() => {
    sqlite.close();
  });

  const ids = (table: string): string[] =>
    (sqlite.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as { id: string }[]).map(
      (r) => r.id,
    );

  function client(id: string, createdAt: string, lastUsedAt: string | null = null) {
    sqlite
      .prepare(
        `INSERT INTO oauth_clients (id, redirect_uris, grant_types, created_at, last_used_at) VALUES (?, '[]', '[]', ?, ?)`,
      )
      .run(id, createdAt, lastUsedAt);
  }
  function grant(id: string, clientId: string, createdAt: string, activatedAt: string | null) {
    sqlite
      .prepare(
        `INSERT INTO oauth_grants (id, user_id, client_id, scope, resource, redirect_uri, redirect_uri_given, code_challenge, created_at, activated_at) VALUES (?, 'u1', ?, 'project', 'r', 'https://app.example.com/cb', 1, 'c', ?, ?)`,
      )
      .run(id, clientId, createdAt, activatedAt);
  }
  function token(
    id: string,
    grantId: string,
    kind: string,
    expiresAt: string | null,
    usedAt: string | null = null,
  ) {
    sqlite
      .prepare(
        `INSERT INTO oauth_tokens (id, grant_id, kind, token_hash, scope, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, 'project', ?, ?, ?)`,
      )
      .run(id, grantId, kind, `h-${id}`, iso(-1000 * DAY), expiresAt, usedAt);
  }
  function request(id: string, clientId: string, expiresAt: string) {
    sqlite
      .prepare(
        `INSERT INTO oauth_authorization_requests (id, client_id, redirect_uri, redirect_uri_given, scope, code_challenge, resource, created_at, expires_at) VALUES (?, ?, 'https://app.example.com/cb', 1, 'project', 'c', 'r', ?, ?)`,
      )
      .run(id, clientId, iso(-1000 * DAY), expiresAt);
  }

  const zero = {
    requests: 0,
    codesAndAccess: 0,
    usedRefresh: 0,
    inactiveGrants: 0,
    deadGrants: 0,
    pendingClients: 0,
    staleClients: 0,
  };

  it('does nothing on an empty database', () => {
    expect(cleanupExpired(db, NOW)).toEqual(zero);
  });

  it('works without the optional now argument', () => {
    expect(cleanupExpired(db)).toEqual(zero);
  });

  it('rule 1: deletes authorization requests expired before now, keeps one expiring exactly now or later', () => {
    client('c1', iso(-1 * HOUR), iso(-1 * HOUR));
    request('r-past', 'c1', iso(-1));
    request('r-now', 'c1', iso(0));
    request('r-future', 'c1', iso(MIN));
    expect(cleanupExpired(db, NOW)).toEqual({ ...zero, requests: 1 });
    expect(ids('oauth_authorization_requests')).toEqual(['r-future', 'r-now']);
  });

  it('rule 2: deletes expired codes and access tokens at the boundary and never a refresh token', () => {
    client('c1', iso(-1 * HOUR), iso(-1 * HOUR));
    grant('g1', 'c1', iso(-1 * HOUR), iso(-1 * HOUR));
    token('code-old', 'g1', 'code', iso(-1));
    token('code-now', 'g1', 'code', iso(0));
    token('acc-old', 'g1', 'access', iso(-1));
    token('acc-live', 'g1', 'access', iso(1));
    token('ref-live', 'g1', 'refresh', null);
    expect(cleanupExpired(db, NOW)).toEqual({ ...zero, codesAndAccess: 2 });
    expect(ids('oauth_tokens')).toEqual(['acc-live', 'code-now', 'ref-live']);
  });

  it('rule 3: keeps a used refresh token 29 days and deletes it at 31 (C6)', () => {
    client('c1', iso(-1 * HOUR), iso(-1 * HOUR));
    grant('g1', 'c1', iso(-100 * DAY), iso(-100 * DAY));
    token('used-29d', 'g1', 'refresh', null, iso(-29 * DAY));
    token('used-30d-exact', 'g1', 'refresh', null, iso(-30 * DAY));
    token('used-30d-1ms', 'g1', 'refresh', null, iso(-30 * DAY - 1));
    token('used-31d', 'g1', 'refresh', null, iso(-31 * DAY));
    token('never-used', 'g1', 'refresh', null, null);
    expect(cleanupExpired(db, NOW)).toEqual({ ...zero, usedRefresh: 2 });
    expect(ids('oauth_tokens')).toEqual(['never-used', 'used-29d', 'used-30d-exact']);
  });

  it('rule 3: does not apply the used-at retention to codes', () => {
    client('c1', iso(-1 * HOUR), iso(-1 * HOUR));
    grant('g1', 'c1', iso(-1 * HOUR), iso(-1 * HOUR));
    token('ref-live', 'g1', 'refresh', null);
    token('code-used', 'g1', 'code', iso(1), iso(-90 * DAY));
    expect(cleanupExpired(db, NOW)).toEqual(zero);
    expect(ids('oauth_tokens')).toEqual(['code-used', 'ref-live']);
  });

  it('rule 4: deletes never-activated grants older than 15 minutes, with their tokens', () => {
    client('c1', iso(-1 * HOUR), iso(-1 * HOUR));
    grant('g-old', 'c1', iso(-15 * MIN - 1), null);
    grant('g-edge', 'c1', iso(-15 * MIN), null);
    grant('g-new', 'c1', iso(-1 * MIN), null);
    token('t-old', 'g-old', 'code', iso(1 * HOUR));
    expect(cleanupExpired(db, NOW)).toEqual({ ...zero, inactiveGrants: 1 });
    expect(ids('oauth_grants')).toEqual(['g-edge', 'g-new']);
    expect(ids('oauth_tokens')).toEqual([]);
  });

  it('rule 5: deletes a client never used after 24 hours, keeps it at exactly 24 hours', () => {
    client('c-old', iso(-24 * HOUR - 1));
    client('c-edge', iso(-24 * HOUR));
    client('c-new', iso(-1 * HOUR));
    expect(cleanupExpired(db, NOW)).toEqual({ ...zero, pendingClients: 1 });
    expect(ids('oauth_clients')).toEqual(['c-edge', 'c-new']);
  });

  it('rule 6: deletes a grantless client idle 90 days, keeps it at exactly 90 days or with a grant', () => {
    client('c-stale', iso(-300 * DAY), iso(-90 * DAY - 1));
    client('c-edge', iso(-300 * DAY), iso(-90 * DAY));
    client('c-recent', iso(-300 * DAY), iso(-10 * DAY));
    client('c-with-grant', iso(-300 * DAY), iso(-200 * DAY));
    grant('g1', 'c-with-grant', iso(-200 * DAY), iso(-200 * DAY));
    token('ref', 'g1', 'refresh', null);
    expect(cleanupExpired(db, NOW)).toEqual({ ...zero, staleClients: 1 });
    expect(ids('oauth_clients')).toEqual(['c-edge', 'c-recent', 'c-with-grant']);
    expect(ids('oauth_grants')).toEqual(['g1']);
  });

  // Mutation caught: any rule that reaps active connections after inactivity (AC 39a).
  it('keeps an active grant, its live refresh token and its client at +400 days', () => {
    client('c1', iso(-500 * DAY), iso(-400 * DAY));
    grant('g1', 'c1', iso(-400 * DAY), iso(-400 * DAY));
    token('ref', 'g1', 'refresh', null, null);
    expect(cleanupExpired(db, NOW)).toEqual(zero);
    expect(ids('oauth_grants')).toEqual(['g1']);
    expect(ids('oauth_tokens')).toEqual(['ref']);
    expect(ids('oauth_clients')).toEqual(['c1']);
    const later = new Date(NOW.getTime() + 400 * DAY);
    expect(cleanupExpired(db, later)).toEqual(zero);
    expect(ids('oauth_tokens')).toEqual(['ref']);
  });

  it('reports one count per rule in a single pass', () => {
    client('c-pending', iso(-2 * DAY));
    client('c-used', iso(-300 * DAY), iso(-100 * DAY));
    client('c-live', iso(-3 * HOUR), iso(-1 * HOUR));
    request('r', 'c-live', iso(-1));
    grant('g-inactive', 'c-live', iso(-1 * HOUR), null);
    grant('g-active', 'c-live', iso(-1 * HOUR), iso(-1 * HOUR));
    token('x1', 'g-active', 'access', iso(-1));
    token('x2', 'g-active', 'refresh', null, iso(-40 * DAY));
    expect(cleanupExpired(db, NOW)).toEqual({
      requests: 1,
      codesAndAccess: 1,
      usedRefresh: 1,
      inactiveGrants: 1,
      deadGrants: 1,
      pendingClients: 1,
      staleClients: 1,
    });
  });
  describe('rule 7: dead grants', () => {
    function liveClient() {
      client('c1', iso(-1 * HOUR), iso(-1 * HOUR));
    }

    // Mutation caught: > vs >= on the access-token expiry in the NOT EXISTS (kept one tick too long).
    it('deletes an access-only grant whose access token expires exactly now, keeps it 1 ms before', () => {
      liveClient();
      grant('g-edge', 'c1', iso(-1 * HOUR), iso(-1 * HOUR));
      token('a-edge', 'g-edge', 'access', iso(0));
      grant('g-live', 'c1', iso(-1 * HOUR), iso(-1 * HOUR));
      token('a-live', 'g-live', 'access', iso(1));
      // codes and access (rule 2) delete only the expired token, the dead grant is rule 7
      expect(cleanupExpired(db, NOW)).toEqual({ ...zero, deadGrants: 1 });
      expect(ids('oauth_grants')).toEqual(['g-live']);
      expect(ids('oauth_tokens')).toEqual(['a-live']);
    });

    it('deletes the grant with its already expired token rows by cascade and counts it', () => {
      liveClient();
      grant('g1', 'c1', iso(-1 * HOUR), iso(-1 * HOUR));
      token('a1', 'g1', 'access', iso(-1 * MIN));
      token('a2', 'g1', 'access', iso(-2 * MIN));
      const res = cleanupExpired(db, NOW);
      expect(res.deadGrants).toBe(1);
      expect(res.codesAndAccess).toBe(2);
      expect(ids('oauth_grants')).toEqual([]);
      expect(ids('oauth_tokens')).toEqual([]);
    });

    // Mutation caught: treating the grant as dead when only the access token expired.
    it('keeps a refresh-capable grant with an expired access token and an unused refresh token, also at +400 days', () => {
      liveClient();
      grant('g1', 'c1', iso(-1 * HOUR), iso(-1 * HOUR));
      token('a1', 'g1', 'access', iso(-1 * MIN));
      token('r1', 'g1', 'refresh', null);
      expect(cleanupExpired(db, NOW)).toEqual({ ...zero, codesAndAccess: 1 });
      expect(ids('oauth_grants')).toEqual(['g1']);
      const later = new Date(NOW.getTime() + 400 * DAY);
      expect(cleanupExpired(db, later)).toEqual(zero);
      expect(ids('oauth_grants')).toEqual(['g1']);
      expect(ids('oauth_tokens')).toEqual(['r1']);
    });

    it('keeps a grant with a used refresh token while its access token is live', () => {
      liveClient();
      grant('g1', 'c1', iso(-1 * HOUR), iso(-1 * HOUR));
      token('a1', 'g1', 'access', iso(MIN));
      token('r1', 'g1', 'refresh', null, iso(-1 * MIN));
      expect(cleanupExpired(db, NOW)).toEqual(zero);
      expect(ids('oauth_grants')).toEqual(['g1']);
    });

    it('deletes a grant whose refresh token is used and whose access token is expired', () => {
      liveClient();
      grant('g1', 'c1', iso(-1 * HOUR), iso(-1 * HOUR));
      token('a1', 'g1', 'access', iso(-1 * MIN));
      token('r1', 'g1', 'refresh', null, iso(-1 * MIN));
      expect(cleanupExpired(db, NOW)).toEqual({ ...zero, codesAndAccess: 1, deadGrants: 1 });
      expect(ids('oauth_grants')).toEqual([]);
      expect(ids('oauth_tokens')).toEqual([]);
    });

    it('does not count a live code as keeping an activated grant alive', () => {
      liveClient();
      grant('g1', 'c1', iso(-1 * HOUR), iso(-1 * HOUR));
      token('c1', 'g1', 'code', iso(MIN));
      expect(cleanupExpired(db, NOW)).toEqual({ ...zero, deadGrants: 1 });
      expect(ids('oauth_grants')).toEqual([]);
    });

    // Mutation caught: a dropped activated_at IS NOT NULL guard (would kill fresh consents).
    it('does not match a never-activated grant; only the 15-minute rule reaps it', () => {
      liveClient();
      grant('g-new', 'c1', iso(-1 * MIN), null);
      token('code', 'g-new', 'code', iso(MIN));
      expect(cleanupExpired(db, NOW)).toEqual(zero);
      expect(ids('oauth_grants')).toEqual(['g-new']);
      expect(cleanupExpired(db, at15())).toEqual({
        ...zero,
        requests: 0,
        codesAndAccess: 1,
        inactiveGrants: 1,
      });
    });

    // Mutation caught: ordering dependence (result would differ if rule 2 ran later or earlier).
    it('decides against now, not against what earlier rules deleted', () => {
      liveClient();
      grant('g1', 'c1', iso(-1 * HOUR), iso(-1 * HOUR));
      token('a1', 'g1', 'access', iso(-1));
      const first = cleanupExpired(db, NOW);
      expect(first.deadGrants).toBe(1);
      expect(cleanupExpired(db, NOW)).toEqual(zero);
    });

    function at15() {
      return new Date(NOW.getTime() + 15 * MIN + 1);
    }
  });
});
