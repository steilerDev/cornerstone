/**
 * Full-app tests of POST /mcp (#2424, ADR-043 §10): enablement, the order of the checks, the
 * challenge strings, token handling, rate limits, both protocol eras and the headers of every
 * response. Synthetic data only.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import type { FastifyInstance } from 'fastify';
import * as apiTokenService from '../services/apiTokenService.js';
import * as userService from '../services/userService.js';
import {
  createUserWithSession,
  FORM_HEADERS,
  MCP_LEGACY_VERSION,
  formBody,
  mcpPost,
  modernRequest,
  nextIp,
  OAUTH_TEST_ISSUER,
  seedAccessToken,
  startOAuthApp,
} from '../test-helpers/oauthFlow.js';
import type { OAuthTestApp } from '../test-helpers/oauthFlow.js';

const METADATA = `${OAUTH_TEST_ISSUER}/.well-known/oauth-protected-resource/mcp`;
const PLAIN_CHALLENGE = `Bearer resource_metadata="${METADATA}", scope="project"`;
const INVALID_CHALLENGE = `Bearer error="invalid_token", resource_metadata="${METADATA}", scope="project"`;
const PING = { jsonrpc: '2.0', id: 1, method: 'ping' };
const NOT_A_TOKEN = `csat_${'0'.repeat(64)}`;

/** Every response of the file: the sweep at the end checks the headers of all of them. */
const seen: Array<{ label: string; headers: Record<string, unknown> }> = [];
const track = <T extends { headers: Record<string, unknown> }>(label: string, res: T): T => {
  seen.push({ label, headers: res.headers });
  return res;
};

