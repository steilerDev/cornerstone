/**
 * Integration tests for /api/photos route handlers.
 *
 * EPIC-13 & EPIC-16: Photo Upload Infrastructure
 *
 * Tests all endpoints:
 *   POST   /api/photos              - upload photo (multipart)
 *   GET    /api/photos              - list photos for entity
 *   GET    /api/photos/:id          - get single photo metadata
 *   GET    /api/photos/:id/file     - serve original file stream
 *   GET    /api/photos/:id/thumbnail - serve thumbnail stream
 *   PATCH  /api/photos/reorder      - reorder photos for entity
 *   PATCH  /api/photos/:id          - update photo metadata
 *   DELETE /api/photos/:id          - delete photo (200 { undo }, #2221)
 *
 * Strategy:
 *   - photoService module is fully mocked to avoid sharp native binary dependency
 *   - buildApp() + app.inject() for HTTP layer validation
 *   - Multipart bodies built manually for upload endpoint tests
 *   - Auth is tested: all endpoints require a valid session
 */

import {
  jest,
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from '@jest/globals';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type { Photo, ApiErrorResponse, DeletePhotoResponse } from '@cornerstone/shared';
import { diaryEntries } from '../db/schema.js';
import { NotFoundError } from '../errors/AppError.js';
import { undoStore } from '../services/undoService.js';

// ─── Mock photoService BEFORE importing app ────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyMock = jest.MockedFunction<(...args: any[]) => any>;

const mockUploadPhoto = jest.fn() as AnyMock;
const mockGetPhoto = jest.fn() as AnyMock;
const mockGetPhotosForEntity = jest.fn() as AnyMock;
const mockUpdatePhoto = jest.fn() as AnyMock;
const mockReorderPhotos = jest.fn() as AnyMock;
const mockDeletePhoto = jest.fn() as AnyMock;
const mockTrashPhoto = jest.fn() as AnyMock;
const mockRestoreTrashedPhoto = jest.fn() as AnyMock;
const mockPurgeTrashedPhoto = jest.fn() as AnyMock;
const mockGetPhotoFilePath = jest.fn() as AnyMock;

const mockDeletePhotosForEntity = jest.fn() as AnyMock;

// ─── Mock photoAnnotationService BEFORE importing app ─────────────────────────

const mockSaveAnnotatedImage = jest.fn() as AnyMock;
const mockClearAnnotation = jest.fn() as AnyMock;

jest.unstable_mockModule('../services/photoAnnotationService.js', () => ({
  saveAnnotatedImage: mockSaveAnnotatedImage,
  clearAnnotation: mockClearAnnotation,
}));

jest.unstable_mockModule('../services/photoService.js', async () => {
  const shared = await import('@cornerstone/shared');
  return {
    // The signature-lock rule moved into photoService (#2226); mirror its real body so the
    // route's lock decisions stay under test while the rest of the service is mocked.
    isDiaryRowSignatureLocked: (entry: { status: 'draft' | 'saved'; metadata: string | null }) => {
      let parsed: unknown;
      try {
        parsed = entry.metadata ? JSON.parse(entry.metadata) : null;
      } catch {
        return false;
      }
      return shared.isDiaryEntrySignatureLocked({
        isSigned: shared.hasDiarySignatures(parsed),
        status: entry.status,
      });
    },
    // Read by backupDatabase (through the app) and by the route schemas' sibling check
    ALLOWED_MIME_TYPES: new Set(['image/jpeg', 'image/png', 'image/webp']),
    PHOTO_ID_PATTERN: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    ...photoServiceMockExports(),
  };
});

function photoServiceMockExports() {
  return {
    uploadPhoto: mockUploadPhoto,
    getPhoto: mockGetPhoto,
    getPhotosForEntity: mockGetPhotosForEntity,
    updatePhoto: mockUpdatePhoto,
    reorderPhotos: mockReorderPhotos,
    deletePhoto: mockDeletePhoto,
    trashPhoto: mockTrashPhoto,
    restoreTrashedPhoto: mockRestoreTrashedPhoto,
    purgeTrashedPhoto: mockPurgeTrashedPhoto,
    purgePhotoTrash: jest.fn(async () => undefined),
    deletePhotosForEntity: mockDeletePhotosForEntity,
    getPhotoFilePath: mockGetPhotoFilePath,
    // Imported by photoSpotService (Story #2162); never invoked in this file
    buildPhotoAssetUrls: jest.fn(),
  };
}

// ─── Imports (after the mocks are registered) ────────────────────────────────
// At the top level, so that the first test's beforeEach does not pay for loading the app

const { buildApp } = await import('../app.js');
const userService = await import('../services/userService.js');
const sessionService = await import('../services/sessionService.js');

// ─── Test fixtures ────────────────────────────────────────────────────────────

function makePhoto(overrides: Partial<Photo> = {}): Photo {
  const updatedAt = '2026-03-01T12:00:00.000Z';
  const annotatedAt = null;
  const cacheVersion = annotatedAt ?? updatedAt;
  return {
    id: '33333333-3333-3333-3333-333333333333',
    entityType: 'test',
    entityId: 'entity-id-456',
    originalFilename: 'photo.jpg',
    mimeType: 'image/jpeg',
    fileSize: 12345,
    width: 800,
    height: 600,
    takenAt: null,
    caption: null,
    areaId: null,
    orientationId: null,
    orientation: null,
    sortOrder: 0,
    createdBy: { id: 'user-id', displayName: 'Test User' },
    createdAt: '2026-03-01T12:00:00.000Z',
    updatedAt,
    annotatedAt,
    fileUrl: '/api/photos/33333333-3333-3333-3333-333333333333/file',
    thumbnailUrl: `/api/photos/33333333-3333-3333-3333-333333333333/thumbnail?v=${encodeURIComponent(cacheVersion)}`,
    ...overrides,
  };
}

/**
 * Build a multipart/form-data body from parts.
 * Returns { body: Buffer, contentType: string }.
 */
function buildMultipartBody(
  parts: Array<{
    name: string;
    value: string | Buffer;
    filename?: string;
    contentType?: string;
  }>,
): { body: Buffer; contentType: string } {
  const boundary = 'test-boundary-12345';
  const CRLF = '\r\n';
  const chunks: Buffer[] = [];

  for (const part of parts) {
    let header = `--${boundary}${CRLF}`;
    if (part.filename) {
      header += `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"${CRLF}`;
      header += `Content-Type: ${part.contentType ?? 'application/octet-stream'}${CRLF}`;
    } else {
      header += `Content-Disposition: form-data; name="${part.name}"${CRLF}`;
    }
    header += CRLF;

    chunks.push(Buffer.from(header));
    chunks.push(typeof part.value === 'string' ? Buffer.from(part.value) : part.value);
    chunks.push(Buffer.from(CRLF));
  }

  chunks.push(Buffer.from(`--${boundary}--${CRLF}`));

  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

// ─── Test suite ───────────────────────────────────────────────────────────────

// Photo ids are UUIDs: the file and thumbnail routes refuse anything else
const PHOTO_UUID_1 = 'aaaaaaa1-0000-4000-8000-000000000001';
const PHOTO_UUID_2 = 'aaaaaaa2-0000-4000-8000-000000000002';
const PHOTO_UUID_3 = 'aaaaaaa3-0000-4000-8000-000000000003';
const PHOTO_UUID_4 = 'aaaaaaa4-0000-4000-8000-000000000004';
const PHOTO_UUID_5 = 'aaaaaaa5-0000-4000-8000-000000000005';
const PHOTO_UUID_6 = 'aaaaaaa6-0000-4000-8000-000000000006';
const PHOTO_UUID_7 = 'aaaaaaa7-0000-4000-8000-000000000007';

describe('Photo Routes', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let photoStoragePath: string;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    originalEnv = { ...process.env };

    // Create temp directories
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-photo-routes-test-'));
    photoStoragePath = join(tempDir, 'photos');
    mkdirSync(photoStoragePath, { recursive: true });

    // Configure environment
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';
    process.env.PHOTO_STORAGE_PATH = photoStoragePath;
    process.env.PHOTO_MAX_FILE_SIZE_MB = '20';

    app = await buildApp();
    undoStore.snapshots.clear();

    // Reset all mocks before each test
    jest.clearAllMocks();
    // Default implementations
    mockUploadPhoto.mockResolvedValue(makePhoto());
    mockGetPhoto.mockReturnValue(null);
    mockGetPhotosForEntity.mockReturnValue([]);
    mockUpdatePhoto.mockReturnValue(null);
    mockReorderPhotos.mockReturnValue(undefined);
    mockDeletePhoto.mockResolvedValue(undefined);
    mockTrashPhoto.mockImplementation((_db: unknown, _storage: unknown, id: unknown) => ({
      row: { id },
    }));
    mockGetPhotoFilePath.mockResolvedValue(null);
    mockSaveAnnotatedImage.mockResolvedValue(
      makePhoto({ annotatedAt: '2026-01-01T00:00:00.000Z' }),
    );
    mockClearAnnotation.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }
    process.env = originalEnv;
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  // ─── Helpers ────────────────────────────────────────────────────────────

  /**
   * Insert a diary entry directly into the test database.
   * photos.ts uses a direct DB query (not diaryService) to check signatures,
   * so tests that exercise the signed-entry 403 path must seed the DB.
   */
  let diaryEntryCounter = 0;
  function insertDiaryEntry(overrides: Partial<typeof diaryEntries.$inferInsert> = {}): string {
    diaryEntryCounter += 1;
    const id = `diary-photos-test-${Date.now()}-${diaryEntryCounter}`;
    const now = new Date().toISOString();
    app.db
      .insert(diaryEntries)
      .values({
        id,
        entryType: 'daily_log',
        entryDate: '2026-03-14',
        title: 'Test Entry',
        body: 'Test body content',
        metadata: null,
        status: 'saved',
        isAutomatic: false,
        sourceEntityType: null,
        sourceEntityId: null,
        createdBy: null,
        createdAt: now,
        updatedAt: now,
        ...overrides,
      })
      .run();
    return id;
  }

  async function createUserWithSession(
    email: string,
    displayName: string,
    password: string,
    role: 'admin' | 'member' = 'member',
  ): Promise<{ userId: string; cookie: string }> {
    const user = await userService.createLocalUser(app.db, email, displayName, password, role);
    const sessionToken = sessionService.createSession(app.db, user.id, 3600);
    return {
      userId: user.id,
      cookie: `cornerstone_session=${sessionToken}`,
    };
  }

  // ─── POST /api/photos ──────────────────────────────────────────────────

  describe('POST /api/photos', () => {
    it('returns 401 without authentication', async () => {
      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-image'),
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityType', value: 'test' },
        { name: 'entityId', value: 'entity-123' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(401);
    });

    it('returns 201 with uploaded photo on success', async () => {
      const { cookie } = await createUserWithSession('user@example.com', 'User', 'password');
      const photo = makePhoto({ id: 'new-photo-id' });
      mockUploadPhoto.mockResolvedValue(photo);

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-jpeg-data'),
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityType', value: 'test' },
        { name: 'entityId', value: 'entity-123' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(201);
      const responseBody = JSON.parse(response.body) as { photo: Photo };
      expect(responseBody.photo.id).toBe('new-photo-id');
    });

    it('passes caption to service when provided', async () => {
      const { cookie } = await createUserWithSession('cap@example.com', 'Cap', 'password');

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-jpeg'),
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityType', value: 'test' },
        { name: 'entityId', value: 'entity-456' },
        { name: 'caption', value: 'My caption' },
      ]);

      await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(mockUploadPhoto).toHaveBeenCalledWith(
        expect.anything(), // db
        photoStoragePath,
        expect.any(Buffer),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-456',
        expect.any(String), // userId
        'My caption',
        undefined, // areaId (not provided in this test)
        undefined, // orientationId (not provided in this test)
      );
    });

    it('returns 400 when no file is included', async () => {
      const { cookie } = await createUserWithSession('nofile@example.com', 'NoFile', 'password');

      const { body, contentType } = buildMultipartBody([
        { name: 'entityType', value: 'test' },
        { name: 'entityId', value: 'entity-789' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when entityType is missing', async () => {
      const { cookie } = await createUserWithSession('notype@example.com', 'NoType', 'password');

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-jpeg'),
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityId', value: 'entity-789' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when entityId is missing', async () => {
      const { cookie } = await createUserWithSession('noid@example.com', 'NoId', 'password');

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-jpeg'),
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityType', value: 'test' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(400);
    });

    it('returns 413 when file size exceeds configured limit', async () => {
      const { cookie } = await createUserWithSession('oversize@example.com', 'Big', 'password');

      // Set a 1MB limit
      process.env.PHOTO_MAX_FILE_SIZE_MB = '1';
      await app.close();
      app = await buildApp();

      // Create a buffer slightly over 1MB
      const oversizeBuffer = Buffer.alloc(1.1 * 1024 * 1024, 0xff);

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: oversizeBuffer,
          filename: 'huge.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityType', value: 'test' },
        { name: 'entityId', value: 'entity-big' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      // Backend returns 413 (PayloadTooLargeError) for oversized uploads per security Concern 2
      expect(response.statusCode).toBe(413);
      const errBody = JSON.parse(response.body) as ApiErrorResponse;
      expect(errBody.error.message).toMatch(/exceeds maximum/i);
    });

    it('names the effective limit in the 413 message (Story #2217)', async () => {
      const { cookie } = await createUserWithSession('limitmsg@example.com', 'Msg', 'password');

      process.env.PHOTO_MAX_FILE_SIZE_MB = '1';
      await app.close();
      app = await buildApp();

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.alloc(1.5 * 1024 * 1024, 0xff),
          filename: 'huge.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityType', value: 'test' },
        { name: 'entityId', value: 'entity-msg' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(413);
      const errBody = JSON.parse(response.body) as ApiErrorResponse;
      expect(errBody.error.message).toBe('File size exceeds maximum of 1MB');
    });

    it('rejects a 51 MB upload with 413 even when PHOTO_MAX_FILE_SIZE_MB is 60', async () => {
      const { cookie } = await createUserWithSession('cap@example.com', 'Cap', 'password');

      process.env.PHOTO_MAX_FILE_SIZE_MB = '60';
      await app.close();
      app = await buildApp();
      // The setting is kept as configured; only the effective limit is capped.
      expect(app.config.photoMaxFileSizeMb).toBe(60);

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.alloc(51 * 1024 * 1024, 0xff),
          filename: 'huge.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityType', value: 'test' },
        { name: 'entityId', value: 'entity-cap' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(413);
    });

    it('returns 400 when service throws ValidationError for invalid MIME type', async () => {
      const { cookie } = await createUserWithSession('mime@example.com', 'MimeUser', 'password');
      const { ValidationError } = await import('../errors/AppError.js');
      mockUploadPhoto.mockRejectedValue(new ValidationError('MIME type not allowed: image/gif'));

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-gif'),
          filename: 'anim.gif',
          contentType: 'image/gif',
        },
        { name: 'entityType', value: 'test' },
        { name: 'entityId', value: 'entity-gif' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(400);
      const errBody = JSON.parse(response.body) as ApiErrorResponse;
      expect(errBody.error.message).toContain('MIME type not allowed');
    });

    it('passes entityType, entityId and userId to service', async () => {
      const { userId, cookie } = await createUserWithSession(
        'verify@example.com',
        'VerifyUser',
        'password',
      );

      // A diary_entry upload target must exist as a manual entry (#2220)
      const entryId = insertDiaryEntry({ status: 'draft' });
      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-jpeg'),
          filename: 'shot.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityType', value: 'diary_entry' },
        { name: 'entityId', value: entryId },
      ]);

      await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(mockUploadPhoto).toHaveBeenCalledWith(
        expect.anything(),
        photoStoragePath,
        expect.any(Buffer),
        'shot.jpg',
        'image/jpeg',
        'diary_entry',
        entryId,
        userId,
        undefined, // caption
        undefined, // areaId
        undefined, // orientationId
      );
    });
  });

  // ─── GET /api/photos ───────────────────────────────────────────────────

  describe('GET /api/photos', () => {
    it('returns 401 without authentication', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/photos?entityType=test&entityId=e1',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 200 with empty array when no photos exist', async () => {
      const { cookie } = await createUserWithSession('list@example.com', 'ListUser', 'password');
      mockGetPhotosForEntity.mockReturnValue([]);

      const response = await app.inject({
        method: 'GET',
        url: '/api/photos?entityType=test&entityId=entity-123',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body) as { photos: Photo[] };
      expect(body.photos).toEqual([]);
    });

    it('returns 200 with list of photos', async () => {
      const { cookie } = await createUserWithSession('list2@example.com', 'ListUser2', 'password');
      const photos = [makePhoto({ id: 'p1' }), makePhoto({ id: 'p2' })];
      mockGetPhotosForEntity.mockReturnValue(photos);

      const response = await app.inject({
        method: 'GET',
        url: '/api/photos?entityType=test&entityId=entity-456',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body) as { photos: Photo[] };
      expect(body.photos).toHaveLength(2);
      expect(body.photos[0]!.id).toBe('p1');
    });

    it('passes entityType and entityId to service', async () => {
      const { cookie } = await createUserWithSession('filter@example.com', 'Filter', 'password');
      mockGetPhotosForEntity.mockReturnValue([]);

      await app.inject({
        method: 'GET',
        url: '/api/photos?entityType=diary_entry&entityId=entry-xyz',
        headers: { cookie },
      });

      expect(mockGetPhotosForEntity).toHaveBeenCalledWith(
        expect.anything(),
        'diary_entry',
        'entry-xyz',
      );
    });

    it('returns 400 when entityType is missing', async () => {
      const { cookie } = await createUserWithSession(
        'missingtype@example.com',
        'Missing',
        'password',
      );

      const response = await app.inject({
        method: 'GET',
        url: '/api/photos?entityId=entity-123',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when entityId is missing', async () => {
      const { cookie } = await createUserWithSession('missingid@example.com', 'Missing2', 'pw');

      const response = await app.inject({
        method: 'GET',
        url: '/api/photos?entityType=test',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(400);
    });
  });

  // ─── GET /api/photos/:id ───────────────────────────────────────────────

  describe('GET /api/photos/:id', () => {
    it('returns 401 without authentication', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when photo does not exist', async () => {
      const { cookie } = await createUserWithSession(
        'getphoto@example.com',
        'GetPhoto',
        'password',
      );
      mockGetPhoto.mockReturnValue(null);

      const response = await app.inject({
        method: 'GET',
        url: '/api/photos/00000000-0000-0000-0000-000000000000',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body) as ApiErrorResponse;
      expect(body.error.message).toMatch(/photo not found/i);
    });

    it('returns 200 with photo metadata when found', async () => {
      const { cookie } = await createUserWithSession(
        'getphoto2@example.com',
        'GetPhoto2',
        'password',
      );
      const photo = makePhoto({ id: '11111111-1111-1111-1111-111111111111' });
      mockGetPhoto.mockReturnValue(photo);

      const response = await app.inject({
        method: 'GET',
        url: '/api/photos/11111111-1111-1111-1111-111111111111',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body) as { photo: Photo };
      expect(body.photo.id).toBe('11111111-1111-1111-1111-111111111111');
      expect(body.photo.mimeType).toBe('image/jpeg');
    });
  });

  // ─── GET /api/photos/:id/file ──────────────────────────────────────────

  describe('GET /api/photos/:id/file', () => {
    it('returns 401 without authentication', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/photos/${PHOTO_UUID_1}/file`,
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when photo metadata not found', async () => {
      const { cookie } = await createUserWithSession('file@example.com', 'File', 'password');
      mockGetPhoto.mockReturnValue(null);

      const response = await app.inject({
        method: 'GET',
        url: `/api/photos/${PHOTO_UUID_2}/file`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body) as ApiErrorResponse;
      expect(body.error.message).toMatch(/photo not found/i);
    });

    it('returns 404 when photo file does not exist on disk', async () => {
      const { cookie } = await createUserWithSession('file2@example.com', 'File2', 'password');
      mockGetPhoto.mockReturnValue(makePhoto());
      mockGetPhotoFilePath.mockResolvedValue(null);

      const response = await app.inject({
        method: 'GET',
        url: `/api/photos/${PHOTO_UUID_1}/file`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body) as ApiErrorResponse;
      expect(body.error.message).toMatch(/photo file not found/i);
    });

    it('returns 200 with file stream when photo and file exist', async () => {
      const { cookie } = await createUserWithSession('file3@example.com', 'File3', 'password');

      // Create a real file on disk for streaming
      const photoId = PHOTO_UUID_3;
      const photoDir = join(photoStoragePath, photoId);
      mkdirSync(photoDir, { recursive: true });
      const filePath = join(photoDir, 'original.jpg');
      writeFileSync(filePath, Buffer.from('fake-jpeg-content'));

      mockGetPhoto.mockReturnValue(makePhoto({ id: photoId, mimeType: 'image/jpeg' }));
      mockGetPhotoFilePath.mockResolvedValue(filePath);

      const response = await app.inject({
        method: 'GET',
        url: `/api/photos/${photoId}/file`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('image/jpeg');
      expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    });

    it('calls getPhotoFilePath with "original" variant', async () => {
      const { cookie } = await createUserWithSession('variant@example.com', 'Variant', 'password');
      mockGetPhoto.mockReturnValue(makePhoto());
      mockGetPhotoFilePath.mockResolvedValue(null);

      await app.inject({
        method: 'GET',
        url: `/api/photos/${PHOTO_UUID_1}/file`,
        headers: { cookie },
      });

      expect(mockGetPhotoFilePath).toHaveBeenCalledWith(
        photoStoragePath,
        PHOTO_UUID_1,
        'original',
        true, // preferAnnotated=true when no variant specified
      );
    });
  });

  // ─── GET /api/photos/:id/thumbnail ────────────────────────────────────

  describe('GET /api/photos/:id/thumbnail', () => {
    it('returns 401 without authentication', async () => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/photos/${PHOTO_UUID_1}/thumbnail`,
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when photo metadata not found', async () => {
      const { cookie } = await createUserWithSession('thumb@example.com', 'Thumb', 'password');
      mockGetPhoto.mockReturnValue(null);

      const response = await app.inject({
        method: 'GET',
        url: `/api/photos/${PHOTO_UUID_2}/thumbnail`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(404);
    });

    it('returns 404 when thumbnail file does not exist on disk', async () => {
      const { cookie } = await createUserWithSession('thumb2@example.com', 'Thumb2', 'password');
      mockGetPhoto.mockReturnValue(makePhoto());
      mockGetPhotoFilePath.mockResolvedValue(null);

      const response = await app.inject({
        method: 'GET',
        url: `/api/photos/${PHOTO_UUID_1}/thumbnail`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body) as ApiErrorResponse;
      expect(body.error.message).toMatch(/thumbnail not found/i);
    });

    it('returns 200 with WebP thumbnail stream when found', async () => {
      const { cookie } = await createUserWithSession('thumb3@example.com', 'Thumb3', 'password');

      const photoId = PHOTO_UUID_4;
      const photoDir = join(photoStoragePath, photoId);
      mkdirSync(photoDir, { recursive: true });
      const thumbPath = join(photoDir, 'thumbnail.webp');
      writeFileSync(thumbPath, Buffer.from('fake-webp-thumbnail'));

      mockGetPhoto.mockReturnValue(makePhoto({ id: photoId }));
      mockGetPhotoFilePath.mockResolvedValue(thumbPath);

      const response = await app.inject({
        method: 'GET',
        url: `/api/photos/${photoId}/thumbnail`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('image/webp');
      expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    });

    it('calls getPhotoFilePath with "thumbnail" variant', async () => {
      const { cookie } = await createUserWithSession('tv@example.com', 'TV', 'password');
      mockGetPhoto.mockReturnValue(makePhoto());
      mockGetPhotoFilePath.mockResolvedValue(null);

      await app.inject({
        method: 'GET',
        url: `/api/photos/${PHOTO_UUID_1}/thumbnail`,
        headers: { cookie },
      });

      expect(mockGetPhotoFilePath).toHaveBeenCalledWith(
        photoStoragePath,
        PHOTO_UUID_1,
        'thumbnail',
      );
    });
  });

  // ─── PATCH /api/photos/:id ─────────────────────────────────────────────

  describe('PATCH /api/photos/:id', () => {
    it('returns 401 without authentication', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        payload: { caption: 'updated' },
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when photo does not exist', async () => {
      const { cookie } = await createUserWithSession('patch@example.com', 'PatchUser', 'password');
      mockUpdatePhoto.mockReturnValue(null);

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/00000000-0000-0000-0000-000000000000',
        headers: { cookie, 'content-type': 'application/json' },
        payload: { caption: 'test' },
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body) as ApiErrorResponse;
      expect(body.error.message).toMatch(/photo not found/i);
    });

    it('returns 200 with updated photo when caption is updated', async () => {
      const { cookie } = await createUserWithSession(
        'patchcap@example.com',
        'PatchCap',
        'password',
      );
      const updated = makePhoto({ caption: 'New Caption' });
      mockGetPhoto.mockReturnValue(makePhoto()); // PATCH now looks the photo up first (#2124 lock guard)
      mockUpdatePhoto.mockReturnValue(updated);

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        headers: { cookie, 'content-type': 'application/json' },
        payload: { caption: 'New Caption' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body) as { photo: Photo };
      expect(body.photo.caption).toBe('New Caption');
    });

    it('returns 200 with updated photo when sortOrder is updated', async () => {
      const { cookie } = await createUserWithSession(
        'patchord@example.com',
        'PatchOrd',
        'password',
      );
      const updated = makePhoto({ sortOrder: 5 });
      mockGetPhoto.mockReturnValue(makePhoto()); // PATCH now looks the photo up first (#2124 lock guard)
      mockUpdatePhoto.mockReturnValue(updated);

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        headers: { cookie, 'content-type': 'application/json' },
        payload: { sortOrder: 5 },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body) as { photo: Photo };
      expect(body.photo.sortOrder).toBe(5);
    });

    it('accepts null caption to clear the caption', async () => {
      const { cookie } = await createUserWithSession(
        'clearcap@example.com',
        'ClearCap',
        'password',
      );
      const updated = makePhoto({ caption: null });
      mockGetPhoto.mockReturnValue(makePhoto()); // PATCH now looks the photo up first (#2124 lock guard)
      mockUpdatePhoto.mockReturnValue(updated);

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        headers: { cookie, 'content-type': 'application/json' },
        payload: { caption: null },
      });

      expect(response.statusCode).toBe(200);
    });

    it('returns 400 when body has no updatable fields', async () => {
      const { cookie } = await createUserWithSession(
        'emptyp@example.com',
        'EmptyPatch',
        'password',
      );

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        headers: { cookie, 'content-type': 'application/json' },
        payload: {},
      });

      // minProperties: 1 in schema means empty body is rejected
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when sortOrder is negative', async () => {
      const { cookie } = await createUserWithSession('negord@example.com', 'NegOrd', 'password');

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        headers: { cookie, 'content-type': 'application/json' },
        payload: { sortOrder: -1 },
      });

      expect(response.statusCode).toBe(400);
    });

    it('updates orientationId and returns photo with orientation object', async () => {
      const { cookie } = await createUserWithSession(
        'patchorient@example.com',
        'PatchOrient',
        'password',
      );
      const updated = makePhoto({
        orientationId: 'orient-south',
        orientation: { id: 'orient-south', name: 'South', description: 'Street-facing' },
      });
      mockGetPhoto.mockReturnValue(makePhoto()); // PATCH now looks the photo up first (#2124 lock guard)
      mockUpdatePhoto.mockReturnValue(updated);

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        headers: { cookie, 'content-type': 'application/json' },
        payload: { orientationId: 'orient-south' },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body) as { photo: Photo };
      expect(body.photo.orientationId).toBe('orient-south');
      expect(body.photo.orientation).toEqual({
        id: 'orient-south',
        name: 'South',
        description: 'Street-facing',
      });
      expect(mockUpdatePhoto).toHaveBeenCalledWith(
        expect.anything(),
        '33333333-3333-3333-3333-333333333333',
        expect.objectContaining({ orientationId: 'orient-south' }),
      );
    });

    it('clears orientationId by setting to null', async () => {
      const { cookie } = await createUserWithSession(
        'clearorient@example.com',
        'ClearOrient',
        'password',
      );
      const updated = makePhoto({ orientationId: null, orientation: null });
      mockGetPhoto.mockReturnValue(makePhoto()); // PATCH now looks the photo up first (#2124 lock guard)
      mockUpdatePhoto.mockReturnValue(updated);

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        headers: { cookie, 'content-type': 'application/json' },
        payload: { orientationId: null },
      });

      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body) as { photo: Photo };
      expect(body.photo.orientationId).toBeNull();
      expect(body.photo.orientation).toBeNull();
    });
  });

  // ─── POST /api/photos with orientationId ──────────────────────────────────

  describe('POST /api/photos — orientationId form field', () => {
    it('passes orientationId to service when provided', async () => {
      const { cookie } = await createUserWithSession(
        'orientupload@example.com',
        'OrientUpload',
        'password',
      );
      const photo = makePhoto({
        orientationId: 'orient-north',
        orientation: { id: 'orient-north', name: 'North', description: null },
      });
      mockUploadPhoto.mockResolvedValue(photo);

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-jpeg'),
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityType', value: 'test' },
        { name: 'entityId', value: 'entity-999' },
        { name: 'orientationId', value: 'orient-north' },
      ]);

      const response = await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(201);
      const responseBody = JSON.parse(response.body) as { photo: Photo };
      expect(responseBody.photo.orientationId).toBe('orient-north');
      expect(mockUploadPhoto).toHaveBeenCalledWith(
        expect.anything(),
        photoStoragePath,
        expect.any(Buffer),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-999',
        expect.any(String),
        undefined, // caption not provided
        undefined, // areaId not provided
        'orient-north',
      );
    });

    it('photos include orientation object in GET /api/photos response', async () => {
      const { cookie } = await createUserWithSession(
        'getorient@example.com',
        'GetOrient',
        'password',
      );
      const photosWithOrient = [
        makePhoto({
          orientationId: 'orient-east',
          orientation: { id: 'orient-east', name: 'East', description: null },
        }),
      ];
      mockGetPhotosForEntity.mockReturnValue(photosWithOrient);

      const response = await app.inject({
        method: 'GET',
        url: '/api/photos?entityType=test&entityId=entity-orient',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const responseBody = JSON.parse(response.body) as { photos: Photo[] };
      expect(responseBody.photos[0]!.orientationId).toBe('orient-east');
      expect(responseBody.photos[0]!.orientation).toEqual({
        id: 'orient-east',
        name: 'East',
        description: null,
      });
    });
  });

  // ─── PATCH /api/photos/reorder ─────────────────────────────────────────

  describe('PATCH /api/photos/reorder', () => {
    it('returns 401 without authentication', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/reorder',
        payload: {
          entityType: 'test',
          entityId: 'entity-123',
          photoIds: ['p1', 'p2'],
        },
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 204 on successful reorder', async () => {
      const { cookie } = await createUserWithSession('reorder@example.com', 'Reorder', 'password');
      mockReorderPhotos.mockReturnValue(undefined);

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/reorder',
        headers: { cookie, 'content-type': 'application/json' },
        payload: {
          entityType: 'test',
          entityId: 'entity-123',
          photoIds: ['photo-a', 'photo-b', 'photo-c'],
        },
      });

      expect(response.statusCode).toBe(204);
    });

    it('calls reorderPhotos service with correct arguments', async () => {
      const { cookie } = await createUserWithSession(
        'reorderargs@example.com',
        'ReorderArgs',
        'password',
      );

      await app.inject({
        method: 'PATCH',
        url: '/api/photos/reorder',
        headers: { cookie, 'content-type': 'application/json' },
        payload: {
          entityType: 'diary_entry',
          entityId: 'entry-xyz',
          photoIds: ['id1', 'id2'],
        },
      });

      expect(mockReorderPhotos).toHaveBeenCalledWith(
        expect.anything(),
        'diary_entry',
        'entry-xyz',
        ['id1', 'id2'],
      );
    });

    it('returns 400 when entityType is missing', async () => {
      const { cookie } = await createUserWithSession(
        'reorderval@example.com',
        'ReorderVal',
        'password',
      );

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/reorder',
        headers: { cookie, 'content-type': 'application/json' },
        payload: {
          entityId: 'entity-123',
          photoIds: ['p1'],
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('returns 400 when photoIds is missing', async () => {
      const { cookie } = await createUserWithSession(
        'reorderpids@example.com',
        'ReorderPids',
        'password',
      );

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/reorder',
        headers: { cookie, 'content-type': 'application/json' },
        payload: {
          entityType: 'test',
          entityId: 'entity-123',
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('accepts empty photoIds array', async () => {
      const { cookie } = await createUserWithSession(
        'reorderempty@example.com',
        'ReorderEmpty',
        'password',
      );

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/reorder',
        headers: { cookie, 'content-type': 'application/json' },
        payload: {
          entityType: 'test',
          entityId: 'entity-123',
          photoIds: [],
        },
      });

      expect(response.statusCode).toBe(204);
    });
  });

  // ─── DELETE /api/photos/:id ────────────────────────────────────────────

  describe('DELETE /api/photos/:id', () => {
    it('returns 401 without authentication', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 404 when photo does not exist', async () => {
      const { cookie } = await createUserWithSession(
        'delete@example.com',
        'DeleteUser',
        'password',
      );
      mockGetPhoto.mockReturnValue(null);

      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/00000000-0000-0000-0000-000000000000',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body) as ApiErrorResponse;
      expect(body.error.message).toMatch(/photo not found/i);
    });

    it('returns 200 with an undo token on successful delete', async () => {
      const { cookie } = await createUserWithSession('delete2@example.com', 'Delete2', 'password');
      mockGetPhoto.mockReturnValue(makePhoto());

      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<DeletePhotoResponse>();
      expect(body.undo.token).toMatch(/^u_[0-9a-f]{32}$/);
      expect(new Date(body.undo.expiresAt).getTime()).toBeGreaterThan(Date.now());
      expect(Object.keys(body)).toEqual(['undo']);
    });

    it('trashes the photo instead of hard-deleting it', async () => {
      const { cookie } = await createUserWithSession('delete3@example.com', 'Delete3', 'password');
      mockGetPhoto.mockReturnValue(makePhoto());

      await app.inject({
        method: 'DELETE',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        headers: { cookie },
      });

      expect(mockDeletePhoto).not.toHaveBeenCalled();
      expect(mockTrashPhoto).toHaveBeenCalledTimes(1);
    });

    it('binds the undo token to the deleting user and the photo subject', async () => {
      const { cookie, userId } = await createUserWithSession(
        'delete4@example.com',
        'Delete4',
        'password',
      );
      mockGetPhoto.mockReturnValue(makePhoto());

      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        headers: { cookie },
      });

      const { token } = response.json<DeletePhotoResponse>().undo;
      const snapshot = undoStore.snapshots.get(token)!;
      if (snapshot.kind !== 'restore') throw new Error('expected a restore snapshot');
      expect(snapshot.userId).toBe(userId);
      expect(snapshot.subject).toEqual({
        type: 'photo',
        id: '33333333-3333-3333-3333-333333333333',
      });
    });

    it('wires restore and discard to the photo service with the storage path and snapshot', async () => {
      const { cookie } = await createUserWithSession('delete5@example.com', 'Delete5', 'password');
      mockGetPhoto.mockReturnValue(makePhoto());
      const snapshot = { row: { id: '33333333-3333-3333-3333-333333333333' } };
      mockTrashPhoto.mockReturnValue(snapshot);

      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        headers: { cookie },
      });

      const stored = undoStore.snapshots.get(response.json<DeletePhotoResponse>().undo.token)!;
      if (stored.kind !== 'restore') throw new Error('expected a restore snapshot');
      const tx = {} as never;
      stored.restore(tx);
      expect(mockRestoreTrashedPhoto).toHaveBeenCalledWith(tx, photoStoragePath, snapshot);
      stored.discard!();
      expect(mockPurgeTrashedPhoto).toHaveBeenCalledWith(
        photoStoragePath,
        '33333333-3333-3333-3333-333333333333',
        expect.anything(),
      );
    });

    describe('logging (bare route harness with a captured log stream)', () => {
      const ID = '33333333-3333-3333-3333-333333333333';
      const MOVE_FAILED = 'Failed to move a deleted photo to the trash';

      async function withBareApp(
        run: (bare: FastifyInstance, lines: Array<Record<string, unknown>>) => Promise<void>,
      ): Promise<void> {
        const lines: Array<Record<string, unknown>> = [];
        const bare = Fastify({
          logger: {
            level: 'warn',
            stream: {
              write: (chunk: string) => {
                lines.push(JSON.parse(chunk) as Record<string, unknown>);
              },
            },
          },
        });
        bare.decorate('db', app.db);
        bare.decorate('config', app.config);
        bare.decorateRequest('user', null);
        bare.addHook('onRequest', async (request) => {
          (request as unknown as { user: { id: string } }).user = { id: 'user-log' };
        });
        const photoRoutes = (await import('./photos.js')).default;
        await bare.register(photoRoutes, { prefix: '/api/photos' });
        await bare.ready();
        try {
          await run(bare, lines);
        } finally {
          await bare.close();
        }
      }

      it('logs a failed move with the photo id only, and still issues the token', async () => {
        mockGetPhoto.mockReturnValue(makePhoto());
        const moveError = Object.assign(new Error('EACCES'), { code: 'EACCES' });
        mockTrashPhoto.mockReturnValue({ row: { id: ID }, moveError });

        await withBareApp(async (bare, lines) => {
          const res = await bare.inject({ method: 'DELETE', url: `/api/photos/${ID}` });

          expect(res.statusCode).toBe(200);
          expect(res.json<DeletePhotoResponse>().undo.token).toMatch(/^u_[0-9a-f]{32}$/);
          const warn = lines.find((l) => l.msg === MOVE_FAILED);
          expect(warn).toBeDefined();
          expect(warn!.photoId).toBe(ID);
          expect(warn!.level).toBe(40);
        });
      });

      it('logs nothing when the move succeeded', async () => {
        mockGetPhoto.mockReturnValue(makePhoto());
        mockTrashPhoto.mockReturnValue({ row: { id: ID } });

        await withBareApp(async (bare, lines) => {
          const res = await bare.inject({ method: 'DELETE', url: `/api/photos/${ID}` });

          expect(res.statusCode).toBe(200);
          expect(lines.filter((l) => l.msg === MOVE_FAILED)).toEqual([]);
        });
      });

      it('passes the request logger into the discard step', async () => {
        mockGetPhoto.mockReturnValue(makePhoto());
        mockTrashPhoto.mockReturnValue({ row: { id: ID } });

        await withBareApp(async (bare) => {
          const res = await bare.inject({ method: 'DELETE', url: `/api/photos/${ID}` });
          const stored = undoStore.snapshots.get(res.json<DeletePhotoResponse>().undo.token)!;
          if (stored.kind !== 'restore') throw new Error('expected a restore snapshot');

          stored.discard!();

          const call = mockPurgeTrashedPhoto.mock.calls[0]!;
          expect(call.slice(0, 2)).toEqual([photoStoragePath, ID]);
          expect(typeof (call[2] as { warn: unknown }).warn).toBe('function');
        });
      });
    });

    it('issues no token when the trash step reports the photo missing', async () => {
      const { cookie } = await createUserWithSession('delete6@example.com', 'Delete6', 'password');
      mockGetPhoto.mockReturnValue(makePhoto());
      mockTrashPhoto.mockImplementation(() => {
        throw new NotFoundError('Photo not found');
      });

      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/33333333-3333-3333-3333-333333333333',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(404);
      expect(undoStore.snapshots.size).toBe(0);
    });

    it('calls trashPhoto with the storage path and the correct photo id', async () => {
      const { cookie } = await createUserWithSession(
        'deleteargs@example.com',
        'DeleteArgs',
        'password',
      );
      mockGetPhoto.mockReturnValue(makePhoto({ id: '22222222-2222-2222-2222-222222222222' }));

      await app.inject({
        method: 'DELETE',
        url: '/api/photos/22222222-2222-2222-2222-222222222222',
        headers: { cookie },
      });

      expect(mockTrashPhoto).toHaveBeenCalledWith(
        expect.anything(),
        photoStoragePath,
        '22222222-2222-2222-2222-222222222222',
      );
    });
  });

  // ─── PUT /api/photos/:id/annotation ────────────────────────────────────────

  describe('PUT /api/photos/:id/annotation', () => {
    it('returns 401 without authentication', async () => {
      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-webp-data'),
          filename: 'annotated.webp',
          contentType: 'image/webp',
        },
      ]);

      const response = await app.inject({
        method: 'PUT',
        url: '/api/photos/33333333-3333-3333-3333-333333333333/annotation',
        headers: { 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(401);
    });

    it('returns 200 with { photo } on success', async () => {
      const { cookie } = await createUserWithSession('ann@example.com', 'Ann', 'password');
      mockGetPhoto.mockReturnValue(
        makePhoto({
          id: '33333333-3333-3333-3333-333333333333',
          entityType: 'work_item',
          entityId: 'work-item-1',
        }),
      );
      const annotatedPhoto = makePhoto({ annotatedAt: '2026-05-17T10:00:00.000Z' });
      mockSaveAnnotatedImage.mockResolvedValue(annotatedPhoto);

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-webp-data'),
          filename: 'annotated.webp',
          contentType: 'image/webp',
        },
      ]);

      const response = await app.inject({
        method: 'PUT',
        url: '/api/photos/33333333-3333-3333-3333-333333333333/annotation',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(200);
      const responseBody = JSON.parse(response.body) as { photo: Photo };
      expect(responseBody.photo.annotatedAt).toBe('2026-05-17T10:00:00.000Z');
    });

    it('calls saveAnnotatedImage with correct buffer', async () => {
      const { cookie } = await createUserWithSession('ann2@example.com', 'Ann2', 'password');
      mockGetPhoto.mockReturnValue(
        makePhoto({
          id: '33333333-3333-3333-3333-333333333333',
          entityType: 'work_item',
          entityId: 'work-item-1',
        }),
      );
      const webpContent = Buffer.from('real-webp-content-bytes');
      mockSaveAnnotatedImage.mockResolvedValue(
        makePhoto({ annotatedAt: '2026-05-17T10:00:00.000Z' }),
      );

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: webpContent,
          filename: 'annotated.webp',
          contentType: 'image/webp',
        },
      ]);

      await app.inject({
        method: 'PUT',
        url: '/api/photos/33333333-3333-3333-3333-333333333333/annotation',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(mockSaveAnnotatedImage).toHaveBeenCalledWith(
        expect.anything(), // db
        photoStoragePath,
        '33333333-3333-3333-3333-333333333333',
        expect.any(Buffer),
      );
      // Verify the buffer content matches what was sent
      const calledWith = mockSaveAnnotatedImage.mock.calls[0]!;
      const bufArg = calledWith[3] as Buffer;
      expect(bufArg.equals(webpContent)).toBe(true);
    });

    it('returns 413 when file exceeds photoMaxFileSizeMb', async () => {
      const { cookie: _cookie } = await createUserWithSession(
        'annbig@example.com',
        'AnnBig',
        'password',
      );
      // Set limit to 1 MB; config validator rejects 0, so use 1 and send a file > 1 MB.
      process.env.PHOTO_MAX_FILE_SIZE_MB = '1';
      await app.close();
      app = await buildApp();

      // Send a buffer slightly larger than 1 MB (1,048,577 bytes > 1 * 1024 * 1024)
      const oversizedBuffer = Buffer.alloc(1024 * 1024 + 1, 0x89);
      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: oversizedBuffer,
          filename: 'annotated.webp',
          contentType: 'image/webp',
        },
      ]);

      const { cookie: cookie2 } = await createUserWithSession(
        'annbig2@example.com',
        'AnnBig2',
        'password',
      );
      mockGetPhoto.mockReturnValue(
        makePhoto({
          id: '33333333-3333-3333-3333-333333333333',
          entityType: 'work_item',
          entityId: 'work-item-1',
        }),
      );
      const response = await app.inject({
        method: 'PUT',
        url: '/api/photos/33333333-3333-3333-3333-333333333333/annotation',
        headers: { cookie: cookie2, 'content-type': contentType },
        payload: body,
      });

      // Backend returns 413 (PayloadTooLargeError) for oversized annotation uploads per security Concern 2
      expect(response.statusCode).toBe(413);
    });

    it('returns 404 when service throws NotFoundError', async () => {
      const { cookie } = await createUserWithSession('ann404@example.com', 'Ann404', 'password');
      const { NotFoundError } = await import('../errors/AppError.js');
      mockSaveAnnotatedImage.mockRejectedValue(new NotFoundError('Photo not found'));

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-webp'),
          filename: 'annotated.webp',
          contentType: 'image/webp',
        },
      ]);

      const response = await app.inject({
        method: 'PUT',
        url: '/api/photos/00000000-0000-0000-0000-000000000000/annotation',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(404);
    });

    it('returns 403 IMMUTABLE_ENTRY when photo is on a signed diary entry', async () => {
      const { cookie } = await createUserWithSession(
        'ann-signed@example.com',
        'AnnSigned',
        'password',
      );

      // Seed a diary entry with a non-empty signatures array in metadata.
      // photos.ts uses isDiaryEntrySigned() which queries diaryEntries directly (not diaryService).
      const signedEntryId = insertDiaryEntry({
        metadata: JSON.stringify({ signatures: [{ timestamp: '2026-05-18T10:00:00Z' }] }),
      });

      const photoWithDiaryEntity = makePhoto({
        entityType: 'diary_entry',
        entityId: signedEntryId,
      });
      mockGetPhoto.mockReturnValue(photoWithDiaryEntity);

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-webp-data'),
          filename: 'annotated.webp',
          contentType: 'image/webp',
        },
      ]);

      const response = await app.inject({
        method: 'PUT',
        url: '/api/photos/33333333-3333-3333-3333-333333333333/annotation',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(403);
      const errBody = JSON.parse(response.body) as ApiErrorResponse;
      expect(errBody.error.code).toBe('IMMUTABLE_ENTRY');
      expect(errBody.error.message).toBe('Signed diary entries cannot be modified');
    });

    it('returns 200 when photo is on an unsigned diary entry', async () => {
      const { cookie } = await createUserWithSession(
        'ann-unsigned@example.com',
        'AnnUnsigned',
        'password',
      );

      // Seed a diary entry with empty signatures — isDiaryEntrySigned() must return false.
      const unsignedEntryId = insertDiaryEntry({
        metadata: JSON.stringify({ signatures: [] }),
      });

      const photoWithDiaryEntity = makePhoto({
        entityType: 'diary_entry',
        entityId: unsignedEntryId,
      });
      mockGetPhoto.mockReturnValue(photoWithDiaryEntity);

      const annotatedPhoto = makePhoto({
        entityType: 'diary_entry',
        entityId: unsignedEntryId,
        annotatedAt: '2026-05-18T10:00:00.000Z',
      });
      mockSaveAnnotatedImage.mockResolvedValue(annotatedPhoto);

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-webp-data'),
          filename: 'annotated.webp',
          contentType: 'image/webp',
        },
      ]);

      const response = await app.inject({
        method: 'PUT',
        url: '/api/photos/33333333-3333-3333-3333-333333333333/annotation',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(200);
      const responseBody = JSON.parse(response.body) as { photo: Photo };
      expect(responseBody.photo.annotatedAt).toBe('2026-05-18T10:00:00.000Z');
    });

    it('returns 200 when photo is not on a diary entry', async () => {
      const { cookie } = await createUserWithSession(
        'ann-other@example.com',
        'AnnOther',
        'password',
      );
      const photoWithOtherEntity = makePhoto({
        entityType: 'work_item',
        entityId: 'work-item-789',
      });
      mockGetPhoto.mockReturnValue(photoWithOtherEntity);

      const annotatedPhoto = makePhoto({
        entityType: 'work_item',
        entityId: 'work-item-789',
        annotatedAt: '2026-05-18T10:00:00.000Z',
      });
      mockSaveAnnotatedImage.mockResolvedValue(annotatedPhoto);

      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-webp-data'),
          filename: 'annotated.webp',
          contentType: 'image/webp',
        },
      ]);

      const response = await app.inject({
        method: 'PUT',
        url: '/api/photos/33333333-3333-3333-3333-333333333333/annotation',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(200);
      const responseBody = JSON.parse(response.body) as { photo: Photo };
      expect(responseBody.photo.entityType).toBe('work_item');
    });
  });

  // ─── DELETE /api/photos/:id/annotation ────────────────────────────────────

  describe('DELETE /api/photos/:id/annotation', () => {
    it('returns 401 without authentication', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/33333333-3333-3333-3333-333333333333/annotation',
      });

      expect(response.statusCode).toBe(401);
    });

    it('returns 204 on success', async () => {
      const { cookie } = await createUserWithSession('del-ann@example.com', 'DelAnn', 'password');
      mockGetPhoto.mockReturnValue(
        makePhoto({
          id: '33333333-3333-3333-3333-333333333333',
          entityType: 'work_item',
          entityId: 'work-item-1',
        }),
      );
      mockClearAnnotation.mockResolvedValue(undefined);

      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/33333333-3333-3333-3333-333333333333/annotation',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(204);
    });

    it('calls clearAnnotation with correct id and storagePath', async () => {
      const { cookie } = await createUserWithSession('del-ann2@example.com', 'DelAnn2', 'password');
      mockGetPhoto.mockReturnValue(
        makePhoto({
          id: '44444444-4444-4444-4444-444444444444',
          entityType: 'work_item',
          entityId: 'work-item-2',
        }),
      );

      await app.inject({
        method: 'DELETE',
        url: '/api/photos/44444444-4444-4444-4444-444444444444/annotation',
        headers: { cookie },
      });

      expect(mockClearAnnotation).toHaveBeenCalledWith(
        expect.anything(), // db
        photoStoragePath,
        '44444444-4444-4444-4444-444444444444',
      );
    });

    it('returns 404 when service throws NotFoundError', async () => {
      const { cookie } = await createUserWithSession(
        'del-ann404@example.com',
        'DelAnn404',
        'password',
      );
      const { NotFoundError } = await import('../errors/AppError.js');
      mockClearAnnotation.mockRejectedValue(new NotFoundError('Photo not found'));

      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/00000000-0000-0000-0000-000000000000/annotation',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(404);
    });

    it('returns 403 IMMUTABLE_ENTRY when photo is on a signed diary entry', async () => {
      const { cookie } = await createUserWithSession(
        'del-ann-signed@example.com',
        'DelAnnSigned',
        'password',
      );

      // Seed a signed diary entry — photos.ts uses isDiaryEntrySigned() which reads the DB directly.
      const signedEntryId = insertDiaryEntry({
        metadata: JSON.stringify({ signatures: [{ timestamp: '2026-05-18T10:00:00Z' }] }),
      });

      const photoWithDiaryEntity = makePhoto({
        entityType: 'diary_entry',
        entityId: signedEntryId,
      });
      mockGetPhoto.mockReturnValue(photoWithDiaryEntity);

      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/33333333-3333-3333-3333-333333333333/annotation',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(403);
      const errBody = JSON.parse(response.body) as ApiErrorResponse;
      expect(errBody.error.code).toBe('IMMUTABLE_ENTRY');
      expect(errBody.error.message).toBe('Signed diary entries cannot be modified');
    });

    it('returns 204 when photo is on an unsigned diary entry', async () => {
      const { cookie } = await createUserWithSession(
        'del-ann-unsigned@example.com',
        'DelAnnUnsigned',
        'password',
      );

      // Seed an unsigned diary entry — isDiaryEntrySigned() must return false.
      const unsignedEntryId = insertDiaryEntry({
        metadata: JSON.stringify({ signatures: [] }),
      });

      const photoWithDiaryEntity = makePhoto({
        entityType: 'diary_entry',
        entityId: unsignedEntryId,
      });
      mockGetPhoto.mockReturnValue(photoWithDiaryEntity);

      mockClearAnnotation.mockResolvedValue(undefined);

      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/33333333-3333-3333-3333-333333333333/annotation',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(204);
    });

    it('returns 204 when photo is not on a diary entry', async () => {
      const { cookie } = await createUserWithSession(
        'del-ann-other@example.com',
        'DelAnnOther',
        'password',
      );
      const photoWithOtherEntity = makePhoto({
        entityType: 'work_item',
        entityId: 'work-item-999',
      });
      mockGetPhoto.mockReturnValue(photoWithOtherEntity);

      mockClearAnnotation.mockResolvedValue(undefined);

      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/33333333-3333-3333-3333-333333333333/annotation',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(204);
    });
  });

  // ─── Security: PUT annotation — MIME type and size validation ─────────────────
  //
  // Story #1478 (security Concern 2): Annotation endpoint must reject non-PNG MIME
  // types before reading the body, and return 413 (not 400) for oversized files.
  // Concern 3: Sharp validates the buffer; no file should be written on decode error.

  describe('PUT /api/photos/:id/annotation — security validations', () => {
    it('returns 400 when file MIME type is not image/webp (e.g. image/jpeg)', async () => {
      const { cookie } = await createUserWithSession('ann-mime@example.com', 'AnnMime', 'password');
      // Send a JPEG-typed body — even if the bytes look like WebP, the MIME must be rejected
      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('\x52\x49\x46\x46fake-webp-bytes'),
          filename: 'annotated.jpg',
          contentType: 'image/jpeg',
        },
      ]);

      // Use a valid UUID so param schema validation passes; mock photo so the new locked-entry
      // check passes before MIME validation.
      const validId = '00000000-0000-0000-0000-000000000001';
      mockGetPhoto.mockReturnValue(
        makePhoto({ id: validId, entityType: 'work_item', entityId: 'work-item-1' }),
      );
      const response = await app.inject({
        method: 'PUT',
        url: `/api/photos/${validId}/annotation`,
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(400);
      const errBody = JSON.parse(response.body) as ApiErrorResponse;
      expect(errBody.error.message).toMatch(/webp/i);
    });

    it('does not call saveAnnotatedImage when MIME type is rejected (no service invocation)', async () => {
      const { cookie } = await createUserWithSession(
        'ann-mime2@example.com',
        'AnnMime2',
        'password',
      );
      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-gif-data'),
          filename: 'annotated.gif',
          contentType: 'image/gif',
        },
      ]);

      const validId = '00000000-0000-0000-0000-000000000002';
      mockGetPhoto.mockReturnValue(
        makePhoto({ id: validId, entityType: 'work_item', entityId: 'work-item-1' }),
      );
      await app.inject({
        method: 'PUT',
        url: `/api/photos/${validId}/annotation`,
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });

      // Service must NOT be called when MIME type is invalid (not image/webp)
      expect(mockSaveAnnotatedImage).not.toHaveBeenCalled();
    });

    it('returns 413 when annotation WebP exceeds PHOTO_MAX_FILE_SIZE_MB', async () => {
      const { cookie: _cookie } = await createUserWithSession(
        'ann-sz@example.com',
        'AnnSz',
        'password',
      );
      process.env.PHOTO_MAX_FILE_SIZE_MB = '1';
      await app.close();
      app = await buildApp();

      const oversizedBuffer = Buffer.alloc(1024 * 1024 + 1, 0xff);
      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: oversizedBuffer,
          filename: 'annotated.webp',
          contentType: 'image/webp',
        },
      ]);

      const { cookie: cookie2 } = await createUserWithSession(
        'ann-sz2@example.com',
        'AnnSz2',
        'password',
      );
      const validId = '00000000-0000-0000-0000-000000000003';
      mockGetPhoto.mockReturnValue(
        makePhoto({ id: validId, entityType: 'work_item', entityId: 'work-item-1' }),
      );
      const response = await app.inject({
        method: 'PUT',
        url: `/api/photos/${validId}/annotation`,
        headers: { cookie: cookie2, 'content-type': contentType },
        payload: body,
      });

      expect(response.statusCode).toBe(413);
    });
  });

  // ─── Security: UUID param validation ──────────────────────────────────────────
  //
  // Story #1478 (security Concern 1): getPhotoSchema.params now enforces a strict
  // UUID pattern. Authenticated requests with non-UUID :id values must return 400.
  // Auth preValidation hook fires before schema validation in Fastify's lifecycle,
  // so unauthenticated requests still return 401 (as tested elsewhere).

  describe('UUID param validation — GET/PATCH/DELETE with malformed :id', () => {
    it('GET /api/photos/:id returns 400 for malformed UUID (not matching pattern)', async () => {
      const { cookie } = await createUserWithSession('uuid-get@example.com', 'UuidGet', 'password');

      const response = await app.inject({
        method: 'GET',
        url: '/api/photos/not-a-valid-uuid',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body) as ApiErrorResponse;
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('PATCH /api/photos/:id returns 400 for malformed UUID', async () => {
      const { cookie } = await createUserWithSession(
        'uuid-patch@example.com',
        'UuidPatch',
        'password',
      );

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/photos/123-bad-id',
        headers: { cookie, 'content-type': 'application/json' },
        payload: JSON.stringify({ caption: 'test' }),
      });

      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body) as ApiErrorResponse;
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('DELETE /api/photos/:id returns 400 for malformed UUID', async () => {
      const { cookie } = await createUserWithSession(
        'uuid-delete@example.com',
        'UuidDelete',
        'password',
      );

      const response = await app.inject({
        method: 'DELETE',
        url: '/api/photos/short',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body) as ApiErrorResponse;
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('PUT /api/photos/:id/annotation returns 400 for malformed UUID', async () => {
      const { cookie } = await createUserWithSession('uuid-put@example.com', 'UuidPut', 'password');
      const { body: reqBody, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-webp'),
          filename: 'annotated.webp',
          contentType: 'image/webp',
        },
      ]);

      const response = await app.inject({
        method: 'PUT',
        url: '/api/photos/bad-id/annotation',
        headers: { cookie, 'content-type': contentType },
        payload: reqBody,
      });

      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body) as ApiErrorResponse;
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  // ─── GET /api/photos/:id/file?variant=original ─────────────────────────────

  describe('GET /api/photos/:id/file — variant param', () => {
    it('calls getPhotoFilePath with preferAnnotated=true when no variant param', async () => {
      const { cookie } = await createUserWithSession(
        'file-no-variant@example.com',
        'NoVariant',
        'password',
      );
      const photo = makePhoto({ id: PHOTO_UUID_5 });
      mockGetPhoto.mockReturnValue(photo);
      // Create a real file to serve
      const photoDir = join(photoStoragePath, PHOTO_UUID_5);
      mkdirSync(photoDir, { recursive: true });
      const filePath = join(photoDir, 'annotated.png');
      writeFileSync(filePath, Buffer.from('annotated-image-data'));
      mockGetPhotoFilePath.mockResolvedValue(filePath);

      const response = await app.inject({
        method: 'GET',
        url: `/api/photos/${PHOTO_UUID_5}/file`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      expect(mockGetPhotoFilePath).toHaveBeenCalledWith(
        photoStoragePath,
        PHOTO_UUID_5,
        'original',
        true, // preferAnnotated=true when no variant specified
      );
    });

    it('calls getPhotoFilePath with preferAnnotated=false when ?variant=original', async () => {
      const { cookie } = await createUserWithSession(
        'file-orig@example.com',
        'FileOrig',
        'password',
      );
      const photo = makePhoto({ id: PHOTO_UUID_6 });
      mockGetPhoto.mockReturnValue(photo);
      const photoDir = join(photoStoragePath, PHOTO_UUID_6);
      mkdirSync(photoDir, { recursive: true });
      const filePath = join(photoDir, 'original.jpg');
      writeFileSync(filePath, Buffer.from('original-image-data'));
      mockGetPhotoFilePath.mockResolvedValue(filePath);

      const response = await app.inject({
        method: 'GET',
        url: `/api/photos/${PHOTO_UUID_6}/file?variant=original`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      expect(mockGetPhotoFilePath).toHaveBeenCalledWith(
        photoStoragePath,
        PHOTO_UUID_6,
        'original',
        false, // preferAnnotated=false when variant=original
      );
    });

    it('returns Content-Type image/webp when serving annotated.webp', async () => {
      const { cookie } = await createUserWithSession('file-ct@example.com', 'FileCt', 'password');
      const photo = makePhoto({ id: PHOTO_UUID_7, mimeType: 'image/jpeg' });
      mockGetPhoto.mockReturnValue(photo);
      const photoDir = join(photoStoragePath, PHOTO_UUID_7);
      mkdirSync(photoDir, { recursive: true });
      const filePath = join(photoDir, 'annotated.webp');
      writeFileSync(filePath, Buffer.from('annotated-webp-data'));
      mockGetPhotoFilePath.mockResolvedValue(filePath);

      const response = await app.inject({
        method: 'GET',
        url: `/api/photos/${PHOTO_UUID_7}/file`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      // Even though photo.mimeType is image/jpeg, annotated.webp gets image/webp
      expect(response.headers['content-type']).toMatch(/image\/webp/);
    });
  });

  // ─── Signature lock on photo mutations (#2124, D1) ─────────────────────────

  describe('signature lock on diary photo mutations', () => {
    const PHOTO_ID = '33333333-3333-3333-3333-333333333333';
    const signedMeta = JSON.stringify({
      signatures: [{ signerName: 'A', signerType: 'self', signatureDataUrl: 'data:x' }],
    });

    async function login(email: string): Promise<string> {
      const { cookie } = await createUserWithSession(email, 'Lock User', 'password');
      return cookie;
    }

    function uploadBody(entityId: string) {
      return buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-jpeg-data'),
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityType', value: 'diary_entry' },
        { name: 'entityId', value: entityId },
      ]);
    }

    async function upload(cookie: string, entityId: string) {
      const { body, contentType } = uploadBody(entityId);
      return app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });
    }

    function expectImmutable(response: { statusCode: number; body: string }) {
      expect(response.statusCode).toBe(403);
      const err = JSON.parse(response.body) as ApiErrorResponse;
      expect(err.error.code).toBe('IMMUTABLE_ENTRY');
      expect(err.error.message).toBe('Signed diary entries cannot be modified');
    }

    describe('POST /api/photos', () => {
      it('returns 403 IMMUTABLE_ENTRY for a signed saved entry and never calls uploadPhoto', async () => {
        const cookie = await login('lock-up-saved@example.com');
        const id = insertDiaryEntry({ status: 'saved', metadata: signedMeta });
        const response = await upload(cookie, id);
        expectImmutable(response);
        expect(mockUploadPhoto).not.toHaveBeenCalled();
      });

      it('returns 201 for a signed draft', async () => {
        const cookie = await login('lock-up-draft@example.com');
        const id = insertDiaryEntry({ status: 'draft', metadata: signedMeta });
        const response = await upload(cookie, id);
        expect(response.statusCode).toBe(201);
        expect(mockUploadPhoto).toHaveBeenCalledTimes(1);
      });

      it('returns 201 for an unsigned saved entry', async () => {
        const cookie = await login('lock-up-unsigned@example.com');
        const id = insertDiaryEntry({ status: 'saved', metadata: null });
        const response = await upload(cookie, id);
        expect(response.statusCode).toBe(201);
      });

      it('returns 201 for a saved entry whose metadata is unparseable (lock fails open)', async () => {
        const cookie = await login('lock-up-badjson@example.com');
        const id = insertDiaryEntry({ status: 'saved', metadata: '{not json' });
        const response = await upload(cookie, id);
        expect(response.statusCode).toBe(201);
      });

      it('returns 404 NOT_FOUND for a diary entry that does not exist and writes nothing (#2220)', async () => {
        const cookie = await login('target-missing@example.com');
        const response = await upload(cookie, '44444444-4444-4444-4444-444444444444');
        expect(response.statusCode).toBe(404);
        expect(JSON.parse(response.body).error.code).toBe('NOT_FOUND');
        expect(mockUploadPhoto).not.toHaveBeenCalled();
      });

      it('returns 403 IMMUTABLE_ENTRY for an automatic entry and writes nothing (#2220)', async () => {
        const cookie = await login('target-auto@example.com');
        const id = insertDiaryEntry({
          isAutomatic: true,
          entryType: 'work_item_status',
          createdBy: null,
          status: 'saved',
        });
        const response = await upload(cookie, id);
        expect(response.statusCode).toBe(403);
        const err = JSON.parse(response.body) as ApiErrorResponse;
        expect(err.error.code).toBe('IMMUTABLE_ENTRY');
        expect(err.error.message).toBe('Automatic diary entries cannot be modified');
        expect(mockUploadPhoto).not.toHaveBeenCalled();
      });

      it('reports the automatic reason when an automatic entry also carries signatures (#2220)', async () => {
        const cookie = await login('target-auto-signed@example.com');
        const id = insertDiaryEntry({
          isAutomatic: true,
          entryType: 'work_item_status',
          createdBy: null,
          status: 'saved',
          metadata: signedMeta,
        });
        const response = await upload(cookie, id);
        expect(response.statusCode).toBe(403);
        expect((JSON.parse(response.body) as ApiErrorResponse).error.message).toBe(
          'Automatic diary entries cannot be modified',
        );
        expect(mockUploadPhoto).not.toHaveBeenCalled();
      });

      it('returns 201 for a manual draft entry (#2220)', async () => {
        const cookie = await login('target-manual-draft@example.com');
        const id = insertDiaryEntry({ status: 'draft' });
        const response = await upload(cookie, id);
        expect(response.statusCode).toBe(201);
        expect(mockUploadPhoto).toHaveBeenCalledTimes(1);
      });

      it('does not check existence for non-diary entity types (#2220)', async () => {
        const cookie = await login('target-nondiary@example.com');
        const { body, contentType } = buildMultipartBody([
          {
            name: 'file',
            value: Buffer.from('fake-jpeg-data'),
            filename: 'photo.jpg',
            contentType: 'image/jpeg',
          },
          { name: 'entityType', value: 'test' },
          { name: 'entityId', value: '55555555-5555-5555-5555-555555555555' },
        ]);
        const response = await app.inject({
          method: 'POST',
          url: '/api/photos',
          headers: { cookie, 'content-type': contentType },
          payload: body,
        });
        expect(response.statusCode).toBe(201);
      });

      it('validates entityId length before the target check (#2220)', async () => {
        const cookie = await login('target-order@example.com');
        const response = await upload(cookie, 'x'.repeat(37));
        expect(response.statusCode).toBe(400);
        expect((JSON.parse(response.body) as ApiErrorResponse).error.message).toBe(
          'Invalid entityType or entityId',
        );
        expect(mockUploadPhoto).not.toHaveBeenCalled();
      });

      it('does not apply the lock to non-diary entity types', async () => {
        const cookie = await login('lock-up-nondiary@example.com');
        // Same id as a signed saved diary entry, but entityType is work_item
        const id = insertDiaryEntry({ status: 'saved', metadata: signedMeta });
        const { body, contentType } = buildMultipartBody([
          {
            name: 'file',
            value: Buffer.from('fake-jpeg-data'),
            filename: 'photo.jpg',
            contentType: 'image/jpeg',
          },
          { name: 'entityType', value: 'work_item' },
          { name: 'entityId', value: id },
        ]);
        const response = await app.inject({
          method: 'POST',
          url: '/api/photos',
          headers: { cookie, 'content-type': contentType },
          payload: body,
        });
        expect(response.statusCode).toBe(201);
      });
    });

    describe('DELETE /api/photos/:id', () => {
      it('returns 403 IMMUTABLE_ENTRY for a signed saved entry and never trashes the photo', async () => {
        const cookie = await login('lock-del-saved@example.com');
        const id = insertDiaryEntry({ status: 'saved', metadata: signedMeta });
        mockGetPhoto.mockReturnValue(makePhoto({ entityType: 'diary_entry', entityId: id }));
        const response = await app.inject({
          method: 'DELETE',
          url: `/api/photos/${PHOTO_ID}`,
          headers: { cookie },
        });
        expectImmutable(response);
        expect(mockTrashPhoto).not.toHaveBeenCalled();
        expect(mockDeletePhoto).not.toHaveBeenCalled();
        expect(undoStore.snapshots.size).toBe(0);
      });

      it('returns 200 with an undo token for a signed draft', async () => {
        const cookie = await login('lock-del-draft@example.com');
        const id = insertDiaryEntry({ status: 'draft', metadata: signedMeta });
        mockGetPhoto.mockReturnValue(makePhoto({ entityType: 'diary_entry', entityId: id }));
        const response = await app.inject({
          method: 'DELETE',
          url: `/api/photos/${PHOTO_ID}`,
          headers: { cookie },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json<DeletePhotoResponse>().undo.token).toMatch(/^u_[0-9a-f]{32}$/);
        expect(mockTrashPhoto).toHaveBeenCalledTimes(1);
      });
    });

    describe('PATCH /api/photos/:id', () => {
      it('returns 403 IMMUTABLE_ENTRY for a signed saved entry and never calls updatePhoto', async () => {
        const cookie = await login('lock-patch-saved@example.com');
        const id = insertDiaryEntry({ status: 'saved', metadata: signedMeta });
        mockGetPhoto.mockReturnValue(makePhoto({ entityType: 'diary_entry', entityId: id }));
        const response = await app.inject({
          method: 'PATCH',
          url: `/api/photos/${PHOTO_ID}`,
          headers: { cookie, 'content-type': 'application/json' },
          payload: { caption: 'new caption' },
        });
        expectImmutable(response);
        expect(mockUpdatePhoto).not.toHaveBeenCalled();
      });

      it('returns 200 with the new caption for a signed draft', async () => {
        const cookie = await login('lock-patch-draft@example.com');
        const id = insertDiaryEntry({ status: 'draft', metadata: signedMeta });
        const existing = makePhoto({ entityType: 'diary_entry', entityId: id });
        mockGetPhoto.mockReturnValue(existing);
        mockUpdatePhoto.mockReturnValue({ ...existing, caption: 'new caption' });
        const response = await app.inject({
          method: 'PATCH',
          url: `/api/photos/${PHOTO_ID}`,
          headers: { cookie, 'content-type': 'application/json' },
          payload: { caption: 'new caption' },
        });
        expect(response.statusCode).toBe(200);
        expect((JSON.parse(response.body) as { photo: Photo }).photo.caption).toBe('new caption');
      });

      it('returns 404 for an unknown id without calling updatePhoto', async () => {
        const cookie = await login('lock-patch-404@example.com');
        mockGetPhoto.mockReturnValue(null);
        const response = await app.inject({
          method: 'PATCH',
          url: '/api/photos/00000000-0000-0000-0000-000000000000',
          headers: { cookie, 'content-type': 'application/json' },
          payload: { caption: 'x' },
        });
        expect(response.statusCode).toBe(404);
        expect(mockUpdatePhoto).not.toHaveBeenCalled();
      });

      it('returns 404 when updatePhoto returns null after the lookup succeeded', async () => {
        const cookie = await login('lock-patch-race@example.com');
        mockGetPhoto.mockReturnValue(makePhoto({ entityType: 'work_item' }));
        mockUpdatePhoto.mockReturnValue(null);
        const response = await app.inject({
          method: 'PATCH',
          url: `/api/photos/${PHOTO_ID}`,
          headers: { cookie, 'content-type': 'application/json' },
          payload: { caption: 'x' },
        });
        expect(response.statusCode).toBe(404);
      });
    });

    describe('PATCH /api/photos/reorder', () => {
      const reorder = (cookie: string, entityType: string, entityId: string) =>
        app.inject({
          method: 'PATCH',
          url: '/api/photos/reorder',
          headers: { cookie, 'content-type': 'application/json' },
          payload: { entityType, entityId, photoIds: ['p1', 'p2'] },
        });

      it('returns 403 IMMUTABLE_ENTRY for a signed saved entry and never calls reorderPhotos', async () => {
        const cookie = await login('lock-reorder-saved@example.com');
        const id = insertDiaryEntry({ status: 'saved', metadata: signedMeta });
        const response = await reorder(cookie, 'diary_entry', id);
        expectImmutable(response);
        expect(mockReorderPhotos).not.toHaveBeenCalled();
      });

      it('returns 204 for a signed draft', async () => {
        const cookie = await login('lock-reorder-draft@example.com');
        const id = insertDiaryEntry({ status: 'draft', metadata: signedMeta });
        const response = await reorder(cookie, 'diary_entry', id);
        expect(response.statusCode).toBe(204);
        expect(mockReorderPhotos).toHaveBeenCalledTimes(1);
      });

      it('returns 204 for a non-diary entityType even if the id matches a locked entry', async () => {
        const cookie = await login('lock-reorder-other@example.com');
        const id = insertDiaryEntry({ status: 'saved', metadata: signedMeta });
        const response = await reorder(cookie, 'work_item', id);
        expect(response.statusCode).toBe(204);
      });
    });

    describe('annotation PUT/DELETE on a signed draft', () => {
      it('PUT returns 200 (previously blocked by the status-blind guard)', async () => {
        const cookie = await login('lock-ann-put-draft@example.com');
        const id = insertDiaryEntry({ status: 'draft', metadata: signedMeta });
        mockGetPhoto.mockReturnValue(makePhoto({ entityType: 'diary_entry', entityId: id }));
        const { body, contentType } = buildMultipartBody([
          {
            name: 'file',
            value: Buffer.from('fake-webp-data'),
            filename: 'annotated.webp',
            contentType: 'image/webp',
          },
        ]);
        const response = await app.inject({
          method: 'PUT',
          url: `/api/photos/${PHOTO_ID}/annotation`,
          headers: { cookie, 'content-type': contentType },
          payload: body,
        });
        expect(response.statusCode).toBe(200);
      });

      it('DELETE returns 204', async () => {
        const cookie = await login('lock-ann-del-draft@example.com');
        const id = insertDiaryEntry({ status: 'draft', metadata: signedMeta });
        mockGetPhoto.mockReturnValue(makePhoto({ entityType: 'diary_entry', entityId: id }));
        const response = await app.inject({
          method: 'DELETE',
          url: `/api/photos/${PHOTO_ID}/annotation`,
          headers: { cookie },
        });
        expect(response.statusCode).toBe(204);
      });
    });
  });

  // ─── Defensive guards and optional form fields ─────────────────────────────

  describe('POST /api/photos — entityType/entityId length limits', () => {
    async function postWith(entityType: string, entityId: string) {
      const { cookie } = await createUserWithSession(
        `len-${entityType.length}-${entityId.length}@example.com`,
        'Len',
        'password',
      );
      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-jpeg'),
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityType', value: entityType },
        { name: 'entityId', value: entityId },
      ]);
      return app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });
    }

    it('returns 400 "Invalid entityType or entityId" for an entityType over 50 chars', async () => {
      const response = await postWith('x'.repeat(51), 'entity-1');
      expect(response.statusCode).toBe(400);
      const err = response.json<{ error: { code: string; message: string } }>().error;
      expect(err.code).toBe('VALIDATION_ERROR');
      expect(err.message).toBe('Invalid entityType or entityId');
      expect(mockUploadPhoto).not.toHaveBeenCalled();
    });

    it('returns 400 "Invalid entityType or entityId" for an entityId over 36 chars', async () => {
      const response = await postWith('test', 'x'.repeat(37));
      expect(response.statusCode).toBe(400);
      expect(response.json<{ error: { message: string } }>().error.message).toBe(
        'Invalid entityType or entityId',
      );
      expect(mockUploadPhoto).not.toHaveBeenCalled();
    });

    it('accepts boundary lengths (entityType 50, entityId 36)', async () => {
      const response = await postWith('x'.repeat(50), 'y'.repeat(36));
      expect(response.statusCode).toBe(201);
      expect(mockUploadPhoto).toHaveBeenCalledTimes(1);
    });
  });

  describe('POST /api/photos — areaId form field', () => {
    it('passes areaId to the service when provided', async () => {
      const { cookie } = await createUserWithSession('area-up@example.com', 'AreaUp', 'password');
      const { body, contentType } = buildMultipartBody([
        {
          name: 'file',
          value: Buffer.from('fake-jpeg'),
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        },
        { name: 'entityType', value: 'test' },
        { name: 'entityId', value: 'entity-1' },
        { name: 'areaId', value: 'area-42' },
      ]);
      const response = await app.inject({
        method: 'POST',
        url: '/api/photos',
        headers: { cookie, 'content-type': contentType },
        payload: body,
      });
      expect(response.statusCode).toBe(201);
      const args = mockUploadPhoto.mock.calls[0]!;
      expect(args[10]).toBeUndefined(); // orientationId
      expect(args[9]).toBe('area-42'); // areaId
    });
  });

  describe('request.user guard (defence in depth behind the auth plugin)', () => {
    // The app-level auth plugin rejects unauthenticated requests first, so these guards are
    // only reachable when the routes are mounted without it. Each handler must still refuse.
    const ID = '33333333-3333-3333-3333-333333333333';
    const cases: Array<[string, string, string, unknown?]> = [
      ['POST', '/', 'upload'],
      ['GET', '/?entityType=test&entityId=e1', 'list'],
      ['GET', `/${ID}`, 'get'],
      ['GET', `/${ID}/file`, 'file'],
      ['GET', `/${ID}/thumbnail`, 'thumbnail'],
      ['PATCH', `/${ID}`, 'update', { caption: 'x' }],
      ['PATCH', '/reorder', 'reorder', { entityType: 'test', entityId: 'e1', photoIds: ['a'] }],
      ['PUT', `/${ID}/annotation`, 'annotate'],
      ['DELETE', `/${ID}/annotation`, 'clear annotation'],
      ['DELETE', `/${ID}`, 'delete'],
    ];

    // A single object argument keeps jest from mistaking a 4th parameter for a `done` callback.
    it.each(cases.map(([method, url, label, payload]) => ({ method, url, label, payload })))(
      '$method $url ($label) returns 401 and never touches photoService',
      async ({ method, url, payload }) => {
        const bare = Fastify();
        const photoRoutes = (await import('./photos.js')).default;
        await bare.register(photoRoutes, { prefix: '/api/photos' });
        await bare.ready();
        try {
          const response = await bare.inject({
            method: method as 'GET',
            url: `/api/photos${url === '/' ? '' : url}`,
            payload: payload as object | undefined,
          });
          expect(response.statusCode).toBe(401);
          expect(mockUploadPhoto).not.toHaveBeenCalled();
          expect(mockGetPhoto).not.toHaveBeenCalled();
          expect(mockUpdatePhoto).not.toHaveBeenCalled();
          expect(mockDeletePhoto).not.toHaveBeenCalled();
          expect(mockTrashPhoto).not.toHaveBeenCalled();
          expect(mockReorderPhotos).not.toHaveBeenCalled();
          expect(mockGetPhotosForEntity).not.toHaveBeenCalled();
        } finally {
          await bare.close();
        }
      },
    );
  });
});

// ─── Photo ids are lowercase UUIDs (#2405): an id names a directory on disk ───────────────
// A pure id check does not need a fresh app and database per case: one is shared by all.

describe('Photo Routes: ids that are not lowercase UUIDs (one app for all cases)', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;
  let cookie: string;

  beforeAll(async () => {
    originalEnv = { ...process.env };
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-photo-ids-test-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';
    process.env.PHOTO_STORAGE_PATH = join(tempDir, 'photos');
    app = await buildApp();
    const user = await userService.createLocalUser(
      app.db,
      'uuid@example.com',
      'Uuid',
      'password',
      'member',
    );
    cookie = `cornerstone_session=${sessionService.createSession(app.db, user.id, 3600)}`;
  });

  afterAll(async () => {
    await app.close();
    process.env = originalEnv;
    rmSync(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetPhoto.mockReturnValue(null);
    mockGetPhotoFilePath.mockResolvedValue(null);
  });

  const suffixes = ['', '/file', '/thumbnail'];
  const bad: Array<[string, string]> = [
    ['a word', 'photo-id-123'],
    ['an upper-case UUID', PHOTO_UUID_1.toUpperCase()],
    ['a UUID with trailing text', `${PHOTO_UUID_1}x`],
    ['a UUID with a leading space', `%20${PHOTO_UUID_1}`],
    ['an encoded traversal', '..%2F..%2Fetc%2Fpasswd'],
    ['an encoded traversal with a UUID tail', `..%2F${PHOTO_UUID_1}`],
    ['a UUID with the wrong separators', PHOTO_UUID_1.replace(/-/g, '_')],
    ['a 36-character id of dots', '.'.repeat(36)],
  ];

  it.each(
    suffixes.flatMap((suffix) => bad.map(([label, id]) => [suffix || '/:id', label, id, suffix])),
  )(
    'GET %s answers 400 for %s and never reaches the service',
    async (_route, _label, id, suffix) => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/photos/${id}${suffix}`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_ERROR');
      expect(mockGetPhoto).not.toHaveBeenCalled();
      expect(mockGetPhotoFilePath).not.toHaveBeenCalled();
    },
  );

  it.each(suffixes)('GET /api/photos/:id%s still serves a lowercase UUID', async (suffix) => {
    mockGetPhoto.mockReturnValue(null);

    const response = await app.inject({
      method: 'GET',
      url: `/api/photos/${PHOTO_UUID_1}${suffix}`,
      headers: { cookie },
    });

    // Past the schema: the service answered "no such photo"
    expect(response.statusCode).toBe(404);
    expect(mockGetPhoto).toHaveBeenCalled();
  });
});
