/**
 * Tests of the MCP log rules (#2424, ADR-043 §10, AC 17): the predicate that switches off request
 * logging for dispatched tool calls, and a full-app capture of everything the logger wrote during
 * tool calls, including a route error. Synthetic data only.
 */
import { jest, describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Writable } from 'node:stream';
import * as realFastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { createDispatchMarker, MCP_DISPATCH_HEADER } from '../services/mcpDispatchMarker.js';

let logStream: Writable | null = null;
jest.unstable_mockModule('fastify', () => ({
  ...realFastify,
  default: (opts: FastifyServerOptions) => {
    const logger = logStream
      ? { ...(opts.logger as object), level: 'info', stream: logStream }
      : opts.logger;
    return realFastify.default({ ...opts, logger } as FastifyServerOptions);
  },
}));
/** A parsed JSON response; the shape is asserted per test. */
type Json = ReturnType<typeof JSON.parse>;

const { isMcpDispatchRequest } = await import('./mcpLogging.js');
const { startOAuthApp, createUserWithSession, seedAccessToken, mcpPost, nextIp } =
  await import('../test-helpers/oauthFlow.js');
type OAuthTestApp = Awaited<ReturnType<typeof startOAuthApp>>;

describe('isMcpDispatchRequest', () => {
  const marker = createDispatchMarker();
  const appWith = (decorated: boolean): FastifyInstance =>
    ({
      hasDecorator: (name: string) => decorated && name === 'mcpDispatchMarker',
      mcpDispatchMarker: marker,
    }) as unknown as FastifyInstance;

  it('is true for the header carrying this boot marker', () => {
    expect(isMcpDispatchRequest(appWith(true), { [MCP_DISPATCH_HEADER]: marker.value })).toBe(true);
  });

  it.each([
    ['no header', {}],
    ['an empty value', { [MCP_DISPATCH_HEADER]: '' }],
    ['a guessed value', { [MCP_DISPATCH_HEADER]: 'a'.repeat(64) }],
    ['a value of another length', { [MCP_DISPATCH_HEADER]: marker.value.slice(1) }],
    ['a repeated header', { [MCP_DISPATCH_HEADER]: [marker.value, marker.value] }],
    ['the value under another header name', { 'x-other': marker.value }],
  ])(
    'is false for %s, so an outside request cannot switch its own log lines off',
    (_name, headers) => {
      expect(isMcpDispatchRequest(appWith(true), headers)).toBe(false);
    },
  );

  it('is false before the auth plugin decorated the marker', () => {
    expect(isMcpDispatchRequest(appWith(false), { [MCP_DISPATCH_HEADER]: marker.value })).toBe(
      false,
    );
  });
});

