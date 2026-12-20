import { describe, it, expect } from '@jest/globals';
import {
  classifyRedirectUri,
  matchRegisteredRedirectUri,
  redirectDisplay,
  buildClientRedirect,
  resourceMatches,
  OAUTH_REDIRECT_URI_MAX_LENGTH,
} from './oauthRedirectUri.js';

const kindOf = (raw: unknown) => classifyRedirectUri(raw)?.kind ?? null;

describe('classifyRedirectUri', () => {
  it('accepts loopback http on 127.0.0.1, localhost and [::1], with and without a port', () => {
    expect(kindOf('http://127.0.0.1:8080/cb')).toBe('loopback');
    expect(kindOf('http://localhost:3000/callback')).toBe('loopback');
    expect(kindOf('http://[::1]:9000/cb')).toBe('loopback');
    expect(kindOf('http://[::1]/cb')).toBe('loopback');
    expect(kindOf('http://127.0.0.1/cb')).toBe('loopback');
  });

  it('accepts https and keeps a registered query', () => {
    expect(kindOf('https://app.example.com/cb')).toBe('https');
    expect(kindOf('https://app.example.com/cb?tenant=1')).toBe('https');
  });

  it('accepts a private (reverse-domain) scheme', () => {
    expect(kindOf('com.example.app:/callback')).toBe('private-scheme');
    expect(kindOf('myapp://cb')).toBe('private-scheme');
  });

  // Mutation caught: allowing http on a non-loopback host (token interception).
  it('rejects http on a non-loopback host, including look-alikes', () => {
    expect(kindOf('http://cornerstone.example.com/cb')).toBeNull();
    expect(kindOf('http://127.0.0.1.example.com/cb')).toBeNull();
    expect(kindOf('http://0.0.0.0/cb')).toBeNull();
  });

  // Mutation caught: dropping a scheme from the deny set.
  it.each(['javascript', 'data', 'file', 'vbscript', 'about', 'blob', 'ws', 'wss', 'ftp'])(
    'rejects the forbidden scheme %s',
    (scheme) => {
      expect(kindOf(`${scheme}:/x`)).toBeNull();
      expect(kindOf(`${scheme}://x/y`)).toBeNull();
    },
  );

  it('rejects non-strings and unparsable values', () => {
    expect(kindOf(undefined)).toBeNull();
    expect(kindOf(null)).toBeNull();
    expect(kindOf(42)).toBeNull();
    expect(kindOf({})).toBeNull();
    expect(kindOf('')).toBeNull();
    expect(kindOf('not a uri')).toBeNull();
    expect(kindOf('/relative/path')).toBeNull();
  });

  it('rejects userinfo', () => {
    expect(kindOf('https://user@app.example.com/cb')).toBeNull();
    expect(kindOf('https://user:pw@app.example.com/cb')).toBeNull();
    expect(kindOf('http://u@127.0.0.1/cb')).toBeNull();
  });

  it('rejects any fragment, even a lone #', () => {
    expect(kindOf('https://app.example.com/cb#')).toBeNull();
    expect(kindOf('https://app.example.com/cb#frag')).toBeNull();
  });

  it('rejects whitespace and control characters', () => {
    expect(kindOf('https://app.example.com/c b')).toBeNull();
    expect(kindOf('https://app.example.com/c\tb')).toBeNull();
    expect(kindOf('https://app.example.com/c\nb')).toBeNull();
    expect(kindOf('https://app.example.com/c\u0000b')).toBeNull();
    expect(kindOf('https://app.example.com/c\u007fb')).toBeNull();
    expect(kindOf(' https://app.example.com/cb')).toBeNull();
  });

  // Mutation caught: > vs >= on the length limit.
  it('accepts 2000 characters and rejects 2001', () => {
    const base = 'https://app.example.com/';
    const ok = base + 'a'.repeat(OAUTH_REDIRECT_URI_MAX_LENGTH - base.length);
    expect(ok).toHaveLength(2000);
    expect(kindOf(ok)).toBe('https');
    expect(kindOf(ok + 'a')).toBeNull();
  });

  it('rejects an invalid private scheme and an https URL with no host at all', () => {
    expect(kindOf('https:')).toBeNull();
    expect(kindOf('1app://cb')).toBeNull();
  });
});

