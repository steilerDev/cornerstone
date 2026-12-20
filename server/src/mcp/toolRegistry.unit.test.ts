import { describe, it, expect, jest } from '@jest/globals';
import { Writable } from 'node:stream';
import Fastify from 'fastify';
import type { FastifyInstance, RouteOptions } from 'fastify';
import { requireRole } from '../plugins/auth.js';
import {
  attachToolRegistry,
  createToolRegistry,
  defaultAnnotations,
  isToolVisible,
} from './toolRegistry.js';
import type { ToolRegistrySources } from './toolRegistry.js';
import type { McpToolDefinition, ToolCatalogEntry, ToolExclusion } from './types.js';

const noop = async (): Promise<Record<string, never>> => ({});

function entry(overrides: Partial<ToolCatalogEntry> = {}): ToolCatalogEntry {
  return { summary: 'List the widgets of the project', input: 'none', ...overrides };
}
const EXCLUDED: ToolExclusion = { reason: 'session-only', note: 'Synthetic exclusion' };
type Decide = ToolRegistrySources['isAllowed'];
const allowAll: Decide = () => 'allowed';

interface Scenario {
  catalog?: Record<string, ToolCatalogEntry>;
  exclusions?: Record<string, ToolExclusion>;
  adminRoutes?: ReadonlySet<string>;
  isAllowed?: Decide;
  routes: (app: FastifyInstance) => void;
}

/** A bare app with the registry's onRoute listener; freezes with a stub logger. */
async function run(scenario: Scenario) {
  const app = Fastify({ logger: false });
  const registry = createToolRegistry({
    catalog: scenario.catalog ?? {},
    exclusions: scenario.exclusions ?? {},
    adminRoutes: scenario.adminRoutes ?? new Set<string>(),
    isAllowed: scenario.isAllowed ?? allowAll,
  });
  app.addHook('onRoute', (route) => registry.collect(route));
  scenario.routes(app);
  await app.ready();
  const log = { error: jest.fn(), info: jest.fn() };
  registry.freeze(log);
  await app.close();
  return { registry, log };
}

const errorCalls = (log: { error: jest.Mock }) =>
  log.error.mock.calls.map(([fields]) => fields as Record<string, unknown>);

describe('defaultAnnotations', () => {
  it.each([
    ['GET', true, false, true],
    ['POST', false, false, false],
    ['PUT', false, false, true],
    ['PATCH', false, false, true],
    ['DELETE', false, true, true],
  ] as const)('%s', (method, readOnly, destructive, idempotent) => {
    expect(defaultAnnotations(method)).toEqual({
      readOnlyHint: readOnly,
      destructiveHint: destructive,
      idempotentHint: idempotent,
      openWorldHint: false,
    });
  });
});

