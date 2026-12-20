/**
 * Photo constants that must stay importable without the photo service's heavy imports (sharp,
 * the database layer): the backup database check runs in a small child process.
 */

/** A photo id is a lowercase UUID: it names a directory on disk, so nothing else may pass. */
export const PHOTO_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Allowed MIME types for photo uploads.
 */
export const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);
