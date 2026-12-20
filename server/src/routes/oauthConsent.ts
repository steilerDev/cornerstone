/**
 * Consent API of the OAuth authorization server (ADR-043). Session-only: a personal API
 * token or an OAuth access token never reaches it (oauthPolicy.ts, apiTokenPolicy.ts).
 */
import type { FastifyInstance } from 'fastify';
import { OAUTH_DECISIONS, OAUTH_SCOPES } from '@cornerstone/shared';
import type { OAuthDecisionRequest } from '@cornerstone/shared';
import { SessionRequiredError, UnauthorizedError, ValidationError } from '../errors/AppError.js';
import { requireMcpActive } from '../plugins/mcpEnablement.js';
import * as oauthService from '../services/oauthService.js';

const requestIdParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string' } },
};

const decisionSchema = {
  params: requestIdParams,
  body: {
    type: 'object',
    required: ['decision'],
    additionalProperties: false,
    properties: {
      decision: { enum: [...OAUTH_DECISIONS] },
      scopes: {
        type: 'array',
        items: { enum: [...OAUTH_SCOPES] },
        maxItems: 2,
        uniqueItems: true,
      },
    },
  },
};

export default async function oauthConsentRoutes(fastify: FastifyInstance) {
  // requireMcpActive answers 404 while inactive, so the issuer is only used when active
  const activation = fastify.mcpActivation;
  const issuer = activation.active ? activation.issuer : '';

  /** GET /api/oauth/authorization-requests/:id */
  fastify.get(
    '/:id',
    { schema: { params: requestIdParams }, preHandler: [requireMcpActive] },
    async (request, reply) => {
      if (!request.user) throw new UnauthorizedError();
      if (request.authMethod !== 'session') throw new SessionRequiredError();
      const { id } = request.params as { id: string };
      const view = oauthService.viewAuthorizationRequest(fastify.db, id, request.user);
      return reply.status(200).send(view);
    },
  );

  /** POST /api/oauth/authorization-requests/:id/decision */
  fastify.post(
    '/:id/decision',
    { schema: decisionSchema, preHandler: [requireMcpActive] },
    async (request, reply) => {
      if (!request.user) throw new UnauthorizedError();
      if (request.authMethod !== 'session') throw new SessionRequiredError();
      const { id } = request.params as { id: string };
      const body = request.body as OAuthDecisionRequest;
      if (body.scopes !== undefined && !body.scopes.includes('project')) {
        throw new ValidationError('The project scope is required', {
          fields: [{ path: '/scopes', message: 'must include project' }],
        });
      }

      const result = oauthService.decideAuthorizationRequest(
        fastify.db,
        id,
        request.user,
        body,
        issuer,
      );
      if (result.grantId) {
        request.log.info(
          { userId: request.user.id, clientId: result.clientId, grantId: result.grantId },
          'OAuth grant created',
        );
      } else {
        request.log.info(
          { userId: request.user.id, clientId: result.clientId },
          'OAuth authorization denied',
        );
      }
      return reply.status(200).send({ redirectUrl: result.redirectUrl });
    },
  );
}
