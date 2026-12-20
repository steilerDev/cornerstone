import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { existsSync, readdirSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { oauthClients, oauthGrants, oauthTokens, users, apiTokens } from '../db/schema.js';
import { ALLOWED_ROUTES, SESSION_ONLY_ROUTES } from '../test-helpers/apiTokenRoutes.js';
import {
  createUserWithSession,
  mcpHeaders,
  nextIp,
  seedAccessToken,
  startOAuthApp,
} from '../test-helpers/oauthFlow.js';
import type { OAuthTestApp } from '../test-helpers/oauthFlow.js';

// Hand-written on purpose (see apiTokenRoutes.ts): a policy change must fail a test.
const FILE_ROUTES = [
  'GET /api/photos/:id/file',
  'GET /api/photos/:id/thumbnail',
  'POST /api/photos',
  'PUT /api/photos/:id/annotation',
  'GET /api/paperless/documents/:id/thumb',
  'GET /api/paperless/documents/:id/preview',
  'POST /api/paperless/documents',
];
const ADMIN_ROUTES = [
  'POST /api/users',
  'PATCH /api/users/:id',
  'DELETE /api/users/:id',
  'POST /api/users/:id/unlock',
  'POST /api/backups',
  'DELETE /api/backups/:filename',
  'POST /api/backups/:filename/restore',
];
const NEVER_ROUTES = SESSION_ONLY_ROUTES.filter((entry) => !ADMIN_ROUTES.includes(entry));

describe('OAuth access tokens against the route policy', () => {
  let t: OAuthTestApp;
  let app: FastifyInstance;
  let admin: { id: string; cookie: string };
  let member: { id: string; cookie: string };
  let victim: { id: string; cookie: string };

  beforeAll(async () => {
    t = await startOAuthApp();
    app = t.app;
    admin = await createUserWithSession(app, 'admin@example.com', 'admin');
    member = await createUserWithSession(app, 'member@example.com');
    victim = await createUserWithSession(app, 'victim@example.com');
  });
  afterAll(async () => {
    await t.close();
  });

  const concrete = (pattern: string) =>
    pattern.replace('/api/users/:id', `/api/users/${victim.id}`).replace(/:[A-Za-z0-9_]+/g, 'x');

  /** One call with the marker, from a fresh address so the failure limiter never interferes. */
  function callWith(secret: string, entry: string, payload?: unknown, withMarker = true) {
    const [method, pattern] = entry.split(' ') as [string, string];
    const headers = withMarker ? mcpHeaders(app, secret) : { authorization: `Bearer ${secret}` };
    const hasBody = ['POST', 'PATCH', 'PUT'].includes(method);
    return app.inject({
      method: method as 'GET',
      url: concrete(pattern),
      headers,
      remoteAddress: nextIp(),
      ...(hasBody ? { payload: (payload ?? {}) as object } : {}),
    });
  }

  const codeOf = (res: { statusCode: number; json(): { error?: { code?: string } } }) =>
    res.statusCode >= 400 ? (res.json().error?.code ?? '') : '';

  function snapshot(): string {
    const backupDir = process.env.BACKUP_DIR!;
    return JSON.stringify({
      users: app.db.select().from(users).all(),
      // last_used_at is excluded: a validated token records its use even when the policy refuses.
      grants: app.db
        .select()
        .from(oauthGrants)
        .all()
        .map((g) => ({ ...g, lastUsedAt: null })),
      tokens: app.db.select().from(oauthTokens).all(),
      clients: app.db
        .select()
        .from(oauthClients)
        .all()
        .map((c) => ({ ...c, lastUsedAt: null })),
      apiTokens: app.db.select().from(apiTokens).all(),
      backups: existsSync(backupDir) ? readdirSync(backupDir) : [],
    });
  }

  it('has hand-written lists that match the policy inventories', () => {
    // The lists below are the contract; this catches a typo in them.
    for (const entry of [...FILE_ROUTES]) expect(ALLOWED_ROUTES).toContain(entry);
    for (const entry of ADMIN_ROUTES) expect(SESSION_ONLY_ROUTES).toContain(entry);
    expect(NEVER_ROUTES).toHaveLength(SESSION_ONLY_ROUTES.length - ADMIN_ROUTES.length);
  });

  describe('scope project (AC 34)', () => {
    it('reaches every personal-API-token route except the 7 file routes', async () => {
      // Mutation caught: a project token blocked from a family the personal policy allows.
      const { secret } = seedAccessToken(app, member.id);
      const wrong: string[] = [];
      for (const entry of ALLOWED_ROUTES.filter((e) => !FILE_ROUTES.includes(e))) {
        const res = await callWith(secret, entry);
        const code = codeOf(res);
        if (
          res.statusCode === 401 ||
          code === 'SESSION_REQUIRED' ||
          code === 'OAUTH_INSUFFICIENT_SCOPE'
        ) {
          wrong.push(`${entry} -> ${res.statusCode} ${code}`);
        }
      }
      expect(wrong).toEqual([]);
    });

    it('answers 403 SESSION_REQUIRED on the 7 file routes for project and admin scopes and changes nothing', async () => {
      // Mutation caught: dropping the file-transfer list (an agent pulling photo bytes).
      const project = seedAccessToken(app, admin.id);
      const adminScope = seedAccessToken(app, admin.id, { scope: 'project admin' });
      const before = snapshot();
      const wrong: string[] = [];
      for (const secret of [project.secret, adminScope.secret]) {
        for (const entry of FILE_ROUTES) {
          const res = await callWith(secret, entry);
          const code = codeOf(res);
          if (res.statusCode !== 403 || code !== 'SESSION_REQUIRED') {
            wrong.push(`${entry} -> ${res.statusCode} ${code}`);
          }
        }
      }
      expect(wrong).toEqual([]);
      expect(snapshot()).toBe(before);
    });

    it('serves GET /api/config, a public route, and ignores the token there', async () => {
      const { secret } = seedAccessToken(app, member.id);
      const withToken = await app.inject({
        method: 'GET',
        url: '/api/config',
        headers: { authorization: `Bearer ${secret}` },
      });
      expect(withToken.statusCode).toBe(200);
      const withInvalid = await app.inject({
        method: 'GET',
        url: '/api/config',
        headers: { authorization: `Bearer csat_${'0'.repeat(64)}` },
      });
      expect(withInvalid.statusCode).toBe(200);
    });
  });

  describe('scope admin (AC 35)', () => {
    it('refuses the 7 admin routes to a project token with 403 OAUTH_INSUFFICIENT_SCOPE and changes nothing', async () => {
      // Mutation caught: an admin route open to the project scope (privilege escalation).
      const { secret } = seedAccessToken(app, admin.id);
      const before = snapshot();
      const wrong: string[] = [];
      for (const entry of ADMIN_ROUTES) {
        const res = await callWith(secret, entry, { displayName: 'Changed' });
        const code = codeOf(res);
        if (res.statusCode !== 403 || code !== 'OAUTH_INSUFFICIENT_SCOPE') {
          wrong.push(`${entry} -> ${res.statusCode} ${code}`);
        }
      }
      expect(wrong).toEqual([]);
      expect(snapshot()).toBe(before);
    });

    it('lets an admin-scope token of an admin user reach the 7 admin routes', async () => {
      const { secret } = seedAccessToken(app, admin.id, { scope: 'project admin' });
      const wrong: string[] = [];
      for (const entry of ADMIN_ROUTES) {
        // Invalid bodies, so no user is created or changed. POST /api/backups takes none.
        const res = await callWith(secret, entry, { unknown: true });
        const code = codeOf(res);
        if (
          res.statusCode === 401 ||
          code === 'SESSION_REQUIRED' ||
          code === 'OAUTH_INSUFFICIENT_SCOPE'
        ) {
          wrong.push(`${entry} -> ${res.statusCode} ${code}`);
        }
      }
      expect(wrong).toEqual([]);
    });

    it('keeps the route role check: an admin scope on a member user still gets FORBIDDEN', async () => {
      // A grant can briefly outlive a demotion; the handler's own role check must still hold.
      const { secret } = seedAccessToken(app, member.id, { scope: 'project admin' });
      const before = snapshot();
      const res = await callWith(secret, 'DELETE /api/users/:id');
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('FORBIDDEN');
      expect(snapshot()).toBe(before);
    });
  });

  describe('never list and self-PATCH (AC 36)', () => {
    it('answers 403 SESSION_REQUIRED with both scopes on every credential and own-account route, and changes nothing', async () => {
      // Mutation caught: a removed never-list prefix (api-tokens, dav, oauth, oauth-grants).
      const project = seedAccessToken(app, admin.id);
      const adminScope = seedAccessToken(app, admin.id, { scope: 'project admin' });
      const before = snapshot();
      const wrong: string[] = [];
      for (const secret of [project.secret, adminScope.secret]) {
        for (const entry of NEVER_ROUTES) {
          const res = await callWith(secret, entry, { name: 'x', displayName: 'Changed' });
          const code = codeOf(res);
          if (res.statusCode !== 403 || code !== 'SESSION_REQUIRED') {
            wrong.push(`${entry} -> ${res.statusCode} ${code}`);
          }
        }
      }
      expect(wrong).toEqual([]);
      expect(snapshot()).toBe(before);
    });

    it('covers the oauth, api-token and dav route families by prefix', () => {
      for (const prefix of [
        '/api/oauth/',
        '/api/users/me/oauth-grants',
        '/api/users/me/api-tokens',
        '/api/users/me/dav',
      ]) {
        expect(NEVER_ROUTES.some((entry) => entry.includes(prefix))).toBe(true);
      }
    });

    it("answers 403 SESSION_REQUIRED for PATCH on the token owner's own user record, even with admin scope", async () => {
      // Mutation caught: a removed self-PATCH rule (an agent demoting or re-roling its own user).
      const { secret } = seedAccessToken(app, admin.id, { scope: 'project admin' });
      const before = snapshot();
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/users/${admin.id}`,
        headers: mcpHeaders(app, secret),
        payload: { role: 'member' },
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('SESSION_REQUIRED');
      expect(snapshot()).toBe(before);
    });

    it("lets an admin-scope token PATCH another user's record", async () => {
      const { secret } = seedAccessToken(app, admin.id, { scope: 'project admin' });
      const res = await app.inject({
        method: 'PATCH',
        url: `/api/users/${victim.id}`,
        headers: mcpHeaders(app, secret),
        payload: { displayName: 'Renamed By Admin Scope' },
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().displayName).toBe('Renamed By Admin Scope');
    });
  });

  describe('credential shape', () => {
    it('answers 401 on every listed route when the marker is missing, and nothing changes', async () => {
      // Mutation caught: the marker check applying only to some routes.
      const { secret } = seedAccessToken(app, admin.id, { scope: 'project admin' });
      const before = snapshot();
      const wrong: string[] = [];
      for (const entry of [...ALLOWED_ROUTES, ...SESSION_ONLY_ROUTES]) {
        const res = await callWith(secret, entry, {}, false);
        if (res.statusCode !== 401) wrong.push(`${entry} -> ${res.statusCode}`);
      }
      expect(wrong).toEqual([]);
      expect(snapshot()).toBe(before);
    });

    it('applies the policy to the trailing-slash and percent-encoded spellings', async () => {
      const { secret } = seedAccessToken(app, admin.id, { scope: 'project admin' });
      const headers = mcpHeaders(app, secret);
      for (const url of [
        '/api/users/me/api-tokens/',
        '/%61pi/users/me/api-tokens',
        '/api/%75sers/me/api-tokens',
        '/api/users/me/oauth-grants/',
      ]) {
        const res = await app.inject({ method: 'GET', url, headers, remoteAddress: nextIp() });
        expect([url, res.statusCode, codeOf(res)]).toEqual([url, 403, 'SESSION_REQUIRED']);
      }
      const allowed = await app.inject({
        method: 'GET',
        url: '/%61pi/users/me',
        headers,
        remoteAddress: nextIp(),
      });
      expect(allowed.statusCode).toBe(200);
    });
  });
});
