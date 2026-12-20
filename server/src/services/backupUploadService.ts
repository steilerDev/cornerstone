/**
 * Backup upload (#2405, ADR-042 §3).
 *
 * The request body is the raw archive. It is checked while it arrives, in one pipeline:
 * count bytes, write to a temporary file, gunzip, parse tar. Only small chunks are in memory.
 * After the last byte only the database check remains. A refused upload leaves no file behind.
 *
 * The request is never piped and never iterated with `for await`: both destroy the request on
 * an early exit, which closes the socket, and the browser would report a network error instead
 * of the reason. The iterator below leaves the request alone. Node does not drain a body that
 * was read halfway, though, and a browser that is still sending does not read the response:
 * after any refusal `discardRequestBody` reads and drops the rest, bounded by a byte cap, a
 * time cap and the idle timeout, so the reason reaches the user quickly (also behind a proxy,
 * which keeps reading the client's body anyway).
 *
 * Messages are fixed strings: no paths, no archive content.
 */

import path from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createWriteStream, promises as fs, type WriteStream } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import zlib from 'node:zlib';
import * as tar from 'tar';
import type { EntryData } from 'tar';
import type { BackupMeta } from '@cornerstone/shared';
import type { AppConfig } from '../plugins/config.js';
import {
  AppError,
  BackupDamagedError,
  BackupFailedError,
  BackupInvalidError,
  BackupNewerVersionError,
  BackupUploadInProgressError,
  BackupUploadNoSpaceError,
  BackupUploadTooLargeError,
} from '../errors/AppError.js';
import {
  ArchiveRejection,
  createEntryChecker,
  entryLinkTarget,
  isDiskFullError,
  newestSnapshot,
  parseArchiveName,
  parseManifest,
  snapshotNameTime,
  uploadedBackupName,
} from './backupArchive.js';
import { BackupCheckAbortedError, runUntrustedDatabaseCheck } from './backupCheckRunner.js';
import { BACKUP_MANIFEST_FILE, BACKUP_SNAPSHOT_PATTERN } from './restoreSwap.js';

/** Temporary directory of a running upload, inside `BACKUP_DIR`. */
export const UPLOAD_TMP_PREFIX = '.cornerstone-upload-';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

/**
 * Mutable limits read at call time. Exported so tests can lower them without building
 * multi-gigabyte archives.
 */
export const uploadLimits = {
  /** Free space kept on the BACKUP_DIR volume */
  freeSpaceReserveBytes: 512 * MIB,
  /** The free space is checked again after this many received bytes */
  freeSpaceCheckIntervalBytes: 64 * MIB,
  /** Decompressed bytes allowed: ratio × compressed bytes so far + base */
  ratio: 100,
  ratioBaseBytes: GIB,
  maxEntries: 1_000_000,
  /** Database snapshots in the archive, together */
  maxDatabaseBytes: 2 * GIB,
  maxManifestBytes: 64 * 1024,
  idleTimeoutMs: 120_000,
  /** At most this many entries of database snapshots (a genuine archive has one) */
  maxSnapshotEntries: 16,
  /**
   * A slow client: once the grace period is over, fewer than `minBytesPerWindow` bytes in any
   * `rateWindowMs` aborts the upload. A sliding window, so a burst followed by a trickle does
   * not hide behind a good average.
   */
  minBytesPerWindow: 600 * 1024,
  rateWindowMs: 60_000,
  rateGraceMs: 5 * 60_000,
  rateCheckIntervalMs: 5_000,
  /** After a refusal, at most this many more body bytes are read and dropped ... */
  drainMaxBytes: 2 * GIB,
  /** ... for at most this long */
  drainMaxMs: 10 * 60_000,
};

let uploadInProgress = false;

/** True while an upload is being received (its own lock; backups and restores have theirs). */
export function isUploadInProgress(): boolean {
  return uploadInProgress;
}

/**
 * Read and drop what is left of a request body whose upload was refused, so that a client that
 * is still sending reaches the end of its request and reads the answer. Bounded: past the byte
 * cap or the time cap, or when no data arrives for the idle timeout, the connection is closed.
 */
