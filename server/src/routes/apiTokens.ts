/**
 * Personal API token routes (ADR-041). Session-only: see apiTokenPolicy.ts.
 */

import type { FastifyInstance } from 'fastify';
import {
  API_TOKEN_EXPIRY_DAYS,
  API_TOKEN_LIMIT,
  API_TOKEN_NAME_MAX_LENGTH,
  type ApiTokenExpiryDays,
} from '@cornerstone/shared';
import { UnauthorizedError, ValidationError } from '../errors/AppError.js';
import * as apiTokenService from '../services/apiTokenService.js';

/** True when the text holds a control character (U+0000-U+001F, U+007F). */
function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const createApiTokenSchema = {
  body: {
    type: 'object',
    required: ['name', 'expiresInDays'],
    properties: {
      name: { type: 'string' },
      // No `type` here: with ['integer', 'null'] AJV coerces "" to null, which means "never expires".
      expiresInDays: { enum: [...API_TOKEN_EXPIRY_DAYS, null] },
    },
    additionalProperties: false,
  },
};

const revokeApiTokenSchema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: { id: { type: 'string' } },
  },
};

export default async function apiTokenRoutes(fastify: FastifyInstance) {
  /** GET /api/users/me/api-tokens */
  fastify.get('/', async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError();
    }
    const tokens = apiTokenService.listTokens(fastify.db, request.user.id);
    return reply.status(200).send({ tokens, limit: API_TOKEN_LIMIT });
  });

  /** POST /api/users/me/api-tokens */
  fastify.post('/', { schema: createApiTokenSchema }, async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError();
    }
    const body = request.body as { name: string; expiresInDays: ApiTokenExpiryDays | null };

    // name: null is coerced to "" by the body validator, so the length is checked here.
    const name = (body.name ?? '').trim();
    if (name.length < 1 || name.length > API_TOKEN_NAME_MAX_LENGTH || hasControlCharacter(name)) {
      throw new ValidationError('Validation failed', {
        fields: [
          {
            path: '/name',
            message: `name must be between 1 and ${API_TOKEN_NAME_MAX_LENGTH} characters without control characters`,
          },
        ],
      });
    }

    const created = apiTokenService.createToken(fastify.db, request.user.id, {
      name,
      expiresInDays: body.expiresInDays,
    });
    request.log.info({ userId: request.user.id, tokenId: created.token.id }, 'API token created');

    return reply.status(201).header('Cache-Control', 'no-store').send(created);
  });

  /** DELETE /api/users/me/api-tokens/:id */
  fastify.delete('/:id', { schema: revokeApiTokenSchema }, async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError();
    }
    const { id } = request.params as { id: string };
    apiTokenService.revokeToken(fastify.db, request.user.id, id);
    request.log.info({ userId: request.user.id, tokenId: id }, 'API token revoked');
    return reply.status(204).send();
  });
}
