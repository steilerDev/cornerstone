/**
 * What an OAuth access token (`csat_`) may call on /api (ADR-043 §9).
 *
 * - `project`: the personal API token policy (apiTokenPolicy.ts) minus the file-transfer
 *   routes, plus GET /api/config.
 * - `admin`: additionally the user and backup administration routes.
 * - The never list is session-only for every scope.
 *
 * Seam for #2423: the tool registry adds a second condition (a route is allowed only if it
 * is also a registered tool route). Until then this policy alone decides. #2423 feeds the
 * exported lists to its parity test.
 */
import type { OAuthScope } from '@cornerstone/shared';
import { isApiTokenRouteAllowed, normalizeRouteUrl } from './apiTokenPolicy.js';

export type OAuthRouteDecision = 'allowed' | 'insufficient_scope' | 'session_required';

/** User and backup administration, reachable only with the `admin` scope. */
export const OAUTH_ADMIN_ROUTES: ReadonlySet<string> = new Set([
  'POST /api/users',
  'PATCH /api/users/:id',
  'DELETE /api/users/:id',
  'POST /api/users/:id/unlock',
  'POST /api/backups',
  'DELETE /api/backups/:filename',
  'POST /api/backups/:filename/restore',
]);

/** Binary transfers that make no sense as a tool call. */
export const OAUTH_FILE_TRANSFER_ROUTES: ReadonlySet<string> = new Set([
  'GET /api/photos/:id/file',
  'GET /api/photos/:id/thumbnail',
  'POST /api/photos',
  'PUT /api/photos/:id/annotation',
  'GET /api/paperless/documents/:id/thumb',
  'GET /api/paperless/documents/:id/preview',
  'POST /api/paperless/documents',
]);

/** Credentials and the own account: session-only. */
export const OAUTH_NEVER_ROUTES: ReadonlySet<string> = new Set([
  'POST /api/users/me/password',
  'PATCH /api/users/me',
  'GET /api/backups/:filename/download',
  'POST /api/backups/upload',
]);

/** Route families that are session-only. A prefix matches whole path segments. */
export const OAUTH_NEVER_ROUTE_PREFIXES: readonly string[] = [
  '/api/users/me/api-tokens',
  '/api/users/me/dav',
  '/api/oauth',
  '/api/users/me/oauth-grants',
];

export function isOAuthRouteAllowed(
  method: string,
  routeUrl: string,
  scopes: readonly OAuthScope[],
  params: Readonly<Record<string, unknown>> | undefined,
  userId: string,
): OAuthRouteDecision {
  const route = normalizeRouteUrl(routeUrl);
  const upperMethod = method.toUpperCase();
  const effectiveMethod = upperMethod === 'HEAD' ? 'GET' : upperMethod;
  const key = `${effectiveMethod} ${route}`;

  if (
    OAUTH_NEVER_ROUTES.has(key) ||
    OAUTH_NEVER_ROUTE_PREFIXES.some((p) => route === p || route.startsWith(`${p}/`))
  ) {
    return 'session_required';
  }
  if (key === 'PATCH /api/users/:id' && String(params?.id) === userId) {
    return 'session_required';
  }
  if (OAUTH_ADMIN_ROUTES.has(key)) {
    return scopes.includes('admin') ? 'allowed' : 'insufficient_scope';
  }
  if (OAUTH_FILE_TRANSFER_ROUTES.has(key)) {
    return 'session_required';
  }
  if (key === 'GET /api/config') {
    return 'allowed';
  }
  if (isApiTokenRouteAllowed(effectiveMethod, route)) {
    return 'allowed';
  }
  return 'session_required';
}
