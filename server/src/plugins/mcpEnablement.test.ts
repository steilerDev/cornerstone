import { describe, it, expect, afterEach } from '@jest/globals';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { Writable } from 'node:stream';
import fp from 'fastify-plugin';
import { loadConfig } from './config.js';
import mcpEnablementPlugin, {
  resolveMcpActivation,
  mcpStartupLogLine,
  requireMcpActive,
} from './mcpEnablement.js';
import type { McpActivation } from './mcpEnablement.js';

type Cfg = Parameters<typeof resolveMcpActivation>[0];
const cfg = (o: Partial<Cfg> = {}): Cfg => ({
  mcpEnabled: undefined,
  externalUrl: undefined,
  secureCookies: true,
  ...o,
});

describe('resolveMcpActivation', () => {
  it('is inactive "disabled" when MCP_ENABLED=false, even with a valid URL', () => {
    expect(
      resolveMcpActivation(
        cfg({ mcpEnabled: false, externalUrl: 'https://cornerstone.example.com' }),
      ),
    ).toEqual({
      active: false,
      reason: 'disabled',
    });
  });

  it('is inactive when EXTERNAL_URL is unset or empty', () => {
    expect(resolveMcpActivation(cfg())).toEqual({ active: false, reason: 'external-url-unset' });
    expect(resolveMcpActivation(cfg({ externalUrl: '' }))).toEqual({
      active: false,
      reason: 'external-url-unset',
    });
  });

  it('treats an unparsable URL as unset', () => {
    expect(resolveMcpActivation(cfg({ externalUrl: 'not a url' }))).toEqual({
      active: false,
      reason: 'external-url-unset',
    });
  });

  it('refuses a query, fragment and a path', () => {
    expect(
      resolveMcpActivation(cfg({ externalUrl: 'https://cornerstone.example.com?a=1' })),
    ).toEqual({
      active: false,
      reason: 'external-url-query',
    });
    expect(resolveMcpActivation(cfg({ externalUrl: 'https://cornerstone.example.com#x' }))).toEqual(
      {
        active: false,
        reason: 'external-url-fragment',
      },
    );
    expect(
      resolveMcpActivation(cfg({ externalUrl: 'https://cornerstone.example.com/app' })),
    ).toEqual({
      active: false,
      reason: 'external-url-path',
    });
  });

  // Mutation caught: allowing http together with secure cookies.
  it('refuses http while secureCookies is on, accepts it when off (insecure)', () => {
    expect(resolveMcpActivation(cfg({ externalUrl: 'http://cornerstone.example.com' }))).toEqual({
      active: false,
      reason: 'external-url-insecure',
    });
    expect(
      resolveMcpActivation(
        cfg({ externalUrl: 'http://cornerstone.example.com', secureCookies: false }),
      ),
    ).toEqual({
      active: true,
      issuer: 'http://cornerstone.example.com',
      resource: 'http://cornerstone.example.com/mcp',
      insecure: true,
    });
  });

  it('is active over https; a trailing slash is normalized; mcpEnabled true or unset both work', () => {
    const expected = {
      active: true,
      issuer: 'https://cornerstone.example.com',
      resource: 'https://cornerstone.example.com/mcp',
      insecure: false,
    };
    expect(resolveMcpActivation(cfg({ externalUrl: 'https://cornerstone.example.com' }))).toEqual(
      expected,
    );
    expect(
      resolveMcpActivation(
        cfg({ externalUrl: 'https://cornerstone.example.com/', mcpEnabled: true }),
      ),
    ).toEqual(expected);
  });

  it('keeps a non-default port in the issuer', () => {
    const a = resolveMcpActivation(cfg({ externalUrl: 'https://cornerstone.example.com:8443' }));
    expect(a).toMatchObject({ active: true, issuer: 'https://cornerstone.example.com:8443' });
  });
});

