import fp from 'fastify-plugin';
import type { preHandlerHookHandler } from 'fastify';
import type { UserRole } from '@cornerstone/shared';
import type { users } from '../db/schema.js';
import * as sessionService from '../services/sessionService.js';
import * as apiTokenService from '../services/apiTokenService.js';
import { isApiTokenRouteAllowed, normalizeRouteUrl } from './apiTokenPolicy.js';
import {
  AppError,
  UnauthorizedError,
  ForbiddenError,
  SessionRequiredError,
} from '../errors/AppError.js';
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
    authMethod: 'session' | 'api_token' | null;
  }
}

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
  return async function roleCheck(request, _reply) {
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
}

const BEARER_PATTERN = /^bearer\s+(.+)$/i;

/** Returns the secret of an "Authorization: Bearer cst_..." header, else null. */
function extractApiTokenSecret(header: string | undefined): string | null {
  if (!header) return null;
  const match = BEARER_PATTERN.exec(header.trim());
  const value = match?.[1];
  if (!value?.startsWith(apiTokenService.API_TOKEN_PREFIX)) return null;
  return value;
}

export default fp(
  async function authPlugin(fastify) {
    // Decorate request with user property
    fastify.decorateRequest('user', null);
    fastify.decorateRequest('authMethod', null);

    // Own counter for failed API token attempts (separate from the login limiter).
    // Key generator and /64 handling come from the global rate-limit settings.
    const limitFailedToken = fastify.createRateLimit({
      max: fastify.config.authRateLimitMax,
      timeWindow: fastify.config.authRateLimitWindow,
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
      const routeUrl = request.routeOptions?.url;
      if (!routeUrl || !routeUrl.startsWith('/api/')) {
        return;
      }

      const route = normalizeRouteUrl(routeUrl);
      const isPublicRoute = PUBLIC_ROUTES.has(route);

      // A personal API token ("Authorization: Bearer cst_...") decides alone: the cookie
      // is not read. Other Authorization values are ignored.
      const bearer = isPublicRoute ? null : extractApiTokenSecret(request.headers.authorization);
      if (bearer !== null) {
        const validated = apiTokenService.validateToken(fastify.db, bearer);
        if (!validated) {
          const limit = await limitFailedToken(request);
          if (!limit.isAllowed && limit.isExceeded) {
            reply.header('Retry-After', limit.ttlInSeconds);
            throw new AppError(
              'RATE_LIMIT_EXCEEDED',
              429,
              `Too many requests. Please try again after ${limit.ttlInSeconds} seconds.`,
            );
          }
          throw new UnauthorizedError('Authentication required');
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
    dependencies: ['config', 'db', 'rate-limit'],
  },
);
