import { describe, it, expect } from '@jest/globals';
import { OAuthProtocolError, OAUTH_PROTOCOL_ERRORS } from './OAuthError.js';

describe('OAuthProtocolError', () => {
  it('defaults to status 400, no description, empty options; message is the code', () => {
    const err = new OAuthProtocolError('invalid_request');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('OAuthProtocolError');
    expect(err.error).toBe('invalid_request');
    expect(err.statusCode).toBe(400);
    expect(err.description).toBeUndefined();
    expect(err.options).toEqual({});
    expect(err.message).toBe('invalid_request');
  });

  it('carries status, description and options; message is the description', () => {
    const err = new OAuthProtocolError('temporarily_unavailable', 429, 'Slow down', {
      countsAsFailure: true,
      retryAfterSeconds: 3600,
    });
    expect(err.statusCode).toBe(429);
    expect(err.description).toBe('Slow down');
    expect(err.message).toBe('Slow down');
    expect(err.options).toEqual({ countsAsFailure: true, retryAfterSeconds: 3600 });
  });

  it('lists the 11 protocol error codes', () => {
    expect([...OAUTH_PROTOCOL_ERRORS]).toEqual([
      'invalid_request',
      'invalid_client',
      'invalid_grant',
      'unsupported_grant_type',
      'invalid_scope',
      'unauthorized_client',
      'invalid_target',
      'invalid_redirect_uri',
      'invalid_client_metadata',
      'temporarily_unavailable',
      'server_error',
    ]);
  });
});
