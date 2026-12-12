/**
 * Photo route handlers.
 *
 * EPIC-13 & EPIC-16: Photo Upload Infrastructure
 *
 * Handles photo uploads, metadata management, file serving, and reordering.
 *
 * Auth required: Yes (session cookie) on all endpoints.
 */

import { effectivePhotoMaxFileSizeBytes } from '../plugins/config.js';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type * as schemaTypes from '../db/schema.js';
import type {
  UpdatePhotoRequest,
  UpdatePhotoTagsRequest,
  ReorderPhotosRequest,
  PhotoEntityType,
} from '@cornerstone/shared';
import { PHOTO_SPOT_ANY, PHOTO_SPOT_NONE } from '@cornerstone/shared';
import { createReadStream } from 'node:fs';
import { eq } from 'drizzle-orm';
import {
  NotFoundError,
  UnauthorizedError,
  ValidationError,
  PayloadTooLargeError,
  ImmutableEntryError,
} from '../errors/AppError.js';
import * as photoService from '../services/photoService.js';
import { issueRestoreToken, undoStore } from '../services/undoService.js';
import * as photoSpotService from '../services/photoSpotService.js';
import * as photoAnnotationService from '../services/photoAnnotationService.js';
import { diaryEntries } from '../db/schema.js';

// ─── Helper functions ─────────────────────────────────────────────────────────

/**
 * Check if a diary entry is signature-locked: saved with a non-empty
 * signatures array in metadata. Drafts are never locked (#2124).
 * Returns false if the entry is not found or its metadata is unparseable.
 */
function isDiaryEntryLocked(
  db: BetterSQLite3Database<typeof schemaTypes>,
  diaryEntryId: string,
): boolean {
  const entry = db
    .select({ status: diaryEntries.status, metadata: diaryEntries.metadata })
    .from(diaryEntries)
    .where(eq(diaryEntries.id, diaryEntryId))
    .get();

  if (!entry) {
    return false;
  }
  return photoService.isDiaryRowSignatureLocked(entry);
}

/**
 * Upload target check for diary photos (#2220): the entry must exist, be manual, and not be
 * signature-locked. Throws; returns nothing.
 * @throws NotFoundError (404) if the entry does not exist
 * @throws ImmutableEntryError (403) if the entry is automatic or signature-locked
 */
function assertDiaryPhotoUploadTarget(
  db: BetterSQLite3Database<typeof schemaTypes>,
  diaryEntryId: string,
): void {
  const entry = db
    .select({
      isAutomatic: diaryEntries.isAutomatic,
      status: diaryEntries.status,
      metadata: diaryEntries.metadata,
    })
    .from(diaryEntries)
    .where(eq(diaryEntries.id, diaryEntryId))
    .get();

  if (!entry) {
    throw new NotFoundError('Diary entry not found');
  }
  if (entry.isAutomatic) {
    throw new ImmutableEntryError('Automatic diary entries cannot be modified');
  }
  if (photoService.isDiaryRowSignatureLocked(entry)) {
    throw new ImmutableEntryError('Signed diary entries cannot be modified');
  }
}

// ─── JSON schemas ─────────────────────────────────────────────────────────────

// No JSON schema for upload — multipart body parsed via request.file()

/** Photo ids become directory names on disk: only the exact UUID form is accepted. */
const photoIdParamSchema = {
  type: 'string',
  minLength: 36,
  maxLength: 36,
  pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
} as const;

const getPhotoFileSchema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: {
      id: photoIdParamSchema,
    },
  },
  querystring: {
    type: 'object',
    properties: {
      variant: { type: 'string', enum: ['original'] },
      v: { type: 'string' },
    },
    additionalProperties: false,
  },
};

const listPhotosSchema = {
  querystring: {
    type: 'object',
    required: ['entityType', 'entityId'],
    properties: {
      entityType: { type: 'string', minLength: 1, maxLength: 50 },
      entityId: { type: 'string', minLength: 1, maxLength: 36 },
    },
    additionalProperties: false,
  },
};

const listSpotPhotosSchema = {
  querystring: {
    type: 'object',
    required: ['areaId', 'orientationId'],
    properties: {
      areaId: { type: 'string', minLength: 1, maxLength: 36 },
      orientationId: { type: 'string', minLength: 1, maxLength: 36 },
    },
    additionalProperties: false,
  },
};

