/**
 * Unit tests of the /mcp authentication helpers (#2424, ADR-043 §10): the Authorization header
 * reader, the exact WWW-Authenticate challenge strings and the admin step-up scan.
 */
import { describe, it, expect } from '@jest/globals';
import {
  insufficientScopeChallenge,
  invalidTokenChallenge,
  MCP_SCOPE_CHALLENGE,
  needsAdminStepUp,
  readMcpBearer,
  resourceMetadataUrl,
} from './mcpAuth.js';
import type { McpToolDefinition } from './types.js';

const ISSUER = 'https://cornerstone.example.com';
const METADATA = `${ISSUER}/.well-known/oauth-protected-resource/mcp`;
const TOKEN = `csat_${'ab'.repeat(32)}`;

describe('readMcpBearer', () => {
  it.each([
    ['a missing header', undefined],
    ['an empty header', ''],
    ['another scheme', 'Basic dXNlcjpwYXNz'],
    ['the scheme alone', 'Bearer'],
    ['the scheme with only blanks', 'Bearer    '],
    ['a scheme glued to the value', 'Bearercsat_abc'],
  ])('does not count %s as a sent token', (_name, header) => {
    expect(readMcpBearer(header)).toEqual({ sent: false, secret: null });
  });

  it('returns a csat_ access token as the secret', () => {
    expect(readMcpBearer(`Bearer ${TOKEN}`)).toEqual({ sent: true, secret: TOKEN });
  });

  it('reads the scheme case-insensitively and trims the header', () => {
    expect(readMcpBearer(`  bEaReR   ${TOKEN}  `)).toEqual({ sent: true, secret: TOKEN });
  });

  it('counts a personal cst_ token as sent but never as a usable secret', () => {
    expect(readMcpBearer(`Bearer cst_${'0'.repeat(64)}`)).toEqual({ sent: true, secret: null });
  });

  it('counts any other non-empty value as sent without a secret', () => {
    expect(readMcpBearer('Bearer not-a-token')).toEqual({ sent: true, secret: null });
  });
});

describe('challenges', () => {
  it('names the protected-resource metadata of the /mcp resource', () => {
    expect(resourceMetadataUrl(ISSUER)).toBe(METADATA);
    expect(MCP_SCOPE_CHALLENGE).toBe('project');
  });

  it('answers a request without a token with the plain challenge', () => {
    expect(invalidTokenChallenge(ISSUER, false)).toBe(
      `Bearer resource_metadata="${METADATA}", scope="project"`,
    );
  });

  it('adds error="invalid_token" first when a token was sent', () => {
    expect(invalidTokenChallenge(ISSUER, true)).toBe(
      `Bearer error="invalid_token", resource_metadata="${METADATA}", scope="project"`,
    );
  });

  it('names project and admin in the insufficient_scope challenge', () => {
    expect(insufficientScopeChallenge(ISSUER)).toBe(
      `Bearer error="insufficient_scope", scope="project admin", resource_metadata="${METADATA}"`,
    );
  });
});

describe('needsAdminStepUp', () => {
  const tool = (over: Partial<McpToolDefinition>): McpToolDefinition =>
    ({ name: 'x', requiredScope: 'project', requiredRoles: null, ...over }) as McpToolDefinition;
  const TOOLS: Record<string, McpToolDefinition> = {
    post_users: tool({ name: 'post_users', requiredScope: 'admin', requiredRoles: ['admin'] }),
    admin_any_role: tool({ name: 'admin_any_role', requiredScope: 'admin', requiredRoles: null }),
    admin_member_only: tool({
      name: 'admin_member_only',
      requiredScope: 'admin',
      requiredRoles: ['member'],
    }),
    get_work_items: tool({ name: 'get_work_items' }),
    get_backups: tool({ name: 'get_backups', requiredScope: 'project', requiredRoles: ['admin'] }),
  };
  const getTool = (name: string) => TOOLS[name];
  const adminProject = { role: 'admin', scopes: ['project'] } as const;
  const call = (name: unknown, id: unknown = 1, extra: Record<string, unknown> = {}) => ({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, ...extra },
  });

  it('is true for an admin without the admin scope calling an admin tool', () => {
    expect(needsAdminStepUp(call('post_users'), getTool, adminProject)).toBe(true);
  });

  it('is true for an admin-scope tool open to every role', () => {
    expect(needsAdminStepUp(call('admin_any_role'), getTool, adminProject)).toBe(true);
  });

  it('scans every message of a batch', () => {
    const batch = [
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      call('get_work_items', 2),
      call('post_users', 3),
    ];
    expect(needsAdminStepUp(batch, getTool, adminProject)).toBe(true);
    expect(needsAdminStepUp(batch.slice(0, 2), getTool, adminProject)).toBe(false);
  });

  it('is false once the grant carries the admin scope', () => {
    expect(
      needsAdminStepUp(call('post_users'), getTool, {
        role: 'admin',
        scopes: ['project', 'admin'],
      }),
    ).toBe(false);
  });

  it('is false for a member, whose call is answered as an unknown tool instead', () => {
    expect(
      needsAdminStepUp(call('post_users'), getTool, { role: 'member', scopes: ['project'] }),
    ).toBe(false);
  });

  it('is false for a notification (no id is not a request)', () => {
    expect(
      needsAdminStepUp(
        { jsonrpc: '2.0', method: 'tools/call', params: { name: 'post_users' } },
        getTool,
        adminProject,
      ),
    ).toBe(false);
  });

  it('is false for a project tool, an admin-role tool of the project scope and an unknown tool', () => {
    expect(needsAdminStepUp(call('get_work_items'), getTool, adminProject)).toBe(false);
    expect(needsAdminStepUp(call('get_backups'), getTool, adminProject)).toBe(false);
    expect(needsAdminStepUp(call('no_such_tool'), getTool, adminProject)).toBe(false);
  });

  it('is false when the admin tool is closed to the admin role anyway', () => {
    expect(needsAdminStepUp(call('admin_member_only'), getTool, adminProject)).toBe(false);
  });

  it.each([
    ['a non-object body', 'text'],
    ['null', null],
    ['an empty batch', []],
    ['a batch of non-objects', [1, 'a', null, [call('post_users')]]],
    [
      'another method',
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { name: 'post_users' } },
    ],
    ['missing params', { jsonrpc: '2.0', id: 1, method: 'tools/call' }],
    ['array params', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: ['post_users'] }],
    ['a non-string tool name', call(42)],
  ])('is false for %s', (_name, body) => {
    expect(needsAdminStepUp(body, getTool, adminProject)).toBe(false);
  });
});