describe('registry defects: the route is hidden and one error is logged', () => {
  const cases: {
    name: string;
    code: string;
    key: string;
    scenario: () => Scenario;
    detail?: unknown;
  }[] = [
    {
      // Mutation caught: exposing a route that has no catalog entry.
      name: 'a route without a catalog or exclusion entry',
      code: 'no-entry',
      key: 'GET /api/widgets',
      scenario: () => ({ routes: (app) => void app.get('/api/widgets', noop) }),
    },
    {
      // Mutation caught: the exclusion check running after the catalog check.
      name: 'a route in both lists',
      code: 'both-lists',
      key: 'GET /api/widgets',
      scenario: () => ({
        catalog: { 'GET /api/widgets': entry() },
        exclusions: { 'GET /api/widgets': EXCLUDED },
        routes: (app) => void app.get('/api/widgets', noop),
      }),
    },
    {
      name: 'a catalog key without a route',
      code: 'stale-entry',
      key: 'GET /api/gone',
      scenario: () => ({ catalog: { 'GET /api/gone': entry() }, routes: () => undefined }),
    },
    {
      name: 'an exclusion key without a route',
      code: 'stale-entry',
      key: 'GET /api/gone-too',
      scenario: () => ({ exclusions: { 'GET /api/gone-too': EXCLUDED }, routes: () => undefined }),
    },
    {
      name: 'a method MCP does not support',
      code: 'unsupported-method',
      key: 'OPTIONS /api/widgets',
      detail: 'OPTIONS',
      scenario: () => ({
        catalog: { 'OPTIONS /api/widgets': entry() },
        routes: (app) => void app.options('/api/widgets', noop),
      }),
    },
    {
      name: 'a summary that breaks the rules',
      code: 'bad-summary',
      key: 'GET /api/widgets',
      scenario: () => ({
        catalog: { 'GET /api/widgets': entry({ summary: 'short' }) },
        routes: (app) => void app.get('/api/widgets', noop),
      }),
    },
    {
      name: 'a schema-less route without input',
      code: 'input-missing',
      key: 'GET /api/widgets',
      scenario: () => ({
        catalog: { 'GET /api/widgets': entry({ input: undefined }) },
        routes: (app) => void app.get('/api/widgets', noop),
      }),
    },
    {
      name: 'input on a route that has a querystring schema',
      code: 'input-not-allowed',
      key: 'GET /api/widgets',
      scenario: () => ({
        catalog: { 'GET /api/widgets': entry({ input: 'none' }) },
        routes: (app) =>
          void app.get(
            '/api/widgets',
            { schema: { querystring: { type: 'object', properties: { q: { type: 'string' } } } } },
            noop,
          ),
      }),
    },
    {
      name: 'input on a route that has a body schema',
      code: 'input-not-allowed',
      key: 'POST /api/widgets',
      scenario: () => ({
        catalog: { 'POST /api/widgets': entry({ input: 'none' }) },
        routes: (app) =>
          void app.post(
            '/api/widgets',
            { schema: { body: { type: 'object', properties: { a: { type: 'string' } } } } },
            noop,
          ),
      }),
    },
    {
      name: 'a GET with readOnlyHint false',
      code: 'bad-hints',
      key: 'GET /api/widgets',
      scenario: () => ({
        catalog: { 'GET /api/widgets': entry({ hints: { readOnlyHint: false } }) },
        routes: (app) => void app.get('/api/widgets', noop),
      }),
    },
    {
      name: 'a tool that is read-only and destructive',
      code: 'bad-hints',
      key: 'POST /api/widgets',
      scenario: () => ({
        catalog: {
          'POST /api/widgets': entry({ hints: { readOnlyHint: true, destructiveHint: true } }),
        },
        routes: (app) => void app.post('/api/widgets', noop),
      }),
    },
    {
      // Mutation caught: an admin-scope catalog entry on a route the policy does not list.
      name: 'admin scope on a route that is not an admin route',
      code: 'scope-mismatch',
      key: 'GET /api/widgets',
      scenario: () => ({
        catalog: { 'GET /api/widgets': entry({ scope: 'admin' }) },
        routes: (app) => void app.get('/api/widgets', noop),
      }),
    },
    {
      // Mutation caught: an admin route that silently loses its admin scope.
      name: 'an admin route without admin scope',
      code: 'scope-mismatch',
      key: 'GET /api/widgets',
      scenario: () => ({
        catalog: { 'GET /api/widgets': entry() },
        adminRoutes: new Set(['GET /api/widgets']),
        routes: (app) => void app.get('/api/widgets', noop),
      }),
    },
    {
      name: 'a derived name longer than 48 characters',
      code: 'bad-name',
      key: `GET /api/${'abcdefgh-'.repeat(6)}end`,
      scenario: () => ({
        catalog: { [`GET /api/${'abcdefgh-'.repeat(6)}end`]: entry() },
        routes: (app) => void app.get(`/api/${'abcdefgh-'.repeat(6)}end`, noop),
      }),
    },
    {
      name: 'a query name equal to a path name',
      code: 'schema-collision',
      key: 'GET /api/widgets/:id',
      detail: 'id',
      scenario: () => ({
        catalog: { 'GET /api/widgets/:id': entry({ input: undefined }) },
        routes: (app) =>
          void app.get(
            '/api/widgets/:id',
            { schema: { querystring: { type: 'object', properties: { id: { type: 'string' } } } } },
            noop,
          ),
      }),
    },
    {
      name: 'a catalog input that is not an object schema',
      code: 'unsupported-schema',
      key: 'GET /api/widgets',
      detail: 'input',
      scenario: () => ({
        catalog: { 'GET /api/widgets': entry({ input: { type: 'string' } }) },
        routes: (app) => void app.get('/api/widgets', noop),
      }),
    },
    {
      // Mutation caught: a catalog entry that widens what the policy allows (A5).
      name: 'a route the OAuth policy refuses',
      code: 'policy-refused',
      key: 'GET /api/widgets',
      scenario: () => ({
        catalog: { 'GET /api/widgets': entry() },
        isAllowed: () => 'session_required',
        routes: (app) => void app.get('/api/widgets', noop),
      }),
    },
  ];

  it.each(cases)('$code: $name', async ({ code, key, scenario, detail }) => {
    const { registry, log } = await run(scenario());
    const found = registry.problems.filter((p) => p.key === key && p.code === code);
    expect(found).toHaveLength(1);
    if (detail !== undefined) expect(found[0]?.detail).toBe(detail);
    expect(registry.list().find((tool) => tool.key === key)).toBeUndefined();
    const logged = errorCalls(log).filter((f) => f.mcpTool === key && f.problem === code);
    expect(logged).toHaveLength(1);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ mcpTool: key, problem: code }),
      code === 'stale-entry'
        ? 'MCP tool registry: entry without a route'
        : 'MCP tool registry: route not exposed',
    );
  });

  it('hides only the defective route and keeps the healthy ones', async () => {
    const { registry, log } = await run({
      catalog: { 'GET /api/good': entry() },
      routes: (app) => {
        app.get('/api/good', noop);
        app.get('/api/unlisted', noop);
      },
    });
    expect(registry.list().map((tool) => tool.key)).toEqual(['GET /api/good']);
    expect(registry.problems.map((p) => p.key)).toEqual(['GET /api/unlisted']);
    expect(errorCalls(log)).toHaveLength(1);
  });

  it('hides both routes of a duplicate name and names the other key', async () => {
    const { registry, log } = await run({
      catalog: { 'GET /api/a-b': entry(), 'GET /api/a_b': entry() },
      routes: (app) => {
        app.get('/api/a-b', noop);
        app.get('/api/a_b', noop);
      },
    });
    expect(registry.list()).toEqual([]);
    expect(registry.problems).toEqual([
      { key: 'GET /api/a-b', code: 'duplicate-name', detail: 'GET /api/a_b' },
      { key: 'GET /api/a_b', code: 'duplicate-name', detail: 'GET /api/a-b' },
    ]);
    expect(errorCalls(log).map((f) => f.problem)).toEqual(['duplicate-name', 'duplicate-name']);
  });

  it('asks the policy with both scopes, a placeholder per path param and no user', async () => {
    const isAllowed = jest.fn<Decide>(() => 'allowed');
    await run({
      catalog: { 'GET /api/widgets/:id/parts/:partId': entry() },
      isAllowed,
      routes: (app) => void app.get('/api/widgets/:id/parts/:partId', noop),
    });
    expect(isAllowed).toHaveBeenCalledTimes(1);
    const [method, pattern, scopes, params, userId] = isAllowed.mock.calls[0] as Parameters<Decide>;
    expect([method, pattern, scopes, userId]).toEqual([
      'GET',
      '/api/widgets/:id/parts/:partId',
      ['project', 'admin'],
      '',
    ]);
    expect(Object.keys(params as object)).toEqual(['id', 'partId']);
  });

  it('does not log a problem for a route in the exclusions only', async () => {
    const { registry, log } = await run({
      exclusions: { 'GET /api/secret': EXCLUDED },
      routes: (app) => void app.get('/api/secret', noop),
    });
    expect(registry.list()).toEqual([]);
    expect(registry.problems).toEqual([]);
    expect(log.error).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(
      { tools: 0, excluded: 1, problems: 0 },
      'MCP tool registry ready',
    );
  });
});

