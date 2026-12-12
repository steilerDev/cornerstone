/**
 * Paperless-ngx proxy route handlers.
 *
 * EPIC-08: Paperless-ngx Document Integration
 *
 * All endpoints under /api/paperless/* proxy requests to the configured
 * Paperless-ngx instance. The Paperless-ngx API token is kept server-side.
 *
 * All endpoints (except /status) return 503 PAPERLESS_NOT_CONFIGURED when
 * the integration is not set up (missing PAPERLESS_URL or PAPERLESS_API_TOKEN).
 *
 * Auth required: Yes (session cookie) on all endpoints.
 */

import type { FastifyInstance } from 'fastify';
import { AppError, UnauthorizedError, ValidationError } from '../errors/AppError.js';
import * as paperlessService from '../services/paperlessService.js';
import * as documentLinkService from '../services/documentLinkService.js';
import { publicUrlWithoutCredentials } from '../services/publicAddress.js';
import type { PaperlessDocumentListQuery } from '@cornerstone/shared';

// ─── Constants ────────────────────────────────────────────────────────────────

/**
 * Allowlist of MIME types accepted for binary passthrough from Paperless-ngx.
 * Any upstream content-type not in this list is replaced with application/octet-stream.
 */
const BINARY_CONTENT_TYPE_ALLOWLIST = new Set([
  'image/webp',
  'image/png',
  'image/jpeg',
  'image/gif',
  'application/pdf',
]);

/**
 * Filter an upstream content-type against the binary allowlist.
 * Returns the original type if allowed, or 'application/octet-stream' otherwise.
 */
function sanitizeBinaryContentType(contentType: string | null, fallback: string): string {
  if (!contentType) return fallback;
  // Strip any parameters (e.g., "image/webp; charset=utf-8") before checking
  const [rawMimeType = ''] = contentType.split(';');
  const mimeType = rawMimeType.trim().toLowerCase();
  return BINARY_CONTENT_TYPE_ALLOWLIST.has(mimeType) ? mimeType : 'application/octet-stream';
}

// ─── JSON schemas ─────────────────────────────────────────────────────────────

const listDocumentsSchema = {
  querystring: {
    type: 'object',
    properties: {
      query: { type: 'string', maxLength: 500 },
      tags: { type: 'string', maxLength: 200, pattern: '^\\d+(,\\d+)*$' },
      correspondent: { type: 'integer', minimum: 1 },
      documentType: { type: 'integer', minimum: 1 },
      page: { type: 'integer', minimum: 1 },
      pageSize: { type: 'integer', minimum: 1, maximum: 100 },
      sortBy: {
        type: 'string',
        enum: ['created', 'added', 'modified', 'title', 'archive_serial_number'],
      },
      sortOrder: { type: 'string', enum: ['asc', 'desc'] },
      excludeLinked: { type: 'boolean' },
      onlyLinked: { type: 'boolean' },
    },
    additionalProperties: false,
  },
};

const documentIdParamsSchema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: {
      id: { type: 'integer' },
    },
  },
};

// ─── Helper ───────────────────────────────────────────────────────────────────

/**
 * Assert that Paperless-ngx is configured and return the connection credentials.
 * Throws 503 PAPERLESS_NOT_CONFIGURED if integration is not set up.
 */
function requirePaperless(fastify: FastifyInstance): { baseUrl: string; token: string } {
  if (!fastify.config.paperlessEnabled) {
    throw new AppError(
      'PAPERLESS_NOT_CONFIGURED',
      503,
      'Paperless-ngx integration is not configured',
    );
  }
  return {
    baseUrl: fastify.config.paperlessUrl!,
    token: fastify.config.paperlessApiToken!,
  };
}

// ─── Route plugin ─────────────────────────────────────────────────────────────

