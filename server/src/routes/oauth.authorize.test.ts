import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { routePattern } from '@cornerstone/shared';
import { oauthAuthorizationRequests, oauthClients } from '../db/schema.js';
import * as oauthClientService from '../services/oauthClientService.js';
import { OAUTH_TEST_ISSUER, nextIp, pkcePair, startOAuthApp } from '../test-helpers/oauthFlow.js';
import type { OAuthTestApp } from '../test-helpers/oauthFlow.js';

const CALLBACK = 'https://agent.example.org/callback';
const LOOPBACK = 'http://127.0.0.1/callback';
const CANONICAL_RESOURCE = `${OAUTH_TEST_ISSUER}/mcp`;

describe('GET /oauth/authorize', () => {
  let t: OAuthTestApp;
  const challenge = pkcePair().challenge;

  beforeAll(async () => {
    t = await startOAuthApp();
  });
  afterAll(async () => {
    await t.close();
  });

  const newClient = (redirectUris: string[] = [CALLBACK]) =>
    oauthClientService.registerClient(t.app.db, { redirect_uris: redirectUris }).client_id;

  /** GET /oauth/authorize with a valid base query; `overrides` replace, `undefined` removes. */
  async function authorize(
    clientId: string,
    overrides: Record<string, string | string[] | undefined> = {},
    remoteAddress: string = nextIp(),
  ) {
    const query: Record<string, string | string[] | undefined> = {
      client_id: clientId,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      redirect_uri: CALLBACK,
      ...overrides,
    };
    const defined = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined));
    const res = await t.app.inject({
      method: 'GET',
      url: '/oauth/authorize',
      query: defined as Record<string, string | string[]>,
      remoteAddress,
    });
    const location = res.headers.location as string;
    return { res, location, url: new URL(location, OAUTH_TEST_ISSUER) };
  }

  const requestRow = (id: string) =>
    t.app.db
      .select()
      .from(oauthAuthorizationRequests)
      .where(eq(oauthAuthorizationRequests.id, id))
      .get();

  describe('errors shown on the consent page, never redirected to the client (AC 13, 14)', () => {
    it('sends an unknown client_id to /connect?error=invalid_client', async () => {
      const { res, url } = await authorize(`csc_${'0'.repeat(32)}`);
      expect(res.statusCode).toBe(302);
      expect(url.pathname).toBe(routePattern('oauthConsent'));
      expect(url.search).toBe('?error=invalid_client');
      expect(res.headers.location).toBe(`${routePattern('oauthConsent')}?error=invalid_client`);
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('treats a malformed, missing or duplicated client_id as invalid_client', async () => {
      const real = newClient();
      for (const clientId of ['not-a-client', undefined, [real, real]]) {
        const { res, url } = await authorize(clientId as string, { client_id: clientId });
        expect([clientId, res.statusCode, url.search]).toEqual([
          clientId,
          302,
          '?error=invalid_client',
        ]);
      }
    });

    it('rejects a redirect_uri that is not registered and does not redirect to it', async () => {
      // Mutation caught: redirecting an error to an unregistered URI (open redirect).
      const clientId = newClient();
      const { res, url } = await authorize(clientId, {
        redirect_uri: 'https://attacker.example.net/steal',
        state: 'abc',
      });
      expect(res.statusCode).toBe(302);
      expect(url.pathname).toBe(routePattern('oauthConsent'));
      expect(url.search).toBe('?error=invalid_redirect_uri');
      expect(res.headers.location).not.toContain('attacker');
    });

    it('rejects a redirect_uri that differs from the registered one by a query or a path', async () => {
      const clientId = newClient();
      for (const uri of [`${CALLBACK}?x=1`, `${CALLBACK}/`, 'https://agent.example.org/other']) {
        const { url } = await authorize(clientId, { redirect_uri: uri });
        expect([uri, url.search]).toEqual([uri, '?error=invalid_redirect_uri']);
      }
    });

    it('rejects a duplicated redirect_uri parameter', async () => {
      const clientId = newClient();
      const { url } = await authorize(clientId, { redirect_uri: [CALLBACK, CALLBACK] });
      expect(url.search).toBe('?error=invalid_redirect_uri');
    });

    it('rejects an omitted redirect_uri when two are registered', async () => {
      const clientId = newClient([CALLBACK, 'https://agent.example.org/second']);
      const { url } = await authorize(clientId, { redirect_uri: undefined });
      expect(url.search).toBe('?error=invalid_redirect_uri');
    });

    it('accepts an omitted redirect_uri when exactly one is registered and stores redirect_uri_given=false', async () => {
      const clientId = newClient();
      const { res, url } = await authorize(clientId, { redirect_uri: undefined });
      expect(res.statusCode).toBe(302);
      expect(url.pathname).toBe(routePattern('oauthConsent'));
      const row = requestRow(url.searchParams.get('request') as string);
      expect(row?.redirectUri).toBe(CALLBACK);
      expect(row?.redirectUriGiven).toBe(false);
    });

    it('ignores the port of a loopback redirect_uri and keeps the requested port (AC 14)', async () => {
      const clientId = newClient([LOOPBACK]);
      const { url } = await authorize(clientId, {
        redirect_uri: 'http://127.0.0.1:53682/callback',
      });
      const row = requestRow(url.searchParams.get('request') as string);
      expect(row?.redirectUri).toBe('http://127.0.0.1:53682/callback');
      expect(row?.redirectUriGiven).toBe(true);
    });

    it('does not ignore the loopback host, scheme or path, nor the port of a non-loopback uri', async () => {
      // Mutation caught: port-ignore applied to every kind, or to a different loopback host.
      const loopback = newClient([LOOPBACK]);
      for (const uri of [
        'http://localhost:5000/callback',
        'http://127.0.0.1:5000/other',
        'http://[::1]:5000/callback',
      ]) {
        const { url } = await authorize(loopback, { redirect_uri: uri });
        expect([uri, url.search]).toEqual([uri, '?error=invalid_redirect_uri']);
      }
      const web = newClient([CALLBACK]);
      const { url } = await authorize(web, {
        redirect_uri: 'https://agent.example.org:8443/callback',
      });
      expect(url.search).toBe('?error=invalid_redirect_uri');
    });
  });

  describe('a stored redirect URI that did not come through registration', () => {
    function insertClientRow(redirectUri: string): string {
      const id = `csc_${randomBytes(16).toString('hex')}`;
      t.app.db
        .insert(oauthClients)
        .values({
          id,
          clientName: null,
          redirectUris: JSON.stringify([redirectUri]),
          grantTypes: JSON.stringify(['authorization_code']),
          applicationType: 'native',
          createdAt: new Date().toISOString(),
          lastUsedAt: null,
        })
        .run();
      return id;
    }

    for (const stored of ['javascript:alert(1)', 'http://evil.example.com/cb']) {
      it(`answers invalid_redirect_uri on the consent page for a lone stored ${stored} and creates no request`, async () => {
        // Mutation caught: using the single stored URI unclassified when redirect_uri is absent.
        const clientId = insertClientRow(stored);
        const before = t.app.db.select().from(oauthAuthorizationRequests).all().length;
        const { res, url } = await authorize(clientId, { redirect_uri: undefined, state: 's' });
        expect(res.statusCode).toBe(302);
        expect(url.pathname).toBe(routePattern('oauthConsent'));
        expect(url.search).toBe('?error=invalid_redirect_uri');
        expect(res.headers['cache-control']).toBe('no-store');
        expect(t.app.db.select().from(oauthAuthorizationRequests).all().length).toBe(before);
      });
    }

    it('still creates the request for one valid registered URI without the parameter', async () => {
      const { res, url } = await authorize(newClient(), { redirect_uri: undefined });
      expect(res.statusCode).toBe(302);
      expect(url.searchParams.get('request')).toMatch(/^csq_[0-9a-f]{64}$/);
    });
  });

  describe('errors redirected to the client (AC 15)', () => {
    const expectClientError = (
      p: Awaited<ReturnType<typeof authorize>>,
      error: string,
      state: string | null,
    ) => {
      expect(p.res.statusCode).toBe(302);
      expect(`${p.url.origin}${p.url.pathname}`).toBe(CALLBACK);
      expect(p.url.searchParams.get('error')).toBe(error);
      expect(p.url.searchParams.get('state')).toBe(state);
      expect(p.url.searchParams.get('iss')).toBe(OAUTH_TEST_ISSUER);
      expect(p.url.searchParams.get('code')).toBeNull();
      expect(p.res.headers['cache-control']).toBe('no-store');
    };

    it('answers invalid_request for a missing response_type', async () => {
      const p = await authorize(newClient(), { response_type: undefined, state: 'st-1' });
      expectClientError(p, 'invalid_request', 'st-1');
    });

    it('answers unsupported_response_type for response_type=token', async () => {
      const p = await authorize(newClient(), { response_type: 'token', state: 'st-2' });
      expectClientError(p, 'unsupported_response_type', 'st-2');
    });

    it('answers invalid_request for a missing code_challenge', async () => {
      const p = await authorize(newClient(), { code_challenge: undefined, state: 'st-3' });
      expectClientError(p, 'invalid_request', 'st-3');
    });

    it('answers invalid_request for a code_challenge of the wrong shape', async () => {
      const clientId = newClient();
      for (const bad of [
        'a'.repeat(42),
        'a'.repeat(44),
        `${'a'.repeat(42)}=`,
        `${'a'.repeat(42)}+`,
      ]) {
        const p = await authorize(clientId, { code_challenge: bad, state: 's' });
        expectClientError(p, 'invalid_request', 's');
      }
    });

    it('answers invalid_request for a missing, plain or lowercase code_challenge_method', async () => {
      // Mutation caught: accepting `plain` (a challenge that is the verifier).
      const clientId = newClient();
      for (const method of [undefined, 'plain', 's256', 'S512']) {
        const p = await authorize(clientId, { code_challenge_method: method, state: 's' });
        expectClientError(p, 'invalid_request', 's');
      }
    });

    it('answers invalid_scope for an unknown scope value', async () => {
      const p = await authorize(newClient(), { scope: 'project bogus', state: 'st-4' });
      expectClientError(p, 'invalid_scope', 'st-4');
    });

    it('answers invalid_target for a resource other than this server', async () => {
      const clientId = newClient();
      for (const resource of [
        'https://other.example.org/mcp',
        `${OAUTH_TEST_ISSUER}/other`,
        `${CANONICAL_RESOURCE}?x=1`,
        `${CANONICAL_RESOURCE}#frag`,
        'not a url',
      ]) {
        const p = await authorize(clientId, { resource, state: 'st-5' });
        expect([resource, p.url.searchParams.get('error')]).toEqual([resource, 'invalid_target']);
        expectClientError(p, 'invalid_target', 'st-5');
      }
    });

    it('answers invalid_request for a duplicated parameter and drops the duplicated state', async () => {
      // Mutation caught: a second state value being echoed or the duplicate being ignored.
      const clientId = newClient();
      const dupScope = await authorize(clientId, { scope: ['project', 'admin'], state: 'st-6' });
      expectClientError(dupScope, 'invalid_request', 'st-6');
      const dupState = await authorize(clientId, { state: ['one', 'two'] });
      expectClientError(dupState, 'invalid_request', null);
    });

    it('keeps the registered query of the redirect URI and encodes state', async () => {
      const registered = 'https://agent.example.org/callback?tenant=a';
      const clientId = newClient([registered]);
      const p = await authorize(clientId, {
        redirect_uri: registered,
        response_type: 'token',
        state: 'a b&c=d',
      });
      expect(p.url.searchParams.get('tenant')).toBe('a');
      expect(p.url.searchParams.get('error')).toBe('unsupported_response_type');
      expect(p.url.searchParams.get('state')).toBe('a b&c=d');
      expect(p.location).toContain('?tenant=a&');
    });

    it('does not create an authorization request for an invalid one', async () => {
      const before = t.app.db.select().from(oauthAuthorizationRequests).all().length;
      await authorize(newClient(), { code_challenge_method: 'plain' });
      expect(t.app.db.select().from(oauthAuthorizationRequests).all().length).toBe(before);
    });
  });

  describe('a valid request (AC 16, 17)', () => {
    it('stores the request and sends the browser to /connect?request=', async () => {
      const clientId = newClient();
      const { res, url } = await authorize(clientId, { state: 'xyz', scope: 'project' });
      expect(res.statusCode).toBe(302);
      expect(url.pathname).toBe(routePattern('oauthConsent'));
      expect([...url.searchParams.keys()]).toEqual(['request']);
      const id = url.searchParams.get('request') as string;
      expect(id).toMatch(/^csq_[0-9a-f]{64}$/);
      // The whole Location value is the consent path plus the request id, nothing else.
      expect(res.headers.location).toBe(`${routePattern('oauthConsent')}?request=${id}`);
      expect(res.headers['cache-control']).toBe('no-store');

      const row = requestRow(id);
      expect(row).toMatchObject({
        clientId,
        userId: null,
        redirectUri: CALLBACK,
        redirectUriGiven: true,
        scope: 'project',
        state: 'xyz',
        codeChallenge: challenge,
        resource: CANONICAL_RESOURCE,
      });
      const ttl = Date.parse(row!.expiresAt) - Date.parse(row!.createdAt);
      expect(ttl).toBe(15 * 60 * 1000);
    });

    it('defaults scope to project and resource to the canonical resource', async () => {
      const { url } = await authorize(newClient(), { scope: undefined, resource: undefined });
      const row = requestRow(url.searchParams.get('request') as string);
      expect(row?.scope).toBe('project');
      expect(row?.resource).toBe(CANONICAL_RESOURCE);
      expect(row?.state).toBeNull();
    });

    it('always includes project, and keeps admin when asked', async () => {
      const clientId = newClient();
      const adminOnly = await authorize(clientId, { scope: 'admin' });
      expect(requestRow(adminOnly.url.searchParams.get('request') as string)?.scope).toBe(
        'project admin',
      );
      const both = await authorize(clientId, { scope: 'admin  project' });
      expect(requestRow(both.url.searchParams.get('request') as string)?.scope).toBe(
        'project admin',
      );
    });

    it('accepts the resource with a trailing slash or another host case', async () => {
      const clientId = newClient();
      for (const resource of [
        CANONICAL_RESOURCE,
        `${CANONICAL_RESOURCE}/`,
        'https://CORNERSTONE.example.com/mcp',
      ]) {
        const { url } = await authorize(clientId, { resource });
        expect([resource, url.pathname]).toEqual([resource, routePattern('oauthConsent')]);
        expect(url.searchParams.get('request')).toMatch(/^csq_/);
      }
    });

    it('ignores unknown parameters such as prompt and nonce', async () => {
      const { url } = await authorize(newClient(), { prompt: 'consent', nonce: 'n-1' });
      expect(url.pathname).toBe(routePattern('oauthConsent'));
      expect(url.searchParams.get('request')).toMatch(/^csq_/);
    });
  });

  describe('rate limit (AC 38)', () => {
    it('allows 30 requests per minute per address and answers the 31st with 429 JSON', async () => {
      // Mutation caught: max 30 turned into 31, or a missing limit on the endpoint.
      const clientId = newClient();
      const ip = '203.0.113.91';
      for (let i = 0; i < 30; i++) {
        const { res } = await authorize(clientId, {}, ip);
        expect([i, res.statusCode]).toEqual([i, 302]);
      }
      const res = await t.app.inject({
        method: 'GET',
        url: '/oauth/authorize',
        query: { client_id: clientId },
        remoteAddress: ip,
      });
      expect(res.statusCode).toBe(429);
      expect(res.json()).toEqual({
        error: 'temporarily_unavailable',
        error_description: 'Too many requests',
      });
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(60);
    });
  });
});