describe('healthy tools', () => {
  it('builds name, title, description, annotations, scope, roles and input map', async () => {
    const { registry } = await run({
      catalog: {
        'GET /api/widgets/:id': entry({ summary: 'Get one widget' }),
        'POST /api/widgets': entry({
          summary: 'Create a widget',
          input: undefined,
          hints: { idempotentHint: true, openWorldHint: true },
        }),
        'DELETE /api/widgets/:id': entry({ summary: 'Delete a widget' }),
      },
      routes: (app) => {
        app.get('/api/widgets/:id', noop);
        app.post(
          '/api/widgets',
          { schema: { body: { type: 'object', properties: { name: { type: 'string' } } } } },
          noop,
        );
        app.delete('/api/widgets/:id', noop);
      },
    });
    expect(registry.problems).toEqual([]);

    const get = registry.get('get_widgets_by_id') as McpToolDefinition;
    expect(get).toMatchObject({
      name: 'get_widgets_by_id',
      title: 'Get one widget',
      description: 'Get one widget\nGET /api/widgets/:id',
      annotations: defaultAnnotations('GET'),
      requiredScope: 'project',
      requiredRoles: null,
      method: 'GET',
      pattern: '/api/widgets/:id',
      key: 'GET /api/widgets/:id',
      inputMap: { path: ['id'], query: [], body: { kind: 'none' } },
    });
    expect(get.inputSchema.required).toEqual(['id']);

    const post = registry.get('post_widgets') as McpToolDefinition;
    expect(post.annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    });
    expect(post.inputMap.body).toEqual({ kind: 'flat', fields: ['name'] });

    expect(registry.get('delete_widgets_by_id')?.annotations.destructiveHint).toBe(true);
  });

  it('adds the administration sentence and scope to an admin tool only', async () => {
    const { registry } = await run({
      catalog: {
        'POST /api/admin-things': entry({ summary: 'Do an admin thing', scope: 'admin' }),
        'GET /api/plain': entry({ summary: 'Do a plain thing' }),
      },
      adminRoutes: new Set(['POST /api/admin-things']),
      routes: (app) => {
        app.post('/api/admin-things', { preHandler: requireRole('admin') }, noop);
        app.get('/api/plain', noop);
      },
    });
    const admin = registry.get('post_admin_things') as McpToolDefinition;
    expect(admin.description).toBe(
      'Do an admin thing\nPOST /api/admin-things\nRequires the Administration scope.',
    );
    expect(admin.requiredScope).toBe('admin');
    expect(admin.requiredRoles).toEqual(['admin']);
    const plain = registry.get('get_plain') as McpToolDefinition;
    expect(plain.description).toBe('Do a plain thing\nGET /api/plain');
    expect(plain.description).not.toContain('Administration');
    expect(plain.requiredScope).toBe('project');
  });

  it('reads requiredRoles from the preHandler: single, list, intersection, plain function', async () => {
    const plain = async (): Promise<void> => undefined;
    const { registry } = await run({
      catalog: {
        'GET /api/one': entry(),
        'GET /api/list': entry(),
        'GET /api/both': entry(),
        'GET /api/mixed': entry(),
        'GET /api/disjoint': entry(),
        'GET /api/none': entry(),
      },
      routes: (app) => {
        app.get('/api/one', { preHandler: requireRole('admin') }, noop);
        app.get('/api/list', { preHandler: [requireRole('admin', 'member')] }, noop);
        app.get(
          '/api/both',
          { preHandler: [requireRole('admin', 'member'), requireRole('member')] },
          noop,
        );
        app.get('/api/mixed', { preHandler: [plain, requireRole('member')] }, noop);
        app.get(
          '/api/disjoint',
          { preHandler: [requireRole('admin'), requireRole('member')] },
          noop,
        );
        app.get('/api/none', { preHandler: [plain] }, noop);
      },
    });
    const roles = (name: string) => registry.get(name)?.requiredRoles;
    expect(roles('get_one')).toEqual(['admin']);
    expect(roles('get_list')).toEqual(['admin', 'member']);
    expect(roles('get_both')).toEqual(['member']);
    expect(roles('get_mixed')).toEqual(['member']);
    expect(roles('get_disjoint')).toEqual([]);
    expect(roles('get_none')).toBeNull();
  });

  it('lists tools sorted by name and returns undefined for an unknown name', async () => {
    const { registry } = await run({
      catalog: {
        'GET /api/zeta': entry(),
        'GET /api/alpha': entry(),
        'GET /api/mid': entry(),
      },
      routes: (app) => {
        app.get('/api/zeta', noop);
        app.get('/api/alpha', noop);
        app.get('/api/mid', noop);
      },
    });
    expect(registry.list().map((t) => t.name)).toEqual(['get_alpha', 'get_mid', 'get_zeta']);
    expect(registry.get('get_nothing')).toBeUndefined();
    expect(registry.get('constructor')).toBeUndefined();
  });

  it('deep-freezes tools, the list and the problems', async () => {
    const { registry } = await run({
      catalog: { 'GET /api/w': entry() },
      routes: (app) => {
        app.get('/api/w', noop);
        app.get('/api/unlisted', noop);
      },
    });
    const tool = registry.list()[0] as McpToolDefinition;
    expect(Object.isFrozen(registry.list())).toBe(true);
    expect(Object.isFrozen(tool)).toBe(true);
    expect(Object.isFrozen(tool.annotations)).toBe(true);
    expect(Object.isFrozen(tool.inputSchema.properties)).toBe(true);
    expect(Object.isFrozen(registry.problems)).toBe(true);
    expect(() => {
      (tool as { name: string }).name = 'changed';
    }).toThrow(TypeError);
  });

  it('detaches the tool schema from the route schema object', async () => {
    const querystring = { type: 'object', properties: { q: { type: 'string' } } };
    const { registry } = await run({
      catalog: { 'GET /api/w': entry({ input: undefined }) },
      routes: (app) => void app.get('/api/w', { schema: { querystring } }, noop),
    });
    expect(registry.get('get_w')?.inputSchema.properties.q).not.toBe(querystring.properties.q);
  });
});

