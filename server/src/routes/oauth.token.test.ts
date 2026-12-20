import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { oauthGrants, oauthTokens, users } from '../db/schema.js';
import {
  FORM_HEADERS,
  OAUTH_TEST_ISSUER,
  createUserWithSession,
  exchangeCode,
  formBody,
  mcpHeaders,
  nextIp,
  obtainAuthorizationCode,
  pkcePair,
  refreshTokens,
  runOAuthFlow,
  startOAuthApp,
} from '../test-helpers/oauthFlow.js';
import type { OAuthTestApp } from '../test-helpers/oauthFlow.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe('POST /oauth/token', () => {
  let t: OAuthTestApp;
  let seq = 0;
  beforeAll(async () => {
    t = await startOAuthApp();
  });
  afterAll(async () => {
    await t.close();
  });

  const newUser = (role: 'member' | 'admin' = 'member') =>
    createUserWithSession(t.app, `user${(seq += 1)}@example.com`, role);

  const post = (payload: string, remoteAddress: string = nextIp(), headers = FORM_HEADERS) =>
    t.app.inject({ method: 'POST', url: '/oauth/token', headers, payload, remoteAddress });

  const whoAmI = (accessToken: string) =>
    t.app.inject({
      method: 'GET',
      url: '/api/users/me',
      headers: mcpHeaders(t.app, accessToken),
      remoteAddress: nextIp(),
    });

  describe('request parsing (AC 24)', () => {
    it('refuses a JSON body with invalid_request', async () => {
      const res = await post(
        JSON.stringify({ grant_type: 'refresh_token', refresh_token: 'x', client_id: 'y' }),
        nextIp(),
        { 'content-type': 'application/json' } as typeof FORM_HEADERS,
      );
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_request');
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('refuses an unsupported media type with invalid_request', async () => {
      const res = await post('grant_type=refresh_token', nextIp(), {
        'content-type': 'text/plain',
      } as typeof FORM_HEADERS);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_request');
    });

    it('refuses a duplicated parameter even when the rest is valid', async () => {
      // Mutation caught: taking the first (or last) of two client_id / code values.
      const user = await newUser();
      const obtained = await obtainAuthorizationCode(t.app, { cookie: user.cookie });
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code: obtained.code,
        client_id: obtained.clientId,
        code_verifier: obtained.verifier,
        redirect_uri: obtained.redirectUri,
      });
      body.append('client_id', obtained.clientId);
      const res = await post(body.toString());
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_request');
      // The duplicate did not consume the code.
      const ok = await exchangeCode(t.app, { ...obtained, redirectUri: obtained.redirectUri });
      expect(ok.statusCode).toBe(200);
    });

    it('answers 400 invalid_request for Content-Type text/plain', async () => {
      const res = await post('grant_type=refresh_token', nextIp(), {
        'content-type': 'text/plain',
      } as typeof FORM_HEADERS);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'invalid_request' });
    });

    it('answers 400 invalid_request for an oversize form body without consuming anything', async () => {
      // Mutation caught: a missing 16 KiB bodyLimit on the form parser.
      const res = await post(`grant_type=refresh_token&pad=${'x'.repeat(16 * 1024 + 1)}`);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ error: 'invalid_request' });
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('refuses a duplicated grant_type', async () => {
      const res = await post('grant_type=refresh_token&grant_type=authorization_code');
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_request');
    });

    it('answers invalid_request for a missing or empty grant_type', async () => {
      for (const body of ['', 'grant_type=', 'client_id=csc_x']) {
        const res = await post(body);
        expect([body, res.statusCode, res.json().error]).toEqual([body, 400, 'invalid_request']);
      }
    });

    it('answers unsupported_grant_type for other grant types', async () => {
      for (const grantType of ['password', 'client_credentials', 'Authorization_Code']) {
        const res = await post(formBody({ grant_type: grantType }));
        expect([grantType, res.statusCode, res.json().error]).toEqual([
          grantType,
          400,
          'unsupported_grant_type',
        ]);
      }
    });

    it('answers invalid_request for each missing required parameter', async () => {
      const full: Record<string, Record<string, string>> = {
        authorization_code: { code: 'c', client_id: 'csc_x', code_verifier: 'v' },
        refresh_token: { refresh_token: 'r', client_id: 'csc_x' },
      };
      for (const [grantType, params] of Object.entries(full)) {
        for (const missing of Object.keys(params)) {
          const rest = { ...params };
          delete rest[missing];
          const res = await post(formBody({ grant_type: grantType, ...rest }));
          expect([grantType, missing, res.statusCode, res.json().error]).toEqual([
            grantType,
            missing,
            400,
            'invalid_request',
          ]);
        }
      }
    });

    it('answers 400 invalid_request for a body above 16 KiB', async () => {
      const res = await post(formBody({ grant_type: 'refresh_token', pad: 'x'.repeat(17_000) }));
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_request');
    });

    it('does not route GET /oauth/token', async () => {
      const res = await t.app.inject({ method: 'GET', url: '/oauth/token' });
      expect(res.statusCode).toBe(404);
    });
  });

  describe('authorization_code exchange (AC 23, 28, 29, 30)', () => {
    it('issues access and refresh tokens with no-store and Pragma headers', async () => {
      const user = await newUser();
      const flow = await obtainAuthorizationCode(t.app, { cookie: user.cookie, state: 's1' });
      const res = await exchangeCode(t.app, { ...flow, redirectUri: flow.redirectUri });
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers.pragma).toBe('no-cache');
      const body = res.json();
      expect(body.access_token).toMatch(/^csat_[0-9a-f]{64}$/);
      expect(body.refresh_token).toMatch(/^csrt_[0-9a-f]{64}$/);
      expect(body.token_type).toBe('Bearer');
      expect(body.expires_in).toBe(3600);
      expect(body.scope).toBe('project');
      expect(Object.keys(body).sort()).toEqual(
        ['access_token', 'expires_in', 'refresh_token', 'scope', 'token_type'].sort(),
      );
    });

    it('stores only SHA-256 hashes of the code and both tokens (AC 30)', async () => {
      // Mutation caught: persisting a secret in clear text.
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      const rows = t.app.db
        .select()
        .from(oauthTokens)
        .where(eq(oauthTokens.grantId, flow.grantId))
        .all();
      const hashes = rows.map((r) => r.tokenHash).sort();
      expect(hashes).toEqual(
        [sha256(flow.code), sha256(flow.accessToken), sha256(flow.refreshToken)].sort(),
      );
      expect(JSON.stringify(rows)).not.toContain(flow.accessToken);
      expect(JSON.stringify(rows)).not.toContain(flow.refreshToken);
      expect(JSON.stringify(rows)).not.toContain(flow.code);
    });

    it('activates the grant and the access token works through the dispatch marker', async () => {
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      const grant = t.app.db
        .select()
        .from(oauthGrants)
        .where(eq(oauthGrants.id, flow.grantId))
        .get();
      expect(grant?.activatedAt).not.toBeNull();
      const me = await whoAmI(flow.accessToken);
      expect(me.statusCode).toBe(200);
      expect(me.json().id).toBe(user.id);
    });

    it('grants admin only when the admin user asks for it and chooses it', async () => {
      const admin = await newUser('admin');
      const flow = await runOAuthFlow(t.app, {
        cookie: admin.cookie,
        scope: 'project admin',
        decisionScopes: ['project', 'admin'],
      });
      expect(flow.scope).toBe('project admin');
    });

    it('accepts the canonical resource', async () => {
      const user = await newUser();
      const flow = await obtainAuthorizationCode(t.app, { cookie: user.cookie });
      const res = await exchangeCode(t.app, {
        ...flow,
        redirectUri: flow.redirectUri,
        resource: `${OAUTH_TEST_ISSUER}/mcp`,
      });
      expect(res.statusCode).toBe(200);
    });

    it('accepts an exchange without redirect_uri when none was sent at authorize', async () => {
      const user = await newUser();
      const flow = await obtainAuthorizationCode(t.app, {
        cookie: user.cookie,
        sendRedirectUri: false,
      });
      const res = await exchangeCode(t.app, { ...flow, redirectUri: undefined });
      expect(res.statusCode).toBe(200);
    });

    it('rejects each mismatch without issuing tokens and leaves the code usable (AC 24)', async () => {
      // Mutation caught: consuming the code before the PKCE / redirect / resource checks.
      const user = await newUser();
      const flow = await obtainAuthorizationCode(t.app, { cookie: user.cookie });
      const other = pkcePair();
      const attempts: Array<[string, Parameters<typeof exchangeCode>[1], string]> = [
        [
          'a wrong verifier',
          { ...flow, redirectUri: flow.redirectUri, verifier: other.verifier },
          'invalid_grant',
        ],
        [
          'a too short verifier',
          { ...flow, redirectUri: flow.redirectUri, verifier: 'short' },
          'invalid_grant',
        ],
        [
          'a wrong redirect_uri',
          { ...flow, redirectUri: 'http://127.0.0.1:1/other' },
          'invalid_grant',
        ],
        ['a missing redirect_uri', { ...flow, redirectUri: undefined }, 'invalid_request'],
        [
          'a wrong resource',
          { ...flow, redirectUri: flow.redirectUri, resource: 'https://other.example.org/mcp' },
          'invalid_target',
        ],
      ];
      for (const [name, params, error] of attempts) {
        const res = await exchangeCode(t.app, params);
        expect([name, res.statusCode, res.json().error]).toEqual([name, 400, error]);
        expect(res.json()).not.toHaveProperty('access_token');
      }
      const grant = t.app.db
        .select()
        .from(oauthGrants)
        .where(eq(oauthGrants.clientId, flow.clientId))
        .get();
      const kinds = t.app.db
        .select()
        .from(oauthTokens)
        .where(eq(oauthTokens.grantId, grant!.id))
        .all()
        .map((r) => r.kind);
      expect(kinds).toEqual(['code']);

      const ok = await exchangeCode(t.app, { ...flow, redirectUri: flow.redirectUri });
      expect(ok.statusCode).toBe(200);
    });

    it('answers invalid_client for an unknown client_id', async () => {
      const user = await newUser();
      const flow = await obtainAuthorizationCode(t.app, { cookie: user.cookie });
      const res = await exchangeCode(t.app, {
        ...flow,
        clientId: `csc_${'1'.repeat(32)}`,
        redirectUri: flow.redirectUri,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_client');
    });

    it('answers invalid_grant, not invalid_client, for another registered client (C4)', async () => {
      // Mutation caught: leaking which client owns a code, or letting client B redeem it.
      const user = await newUser();
      const flowA = await obtainAuthorizationCode(t.app, { cookie: user.cookie });
      const flowB = await obtainAuthorizationCode(t.app, { cookie: user.cookie });
      const res = await exchangeCode(t.app, {
        code: flowA.code,
        clientId: flowB.clientId,
        verifier: flowA.verifier,
        redirectUri: flowA.redirectUri,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_grant');
      const ok = await exchangeCode(t.app, { ...flowA, redirectUri: flowA.redirectUri });
      expect(ok.statusCode).toBe(200);
    });

    it('answers invalid_grant for an expired code, a malformed code and an access token used as code', async () => {
      const user = await newUser();
      const flow = await obtainAuthorizationCode(t.app, { cookie: user.cookie });
      t.app.db
        .update(oauthTokens)
        .set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
        .where(eq(oauthTokens.tokenHash, sha256(flow.code)))
        .run();
      const expired = await exchangeCode(t.app, { ...flow, redirectUri: flow.redirectUri });
      expect(expired.json().error).toBe('invalid_grant');

      for (const code of ['nonsense', `csat_${'a'.repeat(64)}`, `csac_${'a'.repeat(64)}`]) {
        const res = await exchangeCode(t.app, { ...flow, code, redirectUri: flow.redirectUri });
        expect([code, res.statusCode, res.json().error]).toEqual([code, 400, 'invalid_grant']);
      }
    });

    it('answers invalid_grant when the consenting user was deactivated', async () => {
      // Mutation caught: a dropped deactivation check at exchange.
      const user = await newUser();
      const flow = await obtainAuthorizationCode(t.app, { cookie: user.cookie });
      t.app.db
        .update(users)
        .set({ deactivatedAt: new Date().toISOString() })
        .where(eq(users.id, user.id))
        .run();
      const res = await exchangeCode(t.app, { ...flow, redirectUri: flow.redirectUri });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_grant');
    });

    it('deletes the grant and every token when a code is used twice (AC 25)', async () => {
      // Mutation caught: a dropped `used_at IS NULL` guard, or no grant deletion on reuse.
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      expect((await whoAmI(flow.accessToken)).statusCode).toBe(200);

      const again = await exchangeCode(t.app, {
        code: flow.code,
        clientId: flow.clientId,
        verifier: flow.verifier,
        redirectUri: flow.redirectUri,
      });
      expect(again.statusCode).toBe(400);
      expect(again.json().error).toBe('invalid_grant');

      expect(
        t.app.db.select().from(oauthGrants).where(eq(oauthGrants.id, flow.grantId)).all(),
      ).toEqual([]);
      expect((await whoAmI(flow.accessToken)).statusCode).toBe(401);
      const refresh = await refreshTokens(t.app, {
        refreshToken: flow.refreshToken,
        clientId: flow.clientId,
      });
      expect(refresh.json().error).toBe('invalid_grant');
    });
  });

  describe('refresh_token grant (AC 26, 27)', () => {
    it('rotates the refresh token and issues a working access token', async () => {
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      const res = await refreshTokens(t.app, {
        refreshToken: flow.refreshToken,
        clientId: flow.clientId,
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers.pragma).toBe('no-cache');
      const body = res.json();
      expect(body.access_token).toMatch(/^csat_[0-9a-f]{64}$/);
      expect(body.refresh_token).toMatch(/^csrt_[0-9a-f]{64}$/);
      expect(body.access_token).not.toBe(flow.accessToken);
      expect(body.refresh_token).not.toBe(flow.refreshToken);
      expect(body.scope).toBe('project');
      expect((await whoAmI(body.access_token)).statusCode).toBe(200);
    });

    it('deletes the grant and all tokens when a used refresh token comes back (AC 27)', async () => {
      // Mutation caught: a grace window or a missing grant delete on refresh-token reuse.
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      const first = await refreshTokens(t.app, {
        refreshToken: flow.refreshToken,
        clientId: flow.clientId,
      });
      const rotated = first.json();
      const replay = await refreshTokens(t.app, {
        refreshToken: flow.refreshToken,
        clientId: flow.clientId,
      });
      expect(replay.statusCode).toBe(400);
      expect(replay.json().error).toBe('invalid_grant');

      expect((await whoAmI(rotated.access_token)).statusCode).toBe(401);
      const next = await refreshTokens(t.app, {
        refreshToken: rotated.refresh_token,
        clientId: flow.clientId,
      });
      expect(next.json().error).toBe('invalid_grant');
      expect(
        t.app.db.select().from(oauthGrants).where(eq(oauthGrants.id, flow.grantId)).all(),
      ).toEqual([]);
    });

    it('narrows the access token scope but never widens it, and keeps the grant scope', async () => {
      const admin = await newUser('admin');
      const flow = await runOAuthFlow(t.app, {
        cookie: admin.cookie,
        scope: 'project admin',
        decisionScopes: ['project', 'admin'],
      });
      const narrow = await refreshTokens(t.app, {
        refreshToken: flow.refreshToken,
        clientId: flow.clientId,
        scope: 'project',
      });
      expect(narrow.statusCode).toBe(200);
      expect(narrow.json().scope).toBe('project');
      // The next refresh token still carries the grant scope, so admin can be asked for again.
      const again = await refreshTokens(t.app, {
        refreshToken: narrow.json().refresh_token,
        clientId: flow.clientId,
      });
      expect(again.json().scope).toBe('project admin');
    });

    it('answers invalid_scope for a scope outside the grant or unknown, and treats blank as absent', async () => {
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      let refresh = flow.refreshToken;
      for (const scope of ['admin', 'project admin', 'bogus']) {
        const res = await refreshTokens(t.app, {
          refreshToken: refresh,
          clientId: flow.clientId,
          scope,
        });
        expect([scope, res.statusCode, res.json().error]).toEqual([scope, 400, 'invalid_scope']);
      }
      // The failed attempts did not consume the token.
      const blank = await refreshTokens(t.app, {
        refreshToken: refresh,
        clientId: flow.clientId,
        scope: '',
      });
      expect(blank.statusCode).toBe(200);
      refresh = blank.json().refresh_token;
      expect(refresh).toMatch(/^csrt_/);
    });

    it('answers invalid_client, invalid_grant and invalid_target for the matching faults', async () => {
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      const other = await runOAuthFlow(t.app, { cookie: user.cookie });

      const unknown = await refreshTokens(t.app, {
        refreshToken: flow.refreshToken,
        clientId: `csc_${'2'.repeat(32)}`,
      });
      expect(unknown.json().error).toBe('invalid_client');

      const foreign = await refreshTokens(t.app, {
        refreshToken: flow.refreshToken,
        clientId: other.clientId,
      });
      expect(foreign.json().error).toBe('invalid_grant');

      const malformed = await refreshTokens(t.app, {
        refreshToken: 'csrt_short',
        clientId: flow.clientId,
      });
      expect(malformed.json().error).toBe('invalid_grant');

      const target = await refreshTokens(t.app, {
        refreshToken: flow.refreshToken,
        clientId: flow.clientId,
        resource: 'https://other.example.org/mcp',
      });
      expect(target.json().error).toBe('invalid_target');

      const ok = await refreshTokens(t.app, {
        refreshToken: flow.refreshToken,
        clientId: flow.clientId,
        resource: `${OAUTH_TEST_ISSUER}/mcp`,
      });
      expect(ok.statusCode).toBe(200);
    });

    it('answers invalid_grant for a deactivated user', async () => {
      const user = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: user.cookie });
      t.app.db
        .update(users)
        .set({ deactivatedAt: new Date().toISOString() })
        .where(eq(users.id, user.id))
        .run();
      const res = await refreshTokens(t.app, {
        refreshToken: flow.refreshToken,
        clientId: flow.clientId,
      });
      expect(res.json().error).toBe('invalid_grant');
    });
  });

  describe('endpoint rate limit', () => {
    it('allows 60 requests per minute per address and answers the 61st with 429', async () => {
      // Mutation caught: max 60 turned into 61, or a missing limit on the token endpoint.
      const ip = '203.0.113.120';
      for (let i = 0; i < 60; i++) {
        const res = await post('grant_type=', ip);
        expect([i, res.statusCode]).toEqual([i, 400]);
      }
      const blocked = await post('grant_type=', ip);
      expect(blocked.statusCode).toBe(429);
      expect(blocked.json()).toEqual({
        error: 'temporarily_unavailable',
        error_description: 'Too many requests',
      });
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    });
  });
});

