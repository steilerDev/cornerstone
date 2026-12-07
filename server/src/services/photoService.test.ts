/**
 * Unit tests for photoService.ts
 *
 * EPIC-13 & EPIC-16: Photo Upload Infrastructure
 *
 * Tests all exported service functions:
 *   - uploadPhoto
 *   - getPhoto
 *   - getPhotosForEntity
 *   - updatePhoto
 *   - reorderPhotos
 *   - deletePhoto
 *   - deletePhotosForEntity
 *   - getPhotoFilePath
 *
 * Strategy:
 *   - `sharp` is mocked via jest.unstable_mockModule (native binary unavailable in test env)
 *   - File system I/O uses real temp directories
 *   - DB uses in-memory SQLite via Drizzle ORM
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { runMigrations } from '../db/migrate.js';
import * as schema from '../db/schema.js';
import { ConflictError, NotFoundError, ValidationError } from '../errors/AppError.js';
import type * as PhotoServiceModule from './photoService.js';

// ─── Mock sharp BEFORE any module import that uses it ─────────────────────────

// Default mock buffers
const FAKE_PROCESSED_BUFFER = Buffer.from('processed-image-data');
const FAKE_THUMBNAIL_BUFFER = Buffer.from('thumbnail-image-data');

// Type helper — allows us to call mock methods without fighting TypeScript's inference
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyMock = jest.MockedFunction<(...args: any[]) => any>;

// Build a chainable mock sharp instance
const mockSharpInstance = {
  rotate: jest.fn() as AnyMock,
  metadata: jest.fn() as AnyMock,
  jpeg: jest.fn() as AnyMock,
  png: jest.fn() as AnyMock,
  webp: jest.fn() as AnyMock,
  resize: jest.fn() as AnyMock,
  toBuffer: jest.fn() as AnyMock,
};

// Chain methods return `this` so calls can be chained: sharp(buf).rotate().jpeg().toBuffer()
mockSharpInstance.rotate.mockReturnValue(mockSharpInstance);
mockSharpInstance.jpeg.mockReturnValue(mockSharpInstance);
mockSharpInstance.png.mockReturnValue(mockSharpInstance);
mockSharpInstance.webp.mockReturnValue(mockSharpInstance);
mockSharpInstance.resize.mockReturnValue(mockSharpInstance);

mockSharpInstance.metadata.mockResolvedValue({ width: 100, height: 100 });
mockSharpInstance.toBuffer.mockResolvedValue(FAKE_PROCESSED_BUFFER);

// The sharp module default export is a function that returns the instance
const mockSharpFn = jest.fn() as AnyMock;
mockSharpFn.mockReturnValue(mockSharpInstance);

jest.unstable_mockModule('sharp', () => ({
  default: mockSharpFn,
}));

// ─── Dynamic imports (must come AFTER jest.unstable_mockModule) ─────────────

let photoService: typeof PhotoServiceModule;

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Creates a fresh in-memory SQLite database with all migrations applied.
 */
function createTestDb() {
  const sqliteDb = new Database(':memory:');
  sqliteDb.pragma('journal_mode = WAL');
  sqliteDb.pragma('foreign_keys = ON');
  runMigrations(sqliteDb);
  return { sqlite: sqliteDb, db: drizzle(sqliteDb, { schema }) };
}

/**
 * Insert a test user directly into the DB. Returns the user ID.
 */
