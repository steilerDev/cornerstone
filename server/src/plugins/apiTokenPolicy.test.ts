import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as realFastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { isApiTokenRouteAllowed, normalizeRouteUrl } from './apiTokenPolicy.js';
import {
  ALLOWED_ROUTES,
  SESSION_ONLY_ROUTES,
  PUBLIC_ROUTES,
} from '../test-helpers/apiTokenRoutes.js';

// Record every route the real app registers. buildApp() takes no options, so wrap the
// fastify factory (adding only an onRoute hook) and import the app afterwards.
const registeredRoutes: { method: string; url: string }[] = [];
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

function split(entry: string): [string, string] {
  const [method, url] = entry.split(' ') as [string, string];
  return [method, url];
}

describe('normalizeRouteUrl', () => {
  it('removes a trailing slash', () => {
    expect(normalizeRouteUrl('/api/users/')).toBe('/api/users');
  });

  it('removes repeated trailing slashes', () => {
    expect(normalizeRouteUrl('/api/users///')).toBe('/api/users');
  });

  it('leaves a pattern without a trailing slash alone', () => {
    expect(normalizeRouteUrl('/api/users/:id')).toBe('/api/users/:id');
  });

  it('keeps the root path as it is', () => {
    expect(normalizeRouteUrl('/')).toBe('/');
  });
});

describe('isApiTokenRouteAllowed', () => {
  it('allows every listed route', () => {
    const wrong = ALLOWED_ROUTES.filter((entry) => !isApiTokenRouteAllowed(...split(entry)));
    expect(wrong).toEqual([]);
  });

  it('refuses every session-only route', () => {
    const wrong = SESSION_ONLY_ROUTES.filter((entry) => isApiTokenRouteAllowed(...split(entry)));
    expect(wrong).toEqual([]);
  });

  it('refuses an invented family, also one that starts with an allowed family name', () => {
    for (const url of [
      '/api/budget-x',
      '/api/budget-x/1',
      '/api/new-thing',
      '/api/areasx',
      '/api/work-itemsx/1',
      '/api/home-x',
    ]) {
      expect([url, isApiTokenRouteAllowed('GET', url)]).toEqual([url, false]);
    }
  });

  it('refuses a path that is not under /api/<family>', () => {
    for (const url of ['/', '/api', '/api/', '/apix/areas', '/other/areas', '/dav/areas', '']) {
      expect([url, isApiTokenRouteAllowed('GET', url)]).toEqual([url, false]);
    }
  });

  it('matches whole segments: an allowed name deeper in the path does not count', () => {
    expect(isApiTokenRouteAllowed('GET', '/api/auth/areas')).toBe(false);
    expect(isApiTokenRouteAllowed('GET', '/api/users/areas')).toBe(false);
  });

  it('treats HEAD like GET', () => {
    expect(isApiTokenRouteAllowed('HEAD', '/api/users/me')).toBe(true);
    expect(isApiTokenRouteAllowed('HEAD', '/api/backups')).toBe(true);
    expect(isApiTokenRouteAllowed('HEAD', '/api/users/me/dav/token')).toBe(false);
    expect(isApiTokenRouteAllowed('HEAD', '/api/users/me/api-tokens')).toBe(false);
  });

  it('ignores the case of the method', () => {
    expect(isApiTokenRouteAllowed('get', '/api/users/me')).toBe(true);
    expect(isApiTokenRouteAllowed('post', '/api/users')).toBe(false);
  });

  it('allows the single routes on their own method only', () => {
    expect(isApiTokenRouteAllowed('GET', '/api/users')).toBe(true);
    expect(isApiTokenRouteAllowed('POST', '/api/users')).toBe(false);
    expect(isApiTokenRouteAllowed('GET', '/api/users/me')).toBe(true);
    expect(isApiTokenRouteAllowed('PATCH', '/api/users/me')).toBe(false);
    expect(isApiTokenRouteAllowed('PATCH', '/api/users/me/preferences')).toBe(true);
    expect(isApiTokenRouteAllowed('PUT', '/api/users/me/preferences')).toBe(false);
    expect(isApiTokenRouteAllowed('DELETE', '/api/users/me/preferences/:key')).toBe(true);
    expect(isApiTokenRouteAllowed('GET', '/api/users/me/preferences/:key')).toBe(false);
    expect(isApiTokenRouteAllowed('GET', '/api/backups')).toBe(true);
    expect(isApiTokenRouteAllowed('POST', '/api/backups')).toBe(false);
    expect(isApiTokenRouteAllowed('GET', '/api/backups/scheduler-status')).toBe(true);
    expect(isApiTokenRouteAllowed('DELETE', '/api/backups/:filename')).toBe(false);
    expect(isApiTokenRouteAllowed('POST', '/api/backups/:filename/restore')).toBe(false);
    // Transfers of a whole backup (#2405) are session only: a token must not read or plant one
    expect(isApiTokenRouteAllowed('GET', '/api/backups/:filename/download')).toBe(false);
    expect(isApiTokenRouteAllowed('POST', '/api/backups/upload')).toBe(false);
  });

  it('does not let a single-route entry open the routes below it', () => {
    expect(isApiTokenRouteAllowed('GET', '/api/users/:id')).toBe(false);
    expect(isApiTokenRouteAllowed('GET', '/api/users/me/dav/token')).toBe(false);
    expect(isApiTokenRouteAllowed('GET', '/api/users/me/api-tokens')).toBe(false);
    expect(isApiTokenRouteAllowed('GET', '/api/backups/:filename')).toBe(false);
  });

  it('ignores a trailing slash on the pattern', () => {
    expect(isApiTokenRouteAllowed('GET', '/api/users/')).toBe(true);
    expect(isApiTokenRouteAllowed('GET', '/api/areas/')).toBe(true);
    expect(isApiTokenRouteAllowed('POST', '/api/users/')).toBe(false);
  });

  it('allows every method on an allowed family', () => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      expect([method, isApiTokenRouteAllowed(method, '/api/work-items/:id')]).toEqual([
        method,
        true,
      ]);
    }
  });

  it('refuses the authentication, config and health families', () => {
    for (const url of ['/api/auth/login', '/api/auth/me', '/api/config', '/api/health']) {
      expect([url, isApiTokenRouteAllowed('GET', url)]).toEqual([url, false]);
    }
  });
});