describe('POST /oauth/token failure limiter (AC 38)', () => {
  let t: OAuthTestApp;
  beforeAll(async () => {
    t = await startOAuthApp({ AUTH_RATE_LIMIT_MAX: '3' });
  });
  afterAll(async () => {
    await t.close();
  });

  const badCode = (remoteAddress: string, clientId = `csc_${'3'.repeat(32)}`) =>
    t.app.inject({
      method: 'POST',
      url: '/oauth/token',
      headers: FORM_HEADERS,
      payload: formBody({
        grant_type: 'authorization_code',
        code: 'nonsense',
        client_id: clientId,
        code_verifier: 'v'.repeat(43),
      }),
      remoteAddress,
    });

  let seq = 0;
  async function realClient(): Promise<string> {
    const user = await createUserWithSession(t.app, `limiter${(seq += 1)}@example.com`);
    const flow = await obtainAuthorizationCode(t.app, { cookie: user.cookie });
    return flow.clientId;
  }

  it('answers 429 temporarily_unavailable after AUTH_RATE_LIMIT_MAX failed grants from one address', async () => {
    // Mutation caught: failed token grants not counting on the shared limiter, or `>=` for `>`.
    const clientId = await realClient();
    const ip = '203.0.113.130';
    for (let i = 0; i < 3; i++) {
      const res = await badCode(ip, clientId);
      expect([i, res.statusCode, res.json().error]).toEqual([i, 400, 'invalid_grant']);
    }
    const blocked = await badCode(ip, clientId);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toBe('temporarily_unavailable');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

    const other = await badCode('203.0.113.131', clientId);
    expect(other.statusCode).toBe(400);
  });

  it('answers unauthorized_client for refresh by a client registered without it, issues no refresh token, and counts no failure', async () => {
    // Mutation caught: marking unauthorized_client countsAsFailure (a legitimate client locking itself out),
    // or issuing a refresh token to a client registered without the grant.
    const user = await createUserWithSession(t.app, 'norefresh@example.com');
    const ip = '203.0.113.140';
    const flow = await obtainAuthorizationCode(t.app, {
      cookie: user.cookie,
      grantTypes: ['authorization_code'],
    });
    const exchanged = await exchangeCode(t.app, {
      ...flow,
      redirectUri: flow.redirectUri,
      remoteAddress: ip,
    });
    expect(exchanged.statusCode).toBe(200);
    const body = exchanged.json();
    expect(Object.keys(body).sort()).toEqual(
      ['access_token', 'expires_in', 'scope', 'token_type'].sort(),
    );
    expect(body).not.toHaveProperty('refresh_token');
    expect(body.token_type).toBe('Bearer');
    expect(body.expires_in).toBe(3600);
    expect(body.scope).toBe('project');

    // More than AUTH_RATE_LIMIT_MAX (3) attempts from one address.
    for (let i = 0; i < 6; i++) {
      const res = await refreshTokens(t.app, {
        refreshToken: `csrt_${String(i).padStart(64, '0')}`,
        clientId: flow.clientId,
        remoteAddress: ip,
      });
      expect([i, res.statusCode, res.json().error]).toEqual([i, 400, 'unauthorized_client']);
      expect(res.headers['cache-control']).toBe('no-store');
    }
    // The shared limiter did not trip: a valid exchange from the same address still works.
    const other = await obtainAuthorizationCode(t.app, { cookie: user.cookie });
    const ok = await exchangeCode(t.app, {
      ...other,
      redirectUri: other.redirectUri,
      remoteAddress: ip,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().refresh_token).toMatch(/^csrt_[0-9a-f]{64}$/);
  });

  it('counts invalid_request and invalid_client as no failure', async () => {
    const clientId = await realClient();
    const ip = '203.0.113.132';
    for (let i = 0; i < 8; i++) {
      const unknown = await badCode(ip); // unknown client -> invalid_client
      expect(unknown.json().error).toBe('invalid_client');
      const malformed = await t.app.inject({
        method: 'POST',
        url: '/oauth/token',
        headers: FORM_HEADERS,
        payload: 'grant_type=authorization_code',
        remoteAddress: ip,
      });
      expect(malformed.json().error).toBe('invalid_request');
    }
    const first = await badCode(ip, clientId);
    expect(first.statusCode).toBe(400);
  });

  it('shares the count with failed personal API token attempts, both ways', async () => {
    const clientId = await realClient();

    const ipA = '203.0.113.133';
    for (let i = 0; i < 3; i++) {
      const res = await t.app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers: { authorization: `Bearer cst_${String(i).padStart(64, '0')}` },
        remoteAddress: ipA,
      });
      expect(res.statusCode).toBe(401);
    }
    expect((await badCode(ipA, clientId)).statusCode).toBe(429);

    const ipB = '203.0.113.134';
    for (let i = 0; i < 3; i++) {
      expect((await badCode(ipB, clientId)).statusCode).toBe(400);
    }
    const api = await t.app.inject({
      method: 'GET',
      url: '/api/users/me',
      headers: { authorization: `Bearer cst_${'9'.repeat(64)}` },
      remoteAddress: ipB,
    });
    expect(api.statusCode).toBe(429);
  });
});

describe('POST /oauth/token unexpected failure', () => {
  it('answers 500 server_error with no-store and no detail when a service throws a plain Error', async () => {
    // Mutation caught: leaking the internal error text, or answering with the standard /api shape.
    const t = await startOAuthApp();
    try {
      const user = await createUserWithSession(t.app, 'boom@example.com');
      const flow = await obtainAuthorizationCode(t.app, { cookie: user.cookie });
      t.app.db.$client.exec('DROP TABLE oauth_tokens');
      const res = await exchangeCode(t.app, { ...flow, redirectUri: flow.redirectUri });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'server_error' });
      expect(res.headers['cache-control']).toBe('no-store');
    } finally {
      await t.close();
    }
  });
});
