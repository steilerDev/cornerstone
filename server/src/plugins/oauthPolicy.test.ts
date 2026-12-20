import { describe, it, expect } from '@jest/globals';
import {
  isOAuthRouteAllowed,
  OAUTH_ADMIN_ROUTES,
  OAUTH_FILE_TRANSFER_ROUTES,
  OAUTH_NEVER_ROUTES,
  OAUTH_NEVER_ROUTE_PREFIXES,
} from './oauthPolicy.js';
import {
  ALLOWED_ROUTES,
  SESSION_ONLY_ROUTES,
  PUBLIC_ROUTES,
} from '../test-helpers/apiTokenRoutes.js';

// The four consent/grant routes added by #2421; local so this test does not depend on the helper edit.
const NEW_SESSION_ONLY = [
  'GET /api/oauth/authorization-requests/:id',
  'POST /api/oauth/authorization-requests/:id/decision',
  'GET /api/users/me/oauth-grants',
  'DELETE /api/users/me/oauth-grants/:id',
];

// Hand-written on purpose (not read from the policy): a policy change must fail here.
const ADMIN_ROUTES = [
  'POST /api/users',
  'PATCH /api/users/:id',
  'DELETE /api/users/:id',
  'POST /api/users/:id/unlock',
  'POST /api/backups',
  'DELETE /api/backups/:filename',
  'POST /api/backups/:filename/restore',
];
const FILE_ROUTES = [
  'GET /api/photos/:id/file',
  'GET /api/photos/:id/thumbnail',
  'POST /api/photos',
  'PUT /api/photos/:id/annotation',
  'GET /api/paperless/documents/:id/thumb',
  'GET /api/paperless/documents/:id/preview',
  'POST /api/paperless/documents',
];

const split = (entry: string): [string, string] => {
  const i = entry.indexOf(' ');
  return [entry.slice(0, i), entry.slice(i + 1)];
};
const decide = (
  entry: string,
  scopes: ('project' | 'admin')[],
  params?: Record<string, unknown>,
  userId = 'u-self',
) => {
  const [m, r] = split(entry);
  return isOAuthRouteAllowed(m, r, scopes, params, userId);
};

