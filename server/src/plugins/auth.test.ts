import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { requireRole } from './auth.js';
import * as userService from '../services/userService.js';
import * as sessionService from '../services/sessionService.js';
import { users } from '../db/schema.js';
import * as realFastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';

// Record every route the real app registers. buildApp() takes no options, so wrap the
// fastify factory (adding only an onRoute hook) and import the app afterwards.
let registeredRoutes: { method: string; url: string }[] = [];
jest.unstable_mockModule('fastify', () => ({
  ...realFastify,
  default: (opts: FastifyServerOptions) => {
    const instance = realFastify.default(opts);
    instance.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) {
        registeredRoutes.push({ method, url: route.url });
      }
    });
    return instance;
  },
}));
const { buildApp } = await import('../app.js');

describe('requireRole decorator', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    // Save original environment
    originalEnv = { ...process.env };

    // Create temporary directory for test database
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-rbac-test-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false'; // Disable secure cookies for testing

    // Build app (runs migrations)
    app = await buildApp();

    // Register test routes with requireRole
    app.get('/api/test-admin', { preHandler: [requireRole('admin')] }, async (request) => {
      return { user: request.user, message: 'Admin access granted' };
    });

    app.get(
      '/api/test-multi-role',
      { preHandler: [requireRole('admin', 'member')] },
      async (request) => {
        return { user: request.user, message: 'Access granted' };
      },
    );

    // Call ready to ensure routes are registered
    await app.ready();
  });

  afterEach(async () => {
    // Close the app
    if (app) {
      await app.close();
    }

    // Restore original environment
    process.env = originalEnv;

    // Clean up temporary directory
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  describe('admin-only route protection', () => {
    it('allows admin user to access admin-protected route', async () => {
      // Given: An admin user with active session
      const adminUser = await userService.createLocalUser(
        app.db,
        'admin@example.com',
        'Admin User',
        'password123456',
      );

      // Update user role to admin
      app.db.update(users).set({ role: 'admin' }).where(eq(users.id, adminUser.id)).run();

      const session = sessionService.createSession(app.db, adminUser.id, 3600);
      const sessionCookie = `cornerstone_session=${session}`;

      // When: Admin user accesses admin-protected route
      const response = await app.inject({
        method: 'GET',
        url: '/api/test-admin',
        headers: {
          cookie: sessionCookie,
        },
      });

      // Then: Access is granted with 200 OK
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.message).toBe('Admin access granted');
      expect(body.user.email).toBe('admin@example.com');
      expect(body.user.role).toBe('admin');
    });

    it('returns 403 FORBIDDEN when member tries to access admin-protected route', async () => {
      // Given: A member user with active session
      const memberUser = await userService.createLocalUser(
        app.db,
        'member@example.com',
        'Member User',
        'password123456',
      );

      const session = sessionService.createSession(app.db, memberUser.id, 3600);
      const sessionCookie = `cornerstone_session=${session}`;

      // When: Member user tries to access admin-protected route
      const response = await app.inject({
        method: 'GET',
        url: '/api/test-admin',
        headers: {
          cookie: sessionCookie,
        },
      });

      // Then: Access is denied with 403 FORBIDDEN
      expect(response.statusCode).toBe(403);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('FORBIDDEN');
      expect(body.error.message).toBe('Insufficient permissions');
    });

    it('returns 401 UNAUTHORIZED when unauthenticated user tries to access admin-protected route', async () => {
      // Given: No session cookie

      // When: Unauthenticated user tries to access admin-protected route
      const response = await app.inject({
        method: 'GET',
        url: '/api/test-admin',
      });

      // Then: Auth check comes first, returns 401 (not 403)
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('UNAUTHORIZED');
      expect(body.error.message).toBe('Authentication required');
    });
  });

  describe('multi-role route protection', () => {
    it('allows admin user to access multi-role route', async () => {
      // Given: An admin user with active session
      const adminUser = await userService.createLocalUser(
        app.db,
        'admin@example.com',
        'Admin User',
        'password123456',
      );

      // Update user role to admin
      app.db.update(users).set({ role: 'admin' }).where(eq(users.id, adminUser.id)).run();

      const session = sessionService.createSession(app.db, adminUser.id, 3600);
      const sessionCookie = `cornerstone_session=${session}`;

      // When: Admin user accesses multi-role route
      const response = await app.inject({
        method: 'GET',
        url: '/api/test-multi-role',
        headers: {
          cookie: sessionCookie,
        },
      });

      // Then: Access is granted
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.message).toBe('Access granted');
      expect(body.user.role).toBe('admin');
    });

    it('allows member user to access multi-role route', async () => {
      // Given: A member user with active session
      const memberUser = await userService.createLocalUser(
        app.db,
        'member@example.com',
        'Member User',
        'password123456',
      );

      const session = sessionService.createSession(app.db, memberUser.id, 3600);
      const sessionCookie = `cornerstone_session=${session}`;

      // When: Member user accesses multi-role route
      const response = await app.inject({
        method: 'GET',
        url: '/api/test-multi-role',
        headers: {
          cookie: sessionCookie,
        },
      });

      // Then: Access is granted
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.message).toBe('Access granted');
      expect(body.user.role).toBe('member');
    });
  });

  describe('role check ordering (auth before role)', () => {
    it('returns 401 for missing session before checking role', async () => {
      // Given: No session cookie (unauthenticated)

      // When: Trying to access admin-protected route
      const response = await app.inject({
        method: 'GET',
        url: '/api/test-admin',
      });

      // Then: Auth check fails first (401), not role check (403)
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('UNAUTHORIZED');
    });
  });

  describe('role changes take effect immediately', () => {
    it('reflects role change on next request without re-login', async () => {
      // Given: A member user with active session
      const memberUser = await userService.createLocalUser(
        app.db,
        'user@example.com',
        'Test User',
        'password123456',
      );

      const session = sessionService.createSession(app.db, memberUser.id, 3600);
      const sessionCookie = `cornerstone_session=${session}`;

      // When: Member tries to access admin route (should fail)
      const response1 = await app.inject({
        method: 'GET',
        url: '/api/test-admin',
        headers: {
          cookie: sessionCookie,
        },
      });

      // Then: Access is denied (member role)
      expect(response1.statusCode).toBe(403);

      // When: User role is upgraded to admin in database
      app.db.update(users).set({ role: 'admin' }).where(eq(users.id, memberUser.id)).run();

      // And: Same session is used for next request
      const response2 = await app.inject({
        method: 'GET',
        url: '/api/test-admin',
        headers: {
          cookie: sessionCookie,
        },
      });

      // Then: Access is granted (role change took effect immediately)
      expect(response2.statusCode).toBe(200);
      const body = JSON.parse(response2.body);
      expect(body.user.role).toBe('admin');
      expect(body.message).toBe('Admin access granted');
    });
  });
});

