import { describe, it, expect, jest } from '@jest/globals';

// Synthetic lists so the "in both lists" rule can be proven (the real lists are disjoint).
jest.unstable_mockModule('./toolCatalog.js', () => ({
  TOOL_CATALOG: {
    'GET /api/widgets': { summary: 'List the widgets' },
    'GET /api/shared': { summary: 'Listed in both lists' },
  },
}));
jest.unstable_mockModule('./toolExclusions.js', () => ({
  TOOL_EXCLUSIONS: {
    'GET /api/shared': { reason: 'session-only', note: 'Also excluded' },
    'GET /api/secret': { reason: 'session-only', note: 'Only excluded' },
  },
}));
const { isToolRouteKey, toolRouteKey } = await import('./toolRoutes.js');

describe('toolRouteKey', () => {
  it('upper-cases the method', () => {
    expect(toolRouteKey('get', '/api/areas')).toBe('GET /api/areas');
  });

  it('counts HEAD as GET', () => {
    expect(toolRouteKey('HEAD', '/api/areas')).toBe('GET /api/areas');
    expect(toolRouteKey('head', '/api/areas')).toBe('GET /api/areas');
  });

  it('removes a trailing slash', () => {
    expect(toolRouteKey('POST', '/api/areas/')).toBe('POST /api/areas');
    expect(toolRouteKey('PATCH', '/api/areas/:id//')).toBe('PATCH /api/areas/:id');
  });

  it('keeps other methods as they are', () => {
    expect(toolRouteKey('delete', '/api/areas/:id')).toBe('DELETE /api/areas/:id');
  });
});

describe('isToolRouteKey', () => {
  it('is true for a catalog key', () => {
    expect(isToolRouteKey('GET /api/widgets')).toBe(true);
  });

  // Mutation caught: dropping the exclusion check.
  it('is false for a key in both lists', () => {
    expect(isToolRouteKey('GET /api/shared')).toBe(false);
  });

  it('is false for an exclusion that is not in the catalog', () => {
    expect(isToolRouteKey('GET /api/secret')).toBe(false);
  });

  // Mutation caught: `key in TOOL_CATALOG` would let prototype names through.
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty', 'GET /api/unknown', ''])(
    'is false for %j',
    (key) => {
      expect(isToolRouteKey(key)).toBe(false);
    },
  );
});
