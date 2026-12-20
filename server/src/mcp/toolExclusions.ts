import type { ToolExclusion } from './types.js';

export const TOOL_EXCLUSION_REASONS = [
  'file-transfer',
  'session-only',
  'auth-flow',
  'infrastructure',
] as const;
export type ToolExclusionReason = (typeof TOOL_EXCLUSION_REASONS)[number];

/** Routes that are deliberately not MCP tools, with the reason (ADR-043 §11). */
export const TOOL_EXCLUSIONS: Readonly<Record<string, ToolExclusion>> = Object.freeze({
  // file-transfer: the route moves file bytes (multipart upload or binary download); MCP carries no bytes.
  'GET /api/paperless/documents/:id/preview': {
    reason: 'file-transfer',
    note: 'Streams the document PDF or original file',
  },
  'GET /api/paperless/documents/:id/thumb': {
    reason: 'file-transfer',
    note: 'Streams the document thumbnail image',
  },
  'POST /api/paperless/documents': {
    reason: 'file-transfer',
    note: 'Multipart PDF upload to Paperless-ngx',
  },
  'POST /api/photos': { reason: 'file-transfer', note: 'Multipart photo upload' },
  'GET /api/photos/:id/file': { reason: 'file-transfer', note: 'Streams the photo image' },
  'GET /api/photos/:id/thumbnail': {
    reason: 'file-transfer',
    note: 'Streams the photo thumbnail image',
  },
  'PUT /api/photos/:id/annotation': {
    reason: 'file-transfer',
    note: 'Multipart upload of the annotated image',
  },
  // session-only: credentials and the own account (ADR-043 §8 never list).
  'GET /api/backups/:filename/download': {
    reason: 'session-only',
    note: 'Backup download: file bytes and the whole household data',
  },
  'POST /api/backups/upload': { reason: 'session-only', note: 'Backup upload: raw archive body' },
  'GET /api/oauth/authorization-requests/:id': {
    reason: 'session-only',
    note: 'OAuth consent view; an agent must not see or approve its own consent',
  },
  'POST /api/oauth/authorization-requests/:id/decision': {
    reason: 'session-only',
    note: 'OAuth consent decision; an agent must not approve itself',
  },
  'PATCH /api/users/me': { reason: 'session-only', note: 'Own account edit' },
  'POST /api/users/me/password': { reason: 'session-only', note: 'Own password change' },
  'GET /api/users/me/api-tokens': { reason: 'session-only', note: 'Personal API token management' },
  'POST /api/users/me/api-tokens': {
    reason: 'session-only',
    note: 'Personal API token management',
  },
  'DELETE /api/users/me/api-tokens/:id': {
    reason: 'session-only',
    note: 'Personal API token management',
  },
  'GET /api/users/me/dav/profile': {
    reason: 'session-only',
    note: 'DAV configuration profile download (carries the DAV token)',
  },
  'GET /api/users/me/dav/token': { reason: 'session-only', note: 'DAV token management' },
  'POST /api/users/me/dav/token': { reason: 'session-only', note: 'DAV token management' },
  'DELETE /api/users/me/dav/token': { reason: 'session-only', note: 'DAV token management' },
  'GET /api/users/me/oauth-grants': {
    reason: 'session-only',
    note: 'Connected apps (own OAuth grants)',
  },
  'DELETE /api/users/me/oauth-grants/:id': {
    reason: 'session-only',
    note: 'Connected apps (own OAuth grants)',
  },
  // auth-flow: sign-in and session handling.
  'GET /api/auth/me': { reason: 'auth-flow', note: 'Session probe of the web app' },
  'POST /api/auth/login': { reason: 'auth-flow', note: 'Local sign-in' },
  'POST /api/auth/logout': { reason: 'auth-flow', note: 'Ends the browser session' },
  'GET /api/auth/oidc/callback': { reason: 'auth-flow', note: 'OIDC redirect target' },
  'GET /api/auth/oidc/login': { reason: 'auth-flow', note: 'Starts the OIDC redirect' },
  'POST /api/auth/setup': { reason: 'auth-flow', note: 'First admin set-up' },
  // infrastructure: probes for the container runtime.
  'GET /api/health': { reason: 'infrastructure', note: 'Liveness probe' },
  'GET /api/health/ready': { reason: 'infrastructure', note: 'Readiness probe' },
});
