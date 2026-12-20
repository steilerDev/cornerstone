/**
 * Tests of the SDK bridge (#2424, ADR-043 §10): the header allow-list, request building, response
 * copying, and routing of both protocol eras through a stub tool set on a bare app. Synthetic data.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Writable } from 'node:stream';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { createDispatchMarker } from '../services/mcpDispatchMarker.js';
import { createMcpBridge, isForwardedHeader, sendWebResponse, toWebRequest } from './mcpBridge.js';
import type { McpBridge } from './mcpBridge.js';
import { modernRequest } from '../test-helpers/oauthFlow.js';
import type { McpCallContext, McpToolDefinition } from './types.js';

const RESOURCE = 'https://cornerstone.example.com/mcp';
const marker = createDispatchMarker();

const STUB_TOOL = {
  name: 'get_echo',
  title: 'Echo the argument back',
  description: 'Echo the argument back\nGET /api/echo',
  inputSchema: {
    type: 'object',
    properties: { word: { type: 'string' } },
    required: [],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  requiredScope: 'project',
  requiredRoles: null,
  method: 'GET',
  pattern: '/api/echo',
  key: 'GET /api/echo',
  inputMap: { path: [], query: ['word'], body: { kind: 'none' } },
} as unknown as McpToolDefinition;

const ctx: McpCallContext = {
  caller: {
    userId: 'u1',
    role: 'member',
    grantId: 'g1',
    clientId: 'c1',
    scopes: ['project'],
    token: 'csat_bridge-token',
    ip: '10.1.1.1',
  },
  log: { info: () => undefined },
};

const jsonRpc = (id: number, method: string, params?: unknown) => ({
  jsonrpc: '2.0',
  id,
  method,
  ...(params !== undefined && { params }),
});

describe('isForwardedHeader / toWebRequest', () => {
  it.each([
    'content-type',
    'accept',
    'mcp-protocol-version',
    'mcp-method',
    'mcp-name',
    'mcp-session-id',
  ])('forwards %s', (name) => {
    expect(isForwardedHeader(name)).toBe(true);
  });

  it.each([
    'authorization',
    'cookie',
    'host',
    'origin',
    'x-cornerstone-mcp-dispatch',
    'x-forwarded-for',
    'content-length',
    'user-agent',
  ])('does not forward %s', (name) => {
    expect(isForwardedHeader(name)).toBe(false);
  });

  it('builds a POST to the resource URL with only the allow-listed headers and the parsed body', async () => {
    const request = toWebRequest(
      RESOURCE,
      {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: 'Bearer csat_must-not-pass',
        cookie: 'cornerstone_session=must-not-pass',
        host: 'evil.example',
        origin: RESOURCE,
        'x-cornerstone-mcp-dispatch': 'guess',
        'mcp-protocol-version': '2025-06-18',
        'x-multi': undefined,
      },
      { jsonrpc: '2.0', id: 1, method: 'ping' },
    );
    expect(request.method).toBe('POST');
    expect(request.url).toBe(RESOURCE);
    expect([...request.headers.keys()].sort()).toEqual([
      'accept',
      'content-type',
      'mcp-protocol-version',
    ]);
    expect(await request.json()).toEqual({ jsonrpc: '2.0', id: 1, method: 'ping' });
  });

  it('appends every value of a repeated allow-listed header', () => {
    const request = toWebRequest(RESOURCE, { 'mcp-custom': ['first', 'second'] }, {});
    expect(request.headers.get('mcp-custom')).toBe('first, second');
  });
});

describe('sendWebResponse', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = Fastify({ logger: false });
    app.get('/full', async (_req, reply) =>
      sendWebResponse(
        reply,
        new Response('{"ok":true}', {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-custom': 'kept',
            connection: 'close',
            'transfer-encoding': 'identity',
          },
        }),
      ),
    );
    app.get('/empty', async (_req, reply) =>
      sendWebResponse(reply, new Response(null, { status: 202 })),
    );
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  it('copies status, body and headers, and drops hop-by-hop headers', async () => {
    const res = await app.inject({ method: 'GET', url: '/full' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('{"ok":true}');
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.headers['x-custom']).toBe('kept');
    expect(res.headers.connection).not.toBe('close');
    expect(res.headers['transfer-encoding']).toBeUndefined();
  });

  it('sends an empty 202 without a body', async () => {
    const res = await app.inject({ method: 'GET', url: '/empty' });
    expect(res.statusCode).toBe(202);
    expect(res.body).toBe('');
  });
});

describe('createMcpBridge', () => {
  let app: FastifyInstance;
  let bridge: McpBridge;
  const lines: string[] = [];

  const handle = async (
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; type: string | null; session: string | null; text: string }> => {
    const webRequest = toWebRequest(
      RESOURCE,
      {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2025-06-18',
        ...headers,
      },
      body,
    );
    const res = await bridge.handle(webRequest, body, ctx);
    return {
      status: res.status,
      type: res.headers.get('content-type'),
      session: res.headers.get('mcp-session-id'),
      text: await res.text(),
    };
  };

  beforeAll(async () => {
    const stream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(chunk.toString());
        cb();
      },
    });
    app = Fastify({ logger: { level: 'debug', stream } });
    app.decorate('mcpDispatchMarker', marker);
    app.decorate('mcpTools', {
      frozen: true,
      problems: [],
      list: () => [STUB_TOOL],
      get: (name: string) => (name === STUB_TOOL.name ? STUB_TOOL : undefined),
    });
    app.get('/api/echo', async (request) => ({ query: request.query }));
    await app.ready();
    bridge = createMcpBridge(app, app.log);
  });

  afterAll(async () => {
    await bridge.close();
    await app.close();
  });

  describe('legacy requests', () => {
    it('answers initialize as JSON without a session id, echoing the revision', async () => {
      const res = await handle(
        jsonRpc(1, 'initialize', {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test-agent', version: '1.0.0' },
        }),
        { 'mcp-protocol-version': '2025-03-26' },
      );
      expect(res.status).toBe(200);
      expect(res.type).toContain('application/json');
      expect(res.session).toBeNull();
      expect(JSON.parse(res.text).result).toMatchObject({
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'cornerstone' },
      });
    });

    it('lists the stub tool and calls it through the dispatch', async () => {
      const list = await handle(jsonRpc(2, 'tools/list'));
      expect(JSON.parse(list.text).result.tools.map((t: { name: string }) => t.name)).toEqual([
        'get_echo',
      ]);
      const call = await handle(
        jsonRpc(3, 'tools/call', { name: 'get_echo', arguments: { word: 'hi' } }),
      );
      expect(JSON.parse(call.text).result.structuredContent).toEqual({ query: { word: 'hi' } });
    });

    it('answers a notification with an empty 202', async () => {
      const res = await handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
      expect(res.status).toBe(202);
      expect(res.text).toBe('');
    });

    it('answers a batch as one JSON array', async () => {
      const res = await handle([jsonRpc(4, 'tools/list'), jsonRpc(5, 'ping')], {
        'mcp-protocol-version': '2025-03-26',
      });
      expect(res.type).toContain('application/json');
      const body = JSON.parse(res.text) as Array<{ id: number }>;
      expect(body.map((m) => m.id).sort()).toEqual([4, 5]);
    });

    it('never answers with an event stream, even when the client prefers one', async () => {
      const res = await handle(jsonRpc(6, 'ping'), {
        accept: 'text/event-stream, application/json',
      });
      expect(res.type).not.toContain('text/event-stream');
    });

    it('refuses a client that does not accept both media types with 406', async () => {
      const res = await handle(jsonRpc(7, 'ping'), { accept: 'application/json' });
      expect(res.status).toBe(406);
    });

    it('refuses an unsupported protocol revision with 400', async () => {
      const res = await handle(jsonRpc(8, 'ping'), { 'mcp-protocol-version': '1999-01-01' });
      expect(res.status).toBe(400);
      expect(res.text).toContain('Unsupported protocol version');
    });

    it('answers an unknown method with -32601 and resources/prompts as not found', async () => {
      for (const method of ['foo/bar', 'resources/list', 'prompts/list']) {
        const res = await handle(jsonRpc(9, method));
        expect(JSON.parse(res.text).error.code).toBe(-32601);
      }
    });
  });

  describe('modern requests', () => {
    const send = (id: number, method: string, params: Record<string, unknown> = {}) => {
      const request = modernRequest(id, method, params);
      return handle(request.body, request.headers);
    };

    it('answers server/discover with the supported era and no session id', async () => {
      const res = await send(1, 'server/discover');
      expect(res.status).toBe(200);
      expect(res.session).toBeNull();
      expect(JSON.parse(res.text).result.supportedVersions).toContain('2026-07-28');
    });

    it('lists tools with a five-minute private cache hint', async () => {
      const res = await send(2, 'tools/list');
      expect(res.type).toContain('application/json');
      expect(JSON.parse(res.text).result).toMatchObject({ ttlMs: 300000, cacheScope: 'private' });
    });

    it('calls the stub tool and returns structured content', async () => {
      const res = await send(3, 'tools/call', { name: 'get_echo', arguments: { word: 'yo' } });
      expect(JSON.parse(res.text).result.structuredContent).toEqual({ query: { word: 'yo' } });
    });

    it('does not open a subscription stream: subscriptions/listen is a JSON error', async () => {
      const res = await send(4, 'subscriptions/listen');
      expect(res.type).toContain('application/json');
      expect(res.type).not.toContain('text/event-stream');
      expect(JSON.parse(res.text).error.code).toBe(-32603);
    });
  });

  it('logs an SDK rejection at debug level with the error name only', async () => {
    lines.length = 0;
    const request = modernRequest(1, 'tools/call', { name: 'get_echo' });
    const res = await handle(request.body, { ...request.headers, 'mcp-name': 'a-different-name' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const entries = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    const rejected = entries.filter((e) => e.msg === 'MCP request rejected by the SDK');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({ level: 20, mcpSdkError: 'Error' });
    const all = lines.join('');
    expect(all).not.toContain('a-different-name');
    expect(all).not.toContain('csat_bridge-token');
  });
});
