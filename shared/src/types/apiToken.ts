/**
 * Personal API token types (ADR-041).
 */

export const API_TOKEN_EXPIRY_DAYS = [30, 90, 365] as const;
export type ApiTokenExpiryDays = (typeof API_TOKEN_EXPIRY_DAYS)[number];

/** Maximum length of a token name, after trimming. */
export const API_TOKEN_NAME_MAX_LENGTH = 100;

/** Maximum number of tokens per user, expired ones included. */
export const API_TOKEN_LIMIT = 20;

export interface ApiToken {
  id: string;
  name: string;
  /** Last 4 characters of the secret. */
  hint: string;
  createdAt: string;
  /** null = no expiry. */
  expiresAt: string | null;
  /** Accurate to 5 minutes. */
  lastUsedAt: string | null;
  /** Evaluated on the server clock. */
  isExpired: boolean;
}

export interface ApiTokenListResponse {
  tokens: ApiToken[];
  limit: number;
}

export interface CreateApiTokenRequest {
  name: string;
  expiresInDays: ApiTokenExpiryDays | null;
}

export interface CreateApiTokenResponse {
  token: ApiToken;
  /** The full secret. Returned once, never stored. */
  secret: string;
}
