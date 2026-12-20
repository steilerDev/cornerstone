import { describe, it, expect } from '@jest/globals';
import { buildToolInput, splitToolArguments } from './toolSchema.js';
import type { BuildToolInputResult } from './toolSchema.js';
import type { CollectedRoute, McpToolDefinition, ToolInputMap, ToolMethod } from './types.js';

function route(
  method: string,
  pattern: string,
  schemas: Partial<Pick<CollectedRoute, 'params' | 'querystring' | 'body'>> = {},
): CollectedRoute {
  return { method, pattern, key: `${method} ${pattern}`, requiredRoles: null, ...schemas };
}

function ok(result: BuildToolInputResult) {
  if (!result.ok) throw new Error(`expected ok, got ${result.code}: ${result.detail}`);
  return result;
}

describe('buildToolInput', () => {
  describe('path params', () => {
    it('are required, in pattern order, with the declared schema', () => {
      const r = ok(
        buildToolInput(
          route('GET', '/api/widgets/:widgetId/parts/:partId', {
            params: {
              type: 'object',
              properties: {
                partId: { type: 'integer' },
                widgetId: { type: 'string', minLength: 2 },
              },
            },
          }),
          'none',
        ),
      );
      expect(Object.keys(r.inputSchema.properties)).toEqual(['widgetId', 'partId']);
      expect(r.inputSchema.properties.widgetId).toEqual({ type: 'string', minLength: 2 });
      expect(r.inputSchema.properties.partId).toEqual({ type: 'integer' });
      expect(r.inputSchema.required).toEqual(['widgetId', 'partId']);
      expect(r.inputMap.path).toEqual(['widgetId', 'partId']);
    });

    it('becomes a string when no params schema exists', () => {
      const r = ok(buildToolInput(route('GET', '/api/widgets/:widgetId'), 'none'));
      expect(r.inputSchema.properties.widgetId).toEqual({ type: 'string' });
    });

    it('becomes a string per parameter missing from a params schema that exists', () => {
      const r = ok(
        buildToolInput(
          route('GET', '/api/vendors/:vendorId/things/:id', {
            params: { type: 'object', properties: { id: { type: 'integer' } } },
          }),
          'none',
        ),
      );
      expect(r.inputSchema.properties.vendorId).toEqual({ type: 'string' });
      expect(r.inputSchema.properties.id).toEqual({ type: 'integer' });
    });

    it('does not take a prototype property name as a declared schema', () => {
      const r = ok(
        buildToolInput(
          route('GET', '/api/x/:constructor', {
            params: { type: 'object', properties: {} },
          }),
          'none',
        ),
      );
      expect(r.inputSchema.properties.constructor).toEqual({ type: 'string' });
    });

    it('ignores a params schema without a properties object', () => {
      const r = ok(
        buildToolInput(route('GET', '/api/x/:id', { params: { type: 'object' } }), 'none'),
      );
      expect(r.inputSchema.properties.id).toEqual({ type: 'string' });
    });

    it('gives a route without parameters an empty required list', () => {
      const r = ok(buildToolInput(route('GET', '/api/widgets'), 'none'));
      expect(r.inputSchema).toEqual({
        type: 'object',
        properties: {},
        required: [],
        additionalProperties: false,
      });
      expect(r.inputMap).toEqual({ path: [], query: [], body: { kind: 'none' } });
    });
  });

  describe('querystring', () => {
    it('merges properties and required next to the path params', () => {
      const r = ok(
        buildToolInput(
          route('GET', '/api/widgets/:widgetId/parts', {
            querystring: {
              type: 'object',
              properties: { page: { type: 'integer' }, q: { type: 'string' } },
              required: ['q'],
            },
          }),
          undefined,
        ),
      );
      expect(Object.keys(r.inputSchema.properties)).toEqual(['widgetId', 'page', 'q']);
      expect(r.inputSchema.required).toEqual(['widgetId', 'q']);
      expect(r.inputMap.query).toEqual(['page', 'q']);
    });

    it('reports a schema-collision when a query name equals a path name', () => {
      const result = buildToolInput(
        route('GET', '/api/widgets/:id', {
          querystring: { type: 'object', properties: { id: { type: 'string' } } },
        }),
        undefined,
      );
      expect(result).toEqual({ ok: false, code: 'schema-collision', detail: 'id' });
    });

    it('reports unsupported-schema for a non-object querystring', () => {
      expect(
        buildToolInput(route('GET', '/api/w', { querystring: { type: 'string' } }), undefined),
      ).toEqual({ ok: false, code: 'unsupported-schema', detail: 'querystring' });
      expect(
        buildToolInput(route('GET', '/api/w', { querystring: { type: 'object' } }), undefined),
      ).toMatchObject({ ok: false, code: 'unsupported-schema' });
    });

    it('ignores non-string entries in required', () => {
      const r = ok(
        buildToolInput(
          route('GET', '/api/w', {
            querystring: { type: 'object', properties: { a: {} }, required: ['a', 7] },
          }),
          undefined,
        ),
      );
      expect(r.inputSchema.required).toEqual(['a']);
    });
  });

  describe('body', () => {
    const body = {
      type: 'object',
      properties: { title: { type: ['string', 'null'] }, count: { type: 'integer' } },
      required: ['title'],
      additionalProperties: true,
      minProperties: 1,
      maxProperties: 5,
      anyOf: [{ required: ['title'] }, { required: ['count'] }],
      description: 'body text',
    };

    // Mutation caught: copying body-level combinators to the tool's top level (A2).
    it('flattens an object body and drops its body-level keywords', () => {
      const r = ok(buildToolInput(route('PATCH', '/api/widgets/:id', { body }), undefined));
      expect(Object.keys(r.inputSchema.properties)).toEqual(['id', 'title', 'count']);
      expect(r.inputSchema.required).toEqual(['id', 'title']);
      expect(r.inputSchema.additionalProperties).toBe(false);
      for (const dropped of [
        'anyOf',
        'minProperties',
        'maxProperties',
        'description',
        'oneOf',
        'allOf',
      ]) {
        expect(r.inputSchema).not.toHaveProperty(dropped);
      }
      expect(r.inputMap.body).toEqual({ kind: 'flat', fields: ['title', 'count'] });
    });

    it('keeps a type array of a nullable field as declared', () => {
      const r = ok(buildToolInput(route('POST', '/api/widgets', { body }), undefined));
      expect(r.inputSchema.properties.title).toEqual({ type: ['string', 'null'] });
    });

    it('flattens an object body without a required list', () => {
      const r = ok(
        buildToolInput(
          route('POST', '/api/widgets', { body: { type: 'object', properties: { a: {} } } }),
          undefined,
        ),
      );
      expect(r.inputSchema.required).toEqual([]);
    });

    // Mutation caught: wrapping whenever a field is called `body` (A9).
    it('keeps a body field named "body" flat', () => {
      const r = ok(
        buildToolInput(
          route('POST', '/api/notes', {
            body: {
              type: 'object',
              properties: { body: { type: 'string' }, title: { type: 'string' } },
              required: ['body'],
            },
          }),
          undefined,
        ),
      );
      expect(r.inputMap.body).toEqual({ kind: 'flat', fields: ['body', 'title'] });
      expect(r.inputSchema.properties.body).toEqual({ type: 'string' });
      expect(r.inputSchema.required).toEqual(['body']);
    });

    it('wraps the body under "body" when a field is named like a path param', () => {
      const r = ok(
        buildToolInput(
          route('PATCH', '/api/vendors/:vendorId/invoices/:invoiceId', {
            body: {
              type: 'object',
              properties: { vendorId: { type: 'string' }, amount: { type: 'number' } },
            },
          }),
          undefined,
        ),
      );
      expect(r.inputMap.body).toEqual({ kind: 'wrapped' });
      expect(Object.keys(r.inputSchema.properties)).toEqual(['vendorId', 'invoiceId', 'body']);
      expect(r.inputSchema.required).toEqual(['vendorId', 'invoiceId', 'body']);
      expect(r.inputSchema.properties.body).toMatchObject({ type: 'object' });
    });

    it('wraps the body when a field is named like a query param', () => {
      const r = ok(
        buildToolInput(
          route('POST', '/api/widgets', {
            querystring: { type: 'object', properties: { mode: { type: 'string' } } },
            body: { type: 'object', properties: { mode: { type: 'string' } } },
          }),
          undefined,
        ),
      );
      expect(r.inputMap.body).toEqual({ kind: 'wrapped' });
      expect(r.inputMap.query).toEqual(['mode']);
    });

    it.each([
      ['an array body', { type: 'array', items: { type: 'string' } }],
      ['a nullable object body', { type: ['object', 'null'], properties: { a: {} } }],
      ['a primitive body', { type: 'string' }],
      ['an object body without properties', { type: 'object' }],
    ])('wraps %s', (_name, bodySchema) => {
      const r = ok(buildToolInput(route('POST', '/api/widgets', { body: bodySchema }), undefined));
      expect(r.inputMap.body).toEqual({ kind: 'wrapped' });
      expect(r.inputSchema.required).toContain('body');
      expect(r.inputSchema.properties.body).toEqual(bodySchema);
    });

    it('reports a schema-collision when the wrapper "body" is itself a query name', () => {
      const result = buildToolInput(
        route('POST', '/api/widgets', {
          querystring: { type: 'object', properties: { body: { type: 'string' } } },
          body: { type: 'array' },
        }),
        undefined,
      );
      expect(result).toEqual({ ok: false, code: 'schema-collision', detail: 'body' });
    });
  });

  describe('catalog input', () => {
    const input = {
      type: 'object',
      properties: { note: { type: 'string' }, limit: { type: 'integer' } },
      required: ['note'],
    } as const;

    it('puts the properties of a GET into the query', () => {
      const r = ok(buildToolInput(route('GET', '/api/widgets/:id'), input));
      expect(r.inputMap).toEqual({
        path: ['id'],
        query: ['note', 'limit'],
        body: { kind: 'none' },
      });
      expect(r.inputSchema.required).toEqual(['id', 'note']);
    });

    it('puts the properties of a DELETE into the query', () => {
      const r = ok(buildToolInput(route('DELETE', '/api/widgets/:id'), input));
      expect(r.inputMap.query).toEqual(['note', 'limit']);
    });

    it.each(['POST', 'PUT', 'PATCH'])('puts the properties of a %s into a flat body', (method) => {
      const r = ok(buildToolInput(route(method, '/api/widgets/:id'), input));
      expect(r.inputMap).toEqual({
        path: ['id'],
        query: [],
        body: { kind: 'flat', fields: ['note', 'limit'] },
      });
    });

    it('reports a schema-collision with a path param', () => {
      expect(buildToolInput(route('GET', '/api/widgets/:note'), input)).toEqual({
        ok: false,
        code: 'schema-collision',
        detail: 'note',
      });
    });

    it('reports unsupported-schema for a non-object input', () => {
      expect(
        buildToolInput(route('GET', '/api/widgets'), { type: 'string' } as never),
      ).toMatchObject({ ok: false, code: 'unsupported-schema' });
      expect(
        buildToolInput(route('GET', '/api/widgets'), { type: 'object' } as never),
      ).toMatchObject({ ok: false, code: 'unsupported-schema' });
    });

    it('adds only the path params for "none" and for undefined', () => {
      for (const value of ['none', undefined] as const) {
        const r = ok(buildToolInput(route('GET', '/api/widgets/:id'), value));
        expect(Object.keys(r.inputSchema.properties)).toEqual(['id']);
      }
    });
  });

  describe('$ref', () => {
    // Mutation caught: letting an unresolvable $ref reach a tool schema.
    it.each([
      ['a query property', { querystring: { type: 'object', properties: { a: { $ref: '#/x' } } } }],
      [
        'a nested body property',
        {
          body: {
            type: 'object',
            properties: { a: { type: 'array', items: [{ anyOf: [{ $ref: '#/x' }] }] } },
          },
        },
      ],
      ['a wrapped body', { body: { type: 'array', items: { $ref: 'x#' } } }],
      [
        'a declared path param',
        { params: { type: 'object', properties: { id: { $ref: '#/x' } } } },
      ],
    ])('is unsupported in %s', (_name, schemas) => {
      expect(buildToolInput(route('POST', '/api/w/:id', schemas), undefined)).toMatchObject({
        ok: false,
        code: 'unsupported-schema',
        detail: '$ref',
      });
    });
  });

  describe('immutability', () => {
    it('freezes the result deeply and detaches it from the input schemas', () => {
      const body = {
        type: 'object',
        properties: { nested: { type: 'object', properties: { x: { type: 'string' } } } },
      };
      const r = ok(buildToolInput(route('POST', '/api/widgets', { body }), undefined));
      expect(Object.isFrozen(r.inputSchema)).toBe(true);
      expect(Object.isFrozen(r.inputSchema.properties)).toBe(true);
      expect(Object.isFrozen(r.inputSchema.required)).toBe(true);
      expect(Object.isFrozen(r.inputSchema.properties.nested)).toBe(true);
      expect(
        Object.isFrozen((r.inputSchema.properties.nested as { properties: object }).properties),
      ).toBe(true);
      expect(Object.isFrozen(r.inputMap)).toBe(true);
      expect(Object.isFrozen(r.inputMap.body)).toBe(true);

      // mutating the route's schema afterwards does not reach the result
      (body.properties.nested.properties as Record<string, unknown>).y = { type: 'number' };
      expect(
        (r.inputSchema.properties.nested as { properties: Record<string, unknown> }).properties,
      ).not.toHaveProperty('y');
      expect(r.inputSchema.properties.nested).not.toBe(body.properties.nested);
    });
  });
});

