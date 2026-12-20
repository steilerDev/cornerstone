import fp from 'fastify-plugin';
import type { FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { UserRole } from '@cornerstone/shared';
import type { users } from '../db/schema.js';
import * as sessionService from '../services/sessionService.js';
import * as apiTokenService from '../services/apiTokenService.js';
import * as oauthTokenService from '../services/oauthTokenService.js';
import * as oauthService from '../services/oauthService.js';
import { createDispatchMarker, MCP_DISPATCH_HEADER } from '../services/mcpDispatchMarker.js';
import type { McpDispatchMarker } from '../services/mcpDispatchMarker.js';
import { isApiTokenRouteAllowed, normalizeRouteUrl } from './apiTokenPolicy.js';
import { isOAuthRouteAllowed } from './oauthPolicy.js';
import {
  AppError,
  UnauthorizedError,
  ForbiddenError,
  SessionRequiredError,
  OAuthInsufficientScopeError,
} from '../errors/AppError.js';
import type { OAuthScope } from '@cornerstone/shared';
import { COOKIE_NAME } from '../constants.js';

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

// Public routes that don't require authentication
const PUBLIC_ROUTES = new Set([
  '/api/auth/setup',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/auth/me',
  '/api/auth/oidc/login',
  '/api/auth/oidc/callback',
  '/api/config',
  '/api/health',
  '/api/health/ready',
]);

// Type augmentation: makes request.user available throughout the app
declare module 'fastify' {
  interface FastifyRequest {
    user: typeof users.$inferSelect | null;
    /** How the request authenticated; null when it did not (or on a public route). */
    authMethod: 'session' | 'api_token' | 'oauth' | null;
    /** Set for an OAuth access token (`csat_`); null otherwise. */
    oauth: { grantId: string; clientId: string; scopes: OAuthScope[] } | null;
  }
  interface FastifyInstance {
    /** Per-boot marker the MCP endpoint sets on its internal dispatch to /api (ADR-043). */
    mcpDispatchMarker: McpDispatchMarker;
    /** Counts a failed credential on the shared limiter (also used by the token endpoint). */
    countFailedCredential(
      request: FastifyRequest,
    ): Promise<{ exceeded: boolean; retryAfterSeconds: number }>;
  }
}

const ROLE_REQUIREMENTS = new WeakMap<object, readonly UserRole[]>();

/**
 * Role-based access control decorator for Fastify routes.
 * Returns a preHandler that checks if the authenticated user has one of the required roles.
 *
 * @param roles - One or more role names to allow (e.g., 'admin', 'member')
 * @returns Fastify preHandler that enforces role requirements
 * @throws UnauthorizedError if user is not authenticated
 * @throws ForbiddenError if user doesn't have any of the required roles
 *
 * @example
 * fastify.get('/api/admin/users', { preHandler: requireRole('admin') }, async (request, reply) => {
 *   // Only admin users can access this route
 * });
 */
export function requireRole(...roles: UserRole[]): preHandlerHookHandler {
  const roleCheck: preHandlerHookHandler = async function roleCheck(request, _reply) {
    // At this point, the preValidation hook has already run.
    // If the user is on a protected route, request.user is set.
    // If request.user is null, the user isn't authenticated.
    if (!request.user) {
      throw new UnauthorizedError('Authentication required');
    }
    if (!roles.includes(request.user.role)) {
      throw new ForbiddenError('Insufficient permissions');
    }
  };
  ROLE_REQUIREMENTS.set(roleCheck, Object.freeze([...roles]));
  return roleCheck;
}

/** The roles a requireRole() handler admits, or undefined for any other value (ADR-043 §11 tools/list). */
export function requiredRolesOf(handler: unknown): readonly UserRole[] | undefined {
  return typeof handler === 'function' ? ROLE_REQUIREMENTS.get(handler) : undefined;
}

const BEARER_PATTERN = /^bearer\s+(.+)$/i;

/**
 * Returns the secret of an "Authorization: Bearer cst_..." (personal API token) or
 * "Bearer csat_..." (OAuth access token) header, else null.
 */
function extractBearer(
  header: string | undefined,
): { kind: 'api_token' | 'oauth'; secret: string } | null {
  if (!header) return null;
  const match = BEARER_PATTERN.exec(header.trim());
  const value = match?.[1];
  if (!value) return null;
  if (value.startsWith(apiTokenService.API_TOKEN_PREFIX)) {
    return { kind: 'api_token', secret: value };
  }
  if (value.startsWith(oauthTokenService.OAUTH_ACCESS_TOKEN_PREFIX)) {
    return { kind: 'oauth', secret: value };
  }
  return null;
}

export default fp(
  async function authPlugin(fastify) {
    // Decorate request with user property
    fastify.decorateRequest('user', null);
    fastify.decorateRequest('authMethod', null);
    fastify.decorateRequest('oauth', null);
    fastify.decorate('mcpDispatchMarker', createDispatchMarker());

    // Own counter for failed API token attempts (separate from the login limiter).
    // Key generator and /64 handling come from the global rate-limit settings.
    const limitFailedToken = fastify.createRateLimit({
      max: fastify.config.authRateLimitMax,
      timeWindow: fastify.config.authRateLimitWindow,
    });

    fastify.decorate('countFailedCredential', async (request: FastifyRequest) => {
      // No allowList is configured, so the limiter never answers isAllowed: true without a
      // counter; the assertion only exposes the fields of the counted branch.
      const limit = (await limitFailedToken(request)) as Extract<
        Awaited<ReturnType<typeof limitFailedToken>>,
        { isAllowed: false }
      >;
      return { exceeded: limit.isExceeded, retryAfterSeconds: limit.ttlInSeconds };
    });

    // Start periodic cleanup of expired sessions
    const cleanupTimer = setInterval(() => {
      try {
        const deletedCount = sessionService.cleanupExpiredSessions(fastify.db);
        if (deletedCount > 0) {
          fastify.log.info({ deletedCount }, 'Cleaned up expired sessions');
        }
      } catch (err) {
        fastify.log.error({ err }, 'Failed to clean up expired sessions');
      }
      try {
        const c = oauthService.cleanupExpired(fastify.db);
        const total =
          c.requests +
          c.codesAndAccess +
          c.usedRefresh +
          c.inactiveGrants +
          c.deadGrants +
          c.pendingClients +
          c.staleClients;
        if (total > 0) {
          fastify.log.info(c, 'Cleaned up OAuth records');
        }
      } catch (err) {
        fastify.log.error({ err }, 'Failed to clean up OAuth records');
      }
    }, CLEANUP_INTERVAL_MS);

    // Clean up timer on shutdown
    fastify.addHook('onClose', async () => {
      clearInterval(cleanupTimer);
    });

    // Authentication preValidation hook
    // Note: This runs after route matching. For routes that don't exist, Fastify routes
    // to the notFoundHandler which we should let through (to return 404, not 401).
    fastify.addHook('preValidation', async (request, reply) => {
      // The matched route pattern decides.
      // Not-found requests have no pattern, the static handler's pattern is a
      // wildcard, and non-API routes (e.g. DAV with its own auth) are outside /api/.
      const routeUrl = request.routeOptions.url;
      if (!routeUrl || !routeUrl.startsWith('/api/')) {
        return;
      }

      const route = normalizeRouteUrl(routeUrl);
      const isPublicRoute = PUBLIC_ROUTES.has(route);

      // A personal API token ("Bearer cst_...") or an OAuth access token ("Bearer csat_...")
      // decides alone: the cookie is not read. Other Authorization values are ignored.
      const bearer = isPublicRoute ? null : extractBearer(request.headers.authorization);

      // Counts a failed credential; 429 once the shared limit is exceeded, else 401.
      const rejectCredential = async (): Promise<never> => {
        const failed = await fastify.countFailedCredential(request);
        if (failed.exceeded) {
          reply.header('Retry-After', failed.retryAfterSeconds);
          throw new AppError(
            'RATE_LIMIT_EXCEEDED',
            429,
            `Too many requests. Please try again after ${failed.retryAfterSeconds} seconds.`,
          );
        }
        throw new UnauthorizedError('Authentication required');
      };

      // An OAuth access token works only inside an MCP tool call (active MCP + dispatch marker).
      // Without the marker the token is not even looked up. The cookie is never read.
      if (bearer?.kind === 'oauth') {
        const markerOk =
          fastify.mcpActivation.active &&
          fastify.mcpDispatchMarker.matches(request.headers[MCP_DISPATCH_HEADER]);
        const validated = markerOk
          ? oauthTokenService.validateAccessToken(fastify.db, bearer.secret)
          : null;
        if (!validated) {
          return rejectCredential();
        }
        try {
          oauthTokenService.touchOAuthUse(fastify.db, validated);
        } catch (err) {
          fastify.log.error(
            { err, grantId: validated.grantId },
            'Failed to record OAuth token use',
          );
        }
        const decision = isOAuthRouteAllowed(
          request.method,
          route,
          validated.scopes,
          request.params as Record<string, unknown> | undefined,
          validated.user.id,
        );
        if (decision === 'session_required') throw new SessionRequiredError();
        if (decision === 'insufficient_scope') throw new OAuthInsufficientScopeError();
        request.user = validated.user;
        request.authMethod = 'oauth';
        request.oauth = {
          grantId: validated.grantId,
          clientId: validated.clientId,
          scopes: validated.scopes,
        };
        return;
      }

      if (bearer?.kind === 'api_token') {
        const validated = apiTokenService.validateToken(fastify.db, bearer.secret);
        if (!validated) {
          return rejectCredential();
        }

        // Record the use after every successful validation, also when the policy refuses.
        try {
          apiTokenService.touchLastUsed(fastify.db, validated.tokenId, validated.lastUsedAt);
        } catch (err) {
          fastify.log.error({ err, tokenId: validated.tokenId }, 'Failed to record API token use');
        }

        if (!isApiTokenRouteAllowed(request.method, route)) {
          throw new SessionRequiredError();
        }

        request.user = validated.user;
        request.authMethod = 'api_token';
        return;
      }

      // Session cookie, resolved for ALL /api/* routes
      const sessionId = request.cookies[COOKIE_NAME];
      if (sessionId) {
        const user = sessionService.validateSession(fastify.db, sessionId);
        if (user) {
          request.user = user;
          request.authMethod = 'session';
        }
      }

      // For protected routes, enforce authentication.
      if (!isPublicRoute && !request.user) {
        throw new UnauthorizedError('Authentication required');
      }
    });
  },
  {
    name: 'auth',
    dependencies: ['config', 'db', 'rate-limit', 'mcp-enablement'],
  },
);
