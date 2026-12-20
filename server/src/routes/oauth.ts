/**
 * OAuth 2.1 authorization server endpoints (ADR-043): discovery documents, dynamic client
 * registration, authorize, token and revoke. Errors on this plugin use the RFC 6749 shape
 * `{ error, error_description? }`, not the /api error shape.
 *
 * Not wrapped in fastify-plugin: the hooks, the form parser and the error handler stay
 * encapsulated in this plugin.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { OAUTH_SCOPES } from '@cornerstone/shared';
import { OAuthProtocolError } from '../errors/OAuthError.js';
import * as oauthClientService from '../services/oauthClientService.js';
import * as oauthService from '../services/oauthService.js';
import * as oauthTokenService from '../services/oauthTokenService.js';
import { parseScopeParam } from '../services/oauthScopes.js';
import {
  buildClientRedirect,
  classifyRedirectUri,
  matchRegisteredRedirectUri,
  resourceMatches,
} from '../services/oauthRedirectUri.js';

/**
 * The consent page of the SPA. Seam for #2422: that story adds the `oauthConsent` route id
 * to the shared route map and replaces this constant with `routeUrl('oauthConsent', …)`.
 */
export const OAUTH_CONSENT_PATH = '/connect';

const FORM_BODY_LIMIT = 16384;
const REGISTER_BODY_LIMIT = 65536;
const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const GRANT_TYPES = ['authorization_code', 'refresh_token'] as const;

/** A parsed application/x-www-form-urlencoded body. Duplicated keys are recorded. */
class OAuthForm {
  readonly values: Record<string, string> = {};
  readonly duplicates = new Set<string>();

  constructor(raw: string) {
    for (const [key, value] of new URLSearchParams(raw)) {
      if (Object.prototype.hasOwnProperty.call(this.values, key)) {
        this.duplicates.add(key);
      } else {
        this.values[key] = value;
      }
    }
  }

  get(key: string): string | undefined {
    return Object.prototype.hasOwnProperty.call(this.values, key) ? this.values[key] : undefined;
  }
}

function requireForm(body: unknown): OAuthForm {
  if (!(body instanceof OAuthForm) || body.duplicates.size > 0) {
    throw new OAuthProtocolError('invalid_request', 400, 'Invalid request');
  }
  return body;
}

function required(form: OAuthForm, key: string): string {
  const value = form.get(key);
  if (value === undefined || value === '') {
    throw new OAuthProtocolError('invalid_request', 400, 'Missing parameter');
  }
  return value;
}

/** Optional parameter: absent or blank gives undefined. */
function optional(form: OAuthForm, key: string): string | undefined {
  const value = form.get(key);
  return value === undefined || value === '' ? undefined : value;
}

