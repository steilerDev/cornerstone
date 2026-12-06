/**
 * What a personal API token may call (ADR-041 §3).
 *
 * Everything not listed here is session-only. A new /api route family needs a
 * decision in this file: until it is added, tokens get 403 SESSION_REQUIRED on it.
 */

/** First path segment after /api/ of every family a token may use, on any method. */
const ALLOWED_FAMILIES: ReadonlySet<string> = new Set([
  'areas',
  'attention',
  'budget',
  'budget-categories',
  'budget-lines',
  'budget-sources',
  'delete-impact',
  'diary-entries',
  'document-links',
  'history',
  'home',
  'household-item-categories',
  'household-items',
  'invoices',
  'milestones',
  'orientations',
  'paperless',
  'photos',
  'schedule',
  'search',
  'settings',
  'source-reports',
  'subsidy-programs',
  'timeline',
  'trades',
  'undo',
  'vendors',
  'work-items',
]);

/** Single routes a token may use, as `METHOD pattern`. */
const ALLOWED_ROUTES: ReadonlySet<string> = new Set([
  'GET /api/users',
  'GET /api/users/me',
  'GET /api/users/me/preferences',
  'PATCH /api/users/me/preferences',
  'DELETE /api/users/me/preferences/:key',
  'GET /api/backups',
  'GET /api/backups/scheduler-status',
]);

/** Route pattern without a trailing slash ('/api/users/' -> '/api/users'). */
export function normalizeRouteUrl(routeUrl: string): string {
  return routeUrl.length > 1 ? routeUrl.replace(/\/+$/, '') : routeUrl;
}

/** What an API token may call. Everything else is session-only (ADR-041 §3). HEAD counts as GET. */
export function isApiTokenRouteAllowed(method: string, routeUrl: string): boolean {
  const route = normalizeRouteUrl(routeUrl);
  const upperMethod = method.toUpperCase();
  const effectiveMethod = upperMethod === 'HEAD' ? 'GET' : upperMethod;

  if (ALLOWED_ROUTES.has(`${effectiveMethod} ${route}`)) {
    return true;
  }

  const segments = route.split('/');
  // ['', 'api', family, ...]
  if (segments[0] !== '' || segments[1] !== 'api' || segments.length < 3) {
    return false;
  }
  return ALLOWED_FAMILIES.has(segments[2] ?? '');
}