describe('route collection', () => {
  it('ignores HEAD routes, non-/api routes and a trailing-slash duplicate', async () => {
    const { registry } = await run({
      catalog: { 'GET /api/w': entry() },
      routes: (app) => {
        app.get('/api/w', noop); // Fastify adds the HEAD route itself
        app.get('/api/w/', noop);
        app.get('/health', noop);
        app.get('/api', noop);
      },
    });
    expect(registry.problems).toEqual([]);
    expect(registry.list().map((t) => t.key)).toEqual(['GET /api/w']);
  });

  it('collects every method of a multi-method route, upper-cased', async () => {
    const { registry } = await run({
      catalog: {
        'GET /api/m': entry({ summary: 'Get the multi thing' }),
        'POST /api/m': entry({ summary: 'Post the multi thing' }),
      },
      routes: (app) =>
        void app.route({ method: ['get', 'POST'] as never, url: '/api/m', handler: noop }),
    });
    expect(registry.problems).toEqual([]);
    expect(registry.list().map((t) => t.key)).toEqual(['GET /api/m', 'POST /api/m']);
  });

  it('keeps the first collected route when a key repeats', () => {
    const controller = createToolRegistry({
      catalog: { 'GET /api/dup': entry({ input: undefined }) },
      exclusions: {},
      adminRoutes: new Set(),
      isAllowed: allowAll,
    });
    const route = (querystring?: unknown): RouteOptions =>
      ({
        method: 'GET',
        url: '/api/dup',
        schema: querystring ? { querystring } : undefined,
        handler: noop,
      }) as unknown as RouteOptions;
    controller.collect(route({ type: 'object', properties: { first: { type: 'string' } } }));
    controller.collect(route({ type: 'object', properties: { second: { type: 'string' } } }));
    controller.freeze({ error: jest.fn(), info: jest.fn() });
    expect(Object.keys(controller.get('get_dup')?.inputSchema.properties ?? {})).toEqual(['first']);
  });
});

