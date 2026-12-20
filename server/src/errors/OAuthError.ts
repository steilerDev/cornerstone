/** RFC 6749 / 7591 / 8707 protocol errors for /oauth/* (ADR-043 §3). */
export const OAUTH_PROTOCOL_ERRORS = [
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
] as const;

export type OAuthProtocolErrorCode = (typeof OAUTH_PROTOCOL_ERRORS)[number];

export interface OAuthProtocolErrorOptions {
  /** The failure counts on the shared failed-credential limiter. */
  countsAsFailure?: boolean;
  retryAfterSeconds?: number;
}

export class OAuthProtocolError extends Error {
  constructor(
    readonly error: OAuthProtocolErrorCode,
    readonly statusCode = 400,
    /** Fixed English text. Never echoes input or secrets. */
    readonly description?: string,
    readonly options: OAuthProtocolErrorOptions = {},
  ) {
    super(description ?? error);
    this.name = 'OAuthProtocolError';
  }
}