describe('what the logger writes during MCP tool calls', () => {
  const SENTINEL_VALUE = 'SENTINEL-VALUE-7f3a91';
  const SENTINEL_NAME = 'SENTINEL_ARG_NAME_c0de';
  const lines: string[] = [];
  let t: OAuthTestApp;
  let app: FastifyInstance;
  let token: string;
  let userId: string;
  let grantId: string;
  let clientId: string;

  const parsed = (): Array<Json> => lines.map((line) => JSON.parse(line));
  const callTool = (name: string, args: unknown, remoteAddress = nextIp()) =>
    mcpPost(app, {
      token,
      remoteAddress,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    });
  const toolCallLines = () => parsed().filter((entry) => entry.msg === 'MCP tool call');

  beforeAll(async () => {
    logStream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(...chunk.toString().split('\n').filter(Boolean));
        cb();
      },
    });
    t = await startOAuthApp();
    app = t.app;
    const user = await createUserWithSession(app, 'mcp-logs@example.com', 'admin');
    const seeded = seedAccessToken(app, user.id, { scope: 'project admin' });
    token = seeded.secret;
    userId = user.id;
    grantId = seeded.grantId;
    clientId = seeded.clientId;
  });

  afterAll(async () => {
    await t.close();
    logStream = null;
  });

  it('writes one MCP tool call line with ids, tool name, status and duration, and nothing of the arguments', async () => {
    lines.length = 0;
    const res = await callTool('get_history', { q: SENTINEL_VALUE, pageSize: 3 });
    expect(res.statusCode).toBe(200);
    const entries = toolCallLines();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      msg: 'MCP tool call',
      level: 30,
      mcpTool: 'get_history',
      clientId,
      grantId,
      userId,
      status: 200,
    });
    expect(typeof entries[0]!.durationMs).toBe('number');
    expect(entries[0]!.durationMs).toBeGreaterThanOrEqual(0);
    expect(lines.join('\n')).not.toContain(SENTINEL_VALUE);
  });

  it('writes no request line for the dispatched route, but one for the /mcp request itself', async () => {
    lines.length = 0;
    await callTool('get_history', { q: SENTINEL_VALUE });
    const requestLines = parsed().filter(
      (entry) => entry.msg === 'incoming request' || entry.msg === 'request completed',
    );
    const urls = requestLines.map((entry) => entry.req?.url ?? entry.res?.url);
    expect(requestLines.some((entry) => entry.req?.url === '/mcp')).toBe(true);
    expect(urls.filter((url) => typeof url === 'string' && url.startsWith('/api/'))).toEqual([]);
    expect(lines.join('\n')).not.toContain('/api/history');
  });

  it('still logs an outside request that carries a guessed dispatch marker', async () => {
    lines.length = 0;
    const res = await app.inject({
      method: 'GET',
      url: '/api/users/me',
      remoteAddress: nextIp(),
      headers: { [MCP_DISPATCH_HEADER]: 'f'.repeat(64) },
    });
    expect(res.statusCode).toBe(401);
    expect(
      parsed().some(
        (entry) => entry.msg === 'incoming request' && entry.req?.url === '/api/users/me',
      ),
    ).toBe(true);
  });

  it('keeps the token, the marker value and the Authorization header out of every line', async () => {
    lines.length = 0;
    await callTool('get_config', {});
    await callTool('no_such_tool', {});
    await callTool('get_work_items_by_id', { id: SENTINEL_VALUE });
    const output = lines.join('\n');
    expect(output).not.toContain(token);
    expect(output).not.toContain(app.mcpDispatchMarker.value);
    expect(output.toLowerCase()).not.toContain('authorization');
    expect(output).not.toContain(SENTINEL_VALUE);
  });

  it('logs an unknown tool with status null and zero duration', async () => {
    lines.length = 0;
    await callTool('no_such_tool', { secret: SENTINEL_VALUE });
    const entries = toolCallLines();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      mcpTool: 'no_such_tool',
      status: null,
      durationMs: 0,
      outcome: 'unknown-tool',
      userId,
    });
    expect(lines.join('\n')).not.toContain(SENTINEL_VALUE);
  });

  it('logs rejected arguments by outcome only, never their names or values', async () => {
    lines.length = 0;
    const res = await callTool('get_work_items_by_id', { id: SENTINEL_VALUE, [SENTINEL_NAME]: 1 });
    expect(JSON.parse(res.body).result.structuredContent.error.details.problem).toBe(
      'unknown-argument',
    );
    const entries = toolCallLines();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ status: null, outcome: 'invalid-arguments' });
    expect(lines.join('\n')).not.toContain(SENTINEL_NAME);
    expect(lines.join('\n')).not.toContain(SENTINEL_VALUE);
  });

  it('truncates a very long client-supplied tool name in the log line', async () => {
    lines.length = 0;
    await callTool('x'.repeat(500), {});
    expect(toolCallLines()[0]!.mcpTool).toBe('x'.repeat(64));
  });

  it('logs a route error with the status, but never the argument values or secrets', async () => {
    const raw = (app.db as unknown as { $client: { exec(sql: string): void } }).$client;
    raw.exec(
      "CREATE TRIGGER mcp_log_test_fail BEFORE INSERT ON work_items BEGIN SELECT RAISE(ABORT, 'forced failure'); END",
    );
    try {
      lines.length = 0;
      const res = await callTool('post_work_items', {
        title: SENTINEL_VALUE,
        description: SENTINEL_VALUE,
      });
      const result = JSON.parse(res.body).result;
      expect(result.isError).toBe(true);
      expect(result.structuredContent.status).toBe(500);
      const output = lines.join('\n');
      expect(parsed().some((entry) => entry.msg === 'Unhandled error')).toBe(true);
      expect(toolCallLines()).toHaveLength(1);
      expect(toolCallLines()[0]).toMatchObject({ mcpTool: 'post_work_items', status: 500 });
      expect(output).not.toContain(SENTINEL_VALUE);
      expect(output).not.toContain(token);
      expect(output).not.toContain(app.mcpDispatchMarker.value);
      expect(JSON.stringify(result)).not.toContain(SENTINEL_VALUE);
    } finally {
      raw.exec('DROP TRIGGER mcp_log_test_fail');
    }
  });
});
