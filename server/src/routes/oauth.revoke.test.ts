import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { eq } from 'drizzle-orm';
import { oauthGrants, oauthTokens } from '../db/schema.js';
import {
  FORM_HEADERS,
  createUserWithSession,
  exchangeCode,
  formBody,
  mcpHeaders,
  nextIp,
  obtainAuthorizationCode,
  refreshTokens,
  runOAuthFlow,
  startOAuthApp,
} from '../test-helpers/oauthFlow.js';
import type { OAuthTestApp } from '../test-helpers/oauthFlow.js';

describe('POST /oauth/revoke (AC 31)', () => {
  let t: OAuthTestApp;
  let cookie: string;
  beforeAll(async () => {
    t = await startOAuthApp();
    cookie = (await createUserWithSession(t.app, 'member@example.com')).cookie;
  });
  afterAll(async () => {
    await t.close();
  });

  const revoke = (payload: string, remoteAddress: string = nextIp(), headers = FORM_HEADERS) =>
    t.app.inject({ method: 'POST', url: '/oauth/revoke', headers, payload, remoteAddress });

  const whoAmI = (accessToken: string) =>
    t.app.inject({
      method: 'GET',
      url: '/api/users/me',
      headers: mcpHeaders(t.app, accessToken),
      remoteAddress: nextIp(),
    });

  const grantExists = (id: string) =>
    t.app.db.select().from(oauthGrants).where(eq(oauthGrants.id, id)).get() !== undefined;

  it('deletes the whole grant when a refresh token is revoked', async () => {
    const flow = await runOAuthFlow(t.app, { cookie });
    const res = await revoke(formBody({ token: flow.refreshToken, client_id: flow.clientId }));
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('');
    expect(res.headers['cache-control']).toBe('no-store');

    expect(grantExists(flow.grantId)).toBe(false);
    expect((await whoAmI(flow.accessToken)).statusCode).toBe(401);
    const refresh = await refreshTokens(t.app, {
      refreshToken: flow.refreshToken,
      clientId: flow.clientId,
    });
    expect(refresh.json().error).toBe('invalid_grant');
  });

  it('deletes only that access token and leaves the grant and refresh token', async () => {
    // Mutation caught: an access-token revoke that removes the grant.
    const flow = await runOAuthFlow(t.app, { cookie });
    const res = await revoke(formBody({ token: flow.accessToken, client_id: flow.clientId }));
    expect(res.statusCode).toBe(200);

    expect(grantExists(flow.grantId)).toBe(true);
    expect((await whoAmI(flow.accessToken)).statusCode).toBe(401);
    const refresh = await refreshTokens(t.app, {
      refreshToken: flow.refreshToken,
      clientId: flow.clientId,
    });
    expect(refresh.statusCode).toBe(200);
    expect((await whoAmI(refresh.json().access_token)).statusCode).toBe(200);
  });

  it('answers 200 for unknown and malformed tokens and changes nothing', async () => {
    const flow = await runOAuthFlow(t.app, { cookie });
    const before = t.app.db.select().from(oauthTokens).all().length;
    for (const token of [
      `csrt_${'a'.repeat(64)}`,
      `csat_${'b'.repeat(64)}`,
      'garbage',
      'x'.repeat(500),
    ]) {
      const res = await revoke(formBody({ token, client_id: flow.clientId }));
      expect([token.slice(0, 8), res.statusCode]).toEqual([token.slice(0, 8), 200]);
    }
    expect(t.app.db.select().from(oauthTokens).all().length).toBe(before);
    expect(grantExists(flow.grantId)).toBe(true);
  });

  it('does nothing for an authorization code and answers 200', async () => {
    const obtained = await obtainAuthorizationCode(t.app, { cookie });
    const res = await revoke(formBody({ token: obtained.code, client_id: obtained.clientId }));
    expect(res.statusCode).toBe(200);
    const ok = await exchangeCode(t.app, { ...obtained, redirectUri: obtained.redirectUri });
    expect(ok.statusCode).toBe(200);
  });

  it('answers 400 invalid_client for a token of another client and keeps the token valid', async () => {
    // Mutation caught: a dropped client ownership check (client B revoking client A's grant).
    const victim = await runOAuthFlow(t.app, { cookie });
    const attacker = await runOAuthFlow(t.app, { cookie });
    for (const token of [victim.refreshToken, victim.accessToken]) {
      const res = await revoke(formBody({ token, client_id: attacker.clientId }));
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_client');
    }
    expect(grantExists(victim.grantId)).toBe(true);
    expect((await whoAmI(victim.accessToken)).statusCode).toBe(200);
  });

  it('answers 400 invalid_request for a missing token or client_id', async () => {
    for (const body of ['', 'token=csrt_x', 'client_id=csc_x', 'token=&client_id=csc_x']) {
      const res = await revoke(body);
      expect([body, res.statusCode, res.json().error]).toEqual([body, 400, 'invalid_request']);
    }
  });

  it('answers 400 invalid_request for a duplicated parameter and does not revoke', async () => {
    const flow = await runOAuthFlow(t.app, { cookie });
    const body = new URLSearchParams({ token: flow.refreshToken, client_id: flow.clientId });
    body.append('token', 'other');
    const res = await revoke(body.toString());
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_request');
    expect(grantExists(flow.grantId)).toBe(true);
  });

  it('answers 400 invalid_request for a JSON body', async () => {
    const res = await revoke(JSON.stringify({ token: 'x', client_id: 'y' }), nextIp(), {
      'content-type': 'application/json',
    } as typeof FORM_HEADERS);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('invalid_request');
  });

  it('allows 60 requests per minute per address and answers the 61st with 429', async () => {
    // Mutation caught: a missing rate limit on revoke, or max 60 turned into 61.
    const ip = '203.0.113.150';
    for (let i = 0; i < 60; i++) {
      const res = await revoke('token=garbage&client_id=csc_x', ip);
      expect([i, res.statusCode]).toEqual([i, 200]);
    }
    const blocked = await revoke('token=garbage&client_id=csc_x', ip);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toBe('temporarily_unavailable');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });
});