describe('POST /mcp, MCP active', () => {
  let t: OAuthTestApp;
  let app: FastifyInstance;
  let admin: { id: string; cookie: string };
  let member: { id: string; cookie: string };
  let token: string;

  const post = async (opts: Parameters<typeof mcpPost>[1], label = 'post') =>
    track(label, await mcpPost(app, opts));

  beforeAll(async () => {
    t = await startOAuthApp();
    app = t.app;
    admin = await createUserWithSession(app, 'ep-admin@example.com', 'admin');
    member = await createUserWithSession(app, 'ep-member@example.com', 'member');
    token = seedAccessToken(app, member.id, { scope: 'project' }).secret;
  });

  afterAll(async () => {
    await t.close();
  });

  describe('authentication challenge', () => {
    it('answers a request without a token with the plain challenge and no-store', async () => {
      const res = await post({ body: PING });
      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toBe(PLAIN_CHALLENGE);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(JSON.parse(res.body).error.code).toBe('UNAUTHORIZED');
    });

    it('does not take another scheme as a sent token', async () => {
      const res = await post({ body: PING, headers: { authorization: 'Basic dXNlcjpwYXNz' } });
      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toBe(PLAIN_CHALLENGE);
    });

    it.each([
      ['a personal cst_ token shaped value', `cst_${'ab'.repeat(32)}`],
      ['an unknown csat_ token', NOT_A_TOKEN],
      ['a value that is no token at all', 'plain-text'],
    ])('refuses %s with the invalid_token challenge', async (_name, value) => {
      const res = await post({ token: value, body: PING });
      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toBe(INVALID_CHALLENGE);
    });

    it('refuses a real personal API token (cst_) even though it is valid for /api', async () => {
      const personal = apiTokenService.createToken(app.db, member.id, {
        name: 'Personal token',
        expiresInDays: null,
      });
      const { secret } = personal;
      expect(secret.startsWith('cst_')).toBe(true);
      const api = await app.inject({
        method: 'GET',
        url: '/api/users/me',
        remoteAddress: nextIp(),
        headers: { authorization: `Bearer ${secret}` },
      });
      expect(api.statusCode).toBe(200);
      const res = await post({ token: secret, body: PING });
      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toBe(INVALID_CHALLENGE);
    });

    it('refuses an expired token and a token of a grant that was never activated', async () => {
      const expired = seedAccessToken(app, member.id, {
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      });
      const inactive = seedAccessToken(app, member.id, { activated: false });
      for (const seeded of [expired, inactive]) {
        const res = await post({ token: seeded.secret, body: PING });
        expect(res.statusCode).toBe(401);
        expect(res.headers['www-authenticate']).toBe(INVALID_CHALLENGE);
      }
    });

    it('ignores a valid session cookie: the endpoint takes Bearer tokens only', async () => {
      const res = await post({ body: PING, headers: { cookie: member.cookie } });
      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toBe(PLAIN_CHALLENGE);
    });

    it('accepts a valid token and answers ping', async () => {
      const res = await post({ token, body: PING });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
    });
  });

  describe('admin step-up and bookkeeping', () => {
    it('answers an admin-scope tool call of an admin grant without the scope with 403 and the challenge', async () => {
      const adminToken = seedAccessToken(app, admin.id, { scope: 'project' }).secret;
      const res = await post({
        token: adminToken,
        body: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'post_users', arguments: {} },
        },
      });
      expect(res.statusCode).toBe(403);
      expect(JSON.parse(res.body).error.code).toBe('OAUTH_INSUFFICIENT_SCOPE');
      expect(res.headers['www-authenticate']).toBe(
        `Bearer error="insufficient_scope", scope="project admin", resource_metadata="${METADATA}"`,
      );
    });

    it('still serves the call when recording the token use fails', async () => {
      const user = await createUserWithSession(app, 'ep-touch@example.com', 'member');
      const seeded = seedAccessToken(app, user.id);
      const raw = (app.db as unknown as { $client: { exec(sql: string): void } }).$client;
      raw.exec(
        "CREATE TRIGGER ep_touch_fail BEFORE UPDATE ON oauth_grants BEGIN SELECT RAISE(ABORT, 'forced failure'); END",
      );
      try {
        const res = await post({ token: seeded.secret, body: PING });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual({ jsonrpc: '2.0', id: 1, result: {} });
      } finally {
        raw.exec('DROP TRIGGER ep_touch_fail');
      }
    });
  });

  describe('token lifecycle (every POST validates again)', () => {
    it('refuses the next call once the user is deactivated', async () => {
      const user = await createUserWithSession(app, 'ep-deactivated@example.com', 'member');
      const seeded = seedAccessToken(app, user.id);
      expect((await post({ token: seeded.secret, body: PING })).statusCode).toBe(200);
      userService.deactivateUser(app.db, user.id);
      const res = await post({ token: seeded.secret, body: PING });
      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toBe(INVALID_CHALLENGE);
    });

    it('refuses the next call once the grant is revoked by the user (Connected apps)', async () => {
      const user = await createUserWithSession(app, 'ep-revoked@example.com', 'member');
      const seeded = seedAccessToken(app, user.id);
      expect((await post({ token: seeded.secret, body: PING })).statusCode).toBe(200);
      const revoke = await app.inject({
        method: 'DELETE',
        url: `/api/users/me/oauth-grants/${seeded.grantId}`,
        remoteAddress: nextIp(),
        headers: { cookie: user.cookie },
      });
      expect(revoke.statusCode).toBeLessThan(300);
      expect((await post({ token: seeded.secret, body: PING })).statusCode).toBe(401);
    });

    it('refuses the next call once the access token is revoked with RFC 7009', async () => {
      const user = await createUserWithSession(app, 'ep-rfc7009@example.com', 'member');
      const seeded = seedAccessToken(app, user.id);
      expect((await post({ token: seeded.secret, body: PING })).statusCode).toBe(200);
      const revoke = await app.inject({
        method: 'POST',
        url: '/oauth/revoke',
        remoteAddress: nextIp(),
        headers: FORM_HEADERS,
        payload: formBody({ token: seeded.secret, client_id: seeded.clientId }),
      });
      expect(revoke.statusCode).toBe(200);
      expect((await post({ token: seeded.secret, body: PING })).statusCode).toBe(401);
    });
  });

  describe('order of the checks', () => {
    it('refuses a foreign Origin with 403 before authentication, even without a token', async () => {
      const res = await post({ body: PING, headers: { origin: 'https://evil.example' } });
      expect(res.statusCode).toBe(403);
      expect(JSON.parse(res.body).error.code).toBe('FORBIDDEN');
      expect(res.headers['www-authenticate']).toBeUndefined();
    });

    it.each([
      ['the literal null origin', 'null'],
      ['the issuer with a trailing slash', `${OAUTH_TEST_ISSUER}/`],
      ['the issuer on another port', `${OAUTH_TEST_ISSUER}:8443`],
      ['the issuer over http', 'http://cornerstone.example.com'],
      ['the issuer in another case', 'https://Cornerstone.example.com'],
      ['a lookalike suffix', `${OAUTH_TEST_ISSUER}.evil.example`],
    ])('refuses %s as the Origin', async (_name, origin) => {
      const res = await post({ token, body: PING, headers: { origin } });
      expect(res.statusCode).toBe(403);
    });

    it('lets the exact issuer Origin through', async () => {
      const res = await post({ token, body: PING, headers: { origin: OAUTH_TEST_ISSUER } });
      expect(res.statusCode).toBe(200);
    });

    it('answers the wrong method with 405 before authentication', async () => {
      const res = await track(
        'get',
        await app.inject({ method: 'GET', url: '/mcp', remoteAddress: nextIp() }),
      );
      expect(res.statusCode).toBe(405);
    });

    it('does not parse the body of a request without a token: oversized, malformed and wrong type all answer 401', async () => {
      const oversized = await post({ body: `"${'a'.repeat(1_048_576)}"` });
      expect(oversized.statusCode).toBe(401);
      const malformed = await post({ body: '{"jsonrpc":' });
      expect(malformed.statusCode).toBe(401);
      const wrongType = await post({ body: 'text', headers: { 'content-type': 'text/plain' } });
      expect(wrongType.statusCode).toBe(401);
      const sentButInvalid = await post({ token: NOT_A_TOKEN, body: '{"jsonrpc":' });
      expect(sentButInvalid.statusCode).toBe(401);
    });

    it('answers 415 for a non-JSON content type or none, once the token is valid', async () => {
      const text = await post({ token, body: 'hello', headers: { 'content-type': 'text/plain' } });
      expect(text.statusCode).toBe(415);
      expect(JSON.parse(text.body).error.code).toBe('VALIDATION_ERROR');
      const none = await app.inject({
        method: 'POST',
        url: '/mcp',
        remoteAddress: nextIp(),
        headers: { authorization: `Bearer ${token}` },
        payload: '{}',
      });
      expect(track('no-content-type', none).statusCode).toBe(415);
    });

    it('accepts a JSON content type with a charset and different case', async () => {
      const res = await post({
        token,
        body: PING,
        headers: { 'content-type': 'Application/JSON; charset=utf-8' },
      });
      expect(res.statusCode).toBe(200);
    });

    it('answers malformed JSON with 400 and an oversized body with 413, once the token is valid', async () => {
      const malformed = await post({ token, body: '{"jsonrpc":' });
      expect(malformed.statusCode).toBe(400);
      const oversized = await post({ token, body: `"${'a'.repeat(1_048_576)}"` });
      expect(oversized.statusCode).toBe(413);
      const justUnder = await post({
        token,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          params: { _meta: { padding: 'a'.repeat(1_000_000) } },
        }),
      });
      expect(justUnder.statusCode).toBe(200);
    });
  });

  describe('methods other than POST', () => {
    it.each(['GET', 'DELETE', 'PUT', 'PATCH', 'OPTIONS', 'HEAD'] as const)(
      'answers %s with 405 and Allow: POST',
      async (method) => {
        const res = track(
          method,
          await app.inject({
            method,
            url: '/mcp',
            remoteAddress: nextIp(),
            headers: { authorization: `Bearer ${token}` },
          }),
        );
        expect(res.statusCode).toBe(405);
        expect(res.headers.allow).toBe('POST');
        expect(res.headers['cache-control']).toBe('no-store');
        if (method !== 'HEAD') expect(JSON.parse(res.body).error.code).toBe('VALIDATION_ERROR');
      },
    );

    it.each(['PROPFIND', 'QUERY'])(
      'answers %s with a body with 405 before the body or its type is judged',
      async (method) => {
        const res = track(
          method,
          await app.inject({
            method: method as 'GET',
            url: '/mcp',
            remoteAddress: nextIp(),
            headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
            payload: 'not json',
          }),
        );
        expect(res.statusCode).toBe(405);
        expect(res.headers.allow).toBe('POST');
      },
    );

    it('answers a browser preflight with 405 and no CORS headers', async () => {
      const res = track(
        'preflight',
        await app.inject({
          method: 'OPTIONS',
          url: '/mcp',
          remoteAddress: nextIp(),
          headers: {
            origin: OAUTH_TEST_ISSUER,
            'access-control-request-method': 'POST',
          },
        }),
      );
      expect(res.statusCode).toBe(405);
      expect(Object.keys(res.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
    });
  });

  describe('paths below /mcp', () => {
    it.each(['/mcp/', '/mcp/x'])('answers POST %s with the JSON 404, never HTML', async (url) => {
      const res = await app.inject({
        method: 'POST',
        url,
        remoteAddress: nextIp(),
        payload: '{}',
      });
      expect(res.statusCode).toBe(404);
      expect(res.headers['content-type']).toContain('application/json');
      expect(JSON.parse(res.body).error.code).toBe('ROUTE_NOT_FOUND');
    });

    it('still answers POST /mcp?x=1 as the real route (401 without a token)', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/mcp?x=1',
        remoteAddress: nextIp(),
        payload: '{}',
      });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('rate limits', () => {
    it('lets 300 requests per minute from one address pass the route limit and refuses the 301st before authentication', async () => {
      const address = nextIp();
      let last = await post({ body: PING, remoteAddress: address });
      expect(last.headers['x-ratelimit-limit']).toBe('300');
      for (let i = 1; i < 300; i += 1) last = await post({ body: PING, remoteAddress: address });
      expect(last.statusCode).toBe(401);
      expect(last.headers['x-ratelimit-remaining']).toBe('0');

      const blocked = await post({ token, body: PING, remoteAddress: address });
      expect(blocked.statusCode).toBe(429);
      expect(JSON.parse(blocked.body).error.code).toBe('RATE_LIMIT_EXCEEDED');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect(blocked.headers['www-authenticate']).toBeUndefined();

      const other = await post({ token, body: PING });
      expect(other.statusCode).toBe(200);
    }, 30_000);

    it('counts a batch of many messages as one request', async () => {
      const address = nextIp();
      const batch = Array.from({ length: 20 }, (_, i) => ({
        jsonrpc: '2.0',
        id: i + 1,
        method: 'ping',
      }));
      const res = await post({ token, body: batch, remoteAddress: address });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toHaveLength(20);
      expect(res.headers['x-ratelimit-remaining']).toBe('299');
    });
  });

  describe('protocol revisions', () => {
    const initialize = (version: string) => ({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: 'test-agent', version: '1.0.0' },
      },
    });

    it.each(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'])(
      'serves a %s client as plain JSON without a session',
      async (version) => {
        const res = await post({
          token,
          body: initialize(version),
          headers: { 'mcp-protocol-version': version },
        });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toContain('application/json');
        expect(res.headers['mcp-session-id']).toBeUndefined();
        const result = JSON.parse(res.body).result;
        expect(result.protocolVersion).toBe(version);
        expect(result.capabilities.tools).toEqual({});
        expect(result.capabilities).not.toHaveProperty('resources');
        expect(result.capabilities).not.toHaveProperty('prompts');
        const list = await post({
          token,
          body: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
          headers: { 'mcp-protocol-version': version },
        });
        expect(JSON.parse(list.body).result.tools.length).toBeGreaterThan(0);
      },
    );

    it('answers a notification with an empty 202', async () => {
      const res = await post({
        token,
        body: { jsonrpc: '2.0', method: 'notifications/initialized' },
      });
      expect(res.statusCode).toBe(202);
      expect(res.body).toBe('');
    });

    it('answers a legacy batch as a JSON array', async () => {
      const res = await post({
        token,
        body: [
          { jsonrpc: '2.0', id: 1, method: 'tools/list' },
          { ...PING, id: 2 },
        ],
        headers: { 'mcp-protocol-version': '2025-03-26' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('application/json');
      expect(JSON.parse(res.body)).toHaveLength(2);
    });

    describe('batch size', () => {
      const batchOf = (n: number) =>
        Array.from({ length: n }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' }));
      const legacy = { 'mcp-protocol-version': MCP_LEGACY_VERSION };

      it('answers a batch of 100 pings with 100 results', async () => {
        const res = await post({ token, body: batchOf(100), headers: legacy });
        expect(res.statusCode).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.headers['content-type']).not.toContain('text/event-stream');
        const body = JSON.parse(res.body) as Array<{ id: number; result: unknown }>;
        expect(body).toHaveLength(100);
        expect(body.every((message) => message.result !== undefined)).toBe(true);
      });

      it('refuses a batch of 101 with 400 and a JSON-RPC invalid request error', async () => {
        const res = await post({ token, body: batchOf(101), headers: legacy });
        expect(res.statusCode).toBe(400);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.headers['content-type']).not.toContain('text/event-stream');
        expect(JSON.parse(res.body).error.code).toBe(-32600);
      });
    });

    it('refuses a client that does not accept both media types with 406', async () => {
      const res = await post({ token, body: PING, headers: { accept: 'application/json' } });
      expect(res.statusCode).toBe(406);
    });

    it('refuses an unsupported protocol revision with 400 naming the supported ones', async () => {
      const res = await post({
        token,
        body: PING,
        headers: { 'mcp-protocol-version': '1999-01-01' },
      });
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).error.message).toContain('Unsupported protocol version');
    });

    it.each([
      'foo/bar',
      'resources/list',
      'prompts/list',
      'resources/subscribe',
      'logging/setLevel',
    ])('answers %s with method not found', async (method) => {
      const res = await post({ token, body: { jsonrpc: '2.0', id: 3, method } });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).error.code).toBe(-32601);
    });

    it('discovers the 2026-07-28 era', async () => {
      const request = modernRequest(1, 'server/discover');
      const res = await post({ token, body: request.body, headers: request.headers });
      expect(res.statusCode).toBe(200);
      expect(res.headers['mcp-session-id']).toBeUndefined();
      expect(JSON.parse(res.body).result.supportedVersions).toContain('2026-07-28');
    });

    it('lists tools in the 2026-07-28 era with a private five-minute cache hint', async () => {
      const request = modernRequest(2, 'tools/list');
      const res = await post({ token, body: request.body, headers: request.headers });
      expect(JSON.parse(res.body).result).toMatchObject({ ttlMs: 300000, cacheScope: 'private' });
    });

    it('does not open a stream for subscriptions/listen: a JSON internal error ends the response', async () => {
      const request = modernRequest(3, 'subscriptions/listen');
      const res = await post({ token, body: request.body, headers: request.headers });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('application/json');
      expect(JSON.parse(res.body).error.code).toBe(-32603);
    });

    it('answers the 2026-07-28 era without the Accept header the legacy transport demands', async () => {
      const request = modernRequest(4, 'tools/list');
      const res = await post({
        token,
        body: request.body,
        headers: { ...request.headers, accept: 'application/json' },
      });
      expect(res.statusCode).toBe(200);
    });
  });

  describe('tokens on /api', () => {
    it.each([
      ['without the dispatch marker', {}],
      ['with a guessed marker value', { 'x-cornerstone-mcp-dispatch': 'a'.repeat(64) }],
      ['with the marker header empty', { 'x-cornerstone-mcp-dispatch': '' }],
    ])('refuses a valid csat_ token on /api/users/me %s', async (_name, headers) => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/users/me',
        remoteAddress: nextIp(),
        headers: { authorization: `Bearer ${token}`, ...headers },
      });
      expect(res.statusCode).toBe(401);
    });

    it('does not let an /mcp caller reach /api by any header on the MCP request', async () => {
      const res = await post({
        token,
        body: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'get_users_me', arguments: {} },
        },
        headers: { 'x-cornerstone-mcp-dispatch': 'a'.repeat(64), cookie: admin.cookie },
      });
      expect(JSON.parse(res.body).result.structuredContent.id).toBe(member.id);
    });
  });

  describe('headers of every response', () => {
    it('carries Cache-Control: no-store and no CORS header on all responses seen so far, and never an event stream', () => {
      expect(seen.length).toBeGreaterThan(60);
      const problems = seen.flatMap(({ label, headers }) => {
        const found: string[] = [];
        if (headers['cache-control'] !== 'no-store') found.push(`${label}: cache-control`);
        const cors = Object.keys(headers).filter((h) => h.startsWith('access-control-'));
        if (cors.length > 0) found.push(`${label}: ${cors.join(',')}`);
        if (String(headers['content-type'] ?? '').includes('text/event-stream')) {
          found.push(`${label}: event stream`);
        }
        return found;
      });
      expect(problems).toEqual([]);
    });
  });
});

