import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { oauthGrants } from '../db/schema.js';
import * as apiTokenService from '../services/apiTokenService.js';
import * as oauthClientService from '../services/oauthClientService.js';
import {
  OAUTH_TEST_ISSUER,
  OAUTH_TEST_REDIRECT_URI,
  createUserWithSession,
  mcpHeaders,
  nextIp,
  obtainAuthorizationCode,
  pkcePair,
  refreshTokens,
  runOAuthFlow,
  startOAuthApp,
  startStubAuthApp,
} from '../test-helpers/oauthFlow.js';
import type { OAuthTestApp } from '../test-helpers/oauthFlow.js';

const URL_BASE = '/api/users/me/oauth-grants';

describe('Connected apps API (active MCP)', () => {
  let t: OAuthTestApp;
  let seq = 0;
  beforeAll(async () => {
    t = await startOAuthApp();
  });
  afterAll(async () => {
    await t.close();
  });

  const newUser = () => createUserWithSession(t.app, `grants${(seq += 1)}@example.com`);
  const list = (cookie: string) =>
    t.app.inject({ method: 'GET', url: URL_BASE, headers: { cookie } });
  const remove = (cookie: string, id: string) =>
    t.app.inject({ method: 'DELETE', url: `${URL_BASE}/${id}`, headers: { cookie } });

  describe('GET', () => {
    it('lists the active grants of the user with the MCP url and the limit', async () => {
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, {
        cookie: user.cookie,
        clientName: 'Synthetic Agent',
      });
      const res = await list(user.cookie);
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.limit).toBe(20);
      expect(body.mcpUrl).toBe(`${OAUTH_TEST_ISSUER}/mcp`);
      expect(body.grants).toHaveLength(1);
      expect(body.grants[0]).toEqual({
        id: flow.grantId,
        clientId: flow.clientId,
        clientName: 'Synthetic Agent',
        redirectDisplay: '127.0.0.1:53682',
        scopes: ['project'],
        createdAt: expect.any(String),
        lastUsedAt: expect.any(String),
      });
      // AC 39c: a grant has no expiry.
      expect(Object.keys(body.grants[0]).some((key) => /expir/i.test(key))).toBe(false);
    });

    it('lists the newest grant first', async () => {
      const user = await newUser();
      const a = await runOAuthFlow(t.app, { cookie: user.cookie });
      const b = await runOAuthFlow(t.app, { cookie: user.cookie });
      const c = await runOAuthFlow(t.app, { cookie: user.cookie });
      const ids = (await list(user.cookie)).json().grants.map((g: { id: string }) => g.id);
      expect(ids).toEqual([c.grantId, b.grantId, a.grantId]);
    });

    it('does not list a grant whose code was never exchanged', async () => {
      // Mutation caught: a dropped `activated_at IS NOT NULL` filter.
      const user = await newUser();
      await obtainAuthorizationCode(t.app, { cookie: user.cookie });
      expect((await list(user.cookie)).json().grants).toEqual([]);
    });

    it('never lists the grant of another user', async () => {
      // Mutation caught: a dropped `user_id` filter on the list.
      const owner = await newUser();
      const other = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: owner.cookie });
      expect((await list(other.cookie)).json().grants).toEqual([]);
      expect((await list(owner.cookie)).json().grants.map((g: { id: string }) => g.id)).toEqual([
        flow.grantId,
      ]);
    });

    it('lists the scopes of an admin grant in order', async () => {
      const admin = await createUserWithSession(t.app, `grants${(seq += 1)}@example.com`, 'admin');
      await runOAuthFlow(t.app, {
        cookie: admin.cookie,
        scope: 'project admin',
        decisionScopes: ['project', 'admin'],
      });
      expect((await list(admin.cookie)).json().grants[0].scopes).toEqual(['project', 'admin']);
    });
  });

  describe('DELETE /:id', () => {
    it('removes the grant, kills its access token and refresh token (AC 32)', async () => {
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      const headers = mcpHeaders(t.app, flow.accessToken);
      expect(
        (
          await t.app.inject({
            method: 'GET',
            url: '/api/users/me',
            headers,
            remoteAddress: nextIp(),
          })
        ).statusCode,
      ).toBe(200);

      const res = await remove(user.cookie, flow.grantId);
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe('');

      const after = await t.app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers,
        remoteAddress: nextIp(),
      });
      expect(after.statusCode).toBe(401);
      const refresh = await refreshTokens(t.app, {
        refreshToken: flow.refreshToken,
        clientId: flow.clientId,
      });
      expect(refresh.statusCode).toBe(400);
      expect(refresh.json().error).toBe('invalid_grant');
      expect((await list(user.cookie)).json().grants).toEqual([]);
    });

    it("answers 404 for another user's grant and leaves it in place", async () => {
      // Mutation caught: a dropped `user_id` condition on delete (revoking someone else's app).
      const owner = await newUser();
      const other = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: owner.cookie });
      const res = await remove(other.cookie, flow.grantId);
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('NOT_FOUND');
      expect(
        t.app.db.select().from(oauthGrants).where(eq(oauthGrants.id, flow.grantId)).get(),
      ).toBeDefined();
    });

    it('answers 404 for an unknown id and does not delete twice', async () => {
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      expect((await remove(user.cookie, flow.grantId)).statusCode).toBe(204);
      const again = await remove(user.cookie, flow.grantId);
      expect(again.statusCode).toBe(404);
      expect((await remove(user.cookie, randomUUID())).statusCode).toBe(404);
    });
  });

  describe('credentials', () => {
    it('answers 401 without a session', async () => {
      expect((await t.app.inject({ method: 'GET', url: URL_BASE })).statusCode).toBe(401);
      expect(
        (await t.app.inject({ method: 'DELETE', url: `${URL_BASE}/${randomUUID()}` })).statusCode,
      ).toBe(401);
    });

    it('answers 403 SESSION_REQUIRED for a personal API token', async () => {
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      const { secret } = apiTokenService.createToken(t.app.db, user.id, {
        name: 'test',
        expiresInDays: 30,
      });
      const headers = { authorization: `Bearer ${secret}` };
      const get = await t.app.inject({ method: 'GET', url: URL_BASE, headers });
      expect(get.statusCode).toBe(403);
      expect(get.json().error.code).toBe('SESSION_REQUIRED');
      const del = await t.app.inject({
        method: 'DELETE',
        url: `${URL_BASE}/${flow.grantId}`,
        headers,
      });
      expect(del.statusCode).toBe(403);
      expect(del.json().error.code).toBe('SESSION_REQUIRED');
      expect(
        t.app.db.select().from(oauthGrants).where(eq(oauthGrants.id, flow.grantId)).get(),
      ).toBeDefined();
    });

    it('answers 403 SESSION_REQUIRED for an OAuth access token, so an agent cannot list or revoke apps', async () => {
      // Mutation caught: the grants routes missing from the never list.
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      const headers = { ...mcpHeaders(t.app, flow.accessToken), cookie: user.cookie };
      const get = await t.app.inject({
        method: 'GET',
        url: URL_BASE,
        headers,
        remoteAddress: nextIp(),
      });
      expect(get.statusCode).toBe(403);
      expect(get.json().error.code).toBe('SESSION_REQUIRED');
      const del = await t.app.inject({
        method: 'DELETE',
        url: `${URL_BASE}/${flow.grantId}`,
        headers,
        remoteAddress: nextIp(),
      });
      expect(del.statusCode).toBe(403);
      expect(del.json().error.code).toBe('SESSION_REQUIRED');
      expect(
        t.app.db.select().from(oauthGrants).where(eq(oauthGrants.id, flow.grantId)).get(),
      ).toBeDefined();
    });
  });
});