function discardRequestBody(
  req: IncomingMessage,
  iterator: AsyncIterator<unknown> | undefined,
  limits: typeof uploadLimits,
): void {
  if (req.readableEnded || req.destroyed) return;
  const timer = setTimeout(() => req.destroy(), limits.drainMaxMs);
  timer.unref();
  const stop = (): void => clearTimeout(timer);
  req.once('end', stop);
  req.once('close', stop);
  // After the response has gone out, Node's keep-alive timeout (72 s in Fastify) takes the
  // place of this idle timeout for the socket; the byte and time caps apply either way
  req.setTimeout(limits.idleTimeoutMs, () => req.destroy());
  const start = (): void => {
    let dropped = 0;
    req.on('data', (chunk: Buffer) => {
      dropped += chunk.length;
      if (dropped > limits.drainMaxBytes) req.destroy();
    });
    req.resume();
  };
  // Release the iterator's own 'readable' hold on the stream first (it does not destroy it)
  if (iterator?.return) {
    void iterator.return().then(start, start);
  } else {
    start();
  }
}

/** The client went away before the upload was complete; nobody is left to answer. */
export class UploadAbortedError extends Error {
  constructor() {
    super('Upload aborted by the client');
    this.name = 'UploadAbortedError';
  }
}

export interface UploadRequest {
  /** The raw request (a Readable) */
  raw: IncomingMessage;
  /** Declared body size, or null when the client did not send one */
  contentLength: number | null;
  /** True once the client connection is gone */
  isClosed: () => boolean;
  /** Receives the fixed message of a stopped database check */
  log?: (message: string) => void;
}

function errorCode(e: unknown): string | undefined {
  return (e as { code?: string } | null)?.code;
}

/** Free bytes on the volume of `dir`. */
async function freeBytes(dir: string): Promise<number> {
  const { bavail, bsize, blocks } = await fs.statfs(dir);
  // A file system that reports no blocks (some network mounts) cannot be checked
  return blocks > 0 ? bavail * bsize : Number.POSITIVE_INFINITY;
}

/**
 * Receive, check and publish an uploaded backup.
 * Resolves with the new list entry; rejects with a typed AppError (nothing is left behind).
 */
