import { describe, it, expect } from '@jest/globals';
import {
  OAUTH_SCOPES,
  OAUTH_GRANT_LIMIT,
  OAUTH_REDIRECT_KINDS,
  OAUTH_APPLICATION_TYPES,
  OAUTH_DECISIONS,
  OAUTH_CONSENT_ERRORS,
} from './oauth.js';

describe('OAuth shared constants', () => {
  // Mutation caught: reordering scopes breaks canonical order used by normalizeScopes.
  it('lists the scopes in canonical order', () => {
    expect([...OAUTH_SCOPES]).toEqual(['project', 'admin']);
  });

  // Mutation caught: changing the per-user limit.
  it('limits a user to 20 connected apps', () => {
    expect(OAUTH_GRANT_LIMIT).toBe(20);
  });

  it('lists redirect kinds, application types, decisions and consent errors', () => {
    expect([...OAUTH_REDIRECT_KINDS]).toEqual(['loopback', 'https', 'private-scheme']);
    expect([...OAUTH_APPLICATION_TYPES]).toEqual(['native', 'web']);
    expect([...OAUTH_DECISIONS]).toEqual(['allow', 'deny']);
    expect([...OAUTH_CONSENT_ERRORS]).toEqual(['invalid_client', 'invalid_redirect_uri']);
  });
});
