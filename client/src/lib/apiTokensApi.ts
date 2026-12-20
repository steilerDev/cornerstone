import { get, post, del } from './apiClient.js';
import type {
  ApiTokenListResponse,
  CreateApiTokenRequest,
  CreateApiTokenResponse,
} from '@cornerstone/shared';

/** Lists the signed-in user's API tokens (newest first, expired ones included). */
export function listApiTokens(): Promise<ApiTokenListResponse> {
  return get<ApiTokenListResponse>('/users/me/api-tokens');
}

/** Creates a token. The response carries the secret once. */
export function createApiToken(body: CreateApiTokenRequest): Promise<CreateApiTokenResponse> {
  return post<CreateApiTokenResponse>('/users/me/api-tokens', body);
}

/** Revokes one token. */
export function revokeApiToken(id: string): Promise<void> {
  return del<void>(`/users/me/api-tokens/${encodeURIComponent(id)}`);
}
