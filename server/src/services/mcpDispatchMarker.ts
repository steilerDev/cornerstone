import { randomBytes, timingSafeEqual } from 'node:crypto';

/** Header the MCP endpoint sets on its internal dispatch of a tool call to /api (ADR-043). */
export const MCP_DISPATCH_HEADER = 'x-cornerstone-mcp-dispatch';

export interface McpDispatchMarker {
  readonly header: typeof MCP_DISPATCH_HEADER;
  /** 64 hex chars from randomBytes(32); per boot; never logged. */
  readonly value: string;
  /** Constant-time; false for undefined, arrays, or a different length. */
  matches(headerValue: string | string[] | undefined): boolean;
}

export function createDispatchMarker(): McpDispatchMarker {
  const value = randomBytes(32).toString('hex');
  const expected = Buffer.from(value);
  return {
    header: MCP_DISPATCH_HEADER,
    value,
    matches(headerValue) {
      if (typeof headerValue !== 'string') return false;
      const given = Buffer.from(headerValue);
      if (given.length !== expected.length) return false;
      return timingSafeEqual(given, expected);
    },
  };
}