const updatePhotoSchema = {
  body: {
    type: 'object',
    minProperties: 1,
    properties: {
      caption: { type: ['string', 'null'] },
      areaId: { type: ['string', 'null'] },
      orientationId: { type: ['string', 'null'] },
      sortOrder: { type: 'integer', minimum: 0 },
    },
    additionalProperties: false,
  },
};

const updatePhotoTagsSchema = {
  body: {
    type: 'object',
    required: ['photoIds'],
    properties: {
      photoIds: {
        type: 'array',
        minItems: 1,
        maxItems: 1000,
        uniqueItems: true,
        items: { type: 'string', minLength: 1, maxLength: 36 },
      },
      areaId: { type: ['string', 'null'], minLength: 1, maxLength: 36 },
      orientationId: { type: ['string', 'null'], minLength: 1, maxLength: 36 },
    },
    anyOf: [{ required: ['areaId'] }, { required: ['orientationId'] }],
    additionalProperties: false,
  },
};

const reorderPhotosSchema = {
  body: {
    type: 'object',
    required: ['entityType', 'entityId', 'photoIds'],
    properties: {
      entityType: { type: 'string', minLength: 1, maxLength: 50 },
      entityId: { type: 'string', minLength: 1, maxLength: 36 },
      photoIds: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 36 },
      },
    },
    additionalProperties: false,
  },
};

const getPhotoSchema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: {
      id: photoIdParamSchema,
    },
  },
};

const getPhotoThumbnailSchema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: {
      id: photoIdParamSchema,
    },
  },
  querystring: {
    type: 'object',
    properties: {
      v: { type: 'string' },
    },
    additionalProperties: false,
  },
};

// ─── Route handlers ───────────────────────────────────────────────────────────

