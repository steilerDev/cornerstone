/**
 * Tests of the tool-call mapping (#2424, ADR-043 §11): the query stringifier, the mapping of an
 * internal route answer to a tool result (every row), and `dispatchToolCall` against a bare app
 * whose routes echo what the dispatch sent. Synthetic data only.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { createDispatchMarker } from '../services/mcpDispatchMarker.js';
import { dispatchToolCall, logToolCall, toCallToolResult, toInjectQuery } from './mcpToolCall.js';
import type { InjectedResponse } from './mcpToolCall.js';
import type { McpCallContext, McpToolDefinition } from './types.js';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };
const res = (
  statusCode: number,
  body: string,
  headers: Record<string, unknown> = JSON_HEADERS,
): InjectedResponse => ({ statusCode, headers, body });
const textOf = (result: { content: Array<{ type: string; text?: string }> }): unknown =>
  JSON.parse(result.content[0]!.text!);

describe('toInjectQuery', () => {
  it('turns scalars into the strings a request line carries', () => {
    expect(toInjectQuery({ page: 2, done: false, q: 'wall', none: null })).toEqual({
      page: '2',
      done: 'false',
      q: 'wall',
      none: 'null',
    });
  });

  it('keeps an array as repeated values and stringifies objects as JSON', () => {
    expect(toInjectQuery({ ids: ['a', 2, { k: 1 }], filter: { min: 1 } })).toEqual({
      ids: ['a', '2', '{"k":1}'],
      filter: '{"min":1}',
    });
  });

  it('returns an empty query for no arguments', () => {
    expect(toInjectQuery({})).toEqual({});
  });
});

describe('toCallToolResult', () => {
  describe.each(['legacy', 'modern'] as const)('success in the %s era', (era) => {
    it.each([200, 201, 204])(
      'maps an empty %i answer to {status} without an error flag',
      (code) => {
        const result = toCallToolResult(res(code, '', {}), era);
        expect(result).toEqual({
          content: [{ type: 'text', text: JSON.stringify({ status: code }) }],
          structuredContent: { status: code },
        });
        expect(result.isError).toBeUndefined();
      },
    );

    it('returns the JSON object as text and as structured content', () => {
      const body = JSON.stringify({ id: 'w1', title: 'Roof' });
      expect(toCallToolResult(res(200, body), era)).toEqual({
        content: [{ type: 'text', text: body }],
        structuredContent: { id: 'w1', title: 'Roof' },
      });
    });

    it('accepts a +json media type in any case', () => {
      const result = toCallToolResult(
        res(200, '{"a":1}', { 'content-type': 'Application/Problem+JSON' }),
        era,
      );
      expect(result.structuredContent).toEqual({ a: 1 });
    });
  });

  it('keeps a top-level array out of structuredContent for the legacy era', () => {
    expect(toCallToolResult(res(200, '[1,2]'), 'legacy')).toEqual({
      content: [{ type: 'text', text: '[1,2]' }],
    });
  });

  it('gives a top-level array as structuredContent in the modern era', () => {
    expect(toCallToolResult(res(200, '[1,2]'), 'modern')).toEqual({
      content: [{ type: 'text', text: '[1,2]' }],
      structuredContent: [1, 2],
    });
  });

  it('gives a top-level scalar as structuredContent in the modern era only', () => {
    expect(toCallToolResult(res(200, '"ok"'), 'legacy').structuredContent).toBeUndefined();
    expect(toCallToolResult(res(200, '"ok"'), 'modern').structuredContent).toBe('ok');
  });

  it('maps a successful non-JSON answer to NON_JSON_RESPONSE naming the media type', () => {
    const result = toCallToolResult(res(200, 'plain', { 'content-type': 'text/plain' }), 'legacy');
    expect(result.isError).toBe(true);
    expect(textOf(result)).toEqual({
      status: 200,
      error: { code: 'NON_JSON_RESPONSE', message: 'The route answered text/plain, not JSON' },
    });
  });

  it('names a missing content type', () => {
    const result = toCallToolResult(res(200, 'x', {}), 'legacy');
    expect((textOf(result) as { error: { message: string } }).error.message).toBe(
      'The route answered no content type, not JSON',
    );
  });

  it('does not take a non-string content-type header as JSON', () => {
    const result = toCallToolResult(
      res(200, '{}', { 'content-type': ['application/json'] }),
      'legacy',
    );
    expect(result.isError).toBe(true);
  });

  it('maps a JSON media type with an unparsable body to NON_JSON_RESPONSE', () => {
    const result = toCallToolResult(res(200, '{"a":'), 'legacy');
    expect(result.isError).toBe(true);
    expect((textOf(result) as { error: { code: string } }).error.code).toBe('NON_JSON_RESPONSE');
  });

  describe('error answers', () => {
    it('maps the standard error body without details', () => {
      const body = JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Work item not found' } });
      const result = toCallToolResult(res(404, body), 'legacy');
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        status: 404,
        error: { code: 'NOT_FOUND', message: 'Work item not found' },
      });
      expect(textOf(result)).toEqual(result.structuredContent);
    });

    it('keeps details when the route sent them', () => {
      const body = JSON.stringify({
        error: { code: 'VALIDATION_ERROR', message: 'Bad', details: { field: 'title' } },
      });
      expect(toCallToolResult(res(400, body), 'legacy').structuredContent).toEqual({
        status: 400,
        error: { code: 'VALIDATION_ERROR', message: 'Bad', details: { field: 'title' } },
      });
    });

    it('drops every other member of the error object', () => {
      const body = JSON.stringify({ error: { code: 'X', message: 'm', stack: 'secret frames' } });
      expect(JSON.stringify(toCallToolResult(res(500, body), 'legacy'))).not.toContain(
        'secret frames',
      );
    });

    it('maps a 5xx standard error body the same way', () => {
      const body = JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Oops' } });
      expect(toCallToolResult(res(500, body), 'modern')).toMatchObject({
        isError: true,
        structuredContent: { status: 500, error: { code: 'INTERNAL_ERROR' } },
      });
    });

    it.each([
      ['no error member', '{"statusCode":500,"message":"x"}'],
      ['a non-object error', '{"error":"boom"}'],
      ['a null error', '{"error":null}'],
      ['an array error', '{"error":[]}'],
      ['a non-string code', '{"error":{"code":5,"message":"m"}}'],
      ['a non-string message', '{"error":{"code":"C","message":5}}'],
      ['a top-level array', '[]'],
      ['a top-level scalar', '5'],
    ])('maps a JSON non-2xx body with %s to NON_JSON_RESPONSE', (_name, body) => {
      const result = toCallToolResult(res(500, body), 'legacy');
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        status: 500,
        error: { code: 'NON_JSON_RESPONSE' },
      });
    });

    it('maps an empty non-2xx answer to NON_JSON_RESPONSE with its status', () => {
      expect(toCallToolResult(res(302, '', {}), 'legacy').structuredContent).toMatchObject({
        status: 302,
        error: { code: 'NON_JSON_RESPONSE' },
      });
    });

    it('maps a non-JSON error page to NON_JSON_RESPONSE', () => {
      const result = toCallToolResult(
        res(502, '<html>', { 'content-type': 'text/html' }),
        'legacy',
      );
      expect(result.structuredContent).toMatchObject({
        status: 502,
        error: { code: 'NON_JSON_RESPONSE' },
      });
    });
  });
});

describe('logToolCall', () => {
  const lines: Array<[Record<string, unknown>, string]> = [];
  const ctx: McpCallContext = {
    caller: {
      userId: 'u1',
      role: 'member',
      grantId: 'g1',
      clientId: 'c1',
      scopes: ['project'],
      token: 'csat_secret-token',
      ip: undefined,
    },
    log: { info: ((obj: Record<string, unknown>, msg: string) => lines.push([obj, msg])) as never },
  };

  it('logs ids, tool name, status and duration, never the token', () => {
    lines.length = 0;
    logToolCall(ctx, 'get_work_items', 200, 7);
    expect(lines).toEqual([
      [
        {
          mcpTool: 'get_work_items',
          clientId: 'c1',
          grantId: 'g1',
          userId: 'u1',
          status: 200,
          durationMs: 7,
        },
        'MCP tool call',
      ],
    ]);
    expect(JSON.stringify(lines)).not.toContain('csat_secret-token');
  });

  it('truncates a client-supplied tool name to 64 characters and carries the outcome', () => {
    lines.length = 0;
    logToolCall(ctx, 'x'.repeat(200), null, 0, 'unknown-tool');
    expect(lines[0]![0].mcpTool).toBe('x'.repeat(64));
    expect(lines[0]![0]).toMatchObject({ status: null, durationMs: 0, outcome: 'unknown-tool' });
  });
});

describe('dispatchToolCall', () => {
  let app: FastifyInstance;
  let errors: Array<Record<string, unknown>>;
  const marker = createDispatchMarker();
  const logs: Array<[Record<string, unknown>, string]> = [];
  const ctxFor = (ip: string | undefined): McpCallContext => ({
    caller: {
      userId: 'u1',
      role: 'member',
      grantId: 'g1',
      clientId: 'c1',
      scopes: ['project'],
      token: 'csat_dispatch-token',
      ip,
    },
    log: { info: ((obj: Record<string, unknown>, msg: string) => logs.push([obj, msg])) as never },
  });

  const tool = (
    over: Pick<McpToolDefinition, 'method' | 'pattern'> & Partial<McpToolDefinition>,
  ): McpToolDefinition =>
    ({
      name: 'probe',
      title: 'Probe',
      description: 'Probe',
      requiredScope: 'project',
      requiredRoles: null,
      key: `${over.method} ${over.pattern}`,
      inputMap: { path: [], query: [], body: { kind: 'none' } },
      ...over,
    }) as McpToolDefinition;

  beforeAll(async () => {
    errors = [];
    app = Fastify({ logger: false });
    app.decorate('mcpDispatchMarker', marker);
    app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
      errors.push({ message: err.message });
      return reply
        .code(err.statusCode ?? 500)
        .send({ error: { code: 'INTERNAL_ERROR', message: 'Internal error' } });
    });
    app.get('/api/probe/:id', async (request) => ({
      params: request.params,
      query: request.query,
      ip: request.ip,
      authorization: request.headers.authorization,
      marker: request.headers[marker.header],
      contentType: request.headers['content-type'] ?? null,
    }));
    app.post('/api/probe', async (request) => ({
      body: request.body,
      contentType: request.headers['content-type'],
    }));
    app.delete('/api/probe/:id', async (_request, reply) => reply.code(204).send());
    app.get('/api/plain', async (_request, reply) => reply.type('text/plain').send('hello'));
    app.get('/api/boom', async () => {
      throw new Error('route exploded with SENTINEL-DETAIL');
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('calls the route with the path param URL-encoded and the query stringified', async () => {
    const t = tool({
      method: 'GET',
      pattern: '/api/probe/:id',
      inputMap: { path: ['id'], query: ['page', 'ids'], body: { kind: 'none' } },
    });
    const result = await dispatchToolCall(
      app,
      t,
      { id: 'a b/c', page: 3, ids: ['x', 'y'] },
      ctxFor('10.9.8.7'),
      'legacy',
    );
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toMatchObject({
      params: { id: 'a b/c' },
      query: { page: '3', ids: ['x', 'y'] },
    });
  });

  it('sends the grant token and this boot marker, and no body headers for a body-less call', async () => {
    const t = tool({
      method: 'GET',
      pattern: '/api/probe/:id',
      inputMap: { path: ['id'], query: [], body: { kind: 'none' } },
    });
    const result = await dispatchToolCall(app, t, { id: '1' }, ctxFor('10.9.8.7'), 'legacy');
    expect(result.structuredContent).toMatchObject({
      authorization: 'Bearer csat_dispatch-token',
      marker: marker.value,
      contentType: null,
    });
  });

  it('passes the caller address to the route as the client address', async () => {
    const t = tool({
      method: 'GET',
      pattern: '/api/probe/:id',
      inputMap: { path: ['id'], query: [], body: { kind: 'none' } },
    });
    const result = await dispatchToolCall(app, t, { id: '1' }, ctxFor('10.20.30.40'), 'legacy');
    expect((result.structuredContent as { ip: string }).ip).toBe('10.20.30.40');
  });

  it('leaves the address to the default when the caller has none', async () => {
    const t = tool({
      method: 'GET',
      pattern: '/api/probe/:id',
      inputMap: { path: ['id'], query: [], body: { kind: 'none' } },
    });
    const result = await dispatchToolCall(app, t, { id: '1' }, ctxFor(undefined), 'legacy');
    expect((result.structuredContent as { ip: string }).ip).toBe('127.0.0.1');
  });

  it('sends a flat body as JSON with a content type', async () => {
    const t = tool({
      method: 'POST',
      pattern: '/api/probe',
      inputMap: { path: [], query: [], body: { kind: 'flat', fields: ['title', 'n'] } },
    });
    const result = await dispatchToolCall(
      app,
      t,
      { title: 'Roof', n: 2 },
      ctxFor('10.9.8.7'),
      'legacy',
    );
    expect(result.structuredContent).toEqual({
      body: { title: 'Roof', n: 2 },
      contentType: 'application/json',
    });
  });

  it('maps a 204 route answer to {status: 204}', async () => {
    const t = tool({
      method: 'DELETE',
      pattern: '/api/probe/:id',
      inputMap: { path: ['id'], query: [], body: { kind: 'none' } },
    });
    const result = await dispatchToolCall(app, t, { id: '1' }, ctxFor('10.9.8.7'), 'modern');
    expect(result).toMatchObject({ structuredContent: { status: 204 } });
    expect(result.isError).toBeUndefined();
  });

  it('maps a text/plain route answer to NON_JSON_RESPONSE', async () => {
    const result = await dispatchToolCall(
      app,
      tool({ method: 'GET', pattern: '/api/plain' }),
      {},
      ctxFor('10.9.8.7'),
      'legacy',
    );
    expect(result.structuredContent).toMatchObject({
      status: 200,
      error: { code: 'NON_JSON_RESPONSE' },
    });
  });

  it('maps a route that throws to the standard 500 body without leaking the exception text', async () => {
    const result = await dispatchToolCall(
      app,
      tool({ method: 'GET', pattern: '/api/boom' }),
      {},
      ctxFor('10.9.8.7'),
      'legacy',
    );
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({
      status: 500,
      error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
    });
    expect(JSON.stringify(result)).not.toContain('SENTINEL-DETAIL');
  });

  it('logs one line with the status and a duration for a dispatched call', async () => {
    logs.length = 0;
    await dispatchToolCall(
      app,
      tool({ name: 'get_probe', method: 'GET', pattern: '/api/plain' }),
      {},
      ctxFor('10.9.8.7'),
      'legacy',
    );
    expect(logs).toHaveLength(1);
    expect(logs[0]![1]).toBe('MCP tool call');
    expect(logs[0]![0]).toMatchObject({
      mcpTool: 'get_probe',
      clientId: 'c1',
      grantId: 'g1',
      userId: 'u1',
      status: 200,
    });
    expect(typeof logs[0]![0].durationMs).toBe('number');
    expect(logs[0]![0]).not.toHaveProperty('outcome');
  });

  describe('argument errors never reach the route', () => {
    const t = tool({
      name: 'get_probe_by_id',
      method: 'GET',
      pattern: '/api/probe/:id',
      inputMap: { path: ['id'], query: ['page'], body: { kind: 'none' } },
    });

    it.each([
      ['a non-object', 'text', 'not-an-object', [], 'Arguments must be an object'],
      ['an array', [1], 'not-an-object', [], 'Arguments must be an object'],
      [
        'an unknown argument',
        { id: '1', zeta: 1, alpha: 2 },
        'unknown-argument',
        ['alpha', 'zeta'],
        'Unknown arguments: alpha, zeta',
      ],
      [
        'a missing path argument',
        {},
        'missing-path-param',
        ['id'],
        'Missing required arguments: id',
      ],
      ['a dot path argument', { id: '..' }, 'bad-path-param', ['id'], 'Invalid path arguments: id'],
    ])('answers %s with a 400 tool error', async (_name, args, problem, names, message) => {
      logs.length = 0;
      const before = errors.length;
      const result = await dispatchToolCall(app, t, args, ctxFor('10.9.8.7'), 'legacy');
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        status: 400,
        error: {
          code: 'VALIDATION_ERROR',
          message,
          details: { problem, arguments: names },
        },
      });
      expect(errors).toHaveLength(before);
      expect(logs).toHaveLength(1);
      expect(logs[0]![0]).toMatchObject({ status: null, outcome: 'invalid-arguments' });
    });

    it('does not echo an argument value in the error', async () => {
      const result = await dispatchToolCall(
        app,
        t,
        { id: '1', leaky: 'SENTINEL-VALUE' },
        ctxFor('10.9.8.7'),
        'legacy',
      );
      expect(JSON.stringify(result)).not.toContain('SENTINEL-VALUE');
    });
  });
});
