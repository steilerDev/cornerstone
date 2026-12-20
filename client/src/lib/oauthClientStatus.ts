/** Marker shown beside every client name (#2422): names are self-declared. */
export const OAUTH_CLIENT_STATUSES = ['unverified'] as const;
export type OAuthClientStatus = (typeof OAUTH_CLIENT_STATUSES)[number];
