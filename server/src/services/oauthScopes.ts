import { OAUTH_SCOPES } from '@cornerstone/shared';
import type { OAuthScope } from '@cornerstone/shared';

function isScope(value: string): value is OAuthScope {
  return (OAUTH_SCOPES as readonly string[]).includes(value);
}

/** Parses a `scope` request parameter. Blank or missing gives []. Unknown values give 'invalid'. */
export function parseScopeParam(raw: string | undefined): OAuthScope[] | 'invalid' {
  if (raw === undefined) return [];
  const trimmed = raw.trim();
  if (trimmed === '') return [];
  const parts = trimmed.split(/ +/);
  const scopes: OAuthScope[] = [];
  for (const part of parts) {
    if (!isScope(part)) return 'invalid';
    scopes.push(part);
  }
  return normalizeScopes(scopes);
}

/** Dedupes and puts scopes in canonical order. */
export function normalizeScopes(scopes: Iterable<OAuthScope>): OAuthScope[] {
  const set = new Set(scopes);
  return OAUTH_SCOPES.filter((s) => set.has(s));
}

export function formatScopes(scopes: readonly OAuthScope[]): string {
  return scopes.join(' ');
}

/** Reads a stored scope string. Unknown values are dropped. */
export function parseStoredScopes(stored: string): OAuthScope[] {
  return normalizeScopes(stored.split(/ +/).filter(isScope));
}

export function intersectScopes(a: readonly OAuthScope[], b: readonly OAuthScope[]): OAuthScope[] {
  const bSet = new Set(b);
  return normalizeScopes(a.filter((s) => bSet.has(s)));
}