export default async function oauthRoutes(fastify: FastifyInstance) {
  // The inactive case is answered by the onRequest hook below, so the values are only used when active
  const activation = fastify.mcpActivation;
  const issuer = activation.active ? activation.issuer : '';
  const resource = activation.active ? activation.resource : '';

  const rateLimitBuilder = (_req: FastifyRequest, ctx: { ttl: number }) =>
    new OAuthProtocolError('temporarily_unavailable', 429, 'Too many requests', {
      retryAfterSeconds: Math.ceil(ctx.ttl / 1000),
    });
  const limit = (max: number, timeWindow: string) => ({
    rateLimit: { max, timeWindow, errorResponseBuilder: rateLimitBuilder },
  });

  // The routes are always registered, so an inactive MCP answers 404 here instead of the
  // SPA fallback serving index.html for these extension-less paths.
  fastify.addHook('onRequest', async (request, reply) => {
    if (!fastify.mcpActivation.active) {
      reply.header('Cache-Control', 'no-store');
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
    }
    return undefined;
  });

  fastify.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string', bodyLimit: FORM_BODY_LIMIT },
    (_request, body, done) => {
      done(null, new OAuthForm(body as string));
    },
  );

  fastify.setErrorHandler((error, request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (error instanceof OAuthProtocolError) {
      request.log.warn({ oauthError: error.error, route: request.routeOptions.url }, 'OAuth error');
      if (error.options.retryAfterSeconds !== undefined) {
        reply.header('Retry-After', error.options.retryAfterSeconds);
      }
      return reply.code(error.statusCode).send({
        error: error.error,
        error_description: error.description,
      });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status <= 415) {
      const isRegister = request.routeOptions.url === '/oauth/register';
      return reply.code(400).send({
        error: isRegister ? 'invalid_client_metadata' : 'invalid_request',
      });
    }
    request.log.error({ err: error, route: request.routeOptions.url }, 'OAuth endpoint failed');
    return reply.code(500).send({ error: 'server_error' });
  });

  // ─── Discovery documents ────────────────────────────────────────────────────
  const metadataHeaders = (reply: FastifyReply): void => {
    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Cache-Control', 'max-age=3600');
  };

  fastify.get('/.well-known/oauth-authorization-server', async (_request, reply) => {
    metadataHeaders(reply);
    return reply.send({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: [...GRANT_TYPES],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [...OAUTH_SCOPES],
      authorization_response_iss_parameter_supported: true,
    });
  });

  const protectedResource = async (_request: FastifyRequest, reply: FastifyReply) => {
    metadataHeaders(reply);
    return reply.send({
      resource,
      authorization_servers: [issuer],
      scopes_supported: [...OAUTH_SCOPES],
      bearer_methods_supported: ['header'],
      resource_name: 'Cornerstone',
    });
  };
  fastify.get('/.well-known/oauth-protected-resource', protectedResource);
  fastify.get('/.well-known/oauth-protected-resource/mcp', protectedResource);

  // ─── Dynamic client registration (RFC 7591) ─────────────────────────────────
  fastify.post(
    '/oauth/register',
    { bodyLimit: REGISTER_BODY_LIMIT, config: limit(10, '1 hour') },
    async (request, reply) => {
      const registration = oauthClientService.registerClient(fastify.db, request.body);
      request.log.info({ clientId: registration.client_id }, 'OAuth client registered');
      reply.header('Cache-Control', 'no-store');
      return reply.code(201).send(registration);
    },
  );

  // ─── Authorization endpoint ─────────────────────────────────────────────────
  fastify.get('/oauth/authorize', { config: limit(30, '1 minute') }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const query = request.query as Record<string, string | string[] | undefined>;
    const consentError = (error: string) =>
      reply.redirect(`${OAUTH_CONSENT_PATH}?error=${error}`, 302);

    // 1. Client
    const clientId = query.client_id;
    const client =
      typeof clientId === 'string'
        ? oauthClientService.findClient(fastify.db, clientId)
        : undefined;
    if (!client) return consentError('invalid_client');

    // 2. Redirect URI. Until it matches a registered one, errors never go to the client.
    const requestedRedirect = query.redirect_uri;
    let redirectUri: string;
    let redirectUriGiven: boolean;
    if (Array.isArray(requestedRedirect)) {
      return consentError('invalid_redirect_uri');
    } else if (requestedRedirect === undefined) {
      const only = client.redirectUris.length === 1 ? client.redirectUris[0] : undefined;
      // A stored URI must still pass the registration rules (defence in depth)
      if (only === undefined || classifyRedirectUri(only) === null) {
        return consentError('invalid_redirect_uri');
      }
      redirectUri = only;
      redirectUriGiven = false;
    } else {
      if (!matchRegisteredRedirectUri(client.redirectUris, requestedRedirect)) {
        return consentError('invalid_redirect_uri');
      }
      redirectUri = requestedRedirect;
      redirectUriGiven = true;
    }

    // 3. From here on, errors go back to the client
    const state = typeof query.state === 'string' ? query.state : undefined;
    const clientError = (error: string) =>
      reply.redirect(buildClientRedirect(redirectUri, { error, state, iss: issuer }), 302);

    if (Object.values(query).some((v) => Array.isArray(v))) return clientError('invalid_request');
    if (query.response_type === undefined) return clientError('invalid_request');
    if (query.response_type !== 'code') return clientError('unsupported_response_type');
    const codeChallenge = query.code_challenge as string | undefined;
    if (
      typeof codeChallenge !== 'string' ||
      !CODE_CHALLENGE_PATTERN.test(codeChallenge) ||
      query.code_challenge_method !== 'S256'
    ) {
      return clientError('invalid_request');
    }
    const scopes = parseScopeParam(query.scope as string | undefined);
    if (scopes === 'invalid') return clientError('invalid_scope');
    const requestedResource = query.resource as string | undefined;
    if (requestedResource !== undefined && !resourceMatches(requestedResource, resource)) {
      return clientError('invalid_target');
    }

    const requestId = oauthService.createAuthorizationRequest(fastify.db, {
      clientId: client.id,
      redirectUri,
      redirectUriGiven,
      scopes,
      state: state ?? null,
      codeChallenge,
      resource,
    });
    return reply.redirect(`${OAUTH_CONSENT_PATH}?request=${requestId}`, 302);
  });

  // ─── Token endpoint ─────────────────────────────────────────────────────────
  fastify.post('/oauth/token', { config: limit(60, '1 minute') }, async (request, reply) => {
    const form = requireForm(request.body);
    const grantType = required(form, 'grant_type');
    if (!(GRANT_TYPES as readonly string[]).includes(grantType)) {
      throw new OAuthProtocolError('unsupported_grant_type', 400, 'Unsupported grant type');
    }

    try {
      const tokens =
        grantType === 'authorization_code'
          ? oauthTokenService.exchangeAuthorizationCode(fastify.db, {
              code: required(form, 'code'),
              clientId: required(form, 'client_id'),
              codeVerifier: required(form, 'code_verifier'),
              redirectUri: optional(form, 'redirect_uri'),
              resource: optional(form, 'resource'),
              log: request.log,
            })
          : oauthTokenService.refreshAccessToken(fastify.db, {
              refreshToken: required(form, 'refresh_token'),
              clientId: required(form, 'client_id'),
              scope: optional(form, 'scope'),
              resource: optional(form, 'resource'),
              log: request.log,
            });
      reply.header('Cache-Control', 'no-store');
      reply.header('Pragma', 'no-cache');
      return reply.code(200).send(tokens);
    } catch (err) {
      if (err instanceof OAuthProtocolError && err.options.countsAsFailure) {
        const failed = await fastify.countFailedCredential(request);
        if (failed.exceeded) {
          throw new OAuthProtocolError('temporarily_unavailable', 429, 'Too many requests', {
            retryAfterSeconds: failed.retryAfterSeconds,
          });
        }
      }
      throw err;
    }
  });

  // ─── Revocation (RFC 7009) ──────────────────────────────────────────────────
  fastify.post('/oauth/revoke', { config: limit(60, '1 minute') }, async (request, reply) => {
    const form = requireForm(request.body);
    const token = required(form, 'token');
    const clientId = required(form, 'client_id');
    oauthTokenService.revokeToken(fastify.db, { token, clientId });
    reply.header('Cache-Control', 'no-store');
    return reply.code(200).send();
  });
}
