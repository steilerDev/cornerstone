import { get, post, del } from './apiClient.js';
import type {
  OAuthAuthorizationRequestView,
  OAuthDecisionRequest,
  OAuthDecisionResponse,
  OAuthGrantListResponse,
} from '@cornerstone/shared';

/** Loads the pending authorization request the consent page shows. */
export function getAuthorizationRequest(id: string): Promise<OAuthAuthorizationRequestView> {
  return get<OAuthAuthorizationRequestView>(
    `/oauth/authorization-requests/${encodeURIComponent(id)}`,
  );
}

/** Saves the user's Allow or Deny; the response carries the URL to send the browser to. */
export function decideAuthorizationRequest(
  id: string,
  body: OAuthDecisionRequest,
): Promise<OAuthDecisionResponse> {
  return post<OAuthDecisionResponse>(
    `/oauth/authorization-requests/${encodeURIComponent(id)}/decision`,
    body,
  );
}

/** Lists the signed-in user's connected apps (newest first) and the MCP address. */
export function listOAuthGrants(): Promise<OAuthGrantListResponse> {
  return get<OAuthGrantListResponse>('/users/me/oauth-grants');
}

/** Revokes one connected app. */
export function revokeOAuthGrant(id: string): Promise<void> {
  return del<void>(`/users/me/oauth-grants/${encodeURIComponent(id)}`);
}
