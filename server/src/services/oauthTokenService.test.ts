import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { createHash, randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { runMigrations } from '../db/migrate.js';
import * as schema from '../db/schema.js';
import { oauthClients, oauthGrants, oauthTokens } from '../db/schema.js';
import { OAuthProtocolError } from '../errors/OAuthError.js';
import { registerClient } from './oauthClientService.js';
import { createAuthorizationRequest, decideAuthorizationRequest } from './oauthService.js';
import * as tokens from './oauthTokenService.js';
import type { OAuthLogger } from './oauthTokenService.js';

const NOW = new Date('2026-12-01T10:00:00.000Z');
const SEC = 1000;
const MIN = 60 * SEC;
const DAY = 24 * 60 * MIN;
const RESOURCE = 'https://cornerstone.example.com/mcp';
const ISSUER = 'https://cornerstone.example.com';
const REDIRECT = 'https://app.example.com/cb';
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

function thrown(fn: () => unknown): OAuthProtocolError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(OAuthProtocolError);
    return e as OAuthProtocolError;
  }
  throw new Error('expected a throw');
}

type DB = BetterSQLite3Database<typeof schema>;

describe('oauthTokenService', () => {
  let sqlite: Database.Database;
  let db: DB;
  let clientId: string;
  let warn: jest.Mock<OAuthLogger['warn']>;
  let log: OAuthLogger;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    runMigrations(sqlite);
    db = drizzle(sqlite, { schema });
    clientId = registerClient(
      db,
      {
        redirect_uris: [REDIRECT, 'http://127.0.0.1/cb'],
        grant_types: ['authorization_code', 'refresh_token'],
      },
      NOW,
    ).client_id;
    warn = jest.fn<OAuthLogger['warn']>();
    log = { warn };
    addUser('alice');
  });

  afterEach(() => {
    sqlite.close();
  });

  function addUser(id: string, role: 'admin' | 'member' = 'member') {
    db.insert(schema.users)
      .values({
        id,
        email: `${id}@example.com`,
        displayName: id,
        role,
        authProvider: 'local',
        createdAt: NOW.toISOString(),
        updatedAt: NOW.toISOString(),
      })
      .run();
    return { id, role };
  }

  /** Runs the consent flow and returns the code with the PKCE verifier. */
  function consent(
    over: {
      userId?: string;
      role?: 'admin' | 'member';
      client?: string;
      given?: boolean;
      scopes?: ('project' | 'admin')[];
      chosen?: ('project' | 'admin')[];
      now?: Date;
    } = {},
  ) {
    const userId = over.userId ?? 'alice';
    const verifier = randomBytes(32).toString('base64url');
    const now = over.now ?? NOW;
    const reqId = createAuthorizationRequest(
      db,
      {
        clientId: over.client ?? clientId,
        redirectUri: REDIRECT,
        redirectUriGiven: over.given ?? true,
        scopes: over.scopes ?? [],
        state: null,
        codeChallenge: challengeOf(verifier),
        resource: RESOURCE,
      },
      now,
    );
    const res = decideAuthorizationRequest(
      db,
      reqId,
      { id: userId, role: over.role ?? 'member' },
      { decision: 'allow', scopes: over.chosen },
      ISSUER,
      now,
    );
    const code = new URL(res.redirectUrl).searchParams.get('code')!;
    return { code, verifier, grantId: res.grantId!, clientId: over.client ?? clientId };
  }

  function exchange(
    c: { code: string; verifier: string; clientId?: string },
    over: Partial<Parameters<typeof tokens.exchangeAuthorizationCode>[1]> = {},
    now = NOW,
  ) {
    return tokens.exchangeAuthorizationCode(
      db,
      {
        code: c.code,
        clientId: c.clientId ?? clientId,
        codeVerifier: c.verifier,
        redirectUri: REDIRECT,
        resource: RESOURCE,
        log,
        ...over,
      },
      now,
    );
  }

  /** consent + exchange; the client is refresh-capable, so a refresh token is always present. */
  function connect(over: Parameters<typeof consent>[0] = {}) {
    const c = consent(over);
    const res = exchange(c, {}, over.now ?? NOW);
    expect(res.refresh_token).toBeDefined();
    return { ...c, ...res, refresh_token: res.refresh_token as string };
  }

  const count = (t: 'oauth_tokens' | 'oauth_grants') =>
    (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  const grantRow = (id: string) =>
    db.select().from(oauthGrants).where(eq(oauthGrants.id, id)).get();
  const tokenByKind = (grantId: string, kind: string) =>
    db
      .select()
      .from(oauthTokens)
      .where(eq(oauthTokens.grantId, grantId))
      .all()
      .filter((t) => t.kind === kind);

  describe('hashSecret', () => {
    it('is the lower-case hex SHA-256', () => {
      expect(tokens.hashSecret('abc')).toBe(
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      );
    });
  });

  describe('exchangeAuthorizationCode', () => {
    it('issues access and refresh tokens, activates the grant and consumes the code (AC 23, 28, 29)', () => {
      const c = consent();
      const res = exchange(c);
      expect(res.access_token).toMatch(/^csat_[0-9a-f]{64}$/);
      expect(res.refresh_token).toMatch(/^csrt_[0-9a-f]{64}$/);
      expect(res.token_type).toBe('Bearer');
      expect(res.expires_in).toBe(3600);
      expect(res.scope).toBe('project');

      const grant = grantRow(c.grantId)!;
      expect(grant.activatedAt).toBe(NOW.toISOString());
      expect(grant.lastUsedAt).toBe(NOW.toISOString());
      const [code] = tokenByKind(c.grantId, 'code');
      expect(code?.usedAt).toBe(NOW.toISOString());
      const [access] = tokenByKind(c.grantId, 'access');
      expect(access?.expiresAt).toBe(at(3600 * SEC).toISOString());
      expect(access?.scope).toBe('project');
      const [refresh] = tokenByKind(c.grantId, 'refresh');
      expect(refresh?.expiresAt).toBeNull();
      expect(refresh?.usedAt).toBeNull();
      expect(
        db.select().from(oauthClients).where(eq(oauthClients.id, clientId)).get()?.lastUsedAt,
      ).toBe(NOW.toISOString());
    });

    // Mutation caught: storing a raw secret (AC 30).
    it('keeps only SHA-256 hashes in the database', () => {
      const c = consent();
      const res = exchange(c);
      const dump = JSON.stringify(
        ['oauth_tokens', 'oauth_grants', 'oauth_clients', 'oauth_authorization_requests'].map((t) =>
          sqlite.prepare(`SELECT * FROM ${t}`).all(),
        ),
      );
      for (const secret of [c.code, res.access_token, res.refresh_token]) {
        expect(dump).not.toContain(secret);
      }
      const hashes = (
        sqlite.prepare('SELECT token_hash FROM oauth_tokens').all() as { token_hash: string }[]
      ).map((r) => r.token_hash);
      expect(hashes).toContain(tokens.hashSecret(res.access_token));
      expect(hashes).toContain(tokens.hashSecret(res.refresh_token as string));
      expect(hashes).toContain(tokens.hashSecret(c.code));
    });

    it('returns the admin scope when the grant has it', () => {
      addUser('root', 'admin');
      const c = connect({
        userId: 'root',
        role: 'admin',
        scopes: ['admin'],
        chosen: ['project', 'admin'],
      });
      expect(c.scope).toBe('project admin');
    });

    it('works without the optional now argument', () => {
      const c = consent({ now: new Date() });
      const res = tokens.exchangeAuthorizationCode(db, {
        code: c.code,
        clientId,
        codeVerifier: c.verifier,
        redirectUri: REDIRECT,
      });
      expect(res.access_token).toMatch(/^csat_/);
    });

    it('accepts a trailing-slash resource and an omitted resource', () => {
      const a = consent();
      expect(() => exchange(a, { resource: `${RESOURCE}/` })).not.toThrow();
      const b = consent();
      expect(() => exchange(b, { resource: undefined })).not.toThrow();
    });

    it('accepts no redirect_uri when none was given at authorize time', () => {
      const c = consent({ given: false });
      expect(() => exchange(c, { redirectUri: undefined })).not.toThrow();
    });

    it("replaces an earlier grant of the same user and client, but not other users' or other clients'", () => {
      addUser('bob');
      const other = registerClient(db, { redirect_uris: [REDIRECT] }, NOW).client_id;
      const first = connect();
      const bobs = connect({ userId: 'bob' });
      const otherClient = connect({ client: other });
      const second = connect();
      expect(grantRow(first.grantId)).toBeUndefined();
      expect(tokenByKind(first.grantId, 'refresh')).toHaveLength(0);
      expect(grantRow(second.grantId)).toBeDefined();
      expect(grantRow(bobs.grantId)).toBeDefined();
      expect(grantRow(otherClient.grantId)).toBeDefined();
    });

    describe('failures issue nothing and keep the code usable', () => {
      const snapshot = () =>
        JSON.stringify([
          sqlite.prepare('SELECT * FROM oauth_tokens ORDER BY id').all(),
          sqlite.prepare('SELECT * FROM oauth_grants ORDER BY id').all(),
        ]);

      // Mutation caught: consuming the code before the PKCE / client / redirect / resource checks.
      it.each<
        [
          string,
          (
            c: ReturnType<typeof consent>,
          ) => Partial<Parameters<typeof tokens.exchangeAuthorizationCode>[1]>,
          string,
          boolean,
        ]
      >([
        [
          'a wrong code_verifier',
          () => ({ codeVerifier: randomBytes(32).toString('base64url') }),
          'invalid_grant',
          true,
        ],
        [
          'a code_verifier below 43 characters',
          () => ({ codeVerifier: 'short' }),
          'invalid_grant',
          true,
        ],
        [
          'a code_verifier with illegal characters',
          () => ({ codeVerifier: `${'a'.repeat(42)}!` }),
          'invalid_grant',
          true,
        ],
        [
          'a missing redirect_uri that was given',
          () => ({ redirectUri: undefined }),
          'invalid_request',
          false,
        ],
        [
          'a different redirect_uri (C4)',
          () => ({ redirectUri: 'https://app.example.com/other' }),
          'invalid_grant',
          false,
        ],
        [
          'a different resource (C5)',
          () => ({ resource: 'https://other.example.com/mcp' }),
          'invalid_target',
          false,
        ],
        [
          'a resource with a query',
          () => ({ resource: `${RESOURCE}?x=1` }),
          'invalid_target',
          false,
        ],
      ])('%s', (_label, over, error, counts) => {
        const c = consent();
        const before = snapshot();
        const err = thrown(() => exchange(c, over(c)));
        expect([err.error, err.statusCode, err.options.countsAsFailure ?? false]).toEqual([
          error,
          400,
          counts,
        ]);
        expect(snapshot()).toBe(before);
        expect(warn).not.toHaveBeenCalled();
        expect(() => exchange(c)).not.toThrow();
      });

      it('refuses a code of another client with invalid_grant (C4), not counted, code still usable', () => {
        const other = registerClient(db, { redirect_uris: [REDIRECT] }, NOW).client_id;
        const c = consent();
        const before = snapshot();
        const err = thrown(() => exchange(c, { clientId: other }));
        expect([err.error, err.options.countsAsFailure ?? false]).toEqual(['invalid_grant', false]);
        expect(snapshot()).toBe(before);
        expect(() => exchange(c)).not.toThrow();
      });

      it('refuses an unknown or malformed client_id with invalid_client, not counted', () => {
        const c = consent();
        for (const id of [`csc_${'f'.repeat(32)}`, 'nope', '']) {
          const err = thrown(() => exchange(c, { clientId: id }));
          expect([err.error, err.options.countsAsFailure ?? false]).toEqual([
            'invalid_client',
            false,
          ]);
        }
        expect(() => exchange(c)).not.toThrow();
      });

      it('refuses a code whose user was deactivated', () => {
        const c = consent();
        db.update(schema.users)
          .set({ deactivatedAt: NOW.toISOString() })
          .where(eq(schema.users.id, 'alice'))
          .run();
        const err = thrown(() => exchange(c));
        expect(err.error).toBe('invalid_grant');
        expect(tokenByKind(c.grantId, 'access')).toHaveLength(0);
      });
    });

    describe('code lifetime', () => {
      // Mutation caught: <= vs < on the 120 s TTL.
      it('works 1 ms before expiry and fails at expiry', () => {
        const c1 = consent();
        expect(() => exchange(c1, {}, at(120 * SEC - 1))).not.toThrow();
        const c2 = consent();
        const err = thrown(() => exchange(c2, {}, at(120 * SEC)));
        expect([err.error, err.options.countsAsFailure]).toEqual(['invalid_grant', true]);
      });
    });

    describe('unusable codes count as failures', () => {
      it.each([
        ['an unknown code', `csac_${'1'.repeat(64)}`],
        ['a malformed code', 'csac_short'],
        ['an empty code', ''],
        ['an access token', `csat_${'1'.repeat(64)}`],
      ])('%s', (_label, code) => {
        const err = thrown(() => exchange({ code, verifier: 'v'.repeat(43) }));
        expect([err.error, err.options.countsAsFailure]).toEqual(['invalid_grant', true]);
      });

      // Mutation caught: a code row of another kind accepted (token_hash lookup without kind).
      it('does not accept a refresh token string as a code even if its hash is stored', () => {
        const c = connect();
        const err = thrown(() => exchange({ code: c.refresh_token, verifier: c.verifier }));
        expect(err.error).toBe('invalid_grant');
      });
    });

    describe('code reuse (AC 25)', () => {
      // Mutation caught: a dropped used_at check; the grant deletion not surviving the error.
      it('deletes the grant and every token of it, logs one warning, and answers invalid_grant', () => {
        const c = consent();
        const first = exchange(c);
        expect(count('oauth_tokens')).toBe(3);
        const err = thrown(() => exchange(c, {}, at(10 * SEC)));
        expect([err.error, err.options.countsAsFailure]).toEqual(['invalid_grant', true]);
        expect(grantRow(c.grantId)).toBeUndefined();
        expect(count('oauth_tokens')).toBe(0);
        expect(tokens.validateAccessToken(db, first.access_token, at(10 * SEC))).toBeNull();
        expect(warn).toHaveBeenCalledTimes(1);
        const [obj, msg] = warn.mock.calls[0]!;
        expect(obj).toEqual({ grantId: c.grantId, clientId });
        expect(msg).toBe('OAuth authorization code reused; grant deleted');
        expect(JSON.stringify(warn.mock.calls)).not.toContain(c.code);
      });

      it('does not need a logger', () => {
        const c = consent({ now: new Date() });
        const p = { code: c.code, clientId, codeVerifier: c.verifier, redirectUri: REDIRECT };
        tokens.exchangeAuthorizationCode(db, p);
        const err = thrown(() => tokens.exchangeAuthorizationCode(db, p));
        expect(err.error).toBe('invalid_grant');
        expect(grantRow(c.grantId)).toBeUndefined();
      });

      it('does not touch another grant of the same user', () => {
        const other = registerClient(db, { redirect_uris: [REDIRECT] }, NOW).client_id;
        const keep = connect({ client: other });
        const c = consent();
        exchange(c);
        thrown(() => exchange(c));
        expect(grantRow(keep.grantId)).toBeDefined();
      });
    });
  });

  describe('refreshAccessToken', () => {
    const refresh = (
      refreshToken: string,
      over: Partial<Parameters<typeof tokens.refreshAccessToken>[1]> = {},
      now = NOW,
    ) => {
      const res = tokens.refreshAccessToken(db, { refreshToken, clientId, log, ...over }, now);
      expect(res.refresh_token).toBeDefined();
      return { ...res, refresh_token: res.refresh_token as string };
    };

    it('rotates: new access and refresh tokens, the old refresh token is marked used (AC 26)', () => {
      const t = connect();
      const later = at(30 * MIN);
      const res = refresh(t.refresh_token, {}, later);
      expect(res.access_token).toMatch(/^csat_[0-9a-f]{64}$/);
      expect(res.refresh_token).toMatch(/^csrt_[0-9a-f]{64}$/);
      expect(res.access_token).not.toBe(t.access_token);
      expect(res.refresh_token).not.toBe(t.refresh_token);
      expect(res).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'project' });
      const old = db
        .select()
        .from(oauthTokens)
        .where(eq(oauthTokens.tokenHash, tokens.hashSecret(t.refresh_token)))
        .get();
      expect(old?.usedAt).toBe(later.toISOString());
      expect(grantRow(t.grantId)?.lastUsedAt).toBe(later.toISOString());
      expect(tokens.validateAccessToken(db, res.access_token, later)).not.toBeNull();
    });

    it('works without the optional now argument', () => {
      const t = connect({ now: new Date() });
      const res = tokens.refreshAccessToken(db, { refreshToken: t.refresh_token, clientId });
      expect(res.access_token).toMatch(/^csat_/);
    });

    it('chains rotations', () => {
      const a = connect();
      const b = refresh(a.refresh_token, {}, at(MIN));
      const c = refresh(b.refresh_token, {}, at(2 * MIN));
      expect(c.refresh_token).not.toBe(b.refresh_token);
    });

    // Mutation caught: the refresh-time 'now' ignored so long idle grants die (AC 39a).
    it('succeeds after 400 days without use', () => {
      const t = connect();
      const res = refresh(t.refresh_token, {}, at(400 * DAY));
      expect(res.access_token).toMatch(/^csat_/);
      expect(tokens.validateAccessToken(db, res.access_token, at(400 * DAY))).not.toBeNull();
    });

    describe('scope narrowing', () => {
      let adminGrant: ReturnType<typeof connect>;
      beforeEach(() => {
        addUser('root', 'admin');
        adminGrant = connect({
          userId: 'root',
          role: 'admin',
          scopes: ['admin'],
          chosen: ['project', 'admin'],
        });
      });

      it('narrows the access token but keeps the grant scope on the new refresh token', () => {
        const res = refresh(adminGrant.refresh_token, { scope: 'project' }, at(MIN));
        expect(res.scope).toBe('project');
        const v = tokens.validateAccessToken(db, res.access_token, at(MIN));
        expect(v?.scopes).toEqual(['project']);
        const refreshRows = tokenByKind(adminGrant.grantId, 'refresh').filter(
          (r) => r.usedAt === null,
        );
        expect(refreshRows.map((r) => r.scope)).toEqual(['project admin']);
        const widened = refresh(res.refresh_token, {}, at(2 * MIN));
        expect(widened.scope).toBe('project admin');
      });

      it('keeps the full grant scope without a scope parameter and for a blank one', () => {
        expect(refresh(adminGrant.refresh_token, {}, at(MIN)).scope).toBe('project admin');
        const t2 = connect({
          userId: 'root',
          role: 'admin',
          scopes: ['admin'],
          chosen: ['project', 'admin'],
        });
        expect(refresh(t2.refresh_token, { scope: '  ' }, at(MIN)).scope).toBe('project admin');
      });

      it('refuses a scope beyond the grant with invalid_scope, not counted, token still usable', () => {
        const t = connect();
        const err = thrown(() => refresh(t.refresh_token, { scope: 'project admin' }));
        expect([err.error, err.options.countsAsFailure ?? false]).toEqual(['invalid_scope', false]);
        expect(() => refresh(t.refresh_token)).not.toThrow();
      });

      it('refuses an unknown scope value with invalid_scope', () => {
        expect(
          thrown(() => refresh(adminGrant.refresh_token, { scope: 'project root' })).error,
        ).toBe('invalid_scope');
      });
    });

    describe('failures', () => {
      it('refuses a different resource with invalid_target and leaves the token usable', () => {
        const t = connect();
        const err = thrown(() =>
          refresh(t.refresh_token, { resource: 'https://other.example.com/mcp' }),
        );
        expect([err.error, err.options.countsAsFailure ?? false]).toEqual([
          'invalid_target',
          false,
        ]);
        expect(() => refresh(t.refresh_token, { resource: RESOURCE })).not.toThrow();
      });

      it('refuses an unknown client with invalid_client', () => {
        const t = connect();
        const err = thrown(() => refresh(t.refresh_token, { clientId: `csc_${'e'.repeat(32)}` }));
        expect([err.error, err.options.countsAsFailure ?? false]).toEqual([
          'invalid_client',
          false,
        ]);
      });

      it('refuses the refresh token of another client with invalid_grant (C4), not counted, token still usable', () => {
        const other = registerClient(db, { redirect_uris: [REDIRECT] }, NOW).client_id;
        const t = connect();
        const err = thrown(() => refresh(t.refresh_token, { clientId: other }));
        expect([err.error, err.options.countsAsFailure ?? false]).toEqual(['invalid_grant', false]);
        expect(() => refresh(t.refresh_token)).not.toThrow();
      });

      it.each([
        ['an unknown token', `csrt_${'2'.repeat(64)}`],
        ['a malformed token', 'csrt_x'],
        ['an access token', `csat_${'2'.repeat(64)}`],
      ])('counts %s as a failure', (_label, token) => {
        const err = thrown(() => refresh(token));
        expect([err.error, err.options.countsAsFailure]).toEqual(['invalid_grant', true]);
      });

      it('refuses when the user is deactivated', () => {
        const t = connect();
        db.update(schema.users)
          .set({ deactivatedAt: NOW.toISOString() })
          .where(eq(schema.users.id, 'alice'))
          .run();
        expect(thrown(() => refresh(t.refresh_token)).error).toBe('invalid_grant');
      });

      it('refuses a refresh token of a grant that was never activated', () => {
        const t = connect();
        db.update(oauthGrants)
          .set({ activatedAt: null })
          .where(eq(oauthGrants.id, t.grantId))
          .run();
        expect(thrown(() => refresh(t.refresh_token)).error).toBe('invalid_grant');
      });

      it('refuses a code string used as a refresh token', () => {
        const c = consent();
        expect(thrown(() => refresh(c.code)).error).toBe('invalid_grant');
      });
    });

    describe('refresh reuse (AC 27)', () => {
      // Mutation caught: a dropped used_at guard; grant deletion rolled back with the error.
      it('deletes the grant and all its tokens, logs a warning, counts as a failure', () => {
        const t = connect();
        const newer = refresh(t.refresh_token, {}, at(MIN));
        const err = thrown(() => refresh(t.refresh_token, {}, at(2 * MIN)));
        expect([err.error, err.options.countsAsFailure]).toEqual(['invalid_grant', true]);
        expect(grantRow(t.grantId)).toBeUndefined();
        expect(count('oauth_tokens')).toBe(0);
        expect(tokens.validateAccessToken(db, newer.access_token, at(2 * MIN))).toBeNull();
        expect(thrown(() => refresh(newer.refresh_token, {}, at(3 * MIN))).error).toBe(
          'invalid_grant',
        );
        expect(warn).toHaveBeenCalledTimes(1);
        const [obj, msg] = warn.mock.calls[0]!;
        expect(obj).toEqual({ grantId: t.grantId, clientId });
        expect(msg).toBe('OAuth refresh token reused; grant deleted');
      });

      it('does not need a logger', () => {
        const t = connect();
        refresh(t.refresh_token, {}, at(MIN));
        const err = thrown(() =>
          tokens.refreshAccessToken(db, { refreshToken: t.refresh_token, clientId }, at(2 * MIN)),
        );
        expect(err.error).toBe('invalid_grant');
        expect(grantRow(t.grantId)).toBeUndefined();
      });

      it('leaves the grants of other apps alone', () => {
        const other = registerClient(db, { redirect_uris: [REDIRECT] }, NOW).client_id;
        const keep = connect({ client: other });
        const t = connect();
        refresh(t.refresh_token, {}, at(MIN));
        thrown(() => refresh(t.refresh_token, {}, at(2 * MIN)));
        expect(grantRow(keep.grantId)).toBeDefined();
        expect(tokenByKind(keep.grantId, 'refresh')).toHaveLength(1);
      });
    });
  });

  describe('a concurrent use between the check and the consume', () => {
    /**
     * Simulates a second request winning the race: right before the consuming UPDATE of the
     * first transaction, another writer marks every unused token as used.
     */
    function racing(): DB {
      let fired = false;
      return new Proxy(db, {
        get(target, prop) {
          if (prop === 'transaction') {
            return (fn: (tx: unknown) => unknown, cfg?: unknown) =>
              (target.transaction as (f: (tx: unknown) => unknown, c?: unknown) => unknown)(
                (tx) =>
                  fn(
                    new Proxy(tx as object, {
                      get(t, p) {
                        if (p === 'update' && !fired) {
                          fired = true;
                          sqlite
                            .prepare(
                              "UPDATE oauth_tokens SET used_at = '2026-12-01T10:00:01.000Z' WHERE used_at IS NULL",
                            )
                            .run();
                        }
                        const v = Reflect.get(t, p) as unknown;
                        return typeof v === 'function'
                          ? (v as (...a: unknown[]) => unknown).bind(t)
                          : v;
                      },
                    }),
                  ),
                cfg,
              );
          }
          const v = Reflect.get(target, prop) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
      }) as DB;
    }

    // Mutation caught: a dropped `used_at IS NULL` guard on the consuming UPDATE (double spend).
    it('code: the loser gets invalid_grant, the grant is deleted and the reuse is logged', () => {
      const c = consent();
      const err = thrown(() =>
        tokens.exchangeAuthorizationCode(
          racing(),
          { code: c.code, clientId, codeVerifier: c.verifier, redirectUri: REDIRECT, log },
          NOW,
        ),
      );
      expect([err.error, err.options.countsAsFailure]).toEqual(['invalid_grant', true]);
      expect(grantRow(c.grantId)).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        { grantId: c.grantId, clientId },
        'OAuth authorization code reused; grant deleted',
      );
    });

    it('code: works without a logger', () => {
      const c = consent();
      thrown(() =>
        tokens.exchangeAuthorizationCode(
          racing(),
          { code: c.code, clientId, codeVerifier: c.verifier, redirectUri: REDIRECT },
          NOW,
        ),
      );
      expect(grantRow(c.grantId)).toBeUndefined();
    });

    it('refresh: the loser gets invalid_grant, the grant is deleted and the reuse is logged', () => {
      const t = connect();
      const err = thrown(() =>
        tokens.refreshAccessToken(
          racing(),
          { refreshToken: t.refresh_token, clientId, log },
          at(MIN),
        ),
      );
      expect([err.error, err.options.countsAsFailure]).toEqual(['invalid_grant', true]);
      expect(grantRow(t.grantId)).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        { grantId: t.grantId, clientId },
        'OAuth refresh token reused; grant deleted',
      );
    });

    it('refresh: works without a logger', () => {
      const t = connect();
      thrown(() =>
        tokens.refreshAccessToken(racing(), { refreshToken: t.refresh_token, clientId }, at(MIN)),
      );
      expect(grantRow(t.grantId)).toBeUndefined();
    });
  });

  describe('a client registered without the refresh_token grant', () => {
    let noRefreshClient: string;

    beforeEach(() => {
      noRefreshClient = registerClient(
        db,
        { redirect_uris: [REDIRECT], grant_types: ['authorization_code'] },
        NOW,
      ).client_id;
    });

    const exchangeNoRefresh = (now = NOW) => {
      const c = consent({ client: noRefreshClient, now });
      const res = exchange(c, { clientId: noRefreshClient }, now);
      return { c, res };
    };

    // Mutation caught: issuing a refresh token regardless of the registered grant types.
    it('gets an access token only: no refresh_token key, no refresh row, grant activated', () => {
      const { c, res } = exchangeNoRefresh();
      expect(Object.keys(res).sort()).toEqual(
        ['access_token', 'expires_in', 'scope', 'token_type'].sort(),
      );
      expect('refresh_token' in res).toBe(false);
      expect(tokenByKind(c.grantId, 'refresh')).toHaveLength(0);
      expect(tokenByKind(c.grantId, 'access')).toHaveLength(1);
      expect(grantRow(c.grantId)?.activatedAt).toBe(NOW.toISOString());
      expect(tokens.validateAccessToken(db, res.access_token, at(MIN))?.grantId).toBe(c.grantId);
    });

    it('still replaces an earlier grant of the same user and client', () => {
      const first = exchangeNoRefresh();
      const second = exchangeNoRefresh(at(MIN));
      expect(grantRow(first.c.grantId)).toBeUndefined();
      expect(grantRow(second.c.grantId)).toBeDefined();
      expect(tokens.validateAccessToken(db, first.res.access_token, at(MIN))).toBeNull();
    });

    // Mutation caught: dropping the grant-type gate (such a client could mint new access tokens).
    it('refuses a refresh with unauthorized_client (400), not counted, before anything is loaded', () => {
      const { c } = exchangeNoRefresh();
      const before = JSON.stringify([
        sqlite.prepare('SELECT * FROM oauth_tokens ORDER BY id').all(),
        sqlite.prepare('SELECT * FROM oauth_grants ORDER BY id').all(),
      ]);
      const err = thrown(() =>
        tokens.refreshAccessToken(
          db,
          { refreshToken: `csrt_${'5'.repeat(64)}`, clientId: noRefreshClient, log },
          at(MIN),
        ),
      );
      expect([err.error, err.statusCode, err.options.countsAsFailure ?? false]).toEqual([
        'unauthorized_client',
        400,
        false,
      ]);
      expect(
        JSON.stringify([
          sqlite.prepare('SELECT * FROM oauth_tokens ORDER BY id').all(),
          sqlite.prepare('SELECT * FROM oauth_grants ORDER BY id').all(),
        ]),
      ).toBe(before);
      expect(grantRow(c.grantId)).toBeDefined();
    });

    // Pins the code's behaviour: the gate runs on the presenting client, before the token is
    // looked up, so another client's valid refresh token is neither consumed nor reuse-flagged.
    it("answers unauthorized_client (not invalid_grant) for a refresh-capable client's token and consumes nothing", () => {
      const t = connect();
      const err = thrown(() =>
        tokens.refreshAccessToken(
          db,
          { refreshToken: t.refresh_token, clientId: noRefreshClient, log },
          at(MIN),
        ),
      );
      expect([err.error, err.options.countsAsFailure ?? false]).toEqual([
        'unauthorized_client',
        false,
      ]);
      const row = db
        .select()
        .from(oauthTokens)
        .where(eq(oauthTokens.tokenHash, tokens.hashSecret(t.refresh_token)))
        .get();
      expect(row?.usedAt).toBeNull();
      expect(grantRow(t.grantId)).toBeDefined();
      expect(warn).not.toHaveBeenCalled();
      expect(() =>
        tokens.refreshAccessToken(db, { refreshToken: t.refresh_token, clientId }, at(2 * MIN)),
      ).not.toThrow();
    });

    it('answers invalid_client (not unauthorized_client) for an unknown client', () => {
      const err = thrown(() =>
        tokens.refreshAccessToken(
          db,
          { refreshToken: `csrt_${'5'.repeat(64)}`, clientId: `csc_${'d'.repeat(32)}` },
          NOW,
        ),
      );
      expect(err.error).toBe('invalid_client');
    });

    it('leaves a default-registered client unchanged: it still gets a refresh token', () => {
      const def = registerClient(db, { redirect_uris: [REDIRECT] }, NOW).client_id;
      const c = consent({ client: def });
      const res = exchange(c, { clientId: def });
      expect(res.refresh_token).toMatch(/^csrt_[0-9a-f]{64}$/);
      expect(tokenByKind(c.grantId, 'refresh')).toHaveLength(1);
      expect(() =>
        tokens.refreshAccessToken(
          db,
          { refreshToken: res.refresh_token as string, clientId: def },
          at(MIN),
        ),
      ).not.toThrow();
    });
  });

  describe('revokeToken (AC 31)', () => {
    it('a refresh token deletes the whole grant', () => {
      const t = connect();
      tokens.revokeToken(db, { token: t.refresh_token, clientId });
      expect(grantRow(t.grantId)).toBeUndefined();
      expect(count('oauth_tokens')).toBe(0);
      expect(tokens.validateAccessToken(db, t.access_token, NOW)).toBeNull();
    });

    it('an access token deletes only itself; the refresh token still works', () => {
      const t = connect();
      tokens.revokeToken(db, { token: t.access_token, clientId });
      expect(tokens.validateAccessToken(db, t.access_token, NOW)).toBeNull();
      expect(grantRow(t.grantId)).toBeDefined();
      expect(tokenByKind(t.grantId, 'refresh')).toHaveLength(1);
      expect(() =>
        tokens.refreshAccessToken(db, { refreshToken: t.refresh_token, clientId }, at(MIN)),
      ).not.toThrow();
    });

    it('a code does nothing', () => {
      const c = consent();
      tokens.revokeToken(db, { token: c.code, clientId });
      expect(grantRow(c.grantId)).toBeDefined();
      expect(tokenByKind(c.grantId, 'code')).toHaveLength(1);
      expect(() => exchange(c)).not.toThrow();
    });

    it('answers silently for unknown and malformed tokens', () => {
      connect();
      const before = count('oauth_tokens');
      for (const token of [
        `csrt_${'3'.repeat(64)}`,
        `csat_${'3'.repeat(64)}`,
        `csac_${'3'.repeat(64)}`,
        'garbage',
        '',
      ]) {
        expect(() => tokens.revokeToken(db, { token, clientId })).not.toThrow();
      }
      expect(count('oauth_tokens')).toBe(before);
    });

    // Mutation caught: letting another client revoke a grant it does not own.
    it('throws invalid_client for a token of another client and deletes nothing', () => {
      const other = registerClient(db, { redirect_uris: [REDIRECT] }, NOW).client_id;
      const t = connect();
      for (const token of [t.refresh_token, t.access_token]) {
        const err = thrown(() => tokens.revokeToken(db, { token, clientId: other }));
        expect([err.error, err.statusCode]).toEqual(['invalid_client', 400]);
      }
      expect(grantRow(t.grantId)).toBeDefined();
      expect(count('oauth_tokens')).toBe(3);
    });
  });

  describe('validateAccessToken', () => {
    it('returns the user, ids and scopes for a live token', () => {
      const t = connect();
      const v = tokens.validateAccessToken(db, t.access_token, at(MIN));
      expect(v).not.toBeNull();
      expect(v?.user.id).toBe('alice');
      expect(v?.user.email).toBe('alice@example.com');
      expect(v?.grantId).toBe(t.grantId);
      expect(v?.clientId).toBe(clientId);
      expect(v?.scopes).toEqual(['project']);
      expect(v?.grantLastUsedAt).toBe(NOW.toISOString());
      expect(v?.clientLastUsedAt).toBe(NOW.toISOString());
      expect(v?.tokenId).toEqual(expect.any(String));
      expect(v).not.toHaveProperty('user.tokenId');
    });

    it('works without the optional now argument', () => {
      const t = connect({ now: new Date() });
      expect(tokens.validateAccessToken(db, t.access_token)).not.toBeNull();
    });

    // Mutation caught: gt vs gte on expiry.
    it('is valid 1 ms before expiry and null at expiry', () => {
      const t = connect();
      expect(tokens.validateAccessToken(db, t.access_token, at(3600 * SEC - 1))).not.toBeNull();
      expect(tokens.validateAccessToken(db, t.access_token, at(3600 * SEC))).toBeNull();
    });

    it.each([
      ['an unknown token', `csat_${'4'.repeat(64)}`],
      ['a malformed token', 'csat_zz'],
      ['an empty string', ''],
      ['a cst_ API token shape', `cst_${'4'.repeat(64)}`],
    ])('is null for %s', (_label, secret) => {
      connect();
      expect(tokens.validateAccessToken(db, secret, NOW)).toBeNull();
    });

    it('is null for a refresh or code secret even though their hashes are stored', () => {
      const t = connect();
      expect(tokens.validateAccessToken(db, t.refresh_token, NOW)).toBeNull();
      const c = consent();
      expect(tokens.validateAccessToken(db, c.code, NOW)).toBeNull();
    });

    // Mutation caught: a dropped users.deactivated_at join condition.
    it('is null once the user is deactivated', () => {
      const t = connect();
      db.update(schema.users)
        .set({ deactivatedAt: NOW.toISOString() })
        .where(eq(schema.users.id, 'alice'))
        .run();
      expect(tokens.validateAccessToken(db, t.access_token, NOW)).toBeNull();
    });

    it('is null for an inactive grant', () => {
      const t = connect();
      db.update(oauthGrants).set({ activatedAt: null }).where(eq(oauthGrants.id, t.grantId)).run();
      expect(tokens.validateAccessToken(db, t.access_token, NOW)).toBeNull();
    });

    it('is null after the grant is deleted (AC 32)', () => {
      const t = connect();
      db.delete(oauthGrants).where(eq(oauthGrants.id, t.grantId)).run();
      expect(tokens.validateAccessToken(db, t.access_token, NOW)).toBeNull();
    });

    // Mutation caught: using the token scope alone (a demoted user would keep admin).
    it('intersects the token scope with the grant scope', () => {
      addUser('root', 'admin');
      const t = connect({
        userId: 'root',
        role: 'admin',
        scopes: ['admin'],
        chosen: ['project', 'admin'],
      });
      expect(tokens.validateAccessToken(db, t.access_token, NOW)?.scopes).toEqual([
        'project',
        'admin',
      ]);
      db.update(oauthGrants).set({ scope: 'project' }).where(eq(oauthGrants.id, t.grantId)).run();
      expect(tokens.validateAccessToken(db, t.access_token, NOW)?.scopes).toEqual(['project']);
    });

    it('uses the narrower token scope when the grant is wider', () => {
      addUser('root', 'admin');
      const t = connect({
        userId: 'root',
        role: 'admin',
        scopes: ['admin'],
        chosen: ['project', 'admin'],
      });
      const narrowed = tokens.refreshAccessToken(
        db,
        { refreshToken: t.refresh_token, clientId, scope: 'project' },
        at(MIN),
      );
      expect(tokens.validateAccessToken(db, narrowed.access_token, at(MIN))?.scopes).toEqual([
        'project',
      ]);
    });
  });

  describe('touchOAuthUse (5-minute rule)', () => {
    const lastUsed = () => ({
      grant: grantRow(connectedGrantId)?.lastUsedAt,
      client: db.select().from(oauthClients).where(eq(oauthClients.id, clientId)).get()?.lastUsedAt,
    });
    let connectedGrantId: string;

    beforeEach(() => {
      connectedGrantId = connect().grantId;
    });

    const touch = (grantLastUsedAt: string | null, clientLastUsedAt: string | null, now: Date) =>
      tokens.touchOAuthUse(
        db,
        { grantId: connectedGrantId, clientId, grantLastUsedAt, clientLastUsedAt },
        now,
      );

    it('writes both when never used', () => {
      touch(null, null, at(MIN));
      expect(lastUsed()).toEqual({ grant: at(MIN).toISOString(), client: at(MIN).toISOString() });
    });

    // Mutation caught: >= vs > on the 5-minute resolution.
    it('does not write at 4:59 and writes at exactly 5:00', () => {
      touch(NOW.toISOString(), NOW.toISOString(), at(5 * MIN - 1));
      expect(lastUsed()).toEqual({ grant: NOW.toISOString(), client: NOW.toISOString() });
      touch(NOW.toISOString(), NOW.toISOString(), at(5 * MIN));
      expect(lastUsed()).toEqual({
        grant: at(5 * MIN).toISOString(),
        client: at(5 * MIN).toISOString(),
      });
    });

    it('decides for the grant and the client independently', () => {
      touch(null, NOW.toISOString(), at(MIN));
      expect(lastUsed()).toEqual({ grant: at(MIN).toISOString(), client: NOW.toISOString() });
      touch(at(MIN).toISOString(), null, at(2 * MIN));
      expect(lastUsed().client).toBe(at(2 * MIN).toISOString());
      expect(lastUsed().grant).toBe(at(MIN).toISOString());
    });

    it('works without the optional now argument', () => {
      touch(NOW.toISOString(), NOW.toISOString(), at(MIN));
      tokens.touchOAuthUse(db, {
        grantId: connectedGrantId,
        clientId,
        grantLastUsedAt: null,
        clientLastUsedAt: null,
      });
      expect(new Date(lastUsed().grant!).getTime()).toBeGreaterThan(NOW.getTime());
    });
  });

  describe('issueAuthorizationCode', () => {
    it('inserts a 2-minute code row and returns the secret', () => {
      const c = consent();
      const rows = tokenByKind(c.grantId, 'code');
      expect(rows).toHaveLength(1);
      expect(rows[0]?.expiresAt).toBe(at(tokens.CODE_TTL_MS).toISOString());
      expect(tokens.CODE_TTL_MS).toBe(120_000);
    });

    it('works without the optional now argument', () => {
      const c = consent();
      const code = tokens.issueAuthorizationCode(db, c.grantId, 'project');
      expect(code).toMatch(/^csac_[0-9a-f]{64}$/);
    });
  });
});
