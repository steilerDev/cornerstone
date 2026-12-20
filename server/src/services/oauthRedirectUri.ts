import type { OAuthRedirectKind } from '@cornerstone/shared';

export const OAUTH_REDIRECT_URI_MAX_LENGTH = 2000;

/** WHATWG `hostname` keeps the brackets of an IPv6 literal. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost']);

const FORBIDDEN_SCHEMES: ReadonlySet<string> = new Set([
  'http',
  'https',
  'javascript',
  'data',
  'file',
  'vbscript',
  'about',
  'blob',
  'ws',
  'wss',
  'ftp',
]);

// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARS = /[\u0000-\u0020\u007f#]/;
const PRIVATE_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*$/;

/** Classifies a redirect URI per ADR-043 §4. Returns null when it is not acceptable. */
export function classifyRedirectUri(raw: unknown): { kind: OAuthRedirectKind; url: URL } | null {
  if (typeof raw !== 'string') return null;
  if (raw.length > OAUTH_REDIRECT_URI_MAX_LENGTH) return null;
  if (FORBIDDEN_CHARS.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '') return null;

  if (url.protocol === 'http:') {
    return LOOPBACK_HOSTS.has(url.hostname) ? { kind: 'loopback', url } : null;
  }
  if (url.protocol === 'https:') {
    return url.hostname === '' ? null : { kind: 'https', url };
  }
  const scheme = url.protocol.slice(0, -1);
  if (!PRIVATE_SCHEME_PATTERN.test(scheme) || FORBIDDEN_SCHEMES.has(scheme)) return null;
  return { kind: 'private-scheme', url };
}

/** A requested URI matches exactly, or as a loopback URI with any port. */
export function matchRegisteredRedirectUri(
  registered: readonly string[],
  requested: string,
): boolean {
  const req = classifyRedirectUri(requested);
  if (!req) return false;
  for (const candidate of registered) {
    if (candidate === requested) return true;
    if (req.kind !== 'loopback') continue;
    const reg = classifyRedirectUri(candidate);
    if (
      reg?.kind === 'loopback' &&
      reg.url.protocol === req.url.protocol &&
      reg.url.hostname === req.url.hostname &&
      reg.url.pathname === req.url.pathname &&
      reg.url.search === req.url.search
    ) {
      return true;
    }
  }
  return false;
}

/** What the consent page shows: the host, or the scheme of a private-scheme URI. */
export function redirectDisplay(raw: string): { kind: OAuthRedirectKind; display: string } {
  const classified = classifyRedirectUri(raw);
  if (!classified) {
    return { kind: 'private-scheme', display: '' };
  }
  const { kind, url } = classified;
  if (kind === 'private-scheme') {
    return { kind, display: url.protocol };
  }
  return { kind, display: url.host };
}

/** Appends parameters to a stored redirect URI, keeping its registered query as is. */
export function buildClientRedirect(
  redirectUri: string,
  params: Record<string, string | undefined>,
): string {
  const defined: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) defined[key] = value;
  }
  return `${redirectUri}${redirectUri.includes('?') ? '&' : '?'}${new URLSearchParams(defined).toString()}`;
}

/** Compares a `resource` parameter with the canonical resource (RFC 8707). */
export function resourceMatches(given: string, canonical: string): boolean {
  let a: URL;
  let b: URL;
  try {
    a = new URL(given);
    b = new URL(canonical);
  } catch {
    return false;
  }
  if (a.search !== '' || a.hash !== '' || given.includes('?') || given.includes('#')) return false;
  const strip = (p: string): string => (p.length > 1 ? p.replace(/\/$/, '') : p);
  return a.protocol === b.protocol && a.host === b.host && strip(a.pathname) === strip(b.pathname);
}
