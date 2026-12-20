import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { MCP_DISPATCH_HEADER } from '../services/mcpDispatchMarker.js';

/**
 * True for an internal tool-call request: the header carries this boot's dispatch marker. Fastify's
 * own request log lines (they print the URL, which holds the tool arguments) are off for these.
 * Matching the value, not just the header, means an outside request cannot switch off its own logs.
 * False before the auth plugin decorated the marker.
 */
export function isMcpDispatchRequest(app: FastifyInstance, headers: IncomingHttpHeaders): boolean {
  return (
    app.hasDecorator('mcpDispatchMarker') &&
    app.mcpDispatchMarker.matches(headers[MCP_DISPATCH_HEADER])
  );
}