describe('matchRegisteredRedirectUri', () => {
  it('matches an exact registered URI', () => {
    expect(
      matchRegisteredRedirectUri(['https://app.example.com/cb'], 'https://app.example.com/cb'),
    ).toBe(true);
    expect(matchRegisteredRedirectUri(['com.example.app:/cb'], 'com.example.app:/cb')).toBe(true);
  });

  it('refuses a different path, query, host or scheme', () => {
    const reg = ['https://app.example.com/cb'];
    expect(matchRegisteredRedirectUri(reg, 'https://app.example.com/cb2')).toBe(false);
    expect(matchRegisteredRedirectUri(reg, 'https://app.example.com/cb?x=1')).toBe(false);
    expect(matchRegisteredRedirectUri(reg, 'https://evil.example.com/cb')).toBe(false);
    expect(matchRegisteredRedirectUri(reg, 'https://app.example.com:8443/cb')).toBe(false);
  });

  it('ignores the port for a loopback request (RFC 8252 7.3)', () => {
    expect(matchRegisteredRedirectUri(['http://127.0.0.1/cb'], 'http://127.0.0.1:54321/cb')).toBe(
      true,
    );
    expect(
      matchRegisteredRedirectUri(['http://127.0.0.1:1234/cb'], 'http://127.0.0.1:54321/cb'),
    ).toBe(true);
    expect(matchRegisteredRedirectUri(['http://[::1]/cb'], 'http://[::1]:5555/cb')).toBe(true);
    expect(matchRegisteredRedirectUri(['http://localhost/cb'], 'http://localhost:5555/cb')).toBe(
      true,
    );
  });

  // Mutation caught: loosening the loopback match to ignore host, path or query.
  it('still requires host, path, query and scheme to match for loopback', () => {
    const reg = ['http://127.0.0.1/cb'];
    expect(matchRegisteredRedirectUri(reg, 'http://localhost:5555/cb')).toBe(false);
    expect(matchRegisteredRedirectUri(reg, 'http://127.0.0.1:5555/other')).toBe(false);
    expect(matchRegisteredRedirectUri(reg, 'http://127.0.0.1:5555/cb?x=1')).toBe(false);
  });

  it('does not port-ignore for https even if registered without a port', () => {
    expect(
      matchRegisteredRedirectUri(['https://app.example.com/cb'], 'https://app.example.com:444/cb'),
    ).toBe(false);
  });

  it('does not port-ignore when the registered URI is not loopback', () => {
    expect(matchRegisteredRedirectUri(['https://127.0.0.1/cb'], 'http://127.0.0.1:5555/cb')).toBe(
      false,
    );
  });

  it('refuses an unacceptable requested URI and an empty registration', () => {
    expect(matchRegisteredRedirectUri(['javascript:/x'], 'javascript:/x')).toBe(false);
    expect(matchRegisteredRedirectUri([], 'https://app.example.com/cb')).toBe(false);
    expect(matchRegisteredRedirectUri(['https://app.example.com/cb'], 'junk')).toBe(false);
  });
});

describe('redirectDisplay', () => {
  it('shows host (with port) for loopback and https', () => {
    expect(redirectDisplay('http://127.0.0.1:8080/cb')).toEqual({
      kind: 'loopback',
      display: '127.0.0.1:8080',
    });
    expect(redirectDisplay('https://app.example.com/cb')).toEqual({
      kind: 'https',
      display: 'app.example.com',
    });
  });

  it('shows the scheme for a private scheme', () => {
    expect(redirectDisplay('com.example.app:/cb')).toEqual({
      kind: 'private-scheme',
      display: 'com.example.app:',
    });
  });

  it('gives an empty private-scheme display for an unacceptable URI', () => {
    expect(redirectDisplay('javascript:/x')).toEqual({ kind: 'private-scheme', display: '' });
  });
});

describe('buildClientRedirect', () => {
  it('appends with ? when the URI has no query', () => {
    expect(
      buildClientRedirect('https://app.example.com/cb', {
        code: 'abc',
        iss: 'https://cornerstone.example.com',
      }),
    ).toBe('https://app.example.com/cb?code=abc&iss=https%3A%2F%2Fcornerstone.example.com');
  });

  it('keeps the registered query and appends with &', () => {
    expect(buildClientRedirect('https://app.example.com/cb?tenant=1', { code: 'abc' })).toBe(
      'https://app.example.com/cb?tenant=1&code=abc',
    );
  });

  it('percent-encodes state and omits undefined parameters', () => {
    const url = new URL(
      buildClientRedirect('https://app.example.com/cb', {
        state: 'a b&c=d#e',
        code: undefined,
        iss: 'x',
      }),
    );
    expect(url.searchParams.get('state')).toBe('a b&c=d#e');
    expect(url.searchParams.has('code')).toBe(false);
    expect(url.searchParams.get('iss')).toBe('x');
    expect(url.hash).toBe('');
  });

  it('works for private schemes', () => {
    expect(buildClientRedirect('com.example.app:/cb', { error: 'access_denied' })).toBe(
      'com.example.app:/cb?error=access_denied',
    );
  });
});

describe('resourceMatches', () => {
  const canonical = 'https://cornerstone.example.com/mcp';

  it('matches the canonical resource, host case-insensitively, with one trailing slash', () => {
    expect(resourceMatches('https://cornerstone.example.com/mcp', canonical)).toBe(true);
    expect(resourceMatches('https://CORNERSTONE.example.com/mcp', canonical)).toBe(true);
    expect(resourceMatches('https://cornerstone.example.com/mcp/', canonical)).toBe(true);
  });

  // Mutation caught: ignoring a query/fragment (RFC 8707 forbids them).
  it('refuses a query, a fragment (even empty) and a different path, host, scheme or port', () => {
    expect(resourceMatches('https://cornerstone.example.com/mcp?x=1', canonical)).toBe(false);
    expect(resourceMatches('https://cornerstone.example.com/mcp?', canonical)).toBe(false);
    expect(resourceMatches('https://cornerstone.example.com/mcp#', canonical)).toBe(false);
    expect(resourceMatches('https://cornerstone.example.com/mcp#x', canonical)).toBe(false);
    expect(resourceMatches('https://cornerstone.example.com/other', canonical)).toBe(false);
    expect(resourceMatches('https://other.example.com/mcp', canonical)).toBe(false);
    expect(resourceMatches('http://cornerstone.example.com/mcp', canonical)).toBe(false);
    expect(resourceMatches('https://cornerstone.example.com:8443/mcp', canonical)).toBe(false);
    expect(resourceMatches('https://cornerstone.example.com/mcp//', canonical)).toBe(false);
  });

  it('refuses unparsable values on either side', () => {
    expect(resourceMatches('not a url', canonical)).toBe(false);
    expect(resourceMatches(canonical, 'not a url')).toBe(false);
  });

  it('handles a root-path canonical without stripping it to empty', () => {
    expect(
      resourceMatches('https://cornerstone.example.com/', 'https://cornerstone.example.com'),
    ).toBe(true);
  });
});