describe('isOAuthRouteAllowed', () => {
  it('lists exactly the 7 admin routes and the 7 file routes', () => {
    expect([...OAUTH_ADMIN_ROUTES].sort()).toEqual([...ADMIN_ROUTES].sort());
    expect([...OAUTH_FILE_TRANSFER_ROUTES].sort()).toEqual([...FILE_ROUTES].sort());
    expect([...OAUTH_NEVER_ROUTES].sort()).toEqual(
      [
        'POST /api/users/me/password',
        'PATCH /api/users/me',
        'GET /api/backups/:filename/download',
        'POST /api/backups/upload',
      ].sort(),
    );
    expect([...OAUTH_NEVER_ROUTE_PREFIXES]).toEqual([
      '/api/users/me/api-tokens',
      '/api/users/me/dav',
      '/api/oauth',
      '/api/users/me/oauth-grants',
    ]);
  });

  describe('every API-token-allowed route', () => {
    const fileSet = new Set(FILE_ROUTES);
    const allowedNonFile = ALLOWED_ROUTES.filter((r) => !fileSet.has(r));

    // Mutation caught: dropping the file-transfer exclusion, or narrowing the token policy.
    it.each([[['project']], [['project', 'admin']]] as const)(
      'is allowed with scopes %j except the 7 file routes',
      (scopes) => {
        const wrong = allowedNonFile.filter((r) => decide(r, [...scopes]) !== 'allowed');
        expect(wrong).toEqual([]);
      },
    );

    it('answers session_required for every file route listed as token-allowed', () => {
      const present = ALLOWED_ROUTES.filter((r) => fileSet.has(r));
      expect(present.length).toBeGreaterThan(0);
      for (const r of present) {
        expect([r, decide(r, ['project', 'admin'])]).toEqual([r, 'session_required']);
      }
    });

    it('answers session_required for each of the 7 file routes, whatever the scope', () => {
      for (const r of FILE_ROUTES) {
        expect([r, decide(r, ['project'])]).toEqual([r, 'session_required']);
        expect([r, decide(r, ['project', 'admin'])]).toEqual([r, 'session_required']);
      }
    });
  });

  it('allows GET /api/config for a project token', () => {
    expect(decide('GET /api/config', ['project'])).toBe('allowed');
  });

  describe('admin routes', () => {
    // Mutation caught: treating the scope check as always true / always false.
    it.each(ADMIN_ROUTES)('%s needs the admin scope', (route) => {
      expect(decide(route, ['project'], { id: 'someone-else' })).toBe('insufficient_scope');
      expect(decide(route, ['project', 'admin'], { id: 'someone-else' })).toBe('allowed');
      expect(decide(route, ['admin'], { id: 'someone-else' })).toBe('allowed');
    });
  });

  describe('session-only routes', () => {
    const admin = new Set(ADMIN_ROUTES);
    const rest = [...new Set([...SESSION_ONLY_ROUTES, ...NEW_SESSION_ONLY])].filter(
      (r) => !admin.has(r),
    );

    it('has the 4 new routes in the list under test', () => {
      for (const r of NEW_SESSION_ONLY) expect(rest).toContain(r);
    });

    // Mutation caught: dropping an entry of the never list or the /api/oauth prefix.
    it.each(rest)('%s is session_required even with both scopes', (route) => {
      expect(decide(route, ['project', 'admin'], { id: 'someone-else' })).toBe('session_required');
      expect(decide(route, ['project'], { id: 'someone-else' })).toBe('session_required');
    });
  });

  describe('self PATCH /api/users/:id', () => {
    // Mutation caught: removing the self rule (a token could change its own role).
    it('is session_required for the token owner, even with admin', () => {
      expect(
        isOAuthRouteAllowed(
          'PATCH',
          '/api/users/:id',
          ['project', 'admin'],
          { id: 'u-self' },
          'u-self',
        ),
      ).toBe('session_required');
    });

    it('is allowed with admin for another user, insufficient_scope without admin', () => {
      expect(
        isOAuthRouteAllowed(
          'PATCH',
          '/api/users/:id',
          ['project', 'admin'],
          { id: 'u-other' },
          'u-self',
        ),
      ).toBe('allowed');
      expect(
        isOAuthRouteAllowed('PATCH', '/api/users/:id', ['project'], { id: 'u-other' }, 'u-self'),
      ).toBe('insufficient_scope');
    });

    it('treats missing params as another user (compares the string value)', () => {
      expect(isOAuthRouteAllowed('PATCH', '/api/users/:id', ['admin'], undefined, 'u-self')).toBe(
        'allowed',
      );
    });
  });

  describe('normalization', () => {
    it('counts HEAD as GET', () => {
      expect(isOAuthRouteAllowed('HEAD', '/api/areas', ['project'], undefined, 'u')).toBe(
        'allowed',
      );
      expect(isOAuthRouteAllowed('HEAD', '/api/config', ['project'], undefined, 'u')).toBe(
        'allowed',
      );
      expect(
        isOAuthRouteAllowed('HEAD', '/api/backups/:filename/download', ['admin'], undefined, 'u'),
      ).toBe('session_required');
    });

    it('is case-insensitive on the method', () => {
      expect(isOAuthRouteAllowed('get', '/api/areas', ['project'], undefined, 'u')).toBe('allowed');
    });

    it('ignores a trailing slash', () => {
      expect(isOAuthRouteAllowed('GET', '/api/areas/', ['project'], undefined, 'u')).toBe(
        'allowed',
      );
      expect(
        isOAuthRouteAllowed(
          'GET',
          '/api/oauth/authorization-requests/:id/',
          ['admin'],
          undefined,
          'u',
        ),
      ).toBe('session_required');
      expect(isOAuthRouteAllowed('POST', '/api/users/', ['project'], undefined, 'u')).toBe(
        'insufficient_scope',
      );
    });
  });

  describe('prefixes match whole path segments', () => {
    it('refuses the prefix itself and anything below it', () => {
      for (const p of OAUTH_NEVER_ROUTE_PREFIXES) {
        expect(isOAuthRouteAllowed('GET', p, ['admin'], undefined, 'u')).toBe('session_required');
        expect(isOAuthRouteAllowed('DELETE', `${p}/:id`, ['admin'], undefined, 'u')).toBe(
          'session_required',
        );
      }
    });

    // Mutation caught: a bare startsWith(prefix) would also catch /api/oauthx.
    it('does not treat a sibling that merely starts with the prefix as the prefix', () => {
      // Not in the never list: falls through to the token policy, which refuses an unknown family.
      expect(isOAuthRouteAllowed('GET', '/api/oauthx', ['admin'], undefined, 'u')).toBe(
        'session_required',
      );
    });
  });

  it('answers session_required for public and unknown routes', () => {
    for (const r of PUBLIC_ROUTES.filter((x) => x !== 'GET /api/config')) {
      expect([r, decide(r, ['project', 'admin'])]).toEqual([r, 'session_required']);
    }
    expect(decide('GET /api/definitely-not-a-route', ['project', 'admin'])).toBe(
      'session_required',
    );
  });
});

describe('only tool routes can be allowed (#2423)', () => {
  // Mutation caught: dropping the tool-route check (a new route in an allowed family would then
  // be reachable with an OAuth token without a catalog entry).
  it.each([
    'GET /api/areas/:id/not-a-tool',
    'POST /api/work-items/:id/imaginary',
    'DELETE /api/vendors/:vendorId/not-in-catalog',
    'PATCH /api/budget-sources/:id/made-up',
  ])('%s is session_required with either scope', (route) => {
    expect(decide(route, ['project'], { id: 'someone-else' })).toBe('session_required');
    expect(decide(route, ['project', 'admin'], { id: 'someone-else' })).toBe('session_required');
  });

  it('refuses a known catalog pattern under the wrong method', () => {
    expect(decide('PUT /api/areas/:id', ['project', 'admin'])).toBe('session_required');
    expect(decide('PUT /api/work-items', ['project', 'admin'])).toBe('session_required');
  });

  it('still allows a project catalog route and answers insufficient_scope for an admin one', () => {
    expect(decide('GET /api/areas/:id', ['project'])).toBe('allowed');
    expect(decide('POST /api/work-items', ['project'])).toBe('allowed');
    expect(decide('GET /api/config', ['project'])).toBe('allowed');
    expect(decide('POST /api/users', ['project'])).toBe('insufficient_scope');
    expect(decide('POST /api/users', ['project', 'admin'])).toBe('allowed');
  });

  it('answers session_required for the 7 file routes even though the family is allowed', () => {
    for (const route of FILE_ROUTES) {
      expect([route, decide(route, ['project', 'admin'])]).toEqual([route, 'session_required']);
    }
  });

  it('keeps the self-PATCH rule ahead of the tool check', () => {
    expect(
      isOAuthRouteAllowed('PATCH', '/api/users/:id', ['admin'], { id: 'u-self' }, 'u-self'),
    ).toBe('session_required');
  });
});