// Public /api routes, written out by hand so a change to the policy cannot silently
// change what this test expects.
const PUBLIC_API_ROUTES = [
  'GET /api/auth/me',
  'GET /api/config',
  'GET /api/health',
  'GET /api/health/ready',
  'GET /api/auth/oidc/login',
  'GET /api/auth/oidc/callback',
  'POST /api/auth/setup',
  'POST /api/auth/login',
  'POST /api/auth/logout',
];

/** Routes outside /api/ that are allowed to exist; anything else must be decided on purpose. */
const NON_API_ROUTE_ALLOWLIST: { name: string; matches: (url: string) => boolean }[] = [
  {
    name: 'DAV endpoints (own Basic authentication)',
    matches: (u) => u === '/dav' || u.startsWith('/dav/'),
  },
  {
    name: 'well-known redirects to /dav/',
    matches: (u) => u === '/.well-known/caldav' || u === '/.well-known/carddav',
  },
  {
    name: 'OAuth authorization server and protocol metadata (own client auth, ADR-043)',
    matches: (u) =>
      [
        '/.well-known/oauth-authorization-server',
        '/.well-known/oauth-protected-resource',
        '/.well-known/oauth-protected-resource/mcp',
        '/oauth/register',
        '/oauth/authorize',
        '/oauth/token',
        '/oauth/revoke',
      ].includes(u),
  },
  {
    name: 'MCP endpoint (own Bearer authentication, ADR-043 §10)',
    matches: (u) => u === '/mcp',
  },
  { name: 'static file handler wildcard', matches: (u) => u === '/*' },
];

