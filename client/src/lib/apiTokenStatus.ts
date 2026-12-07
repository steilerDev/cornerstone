/** Chip shown on a Settings › Account › API access row (#2394). */
export const API_TOKEN_STATUSES = ['expired'] as const;
export type ApiTokenStatus = (typeof API_TOKEN_STATUSES)[number];
