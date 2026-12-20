import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import {
  OAUTH_TEST_ISSUER,
  createUserWithSession,
  formBody,
  FORM_HEADERS,
  startOAuthApp,
} from '../test-helpers/oauthFlow.js';
import type { OAuthTestApp } from '../test-helpers/oauthFlow.js';

const ENDPOINTS: Array<{ method: 'GET' | 'POST'; url: string }> = [
  { method: 'GET', url: '/.well-known/oauth-authorization-server' },
  { method: 'GET', url: '/.well-known/oauth-protected-resource' },
  { method: 'GET', url: '/.well-known/oauth-protected-resource/mcp' },
  { method: 'POST', url: '/oauth/register' },
  { method: 'GET', url: '/oauth/authorize' },
  { method: 'POST', url: '/oauth/token' },
  { method: 'POST', url: '/oauth/revoke' },
];

describe('OAuth routes: enablement and metadata', () => {
  describe('while MCP is inactive (AC 1)', () => {
    const variants: Array<{ name: string; env: Record<string, string | undefined> }> = [
      { name: 'MCP_ENABLED=false', env: { MCP_ENABLED: 'false' } },
      { name: 'no EXTERNAL_URL', env: { EXTERNAL_URL: undefined } },
      {
        name: 'EXTERNAL_URL with a path',
        env: { EXTERNAL_URL: `${OAUTH_TEST_ISSUER}/cornerstone` },
      },
      {
        name: 'http EXTERNAL_URL with secure cookies',
        env: { EXTERNAL_URL: 'http://cornerstone.example.com', SECURE_COOKIES: 'true' },
      },
    ];

    for (const variant of variants) {
      it(`answers 404 NOT_FOUND on every metadata and /oauth route with ${variant.name}, while the grants list still works`, async () => {
        const t = await startOAuthApp(variant.env);
        try {
          for (const { method, url } of ENDPOINTS) {
            // Mutation caught: an inactive MCP serving metadata or accepting registrations,
            // or the SPA fallback answering 200 for these extension-less paths.
            const res = await t.app.inject({
              method,
              url,
              ...(method === 'POST'
                ? { headers: FORM_HEADERS, payload: formBody({ grant_type: 'refresh_token' }) }
                : {}),
            });
            expect([method, url, res.statusCode]).toEqual([method, url, 404]);
            expect(res.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found' } });
            expect(res.headers['cache-control']).toBe('no-store');
          }

          const user = await createUserWithSession(t.app, 'member@example.com');
          const grants = await t.app.inject({
            method: 'GET',
            url: '/api/users/me/oauth-grants',
            headers: { cookie: user.cookie },
          });
          expect(grants.statusCode).toBe(200);
          expect(grants.json()).toEqual({ grants: [], limit: 20, mcpUrl: null });
        } finally {
          await t.close();
        }
      });
    }
  });

  describe('while MCP is active', () => {
    let t: OAuthTestApp;
    beforeAll(async () => {
      t = await startOAuthApp();
    });
    afterAll(async () => {
      await t.close();
    });

    it('serves the authorization server metadata built from EXTERNAL_URL (AC 5)', async () => {
      const res = await t.app.inject({
        method: 'GET',
        url: '/.well-known/oauth-authorization-server',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        issuer: OAUTH_TEST_ISSUER,
        authorization_endpoint: `${OAUTH_TEST_ISSUER}/oauth/authorize`,
        token_endpoint: `${OAUTH_TEST_ISSUER}/oauth/token`,
        registration_endpoint: `${OAUTH_TEST_ISSUER}/oauth/register`,
        revocation_endpoint: `${OAUTH_TEST_ISSUER}/oauth/revoke`,
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        revocation_endpoint_auth_methods_supported: ['none'],
        scopes_supported: ['project', 'admin'],
        authorization_response_iss_parameter_supported: true,
      });
    });

    it('does not derive the issuer from the Host or forwarded headers (AC 4)', async () => {
      // Mutation caught: building the issuer from request.hostname / X-Forwarded-Host.
      const res = await t.app.inject({
        method: 'GET',
        url: '/.well-known/oauth-authorization-server',
        headers: { host: 'evil.example.net', 'x-forwarded-host': 'evil.example.net' },
      });
      expect(res.json().issuer).toBe(OAUTH_TEST_ISSUER);
      expect(res.json().token_endpoint).toBe(`${OAUTH_TEST_ISSUER}/oauth/token`);
    });

    for (const url of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
    ]) {
      it(`serves the protected resource metadata at ${url} (AC 6)`, async () => {
        const res = await t.app.inject({ method: 'GET', url });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
          resource: `${OAUTH_TEST_ISSUER}/mcp`,
          authorization_servers: [OAUTH_TEST_ISSUER],
          scopes_supported: ['project', 'admin'],
          bearer_methods_supported: ['header'],
          resource_name: 'Cornerstone',
        });
      });
    }

    it('sends CORS and cache headers on the 3 metadata documents only (AC 5, 7)', async () => {
      for (const url of [
        '/.well-known/oauth-authorization-server',
        '/.well-known/oauth-protected-resource',
        '/.well-known/oauth-protected-resource/mcp',
      ]) {
        const res = await t.app.inject({
          method: 'GET',
          url,
          headers: { origin: 'https://agent.example.org' },
        });
        expect([url, res.headers['access-control-allow-origin']]).toEqual([url, '*']);
        expect(res.headers['cache-control']).toBe('max-age=3600');
      }
    });

    it('sends no CORS header on the 4 /oauth endpoints, errors included (AC 7)', async () => {
      // Mutation caught: a global CORS allowance reaching the token endpoint.
      const calls = [
        t.app.inject({
          method: 'POST',
          url: '/oauth/register',
          headers: { origin: 'https://agent.example.org' },
          payload: { redirect_uris: ['https://app.example.org/cb'] },
        }),
        t.app.inject({
          method: 'GET',
          url: '/oauth/authorize',
          headers: { origin: 'https://agent.example.org' },
        }),
        t.app.inject({
          method: 'POST',
          url: '/oauth/token',
          headers: { ...FORM_HEADERS, origin: 'https://agent.example.org' },
          payload: formBody({ grant_type: 'refresh_token' }),
        }),
        t.app.inject({
          method: 'POST',
          url: '/oauth/revoke',
          headers: { ...FORM_HEADERS, origin: 'https://agent.example.org' },
          payload: formBody({ token: 'x' }),
        }),
      ];
      for (const res of await Promise.all(calls)) {
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
      }
    });

    it('answers a metadata POST with 404, not a metadata document', async () => {
      const res = await t.app.inject({
        method: 'POST',
        url: '/.well-known/oauth-authorization-server',
      });
      expect(res.statusCode).toBe(404);
    });
  });

  it('uses http in the issuer and resource when EXTERNAL_URL is http and SECURE_COOKIES=false', async () => {
    const t = await startOAuthApp({ EXTERNAL_URL: 'http://cornerstone.example.com' });
    try {
      const res = await t.app.inject({
        method: 'GET',
        url: '/.well-known/oauth-protected-resource',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().resource).toBe('http://cornerstone.example.com/mcp');
      expect(res.json().authorization_servers).toEqual(['http://cornerstone.example.com']);
    } finally {
      await t.close();
    }
  });

  it('answers 500 server_error without details when an endpoint fails unexpectedly', async () => {
    // Mutation caught: leaking the internal error text or stack in the protocol error body.
    const t = await startOAuthApp();
    try {
      t.app.db.$client.exec('DROP TABLE oauth_clients');
      const res = await t.app.inject({
        method: 'POST',
        url: '/oauth/register',
        payload: { redirect_uris: ['https://agent.example.org/cb'] },
      });
      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: 'server_error' });
      expect(res.headers['cache-control']).toBe('no-store');
    } finally {
      await t.close();
    }
  });
});