export default async function paperlessRoutes(fastify: FastifyInstance) {
  /**
   * GET /api/paperless/status
   *
   * Returns the Paperless-ngx connection status (configured, reachable).
   * Always returns 200 OK — the status is encoded in the response body.
   * Unlike other proxy endpoints, this does NOT return 503 when not configured.
   *
   * Auth required: Yes
   */
  fastify.get('/status', async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError();
    }

    if (!fastify.config.paperlessEnabled) {
      return reply.status(200).send({
        configured: false,
        reachable: false,
        error: null,
        paperlessUrl: null,
        filterTag: null,
      });
    }

    const status = await paperlessService.getStatus(
      fastify.config.paperlessUrl!,
      fastify.config.paperlessApiToken!,
      fastify.config.paperlessFilterTag,
    );
    return reply.status(200).send({
      ...status,
      paperlessUrl: publicUrlWithoutCredentials(
        fastify.config.paperlessExternalUrl ?? fastify.config.paperlessUrl,
      ),
    });
  });

  /**
   * GET /api/paperless/documents
   *
   * Search and browse documents in Paperless-ngx with filtering, sorting, and pagination.
   * Tag, correspondent, and document type names are resolved server-side.
   *
   * Auth required: Yes
   */
  fastify.get<{ Querystring: PaperlessDocumentListQuery }>(
    '/documents',
    { schema: listDocumentsSchema },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      if (request.query.excludeLinked && request.query.onlyLinked) {
        throw new ValidationError('excludeLinked and onlyLinked cannot be combined');
      }

      const { baseUrl, token } = requirePaperless(fastify);
      if (request.query.onlyLinked) {
        const linkedResult = await paperlessService.listLinkedDocuments(
          baseUrl,
          token,
          request.query,
          fastify.config.paperlessFilterTag,
          documentLinkService.getAllLinkedDocumentIds(fastify.db),
        );
        return reply.status(200).send(linkedResult);
      }
      const excludeIds = request.query.excludeLinked
        ? documentLinkService.getAllLinkedDocumentIds(fastify.db)
        : [];
      const result = await paperlessService.listDocuments(
        baseUrl,
        token,
        request.query,
        fastify.config.paperlessFilterTag,
        excludeIds,
      );
      return reply.status(200).send(result);
    },
  );

  /**
   * GET /api/paperless/documents/:id
   *
   * Fetch metadata for a single Paperless-ngx document (includes full text content).
   *
   * Auth required: Yes
   */
  fastify.get<{ Params: { id: number } }>(
    '/documents/:id',
    { schema: documentIdParamsSchema },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      const { baseUrl, token } = requirePaperless(fastify);
      const document = await paperlessService.getDocument(
        baseUrl,
        token,
        request.params.id,
        fastify.config.paperlessFilterTag,
      );
      return reply.status(200).send({ document });
    },
  );

  /**
   * GET /api/paperless/documents/:id/thumb
   *
   * Fetch the thumbnail image for a Paperless-ngx document.
   * Returns a binary image response (passthrough from Paperless-ngx).
   * Content-Type is forwarded from the upstream response.
   *
   * Auth required: Yes
   */
  fastify.get<{ Params: { id: number } }>(
    '/documents/:id/thumb',
    { schema: documentIdParamsSchema },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      const { baseUrl, token } = requirePaperless(fastify);
      await paperlessService.assertDocumentReadable(
        baseUrl,
        token,
        request.params.id,
        fastify.config.paperlessFilterTag,
      );
      const upstream = await paperlessService.fetchBinary(
        baseUrl,
        token,
        `/api/documents/${request.params.id}/thumb/`,
      );

      const contentType = sanitizeBinaryContentType(
        upstream.headers.get('content-type'),
        'image/webp',
      );
      const contentDisposition = upstream.headers.get('content-disposition');

      reply.header('content-type', contentType);
      if (contentDisposition) {
        reply.header('content-disposition', contentDisposition);
      }

      const buffer = await upstream.arrayBuffer();
      return reply.status(200).send(Buffer.from(buffer));
    },
  );

  /**
   * GET /api/paperless/documents/:id/preview
   *
   * Fetch the preview PDF or original document for viewing.
   * Returns a binary response (passthrough from Paperless-ngx).
   * Content-Type is forwarded from the upstream response.
   *
   * Auth required: Yes
   */
  fastify.get<{ Params: { id: number } }>(
    '/documents/:id/preview',
    { schema: documentIdParamsSchema },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      const { baseUrl, token } = requirePaperless(fastify);
      await paperlessService.assertDocumentReadable(
        baseUrl,
        token,
        request.params.id,
        fastify.config.paperlessFilterTag,
      );
      const upstream = await paperlessService.fetchBinary(
        baseUrl,
        token,
        `/api/documents/${request.params.id}/preview/`,
      );

      const contentType = sanitizeBinaryContentType(
        upstream.headers.get('content-type'),
        'application/pdf',
      );
      const contentDisposition = upstream.headers.get('content-disposition');

      reply.header('content-type', contentType);
      if (contentDisposition) {
        reply.header('content-disposition', contentDisposition);
      }

      const buffer = await upstream.arrayBuffer();
      return reply.status(200).send(Buffer.from(buffer));
    },
  );

  /**
   * GET /api/paperless/tags
   *
   * List all tags available in Paperless-ngx.
   * Tags are not paginated (instances typically have fewer than ~100 tags).
   *
   * Auth required: Yes
   */
  fastify.get('/tags', async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError();
    }

    const { baseUrl, token } = requirePaperless(fastify);
    const result = await paperlessService.listTags(baseUrl, token);
    return reply.status(200).send(result);
  });

  /**
   * GET /api/paperless/correspondents
   *
   * List all correspondents available in Paperless-ngx.
   * Correspondents are not paginated (instances typically have fewer than ~100 correspondents).
   *
   * Auth required: Yes
   *
   * EPIC-18 Story #1679: Added for Paperless-first invoice creation workflow.
   */
  fastify.get('/correspondents', async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError();
    }

    const { baseUrl, token } = requirePaperless(fastify);
    const result = await paperlessService.listCorrespondents(baseUrl, token);
    return reply.status(200).send(result);
  });

  /**
   * GET /api/paperless/document-types
   *
   * List all document types available in Paperless-ngx (#2252). Not paginated; the configured
   * filter tag is not applied (as for tags and correspondents).
   *
   * Auth required: Yes
   */
  fastify.get('/document-types', async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError();
    }

    const { baseUrl, token } = requirePaperless(fastify);
    const result = await paperlessService.listDocumentTypes(baseUrl, token);
    return reply.status(200).send(result);
  });

  /**
   * POST /api/paperless/documents
   *
   * Upload a PDF document to Paperless-ngx's consumption pipeline.
   * Multipart form: document (file, required), title (string, required)
   * Returns: { taskId: string } — the Paperless consumption task UUID
   * File is validated to be PDF only; errors for missing file, non-PDF, or title.
   *
   * Auth required: Yes
   */
  fastify.post('/documents', async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError();
    }

    const { baseUrl, token } = requirePaperless(fastify);

    // Request multipart form
    const file = await request.file();
    if (!file) {
      throw new ValidationError('No file uploaded');
    }

    // MIME check BEFORE toBuffer — reuse exactly with `application/pdf`
    if (file.mimetype !== 'application/pdf') {
      throw new ValidationError('Only PDF documents can be uploaded');
    }

    const buffer = await file.toBuffer();

    // Extract title from form fields
    const fields = file.fields as Record<string, { value?: string } | undefined>;
    const titleField = fields['title'];
    if (!titleField?.value) {
      throw new ValidationError('Missing required field: title');
    }
    const title = titleField.value;

    // Upload to Paperless
    const result = await paperlessService.uploadDocument(baseUrl, token, {
      buffer,
      filename: file.filename,
      title,
      filterTagName: fastify.config.paperlessFilterTag,
    });

    return reply.status(201).send(result);
  });
}
