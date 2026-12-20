import { describe, it, expect, jest } from '@jest/globals';

// Every key counts as a tool route: proves the branches that follow the tool check do their own
// work and the policy does not rely on the catalog alone.
jest.unstable_mockModule('../mcp/toolRoutes.js', () => ({
  isToolRouteKey: () => true,
  toolRouteKey: (method: string, url: string) => `${method} ${url}`,
}));
const { isOAuthRouteAllowed, OAUTH_FILE_TRANSFER_ROUTES } = await import('./oauthPolicy.js');

describe('isOAuthRouteAllowed when every route counts as a tool route', () => {
  it('still refuses an unknown family through the token policy (final branch)', () => {
    expect(isOAuthRouteAllowed('GET', '/api/definitely-new', ['project', 'admin'], {}, 'u')).toBe(
      'session_required',
    );
    expect(isOAuthRouteAllowed('POST', '/api/budget-x/1', ['project', 'admin'], {}, 'u')).toBe(
      'session_required',
    );
  });

  // Mutation caught: moving the file-transfer check below the tool check.
  it('still refuses every file-transfer route before reaching the tool check', () => {
    expect(OAUTH_FILE_TRANSFER_ROUTES.size).toBe(7);
    for (const key of OAUTH_FILE_TRANSFER_ROUTES) {
      const [method, route] = key.split(' ') as [string, string];
      expect([key, isOAuthRouteAllowed(method, route, ['project', 'admin'], {}, 'u')]).toEqual([
        key,
        'session_required',
      ]);
    }
  });

  it('still refuses the never list and the never prefixes', () => {
    for (const [method, route] of [
      ['POST', '/api/users/me/password'],
      ['PATCH', '/api/users/me'],
      ['GET', '/api/backups/:filename/download'],
      ['POST', '/api/backups/upload'],
      ['GET', '/api/oauth/authorization-requests/:id'],
      ['GET', '/api/users/me/api-tokens'],
      ['GET', '/api/users/me/dav/token'],
      ['DELETE', '/api/users/me/oauth-grants/:id'],
    ] as const) {
      expect([route, isOAuthRouteAllowed(method, route, ['project', 'admin'], {}, 'u')]).toEqual([
        route,
        'session_required',
      ]);
    }
  });

  it('still applies the self-PATCH rule and the admin scope', () => {
    expect(
      isOAuthRouteAllowed('PATCH', '/api/users/:id', ['admin'], { id: 'u-self' }, 'u-self'),
    ).toBe('session_required');
    expect(isOAuthRouteAllowed('POST', '/api/users', ['project'], {}, 'u')).toBe(
      'insufficient_scope',
    );
  });

  it('allows an allowed-family route and GET /api/config', () => {
    expect(isOAuthRouteAllowed('GET', '/api/areas', ['project'], {}, 'u')).toBe('allowed');
    expect(isOAuthRouteAllowed('GET', '/api/config', ['project'], {}, 'u')).toBe('allowed');
  });
});
