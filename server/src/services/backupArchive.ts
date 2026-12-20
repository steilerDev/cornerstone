/**
 * Backup archive rules shared by create, upload and restore (#2405, ADR-042).
 *
 * - file names of local and uploaded archives
 * - the entry check every tar entry of an untrusted archive goes through
 * - the manifest check and the choice of the database snapshot
 *
 * Pure functions; no file system access.
 */

import type { BackupSource } from '@cornerstone/shared';
import { BACKUP_SNAPSHOT_PATTERN } from './restoreSwap.js';

/** Why an archive or a database inside it was refused. */
export type ArchiveRejectionReason = 'invalid' | 'damaged' | 'newer';

/** A refusal with a machine-readable reason; never carries archive content or paths. */
export class ArchiveRejection extends Error {
  constructor(
    readonly reason: ArchiveRejectionReason,
    message: string,
    cause?: unknown,
    /** Version of the app that made the archive, when its manifest says so (for messages) */
    public appVersion: string | null = null,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'ArchiveRejection';
  }
}

/** True for a full disk: the operating system's ENOSPC or SQLite's SQLITE_FULL. */
export function isDiskFullError(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code;
  return code === 'ENOSPC' || code === 'SQLITE_FULL';
}

// ─── Names ────────────────────────────────────────────────────────────────

const TS = String.raw`(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})Z`;
const LOCAL_NAME_PATTERN = new RegExp(`^cornerstone-backup-${TS}\\.tar\\.gz$`);
const UPLOAD_NAME_PATTERN = new RegExp(`^cornerstone-upload-${TS}-created-${TS}\\.tar\\.gz$`);
const SNAPSHOT_TS_PATTERN = new RegExp(`^cornerstone-backup-${TS}\\.db$`);

