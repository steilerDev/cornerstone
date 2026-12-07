/**
 * Backup and restore API routes.
 *
 * EPIC-19: Backup and Restore Feature
 *
 * POST   /api/backups              — Create manual backup (admin only)
 * GET    /api/backups              — List all backups (admin only)
 * POST   /api/backups/upload      — Upload a backup made elsewhere (admin only, session only)
 * GET    /api/backups/:filename/download — Download a backup (admin only, session only)
 * POST   /api/backups/:filename/restore — Restore from backup (admin only)
 * DELETE /api/backups/:filename    — Delete backup file (admin only)
 *
 * Backups are always enabled: BACKUP_DIR defaults to /backups (an empty value falls back to the default).
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { AppError, ForbiddenError, UnauthorizedError } from '../errors/AppError.js';
import { requireRole } from '../plugins/auth.js';
import * as backupService from '../services/backupService.js';
import { receiveBackupUpload, UploadAbortedError } from '../services/backupUploadService.js';
import type {
  BackupResponse,
  BackupListResponse,
  RestoreInitiatedResponse,
  BackupSchedulerStatusResponse,
} from '@cornerstone/shared';

// JSON schemas
const backupMetaSchema = {
  type: 'object',
  required: ['filename', 'createdAt', 'sizeBytes', 'source', 'uploadedAt'],
  properties: {
    filename: { type: 'string' },
    createdAt: { type: 'string' },
    sizeBytes: { type: 'number' },
    source: { type: 'string', enum: ['local', 'upload'] },
    uploadedAt: { type: ['string', 'null'] },
  },
} as const;

const createBackupSchema = {
  response: {
    201: {
      type: 'object',
      required: ['backup'],
      properties: { backup: backupMetaSchema },
    },
  },
};

const uploadBackupSchema = createBackupSchema;

const listBackupsSchema = {
  response: {
    200: {
      type: 'object',
      required: ['backups', 'upload'],
      properties: {
        backups: { type: 'array', items: backupMetaSchema },
        upload: {
          type: 'object',
          required: ['maxBytes'],
          properties: { maxBytes: { type: 'number' } },
        },
      },
    },
  },
};

const backupFilenameParamsSchema = {
  params: {
    type: 'object',
    required: ['filename'],
    properties: {
      filename: { type: 'string', minLength: 1 },
    },
  },
};

const restoreBackupSchema = {
  response: {
    202: {
      type: 'object',
      required: ['message'],
      properties: {
        message: { type: 'string' },
      },
    },
  },
};

const schedulerStatusSchema = {
  response: {
    200: {
      type: 'object',
      required: ['scheduler'],
      properties: {
        scheduler: {
          type: 'object',
          required: ['enabled', 'lastRun', 'nextRuns'],
          properties: {
            enabled: { type: 'boolean' },
            lastRun: {
              type: ['object', 'null'],
              properties: {
                timestamp: { type: 'string' },
                success: { type: 'boolean' },
              },
            },
            nextRuns: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  },
};

export default async function backupRoutes(fastify: FastifyInstance) {
  /**
   * POST /api/backups
   *
   * Create a manual backup of the database and app data.
   * Returns 201 with backup metadata.
   * Admin only.
   */
  fastify.post<{ Reply: BackupResponse }>(
    '/',
    {
      schema: createBackupSchema,
      preHandler: requireRole('admin'),
    },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      const backup = await backupService.createBackup(fastify.db, fastify.config);
      request.log.info({ userId: request.user.id, filename: backup.filename }, 'Backup created');
      return reply.status(201).send({ backup });
    },
  );

  /**
   * GET /api/backups
   *
   * List all available backups.
   * Returns 200 with array of backup metadata, sorted newest-first.
   * Admin only.
   */
  fastify.get<{ Reply: BackupListResponse }>(
    '/',
    {
      schema: listBackupsSchema,
      preHandler: requireRole('admin'),
    },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      const backups = await backupService.listBackups(fastify.config.backupDir);
      return reply.status(200).send({
        backups,
        upload: { maxBytes: fastify.config.backupUploadMaxSizeMb * 1024 * 1024 },
      });
    },
  );

  /**
   * GET /api/backups/scheduler-status
   *
   * Returns the automatic backup scheduler's status: whether it is enabled,
   * the outcome of its most recent run, and its next scheduled run times.
   * Admin only.
   */
  fastify.get<{ Reply: BackupSchedulerStatusResponse }>(
    '/scheduler-status',
    {
      schema: schedulerStatusSchema,
      preHandler: requireRole('admin'),
    },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      const scheduler = backupService.getSchedulerStatus();
      return reply.status(200).send({ scheduler });
    },
  );

  /**
   * DELETE /api/backups/:filename
   *
   * Delete a specific backup file.
   * Returns 204 No Content on success.
   * Admin only.
   */
  fastify.delete<{ Params: { filename: string } }>(
    '/:filename',
    {
      schema: backupFilenameParamsSchema,
      preHandler: requireRole('admin'),
    },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      await backupService.deleteBackup(fastify.config.backupDir, request.params.filename);
      request.log.info(
        { userId: request.user.id, filename: request.params.filename },
        'Backup deleted',
      );
      return reply.status(204).send();
    },
  );

  /**
   * GET /api/backups/:filename/download
   *
   * Stream a backup (local or uploaded) exactly as stored. Session only, admin only.
   * Cross-site navigations are refused: SameSite=Lax would send the cookie with them.
   * No HEAD route (Fastify's automatic one would read the whole file) and no compression.
   */
  fastify.get<{ Params: { filename: string } }>(
    '/:filename/download',
    {
      schema: backupFilenameParamsSchema,
      exposeHeadRoute: false,
      compress: false,
      preHandler: requireRole('admin'),
    },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }
      const site = request.headers['sec-fetch-site'];
      if (site === 'cross-site' || site === 'same-site') {
        throw new ForbiddenError();
      }

      const { handle, sizeBytes } = await backupService.openBackup(
        fastify.config.backupDir,
        request.params.filename,
      );
      request.log.info(
        { userId: request.user.id, filename: request.params.filename },
        'Backup download started',
      );
      return reply
        .header('Content-Type', 'application/gzip')
        .header('Content-Length', sizeBytes)
        .header('Content-Disposition', `attachment; filename="${request.params.filename}"`)
        .header('Cache-Control', 'private, no-store')
        .header('Accept-Ranges', 'none')
        .header('X-Content-Type-Options', 'nosniff')
        .send(handle.createReadStream());
    },
  );

  /**
   * POST /api/backups/:filename/restore
   *
   * Restore the database and app data from a backup.
   * Validates (404/409/500), replies 202, stages and validates inside the data volume,
   * swaps data-dir contents, exits 0; on a swap failure rolls back and exits 1.
   * Admin only.
   */
  fastify.post<{ Params: { filename: string }; Reply: RestoreInitiatedResponse }>(
    '/:filename/restore',
    {
      schema: {
        ...backupFilenameParamsSchema,
        ...restoreBackupSchema,
      },
      preHandler: requireRole('admin'),
    },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError();
      }

      // Validate (filename, existing archive, lock) before answering; errors reach the client
      await backupService.beginRestore(fastify.config, request.params.filename);
      request.log.info(
        { userId: request.user.id, filename: request.params.filename },
        'Backup restore started',
      );

      // Schedule the extract/swap before sending the reply, so the operation lock taken by
      // beginRestore is always handed to executeRestore (which releases it in its finally)
      // regardless of what happens to the send. The immediate still fires after the send.
      setImmediate(async () => {
        try {
          await backupService.executeRestore(
            fastify.db,
            fastify.config,
            request.params.filename,
            fastify.log,
          );
        } catch (error) {
          fastify.log.error(error, 'Restore failed');
        }
      });

      return reply.status(202).send({
        message: 'Restore initiated. Server is restarting.',
      });
    },
  );

  // The gzip parser lives in a child plugin, so no other route accepts gzip bodies. The inherited
  // parsers stay: authentication runs in preValidation, after parsing, so removing them would
  // answer a token with 415 instead of 403.
  await fastify.register(async (uploadScope) => {
    uploadScope.addContentTypeParser('application/gzip', (_request, payload, done) => {
      // The body is read by the service, never buffered
      done(null, payload);
    });

    /**
     * POST /api/backups/upload
     *
     * Receive a backup made elsewhere: the raw file as the body (`application/gzip`). It is
     * checked while it arrives and added to the list; nothing is restored. Session only.
     */
    uploadScope.post<{ Reply: BackupResponse }>(
      '/upload',
      {
        schema: uploadBackupSchema,
        decompress: false,
        preHandler: requireRole('admin'),
      },
      async (request, reply) => {
        if (!request.user) {
          throw new UnauthorizedError();
        }
        const type = request.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
        if (type !== 'application/gzip') {
          throw new AppError('VALIDATION_ERROR', 415, 'Content-Type must be application/gzip');
        }

        const declared = request.headers['content-length'];
        const raw = request.raw;
        let backup;
        try {
          backup = await receiveBackupUpload(fastify.config, {
            raw,
            contentLength:
              declared !== undefined && /^\d+$/.test(declared) ? Number(declared) : null,
            isClosed: () => raw.socket === null || raw.socket.destroyed,
            log: (message) => request.log.warn({ userId: request.user?.id }, message),
          });
        } catch (error) {
          if (error instanceof UploadAbortedError) {
            // The client went away or stalled: normal, and nobody is left to read an answer
            request.log.warn({ userId: request.user.id }, 'Backup upload aborted');
            reply.hijack();
            reply.raw.destroy();
            return reply;
          }
          throw error;
        }

        // Cancel while the answer is on its way: the client was told nothing was saved
        const publishedPath = path.join(fastify.config.backupDir, backup.filename);
        reply.raw.once('close', () => {
          if (!reply.raw.writableFinished) {
            fs.unlink(publishedPath).catch(() => {});
          }
        });
        // The client may have left before the listener above existed: no close event then
        if (reply.raw.destroyed || raw.socket === null || raw.socket.destroyed) {
          await fs.unlink(publishedPath).catch(() => {});
          request.log.warn({ userId: request.user.id }, 'Backup upload aborted');
          reply.hijack();
          reply.raw.destroy();
          return reply;
        }
        request.log.info({ userId: request.user.id, filename: backup.filename }, 'Backup uploaded');
        return reply.status(201).send({ backup });
      },
    );
  });
}
