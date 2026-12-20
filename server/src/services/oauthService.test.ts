import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { OAUTH_GRANT_LIMIT } from '@cornerstone/shared';
import type { OAuthScope } from '@cornerstone/shared';
import { runMigrations } from '../db/migrate.js';
import * as schema from '../db/schema.js';
import {
  oauthAuthorizationRequests,
  oauthClients,
  oauthGrants,
  oauthTokens,
} from '../db/schema.js';
import {
  NotFoundError,
  OAuthGrantLimitReachedError,
  OAuthRequestNotFoundError,
} from '../errors/AppError.js';
import { registerClient } from './oauthClientService.js';
import { hashSecret } from './oauthTokenService.js';
import * as oauthService from './oauthService.js';

const NOW = new Date('2026-12-01T10:00:00.000Z');
const MIN = 60_000;
const RESOURCE = 'https://cornerstone.example.com/mcp';
const ISSUER = 'https://cornerstone.example.com';

describe('oauthService', () => {
  let sqlite: Database.Database;
  let db: BetterSQLite3Database<typeof schema>;
  let clientId: string;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    runMigrations(sqlite);
    db = drizzle(sqlite, { schema });
    clientId = registerClient(
      db,
      {
        redirect_uris: ['http://127.0.0.1/cb', 'https://app.example.com/cb'],
        client_name: 'Agent',
      },
      NOW,
    ).client_id;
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

  function newRequest(
    over: Partial<oauthService.CreateAuthorizationRequestInput> = {},
    now = NOW,
  ): string {
    return oauthService.createAuthorizationRequest(
      db,
      {
        clientId,
        redirectUri: 'https://app.example.com/cb?tenant=1',
        redirectUriGiven: true,
        scopes: [],
        state: 'st ate&1',
        codeChallenge: 'challenge',
        resource: RESOURCE,
        ...over,
      },
      now,
    );
  }

  const requestRow = (id: string) =>
    db.select().from(oauthAuthorizationRequests).where(eq(oauthAuthorizationRequests.id, id)).get();

  function insertGrant(
    userId: string,
    id: string,
    over: Partial<typeof oauthGrants.$inferInsert> = {},
  ) {
    db.insert(oauthGrants)
      .values({
        id,
        userId,
        clientId,
        scope: 'project',
        resource: RESOURCE,
        redirectUri: 'https://app.example.com/cb',
        redirectUriGiven: true,
        codeChallenge: 'c',
        createdAt: NOW.toISOString(),
        activatedAt: NOW.toISOString(),
        lastUsedAt: null,
        ...over,
      })
      .run();
  }

  describe('createAuthorizationRequest', () => {
    it('stores an unbound request with a csq_ id and a 15-minute TTL', () => {
      const id = newRequest();
      expect(id).toMatch(/^csq_[0-9a-f]{64}$/);
      expect(requestRow(id)).toEqual({
        id,
        clientId,
        userId: null,
        redirectUri: 'https://app.example.com/cb?tenant=1',
        redirectUriGiven: true,
        scope: 'project',
        state: 'st ate&1',
        codeChallenge: 'challenge',
        resource: RESOURCE,
        createdAt: NOW.toISOString(),
        expiresAt: new Date(NOW.getTime() + 15 * MIN).toISOString(),
      });
    });

    it('always includes project, orders and dedupes scopes; keeps a null state', () => {
      const a = newRequest({ scopes: ['admin', 'admin'], state: null });
      expect(requestRow(a)?.scope).toBe('project admin');
      expect(requestRow(a)?.state).toBeNull();
      expect(requestRow(newRequest({ scopes: ['project'] }))?.scope).toBe('project');
    });

    it('works without the optional now argument', () => {
      const id = oauthService.createAuthorizationRequest(db, {
        clientId,
        redirectUri: 'https://app.example.com/cb',
        redirectUriGiven: false,
        scopes: [],
        state: null,
        codeChallenge: 'c',
        resource: RESOURCE,
      });
      expect(requestRow(id)?.redirectUriGiven).toBe(false);
    });
  });

  describe('viewAuthorizationRequest', () => {
    it('returns the consent view for the first reader and binds the request to them', () => {
      const alice = addUser('alice');
      const id = newRequest();
      const view = oauthService.viewAuthorizationRequest(db, id, alice, NOW);
      expect(view).toEqual({
        id,
        client: {
          id: clientId,
          name: 'Agent',
          registeredAt: NOW.toISOString(),
          applicationType: 'native',
        },
        redirect: { kind: 'https', display: 'app.example.com' },
        requestedScopes: ['project'],
        grantableScopes: ['project'],
        expiresAt: new Date(NOW.getTime() + 15 * MIN).toISOString(),
      });
      expect(requestRow(id)?.userId).toBe('alice');
    });

    it('first open binds and touches the client; a second open by the same user neither re-binds nor touches again', () => {
      const alice = addUser('alice');
      const id = newRequest();
      const first = new Date(NOW.getTime() + MIN);
      oauthService.viewAuthorizationRequest(db, id, alice, first);
      const used = () =>
        db.select().from(oauthClients).where(eq(oauthClients.id, clientId)).get()?.lastUsedAt;
      expect(used()).toBe(first.toISOString());
      oauthService.viewAuthorizationRequest(db, id, alice, new Date(NOW.getTime() + 2 * MIN));
      expect(used()).toBe(first.toISOString());
      expect(requestRow(id)?.userId).toBe('alice');
    });

    it('lets the same user read again', () => {
      const alice = addUser('alice');
      const id = newRequest();
      oauthService.viewAuthorizationRequest(db, id, alice, NOW);
      expect(() =>
        oauthService.viewAuthorizationRequest(db, id, alice, new Date(NOW.getTime() + MIN)),
      ).not.toThrow();
    });

    // Mutation caught: a dropped `user_id IS NULL` guard (a second user could steal the request).
    it('answers not found for a second user and keeps the first binding', () => {
      const alice = addUser('alice');
      const bob = addUser('bob');
      const id = newRequest();
      oauthService.viewAuthorizationRequest(db, id, alice, NOW);
      expect(() => oauthService.viewAuthorizationRequest(db, id, bob, NOW)).toThrow(
        OAuthRequestNotFoundError,
      );
      expect(requestRow(id)?.userId).toBe('alice');
    });

    // Mutation caught: gt vs gte on the expiry (a request alive at its exact expiry instant).
    it('is readable 1 ms before expiry and not found at expiry or later', () => {
      const alice = addUser('alice');
      const id = newRequest();
      const expiry = NOW.getTime() + 15 * MIN;
      expect(() =>
        oauthService.viewAuthorizationRequest(db, id, alice, new Date(expiry - 1)),
      ).not.toThrow();
      expect(() => oauthService.viewAuthorizationRequest(db, id, alice, new Date(expiry))).toThrow(
        OAuthRequestNotFoundError,
      );
    });

    it('does not let anyone bind an already expired unbound request', () => {
      const alice = addUser('alice');
      const id = newRequest();
      const late = new Date(NOW.getTime() + 16 * MIN);
      expect(() => oauthService.viewAuthorizationRequest(db, id, alice, late)).toThrow(
        OAuthRequestNotFoundError,
      );
      expect(requestRow(id)?.userId).toBeNull();
    });

    it('answers not found for an unknown id', () => {
      const alice = addUser('alice');
      expect(() =>
        oauthService.viewAuthorizationRequest(db, `csq_${'0'.repeat(64)}`, alice, NOW),
      ).toThrow(OAuthRequestNotFoundError);
    });

    it('works without the optional now argument', () => {
      const alice = addUser('alice');
      const id = oauthService.createAuthorizationRequest(db, {
        clientId,
        redirectUri: 'https://app.example.com/cb',
        redirectUriGiven: true,
        scopes: [],
        state: null,
        codeChallenge: 'c',
        resource: RESOURCE,
      });
      expect(oauthService.viewAuthorizationRequest(db, id, alice).id).toBe(id);
    });

    describe('grantable scopes', () => {
      it.each<[string, 'admin' | 'member', OAuthScope[], OAuthScope[]]>([
        ['a member asking for admin gets only project', 'member', ['admin'], ['project']],
        ['a member asking for project gets project', 'member', [], ['project']],
        ['an admin asking for admin gets both', 'admin', ['admin'], ['project', 'admin']],
        ['an admin not asking for admin gets only project', 'admin', [], ['project']],
      ])('%s', (_label, role, requested, grantable) => {
        const user = addUser('u1', role);
        const id = newRequest({ scopes: requested });
        const view = oauthService.viewAuthorizationRequest(db, id, user, NOW);
        expect(view.grantableScopes).toEqual(grantable);
        expect(view.requestedScopes).toEqual(
          requested.includes('admin') ? ['project', 'admin'] : ['project'],
        );
      });
    });

    it('shows the scheme of a private-scheme redirect and the web application type', () => {
      const alice = addUser('alice');
      const web = registerClient(
        db,
        { redirect_uris: ['com.example.app:/cb'], application_type: 'web' },
        NOW,
      ).client_id;
      const id = newRequest({ clientId: web, redirectUri: 'com.example.app:/cb' });
      const view = oauthService.viewAuthorizationRequest(db, id, alice, NOW);
      expect(view.redirect).toEqual({ kind: 'private-scheme', display: 'com.example.app:' });
      expect(view.client.applicationType).toBe('web');
      expect(view.client.name).toBeNull();
    });
  });

  describe('decideAuthorizationRequest', () => {
    const decide = (
      id: string,
      user: { id: string; role: string },
      body: Parameters<typeof oauthService.decideAuthorizationRequest>[3],
      now = NOW,
    ) => oauthService.decideAuthorizationRequest(db, id, user, body, ISSUER, now);

    describe('deny', () => {
      it('redirects with access_denied, the unchanged state and iss, and deletes the request', () => {
        const alice = addUser('alice');
        const id = newRequest();
        const res = decide(id, alice, { decision: 'deny' });
        const url = new URL(res.redirectUrl);
        expect(`${url.origin}${url.pathname}`).toBe('https://app.example.com/cb');
        expect(url.searchParams.get('tenant')).toBe('1');
        expect(url.searchParams.get('error')).toBe('access_denied');
        expect(url.searchParams.get('state')).toBe('st ate&1');
        expect(url.searchParams.get('iss')).toBe(ISSUER);
        expect(url.searchParams.has('code')).toBe(false);
        expect(res.grantId).toBeUndefined();
        expect(res.clientId).toBe(clientId);
        expect(requestRow(id)).toBeUndefined();
        expect(db.select().from(oauthGrants).all()).toHaveLength(0);
        expect(db.select().from(oauthTokens).all()).toHaveLength(0);
      });

      it('omits state when the request had none', () => {
        const alice = addUser('alice');
        const id = newRequest({ state: null });
        const url = new URL(decide(id, alice, { decision: 'deny' }).redirectUrl);
        expect(url.searchParams.has('state')).toBe(false);
      });

      it('still works at the grant limit', () => {
        const alice = addUser('alice');
        for (let i = 0; i < OAUTH_GRANT_LIMIT; i++) insertGrant('alice', `g${i}`);
        const id = newRequest();
        expect(() => decide(id, alice, { decision: 'deny' })).not.toThrow();
      });
    });

    describe('allow', () => {
      it('creates an inactive grant, a 2-minute code, a redirect with code, state and iss, and deletes the request', () => {
        const alice = addUser('alice');
        const id = newRequest();
        const res = decide(id, alice, { decision: 'allow' });
        const url = new URL(res.redirectUrl);
        expect(url.searchParams.get('state')).toBe('st ate&1');
        expect(url.searchParams.get('iss')).toBe(ISSUER);
        expect(url.searchParams.get('tenant')).toBe('1');
        const code = url.searchParams.get('code')!;
        expect(code).toMatch(/^csac_[0-9a-f]{64}$/);

        const grants = db.select().from(oauthGrants).all();
        expect(grants).toEqual([
          {
            id: res.grantId,
            userId: 'alice',
            clientId,
            scope: 'project',
            resource: RESOURCE,
            redirectUri: 'https://app.example.com/cb?tenant=1',
            redirectUriGiven: true,
            codeChallenge: 'challenge',
            createdAt: NOW.toISOString(),
            activatedAt: null,
            lastUsedAt: null,
          },
        ]);
        const tokens = db.select().from(oauthTokens).all();
        expect(tokens).toHaveLength(1);
        expect(tokens[0]).toMatchObject({
          grantId: res.grantId,
          kind: 'code',
          tokenHash: hashSecret(code),
          scope: 'project',
          expiresAt: new Date(NOW.getTime() + 2 * MIN).toISOString(),
          usedAt: null,
        });
        expect(JSON.stringify(tokens)).not.toContain(code);
        expect(requestRow(id)).toBeUndefined();
      });

      it('can be decided without a prior view (binds on the decision)', () => {
        const alice = addUser('alice');
        const id = newRequest();
        expect(() => decide(id, alice, { decision: 'allow' })).not.toThrow();
      });

      it('answers not found for a user the request is not bound to, and keeps the request', () => {
        const alice = addUser('alice');
        const bob = addUser('bob');
        const id = newRequest();
        oauthService.viewAuthorizationRequest(db, id, alice, NOW);
        expect(() => decide(id, bob, { decision: 'allow' })).toThrow(OAuthRequestNotFoundError);
        expect(requestRow(id)).toBeDefined();
        expect(db.select().from(oauthGrants).all()).toHaveLength(0);
      });

      it('answers not found after the request expired', () => {
        const alice = addUser('alice');
        const id = newRequest();
        expect(() =>
          decide(id, alice, { decision: 'allow' }, new Date(NOW.getTime() + 15 * MIN)),
        ).toThrow(OAuthRequestNotFoundError);
      });

      it('cannot be decided twice', () => {
        const alice = addUser('alice');
        const id = newRequest();
        decide(id, alice, { decision: 'allow' });
        expect(() => decide(id, alice, { decision: 'allow' })).toThrow(OAuthRequestNotFoundError);
        expect(db.select().from(oauthGrants).all()).toHaveLength(1);
      });

      it('works without the optional now argument', () => {
        const alice = addUser('alice');
        const id = oauthService.createAuthorizationRequest(db, {
          clientId,
          redirectUri: 'https://app.example.com/cb',
          redirectUriGiven: false,
          scopes: [],
          state: null,
          codeChallenge: 'c',
          resource: RESOURCE,
        });
        const res = oauthService.decideAuthorizationRequest(
          db,
          id,
          alice,
          { decision: 'allow' },
          ISSUER,
        );
        expect(res.redirectUrl).toContain('code=csac_');
      });
    });

    describe('scope decision', () => {
      // Mutation caught: trusting the body scopes (a forged admin from a member).
      it('drops a forged admin from a member (AC 20) and grants project', () => {
        const mallory = addUser('mallory', 'member');
        const id = newRequest({ scopes: ['admin'] });
        const res = decide(id, mallory, { decision: 'allow', scopes: ['project', 'admin'] });
        expect(
          db.select().from(oauthGrants).where(eq(oauthGrants.id, res.grantId!)).get()?.scope,
        ).toBe('project');
      });

      it('drops admin that the request never asked for, even for an admin user', () => {
        const root = addUser('root', 'admin');
        const id = newRequest({ scopes: [] });
        const res = decide(id, root, { decision: 'allow', scopes: ['project', 'admin'] });
        expect(
          db.select().from(oauthGrants).where(eq(oauthGrants.id, res.grantId!)).get()?.scope,
        ).toBe('project');
      });

      // Mutation caught: granting every requested scope by default.
      it('gives an admin only project unless admin is explicitly chosen', () => {
        const root = addUser('root', 'admin');
        const id = newRequest({ scopes: ['admin'] });
        const res = decide(id, root, { decision: 'allow' });
        expect(
          db.select().from(oauthGrants).where(eq(oauthGrants.id, res.grantId!)).get()?.scope,
        ).toBe('project');
      });

      it('grants project and admin to an admin who asks for and chooses both', () => {
        const root = addUser('root', 'admin');
        const id = newRequest({ scopes: ['admin'] });
        const res = decide(id, root, { decision: 'allow', scopes: ['admin', 'project'] });
        const grant = db.select().from(oauthGrants).where(eq(oauthGrants.id, res.grantId!)).get();
        expect(grant?.scope).toBe('project admin');
        expect(db.select().from(oauthTokens).get()?.scope).toBe('project admin');
      });
    });

    describe('grant limit (AC 21)', () => {
      // Mutation caught: > vs >= on the limit; consuming the request before the check.
      it('allows the 20th grant', () => {
        const alice = addUser('alice');
        for (let i = 0; i < OAUTH_GRANT_LIMIT - 1; i++) insertGrant('alice', `g${i}`);
        const id = newRequest();
        expect(() => decide(id, alice, { decision: 'allow' })).not.toThrow();
        expect(db.select().from(oauthGrants).all()).toHaveLength(OAUTH_GRANT_LIMIT);
      });

      it('refuses the 21st with limit 20, keeps the request and creates nothing', () => {
        const alice = addUser('alice');
        for (let i = 0; i < OAUTH_GRANT_LIMIT; i++) insertGrant('alice', `g${i}`);
        const id = newRequest();
        let err: unknown;
        try {
          decide(id, alice, { decision: 'allow' });
        } catch (e) {
          err = e;
        }
        expect(err).toBeInstanceOf(OAuthGrantLimitReachedError);
        expect((err as OAuthGrantLimitReachedError).details).toEqual({ limit: 20 });
        expect(requestRow(id)).toBeDefined();
        expect(db.select().from(oauthGrants).all()).toHaveLength(OAUTH_GRANT_LIMIT);
        expect(db.select().from(oauthTokens).all()).toHaveLength(0);
      });

      it("counts only the user's own grants", () => {
        const alice = addUser('alice');
        addUser('bob');
        for (let i = 0; i < OAUTH_GRANT_LIMIT; i++) insertGrant('bob', `g${i}`);
        const id = newRequest();
        expect(() => decide(id, alice, { decision: 'allow' })).not.toThrow();
      });
    });
  });

  describe('stored redirect URI re-validation', () => {
    const BAD = ['javascript:alert(1)', 'http://evil.example.com/cb'];

    // Mutation caught: trusting the stored redirect_uri (a script URL or open redirect from a
    // crafted row, for example one that came in with an uploaded backup).
    it.each(BAD)('view: deletes the request and answers not found for %s', (uri) => {
      const alice = addUser('alice');
      const id = newRequest({ redirectUri: uri });
      expect(() => oauthService.viewAuthorizationRequest(db, id, alice, NOW)).toThrow(
        OAuthRequestNotFoundError,
      );
      expect(requestRow(id)).toBeUndefined();
      expect(() => oauthService.viewAuthorizationRequest(db, id, alice, NOW)).toThrow(
        OAuthRequestNotFoundError,
      );
    });

    it.each(BAD)(
      'allow: no grant, no code, no redirect for %s; the request stays deleted',
      (uri) => {
        const alice = addUser('alice');
        const id = newRequest({ redirectUri: uri });
        expect(() =>
          oauthService.decideAuthorizationRequest(
            db,
            id,
            alice,
            { decision: 'allow' },
            ISSUER,
            NOW,
          ),
        ).toThrow(OAuthRequestNotFoundError);
        expect(requestRow(id)).toBeUndefined();
        expect(db.select().from(oauthGrants).all()).toHaveLength(0);
        expect(db.select().from(oauthTokens).all()).toHaveLength(0);
      },
    );

    it.each(BAD)('deny: no redirect URL for %s; the request stays deleted', (uri) => {
      const alice = addUser('alice');
      const id = newRequest({ redirectUri: uri });
      expect(() =>
        oauthService.decideAuthorizationRequest(db, id, alice, { decision: 'deny' }, ISSUER, NOW),
      ).toThrow(OAuthRequestNotFoundError);
      expect(requestRow(id)).toBeUndefined();
    });
  });

  describe('listGrants', () => {
    it('lists only activated grants of the user, newest first, with the public fields', () => {
      addUser('alice');
      addUser('bob');
      insertGrant('alice', 'old', { createdAt: '2026-01-01T00:00:00.000Z', scope: 'project' });
      insertGrant('alice', 'new', {
        createdAt: '2026-06-01T00:00:00.000Z',
        scope: 'project admin',
        lastUsedAt: '2026-06-02T00:00:00.000Z',
        redirectUri: 'http://127.0.0.1:9/cb',
      });
      insertGrant('alice', 'pending', { activatedAt: null, createdAt: '2026-07-01T00:00:00.000Z' });
      insertGrant('bob', 'theirs');
      const list = oauthService.listGrants(db, 'alice');
      expect(list.map((g) => g.id)).toEqual(['new', 'old']);
      expect(list[0]).toEqual({
        id: 'new',
        clientId,
        clientName: 'Agent',
        redirectDisplay: '127.0.0.1:9',
        scopes: ['project', 'admin'],
        createdAt: '2026-06-01T00:00:00.000Z',
        lastUsedAt: '2026-06-02T00:00:00.000Z',
      });
      expect(Object.keys(list[0]!)).not.toContain('expiresAt');
    });

    it('breaks a created_at tie by insertion order, newest first', () => {
      addUser('alice');
      insertGrant('alice', 'a');
      insertGrant('alice', 'b');
      insertGrant('alice', 'c');
      expect(oauthService.listGrants(db, 'alice').map((g) => g.id)).toEqual(['c', 'b', 'a']);
    });

    it('returns an empty list for a user without grants', () => {
      addUser('alice');
      expect(oauthService.listGrants(db, 'alice')).toEqual([]);
    });
  });

  describe('revokeGrant', () => {
    it('deletes the grant and its tokens only', () => {
      addUser('alice');
      insertGrant('alice', 'g1');
      insertGrant('alice', 'g2');
      sqlite
        .prepare(
          `INSERT INTO oauth_tokens (id, grant_id, kind, token_hash, scope, created_at, expires_at) VALUES ('t1','g1','access','h1','project',?,?)`,
        )
        .run(NOW.toISOString(), NOW.toISOString());
      sqlite
        .prepare(
          `INSERT INTO oauth_tokens (id, grant_id, kind, token_hash, scope, created_at, expires_at) VALUES ('t2','g2','access','h2','project',?,?)`,
        )
        .run(NOW.toISOString(), NOW.toISOString());
      oauthService.revokeGrant(db, 'alice', 'g1');
      expect(
        db
          .select()
          .from(oauthGrants)
          .all()
          .map((g) => g.id),
      ).toEqual(['g2']);
      expect(
        db
          .select()
          .from(oauthTokens)
          .all()
          .map((t) => t.id),
      ).toEqual(['t2']);
    });

    // Mutation caught: a dropped user_id condition (IDOR on grant ids).
    it("answers NotFound for another user's grant and leaves it in place", () => {
      addUser('alice');
      addUser('bob');
      insertGrant('bob', 'theirs');
      expect(() => oauthService.revokeGrant(db, 'alice', 'theirs')).toThrow(NotFoundError);
      expect(db.select().from(oauthGrants).all()).toHaveLength(1);
    });

    it('answers NotFound for an unknown id', () => {
      addUser('alice');
      expect(() => oauthService.revokeGrant(db, 'alice', 'nope')).toThrow(NotFoundError);
    });
  });

  describe('stripAdminScope', () => {
    function addToken(grantId: string, id: string, scope: string) {
      sqlite
        .prepare(
          `INSERT INTO oauth_tokens (id, grant_id, kind, token_hash, scope, created_at, expires_at) VALUES (?,?, 'access', ?, ?, ?, ?)`,
        )
        .run(id, grantId, `h-${id}`, scope, NOW.toISOString(), NOW.toISOString());
    }

    it("reduces grants and tokens of that user to project, and nobody else's", () => {
      addUser('alice');
      addUser('bob');
      insertGrant('alice', 'ga', { scope: 'project admin' });
      insertGrant('alice', 'ga2', { scope: 'project' });
      insertGrant('bob', 'gb', { scope: 'project admin' });
      addToken('ga', 'ta', 'project admin');
      addToken('gb', 'tb', 'project admin');
      oauthService.stripAdminScope(db, 'alice');
      const scopeOf = (t: typeof oauthGrants | typeof oauthTokens, id: string) =>
        (
          db
            .select()
            .from(t as never)
            .all() as { id: string; scope: string }[]
        ).find((r) => r.id === id)?.scope;
      expect(scopeOf(oauthGrants, 'ga')).toBe('project');
      expect(scopeOf(oauthGrants, 'ga2')).toBe('project');
      expect(scopeOf(oauthGrants, 'gb')).toBe('project admin');
      expect(scopeOf(oauthTokens, 'ta')).toBe('project');
      expect(scopeOf(oauthTokens, 'tb')).toBe('project admin');
    });
  });
});