describe('lifecycle', () => {
  it('throws on list() and get() before ready, and on collect() after freeze', () => {
    const controller = createToolRegistry({ catalog: {}, exclusions: {} });
    expect(controller.frozen).toBe(false);
    expect(() => controller.list()).toThrow('not ready');
    expect(() => controller.get('x')).toThrow('not ready');
    controller.freeze({ error: jest.fn(), info: jest.fn() });
    expect(controller.frozen).toBe(true);
    expect(() =>
      controller.collect({ method: 'GET', url: '/api/late', handler: noop } as RouteOptions),
    ).toThrow('frozen');
  });

  it('freezes once: a second freeze logs nothing and changes nothing', () => {
    const controller = createToolRegistry({ catalog: {}, exclusions: {} });
    const log = { error: jest.fn(), info: jest.fn() };
    controller.freeze(log);
    controller.freeze(log);
    expect(log.info).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith(
      { tools: 0, excluded: 0, problems: 0 },
      'MCP tool registry ready',
    );
  });

  it('uses the real catalog, exclusions and policy by default', () => {
    const controller = createToolRegistry();
    controller.freeze({ error: jest.fn(), info: jest.fn() });
    // Nothing was collected, so every catalog and exclusion key is stale.
    expect(controller.list()).toEqual([]);
    expect(controller.problems).toHaveLength(237);
    expect(controller.problems.every((p) => p.code === 'stale-entry')).toBe(true);
  });
});

