import { describe, it, expect, jest } from '@jest/globals';

// Every key counts as a tool route: proves the branches that follow the tool check do their own
// work and the policy does not rely on the catalog alone.
jest.unstable_mockModule('../mcp/toolRoutes.js', () => ({
  isToolRouteKey: () => true,
  toolRouteKey: (method: string, url: string) => `${method} ${url}`,
}));
const { isOAuthRouteAllowed, OAUTH_FILE_TRANSFER_ROUTES } = await import('./oauthPolicy.js');
const { TOOL_EXCLUSIONS } = await import('../mcp/toolExclusions.js');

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

  // Mutation caught: removing an entry from OAUTH_FILE_TRANSFER_ROUTES (the photo and
  // Paperless families are token-allowed, so with the tool check mocked to true nothing
  // else refuses them). A removed never-list entry or prefix is not caught here: the token
  // policy refuses those routes anyway (defence in depth); the pinned list contents in
  // oauthPolicy.test.ts catch that edit.
  describe('every excluded route', () => {
    const decide = (key: string) => {
      const [method, route] = key.split(' ') as [string, string];
      return isOAuthRouteAllowed(method, route, ['project', 'admin'], { id: 'other' }, 'u');
    };

    it.each(Object.keys(TOOL_EXCLUSIONS))('%s is refused without the tool-route check', (key) => {
      expect(decide(key)).toBe('session_required');
    });

    // Pinned: excluded routes that only the tool-route check refuses. Empty today; a route that
    // appears here depends on the exclusion list alone and the change must be a conscious one.
    it('has no excluded route that relies only on the tool-route check', () => {
      const reliant = Object.keys(TOOL_EXCLUSIONS).filter((k) => decide(k) !== 'session_required');
      expect(reliant).toEqual([]);
    });
  });
});
