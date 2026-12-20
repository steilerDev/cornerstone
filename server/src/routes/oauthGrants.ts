/**
 * The user's connected apps (OAuth grants, ADR-043). Session-only. Available also while MCP
 * is inactive, so a user can still list and revoke grants.
 */
import type { FastifyInstance } from 'fastify';
import { OAUTH_GRANT_LIMIT } from '@cornerstone/shared';
import type { OAuthGrantListResponse } from '@cornerstone/shared';
import { SessionRequiredError, UnauthorizedError } from '../errors/AppError.js';
import * as oauthService from '../services/oauthService.js';

const revokeSchema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string' } },
  },
};

export default async function oauthGrantRoutes(fastify: FastifyInstance) {
  /** GET /api/users/me/oauth-grants */
  fastify.get('/', async (request, reply) => {
    if (!request.user) throw new UnauthorizedError();
    if (request.authMethod !== 'session') throw new SessionRequiredError();
    const activation = fastify.mcpActivation;
    const response: OAuthGrantListResponse = {
      grants: oauthService.listGrants(fastify.db, request.user.id),
      limit: OAUTH_GRANT_LIMIT,
      mcpUrl: activation.active ? activation.resource : null,
    };
    return reply.status(200).send(response);
  });

  /** DELETE /api/users/me/oauth-grants/:id */
  fastify.delete('/:id', { schema: revokeSchema }, async (request, reply) => {
    if (!request.user) throw new UnauthorizedError();
    if (request.authMethod !== 'session') throw new SessionRequiredError();
    const { id } = request.params as { id: string };
    oauthService.revokeGrant(fastify.db, request.user.id, id);
    request.log.info({ userId: request.user.id, grantId: id }, 'OAuth grant revoked');
    return reply.status(204).send();
  });
}