describe('route policy lists against the registered routes', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;
  let registered: string[];

  beforeAll(async () => {
    originalEnv = { ...process.env };
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-token-policy-test-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';
    app = await buildApp();
    await app.ready();

    const seen = new Set<string>();
    for (const { method, url } of registeredRoutes) {
      if (!url.startsWith('/api/') || method === 'HEAD' || method === 'OPTIONS') continue;
      seen.add(`${method} ${normalizeRouteUrl(url)}`);
    }
    registered = [...seen].sort();
  });

  afterAll(async () => {
    if (app) await app.close();
    process.env = originalEnv;
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  it('sees the registered routes, including the three token routes', () => {
    expect(registered.length).toBeGreaterThan(200);
    expect(registered).toContain('GET /api/users/me/api-tokens');
    expect(registered).toContain('POST /api/users/me/api-tokens');
    expect(registered).toContain('DELETE /api/users/me/api-tokens/:id');
  });

  it('has the three lists disjoint, without duplicates', () => {
    const all = [...ALLOWED_ROUTES, ...SESSION_ONLY_ROUTES, ...PUBLIC_ROUTES];
    const duplicates = all.filter((entry, i) => all.indexOf(entry) !== i);
    expect(duplicates).toEqual([]);
  });

  it('lists every registered /api route exactly once, and nothing else', () => {
    const listed = new Set([...ALLOWED_ROUTES, ...SESSION_ONLY_ROUTES, ...PUBLIC_ROUTES]);
    const unlisted = registered.filter((entry) => !listed.has(entry));
    const stale = [...listed].filter((entry) => !registered.includes(entry));
    // A route in `unlisted` is new: decide in apiTokenPolicy.ts whether a token may call it,
    // then add it to the matching list in test-helpers/apiTokenRoutes.ts.
    expect({ unlisted, stale }).toEqual({ unlisted: [], stale: [] });
  });

  it('holds exactly the expected session-only routes', () => {
    expect([...SESSION_ONLY_ROUTES].sort()).toEqual(
      [
        'GET /api/users/me/api-tokens',
        'POST /api/users/me/api-tokens',
        'DELETE /api/users/me/api-tokens/:id',
        'POST /api/users/me/password',
        'PATCH /api/users/me',
        'GET /api/users/me/dav/profile',
        'GET /api/users/me/dav/token',
        'POST /api/users/me/dav/token',
        'DELETE /api/users/me/dav/token',
        'POST /api/users',
        'PATCH /api/users/:id',
        'DELETE /api/users/:id',
        'POST /api/users/:id/unlock',
        'POST /api/backups',
        'DELETE /api/backups/:filename',
        'POST /api/backups/:filename/restore',
        'POST /api/backups/upload',
        'GET /api/backups/:filename/download',
        'GET /api/oauth/authorization-requests/:id',
        'POST /api/oauth/authorization-requests/:id/decision',
        'GET /api/users/me/oauth-grants',
        'DELETE /api/users/me/oauth-grants/:id',
      ].sort(),
    );
  });
});