export async function receiveBackupUpload(
  config: AppConfig,
  upload: UploadRequest,
  now: () => Date = () => new Date(),
): Promise<BackupMeta> {
  // 1. The lock is taken synchronously
  if (uploadInProgress) {
    throw new BackupUploadInProgressError();
  }
  uploadInProgress = true;

  const { raw: req, contentLength, isClosed } = upload;
  const maxBytes = config.backupUploadMaxSizeMb * MIB;
  const limits = { ...uploadLimits };
  let tmpDir: string | undefined;
  let archive: FileHandle | undefined;
  const gunzip = zlib.createGunzip();
  const parser = new tar.Parser({ strict: true });
  const openWrites = new Set<WriteStream>();
  let sawEntry = false;
  let appVersion: string | null = null;
  let iterator: AsyncIterator<unknown> | undefined;
  let rateTimer: NodeJS.Timeout | undefined;

  try {
    // 2. Cheap refusals before any byte is read
    if (contentLength !== null && contentLength > maxBytes) {
      throw new BackupUploadTooLargeError({ maxBytes });
    }
    try {
      await fs.mkdir(config.backupDir, { recursive: true, mode: 0o700 });
      tmpDir = path.join(config.backupDir, `${UPLOAD_TMP_PREFIX}${randomUUID()}`);
      await fs.mkdir(tmpDir, { mode: 0o700 });
    } catch (e) {
      throw new BackupFailedError('Backup directory could not be created or is not writable', e);
    }
    if ((await freeBytes(config.backupDir)) < limits.freeSpaceReserveBytes + (contentLength ?? 0)) {
      throw new BackupUploadNoSpaceError();
    }

    const archivePath = path.join(tmpDir, 'archive.tar.gz');
    try {
      archive = await fs.open(archivePath, 'wx', 0o600);
    } catch (e) {
      throw new BackupFailedError('Backup file could not be written', e);
    }

    // 3. Pipeline state. The first error of any stage wins and wakes every wait.
    let firstError: unknown;
    // Pending waits to wake when a stage fails. A long-lived promise raced against every chunk
    // would keep one reaction (and the chunk it resolved with) per call until it settles.
    const waiters = new Set<(e: unknown) => void>();
    const setError = (e: unknown): void => {
      if (firstError === undefined) {
        firstError = e;
        for (const wake of [...waiters]) wake(e);
        waiters.clear();
      }
    };
    const race = <T>(p: Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        if (firstError !== undefined) {
          p.catch(() => {});
          reject(firstError);
          return;
        }
        waiters.add(reject);
        p.then(
          (v) => {
            waiters.delete(reject);
            resolve(v);
          },
          (e: unknown) => {
            waiters.delete(reject);
            reject(e);
          },
        );
      });
    let entryCount = 0;
    let databaseBytes = 0;
    let manifestText: string | null = null;
    // snapshot name -> temp file; null for an empty snapshot, which has no file
    const snapshotFiles = new Map<string, string | null>();
    const seenTopLevel = new Set<string>();
    const writeDone: Promise<void>[] = [];
    const check = createEntryChecker();

    /** Where the body of the current entry goes; null for an entry that is only skipped. */
    interface BodySink {
      write: (data: Uint8Array) => void;
      end: () => void;
    }

    const onEntry = (entry: EntryData): BodySink | null => {
      entryCount += 1;
      if (entryCount > limits.maxEntries) {
        throw new ArchiveRejection('invalid', 'Backup archive has too many entries');
      }
      // Unknown entry types are skipped by node-tar without any other signal: refuse
      if (entry.ignore) {
        throw new ArchiveRejection('invalid', 'Backup archive entry type is not supported');
      }
      const info = check(entry.path, entry.type, entryLinkTarget(entry));
      sawEntry = true;
      if (info.depth !== 2 || info.isDirectory) return null;
      const isManifest = info.name === BACKUP_MANIFEST_FILE;
      const isSnapshot = BACKUP_SNAPSHOT_PATTERN.test(info.name);
      if (!isManifest && !isSnapshot) return null;
      // Counted before any stream exists: a million empty snapshot entries must cost nothing
      if (
        isSnapshot &&
        snapshotFiles.size >= limits.maxSnapshotEntries &&
        !seenTopLevel.has(info.name)
      ) {
        throw new ArchiveRejection('invalid', 'Backup archive has too many database entries');
      }
      if (seenTopLevel.has(info.name)) {
        throw new ArchiveRejection('invalid', 'Backup archive has duplicate entries');
      }
      seenTopLevel.add(info.name);

      if (isManifest) {
        if (entry.size > limits.maxManifestBytes) {
          throw new ArchiveRejection('invalid', 'Backup manifest is too large');
        }
        const chunks: Buffer[] = [];
        return {
          // A body part is a view into the input: copy what is kept
          write: (data) => void chunks.push(Buffer.from(data)),
          end: () => {
            manifestText = Buffer.concat(chunks).toString('utf-8');
          },
        };
      }

      databaseBytes += entry.size;
      if (databaseBytes > limits.maxDatabaseBytes) {
        throw new ArchiveRejection('invalid', 'Backup database is too large');
      }
      // The declared size must fit as well; the periodic check only sees what is written
      void freeBytes(config.backupDir).then(
        (free) => {
          if (free < limits.freeSpaceReserveBytes + entry.size) {
            setError(new BackupUploadNoSpaceError());
          }
        },
        () => {},
      );
      if (entry.size === 0) {
        // An empty database is no database: remember the name, create nothing
        snapshotFiles.set(info.name, null);
        return null;
      }
      const file = path.join(tmpDir!, `snapshot-${snapshotFiles.size}.db`);
      snapshotFiles.set(info.name, file);
      const out = createWriteStream(file, { flags: 'wx', mode: 0o600 });
      openWrites.add(out);
      out.once('close', () => openWrites.delete(out));
      out.on('error', setError);
      writeDone.push(
        new Promise<void>((resolve) => {
          out.on('close', resolve);
        }),
      );
      return {
        write: (data) => {
          if (!out.write(data)) {
            gunzip.pause();
            out.once('drain', () => gunzip.resume());
          }
        },
        end: () => void out.end(),
      };
    };

    // The parser is a state machine that does not read or decompress: it gets what comes out
    // of gunzip and is asked for events until it needs more
    let sink: BodySink | null = null;
    let parserDone: () => void = () => {};
    const parserEnded = new Promise<void>((resolve) => {
      parserDone = resolve;
    });
    const drainParser = (): void => {
      for (let event = parser.next(); event; event = parser.next()) {
        switch (event.type) {
          case 'entry':
            sink = onEntry(event.entry);
            break;
          case 'body':
            sink?.write(event.data);
            break;
          case 'entryEnd':
            sink?.end();
            sink = null;
            break;
          default:
            parserDone();
        }
      }
    };
    gunzip.on('error', setError);

    // gunzip -> parser, counting what comes out against the ratio limit
    let received = 0;
    let decompressed = 0;
    // The first 4 output bytes are held back until they are checked: a compressed stream
    // inside the gzip (gzip, zstd) would bypass the ratio count, however the output is chunked
    const head: Buffer[] = [];
    let headLength = 0;
    let headChecked = false;
    const refuseNested = (first: Buffer): void => {
      const gzip = first[0] === 0x1f && first[1] === 0x8b;
      const zstd = first[0] === 0x28 && first[1] === 0xb5 && first[2] === 0x2f && first[3] === 0xfd;
      if (gzip || zstd) {
        throw new ArchiveRejection('invalid', 'Backup archive is not a plain tar file');
      }
    };
    const feedParser = (buf: Buffer): void => {
      try {
        parser.push(buf);
        drainParser();
      } catch (e) {
        setError(e);
      }
    };
    gunzip.on('data', (buf: Buffer) => {
      if (firstError !== undefined) return;
      decompressed += buf.length;
      if (decompressed > limits.ratio * received + limits.ratioBaseBytes) {
        setError(new ArchiveRejection('invalid', 'Backup archive expands too much'));
        return;
      }
      if (!headChecked) {
        head.push(buf);
        headLength += buf.length;
        if (headLength < 4) return;
        headChecked = true;
        const first = Buffer.concat(head);
        head.length = 0;
        try {
          refuseNested(first);
        } catch (e) {
          setError(e);
          return;
        }
        feedParser(first);
        return;
      }
      feedParser(buf);
    });
    gunzip.once('end', () => {
      if (firstError !== undefined) return;
      // Fewer than 4 bytes came out: not a tar file, but let the parser say so
      if (!headChecked && headLength > 0) feedParser(Buffer.concat(head));
      try {
        parser.end();
        drainParser();
      } catch (e) {
        setError(e);
      }
    });

    // Idle timeout: a stalled client must not hold the lock
    req.setTimeout(limits.idleTimeoutMs, () => req.destroy());

    // A client that only trickles bytes would hold the upload lock for ever: the idle timeout
    // sees data every few minutes, so also demand a minimum number of bytes in every sliding
    // window once the grace period is over
    const startedAt = Date.now();
    const samples: { at: number; bytes: number }[] = [{ at: startedAt, bytes: 0 }];
    rateTimer = setInterval(() => {
      const now = Date.now();
      samples.push({ at: now, bytes: received });
      // Keep one sample at or before the start of the window
      while (samples.length > 2 && samples[1]!.at <= now - limits.rateWindowMs) samples.shift();
      const windowStart = samples[0]!;
      if (
        now - startedAt > limits.rateGraceMs &&
        now - windowStart.at >= limits.rateWindowMs &&
        received - windowStart.bytes < limits.minBytesPerWindow
      ) {
        req.destroy();
      }
    }, limits.rateCheckIntervalMs);
    rateTimer.unref();

    let lastSpaceCheck = 0;
    iterator = req.iterator({ destroyOnReturn: false });
    try {
      for (;;) {
        const next = await race(iterator.next());
        if (next.done) break;
        const chunk = next.value as Buffer;
        received += chunk.length;
        if (received > maxBytes) {
          throw new BackupUploadTooLargeError({ maxBytes });
        }
        if (received - lastSpaceCheck >= limits.freeSpaceCheckIntervalBytes) {
          lastSpaceCheck = received;
          if ((await freeBytes(config.backupDir)) < limits.freeSpaceReserveBytes) {
            throw new BackupUploadNoSpaceError();
          }
        }
        await race(archive.writeFile(chunk));
        if (!gunzip.write(chunk)) {
          await race(once(gunzip, 'drain'));
        }
      }
    } catch (e) {
      // Leave the request alone (see the file comment); only unwind our own state
      if (isClosed() && !(e instanceof ArchiveRejection) && !isDiskFullError(e)) {
        throw new UploadAbortedError();
      }
      throw e;
    }
    req.setTimeout(0);
    clearInterval(rateTimer);

    gunzip.end();
    await race(parserEnded);
    await race(Promise.all(writeDone));
    if (firstError !== undefined) throw firstError;
    if ((await archive.stat()).size !== received) {
      throw new BackupFailedError('Backup file could not be written');
    }
    await archive.sync();
    await archive.close();
    archive = undefined;

    // 8. Manifest and snapshot choice (restore uses the same rules)
    if (!sawEntry) {
      throw new ArchiveRejection('invalid', 'Backup archive is empty');
    }
    const snapshotNames = [...snapshotFiles.keys()];
    let database: string | null;
    if (manifestText !== null) {
      try {
        const manifest = parseManifest(manifestText, snapshotNames);
        database = manifest.database;
        appVersion = manifest.appVersion;
      } catch (e) {
        if (e instanceof ArchiveRejection) appVersion = e.appVersion;
        throw e;
      }
    } else {
      // A v1 archive has no manifest; its original file name is unknown, so the newest wins
      database = newestSnapshot(snapshotNames);
    }
    if (database === null) {
      throw new ArchiveRejection('invalid', 'Backup archive contains no database');
    }
    const databaseFile = snapshotFiles.get(database);
    if (!databaseFile) {
      throw new ArchiveRejection('invalid', 'Backup archive contains no database');
    }
    // The check runs in a child process that is killed on a time or memory limit, when the
    // client leaves and when the server exits (ADR-042 §5)
    const abort = new AbortController();
    const onSocketClose = (): void => abort.abort();
    req.socket?.once('close', onSocketClose);
    try {
      await runUntrustedDatabaseCheck(databaseFile, { signal: abort.signal, log: upload.log });
    } catch (e) {
      if (e instanceof BackupCheckAbortedError) throw new UploadAbortedError();
      throw e;
    } finally {
      req.socket?.off('close', onSocketClose);
    }

    // 10. Cancel while checking: yield so a closed connection is noticed
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (isClosed()) throw new UploadAbortedError();

    // 11. Publish under a server-made name
    const uploadedAt = now();
    const snapshotTime = snapshotNameTime(database);
    const createdAt =
      snapshotTime !== null && new Date(snapshotTime).getTime() <= uploadedAt.getTime()
        ? new Date(snapshotTime)
        : uploadedAt;
    const sizeBytes = received;
    // The upload lock keeps anything else from taking a name between the check and the rename;
    // link() would refuse an existing name atomically but fails on exFAT/FAT and some mounts
    let finalName = '';
    let stamp = new Date(Math.floor(uploadedAt.getTime() / 1000) * 1000);
    for (let attempt = 0; attempt < 100 && finalName === ''; attempt += 1) {
      const candidate = uploadedBackupName(stamp, createdAt);
      const taken = await fs
        .access(path.join(config.backupDir, candidate))
        .then(() => true)
        .catch((e: unknown) => {
          if (errorCode(e) === 'ENOENT') return false;
          throw new BackupFailedError('Backup file could not be saved', e);
        });
      if (taken) {
        stamp = new Date(stamp.getTime() + 1000);
      } else {
        finalName = candidate;
      }
    }
    if (finalName === '') {
      throw new BackupFailedError('Backup file could not be saved');
    }
    try {
      await fs.rename(archivePath, path.join(config.backupDir, finalName));
    } catch (e) {
      throw new BackupFailedError('Backup file could not be saved', e);
    }
    const parsed = parseArchiveName(finalName)!;
    return {
      filename: finalName,
      createdAt: parsed.createdAt,
      sizeBytes,
      source: 'upload',
      uploadedAt: parsed.uploadedAt,
    };
  } catch (e) {
    // Whatever refused the upload, a client that is still sending must get to read why
    if (!(e instanceof UploadAbortedError)) discardRequestBody(req, iterator, limits);
    throw toAppError(e, sawEntry, appVersion);
  } finally {
    // 12. Nothing stays behind
    if (rateTimer) clearInterval(rateTimer);
    gunzip.destroy();
    // Let every snapshot file settle (closed) before the directory goes, so a late open
    // cannot create a file after the removal started
    await Promise.all(
      [...openWrites].map(
        (out) =>
          new Promise<void>((resolve) => {
            if (out.closed) {
              resolve();
              return;
            }
            out.once('close', () => resolve());
            out.destroy();
          }),
      ),
    );
    if (archive) await archive.close().catch(() => {});
    if (tmpDir) {
      await fs
        .rm(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        .catch(() => {});
    }
    uploadInProgress = false;
  }
}

/** Map a pipeline, file system or check failure to the error the client gets. */
function toAppError(e: unknown, sawEntry: boolean, appVersion: string | null): unknown {
  if (e instanceof AppError || e instanceof UploadAbortedError) return e;
  if (e instanceof ArchiveRejection) {
    switch (e.reason) {
      case 'damaged':
        return new BackupDamagedError();
      case 'newer':
        return new BackupNewerVersionError({
          backupVersion: appVersion,
          currentVersion: process.env.APP_VERSION ?? null,
        });
      default:
        return new BackupInvalidError();
    }
  }
  const code = errorCode(e);
  if (isDiskFullError(e)) return new BackupUploadNoSpaceError();
  const tarCode = (e as { tarCode?: string } | null)?.tarCode;
  if (tarCode !== undefined || (typeof code === 'string' && /^(Z_|TAR_)/.test(code))) {
    // Not a gzip or tar file at all, or cut off / altered after it started well
    return sawEntry ? new BackupDamagedError() : new BackupInvalidError();
  }
  if (code === 'ECONNRESET' || (e instanceof Error && e.message === 'aborted')) {
    return new BackupDamagedError();
  }
  return new BackupFailedError('Backup file could not be written', e);
}
