/**
 * Parity test of the MCP tool registry (ADR-043 §11): builds the real app once and checks that
 * every /api route is either a tool (toolCatalog.ts) or an exclusion (toolExclusions.ts).
 *
 * If this file fails after you added or removed a route, the message names the route:
 *  - new route: add `METHOD /path` to TOOL_CATALOG (it becomes an MCP tool) or to
 *    TOOL_EXCLUSIONS (with a reason); a route with neither is not exposed.
 *  - removed or renamed route: delete or rename its catalog or exclusion entry.
 */
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as realFastify from 'fastify';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { normalizeRouteUrl, isApiTokenRouteAllowed } from '../plugins/apiTokenPolicy.js';
import { isOAuthRouteAllowed } from '../plugins/oauthPolicy.js';
import {
  ALLOWED_ROUTES,
  SESSION_ONLY_ROUTES,
  PUBLIC_ROUTES,
} from '../test-helpers/apiTokenRoutes.js';
import { TOOL_CATALOG } from './toolCatalog.js';
import { TOOL_EXCLUSIONS } from './toolExclusions.js';
import { TOOL_NAME_PATTERN } from './toolNames.js';
import { attachToolRegistry, createToolRegistry } from './toolRegistry.js';
import type { McpToolDefinition } from './types.js';

interface Collected {
  key: string;
  handler: string;
  hasQuerystring: boolean;
  hasBody: boolean;
}
const collected = new Map<string, Collected>();
jest.unstable_mockModule('fastify', () => ({
  ...realFastify,
  default: (opts: FastifyServerOptions) => {
    const instance = realFastify.default(opts);
    instance.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) {
        if (method === 'HEAD' || !route.url.startsWith('/api/')) continue;
        const key = `${method} ${normalizeRouteUrl(route.url)}`;
        if (collected.has(key)) continue;
        collected.set(key, {
          key,
          handler: String(route.handler),
          hasQuerystring: route.schema?.querystring !== undefined,
          hasBody: route.schema?.body !== undefined,
        });
      }
    });
    return instance;
  },
}));
const { buildApp } = await import('../app.js');