export default async function photoRoutes(fastify: FastifyInstance): Promise<void> {
  /**
   * POST /
   * Upload a new photo with multipart form data.
   *
   * Form fields:
   *   - file: the photo file
   *   - entityType: entity type string (e.g., 'diary_entry')
   *   - entityId: entity ID (UUID)
   *   - caption (optional): photo caption
   *
   * Returns: 201 with { photo }; for entityType 'diary_entry': 404 if the entry does not exist,
   * 403 IMMUTABLE_ENTRY if it is automatic or signed and saved (#2220)
   */
  fastify.post('/', async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.user) throw new UnauthorizedError();

    // Get the uploaded file
    const file = await request.file();
    if (!file) {
      throw new ValidationError('No file uploaded');
    }

    // Read file buffer
    const fileBuffer = await file.toBuffer();

    // Get form fields — fields is an object keyed by field name
    const fields = file.fields as Record<string, { value?: string } | undefined>;
    const entityTypeField = fields['entityType'];
    const entityIdField = fields['entityId'];
    const captionField = fields['caption'];
    const areaIdField = fields['areaId'];
    const orientationIdField = fields['orientationId'];

    if (!entityTypeField?.value || !entityIdField?.value) {
      throw new ValidationError('Missing required fields: entityType, entityId');
    }

    // Same limits as listPhotosSchema (entityType 1-50 chars, entityId 1-36 chars)
    if (entityTypeField.value.length > 50 || entityIdField.value.length > 36) {
      throw new ValidationError('Invalid entityType or entityId');
    }

    const entityType = entityTypeField.value as PhotoEntityType;
    const entityId = entityIdField.value;
    const caption = captionField?.value ?? undefined;
    const areaId = areaIdField?.value ?? undefined;
    const orientationId = orientationIdField?.value ?? undefined;

    if (entityType === 'diary_entry') {
      assertDiaryPhotoUploadTarget(fastify.db, entityId);
    }

    // Validate file size against config limit
    const maxFileSizeBytes = effectivePhotoMaxFileSizeBytes(fastify.config);
    if (fileBuffer.length > maxFileSizeBytes) {
      throw new PayloadTooLargeError(
        `File size exceeds maximum of ${maxFileSizeBytes / (1024 * 1024)}MB`,
      );
    }

    // Upload photo
    const photo = await photoService.uploadPhoto(
      fastify.db,
      fastify.config.photoStoragePath,
      fileBuffer,
      file.filename,
      file.mimetype,
      entityType,
      entityId,
      request.user.id,
      caption,
      areaId,
      orientationId,
    );

    return reply.status(201).send({ photo });
  });

  /**
   * GET /
   * List photos for an entity.
   *
   * Query params:
   *   - entityType: entity type string
   *   - entityId: entity ID
   *
   * Returns: 200 with { photos }
   */
  fastify.get(
    '/',
    { schema: listPhotosSchema },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) throw new UnauthorizedError();

      const { entityType, entityId } = request.query as { entityType: string; entityId: string };

      const photoList = photoService.getPhotosForEntity(fastify.db, entityType, entityId);

      return reply.status(200).send({ photos: photoList });
    },
  );

  /**
   * GET /spots
   * Aggregate saved-diary-entry photos per spot (area x orientation), plus all
   * areas and orientations for matrix layout.
   *
   * Returns: 200 with { spots, areas, orientations }
   */
  fastify.get('/spots', async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.user) throw new UnauthorizedError();

    return reply.status(200).send(photoSpotService.listPhotoSpots(fastify.db));
  });

  /**
   * GET /spots/photos
   * List every saved-diary-entry photo of exactly one spot, newest first.
   *
   * Query params:
   *   - areaId: area id or '__none__' ('__any__' is rejected with 400)
   *   - orientationId: orientation id, '__none__', or '__any__' (no orientation filter, #2226)
   *
   * Returns: 200 with { area, orientation, photos } or 400/404
   */
  fastify.get(
    '/spots/photos',
    { schema: listSpotPhotosSchema },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) throw new UnauthorizedError();

      const { areaId, orientationId } = request.query as {
        areaId: string;
        orientationId: string;
      };

      if (areaId === PHOTO_SPOT_ANY) {
        throw new ValidationError('areaId cannot be __any__');
      }

      const result = photoSpotService.listSpotPhotos(
        fastify.db,
        areaId === PHOTO_SPOT_NONE ? null : areaId,
        orientationId === PHOTO_SPOT_NONE
          ? null
          : orientationId === PHOTO_SPOT_ANY
            ? PHOTO_SPOT_ANY
            : orientationId,
      );

      return reply.status(200).send(result);
    },
  );

  /**
   * GET /:id
   * Get a single photo's metadata.
   *
   * Returns: 200 with { photo } or 404
   */
  fastify.get(
    '/:id',
    { schema: getPhotoSchema },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) throw new UnauthorizedError();

      const { id } = request.params as { id: string };

      const photo = photoService.getPhoto(fastify.db, id);
      if (!photo) {
        throw new NotFoundError('Photo not found');
      }

      return reply.status(200).send({ photo });
    },
  );

  /**
   * GET /:id/file
   * Serve the photo file as a stream.
   *
   * Query params:
   *   - variant (optional): 'original' to force original, 'annotated' or omitted to prefer annotated if present
   *
   * Returns: 200 with file stream (Content-Type and Cache-Control headers set)
   */
  fastify.get(
    '/:id/file',
    { schema: getPhotoFileSchema },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) throw new UnauthorizedError();

      const { id } = request.params as { id: string };
      const { variant } = request.query as { variant?: string };
      const preferAnnotated = variant !== 'original';

      const photo = photoService.getPhoto(fastify.db, id);
      if (!photo) {
        throw new NotFoundError('Photo not found');
      }

      const filePath = await photoService.getPhotoFilePath(
        fastify.config.photoStoragePath,
        id,
        'original',
        preferAnnotated,
      );
      if (!filePath) {
        throw new NotFoundError('Photo file not found');
      }

      // Determine MIME type: annotated.webp is always image/webp
      const mimeType = filePath.endsWith('.webp') ? 'image/webp' : photo.mimeType;

      // Set cache headers (immutable, 1 year)
      reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      reply.header('Content-Type', mimeType);

      const stream = createReadStream(filePath);
      return reply.type(mimeType).send(stream);
    },
  );

  /**
   * GET /:id/thumbnail
   * Serve the photo thumbnail (WebP format).
   *
   * Query params:
   *   - v (optional): cache-buster timestamp
   *
   * Returns: 200 with thumbnail stream (WebP, Cache-Control headers set)
   */
  fastify.get(
    '/:id/thumbnail',
    { schema: getPhotoThumbnailSchema },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) throw new UnauthorizedError();

      const { id } = request.params as { id: string };

      const photo = photoService.getPhoto(fastify.db, id);
      if (!photo) {
        throw new NotFoundError('Photo not found');
      }

      const filePath = await photoService.getPhotoFilePath(
        fastify.config.photoStoragePath,
        id,
        'thumbnail',
      );
      if (!filePath) {
        throw new NotFoundError('Photo thumbnail not found');
      }

      // Set cache headers (immutable, 1 year)
      reply.header('Cache-Control', 'public, max-age=31536000, immutable');
      reply.header('Content-Type', 'image/webp');

      const stream = createReadStream(filePath);
      return reply.type('image/webp').send(stream);
    },
  );

  /**
   * PATCH /:id
   * Update a photo's metadata (caption, area, orientation, sort order).
   *
   * Request body: { caption?, areaId?, orientationId?, sortOrder? }
   *
   * Returns: 200 with { photo } plus { undo } when area or orientation changed (#2226),
   * 404, or 403 if the diary entry is signed and saved
   */
  fastify.patch(
    '/:id',
    { schema: { params: getPhotoSchema.params, body: updatePhotoSchema.body } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) throw new UnauthorizedError();

      const { id } = request.params as { id: string };
      const updates = request.body as UpdatePhotoRequest;

      const existing = photoService.getPhoto(fastify.db, id);
      if (!existing) throw new NotFoundError('Photo not found');
      if (
        existing.entityType === 'diary_entry' &&
        isDiaryEntryLocked(fastify.db, existing.entityId)
      ) {
        throw new ImmutableEntryError('Signed diary entries cannot be modified');
      }

      const photo = photoService.updatePhoto(fastify.db, id, updates);
      if (!photo) {
        throw new NotFoundError('Photo not found');
      }

      if (photo.areaId !== existing.areaId || photo.orientationId !== existing.orientationId) {
        const entries = [
          {
            photoId: id,
            before: { areaId: existing.areaId, orientationId: existing.orientationId },
            after: { areaId: photo.areaId, orientationId: photo.orientationId },
          },
        ];
        const undo = issueRestoreToken(undoStore, {
          userId: request.user.id,
          subject: { type: 'photo', id },
          restore: (tx) => photoService.restorePhotoTags(tx, entries),
        });
        return reply.status(200).send({ photo, undo });
      }

      return reply.status(200).send({ photo });
    },
  );

  /**
   * PATCH /tags
   * Set area and/or orientation on several photos at once (#2226). One value for the whole
   * selection; an absent key leaves that tag unchanged, null clears it. All or nothing.
   *
   * Request body: { photoIds, areaId?, orientationId? } (at least one of the two keys)
   *
   * Returns: 200 { updated, undo }; 400 unknown area/orientation; 403 IMMUTABLE_ENTRY
   * (details.lockedPhotoIds); 404 (details.missingPhotoIds)
   */
  fastify.patch(
    '/tags',
    { schema: updatePhotoTagsSchema },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) throw new UnauthorizedError();

      const body = request.body as UpdatePhotoTagsRequest;
      const [firstPhotoId] = body.photoIds;
      if (!firstPhotoId) throw new ValidationError('photoIds must not be empty');
      const entries = photoService.updatePhotoTags(fastify.db, body);
      const undo = issueRestoreToken(undoStore, {
        userId: request.user.id,
        subject: { type: 'photo', id: firstPhotoId },
        restore: (tx) => photoService.restorePhotoTags(tx, entries),
      });

      return reply.status(200).send({ updated: entries.length, undo });
    },
  );

  /**
   * PATCH /reorder
   * Reorder photos for an entity by setting sort_order.
   *
   * Request body: { entityType, entityId, photoIds }
   *
   * Returns: 204 No Content, or 403 if the diary entry is signed and saved
   */
  fastify.patch(
    '/reorder',
    { schema: reorderPhotosSchema },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) throw new UnauthorizedError();

      const { entityType, entityId, photoIds } = request.body as ReorderPhotosRequest;

      if (entityType === 'diary_entry' && isDiaryEntryLocked(fastify.db, entityId)) {
        throw new ImmutableEntryError('Signed diary entries cannot be modified');
      }

      photoService.reorderPhotos(fastify.db, entityType, entityId, photoIds);

      return reply.status(204).send();
    },
  );

  /**
   * PUT /:id/annotation
   * Save an annotated (baked overlay) WebP image for a photo.
   *
   * Form field:
   *   - file: the annotated WebP blob
   *
   * Returns: 200 with { photo } or 400/403/404
   */
  fastify.put(
    '/:id/annotation',
    { schema: { params: getPhotoSchema.params } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) throw new UnauthorizedError();
      const { id } = request.params as { id: string };

      // Fetch photo metadata to check entity type
      const photo = photoService.getPhoto(fastify.db, id);
      if (!photo) {
        throw new NotFoundError('Photo not found');
      }

      // Block annotation if photo is attached to a signed diary entry
      if (photo.entityType === 'diary_entry') {
        if (isDiaryEntryLocked(fastify.db, photo.entityId)) {
          throw new ImmutableEntryError('Signed diary entries cannot be modified');
        }
      }

      const file = await request.file();
      if (!file) throw new ValidationError('No file uploaded');

      // Validate MIME type before reading the buffer
      if (file.mimetype !== 'image/webp') {
        throw new ValidationError('Annotation must be a WebP image');
      }

      const webpBuffer = await file.toBuffer();

      const maxFileSizeBytes = effectivePhotoMaxFileSizeBytes(fastify.config);
      if (webpBuffer.length > maxFileSizeBytes) {
        throw new PayloadTooLargeError(
          `File size exceeds maximum of ${maxFileSizeBytes / (1024 * 1024)}MB`,
        );
      }

      const updatedPhoto = await photoAnnotationService.saveAnnotatedImage(
        fastify.db,
        fastify.config.photoStoragePath,
        id,
        webpBuffer,
      );

      return reply.status(200).send({ photo: updatedPhoto });
    },
  );

  /**
   * DELETE /:id/annotation
   * Clear the annotated image for a photo.
   *
   * Returns: 204 No Content or 403/404
   */
  fastify.delete(
    '/:id/annotation',
    { schema: { params: getPhotoSchema.params } },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) throw new UnauthorizedError();
      const { id } = request.params as { id: string };

      // Fetch photo metadata to check entity type
      const photo = photoService.getPhoto(fastify.db, id);
      if (!photo) {
        throw new NotFoundError('Photo not found');
      }

      // Block annotation if photo is attached to a signed diary entry
      if (photo.entityType === 'diary_entry') {
        if (isDiaryEntryLocked(fastify.db, photo.entityId)) {
          throw new ImmutableEntryError('Signed diary entries cannot be modified');
        }
      }

      await photoAnnotationService.clearAnnotation(fastify.db, fastify.config.photoStoragePath, id);

      return reply.status(204).send();
    },
  );

  /**
   * DELETE /:id
   * Delete a photo (#2221): the row is removed and its files move to the photo trash for the
   * Undo window.
   *
   * Returns: 200 { undo }, 404, or 403 if the diary entry is signed and saved
   */
  fastify.delete(
    '/:id',
    { schema: getPhotoSchema },
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!request.user) throw new UnauthorizedError();

      const { id } = request.params as { id: string };

      const photo = photoService.getPhoto(fastify.db, id);
      if (!photo) {
        throw new NotFoundError('Photo not found');
      }

      if (photo.entityType === 'diary_entry' && isDiaryEntryLocked(fastify.db, photo.entityId)) {
        throw new ImmutableEntryError('Signed diary entries cannot be modified');
      }

      const storage = fastify.config.photoStoragePath;
      const snapshot = photoService.trashPhoto(fastify.db, storage, id);
      if (snapshot.moveError) {
        request.log.warn(
          { err: snapshot.moveError, photoId: id },
          'Failed to move a deleted photo to the trash',
        );
      }
      const log = request.log;
      const undo = issueRestoreToken(undoStore, {
        userId: request.user.id,
        subject: { type: 'photo', id },
        restore: (tx) => photoService.restoreTrashedPhoto(tx, storage, snapshot),
        discard: () => photoService.purgeTrashedPhoto(storage, id, log),
      });

      return reply.status(200).send({ undo });
    },
  );
}
