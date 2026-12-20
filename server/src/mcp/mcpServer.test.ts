/**
 * Full-app tests of the MCP tools (#2424, ADR-043 §10, §11): `tools/list` filtered by scope and
 * live role, paged by cursor; `tools/call` for every route kind, errors and the invisible-tool rule.
 * One app per file. Synthetic data only.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { oauthGrants, users } from '../db/schema.js';
import * as userService from '../services/userService.js';
import {
  createUserWithSession,
  mcpPost,
  modernRequest,
  nextIp,
  OAUTH_TEST_ISSUER,
  seedAccessToken,
  startOAuthApp,
} from '../test-helpers/oauthFlow.js';
import type { OAuthTestApp } from '../test-helpers/oauthFlow.js';
import { decodeToolCursor, encodeToolCursor, visibleSetHash } from './mcpCursor.js';
import { deriveToolName } from './toolNames.js';
import { TOOL_EXCLUSIONS } from './toolExclusions.js';
import { isToolVisible } from './toolRegistry.js';
import type { McpToolDefinition } from './types.js';

/** A parsed JSON response; the shape is asserted per test. */
type Json = ReturnType<typeof JSON.parse>;

const ADMIN_SCOPE_KEYS = [
  'POST /api/users',
  'PATCH /api/users/:id',
  'DELETE /api/users/:id',
  'POST /api/users/:id/unlock',
  'POST /api/backups',
  'DELETE /api/backups/:filename',
  'POST /api/backups/:filename/restore',
];
const ADMIN_ROLE_ONLY_NAMES = [
  'get_backups',
  'get_backups_scheduler_status',
  'get_settings_integrations',
];
const STEP_UP_CHALLENGE = `Bearer error="insufficient_scope", scope="project admin", resource_metadata="${OAUTH_TEST_ISSUER}/.well-known/oauth-protected-resource/mcp"`;

interface Rpc {
  statusCode: number;
  headers: Record<string, unknown>;
  json: Json;
  raw: string;
}

