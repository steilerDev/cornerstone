import type { FastifyInstance } from 'fastify';
import { UnauthorizedError } from '../errors/AppError.js';
import {
  getSourceReport,
  markInvoicesClaimed,
  revertSubmission,
} from '../services/sourceReportService.js';
import { generateReportContent } from '../services/reportContentGenerationService.js';
import {
  ReportGenerationBusyError,
  fileReportInPaperless,
} from '../services/reportPaperlessUploadService.js';
import {
  APP_LOCALES,
  FILE_REPORT_WARNING_KINDS,
  REPORT_HIDEABLE_COLUMNS,
  REPORT_SKIP_REASONS,
  SOURCE_REPORT_TYPES,
} from '@cornerstone/shared';
import type {
  SourceReportType,
  MarkClaimedRequest,
  GenerateReportContentRequest,
  GenerateReportContentResponse,
  FileSourceReportRequest,
  FileSourceReportResponse,
} from '@cornerstone/shared';

export default async function sourceReportRoutes(fastify: FastifyInstance) {
  /**
   * GET /api/source-reports
   * Returns a source report for a given budget source and report type.
   * Query params: type (budget-overview|claim|proof-of-funds), sourceId (required)
   * Auth required: Yes (both admin and member)
   */
  fastify.get<{
    Querystring: {
      type?: string;
      sourceId?: string;
    };
  }>(
    '/',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: [...SOURCE_REPORT_TYPES] },
            sourceId: { type: 'string' },
          },
          required: ['type', 'sourceId'],
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      const { type, sourceId } = request.query;

      const report = await getSourceReport(
        fastify.db,
        type as SourceReportType,
        sourceId as string,
        {
          paperlessEnabled: fastify.config.paperlessEnabled,
          paperlessUrl: fastify.config.paperlessUrl,
          paperlessApiToken: fastify.config.paperlessApiToken,
          paperlessFilterTag: fastify.config.paperlessFilterTag,
        },
      );

      return reply.status(200).send({ report });
    },
  );

  /**
   * POST /api/source-reports/mark-claimed
   * Mark a batch of invoices as claimed within a budget source scope, with source-scoped deposit sweep.
   * Body: { sourceId: string, invoiceIds: string[], depositIds: string[] }
   * Returns: { claimedInvoiceIds: string[], claimedDepositIds: string[] }
   * Auth required: Yes (both admin and member)
   */
  fastify.post<{
    Body: MarkClaimedRequest;
  }>(
    '/mark-claimed',
    {
      schema: {
        body: {
          type: 'object',
          properties: {
            sourceId: {
              type: 'string',
              minLength: 1,
            },
            invoiceIds: {
              type: 'array',
              items: { type: 'string' },
            },
            depositIds: {
              type: 'array',
              items: { type: 'string' },
            },
          },
          required: ['sourceId', 'invoiceIds', 'depositIds'],
          additionalProperties: false,
          anyOf: [
            {
              properties: { invoiceIds: { type: 'array', minItems: 1 } },
              required: ['invoiceIds'],
            },
            {
              properties: { depositIds: { type: 'array', minItems: 1 } },
              required: ['depositIds'],
            },
          ],
        },
      },
    },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      const { sourceId, invoiceIds, depositIds } = request.body;

      const response = markInvoicesClaimed(
        fastify.db,
        sourceId,
        invoiceIds,
        depositIds,
        request.user.id,
      );

      return reply.status(200).send(response);
    },
  );

  /**
   * POST /api/source-reports/batches/:batchId/revert
   * Revert a bank-report submission: every item it claimed returns to its previous status.
   * Returns: { batchId, restoredInvoiceIds, restoredDepositIds }
   * Errors: 404 NOT_FOUND, 409 SUBMISSION_ALREADY_REVERTED, 409 SUBMISSION_CHANGED
   * Auth required: Yes (both admin and member)
   * Story #2243
   */
  fastify.post<{
    Params: { batchId: string };
  }>(
    '/batches/:batchId/revert',
    {
      schema: {
        params: {
          type: 'object',
          properties: {
            batchId: { type: 'string' },
          },
          required: ['batchId'],
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      const response = revertSubmission(fastify.db, request.params.batchId, request.user.id);

      return reply.status(200).send(response);
    },
  );

  /**
   * POST /api/source-reports/generate-content
   * Generate AI-assisted report content (cover letter + invoice descriptions).
   * Body: { type, sourceId, language, includedInvoiceIds, excludedLineIds? }
   * Returns: { letterSubject, letterBody, descriptions }
   * Auth required: Yes (both admin and member)
   * Story #1901
   */
  fastify.post<{
    Body: GenerateReportContentRequest;
  }>(
    '/generate-content',
    {
      schema: {
        body: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: [...SOURCE_REPORT_TYPES] },
            sourceId: { type: 'string', minLength: 1, maxLength: 100 },
            language: { type: 'string', enum: [...APP_LOCALES] },
            includedInvoiceIds: {
              type: 'array',
              items: { type: 'string', minLength: 1, maxLength: 100 },
              minItems: 1,
              maxItems: 200,
            },
            excludedLineIds: {
              type: 'array',
              items: { type: 'string' },
              maxItems: 500,
            },
          },
          required: ['type', 'sourceId', 'language', 'includedInvoiceIds'],
          additionalProperties: false,
        },
      },
    },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      const result: GenerateReportContentResponse = await generateReportContent(
        fastify.db,
        fastify.config,
        request.body,
      );

      return reply.status(200).send(result);
    },
  );

  /**
   * POST /api/source-reports/paperless-upload
   * Create a bank report on the server (same content and layout as the Bank report wizard) and
   * file it in Paperless-ngx. Returns the Paperless task ids; never the file.
   * Auth required: Yes (both admin and member, as the wizard)
   * Story #2426, ADR-043 §13
   */
  fastify.post<{
    Body: FileSourceReportRequest;
  }>(
    '/paperless-upload',
    {
      schema: {
        body: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: [...SOURCE_REPORT_TYPES] },
            sourceId: { type: 'string', minLength: 1, maxLength: 100 },
            language: { type: 'string', enum: [...APP_LOCALES] },
            title: { type: 'string', minLength: 1, maxLength: 100 },
            includedInvoiceIds: {
              type: 'array',
              items: { type: 'string', minLength: 1, maxLength: 100 },
              minItems: 1,
              maxItems: 1000,
            },
            excludedLineIds: {
              type: 'array',
              items: { type: 'string', maxLength: 100 },
              maxItems: 1000,
            },
            includeCoverLetter: { type: 'boolean' },
            attachDocuments: { type: 'boolean' },
            hiddenColumns: {
              type: 'array',
              items: {
                type: 'string',
                enum: [...REPORT_HIDEABLE_COLUMNS],
              },
              uniqueItems: true,
              maxItems: 6,
            },
            maxFileSizeMb: { type: 'number', minimum: 1, maximum: 1000 },
            coverLetter: {
              type: 'object',
              properties: {
                sender: { type: 'string', maxLength: 300 },
                recipient: { type: 'string', maxLength: 300 },
                reference: { type: 'string', maxLength: 100 },
                subject: { type: 'string', maxLength: 200 },
                body: { type: 'string', maxLength: 4000 },
                signature: { type: 'string', maxLength: 200 },
              },
              additionalProperties: false,
            },
            usageTexts: {
              type: 'object',
              propertyNames: { maxLength: 100 },
              additionalProperties: { type: 'string', maxLength: 500 },
              maxProperties: 1000,
            },
            tags: {
              type: 'array',
              items: { type: 'integer', minimum: 1 },
              uniqueItems: true,
              maxItems: 20,
            },
            correspondent: { type: 'integer', minimum: 1 },
            documentType: { type: 'integer', minimum: 1 },
          },
          required: ['type', 'sourceId', 'language', 'title'],
          additionalProperties: false,
        },
        response: {
          202: {
            type: 'object',
            properties: {
              taskIds: { type: 'array', items: { type: 'string' } },
              parts: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    fileName: { type: 'string' },
                    sizeBytes: { type: 'integer' },
                  },
                  required: ['fileName', 'sizeBytes'],
                },
              },
              invoiceCount: { type: 'integer' },
              skippedDocuments: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    invoiceId: { type: 'string' },
                    documentId: { type: 'integer' },
                    reason: { type: 'string', enum: [...REPORT_SKIP_REASONS] },
                  },
                  required: ['invoiceId', 'documentId', 'reason'],
                },
              },
              warnings: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    kind: {
                      type: 'string',
                      enum: [...FILE_REPORT_WARNING_KINDS],
                    },
                    partIndex: { type: ['integer', 'null'] },
                    documentId: { type: ['integer', 'null'] },
                    sizeBytes: { type: 'integer' },
                    limitBytes: { type: 'integer' },
                  },
                  required: ['kind', 'partIndex', 'documentId', 'sizeBytes', 'limitBytes'],
                },
              },
            },
            required: ['taskIds', 'parts', 'invoiceCount', 'skippedDocuments', 'warnings'],
          },
        },
      },
    },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      let result: FileSourceReportResponse;
      try {
        result = await fileReportInPaperless(
          fastify.db,
          fastify.config,
          { displayName: request.user.displayName },
          request.body,
          request.log,
        );
      } catch (err) {
        if (err instanceof ReportGenerationBusyError) {
          reply.header('Retry-After', String(err.retryAfterSeconds));
        }
        throw err;
      }

      return reply.status(202).send(result);
    },
  );
}
