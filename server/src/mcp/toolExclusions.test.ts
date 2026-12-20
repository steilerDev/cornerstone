import { describe, it, expect } from '@jest/globals';
import { TOOL_EXCLUSION_REASONS, TOOL_EXCLUSIONS } from './toolExclusions.js';
import { TOOL_CATALOG } from './toolCatalog.js';
import {
  isOAuthRouteAllowed,
  OAUTH_FILE_TRANSFER_ROUTES,
  OAUTH_NEVER_ROUTES,
  OAUTH_NEVER_ROUTE_PREFIXES,
} from '../plugins/oauthPolicy.js';

const entries = Object.entries(TOOL_EXCLUSIONS);
const keysOf = (reason: string): string[] =>
  entries
    .filter(([, exclusion]) => exclusion.reason === reason)
    .map(([key]) => key)
    .sort();

// Hand-written on purpose (Appendix B of the spec): a changed exclusion must fail here.
const FILE_TRANSFER = [
  'GET /api/paperless/documents/:id/preview',
  'GET /api/paperless/documents/:id/thumb',
  'POST /api/paperless/documents',
  'POST /api/photos',
  'GET /api/photos/:id/file',
  'GET /api/photos/:id/thumbnail',
  'PUT /api/photos/:id/annotation',
];
const SESSION_ONLY = [
  'GET /api/backups/:filename/download',
  'POST /api/backups/upload',
  'GET /api/oauth/authorization-requests/:id',
  'POST /api/oauth/authorization-requests/:id/decision',
  'PATCH /api/users/me',
  'POST /api/users/me/password',
  'GET /api/users/me/api-tokens',
  'POST /api/users/me/api-tokens',
  'DELETE /api/users/me/api-tokens/:id',
  'GET /api/users/me/dav/profile',
  'GET /api/users/me/dav/token',
  'POST /api/users/me/dav/token',
  'DELETE /api/users/me/dav/token',
  'GET /api/users/me/oauth-grants',
  'DELETE /api/users/me/oauth-grants/:id',
];
const AUTH_FLOW = [
  'GET /api/auth/me',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'GET /api/auth/oidc/callback',
  'GET /api/auth/oidc/login',
  'POST /api/auth/setup',
];
const INFRASTRUCTURE = ['GET /api/health', 'GET /api/health/ready'];

describe('TOOL_EXCLUSIONS', () => {
  it('has 30 entries: 7 file-transfer, 15 session-only, 6 auth-flow, 2 infrastructure', () => {
    expect(entries).toHaveLength(30);
    expect(keysOf('file-transfer')).toHaveLength(7);
    expect(keysOf('session-only')).toHaveLength(15);
    expect(keysOf('auth-flow')).toHaveLength(6);
    expect(keysOf('infrastructure')).toHaveLength(2);
  });

  it('matches the hand-written lists per reason', () => {
    expect(keysOf('file-transfer')).toEqual([...FILE_TRANSFER].sort());
    expect(keysOf('session-only')).toEqual([...SESSION_ONLY].sort());
    expect(keysOf('auth-flow')).toEqual([...AUTH_FLOW].sort());
    expect(keysOf('infrastructure')).toEqual([...INFRASTRUCTURE].sort());
  });

  it('uses only known reasons and a non-empty one-line note', () => {
    for (const [key, exclusion] of entries) {
      expect([key, TOOL_EXCLUSION_REASONS.includes(exclusion.reason)]).toEqual([key, true]);
      expect([key, exclusion.note.trim().length > 0]).toEqual([key, true]);
      expect([key, /[\r\n]/.test(exclusion.note)]).toEqual([key, false]);
    }
  });

  it('lists the reasons in a stable order', () => {
    expect([...TOOL_EXCLUSION_REASONS]).toEqual([
      'file-transfer',
      'session-only',
      'auth-flow',
      'infrastructure',
    ]);
  });

  it('is frozen', () => {
    expect(Object.isFrozen(TOOL_EXCLUSIONS)).toBe(true);
  });

  it('keeps file-transfer exactly equal to the policy file-transfer list, both ways', () => {
    expect(keysOf('file-transfer')).toEqual([...OAUTH_FILE_TRANSFER_ROUTES].sort());
  });

  it('keeps auth-flow exactly the keys under /api/auth/', () => {
    const underAuth = entries
      .filter(([key]) => key.split(' ')[1]?.startsWith('/api/auth/'))
      .map(([key]) => key)
      .sort();
    expect(keysOf('auth-flow')).toEqual(underAuth);
  });

  it('covers every session-only key by the never list or a never prefix (whole segment)', () => {
    for (const key of keysOf('session-only')) {
      const route = key.split(' ')[1] as string;
      const covered =
        OAUTH_NEVER_ROUTES.has(key) ||
        OAUTH_NEVER_ROUTE_PREFIXES.some((p) => route === p || route.startsWith(`${p}/`));
      expect([key, covered]).toEqual([key, true]);
    }
  });

  it('leaves no route in both the catalog and the exclusions', () => {
    expect(Object.keys(TOOL_CATALOG).filter((key) => Object.hasOwn(TOOL_EXCLUSIONS, key))).toEqual(
      [],
    );
  });

  // AC9: these look excludable but must stay tools.
  it.each([
    'DELETE /api/photos/:id/annotation',
    'GET /api/photos',
    'GET /api/photos/:id',
    'PATCH /api/photos/:id',
    'GET /api/paperless/documents',
    'GET /api/paperless/documents/:id',
    'GET /api/backups',
    'GET /api/backups/scheduler-status',
  ])('does not exclude %s', (key) => {
    expect(Object.hasOwn(TOOL_EXCLUSIONS, key)).toBe(false);
    expect(Object.hasOwn(TOOL_CATALOG, key)).toBe(true);
  });

  // Mutation caught: a session-only exclusion that the policy would let an OAuth token call.
  it.each(keysOf('session-only'))('%s is session_required for an OAuth token', (key) => {
    const [method, route] = key.split(' ') as [string, string];
    expect(isOAuthRouteAllowed(method, route, ['project', 'admin'], { id: 'other' }, 'u')).toBe(
      'session_required',
    );
  });
});
