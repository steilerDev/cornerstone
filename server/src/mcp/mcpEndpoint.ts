import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AppError,
  ForbiddenError,
  OAuthInsufficientScopeError,
  UnauthorizedError,
} from '../errors/AppError.js';
import { touchOAuthUse, validateAccessToken } from '../services/oauthTokenService.js';
import { createMcpBridge, sendWebResponse, toWebRequest } from './mcpBridge.js';
import {
  insufficientScopeChallenge,
  invalidTokenChallenge,
  needsAdminStepUp,
  readMcpBearer,
} from './mcpAuth.js';
import type { McpCallContext } from './types.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the /mcp authentication hook; null outside a /mcp request. */
    mcpCallContext: McpCallContext | null;
  }
}

const BODY_LIMIT = 1_048_576;
const ROUTE_RATE_LIMIT = { max: 300, timeWindow: '1 minute' };

/**
 * The MCP endpoint (ADR-043 §10): POST /mcp, outside /api, Bearer csat_ only. Check order:
 * inactive 404, Origin 403, method 405, route rate limit 429, token 401/429, content type 415,
 * body 413/400, admin step-up 403, then the SDK. Authentication runs in onRequest so the body of
 * a request without a valid token is never parsed.
 */
export default async function mcpRoutes(fastify: FastifyInstance) {
  // Fixed per boot; the 404 hook below answers every request while inactive
  const activation = fastify.mcpActivation;
  const issuer = activation.active ? activation.issuer : '';
  const resource = activation.active ? activation.resource : '';

  const bridge = createMcpBridge(fastify, fastify.log);
  fastify.addHook('onClose', () => bridge.close());
  fastify.decorateRequest('mcpCallContext', null);

  // Always registered, so an inactive MCP answers 404 instead of the SPA fallback serving
  // index.html for this extension-less path
  fastify.addHook('onRequest', async (request, reply) => {
    if (!fastify.mcpActivation.active) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
    }
    // Exact match, `Origin: null` included; no CORS header is ever sent, so browsers cannot call
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== issuer) {
      throw new ForbiddenError('Origin not allowed');
    }
    return undefined;
  });

  fastify.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
  });

  const limitRoute = fastify.rateLimit(ROUTE_RATE_LIMIT);

  const authenticate = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const bearer = readMcpBearer(request.headers.authorization);
    const validated = bearer.secret ? validateAccessToken(fastify.db, bearer.secret) : null;
    if (!validated || !bearer.secret) {
      if (bearer.sent) {
        const failed = await fastify.countFailedCredential(request);
        if (failed.exceeded) {
          reply.header('Retry-After', failed.retryAfterSeconds);
          throw new AppError(
            'RATE_LIMIT_EXCEEDED',
            429,
            `Too many requests. Please try again after ${failed.retryAfterSeconds} seconds.`,
          );
        }
      }
      reply.header('WWW-Authenticate', invalidTokenChallenge(issuer, bearer.sent));
      throw new UnauthorizedError('Authentication required');
    }
    try {
      touchOAuthUse(fastify.db, validated);
    } catch (err) {
      request.log.error({ err, grantId: validated.grantId }, 'Failed to record OAuth token use');
    }
    request.mcpCallContext = {
      caller: {
        userId: validated.user.id,
        role: validated.user.role,
        grantId: validated.grantId,
        clientId: validated.clientId,
        scopes: validated.scopes,
        token: bearer.secret,
        ip: request.ip || undefined,
      },
      log: request.log,
    };
  };

  const requireJson = async (request: FastifyRequest): Promise<void> => {
    const mediaType = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
    if (mediaType !== 'application/json') {
      throw new AppError('VALIDATION_ERROR', 415, 'Content-Type must be application/json');
    }
  };

  fastify.post(
    '/mcp',
    { bodyLimit: BODY_LIMIT, onRequest: [limitRoute, authenticate, requireJson] },
    async (request, reply) => {
      const ctx = request.mcpCallContext!;
      if (needsAdminStepUp(request.body, (name) => fastify.mcpTools.get(name), ctx.caller)) {
        reply.header('WWW-Authenticate', insufficientScopeChallenge(issuer));
        throw new OAuthInsufficientScopeError();
      }
      const response = await bridge.handle(
        toWebRequest(resource, request.headers, request.body),
        request.body,
        ctx,
      );
      return sendWebResponse(reply, response);
    },
  );

  // Every other method answers 405 (after the 404 and Origin hooks), so the production SPA fallback
  // never answers for /mcp. HEAD comes with the automatic HEAD route of GET. The refusal runs in
  // onRequest, before a body (PROPFIND, QUERY, ...) is parsed or its content type judged.
  const refuseMethod = async (_request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    reply.header('Allow', 'POST');
    throw new AppError('VALIDATION_ERROR', 405, 'Method not allowed; use POST');
  };
  fastify.route({
    method: fastify.supportedMethods.filter((method) => method !== 'POST' && method !== 'HEAD'),
    url: '/mcp',
    onRequest: refuseMethod,
    handler: refuseMethod,
  });
}
