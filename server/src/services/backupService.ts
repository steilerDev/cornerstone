/**
 * Backup and restore service.
 *
 * EPIC-19: Backup and Restore Feature
 *
 * Handles creating, listing, deleting, and restoring database backups.
 * Manages automatic scheduled backups and retention policy enforcement.
 */

import path from 'node:path';
import { constants as fsConstants, promises as fs, type ReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import type { FileHandle } from 'node:fs/promises';
import * as tar from 'tar';
import cron, { type ScheduledTask } from 'node-cron';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type Database from 'better-sqlite3';
import type { AppConfig } from '../plugins/config.js';
import type { BackupMeta, BackupSchedulerStatus } from '@cornerstone/shared';
import {
  BackupInProgressError,
  BackupNotFoundError,
  RestoreFailedError,
  BackupFailedError,
} from '../errors/AppError.js';
import {
  ArchiveRejection,
  createEntryChecker,
  entryLinkTarget,
  isDiskFullError,
  localBackupName,
  newestSnapshot,
  parseArchiveName,
  parseManifest,
} from './backupArchive.js';
import { prepareBackupDatabase, stripSnapshot } from './backupDatabase.js';
import { runUntrustedDatabaseCheck } from './backupCheckRunner.js';
import { UPLOAD_TMP_PREFIX } from './backupUploadService.js';
import {
  BACKUP_MANIFEST_FILE,
  BACKUP_SNAPSHOT_PATTERN,
  PRE_RESTORE_PREFIX,
  RESTORE_STAGING_PREFIX,
  RESTORE_STATE_FILE,
  RESTORE_STATE_TMP,
  dbSidecars,
  finalizeSwap,
  isExcludedFromArchive,
  isRestoreReservedEntry,
  rollbackSwap,
  swapIntoDataDir,
  writeRestoreState,
  type RestoreState,
} from './restoreSwap.js';

/**
 * Extract the underlying better-sqlite3 Database instance from a Drizzle ORM wrapper.
 * The Drizzle wrapper augments the Database instance with a $client property.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Schema generic deliberately erased to accept any schema
function getClient(db: BetterSQLite3Database<any>): Database.Database {
  return (db as unknown as { $client: Database.Database }).$client;
}

/**
 * Singleton operation guard to prevent concurrent backups/restores.
 */
let operationInProgress = false;

/**
 * Cron task handle for scheduled backups (if configured).
 */
let cronTask: ScheduledTask | undefined;

/**
 * Generate a backup filename with UTC timestamp.
 * Format: cornerstone-backup-YYYY-MM-DDTHHMMSSZ.tar.gz
 */
export function generateBackupFilename(): string {
  return localBackupName(new Date());
}

/**
 * Parse a backup filename to extract the creation timestamp.
 * Returns the ISO 8601 datetime string or null if invalid.
 */
export function parseBackupFilename(filename: string): string | null {
  // Extract timestamp from format: cornerstone-backup-YYYY-MM-DDTHHMMSSZ.tar.gz
  const match = filename.match(
    /cornerstone-backup-(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})Z\.tar\.gz/,
  );
  if (!match) return null;

  const [, year, month, day, hours, minutes, seconds] = match;
  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}.000Z`;
}

/**
 * Validate that a filename is a local or an uploaded backup name and has no path traversal.
 */
export function validateBackupFilename(filename: string): boolean {
  // Reject if contains path separators (traversal attempt)
  if (filename.includes('/') || filename.includes('\\')) {
    return false;
  }
  return parseArchiveName(filename) !== null;
}

/**
 * List all backup archives in the backup directory.
 * Returns array sorted newest-first by creation timestamp.
 */
export async function listBackups(backupDir: string): Promise<BackupMeta[]> {
  try {
    const entries = await fs.readdir(backupDir, { withFileTypes: true });
    const backups: BackupMeta[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !validateBackupFilename(entry.name)) {
        continue;
      }

      const parsed = parseArchiveName(entry.name);
      if (!parsed) continue;

      const filePath = path.join(backupDir, entry.name);
      let stats;
      try {
        stats = await fs.stat(filePath);
      } catch (statErr) {
        // Deleted since readdir (retention, a delete request): not part of the list any more
        if ((statErr as { code?: string }).code === 'ENOENT') continue;
        throw statErr;
      }

      backups.push({
        filename: entry.name,
        createdAt: parsed.createdAt,
        sizeBytes: stats.size,
        source: parsed.source,
        uploadedAt: parsed.uploadedAt,
      });
    }

    // Sort newest-first by creation timestamp
    backups.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return backups;
  } catch (error) {
    // If directory doesn't exist yet, return empty list
    if ((error as unknown as { code: string }).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

/**
 * Create a backup of the database and associated files.
 *
 * Writes a v2 archive: a consistent snapshot of the live database (via SQLite's backup API),
 * a manifest naming that snapshot, and the rest of the data directory. The live database,
 * its WAL/SHM/journal sidecars, stray snapshots and restore-machinery entries are excluded.
 * Enforces retention policy by deleting oldest archives if count exceeds the limit.
 */
export async function createBackup(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Schema generic deliberately erased to accept any schema
  db: BetterSQLite3Database<any>,
  config: AppConfig,
): Promise<BackupMeta> {
  if (operationInProgress) {
    throw new BackupInProgressError();
  }

  operationInProgress = true;
  try {
    // Ensure backup directory exists and is writable
    const probeFile = path.join(config.backupDir, `.write-check-${Date.now()}`);
    try {
      await fs.mkdir(config.backupDir, { recursive: true, mode: 0o700 });
      await fs.writeFile(probeFile, '', { mode: 0o600 });
      await fs.unlink(probeFile);
    } catch (probeErr) {
      throw new BackupFailedError(
        'Backup directory could not be created or is not writable',
        probeErr,
      );
    }

    const filename = generateBackupFilename();
    const backupPath = path.join(config.backupDir, filename);
    const partialPath = path.join(config.backupDir, `.${filename.replace('.tar.gz', '.partial')}`);
    const dataDir = path.dirname(config.databaseUrl);
    const dbName = path.basename(config.databaseUrl);
    const archiveStem = filename.replace('.tar.gz', '');
    const snapshotName = `${archiveStem}.db`;
    const dbSnapshotPath = path.join(dataDir, snapshotName);
    // Matches BACKUP_SNAPSHOT_PATTERN: kept out of the archive and swept at startup
    const rawSnapshotPath = path.join(dataDir, `${archiveStem}.raw.db`);
    const manifestPath = path.join(dataDir, BACKUP_MANIFEST_FILE);

    const removeRawSnapshot = async (): Promise<void> => {
      for (const name of [
        path.basename(rawSnapshotPath),
        ...dbSidecars(path.basename(rawSnapshotPath)),
      ]) {
        await fs.rm(path.join(dataDir, name), { force: true }).catch(() => {});
      }
    };

    try {
      // Snapshot the live database with SQLite's backup API, then copy it without sessions:
      // a downloaded file must not contain usable session ids (ADR-042 §6)
      try {
        await getClient(db).backup(rawSnapshotPath);
        await fs.chmod(rawSnapshotPath, 0o600);
        await stripSnapshot(rawSnapshotPath, dbSnapshotPath);
      } catch (dbErr) {
        throw new BackupFailedError('Database snapshot failed', dbErr);
      }
      await removeRawSnapshot();

      try {
        await fs.writeFile(
          manifestPath,
          JSON.stringify({
            formatVersion: 2,
            database: snapshotName,
            createdAt: parseBackupFilename(filename),
            appVersion: process.env.APP_VERSION ?? null,
          }),
          { mode: 0o600 },
        );
      } catch (manifestErr) {
        throw new BackupFailedError('Backup archive could not be created', manifestErr);
      }

      // The photo trash (#2221) lives under the photo storage dir; skip it when that dir is
      // inside the data directory. Tar paths are cwd-relative: "<data dir name>/<rel>/.trash".
      const relPhotos = path.relative(dataDir, config.photoStoragePath);
      const trashArchivePath =
        relPhotos.startsWith('..') || path.isAbsolute(relPhotos)
          ? null
          : [path.basename(dataDir), ...relPhotos.split(path.sep).filter(Boolean), '.trash'].join(
              '/',
            );

      // Archive the data directory, excluding the live DB, its sidecars and restore artifacts.
      // In create, filter receives cwd-relative paths such as "data/x". The archive is written
      // under a hidden .partial name and renamed when complete, so a half-written file is
      // never listed, downloaded or restored.
      try {
        await tar.create(
          {
            gzip: true,
            file: partialPath,
            mode: 0o600,
            cwd: path.dirname(dataDir),
            filter: (p) => {
              const parts = p.split('/').filter(Boolean);
              if (trashArchivePath !== null) {
                const normalized = parts.join('/');
                if (
                  normalized === trashArchivePath ||
                  normalized.startsWith(`${trashArchivePath}/`)
                ) {
                  return false;
                }
              }
              return parts.length !== 2 || !isExcludedFromArchive(parts[1]!, dbName, snapshotName);
            },
          },
          [path.basename(dataDir)],
        );
        await fs.rename(partialPath, backupPath);
      } catch (tarErr) {
        await fs.unlink(partialPath).catch(() => {});
        throw new BackupFailedError('Backup archive could not be created', tarErr);
      }
    } finally {
      await removeRawSnapshot();
      await fs.unlink(dbSnapshotPath).catch(() => {});
      await fs.unlink(manifestPath).catch(() => {});
    }

    // Get metadata for the created backup
    const stats = await fs.stat(backupPath);
    const parsedName = parseArchiveName(filename)!;

    const backup: BackupMeta = {
      filename,
      createdAt: parsedName.createdAt,
      sizeBytes: stats.size,
      source: 'local',
      uploadedAt: null,
    };

    // Enforce retention policy: only local backups count and are deleted; uploads stay
    if (config.backupRetention) {
      const localBackups = (await listBackups(config.backupDir)).filter(
        (b) => b.source === 'local',
      );
      if (localBackups.length > config.backupRetention) {
        // Delete oldest archives to meet retention limit
        const toDelete = localBackups.slice(config.backupRetention);
        for (const oldBackup of toDelete) {
          await fs.unlink(path.join(config.backupDir, oldBackup.filename)).catch(() => {});
        }
      }
    }

    return backup;
  } finally {
    operationInProgress = false;
  }
}

/**
 * Delete a specific backup file.
 */
export async function deleteBackup(backupDir: string, filename: string): Promise<void> {
  if (!validateBackupFilename(filename)) {
    throw new BackupNotFoundError();
  }

  const filePath = path.join(backupDir, filename);

  try {
    await fs.unlink(filePath);
  } catch (error) {
    if ((error as unknown as { code: string }).code === 'ENOENT') {
      throw new BackupNotFoundError();
    }
    throw error;
  }
}

/** An open backup file ready to be streamed to a download. */
export interface OpenBackup {
  handle: FileHandle;
  sizeBytes: number;
}

/**
 * Open a backup for download. The name is validated, the file is opened without following
 * links and must be a regular file; the size comes from the open handle, so a delete or a
 * retention run during the download does not break it. Anything else is `BackupNotFoundError`.
 */
export async function openBackup(backupDir: string, filename: string): Promise<OpenBackup> {
  if (!validateBackupFilename(filename)) {
    throw new BackupNotFoundError();
  }
  let handle: FileHandle;
  try {
    handle = await fs.open(
      path.join(backupDir, filename),
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    );
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'ENOENT' || code === 'ELOOP') {
      throw new BackupNotFoundError();
    }
    throw error;
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) {
      throw new BackupNotFoundError();
    }
    return { handle, sizeBytes: stats.size };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

/**
 * Remove what an interrupted backup or upload left in the backup directory: hidden
 * `.cornerstone-backup-*.partial` files and `.cornerstone-upload-*` directories.
 * Never throws; problems are logged.
 */
export async function sweepBackupDir(backupDir: string, logger: FastifyBaseLogger): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(backupDir);
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') {
      logger.warn({ err: error }, 'Backup directory could not be checked for leftovers');
    }
    return;
  }
  for (const name of names) {
    const leftover =
      (name.startsWith('.cornerstone-backup-') && name.endsWith('.partial')) ||
      name.startsWith(UPLOAD_TMP_PREFIX);
    if (!leftover) continue;
    try {
      await fs.rm(path.join(backupDir, name), { recursive: true, force: true });
      logger.info('Removed a leftover of an interrupted backup or upload');
    } catch (error) {
      logger.warn(
        { err: error },
        'A leftover of an interrupted backup or upload could not be removed',
      );
    }
  }
}

/**
 * Validate a restore request and take the operation lock.
 * Runs before the HTTP reply so 404/409/500 errors reach the client.
 * On success the caller owns the lock and MUST call `executeRestore`, which releases it on failure.
 */
export async function beginRestore(config: AppConfig, filename: string): Promise<void> {
  if (!validateBackupFilename(filename)) {
    throw new BackupNotFoundError();
  }

  if (operationInProgress) {
    throw new BackupInProgressError();
  }

  // The same checks as a download: no symbolic link, a regular file, readable
  try {
    const { handle } = await openBackup(config.backupDir, filename);
    await handle.close().catch(() => {});
  } catch (error) {
    if (error instanceof BackupNotFoundError) throw error;
    throw new RestoreFailedError('Backup archive could not be read', error);
  }

  // Re-check after the await: another operation may have started meanwhile
  if (operationInProgress) {
    throw new BackupInProgressError();
  }
  operationInProgress = true;
}

/** Phase A failure carrying the path-free message surfaced as RestoreFailedError. */
class StageError extends Error {
  constructor(
    readonly userMessage: string,
    cause?: unknown,
  ) {
    super(userMessage, { cause });
  }
}

function flushLogger(logger: FastifyBaseLogger): void {
  (logger as { flush?: () => void }).flush?.();
}

/** Remove a staged file together with its SQLite sidecars. */
async function rmDbWithSidecars(dir: string, dbName: string): Promise<void> {
  for (const name of [dbName, ...dbSidecars(dbName)]) {
    await fs.rm(path.join(dir, name), { recursive: true, force: true });
  }
}

/** Default cap on archive entries a restore will extract. */
export const RESTORE_MAX_ENTRIES = 1_000_000;
/** Default free-space margin required on top of the extracted size. */
export const RESTORE_FREE_SPACE_MARGIN_BYTES = 64 * 1024 * 1024;
export const PER_ENTRY_OVERHEAD_BYTES = 4096; // filesystem block per file/dir

/**
 * Mutable limits read at call time by `preflightArchive`. Exported so tests can lower the entry
 * cap (e.g. `restoreLimits.maxEntries = 3`) without building a million-entry archive.
 */
export const restoreLimits = {
  maxEntries: RESTORE_MAX_ENTRIES,
  freeSpaceMarginBytes: RESTORE_FREE_SPACE_MARGIN_BYTES,
  /** Reading or extracting an archive that makes no progress for this long is failed */
  stallTimeoutMs: 120_000,
};

/**
 * Open a backup file for reading without following links (checked again here: the file may
 * change after `beginRestore`). The stream closes the handle when it ends or is destroyed.
 */
async function openArchiveStream(file: string): Promise<ReadStream> {
  const handle = await fs.open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  return handle.createReadStream();
}

/**
 * Fail an archive read that makes no progress for `restoreLimits.stallTimeoutMs`, so that a
 * restore never waits for ever (it holds the operation lock). Progress is bytes read from the
 * file or `touch()`: a slow disk with a large backup keeps going. On a stall the stream is
 * destroyed and `stalled` rejects; race the work against it.
 */
function watchStall(stream: ReadStream): {
  stalled: Promise<never>;
  touch: () => void;
  stop: () => void;
} {
  const stallMs = restoreLimits.stallTimeoutMs;
  let lastBytes = -1;
  let last = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setInterval(
      () => {
        if (stream.bytesRead !== lastBytes) {
          lastBytes = stream.bytesRead;
          last = Date.now();
        } else if (Date.now() - last > stallMs) {
          clearInterval(timer);
          stream.destroy();
          reject(new Error('Backup archive extraction made no progress'));
        }
      },
      Math.max(10, Math.min(1000, Math.floor(stallMs / 4))),
    );
    timer.unref();
  });
  stalled.catch(() => {});
  return {
    stalled,
    touch: () => {
      last = Date.now();
    },
    stop: () => clearInterval(timer),
  };
}

/**
 * The bytes of the tar inside a local backup: gunzipped when the file is gzip (what
 * `createBackup` writes), passed on as they are when it is a plain tar.
 */
async function* tarChunks(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const iterator = source[Symbol.asyncIterator]();
  const first = await iterator.next();
  if (first.done) return;
  const all = (async function* () {
    yield first.value;
    for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
      yield next.value;
    }
  })();
  if (first.value[0] !== 0x1f || first.value[1] !== 0x8b) {
    yield* all;
    return;
  }
  const gunzip = zlib.createGunzip();
  const input = Readable.from(all);
  input.on('error', (e) => gunzip.destroy(e));
  input.pipe(gunzip);
  try {
    yield* gunzip;
  } finally {
    input.destroy();
    gunzip.destroy();
  }
}

/**
 * Read the archive (nothing is written) and reject it when the entry count is excessive or the
 * data volume cannot hold the extracted size declared by the tar headers.
 */
async function preflightArchive(backupPath: string, dataDir: string): Promise<void> {
  let count = 0;
  let bytes = 0;
  const check = createEntryChecker();
  let rejected: unknown;
  let ended = false;
  const stream = await openArchiveStream(backupPath);
  const watch = watchStall(stream);
  try {
    // The parser is a state machine: give it input, ask for events until it needs more
    const parser = new tar.Parser({ strict: true });
    const drain = (): void => {
      for (let event = parser.next(); event; event = parser.next()) {
        if (event.type === 'end') ended = true;
        if (event.type !== 'entry') continue;
        const entry = event.entry;
        count += 1;
        bytes += entry.size ?? 0;
        // Unknown entry types are skipped by node-tar without any other signal: refuse
        if (entry.ignore) {
          rejected ??= new ArchiveRejection(
            'invalid',
            'Backup archive entry type is not supported',
          );
          continue;
        }
        try {
          check(entry.path, entry.type, entryLinkTarget(entry));
        } catch (e) {
          rejected ??= e;
        }
      }
    };
    await Promise.race([
      watch.stalled,
      (async () => {
        for await (const chunk of tarChunks(stream)) {
          parser.push(chunk);
          drain();
          watch.touch();
        }
        parser.end();
        drain();
      })(),
    ]);
  } catch (e) {
    throw new StageError('Backup archive could not be extracted', e);
  } finally {
    watch.stop();
    stream.destroy();
  }
  if (rejected !== undefined) {
    throw new StageError('Backup archive could not be extracted', rejected);
  }
  // A text file or an empty input gives no entries (and no end of archive)
  if (!ended || count === 0 || count > restoreLimits.maxEntries) {
    throw new StageError('Backup archive could not be extracted');
  }
  const required = bytes + count * PER_ENTRY_OVERHEAD_BYTES + restoreLimits.freeSpaceMarginBytes;
  const { bavail, bsize, blocks, ffree, files } = await fs.statfs(dataDir);
  // Every entry needs an inode, and the rest of the system needs some too: keep a margin of
  // the larger of 1000 and 5% of all. A file system that reports none (0) cannot be checked.
  if (ffree > 0 && count + Math.max(1000, Math.floor(files * 0.05)) > ffree) {
    throw new StageError('Not enough free disk space to restore this backup');
  }
  // A file system that reports no blocks (some network mounts) cannot be checked
  if (blocks > 0 && required > bavail * bsize) {
    throw new StageError('Not enough free disk space to restore this backup');
  }
}

/** Extract the archive into staging, rejecting unsafe or oddly shaped entries. */
async function extractToStaging(backupPath: string, staging: string): Promise<void> {
  const check = createEntryChecker();
  let layoutError = false;
  let failure: unknown;
  const stream = await openArchiveStream(backupPath);
  const watch = watchStall(stream);
  try {
    // Raced against the watchdog: an extraction that waits for ever is failed before the swap
    const extraction = tar.extract({
      input: stream,
      cwd: staging,
      strip: 1,
      // Not strict: strict mode stops at the first error, but cleanup must not race with
      // writes still running. Instead the first problem is recorded, filter then skips every
      // later entry, and tar settles before the restore fails (the originals are replaced
      // afterwards, so a failed write must fail it). The cause keeps its code (ENOSPC).
      onwarn: (code, message, data) => {
        failure ??= data instanceof Error ? data : new Error(`${code}: ${message}`);
      },
      preserveOwner: false,
      // Nothing needs the times; a failing utimes (CIFS, NFS) would abort a good restore.
      noMtime: true,
      // In extract, filter receives the pre-strip path (e.g. "data/x")
      filter: (p, entry) => {
        if (failure !== undefined || layoutError) return false;
        let info;
        try {
          info = check(p, entry.type, entryLinkTarget(entry));
        } catch {
          layoutError = true;
          return false;
        }
        // The archive's root directory entry itself is expected and carries nothing
        if (info.depth < 2) return false;
        // Owner-only, whatever the archive says (group and other bits, setuid): the data
        // directory is the app's alone, and a read-only directory must not block extraction.
        entry.mode = entry.type === 'Directory' ? 0o700 : 0o600;
        return true;
      },
    });
    extraction.catch(() => {});
    await Promise.race([extraction, watch.stalled]);
  } finally {
    watch.stop();
    stream.destroy();
  }
  if (failure !== undefined) {
    throw new StageError('Backup archive could not be extracted', failure);
  }
  if (layoutError) {
    throw new StageError('Backup archive could not be extracted');
  }
}

/** Map a database or manifest refusal to the path-free restore message. */
function toStageError(e: unknown): StageError {
  if (e instanceof StageError) return e;
  // The check could not run at all (e.g. the compiled script is missing): its own fixed
  // message, not "integrity check", so the log says what happened
  if (e instanceof BackupFailedError) return new StageError(e.message, e);
  if (isDiskFullError(e) || isDiskFullError((e as { cause?: unknown } | null)?.cause)) {
    return new StageError('Not enough free disk space to restore this backup', e);
  }
  if (e instanceof ArchiveRejection) {
    if (e.message === 'Backup database could not be finalized') {
      // Same wording as when the staged database cannot be upgraded
      return new StageError('Backup database could not be upgraded', e.cause ?? e);
    }
    if (e.reason === 'newer') {
      return new StageError('Backup is from a newer version of Cornerstone', e);
    }
    return new StageError(
      e.message === 'Backup manifest is invalid' ||
        e.message === 'Backup database could not be upgraded'
        ? e.message
        : 'Backup database failed the integrity check',
      e.cause ?? e,
    );
  }
  return new StageError('Backup database failed the integrity check', e);
}

/**
 * Pick the snapshot to restore (manifest, then v1 precedence) and normalize it to dbName.
 * An uploaded archive (`untrusted`) without a manifest takes its newest snapshot, as its
 * original file name is unknown; a bare database file is not accepted (R18).
 */
async function resolveStagedDatabase(
  staging: string,
  dbName: string,
  archiveStem: string,
  untrusted: boolean,
): Promise<void> {
  const entries = await fs.readdir(staging);
  const snapshots = entries.filter((e) => BACKUP_SNAPSHOT_PATTERN.test(e));
  let chosen: string;

  const manifestPath = path.join(staging, BACKUP_MANIFEST_FILE);
  if (entries.includes(BACKUP_MANIFEST_FILE)) {
    try {
      chosen = parseManifest(await fs.readFile(manifestPath, 'utf-8'), snapshots).database;
    } catch (e) {
      throw toStageError(e);
    }
  } else if (untrusted) {
    const newest = newestSnapshot(snapshots);
    if (newest === null) throw new StageError('Backup archive contains no database');
    chosen = newest;
  } else if (entries.includes(`${archiveStem}.db`)) {
    chosen = `${archiveStem}.db`;
  } else if (snapshots.length === 1) {
    chosen = snapshots[0]!;
  } else if (entries.includes(dbName)) {
    chosen = dbName;
  } else {
    throw new StageError('Backup archive contains no database');
  }

  if (chosen !== dbName) {
    await rmDbWithSidecars(staging, dbName);
    await fs.rename(path.join(staging, chosen), path.join(staging, dbName));
  }
  for (const snapshot of snapshots) {
    await fs.rm(path.join(staging, snapshot), { force: true });
  }
  await fs.rm(manifestPath, { force: true });
}

/**
 * Restore the app data directory from a backup archive, then exit the process.
 *
 * Phase A (async, database still open): extract into a staging directory inside the data
 * volume, resolve and validate the database. Any failure removes staging and rejects with
 * RestoreFailedError; the server keeps serving the old data.
 *
 * Phase B (synchronous): write the restore marker, close the database, move the current
 * contents aside and the staged contents in (the data directory itself is never renamed, as
 * it is typically a volume mount point). On failure the swap is rolled back and the process
 * exits 1; on success it exits 0 so the restarted process opens the restored data.
 *
 * Requires a prior successful `beginRestore`; releases the lock if the restore fails.
 */
export async function executeRestore(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Schema generic deliberately erased to accept any schema
  db: BetterSQLite3Database<any>,
  config: AppConfig,
  filename: string,
  logger: FastifyBaseLogger,
): Promise<void> {
  try {
    const backupPath = path.join(config.backupDir, filename);
    const dataDir = path.dirname(config.databaseUrl);
    const dbName = path.basename(config.databaseUrl);
    const archiveStem = filename.replace('.tar.gz', '');
    // An uploaded archive is untrusted input (ADR-042)
    const untrusted = parseArchiveName(filename)?.source === 'upload';
    const ts = Date.now();
    const stagingName = RESTORE_STAGING_PREFIX + ts;
    const preName = PRE_RESTORE_PREFIX + ts;
    const staging = path.join(dataDir, stagingName);

    // Phase A: stage and validate while the database stays open
    try {
      await fs.mkdir(staging, { mode: 0o700 });
      await preflightArchive(backupPath, dataDir);
      await extractToStaging(backupPath, staging);

      for (const entry of await fs.readdir(staging)) {
        if (isRestoreReservedEntry(entry)) {
          await fs.rm(path.join(staging, entry), { recursive: true, force: true });
        }
      }

      await resolveStagedDatabase(staging, dbName, archiveStem, untrusted);
      try {
        const stagedDb = path.join(staging, dbName);
        if (untrusted) {
          // An uploaded database is checked in a child process with a time and memory limit,
          // here in Phase A before the marker: startup recovery never starts it
          await runUntrustedDatabaseCheck(stagedDb, { log: (message) => logger.warn(message) });
        } else {
          prepareBackupDatabase(stagedDb, { untrusted: false });
        }
      } catch (e) {
        throw toStageError(e);
      }
    } catch (error) {
      await fs
        .rm(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        .catch(() => {});
      if (error instanceof StageError) {
        throw new RestoreFailedError(error.userMessage, error.cause ?? error);
      }
      throw new RestoreFailedError('Backup archive could not be extracted', error);
    }

    // Phase B: swap the contents of the data directory
    const state: RestoreState = {
      phase: 'moving-aside',
      staging: stagingName,
      preRestore: preName,
    };
    try {
      writeRestoreState(dataDir, state);
    } catch (error) {
      // Still Phase A semantics: database open, nothing moved
      await fs.rm(path.join(dataDir, RESTORE_STATE_FILE), { force: true }).catch(() => {});
      await fs.rm(path.join(dataDir, RESTORE_STATE_TMP), { force: true }).catch(() => {});
      await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
      throw new RestoreFailedError('Restore could not be started', error);
    }

    // Marker is durable; from here the restore is committed, so stop scheduled backups
    stopScheduler();
    try {
      getClient(db).close();
      swapIntoDataDir(dataDir, state);
    } catch (swapErr) {
      try {
        rollbackSwap(dataDir, state);
        logger.error(
          { err: swapErr, staging: stagingName, preRestore: preName },
          'Restore failed during the data swap; original data reinstated, exiting',
        );
      } catch (rbErr) {
        logger.error(
          {
            err: swapErr,
            rollbackErr: rbErr,
            staging: stagingName,
            preRestore: preName,
            phase: state.phase,
          },
          'Restore rollback failed; the restore marker was kept and startup recovery will finish the rollback',
        );
      }
      flushLogger(logger);
      process.exit(1);
      return;
    }

    try {
      finalizeSwap(dataDir, state);
    } catch (error) {
      logger.warn({ err: error }, 'Restore cleanup incomplete; startup recovery will finish it');
    }
    logger.info(
      { filename },
      'Restore completed; exiting so the restarted process opens the restored data',
    );
    flushLogger(logger);
    process.exit(0);
    return;
  } finally {
    operationInProgress = false;
  }
}

/**
 * Initialize the automatic backup scheduler if BACKUP_CADENCE is configured.
 *
 * Uses `cron.validateDetailed()` (node-cron 4.4+) to validate the cadence up front,
 * producing field-level error messages instead of relying on `cron.schedule` throwing.
 */
export function initScheduler(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Schema generic deliberately erased to accept any schema
  db: BetterSQLite3Database<any>,
  config: AppConfig,
  logger: FastifyInstance['log'],
): void {
  if (!config.backupCadence) {
    return;
  }

  const validation = cron.validateDetailed(config.backupCadence);
  if (!validation.valid) {
    const fieldErrors = validation.errors
      .map((fieldError) => `${fieldError.field}: ${fieldError.message}`)
      .join('; ');
    logger.error(
      `Invalid BACKUP_CADENCE expression "${config.backupCadence}" — automatic backups disabled. ${fieldErrors}`,
    );
    return;
  }

  try {
    cronTask = cron.schedule(
      config.backupCadence,
      async () => {
        logger.info('Starting scheduled backup...');
        try {
          await createBackup(db, config);
          logger.info('Scheduled backup completed successfully');
        } catch (error) {
          logger.error(error, 'Scheduled backup failed');
          // Rethrow so node-cron's runner records this execution as failed
          // (cronTask.lastRun().error) instead of always reporting success.
          throw error;
        }
      },
      {
        name: 'backup-scheduler',
        logger: {
          info: (message: string) => logger.info(message),
          warn: (message: string) => logger.warn(message),
          error: (message: string | Error, err?: Error) => logger.error(err ?? message),
          debug: (message: string | Error) => logger.debug(message),
        },
      },
    );

    logger.info(`Backup scheduler initialized with cadence: ${config.backupCadence}`);
  } catch (error) {
    logger.error(error, 'Failed to initialize backup scheduler');
  }
}

/**
 * Get the current status of the automatic backup scheduler.
 * Returns `enabled: false` with empty `nextRuns` when no cadence is configured,
 * or the configured cadence failed validation in `initScheduler`.
 */
export function getSchedulerStatus(): BackupSchedulerStatus {
  if (!cronTask) {
    return { enabled: false, lastRun: null, nextRuns: [] };
  }

  const last = cronTask.lastRun();
  const nextRuns = cronTask.getNextRuns(2).map((date) => date.toISOString());

  return {
    enabled: true,
    lastRun: last ? { timestamp: last.date.toISOString(), success: !last.error } : null,
    nextRuns,
  };
}

/**
 * Stop the automatic backup scheduler.
 */
export function stopScheduler(): void {
  if (cronTask) {
    cronTask.stop();
    cronTask = undefined;
  }
}