describe('attachToolRegistry', () => {
  function captureLogs() {
    const lines: Record<string, unknown>[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(JSON.parse(String(chunk)) as Record<string, unknown>);
        done();
      },
    });
    return { lines, stream };
  }

  it('decorates the app, freezes at onReady and logs the counts', async () => {
    const { lines, stream } = captureLogs();
    const app = Fastify({ logger: { level: 'info', stream } });
    const registry = attachToolRegistry(app, {
      catalog: { 'GET /api/w': entry() },
      exclusions: { 'GET /api/x': EXCLUDED },
      adminRoutes: new Set(),
      isAllowed: allowAll,
    });
    app.get('/api/w', noop);
    app.get('/api/x', noop);
    expect(app.mcpTools).toBe(registry);
    expect(() => app.mcpTools.list()).toThrow();
    await app.ready();
    expect(app.mcpTools.frozen).toBe(true);
    expect(app.mcpTools.list().map((t) => t.key)).toEqual(['GET /api/w']);
    const ready = lines.find((l) => l.msg === 'MCP tool registry ready');
    expect(ready).toMatchObject({ tools: 1, excluded: 1, problems: 0 });
    await app.close();
  });

  // Mutation caught: a defect in the registry stopping the app from starting (fail closed, A6).
  it('logs an unlisted route as an error and still starts', async () => {
    const { lines, stream } = captureLogs();
    const app = Fastify({ logger: { level: 'info', stream } });
    attachToolRegistry(app, { catalog: {}, exclusions: {}, adminRoutes: new Set() });
    app.get('/api/new-route', noop);
    await expect(app.ready()).resolves.toBeDefined();
    const errors = lines.filter((l) => l.level === 50);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      mcpTool: 'GET /api/new-route',
      problem: 'no-entry',
      msg: 'MCP tool registry: route not exposed',
    });
    expect(app.mcpTools.list()).toEqual([]);
    await app.close();
  });

  it('never fails startup: an exception while building exposes zero tools', async () => {
    const { lines, stream } = captureLogs();
    const app = Fastify({ logger: { level: 'info', stream } });
    attachToolRegistry(app, {
      catalog: { 'GET /api/w': entry() },
      exclusions: {},
      adminRoutes: new Set(),
      isAllowed: () => {
        throw new Error('policy exploded');
      },
    });
    app.get('/api/w', noop);
    await expect(app.ready()).resolves.toBeDefined();
    expect(app.mcpTools.list()).toEqual([]);
    expect(app.mcpTools.problems).toEqual([]);
    const failure = lines.find((l) => l.msg === 'MCP tool registry failed; no tools exposed');
    expect(failure).toBeDefined();
    expect(lines.filter((l) => l.level === 50)).toHaveLength(1);
    expect(lines.find((l) => l.msg === 'MCP tool registry ready')).toMatchObject({
      tools: 0,
      excluded: 0,
      problems: 0,
    });
    await app.close();
  });
});

describe('isToolVisible', () => {
  const tool = (
    requiredScope: 'project' | 'admin',
    requiredRoles: McpToolDefinition['requiredRoles'],
  ) => ({ requiredScope, requiredRoles }) as McpToolDefinition;

  it('shows a project tool to a project or admin scope and any role', () => {
    for (const scopes of [['project'], ['admin'], ['project', 'admin']] as const) {
      for (const role of ['admin', 'member'] as const) {
        expect(isToolVisible(tool('project', null), { scopes, role })).toBe(true);
      }
    }
  });

  // Mutation caught: ORing scope and role instead of ANDing them.
  it.each([
    [['project'], 'admin', false],
    [['project'], 'member', false],
    [['admin'], 'admin', true],
    [['admin'], 'member', false],
    [['project', 'admin'], 'admin', true],
    [['project', 'admin'], 'member', false],
  ] as const)('admin tool, scopes %j, role %s: %s', (scopes, role, visible) => {
    expect(isToolVisible(tool('admin', ['admin']), { scopes, role })).toBe(visible);
  });

  it('hides a role-restricted project tool from a member, even with the admin scope', () => {
    expect(isToolVisible(tool('project', ['admin']), { scopes: ['project'], role: 'member' })).toBe(
      false,
    );
    expect(
      isToolVisible(tool('project', ['admin']), { scopes: ['project', 'admin'], role: 'member' }),
    ).toBe(false);
    expect(isToolVisible(tool('project', ['admin']), { scopes: ['project'], role: 'admin' })).toBe(
      true,
    );
  });

  it('hides a tool whose role list is empty from everyone', () => {
    expect(isToolVisible(tool('project', []), { scopes: ['admin'], role: 'admin' })).toBe(false);
  });
});