function tsToIso(parts: readonly (string | undefined)[]): string | null {
  const [y, mo, d, h, mi, s] = parts;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}.000Z`;
  const date = new Date(iso);
  // Reject impossible dates such as month 13 (Date would be NaN) or Feb 30 (rolls over)
  if (Number.isNaN(date.getTime()) || date.toISOString() !== iso) return null;
  return iso;
}

/** `YYYY-MM-DDTHHMMSSZ` (UTC) for a date. */
export function formatArchiveTimestamp(date: Date): string {
  const iso = date.toISOString();
  return `${iso.slice(0, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

/** Name of a local backup made at `date`. */
export function localBackupName(date: Date): string {
  return `cornerstone-backup-${formatArchiveTimestamp(date)}.tar.gz`;
}

/** Name of an uploaded backup received at `uploadedAt`, made at `createdAt`. */
export function uploadedBackupName(uploadedAt: Date, createdAt: Date): string {
  return `cornerstone-upload-${formatArchiveTimestamp(uploadedAt)}-created-${formatArchiveTimestamp(createdAt)}.tar.gz`;
}

export interface ParsedArchiveName {
  source: BackupSource;
  /** ISO 8601: when the backup was made */
  createdAt: string;
  /** ISO 8601: when the file was uploaded; null for local backups */
  uploadedAt: string | null;
}

/** Parse a local or uploaded archive name; null for anything else. Both patterns are anchored. */
export function parseArchiveName(name: string): ParsedArchiveName | null {
  const local = LOCAL_NAME_PATTERN.exec(name);
  if (local) {
    const createdAt = tsToIso(local.slice(1, 7));
    return createdAt ? { source: 'local', createdAt, uploadedAt: null } : null;
  }
  const upload = UPLOAD_NAME_PATTERN.exec(name);
  if (upload) {
    const uploadedAt = tsToIso(upload.slice(1, 7));
    const createdAt = tsToIso(upload.slice(7, 13));
    return uploadedAt && createdAt ? { source: 'upload', createdAt, uploadedAt } : null;
  }
  return null;
}

/** ISO time in the name of a database snapshot (`cornerstone-backup-<ts>.db`), or null. */
export function snapshotNameTime(name: string): string | null {
  const m = SNAPSHOT_TS_PATTERN.exec(name);
  return m ? tsToIso(m.slice(1, 7)) : null;
}

// ─── Entry check ──────────────────────────────────────────────────────────

const ALLOWED_ENTRY_TYPES: ReadonlySet<string> = new Set([
  'File',
  'OldFile',
  'ContiguousFile',
  'Directory',
]);

export interface CheckedEntry {
  /** 1 for the root directory, 2 for a top-level entry, deeper otherwise */
  depth: number;
  /** Name of a top-level entry (depth 2); '' otherwise */
  name: string;
  isDirectory: boolean;
}

/**
 * The link target an entry carries anywhere, as a string: the field node-tar exposes (only set
 * for links), the one in the header block and the ones of extended (PAX) headers. node-tar 8
 * ignores a link target on a file or a directory, other programs may not; we refuse it.
 */
export function entryLinkTarget(entry: {
  linkpath?: string;
  header?: { linkpath?: string };
  extended?: { linkpath?: string };
  globalExtended?: { linkpath?: string };
}): string | undefined {
  return (
    entry.linkpath ||
    entry.header?.linkpath ||
    entry.extended?.linkpath ||
    entry.globalExtended?.linkpath ||
    undefined
  );
}

/**
 * Create a stateful entry check: one common root directory, only regular files and
 * directories, no absolute path, backslash, NUL, or empty, `.` or `..` segment.
 * Throws `ArchiveRejection('invalid')` for anything else; entries are refused, never skipped.
 * Pass every entry of the archive, in order, with its pre-strip path.
 */
export function createEntryChecker(): (
  entryPath: string,
  type: string | undefined,
  linkpath?: string,
) => CheckedEntry {
  let root: string | undefined;
  return (entryPath, type, linkpath) => {
    if (
      type === undefined ||
      !ALLOWED_ENTRY_TYPES.has(type) ||
      // A file or directory with a link target is no genuine entry (node-tar may wait for the
      // link's target for ever); the values are the ones after extended headers were applied
      (linkpath !== undefined && linkpath !== '') ||
      entryPath.startsWith('/') ||
      entryPath.includes('\\') ||
      // Control characters (newline, NUL, escape, DEL) have no place in a path of ours
      // eslint-disable-next-line no-control-regex
      /[\x00-\x1f\x7f]/.test(entryPath)
    ) {
      throw new ArchiveRejection('invalid', 'Backup archive entry is not allowed');
    }
    // Only a trailing slash (directory entries) is dropped; '.', '..' and empty segments are
    // not normalised, matching tar's strip, which removes exactly the first path component.
    const parts = entryPath.replace(/\/+$/, '').split('/');
    if (root === undefined) root = parts[0];
    if (parts.some((seg) => seg === '' || seg === '.' || seg === '..') || parts[0] !== root) {
      throw new ArchiveRejection('invalid', 'Backup archive layout is not allowed');
    }
    const isDirectory = type === 'Directory';
    if (parts.length < 2) {
      // The archive's root directory entry itself is expected; anything else is malformed
      if (!isDirectory)
        throw new ArchiveRejection('invalid', 'Backup archive layout is not allowed');
      return { depth: 1, name: '', isDirectory };
    }
    return { depth: parts.length, name: parts.length === 2 ? parts[1]! : '', isDirectory };
  };
}

// ─── Manifest and snapshot choice ─────────────────────────────────────────

export interface BackupManifest {
  formatVersion: number;
  /** Name of the database snapshot inside the archive */
  database: string;
  /** Version of the app that made the archive; only for messages */
  appVersion: string | null;
}

const APP_VERSION_PATTERN = /^[\w.+-]{1,64}$/;

/**
 * Parse and check manifest text. `snapshots` are the top-level snapshot names of the archive.
 * Throws `ArchiveRejection('invalid')` for a malformed manifest and `('newer')` for a manifest
 * format newer than this version understands (format 2).
 */
export function parseManifest(text: string, snapshots: readonly string[]): BackupManifest {
  let manifest: { formatVersion?: unknown; database?: unknown; appVersion?: unknown };
  try {
    manifest = JSON.parse(text);
  } catch (e) {
    throw new ArchiveRejection('invalid', 'Backup manifest is invalid', e);
  }
  if (typeof manifest !== 'object' || manifest === null) {
    throw new ArchiveRejection('invalid', 'Backup manifest is invalid');
  }
  const appVersion =
    typeof manifest.appVersion === 'string' && APP_VERSION_PATTERN.test(manifest.appVersion)
      ? manifest.appVersion
      : null;
  // The format version comes first: a newer format may well use other fields
  if (typeof manifest.formatVersion === 'number' && manifest.formatVersion > 2) {
    throw new ArchiveRejection(
      'newer',
      'Backup is from a newer version of Cornerstone',
      undefined,
      appVersion,
    );
  }
  const database = manifest.database;
  if (
    typeof manifest.formatVersion !== 'number' ||
    typeof database !== 'string' ||
    !BACKUP_SNAPSHOT_PATTERN.test(database) ||
    database.includes('/') ||
    database.includes('\\') ||
    !snapshots.includes(database)
  ) {
    throw new ArchiveRejection('invalid', 'Backup manifest is invalid');
  }
  return { formatVersion: manifest.formatVersion, database, appVersion };
}

/** Newest snapshot by name (the names carry a UTC timestamp); null when there is none. */
export function newestSnapshot(snapshots: readonly string[]): string | null {
  const sorted = snapshots.filter((s) => BACKUP_SNAPSHOT_PATTERN.test(s)).sort();
  return sorted.at(-1) ?? null;
}
