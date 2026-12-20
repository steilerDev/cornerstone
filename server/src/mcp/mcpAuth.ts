import { OAUTH_ACCESS_TOKEN_PREFIX } from '../services/oauthTokenService.js';
import type { McpCaller, McpToolDefinition } from './types.js';

/** Scope named in the challenge of a request without a usable token. */
export const MCP_SCOPE_CHALLENGE = 'project';

const BEARER_PATTERN = /^bearer\s+(.+)$/i;

export function resourceMetadataUrl(issuer: string): string {
  return `${issuer}/.well-known/oauth-protected-resource/mcp`;
}

/**
 * Reads the Authorization header of a /mcp request. `sent` is true for `Bearer <value>` (any
 * value); a missing header or another scheme is not a sent token. `secret` is the value only
 * when it is a csat_ access token (a cst_ personal token is sent, but never valid here).
 */
export function readMcpBearer(header: string | undefined): {
  sent: boolean;
  secret: string | null;
} {
  const value = header === undefined ? undefined : BEARER_PATTERN.exec(header.trim())?.[1];
  if (value === undefined) return { sent: false, secret: null };
  return { sent: true, secret: value.startsWith(OAUTH_ACCESS_TOKEN_PREFIX) ? value : null };
}

export function invalidTokenChallenge(issuer: string, tokenSent: boolean): string {
  const metadata = `resource_metadata="${resourceMetadataUrl(issuer)}"`;
  const scope = `scope="${MCP_SCOPE_CHALLENGE}"`;
  return tokenSent
    ? `Bearer error="invalid_token", ${metadata}, ${scope}`
    : `Bearer ${metadata}, ${scope}`;
}

export function insufficientScopeChallenge(issuer: string): string {
  return `Bearer error="insufficient_scope", scope="project admin", resource_metadata="${resourceMetadataUrl(issuer)}"`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * True when a JSON-RPC request in the body (also inside a batch) is a tools/call of an admin-scope
 * tool that this caller could use with the admin scope: an admin user whose token lacks it.
 * Notifications (no id) are not requests and are ignored.
 */
export function needsAdminStepUp(
  body: unknown,
  getTool: (name: string) => McpToolDefinition | undefined,
  caller: Pick<McpCaller, 'role' | 'scopes'>,
): boolean {
  if (caller.role !== 'admin' || caller.scopes.includes('admin')) return false;
  const messages: unknown[] = Array.isArray(body) ? body : [body];
  return messages.some((message) => {
    if (!isPlainObject(message) || message.id === undefined) return false;
    if (message.method !== 'tools/call' || !isPlainObject(message.params)) return false;
    const name = message.params.name;
    if (typeof name !== 'string') return false;
    const tool = getTool(name);
    return (
      tool?.requiredScope === 'admin' &&
      (tool.requiredRoles === null || tool.requiredRoles.includes('admin'))
    );
  });
}