// Hand-written on purpose: a policy change must fail here, not silently move a route.
const ADMIN_SCOPE_KEYS = [
  'POST /api/users',
  'PATCH /api/users/:id',
  'DELETE /api/users/:id',
  'POST /api/users/:id/unlock',
  'POST /api/backups',
  'DELETE /api/backups/:filename',
  'POST /api/backups/:filename/restore',
];
const ADMIN_ROLE_KEYS = [
  ...ADMIN_SCOPE_KEYS,
  'GET /api/backups',
  'GET /api/backups/scheduler-status',
  'GET /api/settings/integrations',
];
const FILE_BYTE_ROUTES = [
  'GET /api/paperless/documents/:id/preview',
  'GET /api/paperless/documents/:id/thumb',
  'POST /api/paperless/documents',
  'POST /api/photos',
  'GET /api/photos/:id/file',
  'GET /api/photos/:id/thumbnail',
  'PUT /api/photos/:id/annotation',
  'GET /api/backups/:filename/download',
  'POST /api/backups/upload',
];
const BYTE_MARKERS =
  /request\.(file|files|parts|saveRequestFiles)\(|\.toBuffer\(|createReadStream\(|reply\.raw\b|sendFile\(|content-disposition|reply\.type\(|header\(\s*['"]content-type['"]/i;

const split = (key: string): [string, string] => {
  const i = key.indexOf(' ');
  return [key.slice(0, i), key.slice(i + 1)];
};

describe('MCP tool registry against the real app', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;
  let tools: readonly McpToolDefinition[];
  let byKey: Map<string, McpToolDefinition>;

  beforeAll(async () => {
    originalEnv = { ...process.env };
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-mcp-registry-test-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';
    app = await buildApp();
    await app.ready();
    tools = app.mcpTools.list();
    byKey = new Map(tools.map((tool) => [tool.key, tool]));
  });

  afterAll(async () => {
    if (app) await app.close();
    process.env = originalEnv;
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  // T1 / AC1
  it('exposes 208 tools, exactly the catalog keys', () => {
    expect(tools).toHaveLength(208);
    expect(tools.map((t) => t.key).sort()).toEqual(Object.keys(TOOL_CATALOG).sort());
    expect(app.mcpTools.frozen).toBe(true);
  });

  // T2 / AC2
  describe('parity', () => {
    it('has no registry problem; each one names the route and what to do', () => {
      const lines = app.mcpTools.problems.map(
        (p) => `${p.code}: ${p.key}${p.detail ? ` (${p.detail})` : ''}`,
      );
      expect(lines).toEqual([]);
    });

    it('has every /api route in exactly one of the catalog and the exclusions', () => {
      const keys = [...collected.keys()];
      const neither = keys.filter(
        (k) => !Object.hasOwn(TOOL_CATALOG, k) && !Object.hasOwn(TOOL_EXCLUSIONS, k),
      );
      const both = keys.filter(
        (k) => Object.hasOwn(TOOL_CATALOG, k) && Object.hasOwn(TOOL_EXCLUSIONS, k),
      );
      // A route in `neither` is new: add `METHOD /path` to TOOL_CATALOG or TOOL_EXCLUSIONS.
      expect({ neither, both }).toEqual({ neither: [], both: [] });
    });

    it('sees all 238 routes the API token policy lists know about', () => {
      const listed = [...ALLOWED_ROUTES, ...SESSION_ONLY_ROUTES, ...PUBLIC_ROUTES];
      expect(collected.size).toBe(238);
      expect([...collected.keys()].sort()).toEqual([...listed].sort());
    });
  });

  // T3 / AC3
  it('has no catalog or exclusion key without a route', () => {
    const stale = [...Object.keys(TOOL_CATALOG), ...Object.keys(TOOL_EXCLUSIONS)].filter(
      (k) => !collected.has(k),
    );
    // A key in `stale` names a route that no longer exists: delete or rename its entry.
    expect(stale).toEqual([]);
  });

  // T4 / AC4
  it('has input exactly on the schema-less routes', () => {
    const wrong: string[] = [];
    for (const [key, entry] of Object.entries(TOOL_CATALOG)) {
      const route = collected.get(key);
      const schemaLess = route !== undefined && !route.hasQuerystring && !route.hasBody;
      if (schemaLess !== (entry.input !== undefined)) wrong.push(key);
    }
    expect(wrong).toEqual([]);
    expect(Object.values(TOOL_CATALOG).filter((e) => e.input !== undefined)).toHaveLength(109);
  });

  // T5 / AC5
  it('derives unique, valid, stable names', () => {
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect([name, TOOL_NAME_PATTERN.test(name)]).toEqual([name, true]);
    expect([...names].sort()).toEqual(names);
    expect(app.mcpTools.get('get_work_items')?.key).toBe('GET /api/work-items');
    expect(app.mcpTools.get('get_work_items_by_id')?.key).toBe('GET /api/work-items/:id');
    expect(app.mcpTools.get('delete_vendors_invoices_deposits_by_id')?.key).toBe(
      'DELETE /api/vendors/:vendorId/invoices/:invoiceId/deposits/:id',
    );
    expect(app.mcpTools.get('post_undo_by_id')?.key).toBe('POST /api/undo/:token');
    expect(Math.max(...names.map((n) => n.length))).toBeLessThanOrEqual(48);
  });

  // T6 / AC6
  describe('input schemas', () => {
    it('wraps the body of a route whose body field is named like a path parameter', () => {
      const tool = byKey.get('PATCH /api/vendors/:vendorId/invoices/:invoiceId');
      expect(tool?.inputMap.body).toEqual({ kind: 'wrapped' });
      expect(tool?.inputSchema.required).toEqual(
        expect.arrayContaining(['vendorId', 'invoiceId', 'body']),
      );
    });

    it('flattens the diary body and keeps its real field named "body"', () => {
      const tool = byKey.get('POST /api/diary-entries');
      expect(tool?.inputMap.body.kind).toBe('flat');
      expect(tool?.inputSchema.properties).toHaveProperty('body');
      expect(tool?.inputMap.body).toMatchObject({ fields: expect.arrayContaining(['body']) });
    });

    it('exposes the bank report upload (#2426) as a flat, open-world tool with its text overrides', () => {
      const tool = byKey.get('POST /api/source-reports/paperless-upload');
      expect(tool?.name).toBe('post_source_reports_paperless_upload');
      expect(tool?.annotations).toEqual({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      });
      expect(tool?.inputMap.body.kind).toBe('flat');
      expect(tool?.inputSchema.properties).not.toHaveProperty('body');
      expect(tool?.inputSchema.properties).toHaveProperty('coverLetter');
      expect(tool?.inputSchema.properties).toHaveProperty('usageTexts');
      expect(tool?.inputSchema.required).toEqual(
        expect.arrayContaining(['type', 'sourceId', 'language', 'title']),
      );
    });

    it('turns the missing vendorId of the deposit routes into a required string', () => {
      const tool = byKey.get('GET /api/vendors/:vendorId/invoices/:invoiceId/deposits');
      expect(tool?.inputSchema.properties.vendorId).toEqual({ type: 'string' });
      expect(tool?.inputSchema.required).toContain('vendorId');
    });

    it('has no top-level combinator on the anyOf body routes', () => {
      for (const key of ['POST /api/source-reports/mark-claimed', 'PATCH /api/photos/tags']) {
        const schema = byKey.get(key)?.inputSchema as unknown as Record<string, unknown>;
        for (const keyword of ['anyOf', 'oneOf', 'allOf', 'not', 'if', 'minProperties']) {
          expect([key, Object.hasOwn(schema, keyword)]).toEqual([key, false]);
        }
      }
    });

    it('is an object schema with additionalProperties false on every tool', () => {
      for (const tool of tools) {
        expect([tool.key, tool.inputSchema.type]).toEqual([tool.key, 'object']);
        expect([tool.key, tool.inputSchema.additionalProperties]).toEqual([tool.key, false]);
        for (const name of tool.inputSchema.required) {
          expect([tool.key, name, name in tool.inputSchema.properties]).toEqual([
            tool.key,
            name,
            true,
          ]);
        }
      }
    });

    it('lists every path parameter of the pattern as a required input', () => {
      for (const tool of tools) {
        const params = tool.pattern
          .split('/')
          .filter((s) => s.startsWith(':'))
          .map((s) => s.slice(1));
        expect([tool.key, tool.inputMap.path]).toEqual([tool.key, params]);
        for (const p of params) expect(tool.inputSchema.required).toContain(p);
      }
    });
  });

  // T7 / AC7
  describe('annotations', () => {
    it('makes every GET tool read-only and non-destructive', () => {
      for (const tool of tools.filter((t) => t.method === 'GET')) {
        expect([tool.key, tool.annotations.readOnlyHint]).toEqual([tool.key, true]);
        expect([tool.key, tool.annotations.destructiveHint]).toEqual([tool.key, false]);
      }
    });

    it('makes every DELETE tool destructive', () => {
      for (const tool of tools.filter((t) => t.method === 'DELETE')) {
        expect([tool.key, tool.annotations.destructiveHint]).toEqual([tool.key, true]);
      }
    });

    it('never combines read-only with destructive and always sets all four hints', () => {
      for (const tool of tools) {
        expect([
          tool.key,
          tool.annotations.readOnlyHint && tool.annotations.destructiveHint,
        ]).toEqual([tool.key, false]);
        expect(Object.keys(tool.annotations).sort()).toEqual([
          'destructiveHint',
          'idempotentHint',
          'openWorldHint',
          'readOnlyHint',
        ]);
      }
    });
  });

  // T8 / AC8
  it('excludes the 30 routes of Appendix B: 7 file-transfer, 15 session-only, 6 auth-flow, 2 infrastructure', () => {
    const entries = Object.entries(TOOL_EXCLUSIONS);
    expect(entries).toHaveLength(30);
    const count = (reason: string) => entries.filter(([, e]) => e.reason === reason).length;
    expect([
      count('file-transfer'),
      count('session-only'),
      count('auth-flow'),
      count('infrastructure'),
    ]).toEqual([7, 15, 6, 2]);
    for (const [key] of entries) expect([key, byKey.has(key)]).toEqual([key, false]);
  });

  // T9 / AC9
  it.each([
    'DELETE /api/photos/:id/annotation',
    'GET /api/photos',
    'GET /api/photos/:id',
    'PATCH /api/photos/:id',
    'GET /api/paperless/documents',
    'GET /api/paperless/documents/:id',
    'GET /api/backups',
    'GET /api/backups/scheduler-status',
  ])('keeps %s a tool', (key) => {
    expect(byKey.has(key)).toBe(true);
  });

  // T10 / AC10
  describe('OAuth policy', () => {
    it('allows every tool with both scopes (the registry is a subset of the policy)', () => {
      const refused = tools.filter((t) => {
        const [method, pattern] = split(t.key);
        return (
          isOAuthRouteAllowed(
            method,
            pattern,
            ['project', 'admin'],
            { id: 'someone-else' },
            'u',
          ) !== 'allowed'
        );
      });
      expect(refused.map((t) => t.key)).toEqual([]);
    });

    it('refuses every route that is not a tool', () => {
      const notTools = [...collected.keys()].filter((k) => !byKey.has(k));
      expect(notTools).toHaveLength(30);
      for (const key of notTools) {
        const [method, pattern] = split(key);
        expect([
          key,
          isOAuthRouteAllowed(method, pattern, ['project', 'admin'], { id: 'x' }, 'u'),
        ]).toEqual([key, 'session_required']);
      }
    });
  });

  // T11 / AC11, A4
  describe('admin tools', () => {
    it('carries the admin scope on exactly the 7 administration routes', () => {
      expect(
        tools
          .filter((t) => t.requiredScope === 'admin')
          .map((t) => t.key)
          .sort(),
      ).toEqual([...ADMIN_SCOPE_KEYS].sort());
      expect(
        Object.entries(TOOL_CATALOG)
          .filter(([, e]) => e.scope === 'admin')
          .map(([k]) => k)
          .sort(),
      ).toEqual([...ADMIN_SCOPE_KEYS].sort());
    });

    it('requires the admin role on exactly the 7 plus the 3 admin-only project tools', () => {
      expect(
        tools
          .filter((t) => t.requiredRoles !== null)
          .map((t) => t.key)
          .sort(),
      ).toEqual([...ADMIN_ROLE_KEYS].sort());
      for (const key of ADMIN_ROLE_KEYS) {
        expect([key, byKey.get(key)?.requiredRoles]).toEqual([key, ['admin']]);
      }
      for (const key of [
        'GET /api/backups',
        'GET /api/backups/scheduler-status',
        'GET /api/settings/integrations',
      ]) {
        expect([key, byKey.get(key)?.requiredScope]).toEqual([key, 'project']);
      }
    });
  });

  // T12 / AC12
  describe('no file bytes', () => {
    // Positive control: without it a regex that matches nothing would pass the next test.
    it.each(FILE_BYTE_ROUTES)('the byte scan sees the file handler of %s', (key) => {
      const handler = collected.get(key)?.handler;
      expect(handler).toBeDefined();
      expect([key, BYTE_MARKERS.test(handler as string)]).toEqual([key, true]);
    });

    it('finds no multipart, stream or content-type marker in any tool handler', () => {
      const offending = tools.filter((t) => BYTE_MARKERS.test(collected.get(t.key)?.handler ?? ''));
      expect(offending.map((t) => t.key)).toEqual([]);
    });

    it('has a handler source for every tool', () => {
      for (const tool of tools) {
        expect([tool.key, (collected.get(tool.key)?.handler ?? '').length > 0]).toEqual([
          tool.key,
          true,
        ]);
      }
    });
  });

  // T13
  it('keeps the serialized tool list under 200 KB (the paging assumption)', () => {
    expect(JSON.stringify(tools).length).toBeLessThan(200_000);
  });

  it('collects all 30 excluded routes and reports no problem (startup summary 208 / 30 / 0)', () => {
    expect(app.mcpTools.problems).toHaveLength(0);
    expect(Object.keys(TOOL_EXCLUSIONS).filter((k) => collected.has(k)).length).toBe(30);
  });
});

describe('a route without a catalog entry (fail closed)', () => {
  // Mutation caught: a new route being exposed (or reachable with an OAuth token) by default.
  it('is not a tool, not reachable with an OAuth token and logs one error; startup survives', async () => {
    const app = Fastify({ logger: false });
    const registry = createToolRegistry();
    app.addHook('onRoute', (route) => registry.collect(route));
    app.get('/api/areas/:id/brand-new-thing', async () => ({}));
    await expect(app.ready()).resolves.toBeDefined();
    const log = { error: jest.fn(), info: jest.fn() };
    registry.freeze(log);

    const key = 'GET /api/areas/:id/brand-new-thing';
    expect(registry.list().find((t) => t.key === key)).toBeUndefined();
    expect(registry.problems.filter((p) => p.key === key)).toEqual([
      expect.objectContaining({ key, code: 'no-entry' }),
    ]);
    const logged = log.error.mock.calls.filter(
      ([fields]) => (fields as { mcpTool?: string }).mcpTool === key,
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]?.[0]).toMatchObject({ problem: 'no-entry' });

    // the API token policy would allow its family; the OAuth policy must not
    expect(isApiTokenRouteAllowed('GET', '/api/areas/:id/brand-new-thing')).toBe(true);
    for (const scopes of [['project'], ['project', 'admin']] as const) {
      expect(
        isOAuthRouteAllowed('GET', '/api/areas/:id/brand-new-thing', scopes, { id: 'x' }, 'u'),
      ).toBe('session_required');
    }
    await app.close();
  });

  it('is also hidden when attached with the real sources, and the app still starts', async () => {
    const app = Fastify({ logger: false });
    attachToolRegistry(app);
    app.post('/api/work-items/:id/imaginary', async () => ({}));
    await expect(app.ready()).resolves.toBeDefined();
    expect(app.mcpTools.list()).toEqual([]);
    expect(
      app.mcpTools.problems.find((p) => p.key === 'POST /api/work-items/:id/imaginary')?.code,
    ).toBe('no-entry');
    await app.close();
  });
});