function createTestUser(
  db: BetterSQLite3Database<typeof schema>,
  email: string,
  displayName: string,
): string {
  const now = new Date().toISOString();
  const userId = `user-${Date.now()}-${Math.random().toString(36).substring(7)}`;
  db.insert(schema.users)
    .values({
      id: userId,
      email,
      displayName,
      role: 'member',
      authProvider: 'local',
      passwordHash: '$scrypt$n=16384,r=8,p=1$c29tZXNhbHQ=$c29tZWhhc2g=',
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return userId;
}

// ─── Test suite ───────────────────────────────────────────────────────────────

// Only Date is faked: timers, microtasks and nextTick stay real so async hooks (app.close) still run.
const DO_NOT_FAKE_TIMERS: Array<
  | 'setTimeout'
  | 'clearTimeout'
  | 'setInterval'
  | 'clearInterval'
  | 'setImmediate'
  | 'clearImmediate'
  | 'nextTick'
  | 'queueMicrotask'
  | 'performance'
  | 'hrtime'
> = [
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
  'nextTick',
  'queueMicrotask',
  'performance',
  'hrtime',
];

afterEach(() => {
  jest.useRealTimers();
});

describe('photoService', () => {
  let sqlite: Database.Database;
  let db: BetterSQLite3Database<typeof schema>;
  let tempStoragePath: string;
  let userId: string;

  beforeEach(async () => {
    // Set up in-memory database
    ({ sqlite, db } = createTestDb());

    // Create temp directory for photo storage
    tempStoragePath = mkdtempSync(join(tmpdir(), 'cornerstone-photo-test-'));

    // Create test user
    userId = createTestUser(db, 'user@example.com', 'Test User');

    // Import module AFTER mock is configured
    if (!photoService) {
      photoService = await import('./photoService.js');
    }

    // Reset all mocks to clean state
    jest.clearAllMocks();

    // Re-setup default mock behavior after clearAllMocks
    mockSharpInstance.rotate.mockReturnValue(mockSharpInstance);
    mockSharpInstance.jpeg.mockReturnValue(mockSharpInstance);
    mockSharpInstance.png.mockReturnValue(mockSharpInstance);
    mockSharpInstance.webp.mockReturnValue(mockSharpInstance);
    mockSharpInstance.resize.mockReturnValue(mockSharpInstance);
    mockSharpFn.mockReturnValue(mockSharpInstance);
    mockSharpInstance.metadata.mockResolvedValue({ width: 800, height: 600 });
    // Use mockResolvedValue (persistent) so any number of uploads work per test
    // Tests that need different behavior should override with mockResolvedValueOnce
    mockSharpInstance.toBuffer.mockResolvedValue(FAKE_PROCESSED_BUFFER);
  });

  afterEach(() => {
    if (sqlite && sqlite.open) {
      sqlite.close();
    }
    try {
      rmSync(tempStoragePath, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  // ─── uploadPhoto ──────────────────────────────────────────────────────────

  describe('uploadPhoto()', () => {
    it('uploads a JPEG photo and returns a Photo object', async () => {
      const fileBuffer = Buffer.from('fake-jpeg-data');
      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        fileBuffer,
        'test-photo.jpg',
        'image/jpeg',
        'test',
        'entity-id-123',
        userId,
      );

      expect(photo.id).toBeDefined();
      expect(photo.entityType).toBe('test');
      expect(photo.entityId).toBe('entity-id-123');
      expect(photo.originalFilename).toBe('test-photo.jpg');
      expect(photo.mimeType).toBe('image/jpeg');
      expect(photo.caption).toBeNull();
      expect(photo.sortOrder).toBe(0);
      expect(photo.fileUrl).toBe(`/api/photos/${photo.id}/file`);
      expect(photo.thumbnailUrl).toMatch(new RegExp(`^/api/photos/${photo.id}/thumbnail\\?v=`));
      expect(photo.createdBy).toEqual({ id: userId, displayName: 'Test User' });
      expect(photo.createdAt).toBeDefined();
      expect(photo.updatedAt).toBeDefined();
    });

    it('stores width and height from sharp metadata', async () => {
      mockSharpInstance.metadata.mockResolvedValue({ width: 1920, height: 1080 });

      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('fake-jpeg'),
        'wide.jpg',
        'image/jpeg',
        'test',
        'entity-456',
        userId,
      );

      expect(photo.width).toBe(1920);
      expect(photo.height).toBe(1080);
    });

    it('stores null width/height when metadata lacks dimensions', async () => {
      mockSharpInstance.metadata.mockResolvedValue({});

      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('fake-jpeg'),
        'no-dims.jpg',
        'image/jpeg',
        'test',
        'entity-789',
        userId,
      );

      expect(photo.width).toBeNull();
      expect(photo.height).toBeNull();
    });

    it('uploads a PNG photo with correct extension', async () => {
      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('fake-png'),
        'image.png',
        'image/png',
        'test',
        'entity-png',
        userId,
      );

      expect(photo.mimeType).toBe('image/png');
      // PNG uses .png extension
      const rows = db.select().from(schema.photos).all();
      expect(rows[0]!.filename).toBe('original.png');
    });

    it('uploads a WebP photo with correct extension', async () => {
      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('fake-webp'),
        'image.webp',
        'image/webp',
        'test',
        'entity-webp',
        userId,
      );

      expect(photo.mimeType).toBe('image/webp');
      const rows = db.select().from(schema.photos).all();
      expect(rows[0]!.filename).toBe('original.webp');
    });

    it('converts HEIC to JPEG (uses .jpg extension)', async () => {
      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('fake-heic'),
        'photo.heic',
        'image/heic',
        'test',
        'entity-heic',
        userId,
      );

      expect(photo.mimeType).toBe('image/heic');
      // HEIC converts to JPEG on disk
      const rows = db.select().from(schema.photos).all();
      expect(rows[0]!.filename).toBe('original.jpg');
    });

    it('converts HEIF to JPEG (uses .jpg extension)', async () => {
      await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('fake-heif'),
        'photo.heif',
        'image/heif',
        'test',
        'entity-heif',
        userId,
      );

      const rows = db.select().from(schema.photos).all();
      expect(rows[0]!.filename).toBe('original.jpg');
    });

    it('accepts an optional caption', async () => {
      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('fake-jpeg'),
        'captioned.jpg',
        'image/jpeg',
        'test',
        'entity-caption',
        userId,
        'A beautiful photo',
      );

      expect(photo.caption).toBe('A beautiful photo');
    });

    it('sets createdBy to null when the user was deleted after photo was uploaded', async () => {
      // Upload photo with real user
      const tempUserId = createTestUser(db, 'temp@example.com', 'Temp User');
      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('fake-jpeg'),
        'test.jpg',
        'image/jpeg',
        'test',
        'entity-nouser',
        tempUserId,
      );

      // Delete the user — cascade sets createdBy to NULL (onDelete: 'set null')
      db.delete(schema.users).where(eq(schema.users.id, tempUserId)).run();

      // Retrieve photo — createdBy should now be null
      const retrieved = photoService.getPhoto(db, photo.id);
      expect(retrieved!.createdBy).toBeNull();
    });

    it('creates photo directory with original and thumbnail files on disk', async () => {
      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('fake-jpeg'),
        'test.jpg',
        'image/jpeg',
        'test',
        'entity-disk',
        userId,
      );

      const photoDir = join(tempStoragePath, photo.id);
      expect(existsSync(photoDir)).toBe(true);
      expect(existsSync(join(photoDir, 'original.jpg'))).toBe(true);
      expect(existsSync(join(photoDir, 'thumbnail.webp'))).toBe(true);
    });

    it('stores file size from processed buffer length', async () => {
      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('fake-jpeg'),
        'size.jpg',
        'image/jpeg',
        'test',
        'entity-size',
        userId,
      );

      expect(photo.fileSize).toBe(FAKE_PROCESSED_BUFFER.length);
    });

    it('throws ValidationError for disallowed MIME types', async () => {
      await expect(
        photoService.uploadPhoto(
          db,
          tempStoragePath,
          Buffer.from('fake-gif'),
          'anim.gif',
          'image/gif',
          'test',
          'entity-gif',
          userId,
        ),
      ).rejects.toThrow(ValidationError);
    });

    it('throws ValidationError for text/plain MIME type', async () => {
      await expect(
        photoService.uploadPhoto(
          db,
          tempStoragePath,
          Buffer.from('not an image'),
          'note.txt',
          'text/plain',
          'test',
          'entity-txt',
          userId,
        ),
      ).rejects.toThrow(ValidationError);
    });

    it('throws ValidationError for application/pdf MIME type', async () => {
      await expect(
        photoService.uploadPhoto(
          db,
          tempStoragePath,
          Buffer.from('pdf-data'),
          'doc.pdf',
          'application/pdf',
          'test',
          'entity-pdf',
          userId,
        ),
      ).rejects.toThrow(ValidationError);
    });

    it('cleans up directory on error during image processing', async () => {
      mockSharpInstance.toBuffer.mockRejectedValueOnce(new Error('sharp processing failed'));

      await expect(
        photoService.uploadPhoto(
          db,
          tempStoragePath,
          Buffer.from('bad-data'),
          'bad.jpg',
          'image/jpeg',
          'test',
          'entity-cleanup',
          userId,
        ),
      ).rejects.toThrow('sharp processing failed');

      // Directory should be cleaned up
      const dirs = existsSync(tempStoragePath) ? readdirSync(tempStoragePath) : [];
      expect(dirs).toHaveLength(0);
    });

    it('does not insert a DB record on error', async () => {
      mockSharpInstance.toBuffer.mockRejectedValueOnce(new Error('processing error'));

      await expect(
        photoService.uploadPhoto(
          db,
          tempStoragePath,
          Buffer.from('bad-data'),
          'bad.jpg',
          'image/jpeg',
          'test',
          'entity-no-db',
          userId,
        ),
      ).rejects.toThrow();

      const rows = db.select().from(schema.photos).all();
      expect(rows).toHaveLength(0);
    });

    it('calls sharp with auto-rotate', async () => {
      await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('rotated-jpeg'),
        'rotated.jpg',
        'image/jpeg',
        'test',
        'entity-rotate',
        userId,
      );

      expect(mockSharpInstance.rotate).toHaveBeenCalled();
    });

    it('calls rotate() BEFORE metadata() to capture post-rotation dimensions (Bug Fix #3)', async () => {
      // This test verifies the fix for portrait photos being saved with swapped width/height.
      // Sharp.rotate() with no args auto-rotates per EXIF and strips the orientation tag.
      // We must call rotate() BEFORE metadata() so metadata() returns the post-rotation dimensions.
      const callOrder: string[] = [];

      mockSharpInstance.rotate.mockImplementation(() => {
        callOrder.push('rotate');
        return mockSharpInstance;
      });

      mockSharpInstance.metadata.mockImplementation(async () => {
        callOrder.push('metadata');
        return { width: 100, height: 200 }; // Portrait: height > width after rotation
      });

      await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('portrait-photo'),
        'portrait.jpg',
        'image/jpeg',
        'test',
        'entity-portrait-dims',
        userId,
      );

      // Verify rotate was called before metadata
      expect(callOrder).toEqual(['rotate', 'metadata']);

      // Verify the photo was stored with the correct post-rotation dimensions
      const photo = db
        .select()
        .from(schema.photos)
        .where(eq(schema.photos.entityType, 'test'))
        .get();
      expect(photo).not.toBeNull();
      expect(photo!.width).toBe(100);
      expect(photo!.height).toBe(200); // Portrait: height > width
    });

    it('generates thumbnail with 300px max dimension', async () => {
      await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('large-jpeg'),
        'large.jpg',
        'image/jpeg',
        'test',
        'entity-thumb',
        userId,
      );

      expect(mockSharpInstance.resize).toHaveBeenCalledWith(300, 300, {
        fit: 'inside',
        withoutEnlargement: true,
      });
    });
  });

  // ─── getPhoto ─────────────────────────────────────────────────────────────

  describe('getPhoto()', () => {
    it('returns null for a non-existent photo ID', () => {
      const result = photoService.getPhoto(db, 'non-existent-id');
      expect(result).toBeNull();
    });

    it('returns a Photo object for an existing photo', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-get',
        userId,
      );

      const result = photoService.getPhoto(db, uploaded.id);
      expect(result).not.toBeNull();
      expect(result!.id).toBe(uploaded.id);
      expect(result!.entityType).toBe('test');
      expect(result!.entityId).toBe('entity-get');
    });

    it('includes createdBy user info', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-createdby',
        userId,
      );

      const result = photoService.getPhoto(db, uploaded.id);
      expect(result!.createdBy).toEqual({ id: userId, displayName: 'Test User' });
    });

    it('includes fileUrl and thumbnailUrl with correct format', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-urls',
        userId,
      );

      const result = photoService.getPhoto(db, uploaded.id);
      expect(result!.fileUrl).toBe(`/api/photos/${uploaded.id}/file`);
      expect(result!.thumbnailUrl).toMatch(
        new RegExp(`^/api/photos/${uploaded.id}/thumbnail\\?v=`),
      );
    });
  });

  // ─── getPhotosForEntity ───────────────────────────────────────────────────

  describe('getPhotosForEntity()', () => {
    it('returns empty array when no photos exist for entity', () => {
      const result = photoService.getPhotosForEntity(db, 'test', 'no-entity');
      expect(result).toEqual([]);
    });

    it('returns photos for a specific entity', async () => {
      // Setup: two sharp toBuffer mock calls per upload (original + thumbnail)
      mockSharpInstance.toBuffer
        .mockResolvedValueOnce(FAKE_PROCESSED_BUFFER)
        .mockResolvedValueOnce(FAKE_THUMBNAIL_BUFFER)
        .mockResolvedValueOnce(FAKE_PROCESSED_BUFFER)
        .mockResolvedValueOnce(FAKE_THUMBNAIL_BUFFER);

      await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg1'),
        'photo1.jpg',
        'image/jpeg',
        'test',
        'entity-list',
        userId,
      );
      await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg2'),
        'photo2.jpg',
        'image/jpeg',
        'test',
        'entity-list',
        userId,
      );

      const result = photoService.getPhotosForEntity(db, 'test', 'entity-list');
      expect(result).toHaveLength(2);
      expect(result.every((p) => p.entityType === 'test')).toBe(true);
      expect(result.every((p) => p.entityId === 'entity-list')).toBe(true);
    });

    it('does not return photos for a different entity', async () => {
      await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-A',
        userId,
      );

      const result = photoService.getPhotosForEntity(db, 'test', 'entity-B');
      expect(result).toHaveLength(0);
    });

    it('does not return photos for a different entity type', async () => {
      await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'diary_entry',
        'entity-X',
        userId,
      );

      const result = photoService.getPhotosForEntity(db, 'room', 'entity-X');
      expect(result).toHaveLength(0);
    });

    it('orders photos by sortOrder ascending then createdAt ascending', async () => {
      // Insert via DB directly to control sortOrder
      const now = new Date().toISOString();
      const past = new Date(Date.now() - 10000).toISOString();

      const photoIdA = 'photo-sort-a';
      const photoIdB = 'photo-sort-b';

      db.insert(schema.photos)
        .values({
          id: photoIdA,
          entityType: 'test',
          entityId: 'entity-sort',
          filename: 'original.jpg',
          originalFilename: 'a.jpg',
          mimeType: 'image/jpeg',
          fileSize: 100,
          width: null,
          height: null,
          takenAt: null,
          caption: null,
          sortOrder: 2,
          createdBy: userId,
          createdAt: past,
          updatedAt: past,
        })
        .run();

      db.insert(schema.photos)
        .values({
          id: photoIdB,
          entityType: 'test',
          entityId: 'entity-sort',
          filename: 'original.jpg',
          originalFilename: 'b.jpg',
          mimeType: 'image/jpeg',
          fileSize: 100,
          width: null,
          height: null,
          takenAt: null,
          caption: null,
          sortOrder: 1,
          createdBy: userId,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const result = photoService.getPhotosForEntity(db, 'test', 'entity-sort');
      expect(result).toHaveLength(2);
      expect(result[0]!.id).toBe(photoIdB); // sortOrder 1 first
      expect(result[1]!.id).toBe(photoIdA); // sortOrder 2 second
    });
  });

  // ─── updatePhoto ─────────────────────────────────────────────────────────

  describe('updatePhoto()', () => {
    it('returns null for a non-existent photo ID', () => {
      const result = photoService.updatePhoto(db, 'no-such-id', { caption: 'test' });
      expect(result).toBeNull();
    });

    it('updates caption on an existing photo', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-update',
        userId,
      );

      const result = photoService.updatePhoto(db, uploaded.id, { caption: 'New caption' });
      expect(result).not.toBeNull();
      expect(result!.caption).toBe('New caption');
    });

    it('clears caption when set to null', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-clear-cap',
        userId,
        'initial caption',
      );

      const result = photoService.updatePhoto(db, uploaded.id, { caption: null });
      expect(result!.caption).toBeNull();
    });

    it('updates sortOrder on an existing photo', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-sortorder',
        userId,
      );

      const result = photoService.updatePhoto(db, uploaded.id, { sortOrder: 5 });
      expect(result!.sortOrder).toBe(5);
    });

    it('updates both caption and sortOrder simultaneously', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-both',
        userId,
      );

      const result = photoService.updatePhoto(db, uploaded.id, {
        caption: 'Updated',
        sortOrder: 3,
      });
      expect(result!.caption).toBe('Updated');
      expect(result!.sortOrder).toBe(3);
    });

    it('does not modify caption when only sortOrder is updated', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-preserve',
        userId,
        'keep this caption',
      );

      const result = photoService.updatePhoto(db, uploaded.id, { sortOrder: 7 });
      expect(result!.caption).toBe('keep this caption');
    });

    it('updates updatedAt timestamp', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-ts',
        userId,
      );

      const before = new Date(uploaded.updatedAt).getTime();
      // Deterministic clock: ms-precision ISO timestamps can collide on a fast runner, so jump the
      // system time forward instead of sleeping (restored by the file-level afterEach).
      jest.useFakeTimers({ now: Date.now() + 60_000, doNotFake: DO_NOT_FAKE_TIMERS });

      const result = photoService.updatePhoto(db, uploaded.id, { caption: 'new' });
      const after = new Date(result!.updatedAt).getTime();
      expect(after).toBeGreaterThanOrEqual(before);
    });

    // ─── orientation field tests ───────────────────────────────────────────────

    it('updatePhoto sets orientationId and returns orientation object in response', async () => {
      // Seed an orientation row directly
      const orientId = `orient-${Date.now()}`;
      const now = new Date().toISOString();
      db.insert(schema.orientations)
        .values({
          id: orientId,
          name: 'South',
          description: 'Street-facing',
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'orient-photo.jpg',
        'image/jpeg',
        'test',
        'entity-orient-update',
        userId,
      );

      const result = photoService.updatePhoto(db, uploaded.id, { orientationId: orientId });
      expect(result).not.toBeNull();
      expect(result!.orientationId).toBe(orientId);
      expect(result!.orientation).toEqual({
        id: orientId,
        name: 'South',
        description: 'Street-facing',
      });
    });

    it('updatePhoto clears orientationId when set to null', async () => {
      const orientId = `orient-clear-${Date.now()}`;
      const now = new Date().toISOString();
      db.insert(schema.orientations)
        .values({
          id: orientId,
          name: 'North',
          description: null,
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      // Upload with orientation
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'orient-clear.jpg',
        'image/jpeg',
        'test',
        'entity-orient-clear',
        userId,
        undefined,
        undefined,
        orientId,
      );
      expect(uploaded.orientationId).toBe(orientId);

      // Clear it
      const result = photoService.updatePhoto(db, uploaded.id, { orientationId: null });
      expect(result!.orientationId).toBeNull();
      expect(result!.orientation).toBeNull();
    });

    it('updatePhoto throws ValidationError when orientationId references non-existent orientation', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'bad-orient.jpg',
        'image/jpeg',
        'test',
        'entity-bad-orient',
        userId,
      );

      expect(() => {
        photoService.updatePhoto(db, uploaded.id, { orientationId: 'non-existent-id' });
      }).toThrow('Orientation not found');
    });
  });

  // ─── uploadPhoto with orientationId ───────────────────────────────────────

  describe('uploadPhoto() — orientationId parameter', () => {
    it('stores orientationId and embeds orientation summary in returned Photo', async () => {
      const orientId = `orient-upload-${Date.now()}`;
      const now = new Date().toISOString();
      db.insert(schema.orientations)
        .values({
          id: orientId,
          name: 'West',
          description: 'Backyard-facing',
          sortOrder: 2,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg-orient'),
        'photo-with-orientation.jpg',
        'image/jpeg',
        'test',
        'entity-with-orientation',
        userId,
        null,
        null,
        orientId,
      );

      expect(photo.orientationId).toBe(orientId);
      expect(photo.orientation).toEqual({
        id: orientId,
        name: 'West',
        description: 'Backyard-facing',
      });
    });

    it('throws ValidationError when orientationId references non-existent orientation', async () => {
      await expect(
        photoService.uploadPhoto(
          db,
          tempStoragePath,
          Buffer.from('jpeg-bad-orient'),
          'bad-orient-photo.jpg',
          'image/jpeg',
          'test',
          'entity-bad-orient-upload',
          userId,
          null,
          null,
          'no-such-orientation',
        ),
      ).rejects.toThrow('Orientation not found');
    });

    it('throws ValidationError "Area not found" when areaId references a non-existent area', async () => {
      const call = photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg-bad-area'),
        'bad-area-photo.jpg',
        'image/jpeg',
        'test',
        'entity-bad-area-upload',
        userId,
        null,
        'no-such-area',
      );

      await expect(call).rejects.toThrow(ValidationError);
      await expect(call).rejects.toThrow('Area not found');
      expect(db.select().from(schema.photos).all()).toHaveLength(0);
    });

    it('accepts an existing areaId on upload and stores it', async () => {
      const now = new Date().toISOString();
      db.insert(schema.areas)
        .values({
          id: 'area-ok',
          name: 'Kitchen',
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg-good-area'),
        'good-area-photo.jpg',
        'image/jpeg',
        'test',
        'entity-good-area-upload',
        userId,
        null,
        'area-ok',
      );

      expect(photo.areaId).toBe('area-ok');
    });

    it('stores null orientationId when not provided, returns null orientation in Photo', async () => {
      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg-no-orient'),
        'photo-no-orientation.jpg',
        'image/jpeg',
        'test',
        'entity-no-orientation',
        userId,
      );

      expect(photo.orientationId).toBeNull();
      expect(photo.orientation).toBeNull();
    });
  });

  // ─── toPhoto mapper — orientation embedding ────────────────────────────────

  describe('toPhoto mapper — orientation in getPhoto/getPhotosForEntity', () => {
    it('getPhoto returns photo with embedded orientation when photo has orientationId', async () => {
      const orientId = `orient-get-${Date.now()}`;
      const now = new Date().toISOString();
      db.insert(schema.orientations)
        .values({
          id: orientId,
          name: 'East',
          description: 'Sunrise-facing',
          sortOrder: 1,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'get-orient-photo.jpg',
        'image/jpeg',
        'test',
        'entity-get-orient',
        userId,
        null,
        null,
        orientId,
      );

      const fetched = photoService.getPhoto(db, uploaded.id);
      expect(fetched).not.toBeNull();
      expect(fetched!.orientationId).toBe(orientId);
      expect(fetched!.orientation).toEqual({
        id: orientId,
        name: 'East',
        description: 'Sunrise-facing',
      });
    });

    it('getPhotosForEntity returns photos with embedded orientation', async () => {
      const orientId = `orient-list-${Date.now()}`;
      const now = new Date().toISOString();
      db.insert(schema.orientations)
        .values({
          id: orientId,
          name: 'North',
          description: null,
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'list-orient-photo.jpg',
        'image/jpeg',
        'test',
        'entity-list-orient',
        userId,
        null,
        null,
        orientId,
      );

      const list = photoService.getPhotosForEntity(db, 'test', 'entity-list-orient');
      expect(list).toHaveLength(1);
      expect(list[0]!.orientationId).toBe(orientId);
      expect(list[0]!.orientation).toEqual({ id: orientId, name: 'North', description: null });
    });
  });

  // ─── reorderPhotos ────────────────────────────────────────────────────────

  describe('reorderPhotos()', () => {
    it('sets sortOrder based on position in photoIds array', async () => {
      // Insert two photos via DB directly
      const now = new Date().toISOString();
      const idA = 'reorder-a';
      const idB = 'reorder-b';
      const idC = 'reorder-c';

      for (const [id, filename] of [
        [idA, 'a.jpg'],
        [idB, 'b.jpg'],
        [idC, 'c.jpg'],
      ] as [string, string][]) {
        db.insert(schema.photos)
          .values({
            id,
            entityType: 'test',
            entityId: 'entity-reorder',
            filename: 'original.jpg',
            originalFilename: filename,
            mimeType: 'image/jpeg',
            fileSize: 100,
            width: null,
            height: null,
            takenAt: null,
            caption: null,
            sortOrder: 0,
            createdBy: null,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

      // Reorder: C, A, B
      photoService.reorderPhotos(db, 'test', 'entity-reorder', [idC, idA, idB]);

      const rows = photoService.getPhotosForEntity(db, 'test', 'entity-reorder');
      expect(rows[0]!.id).toBe(idC); // sortOrder 0
      expect(rows[1]!.id).toBe(idA); // sortOrder 1
      expect(rows[2]!.id).toBe(idB); // sortOrder 2
    });

    it('does not update photos for a different entity', async () => {
      const now = new Date().toISOString();
      const idA = 'cross-entity-a';

      db.insert(schema.photos)
        .values({
          id: idA,
          entityType: 'test',
          entityId: 'entity-other',
          filename: 'original.jpg',
          originalFilename: 'a.jpg',
          mimeType: 'image/jpeg',
          fileSize: 100,
          width: null,
          height: null,
          takenAt: null,
          caption: null,
          sortOrder: 0,
          createdBy: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      // Reorder with different entityId — should be a no-op for entity-other
      photoService.reorderPhotos(db, 'test', 'entity-different', [idA]);

      const row = db.select().from(schema.photos).all()[0]!;
      expect(row.sortOrder).toBe(0); // unchanged
    });

    it('handles empty photoIds array without error', () => {
      expect(() => {
        photoService.reorderPhotos(db, 'test', 'entity-empty', []);
      }).not.toThrow();
    });
  });

  // ─── deletePhoto ─────────────────────────────────────────────────────────

  describe('deletePhoto()', () => {
    it('removes the DB record for the photo', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-del',
        userId,
      );

      await photoService.deletePhoto(db, tempStoragePath, uploaded.id);

      const result = photoService.getPhoto(db, uploaded.id);
      expect(result).toBeNull();
    });

    it('removes the photo directory from disk', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-del-disk',
        userId,
      );

      const photoDir = join(tempStoragePath, uploaded.id);
      expect(existsSync(photoDir)).toBe(true);

      await photoService.deletePhoto(db, tempStoragePath, uploaded.id);

      expect(existsSync(photoDir)).toBe(false);
    });

    it('does not throw when photo directory does not exist', async () => {
      // Insert a DB record without creating the directory
      const now = new Date().toISOString();
      const photoId = 'no-dir-photo';
      db.insert(schema.photos)
        .values({
          id: photoId,
          entityType: 'test',
          entityId: 'entity-nodir',
          filename: 'original.jpg',
          originalFilename: 'photo.jpg',
          mimeType: 'image/jpeg',
          fileSize: 100,
          width: null,
          height: null,
          takenAt: null,
          caption: null,
          sortOrder: 0,
          createdBy: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      // Should not throw even though directory doesn't exist
      await expect(photoService.deletePhoto(db, tempStoragePath, photoId)).resolves.not.toThrow();
    });
  });

  // ─── deletePhotosForEntity ────────────────────────────────────────────────

  describe('deletePhotosForEntity()', () => {
    it('deletes all photos for an entity', async () => {
      // Upload two photos for the same entity
      mockSharpInstance.toBuffer
        .mockResolvedValueOnce(FAKE_PROCESSED_BUFFER)
        .mockResolvedValueOnce(FAKE_THUMBNAIL_BUFFER)
        .mockResolvedValueOnce(FAKE_PROCESSED_BUFFER)
        .mockResolvedValueOnce(FAKE_THUMBNAIL_BUFFER);

      const p1 = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg1'),
        'photo1.jpg',
        'image/jpeg',
        'test',
        'entity-delall',
        userId,
      );
      const p2 = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg2'),
        'photo2.jpg',
        'image/jpeg',
        'test',
        'entity-delall',
        userId,
      );

      await photoService.deletePhotosForEntity(db, tempStoragePath, 'test', 'entity-delall');

      expect(photoService.getPhoto(db, p1.id)).toBeNull();
      expect(photoService.getPhoto(db, p2.id)).toBeNull();
    });

    it('does not delete photos for a different entity', async () => {
      const uploaded = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg'),
        'photo.jpg',
        'image/jpeg',
        'test',
        'entity-keep',
        userId,
      );

      await photoService.deletePhotosForEntity(db, tempStoragePath, 'test', 'entity-delete-other');

      expect(photoService.getPhoto(db, uploaded.id)).not.toBeNull();
    });

    it('does not throw when entity has no photos', async () => {
      await expect(
        photoService.deletePhotosForEntity(db, tempStoragePath, 'test', 'entity-none'),
      ).resolves.not.toThrow();
    });
  });

  // ─── getPhotoFilePath ─────────────────────────────────────────────────────

  describe('getPhotoFilePath()', () => {
    it('returns null for original when photo directory does not exist', async () => {
      const result = await photoService.getPhotoFilePath(
        tempStoragePath,
        'bbbbbbb0-0000-4000-8000-000000000000',
        'original',
      );
      expect(result).toBeNull();
    });

    it('returns null for thumbnail when photo directory does not exist', async () => {
      const result = await photoService.getPhotoFilePath(
        tempStoragePath,
        'bbbbbbb0-0000-4000-8000-000000000000',
        'thumbnail',
      );
      expect(result).toBeNull();
    });

    it('returns the original file path when the file exists', async () => {
      const photoId = 'bbbbbbb1-0000-4000-8000-000000000001';
      const photoDir = join(tempStoragePath, photoId);
      mkdirSync(photoDir, { recursive: true });
      const originalPath = join(photoDir, 'original.jpg');
      writeFileSync(originalPath, 'fake content');

      const result = await photoService.getPhotoFilePath(tempStoragePath, photoId, 'original');
      expect(result).toBe(originalPath);
    });

    it('returns the thumbnail file path when the file exists', async () => {
      const photoId = 'bbbbbbb2-0000-4000-8000-000000000002';
      const photoDir = join(tempStoragePath, photoId);
      mkdirSync(photoDir, { recursive: true });
      const thumbnailPath = join(photoDir, 'thumbnail.webp');
      writeFileSync(thumbnailPath, 'fake thumbnail');

      const result = await photoService.getPhotoFilePath(tempStoragePath, photoId, 'thumbnail');
      expect(result).toBe(thumbnailPath);
    });

    it('returns null for original when directory exists but no original.* file', async () => {
      const photoId = 'bbbbbbb3-0000-4000-8000-000000000003';
      const photoDir = join(tempStoragePath, photoId);
      mkdirSync(photoDir, { recursive: true });
      // Create thumbnail but not original
      writeFileSync(join(photoDir, 'thumbnail.webp'), 'thumb');

      const result = await photoService.getPhotoFilePath(tempStoragePath, photoId, 'original');
      expect(result).toBeNull();
    });

    it('returns null for thumbnail when directory exists but no thumbnail.webp', async () => {
      const photoId = 'bbbbbbb4-0000-4000-8000-000000000004';
      const photoDir = join(tempStoragePath, photoId);
      mkdirSync(photoDir, { recursive: true });
      // Create original but not thumbnail
      writeFileSync(join(photoDir, 'original.jpg'), 'original');

      const result = await photoService.getPhotoFilePath(tempStoragePath, photoId, 'thumbnail');
      expect(result).toBeNull();
    });

    it('finds original.jpg extension', async () => {
      const photoId = 'bbbbbbb5-0000-4000-8000-000000000005';
      const photoDir = join(tempStoragePath, photoId);
      mkdirSync(photoDir, { recursive: true });
      writeFileSync(join(photoDir, 'original.jpg'), 'jpeg');

      const result = await photoService.getPhotoFilePath(tempStoragePath, photoId, 'original');
      expect(result).toContain('original.jpg');
    });

    it('finds original.png extension', async () => {
      const photoId = 'bbbbbbb6-0000-4000-8000-000000000006';
      const photoDir = join(tempStoragePath, photoId);
      mkdirSync(photoDir, { recursive: true });
      writeFileSync(join(photoDir, 'original.png'), 'png');

      const result = await photoService.getPhotoFilePath(tempStoragePath, photoId, 'original');
      expect(result).toContain('original.png');
    });

    it.each([
      ['a word', 'filepath-test'],
      ['an upper-case UUID', 'BBBBBBB1-0000-4000-8000-000000000001'],
      ['a relative path', '../outside'],
      ['a path inside a UUID-like prefix', 'bbbbbbb1-0000-4000-8000-000000000001/../x'],
      ['an empty id', ''],
      ['a dot', '.'],
    ])(
      'returns null for %s, even when a directory of that name holds the file',
      async (_label, id) => {
        // Non-vacuous: the file is really there for every id that can be made into a directory
        mkdirSync(join(tempStoragePath, 'outside'), { recursive: true });
        writeFileSync(join(tempStoragePath, 'outside', 'original.jpg'), 'outside the photo area');
        for (const name of ['filepath-test', 'BBBBBBB1-0000-4000-8000-000000000001']) {
          mkdirSync(join(tempStoragePath, name), { recursive: true });
          writeFileSync(join(tempStoragePath, name, 'original.jpg'), 'x');
        }

        expect(await photoService.getPhotoFilePath(tempStoragePath, id, 'original')).toBeNull();
        expect(await photoService.getPhotoFilePath(tempStoragePath, id, 'thumbnail')).toBeNull();
      },
    );
  });

  describe('buildPhotoAssetUrls()', () => {
    it('uses annotatedAt as the cache-busting version when set', () => {
      const urls = photoService.buildPhotoAssetUrls(
        'p1',
        '2026-04-01T00:00:00.000Z',
        '2026-03-01T00:00:00.000Z',
      );

      expect(urls).toEqual({
        fileUrl: `/api/photos/p1/file?v=${encodeURIComponent('2026-04-01T00:00:00.000Z')}`,
        thumbnailUrl: `/api/photos/p1/thumbnail?v=${encodeURIComponent('2026-04-01T00:00:00.000Z')}`,
      });
    });

    it('falls back to updatedAt when annotatedAt is null', () => {
      const urls = photoService.buildPhotoAssetUrls('p1', null, '2026-03-01T00:00:00.000Z');

      expect(urls.fileUrl).toBe(
        `/api/photos/p1/file?v=${encodeURIComponent('2026-03-01T00:00:00.000Z')}`,
      );
      expect(urls.thumbnailUrl).toBe(
        `/api/photos/p1/thumbnail?v=${encodeURIComponent('2026-03-01T00:00:00.000Z')}`,
      );
    });

    it('keeps Photo.thumbnailUrl identical to the shared builder and the fileUrl unversioned', async () => {
      const photo = await photoService.uploadPhoto(
        db,
        tempStoragePath,
        Buffer.from('jpeg-urls'),
        'urls.jpg',
        'image/jpeg',
        'test',
        'entity-urls',
        userId,
      );

      const v = encodeURIComponent(photo.annotatedAt ?? photo.updatedAt);
      expect(photo.thumbnailUrl).toBe(`/api/photos/${photo.id}/thumbnail?v=${v}`);
      expect(photo.fileUrl).toBe(`/api/photos/${photo.id}/file`);
    });
  });

  // ─── Undoable delete (#2221) ──────────────────────────────────────────────

  describe('undoable delete (#2221)', () => {
    const PHOTO_ID = 'photo-undo-1';
    const FILE_NAMES = ['original.jpg', 'thumbnail.webp', 'annotated.webp'];
    const SIGNED_META = JSON.stringify({
      signatures: [{ signerName: 'A', signerType: 'self', signatureDataUrl: 'data:x' }],
    });

    function seedArea(id = 'area-1'): string {
      const now = '2026-01-01T00:00:00.000Z';
      db.insert(schema.areas)
        .values({ id, name: `Area ${id}`, sortOrder: 0, createdAt: now, updatedAt: now })
        .run();
      return id;
    }

    function seedOrientation(id = 'orient-1'): string {
      const now = '2026-01-01T00:00:00.000Z';
      db.insert(schema.orientations)
        .values({ id, name: `North ${id}`, sortOrder: 0, createdAt: now, updatedAt: now })
        .run();
      return id;
    }

    function seedEntry(overrides: Partial<typeof schema.diaryEntries.$inferInsert> = {}): string {
      const id = overrides.id ?? 'entry-1';
      const now = '2026-03-14T08:00:00.000Z';
      db.insert(schema.diaryEntries)
        .values({
          id,
          entryType: 'daily_log',
          entryDate: '2026-03-14',
          title: 'Synthetic entry',
          body: 'Body',
          metadata: null,
          status: 'saved',
          isAutomatic: false,
          createdBy: null,
          createdAt: now,
          updatedAt: now,
          ...overrides,
        })
        .run();
      return id;
    }

    function seedPhoto(overrides: Partial<typeof schema.photos.$inferInsert> = {}) {
      const values: typeof schema.photos.$inferInsert = {
        id: PHOTO_ID,
        entityType: 'diary_entry',
        entityId: 'entry-1',
        filename: 'original.jpg',
        originalFilename: 'site.jpg',
        mimeType: 'image/jpeg',
        fileSize: 4321,
        width: 800,
        height: 600,
        takenAt: '2026-03-14T07:30:00.000Z',
        caption: 'North wall, first course',
        areaId: null,
        orientationId: null,
        sortOrder: 3,
        createdBy: userId,
        createdAt: '2026-03-14T08:00:00.000Z',
        updatedAt: '2026-03-15T09:00:00.000Z',
        annotatedAt: '2026-03-16T10:00:00.000Z',
        ...overrides,
      };
      db.insert(schema.photos).values(values).run();
      return values;
    }

    function seedFiles(id = PHOTO_ID): void {
      const dir = join(tempStoragePath, id);
      mkdirSync(dir, { recursive: true });
      for (const name of FILE_NAMES) writeFileSync(join(dir, name), `${id}:${name}`);
    }

    function rowOf(id = PHOTO_ID) {
      return db.select().from(schema.photos).where(eq(schema.photos.id, id)).get();
    }

    function restore(snapshot: ReturnType<typeof photoService.trashPhoto>): void {
      db.transaction((tx) => photoService.restoreTrashedPhoto(tx, tempStoragePath, snapshot));
    }

    function expectConflict(snapshot: ReturnType<typeof photoService.trashPhoto>): void {
      let error: unknown;
      try {
        restore(snapshot);
      } catch (err) {
        error = err;
      }
      expect(error).toBeInstanceOf(ConflictError);
      expect((error as ConflictError).details).toEqual({
        changed: [{ type: 'photo', id: snapshot.row.id }],
      });
      expect(rowOf()).toBeUndefined();
      expect(existsSync(join(tempStoragePath, '.trash', PHOTO_ID, 'original.jpg'))).toBe(true);
    }

    describe('photoTrashDir()', () => {
      it('is the .trash folder inside the photo storage path', () => {
        expect(photoService.photoTrashDir('/data/photos')).toBe(join('/data/photos', '.trash'));
      });
    });

    describe('trashPhoto()', () => {
      it('deletes the row and moves the photo directory into .trash', () => {
        seedEntry();
        const values = seedPhoto();
        seedFiles();

        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        expect(rowOf()).toBeUndefined();
        expect(existsSync(join(tempStoragePath, PHOTO_ID))).toBe(false);
        for (const name of FILE_NAMES) {
          expect(existsSync(join(tempStoragePath, '.trash', PHOTO_ID, name))).toBe(true);
        }
        expect(snapshot.row).toEqual(expect.objectContaining(values));
      });

      it('leaves other photos and their files untouched', () => {
        seedPhoto();
        seedFiles();
        seedPhoto({ id: 'photo-other', sortOrder: 4 });
        seedFiles('photo-other');

        photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        expect(rowOf('photo-other')).toBeDefined();
        expect(existsSync(join(tempStoragePath, 'photo-other', 'original.jpg'))).toBe(true);
      });

      it('still deletes the row when the photo directory does not exist', () => {
        seedPhoto();

        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        expect(rowOf()).toBeUndefined();
        expect(snapshot.row.id).toBe(PHOTO_ID);
        expect(existsSync(join(tempStoragePath, '.trash', PHOTO_ID))).toBe(false);
      });

      it('throws NotFoundError for a missing photo and moves nothing', () => {
        seedFiles('orphan-dir');

        expect(() => photoService.trashPhoto(db, tempStoragePath, 'missing')).toThrow(
          NotFoundError,
        );

        expect(existsSync(join(tempStoragePath, 'orphan-dir', 'original.jpg'))).toBe(true);
        expect(existsSync(join(tempStoragePath, '.trash', 'missing'))).toBe(false);
      });

      it('keeps the row deleted and the directory in place when the move fails', () => {
        seedPhoto();
        seedFiles();
        // A file named .trash makes mkdir/rename fail with a non-ENOENT error
        writeFileSync(join(tempStoragePath, '.trash'), 'not a directory');

        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        expect(snapshot.row.id).toBe(PHOTO_ID);
        expect(snapshot.moveError).toEqual(
          expect.objectContaining({ message: expect.any(String) }),
        );
        expect((snapshot.moveError as NodeJS.ErrnoException).code).toBeDefined();
        expect(rowOf()).toBeUndefined();
        expect(existsSync(join(tempStoragePath, PHOTO_ID, 'original.jpg'))).toBe(true);
      });

      it('reports no moveError on success or when the directory is simply missing', () => {
        seedPhoto();
        seedFiles();
        seedPhoto({ id: 'no-dir' });

        const moved = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);
        const missing = photoService.trashPhoto(db, tempStoragePath, 'no-dir');

        expect(moved).not.toHaveProperty('moveError');
        expect(missing).not.toHaveProperty('moveError');
      });
    });

    describe('restoreTrashedPhoto()', () => {
      it('re-inserts every column with the original id and moves all files back', () => {
        seedEntry();
        const areaId = seedArea();
        const orientationId = seedOrientation();
        const values = seedPhoto({ areaId, orientationId });
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        restore(snapshot);

        expect(rowOf()).toEqual(values);
        expect(rowOf()).toEqual(
          expect.objectContaining({
            id: PHOTO_ID,
            caption: 'North wall, first course',
            annotatedAt: '2026-03-16T10:00:00.000Z',
            sortOrder: 3,
            createdAt: '2026-03-14T08:00:00.000Z',
            updatedAt: '2026-03-15T09:00:00.000Z',
            entityType: 'diary_entry',
            entityId: 'entry-1',
            areaId,
            orientationId,
            createdBy: userId,
          }),
        );
        for (const name of FILE_NAMES) {
          expect(existsSync(join(tempStoragePath, PHOTO_ID, name))).toBe(true);
        }
        expect(existsSync(join(tempStoragePath, '.trash', PHOTO_ID))).toBe(false);
      });

      it('returns the photo to its original position and cache version through getPhoto', () => {
        seedEntry();
        seedPhoto({ sortOrder: 0, id: 'p-a' });
        seedPhoto({ sortOrder: 1 });
        seedPhoto({ sortOrder: 2, id: 'p-c' });
        seedFiles();
        const before = photoService.getPhoto(db, PHOTO_ID);
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        restore(snapshot);

        expect(photoService.getPhoto(db, PHOTO_ID)).toEqual(before);
        expect(
          photoService.getPhotosForEntity(db, 'diary_entry', 'entry-1').map((p) => p.id),
        ).toEqual(['p-a', PHOTO_ID, 'p-c']);
      });

      it('restores a photo on a non-diary entity without consulting any diary entry', () => {
        seedPhoto({ entityType: 'room', entityId: 'room-1' });
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        restore(snapshot);

        expect(rowOf()?.entityType).toBe('room');
      });

      it('restores a photo of a signed draft entry (drafts stay editable)', () => {
        seedEntry({ status: 'draft', metadata: SIGNED_META });
        seedPhoto();
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        restore(snapshot);

        expect(rowOf()).toBeDefined();
      });

      it('restores a photo of a saved entry whose signatures array is empty', () => {
        seedEntry({ metadata: JSON.stringify({ signatures: [] }) });
        seedPhoto();
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        restore(snapshot);

        expect(rowOf()).toBeDefined();
      });

      it('fails open on unparseable entry metadata, as the photo routes do', () => {
        seedEntry({ metadata: '{not json' });
        seedPhoto();
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        restore(snapshot);

        expect(rowOf()).toBeDefined();
      });

      it('restores area and orientation as null when they were deleted meanwhile', () => {
        seedEntry();
        const areaId = seedArea();
        const orientationId = seedOrientation();
        seedPhoto({ areaId, orientationId });
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);
        db.delete(schema.areas).where(eq(schema.areas.id, areaId)).run();
        db.delete(schema.orientations).where(eq(schema.orientations.id, orientationId)).run();

        restore(snapshot);

        expect(rowOf()).toEqual(
          expect.objectContaining({
            areaId: null,
            orientationId: null,
            caption: expect.any(String),
          }),
        );
      });

      it('keeps area and orientation when they still exist', () => {
        seedEntry();
        const areaId = seedArea();
        const orientationId = seedOrientation();
        seedPhoto({ areaId, orientationId });
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        restore(snapshot);

        expect(rowOf()).toEqual(expect.objectContaining({ areaId, orientationId }));
      });

      it('restores createdBy as null when the user was deleted meanwhile', () => {
        seedEntry();
        seedPhoto();
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);
        db.delete(schema.users).where(eq(schema.users.id, userId)).run();

        restore(snapshot);

        expect(rowOf()?.createdBy).toBeNull();
      });

      it('restores a photo that never had a creator, area or orientation', () => {
        seedEntry();
        seedPhoto({ createdBy: null });
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        restore(snapshot);

        expect(rowOf()).toEqual(
          expect.objectContaining({ createdBy: null, areaId: null, orientationId: null }),
        );
      });

      it('throws ConflictError with the photo as changed when the diary entry is gone', () => {
        seedEntry();
        seedPhoto();
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);
        db.delete(schema.diaryEntries).where(eq(schema.diaryEntries.id, 'entry-1')).run();

        expectConflict(snapshot);
      });

      it('throws ConflictError when the diary entry is automatic', () => {
        seedEntry({ isAutomatic: true });
        seedPhoto();
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        expectConflict(snapshot);
      });

      it('throws ConflictError when the diary entry is saved and signed', () => {
        seedEntry({ status: 'saved', metadata: SIGNED_META });
        seedPhoto();
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        expectConflict(snapshot);
      });

      it('throws ConflictError when the entry was signed and saved inside the window', () => {
        seedEntry({ status: 'draft' });
        seedPhoto();
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);
        db.update(schema.diaryEntries)
          .set({ status: 'saved', metadata: SIGNED_META })
          .where(eq(schema.diaryEntries.id, 'entry-1'))
          .run();

        expectConflict(snapshot);
      });

      it('throws NotFoundError and inserts no row when neither trash nor live files exist', () => {
        seedEntry();
        seedPhoto();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);
        // The move found nothing to trash, and no live directory exists either
        expect(existsSync(join(tempStoragePath, '.trash', PHOTO_ID))).toBe(false);

        expect(() => restore(snapshot)).toThrow(NotFoundError);

        expect(rowOf()).toBeUndefined();
      });

      it('checks the files before inserting: a purged trash yields NotFoundError and no row', () => {
        seedEntry();
        seedPhoto();
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);
        photoService.purgeTrashedPhoto(tempStoragePath, PHOTO_ID);

        expect(() => restore(snapshot)).toThrow(NotFoundError);

        expect(rowOf()).toBeUndefined();
      });

      it('accepts a directory that stayed in place when the move had failed', () => {
        seedEntry();
        seedPhoto();
        seedFiles();
        writeFileSync(join(tempStoragePath, '.trash'), 'not a directory');
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        restore(snapshot);

        expect(rowOf()).toBeDefined();
        expect(existsSync(join(tempStoragePath, PHOTO_ID, 'original.jpg'))).toBe(true);
      });

      it('reports a conflict before a missing-files error when both apply', () => {
        seedEntry({ isAutomatic: true });
        seedPhoto();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        expect(() => restore(snapshot)).toThrow(ConflictError);
      });
    });

    describe('purgeTrashedPhoto()', () => {
      it('removes only that photo from the trash', () => {
        seedPhoto();
        seedFiles();
        seedPhoto({ id: 'photo-two' });
        seedFiles('photo-two');
        photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);
        photoService.trashPhoto(db, tempStoragePath, 'photo-two');

        photoService.purgeTrashedPhoto(tempStoragePath, PHOTO_ID);

        expect(existsSync(join(tempStoragePath, '.trash', PHOTO_ID))).toBe(false);
        expect(existsSync(join(tempStoragePath, '.trash', 'photo-two', 'original.jpg'))).toBe(true);
      });

      it('does not throw when the trash or the photo is absent', () => {
        expect(() => photoService.purgeTrashedPhoto(tempStoragePath, 'nothing')).not.toThrow();
        expect(() =>
          photoService.purgeTrashedPhoto(join(tempStoragePath, 'no-such-root'), 'x'),
        ).not.toThrow();
      });

      it('swallows a filesystem error', () => {
        // A path segment containing a NUL byte makes rmSync throw
        expect(() => photoService.purgeTrashedPhoto(tempStoragePath, 'bad\0id')).not.toThrow();
      });

      it('logs each failed removal with the photo id only, and never throws', () => {
        const log = { warn: jest.fn() };

        expect(() => photoService.purgeTrashedPhoto(tempStoragePath, 'bad\0id', log)).not.toThrow();

        // One attempt per location (trash copy and live copy), each logged separately
        expect(log.warn).toHaveBeenCalledTimes(2);
        for (const call of log.warn.mock.calls) {
          expect(call[0]).toEqual({
            err: expect.objectContaining({ message: expect.any(String) }),
            photoId: 'bad\0id',
          });
          expect(typeof call[1]).toBe('string');
        }
      });

      it('does not log when removal succeeds or nothing exists', () => {
        const log = { warn: jest.fn() };
        seedPhoto();
        seedFiles();

        photoService.purgeTrashedPhoto(tempStoragePath, PHOTO_ID, log);
        photoService.purgeTrashedPhoto(tempStoragePath, 'absent', log);

        expect(log.warn).not.toHaveBeenCalled();
      });

      it('removes the live directory when the move to the trash had failed', () => {
        seedPhoto();
        seedFiles();
        writeFileSync(join(tempStoragePath, '.trash'), 'not a directory');
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);
        expect(snapshot.moveError).toBeDefined();
        expect(existsSync(join(tempStoragePath, PHOTO_ID))).toBe(true);

        photoService.purgeTrashedPhoto(tempStoragePath, PHOTO_ID);

        expect(existsSync(join(tempStoragePath, PHOTO_ID))).toBe(false);
      });

      it('removes the live directory after a restore whose files moved back but whose transaction failed', () => {
        seedEntry();
        seedPhoto();
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        expect(() =>
          db.transaction((tx) => {
            photoService.restoreTrashedPhoto(tx, tempStoragePath, snapshot);
            throw new Error('commit failed');
          }),
        ).toThrow('commit failed');
        // The rename back is not rolled back with the transaction
        expect(rowOf()).toBeUndefined();
        expect(existsSync(join(tempStoragePath, PHOTO_ID, 'original.jpg'))).toBe(true);

        photoService.purgeTrashedPhoto(tempStoragePath, PHOTO_ID);

        expect(existsSync(join(tempStoragePath, PHOTO_ID))).toBe(false);
        expect(existsSync(join(tempStoragePath, '.trash', PHOTO_ID))).toBe(false);
      });

      it('removes the trashed directory after a restore conflict', () => {
        seedEntry({ isAutomatic: true });
        seedPhoto();
        seedFiles();
        const snapshot = photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);
        expect(() => restore(snapshot)).toThrow(ConflictError);

        photoService.purgeTrashedPhoto(tempStoragePath, PHOTO_ID);

        expect(existsSync(join(tempStoragePath, '.trash', PHOTO_ID))).toBe(false);
        expect(existsSync(join(tempStoragePath, PHOTO_ID))).toBe(false);
      });

      it('never removes another photo while purging one', () => {
        seedPhoto();
        seedFiles();
        seedPhoto({ id: 'photo-two' });
        seedFiles('photo-two');

        photoService.purgeTrashedPhoto(tempStoragePath, PHOTO_ID);

        expect(existsSync(join(tempStoragePath, 'photo-two', 'original.jpg'))).toBe(true);
      });
    });

    describe('purgePhotoTrash()', () => {
      it('empties the whole trash and keeps live photos', async () => {
        seedPhoto();
        seedFiles();
        seedPhoto({ id: 'photo-live' });
        seedFiles('photo-live');
        photoService.trashPhoto(db, tempStoragePath, PHOTO_ID);

        await photoService.purgePhotoTrash(tempStoragePath);

        expect(existsSync(join(tempStoragePath, '.trash'))).toBe(false);
        expect(existsSync(join(tempStoragePath, 'photo-live', 'original.jpg'))).toBe(true);
      });

      it('resolves when there is no trash', async () => {
        await expect(photoService.purgePhotoTrash(tempStoragePath)).resolves.toBeUndefined();
      });
    });

    describe('hard-delete paths stay permanent', () => {
      it('deletePhoto removes the files without using the trash', async () => {
        seedPhoto();
        seedFiles();

        await photoService.deletePhoto(db, tempStoragePath, PHOTO_ID);

        expect(existsSync(join(tempStoragePath, PHOTO_ID))).toBe(false);
        expect(existsSync(join(tempStoragePath, '.trash'))).toBe(false);
      });

      it('deletePhotosForEntity removes rows and files without using the trash', async () => {
        seedPhoto();
        seedFiles();

        await photoService.deletePhotosForEntity(db, tempStoragePath, 'diary_entry', 'entry-1');

        expect(rowOf()).toBeUndefined();
        expect(existsSync(join(tempStoragePath, PHOTO_ID))).toBe(false);
        expect(existsSync(join(tempStoragePath, '.trash'))).toBe(false);
      });
    });
  });

  describe('tag changes (#2226)', () => {
    const SIGNED = JSON.stringify({
      signatures: [{ signerName: 'A', signerType: 'self', signatureDataUrl: 'data:x' }],
    });
    const NOW = '2026-03-14T08:00:00.000Z';

    function seedTagArea(id: string): void {
      db.insert(schema.areas)
        .values({ id, name: `Area ${id}`, sortOrder: 0, createdAt: NOW, updatedAt: NOW })
        .run();
    }
    function seedTagOrientation(id: string): void {
      db.insert(schema.orientations)
        .values({ id, name: `Ori ${id}`, sortOrder: 0, createdAt: NOW, updatedAt: NOW })
        .run();
    }
    function seedTagEntry(
      id: string,
      overrides: Partial<typeof schema.diaryEntries.$inferInsert> = {},
    ) {
      db.insert(schema.diaryEntries)
        .values({
          id,
          entryType: 'daily_log',
          entryDate: '2026-03-14',
          title: 'Synthetic entry',
          body: 'Body',
          metadata: null,
          status: 'saved',
          isAutomatic: false,
          createdBy: null,
          createdAt: NOW,
          updatedAt: NOW,
          ...overrides,
        })
        .run();
    }
    function seedTagPhoto(id: string, overrides: Partial<typeof schema.photos.$inferInsert> = {}) {
      db.insert(schema.photos)
        .values({
          id,
          entityType: 'diary_entry',
          entityId: 'entry-t',
          filename: 'original.jpg',
          originalFilename: 'site.jpg',
          mimeType: 'image/jpeg',
          fileSize: 10,
          areaId: null,
          orientationId: null,
          sortOrder: 0,
          createdAt: NOW,
          updatedAt: NOW,
          ...overrides,
        })
        .run();
    }
    function tags(id: string) {
      const r = db.select().from(schema.photos).where(eq(schema.photos.id, id)).get()!;
      return { areaId: r.areaId, orientationId: r.orientationId };
    }
    function restoreTags(entries: ReturnType<typeof photoService.updatePhotoTags>): void {
      db.transaction((tx) => photoService.restorePhotoTags(tx, entries));
    }

    describe('isDiaryRowSignatureLocked()', () => {
      it.each([
        ['saved with signatures', 'saved', SIGNED, true],
        ['draft with signatures', 'draft', SIGNED, false],
        ['saved with empty signatures', 'saved', JSON.stringify({ signatures: [] }), false],
        ['saved without metadata', 'saved', null, false],
        ['saved with unparseable metadata (fails open)', 'saved', '{not json', false],
      ] as const)('%s', (_label, status, metadata, expected) => {
        expect(photoService.isDiaryRowSignatureLocked({ status, metadata })).toBe(expected);
      });
    });

    describe('updatePhotoTags()', () => {
      it('returns a before/after snapshot in request order and applies only the present keys', () => {
        seedTagArea('a1');
        seedTagArea('a2');
        seedTagOrientation('o1');
        seedTagEntry('entry-t');
        seedTagPhoto('p1', { areaId: 'a2', orientationId: 'o1' });
        seedTagPhoto('p2');

        const snapshot = photoService.updatePhotoTags(db, { photoIds: ['p2', 'p1'], areaId: 'a1' });

        expect(snapshot).toEqual([
          {
            photoId: 'p2',
            before: { areaId: null, orientationId: null },
            after: { areaId: 'a1', orientationId: null },
          },
          {
            photoId: 'p1',
            before: { areaId: 'a2', orientationId: 'o1' },
            after: { areaId: 'a1', orientationId: 'o1' },
          },
        ]);
        expect(tags('p1')).toEqual({ areaId: 'a1', orientationId: 'o1' });
      });

      it('clears the orientation with null', () => {
        seedTagOrientation('o1');
        seedTagEntry('entry-t');
        seedTagPhoto('p1', { orientationId: 'o1' });

        const snapshot = photoService.updatePhotoTags(db, {
          photoIds: ['p1'],
          orientationId: null,
        });

        expect(snapshot[0]!.after).toEqual({ areaId: null, orientationId: null });
        expect(tags('p1').orientationId).toBeNull();
      });

      it('throws ValidationError with unknownAreaIds / unknownOrientationIds', () => {
        seedTagEntry('entry-t');
        seedTagPhoto('p1');

        expect(() =>
          photoService.updatePhotoTags(db, { photoIds: ['p1'], areaId: 'nope' }),
        ).toThrow(expect.objectContaining({ details: { unknownAreaIds: ['nope'] } }));
        expect(() =>
          photoService.updatePhotoTags(db, { photoIds: ['p1'], orientationId: 'nope' }),
        ).toThrow(expect.objectContaining({ details: { unknownOrientationIds: ['nope'] } }));
        expect(() =>
          photoService.updatePhotoTags(db, { photoIds: ['p1'], areaId: 'nope' }),
        ).toThrow(ValidationError);
      });

      it('throws NotFoundError with missingPhotoIds', () => {
        expect(() =>
          photoService.updatePhotoTags(db, { photoIds: ['x1', 'x2'], areaId: null }),
        ).toThrow(expect.objectContaining({ details: { missingPhotoIds: ['x1', 'x2'] } }));
      });

      it('throws ImmutableEntryError with lockedPhotoIds and leaves all rows untouched', () => {
        seedTagArea('a1');
        seedTagEntry('entry-t');
        seedTagEntry('entry-signed', { metadata: SIGNED });
        seedTagPhoto('p1');
        seedTagPhoto('p2', { entityId: 'entry-signed' });

        expect(() =>
          photoService.updatePhotoTags(db, { photoIds: ['p1', 'p2'], areaId: 'a1' }),
        ).toThrow(
          expect.objectContaining({ code: 'IMMUTABLE_ENTRY', details: { lockedPhotoIds: ['p2'] } }),
        );
        expect(tags('p1').areaId).toBeNull();
      });

      it('does not lock non-diary photos', () => {
        seedTagArea('a1');
        seedTagPhoto('p1', { entityType: 'work_item', entityId: 'wi-1' });

        expect(photoService.updatePhotoTags(db, { photoIds: ['p1'], areaId: 'a1' })).toHaveLength(
          1,
        );
      });
    });

    describe('restorePhotoTags()', () => {
      it('restores the before values of every entry', () => {
        seedTagArea('a1');
        seedTagArea('a2');
        seedTagOrientation('o1');
        seedTagEntry('entry-t');
        seedTagPhoto('p1', { areaId: 'a2', orientationId: 'o1' });
        seedTagPhoto('p2');
        const snapshot = photoService.updatePhotoTags(db, {
          photoIds: ['p1', 'p2'],
          areaId: 'a1',
          orientationId: null,
        });

        restoreTags(snapshot);

        expect(tags('p1')).toEqual({ areaId: 'a2', orientationId: 'o1' });
        expect(tags('p2')).toEqual({ areaId: null, orientationId: null });
      });

      it('nulls a before-area that no longer exists', () => {
        seedTagArea('a1');
        seedTagArea('a2');
        seedTagEntry('entry-t');
        seedTagPhoto('p1', { areaId: 'a2' });
        const snapshot = photoService.updatePhotoTags(db, { photoIds: ['p1'], areaId: 'a1' });
        db.delete(schema.areas).where(eq(schema.areas.id, 'a2')).run();

        restoreTags(snapshot);

        expect(tags('p1')).toEqual({ areaId: null, orientationId: null });
      });

      it('throws ConflictError listing every changed photo and restores none', () => {
        seedTagArea('a1');
        seedTagArea('a2');
        seedTagEntry('entry-t');
        seedTagPhoto('p1');
        seedTagPhoto('p2');
        seedTagPhoto('p3');
        const snapshot = photoService.updatePhotoTags(db, {
          photoIds: ['p1', 'p2', 'p3'],
          areaId: 'a1',
        });
        db.update(schema.photos).set({ areaId: 'a2' }).where(eq(schema.photos.id, 'p2')).run();
        db.delete(schema.photos).where(eq(schema.photos.id, 'p3')).run();

        let error: unknown;
        try {
          restoreTags(snapshot);
        } catch (err) {
          error = err;
        }

        expect(error).toBeInstanceOf(ConflictError);
        expect((error as ConflictError).details).toEqual({
          changed: [
            { type: 'photo', id: 'p2' },
            { type: 'photo', id: 'p3' },
          ],
        });
        expect(tags('p1').areaId).toBe('a1');
      });

      it('conflicts when the entry is now signed or gone', () => {
        seedTagArea('a1');
        seedTagEntry('entry-t');
        seedTagEntry('entry-b');
        seedTagPhoto('p1');
        seedTagPhoto('p2', { entityId: 'entry-b' });
        const snapshot = photoService.updatePhotoTags(db, { photoIds: ['p1', 'p2'], areaId: 'a1' });
        db.update(schema.diaryEntries)
          .set({ metadata: SIGNED })
          .where(eq(schema.diaryEntries.id, 'entry-t'))
          .run();
        db.update(schema.photos)
          .set({ entityId: 'vanished' })
          .where(eq(schema.photos.id, 'p2'))
          .run();

        let error: unknown;
        try {
          restoreTags(snapshot);
        } catch (err) {
          error = err;
        }
        expect((error as ConflictError).details).toEqual({
          changed: [
            { type: 'photo', id: 'p1' },
            { type: 'photo', id: 'p2' },
          ],
        });
      });

      it('restores non-diary photos without an entry check', () => {
        seedTagArea('a1');
        seedTagPhoto('p1', { entityType: 'work_item', entityId: 'wi-1' });
        const snapshot = photoService.updatePhotoTags(db, { photoIds: ['p1'], areaId: 'a1' });

        restoreTags(snapshot);

        expect(tags('p1').areaId).toBeNull();
      });
    });
  });
});
