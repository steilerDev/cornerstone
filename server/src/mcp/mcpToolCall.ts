import type { FastifyInstance } from 'fastify';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { splitToolArguments } from './toolSchema.js';
import type { McpCallContext, McpEra, McpToolDefinition } from './types.js';

export interface InjectedResponse {
  statusCode: number;
  headers: Record<string, unknown>;
  body: string;
}

const TOOL_NAME_LOG_LIMIT = 64;

const PROBLEM_PHRASES = {
  'not-an-object': 'Arguments must be an object',
  'unknown-argument': 'Unknown arguments',
  'missing-path-param': 'Missing required arguments',
  'bad-path-param': 'Invalid path arguments',
} as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Query values as the strings a real request line carries; the route's own schema validates them. */
export function toInjectQuery(
  query: Readonly<Record<string, unknown>>,
): Record<string, string | string[]> {
  const asText = (value: unknown): string =>
    typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
  const result: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(query)) {
    result[name] = Array.isArray(value) ? value.map(asText) : asText(value);
  }
  return result;
}

function toolResult(payload: unknown, isError: boolean, structured: boolean): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    ...(structured && { structuredContent: payload as Record<string, unknown> }),
    ...(isError && { isError: true }),
  };
}

function errorResult(status: number | null, error: Record<string, unknown>): CallToolResult {
  return toolResult({ status, error }, true, true);
}

function mediaType(headers: Record<string, unknown>): string | undefined {
  const raw = headers['content-type'];
  if (typeof raw !== 'string') return undefined;
  return raw.split(';')[0]!.trim().toLowerCase();
}

function isJsonMediaType(type: string | undefined): boolean {
  return type === 'application/json' || (type?.endsWith('+json') ?? false);
}

/** Maps the answer of an internal route call to a tool result (ADR-043 §11). */
export function toCallToolResult(res: InjectedResponse, era: McpEra): CallToolResult {
  const type = mediaType(res.headers);
  const notJson = (): CallToolResult =>
    errorResult(res.statusCode, {
      code: 'NON_JSON_RESPONSE',
      message: `The route answered ${type ?? 'no content type'}, not JSON`,
    });

  const success = res.statusCode >= 200 && res.statusCode < 300;
  if (success && res.body === '') {
    return toolResult({ status: res.statusCode }, false, true);
  }

  let parsed: unknown;
  let parsable = false;
  if (isJsonMediaType(type)) {
    try {
      parsed = JSON.parse(res.body);
      parsable = true;
    } catch {
      parsable = false;
    }
  }
  if (!parsable) return notJson();

  if (success) {
    const structured = isPlainObject(parsed) || era === 'modern';
    return {
      content: [{ type: 'text', text: res.body }],
      ...(structured && { structuredContent: parsed as Record<string, unknown> }),
    };
  }

  const error = isPlainObject(parsed) ? parsed.error : undefined;
  if (
    !isPlainObject(error) ||
    typeof error.code !== 'string' ||
    typeof error.message !== 'string'
  ) {
    return notJson();
  }
  return errorResult(res.statusCode, {
    code: error.code,
    message: error.message,
    ...(error.details !== undefined && { details: error.details }),
  });
}

/** The one info line per tool call (AC 17): ids, tool name, status and duration. Never arguments. */
export function logToolCall(
  ctx: McpCallContext,
  toolName: string,
  status: number | null,
  durationMs: number,
  outcome?: 'unknown-tool' | 'invalid-arguments',
): void {
  ctx.log.info(
    {
      mcpTool: toolName.slice(0, TOOL_NAME_LOG_LIMIT),
      clientId: ctx.caller.clientId,
      grantId: ctx.caller.grantId,
      userId: ctx.caller.userId,
      status,
      durationMs,
      ...(outcome && { outcome }),
    },
    'MCP tool call',
  );
}

/**
 * Runs a tool call as an in-process request to the route the tool stands for. The inject headers
 * are built from scratch: the csat_ token (the /api hook validates it again) and the per-boot
 * dispatch marker, never anything the client sent.
 */
export async function dispatchToolCall(
  app: FastifyInstance,
  tool: McpToolDefinition,
  args: unknown,
  ctx: McpCallContext,
  era: McpEra,
): Promise<CallToolResult> {
  const startedAt = performance.now();
  const elapsed = (): number => Math.round(performance.now() - startedAt);

  const split = splitToolArguments(tool, args);
  if (!split.ok) {
    logToolCall(ctx, tool.name, null, elapsed(), 'invalid-arguments');
    const phrase = PROBLEM_PHRASES[split.problem];
    const message = split.names.length > 0 ? `${phrase}: ${split.names.join(', ')}` : phrase;
    return errorResult(400, {
      code: 'VALIDATION_ERROR',
      message,
      details: { problem: split.problem, arguments: split.names },
    });
  }

  const hasPayload = split.payload !== undefined;
  const res = await app.inject({
    method: split.method,
    url: split.url,
    query: toInjectQuery(split.query),
    headers: {
      authorization: `Bearer ${ctx.caller.token}`,
      [app.mcpDispatchMarker.header]: app.mcpDispatchMarker.value,
      ...(hasPayload && { 'content-type': 'application/json' }),
    },
    ...(hasPayload && { payload: JSON.stringify(split.payload) }),
    ...(ctx.caller.ip !== undefined && { remoteAddress: ctx.caller.ip }),
  });

  logToolCall(ctx, tool.name, res.statusCode, elapsed());
  return toCallToolResult(
    { statusCode: res.statusCode, headers: res.headers, body: res.body },
    era,
  );
}
