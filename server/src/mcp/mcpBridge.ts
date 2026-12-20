import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from 'fastify';
import {
  createMcpHandler,
  isLegacyRequest,
  WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import type { AuthInfo, McpRequestContext } from '@modelcontextprotocol/server';
import { createMcpServer } from './mcpServer.js';
import type { McpCallContext } from './types.js';

const HOP_BY_HOP_RESPONSE_HEADERS = new Set(['content-length', 'transfer-encoding', 'connection']);

/** The only inbound headers the SDK sees: never cookie, authorization, the marker or the host. */
export const isForwardedHeader = (name: string): boolean =>
  name === 'content-type' || name === 'accept' || name.startsWith('mcp-');

export function toWebRequest(
  resource: string,
  headers: IncomingHttpHeaders,
  body: unknown,
): Request {
  const forwarded = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || !isForwardedHeader(name)) continue;
    for (const item of Array.isArray(value) ? value : [value]) forwarded.append(name, item);
  }
  return new Request(resource, { method: 'POST', headers: forwarded, body: JSON.stringify(body) });
}

export interface McpBridge {
  handle(webRequest: Request, body: unknown, ctx: McpCallContext): Promise<Response>;
  close(): Promise<void>;
}

const CALL_CONTEXT_KEY = 'mcpCallContext';

function authInfoOf(ctx: McpCallContext): AuthInfo {
  return {
    token: ctx.caller.token,
    clientId: ctx.caller.clientId,
    scopes: [...ctx.caller.scopes],
    extra: { [CALL_CONTEXT_KEY]: ctx },
  };
}

/**
 * Serves one request through the SDK, JSON responses only for both protocol eras: the modern
 * (2026-07-28) leg through createMcpHandler with `legacy: 'reject'`, 2025-era requests through a
 * per-request stateless transport in JSON mode (the handler's own legacy leg would answer SSE).
 */
export function createMcpBridge(app: FastifyInstance, log: FastifyBaseLogger): McpBridge {
  // SDK diagnostics can quote request content: only the error name goes to the log, at debug level
  const modern = createMcpHandler(
    (context: McpRequestContext) => {
      // `handle` always passes the auth info with the call context
      const ctx = context.authInfo!.extra![CALL_CONTEXT_KEY] as McpCallContext;
      return createMcpServer(app, ctx, context.era);
    },
    {
      legacy: 'reject',
      responseMode: 'json',
      maxSubscriptions: 0,
      keepAliveMs: 0,
      onerror: (err) => log.debug({ mcpSdkError: err.name }, 'MCP request rejected by the SDK'),
      logger: { warn: () => log.debug('MCP SDK warning') },
    },
  );

  return {
    async handle(webRequest, body, ctx) {
      const options = { parsedBody: body, authInfo: authInfoOf(ctx) };
      if (!(await isLegacyRequest(webRequest, body))) {
        return modern.fetch(webRequest, options);
      }
      const server = createMcpServer(app, ctx, 'legacy');
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      try {
        await server.connect(transport);
        const res = await transport.handleRequest(webRequest, options);
        const text = await res.text();
        return new Response(text, { status: res.status, headers: res.headers });
      } finally {
        await server.close();
      }
    },
    close: () => modern.close(),
  };
}

export async function sendWebResponse(reply: FastifyReply, res: Response): Promise<FastifyReply> {
  reply.status(res.status);
  res.headers.forEach((value, name) => {
    if (!HOP_BY_HOP_RESPONSE_HEADERS.has(name)) reply.header(name, value);
  });
  const text = await res.text();
  return text === '' ? reply.send() : reply.send(text);
}
