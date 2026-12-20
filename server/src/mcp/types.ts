import type { FastifyBaseLogger } from 'fastify';
import type { OAuthScope, UserRole } from '@cornerstone/shared';
import type { ToolExclusionReason } from './toolExclusions.js';

/** A JSON Schema node as Fastify route schemas write it (plain JSON data). */
export type JsonSchema = { readonly [keyword: string]: unknown };

export type ToolMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ToolHints {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export interface ToolCatalogEntry {
  /** One English line, agent-facing (not i18n). */
  readonly summary: string;
  readonly scope?: 'admin';
  /** Only values that differ from the method default. */
  readonly hints?: ToolHints;
  /** Required exactly when the route has no querystring and no body schema (rule S1). */
  readonly input?: 'none' | JsonSchema;
}

export interface ToolExclusion {
  readonly reason: ToolExclusionReason;
  readonly note: string;
}

export interface ToolInputSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, JsonSchema>>;
  readonly required: readonly string[];
  readonly additionalProperties: false;
}

export type ToolBodyMap =
  | { readonly kind: 'none' }
  | { readonly kind: 'flat'; readonly fields: readonly string[] }
  | { readonly kind: 'wrapped' };

export interface ToolInputMap {
  readonly path: readonly string[]; // in pattern order
  readonly query: readonly string[];
  readonly body: ToolBodyMap;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly title: string; // = summary
  readonly description: string;
  readonly inputSchema: ToolInputSchema;
  readonly annotations: Required<ToolHints>;
  readonly requiredScope: OAuthScope; // 'project' | 'admin'
  readonly requiredRoles: readonly UserRole[] | null; // null = any role
  readonly method: ToolMethod;
  readonly pattern: string; // '/api/work-items/:id'
  readonly key: string; // 'GET /api/work-items/:id'
  readonly inputMap: ToolInputMap;
}

/** What the collector keeps per route (raw schemas are deep-copied JSON). */
export interface CollectedRoute {
  readonly method: string; // upper case
  readonly pattern: string; // normalised, no trailing slash
  readonly key: string;
  readonly params?: JsonSchema;
  readonly querystring?: JsonSchema;
  readonly body?: JsonSchema;
  readonly requiredRoles: readonly UserRole[] | null;
}

export type RegistryProblemCode =
  | 'no-entry'
  | 'both-lists'
  | 'stale-entry'
  | 'unsupported-method'
  | 'bad-summary'
  | 'input-missing'
  | 'input-not-allowed'
  | 'bad-hints'
  | 'scope-mismatch'
  | 'bad-name'
  | 'duplicate-name'
  | 'schema-collision'
  | 'unsupported-schema'
  | 'policy-refused';

export interface RegistryProblem {
  readonly key: string; // 'METHOD /api/pattern'
  readonly code: RegistryProblemCode;
  readonly detail?: string;
}

/** The protocol era a request is served in: 2025 revisions (legacy) or 2026-07-28 (modern). */
export type McpEra = 'legacy' | 'modern';

/** The authenticated caller of one POST /mcp request. `token` is the csat_ secret: never logged. */
export interface McpCaller {
  readonly userId: string;
  /** Live role from the token validation, not the role at consent time. */
  readonly role: UserRole;
  readonly grantId: string;
  readonly clientId: string;
  readonly scopes: readonly OAuthScope[];
  readonly token: string;
  /** The client address (request.ip), carried to the dispatched route for its own rate limits. */
  readonly ip: string | undefined;
}

export interface McpCallContext {
  readonly caller: McpCaller;
  readonly log: Pick<FastifyBaseLogger, 'info'>;
}
