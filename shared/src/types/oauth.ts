/**
 * OAuth authorization server types (ADR-043).
 * The MCP endpoint authenticates AI agents through OAuth 2.1 with PKCE.
 */

export const OAUTH_SCOPES = ['project', 'admin'] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

/** Maximum grants (connected apps) per user. */
export const OAUTH_GRANT_LIMIT = 20;

export const OAUTH_REDIRECT_KINDS = ['loopback', 'https', 'private-scheme'] as const;
export type OAuthRedirectKind = (typeof OAUTH_REDIRECT_KINDS)[number];

export const OAUTH_APPLICATION_TYPES = ['native', 'web'] as const;
export type OAuthApplicationType = (typeof OAUTH_APPLICATION_TYPES)[number];

export const OAUTH_DECISIONS = ['allow', 'deny'] as const;
export type OAuthDecision = (typeof OAUTH_DECISIONS)[number];

/** `error` values /oauth/authorize puts on the consent page URL (no redirect to the client). */
export const OAUTH_CONSENT_ERRORS = ['invalid_client', 'invalid_redirect_uri'] as const;
export type OAuthConsentError = (typeof OAUTH_CONSENT_ERRORS)[number];

export interface OAuthAuthorizationRequestView {
  id: string;
  client: {
    id: string;
    name: string | null;
    registeredAt: string;
    applicationType: OAuthApplicationType;
  };
  redirect: { kind: OAuthRedirectKind; display: string };
  requestedScopes: OAuthScope[];
  grantableScopes: OAuthScope[];
  expiresAt: string;
}

export interface OAuthDecisionRequest {
  decision: OAuthDecision;
  scopes?: OAuthScope[];
}

export interface OAuthDecisionResponse {
  redirectUrl: string;
}

export interface OAuthGrant {
  id: string;
  clientId: string;
  clientName: string | null;
  redirectDisplay: string;
  scopes: OAuthScope[];
  createdAt: string;
  lastUsedAt: string | null;
}

export interface OAuthGrantListResponse {
  grants: OAuthGrant[];
  limit: number;
  mcpUrl: string | null;
}