function tool(method: ToolMethod, pattern: string, inputMap: ToolInputMap): McpToolDefinition {
  return { method, pattern, key: `${method} ${pattern}`, inputMap } as unknown as McpToolDefinition;
}

describe('splitToolArguments', () => {
  const getTool = tool('GET', '/api/widgets/:widgetId/parts/:partId', {
    path: ['widgetId', 'partId'],
    query: ['q', 'page'],
    body: { kind: 'none' },
  });

  describe('path params', () => {
    it('encodes strings and accepts numbers', () => {
      const result = splitToolArguments(getTool, { widgetId: 'a/b c', partId: 42 });
      expect(result).toEqual({
        ok: true,
        method: 'GET',
        url: '/api/widgets/a%2Fb%20c/parts/42',
        query: {},
      });
    });

    it('encodes characters that could change the route', () => {
      const result = splitToolArguments(getTool, { widgetId: '../x?y#z', partId: '1' });
      expect(result).toMatchObject({ ok: true, url: '/api/widgets/..%2Fx%3Fy%23z/parts/1' });
    });

    it('names every missing path param, sorted', () => {
      expect(splitToolArguments(getTool, {})).toEqual({
        ok: false,
        problem: 'missing-path-param',
        names: ['partId', 'widgetId'],
      });
      expect(splitToolArguments(getTool, { widgetId: 'a', partId: null })).toEqual({
        ok: false,
        problem: 'missing-path-param',
        names: ['partId'],
      });
    });

    it.each([[true], [{}], [''], [Number.NaN], [Infinity], [['a']]])(
      'rejects %j as a bad path param',
      (value) => {
        expect(splitToolArguments(getTool, { widgetId: value, partId: 1 })).toEqual({
          ok: false,
          problem: 'bad-path-param',
          names: ['widgetId'],
        });
      },
    );

    it('names every bad path param, sorted', () => {
      expect(splitToolArguments(getTool, { widgetId: true, partId: false })).toEqual({
        ok: false,
        problem: 'bad-path-param',
        names: ['partId', 'widgetId'],
      });
    });

    // Mutation caught: removing the dot-segment check (URL normalisation would switch the route).
    it.each(['.', '..'])('rejects the dot segment %j as a bad path param', (value) => {
      expect(splitToolArguments(getTool, { widgetId: value, partId: 1 })).toEqual({
        ok: false,
        problem: 'bad-path-param',
        names: ['widgetId'],
      });
      expect(splitToolArguments(getTool, { widgetId: 'a', partId: value })).toEqual({
        ok: false,
        problem: 'bad-path-param',
        names: ['partId'],
      });
    });

    it.each(['...', 'a..b', '.hidden', 'a.'])('accepts %j and keeps the URL segment', (value) => {
      expect(splitToolArguments(getTool, { widgetId: value, partId: 1 })).toMatchObject({
        ok: true,
        url: `/api/widgets/${value}/parts/1`,
      });
    });

    it('reports missing before bad', () => {
      expect(splitToolArguments(getTool, { widgetId: true })).toMatchObject({
        problem: 'missing-path-param',
      });
    });
  });

  describe('argument object', () => {
    it('treats undefined and null as an empty object', () => {
      const noParams = tool('GET', '/api/widgets', { path: [], query: [], body: { kind: 'none' } });
      for (const args of [undefined, null]) {
        expect(splitToolArguments(noParams, args)).toEqual({
          ok: true,
          method: 'GET',
          url: '/api/widgets',
          query: {},
        });
      }
      expect(splitToolArguments(getTool, undefined)).toMatchObject({
        problem: 'missing-path-param',
      });
    });

    it.each([[[]], [['a']], ['text'], [7], [true]])('rejects %j as not-an-object', (args) => {
      expect(splitToolArguments(getTool, args)).toEqual({
        ok: false,
        problem: 'not-an-object',
        names: [],
      });
    });

    // Mutation caught: silently dropping unknown names (the route would strip them, A10).
    it('rejects unknown names, all of them, sorted, before checking path params', () => {
      expect(splitToolArguments(getTool, { zeta: 1, alpha: 2, partId: 1 })).toEqual({
        ok: false,
        problem: 'unknown-argument',
        names: ['alpha', 'zeta'],
      });
    });

    it('rejects "body" when the body is not wrapped', () => {
      expect(splitToolArguments(getTool, { widgetId: 'a', partId: 1, body: {} })).toMatchObject({
        problem: 'unknown-argument',
        names: ['body'],
      });
    });
  });

  describe('query', () => {
    it('copies present keys as they are and omits undefined values', () => {
      const result = splitToolArguments(getTool, {
        widgetId: 'a',
        partId: 1,
        q: 'x',
        page: undefined,
      });
      expect(result).toMatchObject({ ok: true, query: { q: 'x' } });
      expect((result as { query: object }).query).not.toHaveProperty('page');
    });

    it('keeps falsy values such as 0, false and the empty string', () => {
      const result = splitToolArguments(getTool, { widgetId: 'a', partId: 1, q: '', page: 0 });
      expect(result).toMatchObject({ query: { q: '', page: 0 } });
    });

    it('sends no payload key on a GET', () => {
      const result = splitToolArguments(getTool, { widgetId: 'a', partId: 1 });
      expect(result).not.toHaveProperty('payload');
    });
  });

  describe('flat body', () => {
    const postTool = tool('POST', '/api/widgets/:id/notes', {
      path: ['id'],
      query: [],
      body: { kind: 'flat', fields: ['title', 'body', 'count'] },
    });

    it('sends only the present fields, including a field named "body"', () => {
      const result = splitToolArguments(postTool, { id: 'w1', title: 'T', body: 'text' });
      expect(result).toEqual({
        ok: true,
        method: 'POST',
        url: '/api/widgets/w1/notes',
        query: {},
        payload: { title: 'T', body: 'text' },
      });
    });

    it('omits undefined fields but keeps null and 0', () => {
      const result = splitToolArguments(postTool, {
        id: 'w1',
        title: undefined,
        count: 0,
        body: null,
      });
      expect(result).toMatchObject({ payload: { count: 0, body: null } });
      expect((result as { payload: object }).payload).not.toHaveProperty('title');
    });

    // Mutation caught: omitting the payload makes the route answer "body must be object".
    it.each(['POST', 'PUT', 'PATCH'] as const)(
      'sends an empty object on a %s when no field is present',
      (method) => {
        const t = tool(method, '/api/widgets/:id', {
          path: ['id'],
          query: [],
          body: { kind: 'flat', fields: ['title'] },
        });
        expect(splitToolArguments(t, { id: 'w1' })).toMatchObject({ ok: true, payload: {} });
      },
    );

    it('sends no payload when a DELETE flat body has no field present', () => {
      const t = tool('DELETE', '/api/widgets/:id', {
        path: ['id'],
        query: [],
        body: { kind: 'flat', fields: ['title'] },
      });
      expect(splitToolArguments(t, { id: 'w1' })).not.toHaveProperty('payload');
      expect(splitToolArguments(t, { id: 'w1', title: 'x' })).toMatchObject({
        payload: { title: 'x' },
      });
    });
  });

  describe('wrapped body', () => {
    const wrapped = tool('PATCH', '/api/vendors/:vendorId', {
      path: ['vendorId'],
      query: [],
      body: { kind: 'wrapped' },
    });

    it('sends the value of "body" as the payload', () => {
      const inner = { vendorId: 'other' };
      const result = splitToolArguments(wrapped, { vendorId: 'v1', body: inner });
      expect(result).toMatchObject({ ok: true, url: '/api/vendors/v1' });
      expect((result as { payload: unknown }).payload).toBe(inner);
    });

    it('keeps a falsy or array payload', () => {
      expect(splitToolArguments(wrapped, { vendorId: 'v1', body: [1] })).toMatchObject({
        payload: [1],
      });
      expect(splitToolArguments(wrapped, { vendorId: 'v1', body: null })).toMatchObject({
        payload: null,
      });
    });

    it('sends no payload key when "body" is not given', () => {
      expect(splitToolArguments(wrapped, { vendorId: 'v1' })).not.toHaveProperty('payload');
    });
  });
});
