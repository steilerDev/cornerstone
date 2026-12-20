import type { FastifyInstance } from 'fastify';
import { ProtocolError, ProtocolErrorCode, Server } from '@modelcontextprotocol/server';
import {
  decodeToolCursor,
  encodeToolCursor,
  TOOLS_PAGE_SIZE,
  visibleSetHash,
} from './mcpCursor.js';
import { dispatchToolCall, logToolCall } from './mcpToolCall.js';
import { isToolVisible } from './toolRegistry.js';
import type { McpCallContext, McpEra } from './types.js';

const TOOLS_LIST_TTL_MS = 300_000;

/**
 * One MCP server instance for one request: `tools/list` and `tools/call` over the tool registry,
 * filtered by the caller's scopes and live role. A tool the caller cannot see answers like an
 * unknown tool.
 */
export function createMcpServer(app: FastifyInstance, ctx: McpCallContext, era: McpEra): Server {
  const server = new Server(
    { name: 'cornerstone', version: process.env.APP_VERSION ?? '0.0.0' },
    {
      capabilities: { tools: {} },
      cacheHints: { 'tools/list': { ttlMs: TOOLS_LIST_TTL_MS, cacheScope: 'private' } },
    },
  );
  const viewer = { scopes: ctx.caller.scopes, role: ctx.caller.role };

  server.setRequestHandler('tools/list', async (request) => {
    const visible = app.mcpTools.list().filter((tool) => isToolVisible(tool, viewer));
    const hash = visibleSetHash(visible.map((tool) => tool.name));
    const cursor = request.params?.cursor;
    let offset = 0;
    if (cursor !== undefined) {
      const decoded = decodeToolCursor(cursor, hash, visible.length);
      if (decoded === null) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Invalid cursor');
      }
      offset = decoded;
    }
    const end = offset + TOOLS_PAGE_SIZE;
    return {
      tools: visible.slice(offset, end).map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema as unknown as Record<string, unknown> & { type: 'object' },
        annotations: { ...tool.annotations },
      })),
      ...(end < visible.length && { nextCursor: encodeToolCursor(end, hash) }),
    };
  });

  server.setRequestHandler('tools/call', async (request) => {
    const { name, arguments: args } = request.params;
    const tool = app.mcpTools.get(name);
    if (!tool || !isToolVisible(tool, viewer)) {
      logToolCall(ctx, name, null, 0, 'unknown-tool');
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool: ${name}`);
    }
    return dispatchToolCall(app, tool, args, ctx, era);
  });

  return server;
}