describe.each([
  ['MCP_ENABLED=false', { MCP_ENABLED: 'false' }],
  ['EXTERNAL_URL unset', { EXTERNAL_URL: undefined }],
  ['EXTERNAL_URL with a path', { EXTERNAL_URL: 'https://cornerstone.example.com/sub' }],
  [
    'EXTERNAL_URL over http with secure cookies',
    { EXTERNAL_URL: 'http://cornerstone.example.com', SECURE_COOKIES: 'true' },
  ],
] as const)('POST /mcp, MCP inactive (%s)', (_name, env) => {
  let t: OAuthTestApp;
  let token: string;

  beforeAll(async () => {
    t = await startOAuthApp({ ...env });
    const user = await createUserWithSession(t.app, 'inactive@example.com', 'member');
    token = seedAccessToken(t.app, user.id).secret;
  });

  afterAll(async () => {
    await t.close();
  });

  it.each(['POST', 'GET', 'DELETE', 'PUT', 'PATCH', 'OPTIONS'] as const)(
    'answers %s with 404 NOT_FOUND and no-store, not the SPA page',
    async (method) => {
      const res = await t.app.inject({ method, url: '/mcp', remoteAddress: nextIp() });
      expect(res.statusCode).toBe(404);
      expect(JSON.parse(res.body).error.code).toBe('NOT_FOUND');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-type']).toContain('application/json');
    },
  );

  it('answers 404 before the Origin, the token and the body are looked at', async () => {
    const res = await mcpPost(t.app, {
      token,
      body: '{"jsonrpc":',
      headers: { origin: 'https://evil.example' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.headers['www-authenticate']).toBeUndefined();
  });

  it('refuses a csat_ token on /api as well', async () => {
    const res = await t.app.inject({
      method: 'GET',
      url: '/api/users/me',
      remoteAddress: nextIp(),
      headers: {
        authorization: `Bearer ${token}`,
        [t.app.mcpDispatchMarker.header]: t.app.mcpDispatchMarker.value,
      },
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('POST /mcp, MCP active through EXTERNAL_URL alone', () => {
  let t: OAuthTestApp;

  beforeAll(async () => {
    t = await startOAuthApp({ MCP_ENABLED: undefined, EXTERNAL_URL: OAUTH_TEST_ISSUER });
  });

  afterAll(async () => {
    await t.close();
  });

  it('answers 401 with a challenge instead of 404', async () => {
    const res = await mcpPost(t.app, { body: PING });
    expect(res.statusCode).toBe(401);
    expect(res.headers['www-authenticate']).toBe(PLAIN_CHALLENGE);
  });
});

describe('POST /mcp, shared limiter of failed credentials', () => {
  let t: OAuthTestApp;
  let token: string;

  beforeAll(async () => {
    t = await startOAuthApp({ AUTH_RATE_LIMIT_MAX: '3' });
    const user = await createUserWithSession(t.app, 'limiter@example.com', 'member');
    token = seedAccessToken(t.app, user.id).secret;
  });

  afterAll(async () => {
    await t.close();
  });

  it('answers the 4th rejected token from one address with 429, Retry-After and no challenge', async () => {
    const address = nextIp();
    const statuses: number[] = [];
    let last = await mcpPost(t.app, { token: NOT_A_TOKEN, body: PING, remoteAddress: address });
    statuses.push(last.statusCode);
    for (let i = 0; i < 3; i += 1) {
      last = await mcpPost(t.app, { token: NOT_A_TOKEN, body: PING, remoteAddress: address });
      statuses.push(last.statusCode);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
    expect(JSON.parse(last.body).error.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
    expect(last.headers['www-authenticate']).toBeUndefined();
  });

  it('does not count a missing header, another scheme or an empty Bearer value', async () => {
    const address = nextIp();
    const attempts: Array<Record<string, string>> = [
      {},
      { authorization: 'Basic dXNlcjpwYXNz' },
      { authorization: 'Bearer' },
      { authorization: 'Bearer ' },
    ];
    for (let round = 0; round < 3; round += 1) {
      for (const headers of attempts) {
        const res = await mcpPost(t.app, { body: PING, remoteAddress: address, headers });
        expect(res.statusCode).toBe(401);
        expect(res.headers['www-authenticate']).toBe(PLAIN_CHALLENGE);
      }
    }
    const counted = await mcpPost(t.app, {
      token: NOT_A_TOKEN,
      body: PING,
      remoteAddress: address,
    });
    expect(counted.statusCode).toBe(401);
    expect(counted.headers['www-authenticate']).toBe(INVALID_CHALLENGE);
  });

  it('counts valid tokens as nothing', async () => {
    const address = nextIp();
    for (let i = 0; i < 6; i += 1) {
      expect((await mcpPost(t.app, { token, body: PING, remoteAddress: address })).statusCode).toBe(
        200,
      );
    }
  });

  it('shares the counter with failed tokens on /api', async () => {
    const address = nextIp();
    for (let i = 0; i < 3; i += 1) {
      const api = await t.app.inject({
        method: 'GET',
        url: '/api/users/me',
        remoteAddress: address,
        headers: { authorization: `Bearer cst_${'0'.repeat(64)}` },
      });
      expect(api.statusCode).toBe(401);
    }
    const res = await mcpPost(t.app, { token: NOT_A_TOKEN, body: PING, remoteAddress: address });
    expect(res.statusCode).toBe(429);
  });

  it('keeps another address unaffected', async () => {
    const res = await mcpPost(t.app, { token: NOT_A_TOKEN, body: PING });
    expect(res.statusCode).toBe(401);
  });
});
