import fp from 'fastify-plugin';
import type { preHandlerHookHandler } from 'fastify';
import type { AppConfig } from './config.js';
import { NotFoundError } from '../errors/AppError.js';

/** Why MCP is inactive (ADR-043 §2). */
export type McpInactiveReason =
  | 'disabled'
  | 'external-url-unset'
  | 'external-url-path'
  | 'external-url-query'
  | 'external-url-fragment'
  | 'external-url-insecure';

export type McpActivation =
  | { active: true; issuer: string; resource: string; insecure: boolean }
  | { active: false; reason: McpInactiveReason };

declare module 'fastify' {
  interface FastifyInstance {
    mcpActivation: McpActivation;
  }
}

/**
 * Decides whether the MCP endpoint and the OAuth server are served. The issuer and the
 * resource come from EXTERNAL_URL only, never from the request.
 */
export function resolveMcpActivation(
  config: Pick<AppConfig, 'mcpEnabled' | 'externalUrl' | 'secureCookies'>,
): McpActivation {
  if (config.mcpEnabled === false) {
    return { active: false, reason: 'disabled' };
  }
  const raw = config.externalUrl;
  if (!raw) {
    return { active: false, reason: 'external-url-unset' };
  }
  if (raw.includes('?')) {
    return { active: false, reason: 'external-url-query' };
  }
  if (raw.includes('#')) {
    return { active: false, reason: 'external-url-fragment' };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { active: false, reason: 'external-url-unset' };
  }
  if (url.pathname !== '/') {
    return { active: false, reason: 'external-url-path' };
  }
  if (url.protocol === 'http:' && config.secureCookies) {
    return { active: false, reason: 'external-url-insecure' };
  }
  const issuer = url.origin;
  return {
    active: true,
    issuer,
    resource: `${issuer}/mcp`,
    insecure: url.protocol === 'http:',
  };
}

const REASON_PHRASES: Record<Exclude<McpInactiveReason, 'disabled'>, string> = {
  'external-url-unset': 'is not set',
  'external-url-path': 'has a path',
  'external-url-query': 'has a query',
  'external-url-fragment': 'has a fragment',
  'external-url-insecure': 'uses http while SECURE_COOKIES is not false',
};

/** The one startup log line for the activation state, or null when MCP is switched off. */
export function mcpStartupLogLine(
  config: Pick<AppConfig, 'mcpEnabled'>,
  activation: McpActivation,
): { level: 'info' | 'warn' | 'error'; message: string } | null {
  if (activation.active) {
    return activation.insecure
      ? {
          level: 'warn',
          message: `MCP active at ${activation.resource} over plain http (SECURE_COOKIES=false)`,
        }
      : { level: 'info', message: `MCP active at ${activation.resource}` };
  }
  if (activation.reason === 'disabled') {
    return null;
  }
  const phrase = REASON_PHRASES[activation.reason];
  if (config.mcpEnabled === true) {
    return {
      level: 'error',
      message: `MCP_ENABLED=true but MCP is inactive: EXTERNAL_URL ${phrase}`,
    };
  }
  if (activation.reason === 'external-url-unset') {
    return { level: 'info', message: 'MCP inactive: set EXTERNAL_URL to enable it' };
  }
  return { level: 'warn', message: `MCP inactive: EXTERNAL_URL ${phrase}` };
}

/** preHandler: answers 404 while MCP is inactive. */
export const requireMcpActive: preHandlerHookHandler = async function requireMcpActive(
  request,
  _reply,
) {
  if (!request.server.mcpActivation.active) {
    throw new NotFoundError('Not found');
  }
};

export default fp(
  async function mcpEnablementPlugin(fastify) {
    const activation = resolveMcpActivation(fastify.config);
    fastify.decorate('mcpActivation', { getter: () => activation });
    const line = mcpStartupLogLine(fastify.config, activation);
    if (line) {
      fastify.log[line.level](line.message);
    }
  },
  {
    name: 'mcp-enablement',
    dependencies: ['config'],
  },
);