describe('mcpStartupLogLine', () => {
  const inactive = (
    reason: Extract<McpActivation, { active: false }>['reason'],
  ): McpActivation => ({
    active: false,
    reason,
  });

  it('logs nothing when disabled', () => {
    expect(mcpStartupLogLine({ mcpEnabled: false }, inactive('disabled'))).toBeNull();
  });

  it('logs info for an active https setup and warn for plain http', () => {
    expect(
      mcpStartupLogLine(
        { mcpEnabled: undefined },
        {
          active: true,
          issuer: 'https://cornerstone.example.com',
          resource: 'https://cornerstone.example.com/mcp',
          insecure: false,
        },
      ),
    ).toEqual({ level: 'info', message: 'MCP active at https://cornerstone.example.com/mcp' });
    expect(
      mcpStartupLogLine(
        { mcpEnabled: true },
        {
          active: true,
          issuer: 'http://cornerstone.example.com',
          resource: 'http://cornerstone.example.com/mcp',
          insecure: true,
        },
      ),
    ).toEqual({
      level: 'warn',
      message:
        'MCP active at http://cornerstone.example.com/mcp over plain http (SECURE_COOKIES=false)',
    });
  });

  it('logs info for unset EXTERNAL_URL when MCP_ENABLED is unset', () => {
    expect(mcpStartupLogLine({ mcpEnabled: undefined }, inactive('external-url-unset'))).toEqual({
      level: 'info',
      message: 'MCP inactive: set EXTERNAL_URL to enable it',
    });
  });

  it.each([
    ['external-url-path', 'has a path'],
    ['external-url-query', 'has a query'],
    ['external-url-fragment', 'has a fragment'],
    ['external-url-insecure', 'uses http while SECURE_COOKIES is not false'],
  ] as const)('logs warn for %s when MCP_ENABLED is unset', (reason, phrase) => {
    expect(mcpStartupLogLine({ mcpEnabled: undefined }, inactive(reason))).toEqual({
      level: 'warn',
      message: `MCP inactive: EXTERNAL_URL ${phrase}`,
    });
  });

  it.each([
    ['external-url-unset', 'is not set'],
    ['external-url-path', 'has a path'],
    ['external-url-query', 'has a query'],
    ['external-url-fragment', 'has a fragment'],
    ['external-url-insecure', 'uses http while SECURE_COOKIES is not false'],
  ] as const)('logs error for %s when MCP_ENABLED=true explicitly', (reason, phrase) => {
    expect(mcpStartupLogLine({ mcpEnabled: true }, inactive(reason))).toEqual({
      level: 'error',
      message: `MCP_ENABLED=true but MCP is inactive: EXTERNAL_URL ${phrase}`,
    });
  });

  // Mutation caught: leaking the configured URL (which may hold credentials) into an inactive line.
  it('never puts the URL into an inactive line', () => {
    for (const reason of [
      'external-url-path',
      'external-url-query',
      'external-url-fragment',
      'external-url-insecure',
    ] as const) {
      for (const mcpEnabled of [undefined, true]) {
        const line = mcpStartupLogLine({ mcpEnabled }, inactive(reason));
        expect(line?.message).not.toContain('example.com');
      }
    }
  });
});

describe('mcpEnablement plugin and requireMcpActive', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function build(
    env: Record<string, string>,
  ): Promise<{ app: FastifyInstance; lines: { level: number; msg: string }[] }> {
    const lines: { level: number; msg: string }[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        for (const l of String(chunk).split('\n').filter(Boolean)) lines.push(JSON.parse(l));
        cb();
      },
    });
    const a = Fastify({ logger: { level: 'info', stream } });
    const config = loadConfig({ SECURE_COOKIES: 'false', ...env });
    await a.register(
      fp(
        async (f) => {
          f.decorate('config', config);
        },
        { name: 'config' },
      ),
    );
    await a.register(mcpEnablementPlugin);
    a.get('/probe', { preHandler: requireMcpActive }, async () => ({ ok: true }));
    a.setErrorHandler((err, _req, reply) => {
      const e = err as { statusCode?: number; code?: string };
      return reply.status(e.statusCode ?? 500).send({ code: e.code });
    });
    await a.ready();
    app = a;
    return { app: a, lines };
  }

  it('logs exactly one MCP line at startup and serves the probe when active', async () => {
    const { app: a, lines } = await build({
      EXTERNAL_URL: 'https://cornerstone.example.com',
      SECURE_COOKIES: 'true',
    });
    const mcp = lines.filter((l) => /MCP/.test(l.msg ?? ''));
    expect(mcp).toHaveLength(1);
    expect(mcp[0]?.msg).toBe('MCP active at https://cornerstone.example.com/mcp');
    expect(a.mcpActivation).toMatchObject({
      active: true,
      issuer: 'https://cornerstone.example.com',
    });
    const res = await a.inject({ method: 'GET', url: '/probe' });
    expect(res.statusCode).toBe(200);
  });

  it('answers 404 NOT_FOUND on guarded routes when inactive, and logs one inactive line', async () => {
    const { app: a, lines } = await build({});
    const mcp = lines.filter((l) => /MCP/.test(l.msg ?? ''));
    expect(mcp).toHaveLength(1);
    expect(mcp[0]?.msg).toBe('MCP inactive: set EXTERNAL_URL to enable it');
    expect(a.mcpActivation).toEqual({ active: false, reason: 'external-url-unset' });
    const res = await a.inject({ method: 'GET', url: '/probe' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ code: 'NOT_FOUND' });
  });

  it('logs nothing when MCP_ENABLED=false', async () => {
    const { lines } = await build({
      MCP_ENABLED: 'false',
      EXTERNAL_URL: 'https://cornerstone.example.com',
    });
    expect(lines.filter((l) => /MCP/.test(l.msg ?? ''))).toHaveLength(0);
  });
});