describe('MCP tools (tools/list and tools/call)', () => {
  let t: OAuthTestApp;
  let app: FastifyInstance;
  let admin: { id: string; cookie: string };
  let member: { id: string; cookie: string };
  let tokens: {
    adminFull: string;
    adminProject: string;
    memberProject: string;
    memberAdminSeed: string;
  };
  let rpcId = 0;

  const rpc = async (
    token: string,
    method: string,
    params?: Record<string, unknown>,
    headers: Record<string, string> = {},
  ): Promise<Rpc> => {
    const res = await mcpPost(app, {
      token,
      body: { jsonrpc: '2.0', id: ++rpcId, method, ...(params && { params }) },
      headers,
    });
    return {
      statusCode: res.statusCode,
      headers: res.headers,
      json: JSON.parse(res.body),
      raw: res.body,
    };
  };
  const callTool = (token: string, name: string, args?: unknown) =>
    rpc(token, 'tools/call', { name, ...(args !== undefined && { arguments: args }) });
  const listPage = (token: string, cursor?: string) =>
    rpc(token, 'tools/list', cursor === undefined ? undefined : { cursor });
  const allPages = async (token: string): Promise<Array<Json>> => {
    const pages: Array<Json> = [];
    let cursor: string | undefined;
    do {
      const page = await listPage(token, cursor);
      pages.push(page.json.result);
      cursor = page.json.result.nextCursor;
    } while (cursor !== undefined);
    return pages;
  };
  const rest = async (
    cookie: string,
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    payload?: unknown,
  ) => {
    const res = await app.inject({
      method,
      url,
      remoteAddress: nextIp(),
      headers: { cookie, ...(payload !== undefined && { 'content-type': 'application/json' }) },
      ...(payload !== undefined && { payload: JSON.stringify(payload) }),
    });
    return { statusCode: res.statusCode, body: res.body === '' ? null : JSON.parse(res.body) };
  };
  const visibleNames = (scopes: Array<'project' | 'admin'>, role: 'admin' | 'member'): string[] =>
    app.mcpTools
      .list()
      .filter((tool) => isToolVisible(tool, { scopes, role }))
      .map((tool) => tool.name);
  const namesOf = (pages: Array<Json>): string[] =>
    pages.flatMap((page) => page.tools.map((tool: { name: string }) => tool.name));
  const sameId = (raw: string): string => raw.replace(/"id":\d+/, '"id":0');
  const userCount = (): number => app.db.select().from(users).all().length;

  beforeAll(async () => {
    t = await startOAuthApp();
    app = t.app;
    admin = await createUserWithSession(app, 'mcp-admin@example.com', 'admin');
    member = await createUserWithSession(app, 'mcp-member@example.com', 'member');
    tokens = {
      adminFull: seedAccessToken(app, admin.id, { scope: 'project admin' }).secret,
      adminProject: seedAccessToken(app, admin.id, { scope: 'project' }).secret,
      memberProject: seedAccessToken(app, member.id, { scope: 'project' }).secret,
      // A member cannot consent to the admin scope; the row is seeded to prove the role check holds
      memberAdminSeed: seedAccessToken(app, member.id, { scope: 'project admin' }).secret,
    };
  });

  afterAll(async () => {
    await t.close();
  });

  describe('tools/list', () => {
    it('lists every tool of an admin with the admin scope, 50 per page, in strictly ascending order', async () => {
      const pages = await allPages(tokens.adminFull);
      const expected = visibleNames(['project', 'admin'], 'admin');
      expect(expected.length).toBeGreaterThan(200);
      const sizes = pages.map((page) => page.tools.length);
      expect(sizes.slice(0, -1).every((size) => size === 50)).toBe(true);
      expect(sizes.at(-1)).toBe(expected.length - 50 * (pages.length - 1));
      expect(pages.at(-1)!.nextCursor).toBeUndefined();
      expect(pages.slice(0, -1).every((page) => typeof page.nextCursor === 'string')).toBe(true);
      const names = namesOf(pages);
      expect(names).toEqual(expected);
      expect(names.every((name, i) => i === 0 || names[i - 1]! < name)).toBe(true);
    });

    it('lists the same pages again on a repeated call (stable order)', async () => {
      expect(namesOf(await allPages(tokens.adminFull))).toEqual(
        namesOf(await allPages(tokens.adminFull)),
      );
    });

    it('describes each tool with exactly name, title, description, inputSchema and four boolean hints', async () => {
      const tool = (await listPage(tokens.adminFull)).json.result.tools[0];
      expect(Object.keys(tool).sort()).toEqual([
        'annotations',
        'description',
        'inputSchema',
        'name',
        'title',
      ]);
      expect(Object.keys(tool.annotations).sort()).toEqual([
        'destructiveHint',
        'idempotentHint',
        'openWorldHint',
        'readOnlyHint',
      ]);
      expect(Object.values(tool.annotations).every((hint) => typeof hint === 'boolean')).toBe(true);
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.additionalProperties).toBe(false);
    });

    it('hides the seven admin-scope tools from an admin whose grant is project only', async () => {
      const names = namesOf(await allPages(tokens.adminProject));
      const adminScopeNames = app.mcpTools
        .list()
        .filter((tool) => ADMIN_SCOPE_KEYS.includes(tool.key))
        .map((tool) => tool.name);
      expect(adminScopeNames).toHaveLength(7);
      for (const name of adminScopeNames) expect(names).not.toContain(name);
      for (const name of ADMIN_ROLE_ONLY_NAMES) expect(names).toContain(name);
      expect(names).toEqual(visibleNames(['project'], 'admin'));
    });

    it.each([
      ['a member with project', 'memberProject'],
      ['a member whose seeded grant also carries admin', 'memberAdminSeed'],
    ] as const)(
      'hides every admin tool and the three admin-role reads from %s',
      async (_name, key) => {
        const names = namesOf(await allPages(tokens[key]));
        const adminScopeNames = app.mcpTools
          .list()
          .filter((tool) => ADMIN_SCOPE_KEYS.includes(tool.key))
          .map((tool) => tool.name);
        for (const name of [...adminScopeNames, ...ADMIN_ROLE_ONLY_NAMES]) {
          expect(names).not.toContain(name);
        }
        expect(names).toEqual(visibleNames(['project'], 'member'));
        expect(names).toContain('get_work_items');
      },
    );

    it('serves the modern era from the same list with a five-minute private cache hint', async () => {
      const first = modernRequest(1, 'tools/list');
      const res = await mcpPost(app, {
        token: tokens.memberProject,
        body: first.body,
        headers: first.headers,
      });
      const result = JSON.parse(res.body).result;
      expect(result).toMatchObject({ ttlMs: 300000, cacheScope: 'private' });
      expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual(
        visibleNames(['project'], 'member').slice(0, 50),
      );
      const next = modernRequest(2, 'tools/list', { cursor: result.nextCursor });
      const second = await mcpPost(app, {
        token: tokens.memberProject,
        body: next.body,
        headers: next.headers,
      });
      expect(JSON.parse(second.body).result.tools[0].name).toBe(
        visibleNames(['project'], 'member')[50],
      );
    });

    describe('cursor errors answer -32602 and a valid cursor continues the list', () => {
      const hashOf = (scopes: Array<'project' | 'admin'>, role: 'admin' | 'member') =>
        visibleSetHash(visibleNames(scopes, role));

      it('accepts the cursor the server issued', async () => {
        const first = await listPage(tokens.memberProject);
        const decoded = decodeToolCursor(
          first.json.result.nextCursor,
          hashOf(['project'], 'member'),
          207,
        );
        expect(decoded).toBe(50);
        const second = await listPage(tokens.memberProject, first.json.result.nextCursor);
        expect(second.json.result.tools[0].name).toBe(visibleNames(['project'], 'member')[50]);
      });

      it.each([
        ['garbage', () => 'not-a-cursor'],
        ['an empty cursor', () => ''],
        [
          'offset zero with the right hash',
          () => encodeToolCursor(0, hashOf(['project'], 'member')),
        ],
        ['an offset beyond the end', () => encodeToolCursor(5000, hashOf(['project'], 'member'))],
        ['an offset off a page boundary', () => encodeToolCursor(7, hashOf(['project'], 'member'))],
      ])('rejects %s', async (_name, cursor) => {
        const res = await listPage(tokens.memberProject, cursor());
        expect(res.statusCode).toBe(200);
        expect(res.json.error).toMatchObject({
          code: -32602,
          message: expect.stringContaining('Invalid cursor'),
        });
        expect(res.json.result).toBeUndefined();
      });

      it("rejects an admin's cursor replayed by a member (hash of a different list)", async () => {
        const adminCursor = (await listPage(tokens.adminFull)).json.result.nextCursor;
        const res = await listPage(tokens.memberProject, adminCursor);
        expect(res.json.error.code).toBe(-32602);
      });

      it('rejects a cursor from a list that has since changed (the grant lost the admin tools)', async () => {
        const cursor = (await listPage(tokens.adminFull)).json.result.nextCursor;
        const res = await listPage(tokens.adminProject, cursor);
        expect(res.json.error.code).toBe(-32602);
      });
    });
  });

  describe('tools/call', () => {
    describe('unknown, invisible and excluded tools', () => {
      it('answers an unknown tool with -32602 and the name', async () => {
        const res = await callTool(tokens.adminFull, 'no_such_tool', {});
        expect(res.statusCode).toBe(200);
        expect(res.json.error).toEqual({ code: -32602, message: 'Unknown tool: no_such_tool' });
      });

      it('answers an admin-scope tool for a member exactly like an unknown tool, name apart', async () => {
        const unknown = await callTool(tokens.memberProject, 'no_such_tool', {
          email: 'x@example.com',
        });
        const hidden = await callTool(tokens.memberProject, 'post_users', {
          email: 'x@example.com',
        });
        expect(sameId(hidden.raw).replace('post_users', 'NAME')).toBe(
          sameId(unknown.raw).replace('no_such_tool', 'NAME'),
        );
        expect(hidden.statusCode).toBe(unknown.statusCode);
        expect(
          Object.keys(hidden.headers)
            .filter((h) => h !== 'date' && h !== 'content-length')
            .sort(),
        ).toEqual(
          Object.keys(unknown.headers)
            .filter((h) => h !== 'date' && h !== 'content-length')
            .sort(),
        );
        expect(hidden.headers['www-authenticate']).toBeUndefined();
      });

      it.each(ADMIN_ROLE_ONLY_NAMES)(
        'answers %s for a member exactly like an unknown tool',
        async (name) => {
          const unknown = await callTool(tokens.memberProject, 'zz_unknown_tool', {});
          const hidden = await callTool(tokens.memberProject, name, {});
          expect(sameId(hidden.raw).replace(name, 'NAME')).toBe(
            sameId(unknown.raw).replace('zz_unknown_tool', 'NAME'),
          );
        },
      );

      it('answers a project tool name the same way even with the admin scope seeded on a member', async () => {
        const res = await callTool(tokens.memberAdminSeed, 'delete_users_by_id', { id: admin.id });
        expect(res.json.error).toEqual({
          code: -32602,
          message: 'Unknown tool: delete_users_by_id',
        });
      });

      it('can reach no excluded route (file bytes, session-only, auth flow, infrastructure) as any caller', async () => {
        const excluded = Object.entries(TOOL_EXCLUSIONS).map(([key]) => {
          const [method, pattern] = key.split(' ') as [string, string];
          return { key, name: deriveToolName(method, pattern) };
        });
        expect(excluded.length).toBeGreaterThan(20);
        const registered = new Set(app.mcpTools.list().map((tool) => tool.key));
        for (const entry of excluded) expect(registered.has(entry.key)).toBe(false);
        for (const entry of excluded) {
          const tool = app.mcpTools.get(entry.name);
          if (tool !== undefined) {
            // A name shared with a different, listed route: that route is a tool, this one is not
            expect(tool.key).not.toBe(entry.key);
            continue;
          }
          for (const token of [tokens.adminFull, tokens.memberProject]) {
            const res = await callTool(token, entry.name, {});
            expect(res.json.error).toEqual({
              code: -32602,
              message: `Unknown tool: ${entry.name}`,
            });
          }
        }
      });

      it('has no tool for any file-transfer or backup-download route, so no call can return file bytes', () => {
        const fileRoutes = Object.entries(TOOL_EXCLUSIONS)
          .filter(([, entry]) => entry.reason === 'file-transfer')
          .map(([key]) => key);
        expect(fileRoutes).toEqual(
          expect.arrayContaining([
            'GET /api/photos/:id/file',
            'POST /api/photos',
            'POST /api/paperless/documents',
          ]),
        );
        const keys = app.mcpTools.list().map((tool) => tool.key);
        for (const key of [
          ...fileRoutes,
          'GET /api/backups/:filename/download',
          'POST /api/backups/upload',
        ]) {
          expect(keys).not.toContain(key);
        }
      });
    });

    describe('admin step-up', () => {
      it('refuses an admin-scope tool for an admin grant without the scope with 403 and the challenge', async () => {
        const before = userCount();
        const res = await callTool(tokens.adminProject, 'post_users', {
          email: 'stepup@example.com',
          displayName: 'Step Up',
          role: 'member',
        });
        expect(res.statusCode).toBe(403);
        expect(res.json.error.code).toBe('OAUTH_INSUFFICIENT_SCOPE');
        expect(res.headers['www-authenticate']).toBe(STEP_UP_CHALLENGE);
        expect(userCount()).toBe(before);
      });

      it('scans every message of a batch: the admin call last in the batch still refuses the whole request', async () => {
        const before = userCount();
        const res = await mcpPost(app, {
          token: tokens.adminProject,
          body: [
            { jsonrpc: '2.0', id: 1, method: 'ping' },
            {
              jsonrpc: '2.0',
              id: 2,
              method: 'tools/call',
              params: { name: 'get_config', arguments: {} },
            },
            {
              jsonrpc: '2.0',
              id: 3,
              method: 'tools/call',
              params: {
                name: 'post_users',
                arguments: { email: 'batch@example.com', displayName: 'Batch', role: 'member' },
              },
            },
          ],
        });
        expect(res.statusCode).toBe(403);
        expect(res.headers['www-authenticate']).toBe(STEP_UP_CHALLENGE);
        expect(userCount()).toBe(before);
      });

      it('lets a batch of project tools through as one request', async () => {
        const res = await mcpPost(app, {
          token: tokens.adminProject,
          body: [
            {
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name: 'get_config', arguments: {} },
            },
            {
              jsonrpc: '2.0',
              id: 2,
              method: 'tools/call',
              params: { name: 'get_users_me', arguments: {} },
            },
          ],
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body) as Array<{
          id: number;
          result: { structuredContent: unknown };
        }>;
        expect(body.map((message) => message.id).sort()).toEqual([1, 2]);
        expect(body.every((message) => message.result.structuredContent !== undefined)).toBe(true);
      });

      it('runs the admin tool once the grant carries the admin scope', async () => {
        const res = await callTool(tokens.adminFull, 'post_users', {
          email: 'created-by-agent@example.com',
          displayName: 'Created By Agent',
          password: 'a-strong-synthetic-password-1',
          role: 'member',
          authProvider: 'local',
        });
        expect(res.json.result.isError).toBeUndefined();
        expect(res.json.result.structuredContent.user).toMatchObject({
          email: 'created-by-agent@example.com',
        });
      });

      it('answers a duplicate create with the route 409 as a tool error', async () => {
        const res = await callTool(tokens.adminFull, 'post_users', {
          email: 'created-by-agent@example.com',
          displayName: 'Again',
          password: 'a-strong-synthetic-password-1',
          role: 'member',
          authProvider: 'local',
        });
        expect(res.json.result.isError).toBe(true);
        expect(res.json.result.structuredContent.status).toBe(409);
        expect(res.json.result.structuredContent.error.code).toEqual(expect.any(String));
      });

      it('refuses PATCH on the own user as session-only (403 SESSION_REQUIRED) even with the admin scope', async () => {
        const res = await callTool(tokens.adminFull, 'patch_users_by_id', {
          id: admin.id,
          displayName: 'Renamed',
        });
        expect(res.json.result.isError).toBe(true);
        expect(res.json.result.structuredContent).toMatchObject({
          status: 403,
          error: { code: 'SESSION_REQUIRED' },
        });
      });
    });

    describe('route kinds', () => {
      it('GET without arguments returns the REST body as structuredContent and as text', async () => {
        const res = await callTool(tokens.memberProject, 'get_config');
        const rest1 = await rest(member.cookie, 'GET', '/api/config');
        const result = res.json.result;
        expect(result.isError).toBeUndefined();
        expect(result.structuredContent).toEqual(rest1.body);
        expect(result.content).toHaveLength(1);
        expect(result.content[0].type).toBe('text');
        expect(JSON.parse(result.content[0].text)).toEqual(rest1.body);
      });

      it('GET /api/users/me runs as the grant user', async () => {
        const res = await callTool(tokens.memberProject, 'get_users_me', {});
        expect(res.json.result.structuredContent).toEqual(
          (await rest(member.cookie, 'GET', '/api/users/me')).body,
        );
        expect(res.json.result.structuredContent.id).toBe(member.id);
      });

      it('POST with a flat body creates the record as the grant user, and GET by id reads it back', async () => {
        const created = await callTool(tokens.memberProject, 'post_work_items', {
          title: 'Mcp created task',
          description: 'from the agent',
        });
        const task = created.json.result.structuredContent;
        expect(created.json.result.isError).toBeUndefined();
        expect(task).toMatchObject({ title: 'Mcp created task', description: 'from the agent' });
        expect(task.createdBy.id).toBe(member.id);
        const read = await callTool(tokens.memberProject, 'get_work_items_by_id', { id: task.id });
        expect(read.json.result.structuredContent).toEqual(
          (await rest(member.cookie, 'GET', `/api/work-items/${task.id}`)).body,
        );
      });

      it('GET with query arguments applies them (pageSize) and stringifies numbers', async () => {
        for (const title of ['Query one', 'Query two', 'Query three']) {
          await callTool(tokens.memberProject, 'post_work_items', { title });
        }
        const res = await callTool(tokens.memberProject, 'get_work_items', { pageSize: 2 });
        const content = res.json.result.structuredContent;
        expect(content.items).toHaveLength(2);
        expect(content.pagination).toMatchObject({ pageSize: 2 });
        expect(content).toEqual(
          (await rest(member.cookie, 'GET', '/api/work-items?pageSize=2')).body,
        );
      });

      it('URL-encodes a path argument so it cannot change the route', async () => {
        const res = await callTool(tokens.memberProject, 'get_work_items_by_id', { id: 'a/b?c=d' });
        expect(res.json.result.isError).toBe(true);
        expect(res.json.result.structuredContent.status).toBe(404);
        expect(res.json.result.structuredContent.error.code).toBe('NOT_FOUND');
      });

      it('maps a route answer with no body to {status}', async () => {
        const created = await callTool(tokens.memberProject, 'post_work_items', {
          title: 'To delete',
        });
        const id = created.json.result.structuredContent.id;
        const deleted = await callTool(tokens.memberProject, 'delete_work_items_by_id', { id });
        expect(deleted.json.result.isError).toBeUndefined();
        expect(deleted.json.result.structuredContent).toMatchObject({ status: expect.any(Number) });
        expect(deleted.json.result.structuredContent.status).toBeGreaterThanOrEqual(200);
        const gone = await callTool(tokens.memberProject, 'get_work_items_by_id', { id });
        expect(gone.json.result.structuredContent.status).toBe(404);
      });

      it('passes the Undo token of a status change through, and the token restores the old status', async () => {
        const created = await callTool(tokens.memberProject, 'post_work_items', {
          title: 'Undo me',
        });
        const id = created.json.result.structuredContent.id;
        const original = created.json.result.structuredContent.status;
        const patched = await callTool(tokens.memberProject, 'patch_work_items_by_id', {
          id,
          status: 'in_progress',
        });
        const body = patched.json.result.structuredContent;
        expect(body.status ?? body.workItem?.status).toBe('in_progress');
        expect(body.undo.token).toEqual(expect.any(String));
        const undone = await callTool(tokens.memberProject, 'post_undo_by_id', {
          token: body.undo.token,
        });
        expect(undone.json.result.isError).toBeUndefined();
        const after = await callTool(tokens.memberProject, 'get_work_items_by_id', { id });
        expect(after.json.result.structuredContent.status).toBe(original);
      });

      it('does not let another user use the Undo token (the dispatch runs as the grant user)', async () => {
        const created = await callTool(tokens.memberProject, 'post_work_items', { title: 'Mine' });
        const id = created.json.result.structuredContent.id;
        const patched = await callTool(tokens.memberProject, 'patch_work_items_by_id', {
          id,
          status: 'in_progress',
        });
        const other = await createUserWithSession(app, 'mcp-other@example.com', 'member');
        const otherToken = seedAccessToken(app, other.id, { scope: 'project' }).secret;
        const res = await callTool(otherToken, 'post_undo_by_id', {
          token: patched.json.result.structuredContent.undo.token,
        });
        expect(res.json.result.isError).toBe(true);
        expect(res.json.result.structuredContent.status).toBeGreaterThanOrEqual(400);
      });
    });

    describe('errors of the route and of the arguments', () => {
      it('maps a validation error of the route to a tool error with the standard body', async () => {
        const res = await callTool(tokens.memberProject, 'post_work_items', {
          description: 'no title',
        });
        expect(res.json.result.isError).toBe(true);
        const content = res.json.result.structuredContent;
        expect(content.status).toBe(400);
        expect(content.error.code).toBe('VALIDATION_ERROR');
        expect(content.error.message).toEqual(expect.any(String));
        expect(JSON.parse(res.json.result.content[0].text)).toEqual(content);
      });

      it('maps a 404 of the route to a tool error', async () => {
        const res = await callTool(tokens.memberProject, 'get_work_items_by_id', {
          id: 'does-not-exist',
        });
        expect(res.json.result.structuredContent).toEqual({
          status: 404,
          error: { code: 'NOT_FOUND', message: expect.any(String) },
        });
      });

      it.each([
        [
          'an unknown argument',
          'get_work_items_by_id',
          { id: 'x', extra: 1 },
          'unknown-argument',
          ['extra'],
        ],
        ['a missing path argument', 'get_work_items_by_id', {}, 'missing-path-param', ['id']],
        ['a dot path argument', 'get_work_items_by_id', { id: '..' }, 'bad-path-param', ['id']],
        [
          'an object path argument',
          'get_work_items_by_id',
          { id: { a: 1 } },
          'bad-path-param',
          ['id'],
        ],
      ])(
        'answers %s with a 400 tool error and never calls the route',
        async (_name, tool, args, problem, names) => {
          const res = await callTool(tokens.memberProject, tool, args);
          expect(res.json.result.isError).toBe(true);
          expect(res.json.result.structuredContent).toMatchObject({
            status: 400,
            error: { code: 'VALIDATION_ERROR', details: { problem, arguments: names } },
          });
        },
      );

      it('rejects arguments that are not an object at the protocol level before any dispatch', async () => {
        const before = userCount();
        const res = await callTool(tokens.memberProject, 'get_work_items_by_id', ['x']);
        expect(res.statusCode).toBe(200);
        expect(res.json.result).toBeUndefined();
        expect(res.json.error.code).toBe(-32602);
        expect(userCount()).toBe(before);
      });

      it('reports the server version of the APP_VERSION variable in initialize', async () => {
        const previous = process.env.APP_VERSION;
        process.env.APP_VERSION = '9.8.7-test';
        try {
          const res = await rpc(tokens.memberProject, 'initialize', {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'test-agent', version: '1.0.0' },
          });
          expect(res.json.result.serverInfo).toEqual({
            name: 'cornerstone',
            version: '9.8.7-test',
          });
        } finally {
          if (previous === undefined) delete process.env.APP_VERSION;
          else process.env.APP_VERSION = previous;
        }
      });

      it('rejects a call without a tool name at the protocol level', async () => {
        const res = await rpc(tokens.memberProject, 'tools/call', { arguments: {} });
        expect(res.json.error.code).toBe(-32602);
      });
    });

    describe('no file bytes', () => {
      const callTexts = async (token: string, name: string, args: unknown) => {
        const res = await callTool(token, name, args);
        return res.json.result as {
          content: Array<{ type: string; text: string }>;
          structuredContent: unknown;
        };
      };
      const assertTextOnly = (result: { content: Array<{ type: string; text: string }> }) => {
        expect(result.content.length).toBeGreaterThan(0);
        for (const entry of result.content) {
          expect(entry.type).toBe('text');
          expect(() => JSON.parse(entry.text)).not.toThrow();
        }
        const strings: string[] = [];
        const walk = (value: unknown): void => {
          if (typeof value === 'string') strings.push(value);
          else if (Array.isArray(value)) value.forEach(walk);
          else if (typeof value === 'object' && value !== null) Object.values(value).forEach(walk);
        };
        for (const entry of result.content) walk(JSON.parse(entry.text));
        for (const value of strings) {
          expect(value.length > 4096 && /^[A-Za-z0-9+/=]+$/.test(value)).toBe(false);
        }
      };

      it.each([
        ['get_photos', { entityType: 'work_item', entityId: 'w1' }],
        ['get_photos_spots', {}],
        ['get_paperless_status', {}],
      ])('returns only JSON text for %s', async (name, args) => {
        assertTextOnly(await callTexts(tokens.adminFull, name, args));
      });

      it('returns only JSON text for the backups list of an admin', async () => {
        assertTextOnly(await callTexts(tokens.adminFull, 'get_backups', {}));
      });

      it('has no tool whose pattern ends in /file, /thumbnail, /thumb or /download', () => {
        for (const tool of app.mcpTools.list() as readonly McpToolDefinition[]) {
          expect(tool.pattern).not.toMatch(/\/(file|thumbnail|thumb|download)$/);
        }
      });
    });
  });

  describe('live role and last use', () => {
    it('removes the admin tools and refuses their call right after the user is demoted', async () => {
      const demoted = await createUserWithSession(app, 'mcp-demoted@example.com', 'admin');
      const token = seedAccessToken(app, demoted.id, { scope: 'project admin' }).secret;
      expect(namesOf(await allPages(token))).toContain('post_users');
      expect((await callTool(token, 'get_backups', {})).json.result.isError).toBeUndefined();

      userService.updateUserById(app.db, demoted.id, { role: 'member' });

      const names = namesOf(await allPages(token));
      expect(names).not.toContain('post_users');
      expect(names).not.toContain('get_backups');
      expect(names).toEqual(visibleNames(['project', 'admin'], 'member'));
      const res = await callTool(token, 'post_users', {
        email: 'late@example.com',
        displayName: 'Late',
        role: 'member',
      });
      expect(res.statusCode).toBe(200);
      expect(res.json.error).toEqual({ code: -32602, message: 'Unknown tool: post_users' });
    });

    it('records the grant use on the first call and not again within five minutes', async () => {
      const fresh = await createUserWithSession(app, 'mcp-lastused@example.com', 'member');
      const seeded = seedAccessToken(app, fresh.id, { scope: 'project' });
      const lastUsed = () =>
        app.db.select().from(oauthGrants).where(eq(oauthGrants.id, seeded.grantId)).get()!
          .lastUsedAt;
      expect(lastUsed()).toBeNull();
      await callTool(seeded.secret, 'get_config');
      const first = lastUsed();
      expect(first).not.toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 15));
      await callTool(seeded.secret, 'get_config');
      expect(lastUsed()).toBe(first);
    });
  });
});