/** Sends one HTTP/1.1 request with the given raw target on a plain socket. */
function rawRequest(
  port: number,
  target: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect({ port, host: '127.0.0.1' });
    const chunks: Buffer[] = [];
    socket.on('data', (c: Buffer) => chunks.push(c));
    socket.on('error', reject);
    socket.on('close', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0);
      resolve({ status, body: text.split('\r\n\r\n').slice(1).join('\r\n\r\n') });
    });
    const lines = [`GET ${target} HTTP/1.1`, 'Host: localhost', 'Connection: close'];
    for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
  });
}

/** Percent-encodes the first letter of the "api" prefix: /api/x -> /%61pi/x. */
function encodePrefix(path: string): string {
  return path.replace(/^\/api\//, '/%61pi/');
}

/** Percent-encodes the first letter of the segment after /api/: /api/x -> /api/%78. */
function encodeSegment(path: string): string {
  return path.replace(/^\/api\/(.)/, (_m, c: string) => {
    return `/api/%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;
  });
}

/** Turns a route pattern into a concrete request path. */
function concretePath(pattern: string): string {
  return pattern.replace(/:[A-Za-z0-9_]+/g, '1').replace(/\*/g, 'x');
}

describe('authentication hook and percent-encoded paths', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;
  let apiRoutes: { method: string; pattern: string }[];
  let nonApiRoutes: { method: string; url: string }[];

  beforeEach(async () => {
    originalEnv = { ...process.env };
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-auth-path-test-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';

    registeredRoutes = [];
    app = await buildApp();
    await app.ready();

    nonApiRoutes = registeredRoutes.filter((r) => !r.url.startsWith('/api/'));
    const seen = new Set<string>();
    apiRoutes = [];
    for (const { method, url } of registeredRoutes) {
      if (method === 'HEAD' || method === 'OPTIONS' || !url.startsWith('/api/')) continue;
      const pattern = url.length > 1 ? url.replace(/\/+$/, '') : url;
      const key = `${method} ${pattern}`;
      if (seen.has(key)) continue;
      seen.add(key);
      apiRoutes.push({ method, pattern });
    }
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
    process.env = originalEnv;
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  const request = (method: string, url: string, cookie?: string) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: cookie ? { cookie } : {},
      ...(['POST', 'PUT', 'PATCH'].includes(method) ? { payload: {} } : {}),
    });

  async function createSessionCookie(email: string): Promise<string> {
    const user = await userService.createLocalUser(app.db, email, 'Test User', 'password123456');
    const session = sessionService.createSession(app.db, user.id, 3600);
    return `cornerstone_session=${session}`;
  }

  const publicSet = new Set(PUBLIC_API_ROUTES);

  describe('route inventory', () => {
    it('sees the registered routes, including every listed public route', () => {
      const registered = new Set(apiRoutes.map((r) => `${r.method} ${r.pattern}`));
      expect(apiRoutes.length).toBeGreaterThan(100);
      expect(registered.has('GET /api/users/me')).toBe(true);
      for (const entry of PUBLIC_API_ROUTES) {
        expect([entry, registered.has(entry)]).toEqual([entry, true]);
      }
    });
  });

  describe('routes outside /api/', () => {
    it('are all on the explicit allowlist, so a new route is not public by accident', () => {
      const unlisted = nonApiRoutes
        .filter((r) => !NON_API_ROUTE_ALLOWLIST.some((entry) => entry.matches(r.url)))
        .map((r) => `${r.method} ${r.url}`);
      // A route listed here is not covered by the /api/ session check. Either move it under
      // /api/ or add it to NON_API_ROUTE_ALLOWLIST together with the reason.
      expect(unlisted).toEqual([]);
    });

    it('include the DAV routes, so the allowlist check sees real routes', () => {
      expect(nonApiRoutes.some((r) => r.url.startsWith('/dav'))).toBe(true);
    });
  });

  describe('protected routes without credentials', () => {
    it('answers 401 on the plain path of every protected route', async () => {
      const failures: string[] = [];
      for (const { method, pattern } of apiRoutes) {
        if (publicSet.has(`${method} ${pattern}`)) continue;
        const res = await request(method, concretePath(pattern));
        if (res.statusCode !== 401) failures.push(`${method} ${pattern} -> ${res.statusCode}`);
      }
      expect(failures).toEqual([]);
    });

    it('answers 401 when the api prefix letter is percent-encoded', async () => {
      const failures: string[] = [];
      for (const { method, pattern } of apiRoutes) {
        if (publicSet.has(`${method} ${pattern}`)) continue;
        const res = await request(method, encodePrefix(concretePath(pattern)));
        if (res.statusCode !== 401) failures.push(`${method} ${pattern} -> ${res.statusCode}`);
      }
      expect(failures).toEqual([]);
    });

    it('answers 401 when the first letter after the prefix is percent-encoded', async () => {
      const failures: string[] = [];
      for (const { method, pattern } of apiRoutes) {
        if (publicSet.has(`${method} ${pattern}`)) continue;
        const res = await request(method, encodeSegment(concretePath(pattern)));
        if (res.statusCode !== 401) failures.push(`${method} ${pattern} -> ${res.statusCode}`);
      }
      expect(failures).toEqual([]);
    });

    it('gives the same error body for the encoded and the plain spelling', async () => {
      const plain = await request('GET', '/api/users/me');
      const encoded = await request('GET', '/%61pi/users/me');
      expect(encoded.statusCode).toBe(401);
      expect(encoded.json()).toEqual(plain.json());
      expect(encoded.json().error.code).toBe('UNAUTHORIZED');
    });
  });

  describe('public routes', () => {
    it('answers the same for every spelling of every public route', async () => {
      const failures: string[] = [];
      for (const entry of PUBLIC_API_ROUTES) {
        const [method, pattern] = entry.split(' ') as [string, string];
        const plain = await request(method, pattern);
        const encodedPrefix = await request(method, encodePrefix(pattern));
        const encodedSegment = await request(method, encodeSegment(pattern));
        if (
          encodedPrefix.statusCode !== plain.statusCode ||
          encodedSegment.statusCode !== plain.statusCode
        ) {
          failures.push(
            `${entry}: plain ${plain.statusCode}, prefix ${encodedPrefix.statusCode}, segment ${encodedSegment.statusCode}`,
          );
        }
      }
      expect(failures).toEqual([]);
    });

    it('serves health and config without a session on the encoded spelling', async () => {
      expect((await request('GET', '/%61pi/health')).statusCode).toBe(200);
      expect((await request('GET', '/api/%68ealth')).statusCode).toBe(200);
      expect((await request('GET', '/%61pi/config')).statusCode).toBe(200);
    });

    it('reports no user on the auth status route for an unauthenticated request', async () => {
      const res = await request('GET', '/%61pi/auth/me');
      expect(res.statusCode).toBe(200);
      expect(res.json().user).toBeNull();
    });
  });

  describe('paths that are not protected API routes', () => {
    it('answers 404, not 401, for an unknown /api path in every spelling', async () => {
      for (const url of ['/api/no-such-route', '/%61pi/no-such-route', '/api/%6eo-such-route']) {
        for (const method of ['GET', 'POST', 'DELETE']) {
          const res = await request(method, url);
          expect([method, url, res.statusCode]).toEqual([method, url, 404]);
        }
      }
    });

    it('answers 404, not 401, for an unknown /api path with a query string', async () => {
      const res = await request('GET', '/api/no-such-route?x=1');
      expect(res.statusCode).toBe(404);
    });

    it('does not require a session for non-API paths', async () => {
      for (const url of ['/', '/work-items', '/some/page']) {
        const res = await request('GET', url);
        expect([url, res.statusCode === 401]).toEqual([url, false]);
      }
    });

    it('leaves the DAV endpoint to its own Basic authentication', async () => {
      const res = await request('PROPFIND', '/dav/');
      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toContain('Basic');

      const encoded = await request('PROPFIND', '/%64av/');
      expect(encoded.statusCode).toBe(401);
      expect(encoded.headers['www-authenticate']).toContain('Basic');
    });

    it('does not apply the session check to the well-known redirects', async () => {
      const res = await request('GET', '/.well-known/caldav');
      expect(res.statusCode).toBe(301);
    });

    it('does not accept a session cookie on DAV as a substitute for Basic credentials', async () => {
      const cookie = await createSessionCookie('dav-user@example.com');
      const res = await request('PROPFIND', '/dav/', cookie);
      expect(res.statusCode).toBe(401);
    });
  });

  describe('absolute-form request target on a listening server', () => {
    let port: number;

    beforeEach(async () => {
      await app.listen({ port: 0, host: '127.0.0.1' });
      port = (app.server.address() as AddressInfo).port;
    });

    it('answers 401 without a session for a protected route', async () => {
      const res = await rawRequest(port, 'http://localhost/api/users');
      expect(res.status).toBe(401);
      expect(res.body).not.toContain('@');
    });

    it('answers 401 without a session when the prefix letter is also percent-encoded', async () => {
      expect((await rawRequest(port, 'http://localhost/%61pi/users')).status).toBe(401);
      expect((await rawRequest(port, 'http://localhost/api/%75sers')).status).toBe(401);
    });

    it('answers like the origin-form spelling for the same session cookie', async () => {
      const cookie = await createSessionCookie('absolute-form@example.com');
      const origin = await rawRequest(port, '/api/users', { Cookie: cookie });
      const absolute = await rawRequest(port, 'http://localhost/api/users', { Cookie: cookie });
      expect(origin.status).toBe(200);
      expect(absolute.status).toBe(200);
    });

    it('keeps public routes public and unknown paths at 404', async () => {
      expect((await rawRequest(port, 'http://localhost/api/health')).status).toBe(200);
      expect((await rawRequest(port, 'http://localhost/api/no-such-route')).status).toBe(404);
    });
  });

  describe('valid session', () => {
    it('is accepted on the plain and the encoded spelling', async () => {
      const cookie = await createSessionCookie('member@example.com');

      const plain = await request('GET', '/api/users/me', cookie);
      const encodedPrefix = await request('GET', '/%61pi/users/me', cookie);
      const encodedSegment = await request('GET', '/api/%75sers/me', cookie);

      expect(plain.statusCode).toBe(200);
      expect(encodedPrefix.statusCode).toBe(200);
      expect(encodedSegment.statusCode).toBe(200);
      expect(encodedPrefix.json()).toEqual(plain.json());
    });

    it('is rejected once the session no longer exists, on both spellings', async () => {
      const cookie = 'cornerstone_session=not-a-real-session';
      expect((await request('GET', '/api/users/me', cookie)).statusCode).toBe(401);
      expect((await request('GET', '/%61pi/users/me', cookie)).statusCode).toBe(401);
    });
  });
});