describe('Connected apps API while MCP is inactive (AC 1)', () => {
  let t: OAuthTestApp;
  beforeAll(async () => {
    t = await startOAuthApp({ MCP_ENABLED: 'false' });
  });
  afterAll(async () => {
    await t.close();
  });

  it('still lists and revokes existing grants, with mcpUrl null', async () => {
    // Mutation caught: gating the grants routes behind requireMcpActive (grants could not be revoked).
    const user = await createUserWithSession(t.app, 'inactive-grants@example.com');
    const { client_id: clientId } = oauthClientService.registerClient(t.app.db, {
      client_name: 'Synthetic Agent',
      redirect_uris: [OAUTH_TEST_REDIRECT_URI],
    });
    const grantId = randomUUID();
    t.app.db
      .insert(oauthGrants)
      .values({
        id: grantId,
        userId: user.id,
        clientId,
        scope: 'project',
        resource: `${OAUTH_TEST_ISSUER}/mcp`,
        redirectUri: OAUTH_TEST_REDIRECT_URI,
        redirectUriGiven: true,
        codeChallenge: pkcePair().challenge,
        createdAt: new Date().toISOString(),
        activatedAt: new Date().toISOString(),
        lastUsedAt: null,
      })
      .run();

    const listed = await t.app.inject({
      method: 'GET',
      url: URL_BASE,
      headers: { cookie: user.cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().mcpUrl).toBeNull();
    expect(listed.json().grants.map((g: { id: string }) => g.id)).toEqual([grantId]);

    const removed = await t.app.inject({
      method: 'DELETE',
      url: `${URL_BASE}/${grantId}`,
      headers: { cookie: user.cookie },
    });
    expect(removed.statusCode).toBe(204);

    const missing = await t.app.inject({
      method: 'DELETE',
      url: `${URL_BASE}/${grantId}`,
      headers: { cookie: user.cookie },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.message).toBe('Connected app not found');
  });
});

describe('Connected apps API defensive checks behind the auth hook', () => {
  let stub: FastifyInstance;
  beforeAll(async () => {
    stub = await startStubAuthApp();
  });
  afterAll(async () => {
    await stub.close();
  });

  const calls = [
    { method: 'GET' as const, url: URL_BASE },
    { method: 'DELETE' as const, url: `${URL_BASE}/${randomUUID()}` },
  ];

  it('answers 401 when no user is set', async () => {
    for (const call of calls) {
      const res = await stub.inject({ ...call, headers: { 'x-stub-auth': 'none' } });
      expect([call.method, res.statusCode, res.json().error.code]).toEqual([
        call.method,
        401,
        'UNAUTHORIZED',
      ]);
    }
  });

  it('answers 403 SESSION_REQUIRED for a token-authenticated user, even if the policy let it pass', async () => {
    // Mutation caught: the handler-level session check removed, relying on the policy alone.
    for (const call of calls) {
      for (const method of ['api_token', 'oauth']) {
        const res = await stub.inject({ ...call, headers: { 'x-stub-auth': method } });
        expect([call.method, method, res.statusCode, res.json().error.code]).toEqual([
          call.method,
          method,
          403,
          'SESSION_REQUIRED',
        ]);
      }
    }
  });
});
