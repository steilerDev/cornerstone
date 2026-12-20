import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { eq } from 'drizzle-orm';
import { oauthClients } from '../db/schema.js';
import * as oauthClientService from '../services/oauthClientService.js';
import { FORM_HEADERS, formBody, nextIp, startOAuthApp } from '../test-helpers/oauthFlow.js';
import type { OAuthTestApp } from '../test-helpers/oauthFlow.js';

const REDIRECT = 'https://agent.example.org/callback';

describe('POST /oauth/register', () => {
  let t: OAuthTestApp;
  beforeAll(async () => {
    t = await startOAuthApp();
  });
  afterAll(async () => {
    await t.close();
  });

  const register = (payload: unknown, remoteAddress: string = nextIp()) =>
    t.app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: payload as object,
      remoteAddress,
    });

  describe('a valid registration (AC 8)', () => {
    it('answers 201 with the RFC 7591 body and no-store', async () => {
      const res = await register({
        client_name: 'Synthetic Agent',
        redirect_uris: [REDIRECT, 'http://127.0.0.1/cb'],
      });
      expect(res.statusCode).toBe(201);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.json();
      expect(body.client_id).toMatch(/^csc_[0-9a-f]{32}$/);
      expect(body.client_id_issued_at).toBeGreaterThan(1_700_000_000);
      expect(body).toEqual({
        client_id: body.client_id,
        client_id_issued_at: body.client_id_issued_at,
        client_name: 'Synthetic Agent',
        redirect_uris: [REDIRECT, 'http://127.0.0.1/cb'],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        application_type: 'native',
      });
      // The stored row carries the same default, so the token endpoint honors refresh.
      const row = t.app.db
        .select()
        .from(oauthClients)
        .where(eq(oauthClients.id, body.client_id))
        .get();
      expect(JSON.parse(row!.grantTypes)).toEqual(['authorization_code', 'refresh_token']);
    });

    it('omits client_name when none is given and honors explicit metadata', async () => {
      const res = await register({
        redirect_uris: [REDIRECT],
        grant_types: ['refresh_token', 'authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        application_type: 'web',
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).not.toHaveProperty('client_name');
      expect(res.json().grant_types).toEqual(['authorization_code', 'refresh_token']);
      expect(res.json().application_type).toBe('web');
    });

    it('stores and echoes only the known fields (AC 11)', async () => {
      // Mutation caught: spreading the request body into the row or the response.
      const res = await register({
        redirect_uris: [REDIRECT],
        client_secret: 'should-not-be-stored',
        logo_uri: 'https://agent.example.org/logo.png',
        scope: 'admin',
        contacts: ['dev@example.com'],
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(Object.keys(body).sort()).toEqual(
        [
          'application_type',
          'client_id',
          'client_id_issued_at',
          'grant_types',
          'redirect_uris',
          'response_types',
          'token_endpoint_auth_method',
        ].sort(),
      );
      const row = t.app.db
        .select()
        .from(oauthClients)
        .where(eq(oauthClients.id, body.client_id))
        .get();
      expect(JSON.stringify(row)).not.toContain('should-not-be-stored');
      expect(JSON.stringify(row)).not.toContain('logo.png');
      expect(JSON.stringify(row)).not.toContain('dev@example.com');
    });

    it('cleans control and bidi characters out of the client name', async () => {
      const res = await register({
        client_name: '  Evil\u202EName\u0007  ',
        redirect_uris: [REDIRECT],
      });
      expect(res.json().client_name).toBe('EvilName');
    });
  });

  describe('invalid metadata (AC 9, C2)', () => {
    const cases: Array<[string, unknown, string]> = [
      ['a missing redirect_uris', { client_name: 'x' }, 'invalid_client_metadata'],
      ['a non-array redirect_uris', { redirect_uris: REDIRECT }, 'invalid_client_metadata'],
      ['an empty redirect_uris array', { redirect_uris: [] }, 'invalid_redirect_uri'],
      [
        '11 redirect uris',
        { redirect_uris: Array.from({ length: 11 }, (_, i) => `https://a${i}.example.org/cb`) },
        'invalid_redirect_uri',
      ],
      ['a relative redirect uri', { redirect_uris: ['/callback'] }, 'invalid_redirect_uri'],
      ['a non-string redirect uri', { redirect_uris: [42] }, 'invalid_redirect_uri'],
      [
        'a javascript: redirect uri',
        { redirect_uris: ['javascript:alert(1)'] },
        'invalid_redirect_uri',
      ],
      [
        'a plain http non-loopback redirect uri',
        { redirect_uris: ['http://agent.example.org/cb'] },
        'invalid_redirect_uri',
      ],
      [
        'a redirect uri with a fragment',
        { redirect_uris: [`${REDIRECT}#frag`] },
        'invalid_redirect_uri',
      ],
      [
        'a good uri next to a bad one',
        { redirect_uris: [REDIRECT, 'ftp://agent.example.org/cb'] },
        'invalid_redirect_uri',
      ],
      [
        'grant_types without authorization_code',
        { redirect_uris: [REDIRECT], grant_types: ['refresh_token'] },
        'invalid_client_metadata',
      ],
      [
        'an unsupported grant type',
        { redirect_uris: [REDIRECT], grant_types: ['authorization_code', 'password'] },
        'invalid_client_metadata',
      ],
      [
        'response_types other than code',
        { redirect_uris: [REDIRECT], response_types: ['token'] },
        'invalid_client_metadata',
      ],
      [
        'a confidential auth method',
        { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' },
        'invalid_client_metadata',
      ],
      [
        'an unknown application_type',
        { redirect_uris: [REDIRECT], application_type: 'desktop' },
        'invalid_client_metadata',
      ],
      ['a JSON array body', [REDIRECT], 'invalid_client_metadata'],
    ];

    for (const [name, payload, error] of cases) {
      it(`answers 400 ${error} for ${name}`, async () => {
        const res = await register(payload);
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe(error);
        expect(res.headers['cache-control']).toBe('no-store');
        // Fixed English text only: nothing from the request is echoed.
        expect(JSON.stringify(res.json())).not.toContain('example.org');
      });
    }

    it('answers 400 invalid_client_metadata for malformed JSON', async () => {
      const res = await t.app.inject({
        method: 'POST',
        url: '/oauth/register',
        headers: { 'content-type': 'application/json' },
        payload: '{"redirect_uris": [',
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'invalid_client_metadata' });
    });

    it('answers 400 invalid_client_metadata for a form-encoded body', async () => {
      const res = await t.app.inject({
        method: 'POST',
        url: '/oauth/register',
        headers: FORM_HEADERS,
        payload: formBody({ redirect_uris: REDIRECT }),
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_client_metadata');
    });

    it('answers 400 invalid_client_metadata for an unsupported media type', async () => {
      const res = await t.app.inject({
        method: 'POST',
        url: '/oauth/register',
        headers: { 'content-type': 'text/plain' },
        payload: 'hello',
        remoteAddress: nextIp(),
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_client_metadata');
    });

    it('answers 400 for a body above 64 KiB without registering a client', async () => {
      // Mutation caught: a missing or raised bodyLimit on the unauthenticated endpoint.
      const before = t.app.db.select().from(oauthClients).all().length;
      const res = await register({
        redirect_uris: [REDIRECT],
        client_name: 'x'.repeat(70_000),
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('invalid_client_metadata');
      expect(t.app.db.select().from(oauthClients).all().length).toBe(before);
    });
  });

  describe('rate limit (AC 12)', () => {
    it('allows 10 registrations per hour from one address and answers the 11th with 429', async () => {
      // Mutation caught: max 10 turned into 11, or no limit on the open endpoint.
      const ip = '203.0.113.77';
      for (let i = 0; i < 10; i++) {
        const ok = await register({ redirect_uris: [REDIRECT] }, ip);
        expect([i, ok.statusCode]).toEqual([i, 201]);
      }
      const blocked = await register({ redirect_uris: [REDIRECT] }, ip);
      expect(blocked.statusCode).toBe(429);
      expect(blocked.json()).toEqual({
        error: 'temporarily_unavailable',
        error_description: 'Too many requests',
      });
      const retryAfter = Number(blocked.headers['retry-after']);
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(3600);
      expect(blocked.headers['cache-control']).toBe('no-store');

      const other = await register({ redirect_uris: [REDIRECT] }, '203.0.113.78');
      expect(other.statusCode).toBe(201);
    });

    it('shares the limit across one IPv6 /64', async () => {
      // Mutation caught: keying on the full IPv6 address instead of the /64.
      for (let i = 0; i < 10; i++) {
        const ok = await register({ redirect_uris: [REDIRECT] }, `2001:db8:abcd:12::${i + 1}`);
        expect([i, ok.statusCode]).toEqual([i, 201]);
      }
      const blocked = await register({ redirect_uris: [REDIRECT] }, '2001:db8:abcd:12:ffff::9');
      expect(blocked.statusCode).toBe(429);
    });
  });
});

describe('POST /oauth/register pending client cap (AC 12)', () => {
  let t: OAuthTestApp;
  beforeAll(async () => {
    t = await startOAuthApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('answers 429 temporarily_unavailable with Retry-After 3600 at 50 pending clients', async () => {
    // Mutation caught: the cap counting all clients, or `>` instead of `>=` (a 51st client).
    for (let i = 0; i < 49; i++) {
      oauthClientService.registerClient(t.app.db, { redirect_uris: [REDIRECT] });
    }
    const fiftieth = await t.app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: { redirect_uris: [REDIRECT] },
      remoteAddress: nextIp(),
    });
    expect(fiftieth.statusCode).toBe(201);

    const blocked = await t.app.inject({
      method: 'POST',
      url: '/oauth/register',
      payload: { redirect_uris: [REDIRECT] },
      remoteAddress: nextIp(),
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toBe('temporarily_unavailable');
    expect(blocked.headers['retry-after']).toBe('3600');
    expect(t.app.db.select().from(oauthClients).all()).toHaveLength(50);
  });
});
