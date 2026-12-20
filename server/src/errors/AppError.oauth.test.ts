import { describe, it, expect } from '@jest/globals';
import {
  AppError,
  OAuthRequestNotFoundError,
  OAuthGrantLimitReachedError,
  OAuthInsufficientScopeError,
} from './AppError.js';

describe('OAuth AppError subclasses', () => {
  it('OAuthRequestNotFoundError is a 404 with OAUTH_REQUEST_NOT_FOUND', () => {
    const err = new OAuthRequestNotFoundError();
    expect(err).toBeInstanceOf(AppError);
    expect(err.name).toBe('OAuthRequestNotFoundError');
    expect(err.code).toBe('OAUTH_REQUEST_NOT_FOUND');
    expect(err.statusCode).toBe(404);
    expect(err.message).toBe('Authorization request not found');
  });

  it('OAuthGrantLimitReachedError is a 409 carrying the limit in details', () => {
    const err = new OAuthGrantLimitReachedError(20);
    expect(err).toBeInstanceOf(AppError);
    expect(err.name).toBe('OAuthGrantLimitReachedError');
    expect(err.code).toBe('OAUTH_GRANT_LIMIT_REACHED');
    expect(err.statusCode).toBe(409);
    expect(err.details).toEqual({ limit: 20 });
  });

  it('OAuthInsufficientScopeError is a 403 with OAUTH_INSUFFICIENT_SCOPE', () => {
    const err = new OAuthInsufficientScopeError();
    expect(err).toBeInstanceOf(AppError);
    expect(err.name).toBe('OAuthInsufficientScopeError');
    expect(err.code).toBe('OAUTH_INSUFFICIENT_SCOPE');
    expect(err.statusCode).toBe(403);
  });
});
