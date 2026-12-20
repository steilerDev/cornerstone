import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { oauthAuthorizationRequests, oauthClients, oauthGrants } from '../db/schema.js';
import * as apiTokenService from '../services/apiTokenService.js';
import {
  OAUTH_TEST_ISSUER,
  OAUTH_TEST_REDIRECT_URI,
  authorize,
  createUserWithSession,
  decideRequest,
  mcpHeaders,
  nextIp,
  pkcePair,
  registerOAuthClient,
  runOAuthFlow,
  startOAuthApp,
  startStubAuthApp,
  viewRequest,
} from '../test-helpers/oauthFlow.js';
import type { OAuthTestApp } from '../test-helpers/oauthFlow.js';

const BASE = '/api/oauth/authorization-requests';

describe('OAuth consent API', () => {
  let t: OAuthTestApp;
  let seq = 0;
  beforeAll(async () => {
    t = await startOAuthApp();
  });
  afterAll(async () => {
    await t.close();
  });

  const newUser = (role: 'member' | 'admin' = 'member') =>
    createUserWithSession(t.app, `consent${(seq += 1)}@example.com`, role);

  /** A pending authorization request for a fresh client. */
  async function newRequest(opts: { scope?: string; state?: string; name?: string } = {}) {
    const { clientId } = await registerOAuthClient(
      t.app,
      opts.name ? { client_name: opts.name } : {},
    );
    const { verifier, challenge } = pkcePair();
    const auth = await authorize(t.app, {
      clientId,
      challenge,
      redirectUri: OAUTH_TEST_REDIRECT_URI,
      scope: opts.scope,
      state: opts.state,
    });
    const requestId = auth.url?.searchParams.get('request') as string;
    return { clientId, requestId, verifier };
  }

  const grantsOf = (clientId: string) =>
    t.app.db.select().from(oauthGrants).where(eq(oauthGrants.clientId, clientId)).all();
  const requestRow = (id: string) =>
    t.app.db
      .select()
      .from(oauthAuthorizationRequests)
      .where(eq(oauthAuthorizationRequests.id, id))
      .get();

  describe('GET /:id (view)', () => {
    it('returns the request for a signed-in user and binds it to them', async () => {
      const user = await newUser();
      const { clientId, requestId } = await newRequest({ name: 'Synthetic Agent' });
      const res = await viewRequest(t.app, user.cookie, requestId);
      expect(res.statusCode).toBe(200);
      const client = t.app.db
        .select()
        .from(oauthClients)
        .where(eq(oauthClients.id, clientId))
        .get();
      expect(res.json()).toEqual({
        id: requestId,
        client: {
          id: clientId,
          name: 'Synthetic Agent',
          registeredAt: client!.createdAt,
          applicationType: 'native',
        },
        redirect: { kind: 'loopback', display: '127.0.0.1:53682' },
        requestedScopes: ['project'],
        grantableScopes: ['project'],
        expiresAt: requestRow(requestId)!.expiresAt,
      });
      expect(requestRow(requestId)?.userId).toBe(user.id);
    });

    it('marks the client as no longer pending once a person has seen the request', async () => {
      const user = await newUser();
      const { clientId, requestId } = await newRequest();
      const before = t.app.db
        .select()
        .from(oauthClients)
        .where(eq(oauthClients.id, clientId))
        .get();
      expect(before?.lastUsedAt).toBeNull();
      await viewRequest(t.app, user.cookie, requestId);
      const after = t.app.db.select().from(oauthClients).where(eq(oauthClients.id, clientId)).get();
      expect(after?.lastUsedAt).not.toBeNull();
    });

    it('offers admin as grantable only to an admin user who requested it', async () => {
      const member = await newUser();
      const admin = await newUser('admin');
      const forMember = await newRequest({ scope: 'project admin' });
      const memberView = await viewRequest(t.app, member.cookie, forMember.requestId);
      expect(memberView.json().requestedScopes).toEqual(['project', 'admin']);
      expect(memberView.json().grantableScopes).toEqual(['project']);

      const forAdmin = await newRequest({ scope: 'admin' });
      const adminView = await viewRequest(t.app, admin.cookie, forAdmin.requestId);
      expect(adminView.json().grantableScopes).toEqual(['project', 'admin']);

      const adminNoAsk = await newRequest();
      const plain = await viewRequest(t.app, admin.cookie, adminNoAsk.requestId);
      expect(plain.json().grantableScopes).toEqual(['project']);
    });

    it('answers 404 OAUTH_REQUEST_NOT_FOUND to a second user and keeps the first user bound (AC 18)', async () => {
      // Mutation caught: a dropped `user_id` condition (a second user hijacking the request).
      const first = await newUser();
      const second = await newUser();
      const { requestId } = await newRequest();
      expect((await viewRequest(t.app, first.cookie, requestId)).statusCode).toBe(200);

      const stolen = await viewRequest(t.app, second.cookie, requestId);
      expect(stolen.statusCode).toBe(404);
      expect(stolen.json().error.code).toBe('OAUTH_REQUEST_NOT_FOUND');
      const stolenDecision = await decideRequest(t.app, second.cookie, requestId, {
        decision: 'allow',
      });
      expect(stolenDecision.statusCode).toBe(404);
      expect(stolenDecision.json().error.code).toBe('OAUTH_REQUEST_NOT_FOUND');

      expect(requestRow(requestId)?.userId).toBe(first.id);
      expect((await viewRequest(t.app, first.cookie, requestId)).statusCode).toBe(200);
    });

    it('answers 404 for an expired, malformed or unknown request id', async () => {
      // Mutation caught: a dropped `expires_at > now` condition.
      const user = await newUser();
      const { requestId } = await newRequest();
      t.app.db
        .update(oauthAuthorizationRequests)
        .set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
        .where(eq(oauthAuthorizationRequests.id, requestId))
        .run();
      for (const id of [requestId, 'nope', `csq_${'0'.repeat(64)}`]) {
        const res = await viewRequest(t.app, user.cookie, id);
        expect([id.slice(0, 8), res.statusCode, res.json().error.code]).toEqual([
          id.slice(0, 8),
          404,
          'OAUTH_REQUEST_NOT_FOUND',
        ]);
      }
    });
  });

  describe('POST /:id/decision', () => {
    it('allow: creates an inactive grant and returns the client redirect with code, state and iss', async () => {
      const user = await newUser();
      const { clientId, requestId } = await newRequest({ state: 'state-1' });
      const res = await decideRequest(t.app, user.cookie, requestId, { decision: 'allow' });
      expect(res.statusCode).toBe(200);
      expect(Object.keys(res.json())).toEqual(['redirectUrl']);
      const url = new URL(res.json().redirectUrl);
      expect(`${url.origin}${url.pathname}`).toBe('http://127.0.0.1:53682/callback');
      expect(url.searchParams.get('code')).toMatch(/^csac_[0-9a-f]{64}$/);
      expect(url.searchParams.get('state')).toBe('state-1');
      expect(url.searchParams.get('iss')).toBe(OAUTH_TEST_ISSUER);

      const [grant] = grantsOf(clientId);
      expect(grant).toMatchObject({ userId: user.id, scope: 'project', activatedAt: null });
      expect(requestRow(requestId)).toBeUndefined();
    });

    it('allow: the request is single use', async () => {
      const user = await newUser();
      const { clientId, requestId } = await newRequest();
      await decideRequest(t.app, user.cookie, requestId, { decision: 'allow' });
      const second = await decideRequest(t.app, user.cookie, requestId, { decision: 'allow' });
      expect(second.statusCode).toBe(404);
      expect(grantsOf(clientId)).toHaveLength(1);
    });

    it('deny: redirects with access_denied, state and iss, and creates no grant', async () => {
      const user = await newUser();
      const { clientId, requestId } = await newRequest({ state: 'state-2' });
      const res = await decideRequest(t.app, user.cookie, requestId, { decision: 'deny' });
      expect(res.statusCode).toBe(200);
      const url = new URL(res.json().redirectUrl);
      expect(`${url.origin}${url.pathname}`).toBe('http://127.0.0.1:53682/callback');
      expect(url.searchParams.get('error')).toBe('access_denied');
      expect(url.searchParams.get('state')).toBe('state-2');
      expect(url.searchParams.get('iss')).toBe(OAUTH_TEST_ISSUER);
      expect(url.searchParams.get('code')).toBeNull();
      expect(grantsOf(clientId)).toEqual([]);
      expect(requestRow(requestId)).toBeUndefined();
    });

    it('drops a forged admin scope from a member and grants project only (AC 20, C3)', async () => {
      // Mutation caught: trusting the body scopes without intersecting with the grantable set.
      const member = await newUser();
      const { clientId, requestId } = await newRequest({ scope: 'project admin' });
      const res = await decideRequest(t.app, member.cookie, requestId, {
        decision: 'allow',
        scopes: ['project', 'admin'],
      });
      expect(res.statusCode).toBe(200);
      expect(grantsOf(clientId)[0]?.scope).toBe('project');
    });

    it('grants admin only to an admin user who asked for it and chose it (AC 20)', async () => {
      const admin = await newUser('admin');
      const chosen = await newRequest({ scope: 'project admin' });
      await decideRequest(t.app, admin.cookie, chosen.requestId, {
        decision: 'allow',
        scopes: ['project', 'admin'],
      });
      expect(grantsOf(chosen.clientId)[0]?.scope).toBe('project admin');

      const notChosen = await newRequest({ scope: 'project admin' });
      await decideRequest(t.app, admin.cookie, notChosen.requestId, {
        decision: 'allow',
        scopes: ['project'],
      });
      expect(grantsOf(notChosen.clientId)[0]?.scope).toBe('project');

      const defaulted = await newRequest({ scope: 'project admin' });
      await decideRequest(t.app, admin.cookie, defaulted.requestId, { decision: 'allow' });
      expect(grantsOf(defaulted.clientId)[0]?.scope).toBe('project');

      const notAsked = await newRequest();
      await decideRequest(t.app, admin.cookie, notAsked.requestId, {
        decision: 'allow',
        scopes: ['project', 'admin'],
      });
      expect(grantsOf(notAsked.clientId)[0]?.scope).toBe('project');
    });

    describe('body validation', () => {
      const cases: Array<[string, unknown]> = [
        ['a missing decision', {}],
        ['an unknown decision', { decision: 'maybe' }],
        ['an unknown scope', { decision: 'allow', scopes: ['project', 'bogus'] }],
        ['scopes without project', { decision: 'allow', scopes: ['admin'] }],
        ['empty scopes', { decision: 'allow', scopes: [] }],
        ['duplicate scopes', { decision: 'allow', scopes: ['project', 'project'] }],
        ['three scopes', { decision: 'allow', scopes: ['project', 'admin', 'project'] }],
        ['a scalar scopes value without project', { decision: 'allow', scopes: 'admin' }],
      ];
      for (const [name, payload] of cases) {
        it(`answers 400 VALIDATION_ERROR for ${name} and keeps the request`, async () => {
          const user = await newUser();
          const { clientId, requestId } = await newRequest();
          const res = await t.app.inject({
            method: 'POST',
            url: `${BASE}/${requestId}/decision`,
            headers: { cookie: user.cookie },
            payload: payload as object,
          });
          expect(res.statusCode).toBe(400);
          expect(res.json().error.code).toBe('VALIDATION_ERROR');
          expect(grantsOf(clientId)).toEqual([]);
          expect(requestRow(requestId)).toBeDefined();
        });
      }

      it('strips an unknown property and coerces a scalar scopes value, as the app-wide AJV setup does', async () => {
        const user = await newUser();
        const { clientId, requestId } = await newRequest();
        const res = await decideRequest(t.app, user.cookie, requestId, {
          decision: 'allow',
          scopes: 'project',
          extra: true,
        } as never);
        expect(res.statusCode).toBe(200);
        expect(grantsOf(clientId)[0]?.scope).toBe('project');
      });

      it('answers 400 VALIDATION_ERROR for a missing body', async () => {
        const user = await newUser();
        const { requestId } = await newRequest();
        const res = await t.app.inject({
          method: 'POST',
          url: `${BASE}/${requestId}/decision`,
          headers: { cookie: user.cookie },
        });
        expect(res.statusCode).toBe(400);
        expect(res.json().error.code).toBe('VALIDATION_ERROR');
      });
    });

    it('answers 409 OAUTH_GRANT_LIMIT_REACHED at 20 grants, keeps the request, and allows the 20th (AC 21)', async () => {
      // Mutation caught: `>` instead of `>=` at the limit, or deleting the request on 409.
      const user = await newUser();
      const { clientId: seedClient } = await newRequest();
      const insertGrant = () =>
        t.app.db
          .insert(oauthGrants)
          .values({
            id: randomUUID(),
            userId: user.id,
            clientId: seedClient,
            scope: 'project',
            resource: `${OAUTH_TEST_ISSUER}/mcp`,
            redirectUri: OAUTH_TEST_REDIRECT_URI,
            redirectUriGiven: true,
            codeChallenge: pkcePair().challenge,
            createdAt: new Date().toISOString(),
            activatedAt: null,
            lastUsedAt: null,
          })
          .run();
      for (let i = 0; i < 18; i++) insertGrant();

      const nineteenth = await newRequest();
      const ok = await decideRequest(t.app, user.cookie, nineteenth.requestId, {
        decision: 'allow',
      });
      expect(ok.statusCode).toBe(200);

      const twentieth = await newRequest();
      const last = await decideRequest(t.app, user.cookie, twentieth.requestId, {
        decision: 'allow',
      });
      expect(last.statusCode).toBe(200);

      const blocked = await newRequest();
      const res = await decideRequest(t.app, user.cookie, blocked.requestId, { decision: 'allow' });
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe('OAUTH_GRANT_LIMIT_REACHED');
      expect(res.json().error.details).toEqual({ limit: 20 });
      expect(grantsOf(blocked.clientId)).toEqual([]);
      // The request is kept, so the person can remove a connected app and try again.
      expect((await viewRequest(t.app, user.cookie, blocked.requestId)).statusCode).toBe(200);
    });
  });

  describe('a stored request with an unsafe redirect URI', () => {
    async function insertBadRequest(
      bindTo: string | null,
    ): Promise<{ id: string; clientId: string }> {
      const { clientId } = await registerOAuthClient(t.app);
      const id = `csq_${randomBytes(32).toString('hex')}`;
      t.app.db
        .insert(oauthAuthorizationRequests)
        .values({
          id,
          clientId,
          userId: bindTo,
          redirectUri: 'javascript:alert(1)',
          redirectUriGiven: true,
          scope: 'project',
          state: 'st',
          codeChallenge: pkcePair().challenge,
          resource: `${OAUTH_TEST_ISSUER}/mcp`,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        })
        .run();
      return { id, clientId };
    }

    it('answers 404 OAUTH_REQUEST_NOT_FOUND on view and deletes the row', async () => {
      // Mutation caught: showing consent for a request whose redirect would run script.
      const user = await newUser();
      const { id } = await insertBadRequest(null);
      const res = await viewRequest(t.app, user.cookie, id);
      expect(res.statusCode).toBe(404);
      expect(res.json().error.code).toBe('OAUTH_REQUEST_NOT_FOUND');
      expect(requestRow(id)).toBeUndefined();
    });

    for (const decision of ['allow', 'deny'] as const) {
      it(`answers 404 on decision ${decision}, deletes the row and creates no grant or redirectUrl`, async () => {
        // Mutation caught: building the client redirect from an unvalidated stored URI.
        const user = await newUser();
        const { id, clientId } = await insertBadRequest(user.id);
        const res = await decideRequest(t.app, user.cookie, id, { decision });
        expect(res.statusCode).toBe(404);
        expect(res.json().error.code).toBe('OAUTH_REQUEST_NOT_FOUND');
        expect(res.json()).not.toHaveProperty('redirectUrl');
        expect(requestRow(id)).toBeUndefined();
        expect(grantsOf(clientId)).toEqual([]);
      });
    }
  });

  describe('credentials (AC 22)', () => {
    it('answers 401 UNAUTHORIZED without a credential or with a dead session', async () => {
      const { requestId } = await newRequest();
      const calls = [
        { method: 'GET' as const, url: `${BASE}/${requestId}` },
        {
          method: 'POST' as const,
          url: `${BASE}/${requestId}/decision`,
          payload: { decision: 'allow' },
        },
      ];
      for (const call of calls) {
        const none = await t.app.inject(call);
        expect([call.method, none.statusCode]).toEqual([call.method, 401]);
        const dead = await t.app.inject({
          ...call,
          headers: { cookie: 'cornerstone_session=dead' },
        });
        expect([call.method, dead.statusCode]).toEqual([call.method, 401]);
      }
      expect(requestRow(requestId)?.userId).toBeNull();
    });

    it('answers 403 SESSION_REQUIRED for a personal API token and binds nothing', async () => {
      const user = await newUser();
      const { secret } = apiTokenService.createToken(t.app.db, user.id, {
        name: 'test',
        expiresInDays: 30,
      });
      const { requestId } = await newRequest();
      const headers = { authorization: `Bearer ${secret}` };
      const view = await t.app.inject({ method: 'GET', url: `${BASE}/${requestId}`, headers });
      expect(view.statusCode).toBe(403);
      expect(view.json().error.code).toBe('SESSION_REQUIRED');
      const decision = await t.app.inject({
        method: 'POST',
        url: `${BASE}/${requestId}/decision`,
        headers,
        payload: { decision: 'allow' },
      });
      expect(decision.statusCode).toBe(403);
      expect(decision.json().error.code).toBe('SESSION_REQUIRED');
      expect(requestRow(requestId)?.userId).toBeNull();
    });

    it('answers 403 SESSION_REQUIRED for an OAuth access token with the dispatch marker', async () => {
      // Mutation caught: an agent approving its own (or a second app's) consent request.
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      const { requestId, clientId } = await newRequest();
      const headers = mcpHeaders(t.app, flow.accessToken);
      const view = await t.app.inject({ method: 'GET', url: `${BASE}/${requestId}`, headers });
      expect(view.statusCode).toBe(403);
      expect(view.json().error.code).toBe('SESSION_REQUIRED');
      const decision = await t.app.inject({
        method: 'POST',
        url: `${BASE}/${requestId}/decision`,
        headers: { ...headers, cookie: user.cookie },
        payload: { decision: 'allow' },
      });
      expect(decision.statusCode).toBe(403);
      expect(decision.json().error.code).toBe('SESSION_REQUIRED');
      expect(grantsOf(clientId)).toEqual([]);
      expect(requestRow(requestId)?.userId).toBeNull();
    });

    it('answers 401 for an OAuth access token without the dispatch marker', async () => {
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      const { requestId } = await newRequest();
      const res = await t.app.inject({
        method: 'GET',
        url: `${BASE}/${requestId}`,
        headers: { authorization: `Bearer ${flow.accessToken}`, cookie: user.cookie },
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(401);
    });
  });
});

describe('OAuth consent API while MCP is inactive (C8)', () => {
  let t: OAuthTestApp;
  let app: FastifyInstance;
  beforeAll(async () => {
    t = await startOAuthApp({ MCP_ENABLED: 'false' });
    app = t.app;
  });
  afterAll(async () => {
    await t.close();
  });

  it('answers 401 without a credential, 403 for a token, and 404 NOT_FOUND with a session', async () => {
    const user = await createUserWithSession(app, 'inactive@example.com');
    const { secret } = apiTokenService.createToken(app.db, user.id, {
      name: 'test',
      expiresInDays: 30,
    });
    const id = `csq_${'a'.repeat(64)}`;
    const view = { method: 'GET' as const, url: `${BASE}/${id}` };
    const decide = {
      method: 'POST' as const,
      url: `${BASE}/${id}/decision`,
      payload: { decision: 'allow' },
    };
    for (const call of [view, decide]) {
      expect((await app.inject(call)).statusCode).toBe(401);
      const token = await app.inject({ ...call, headers: { authorization: `Bearer ${secret}` } });
      expect(token.statusCode).toBe(403);
      expect(token.json().error.code).toBe('SESSION_REQUIRED');
      const session = await app.inject({ ...call, headers: { cookie: user.cookie } });
      expect(session.statusCode).toBe(404);
      expect(session.json().error.code).toBe('NOT_FOUND');
    }
  });

  it('validates the body before the enablement check, so a malformed body gives 400', async () => {
    const user = await createUserWithSession(app, 'inactive2@example.com');
    const res = await app.inject({
      method: 'POST',
      url: `${BASE}/${`csq_${'a'.repeat(64)}`}/decision`,
      headers: { cookie: user.cookie },
      payload: { decision: 'maybe' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });
});

describe('OAuth consent API defensive checks behind the auth hook', () => {
  let stub: FastifyInstance;
  beforeAll(async () => {
    stub = await startStubAuthApp();
  });
  afterAll(async () => {
    await stub.close();
  });

  const id = `csq_${'a'.repeat(64)}`;
  const calls = [
    { method: 'GET' as const, url: `${BASE}/${id}` },
    { method: 'POST' as const, url: `${BASE}/${id}/decision`, payload: { decision: 'allow' } },
  ];

  it('answers 401 when no user is set, whatever the auth hook did', async () => {
    for (const call of calls) {
      const res = await stub.inject({ ...call, headers: { 'x-stub-auth': 'none' } });
      expect([call.method, res.statusCode, res.json().error.code]).toEqual([
        call.method,
        401,
        'UNAUTHORIZED',
      ]);
    }
  });

  it('answers 403 SESSION_REQUIRED when the user came in by token, even if the policy let it pass', async () => {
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
