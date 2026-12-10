/**
 * Runs the check of an uploaded database in a child process (ADR-042 §5).
 *
 * The child (`backupCheckChild.js`, compiled next to this file) gets an empty environment
 * except SQLITE_TMPDIR, the folder of the checked file as its working directory, no shell and
 * no stdio. The parent
 * - kills it with SIGKILL after `timeoutMs`, above `maxRssBytes` (polled from /proc, skipped
 *   where /proc does not exist), when the caller's signal aborts, and when the server exits;
 * - waits for the process to be gone (`close`) before it returns, so the caller may delete
 *   the folder;
 * - treats a crash, a signal or an unknown exit code as `invalid`, never as a server problem;
 * - fails closed: when the compiled script is missing, nothing is checked in-process.
 *
 * A local backup is not checked here; it stays in-process without a limit.
 */

import path from 'node:path';
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BackupFailedError } from '../errors/AppError.js';
import { ArchiveRejection } from './backupArchive.js';
import { CHECK_EXIT } from './backupCheckProtocol.js';

const MIB = 1024 * 1024;

/** The child's own time limit is ours plus this, so ours (with its log line) fires first */
const CHILD_GRACE_MS = 10_000;

/** Mutable so that tests can use stub scripts and short limits. */
export const backupCheckLimits = {
  timeoutMs: 120_000,
  maxRssBytes: 768 * MIB,
  rssPollMs: 100,
  /** Node's own heap limit for the child */
  nodeMaxOldSpaceMb: 256,
  /** The compiled entry script */
  scriptPath: fileURLToPath(new URL('./backupCheckChild.js', import.meta.url)),
};

/** The caller aborted (client left, shutdown): the child was killed. */
export class BackupCheckAbortedError extends Error {
  constructor() {
    super('Backup database check aborted');
    this.name = 'BackupCheckAbortedError';
  }
}

const liveChildren = new Set<ChildProcess>();

/** Kill every running check (server shutdown). */
export function killAllBackupChecks(): void {
  for (const child of liveChildren) child.kill('SIGKILL');
}
process.once('exit', killAllBackupChecks);

/**
 * Resident memory of a process in bytes (VmRSS of /proc/<pid>/status, in kB, so the page size
 * of the machine does not matter), or null where /proc does not exist.
 */
async function residentBytes(pid: number): Promise<number | null> {
  try {
    const status = await fs.readFile(`/proc/${pid}/status`, 'utf-8');
    const match = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
    return match ? Number(match[1]) * 1024 : null;
  } catch {
    return null;
  }
}

async function assertPlainFileWithoutSidecars(dbPath: string): Promise<void> {
  const stat = await fs.lstat(dbPath).catch(() => null);
  if (!stat || !stat.isFile()) {
    throw new ArchiveRejection('invalid', 'Backup database failed the integrity check');
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (
      await fs.lstat(dbPath + suffix).then(
        () => true,
        () => false,
      )
    ) {
      throw new ArchiveRejection('invalid', 'Backup database failed the integrity check');
    }
  }
}

export interface CheckOptions {
  /** Aborts the check: the child is killed and `BackupCheckAbortedError` is thrown */
  signal?: AbortSignal;
  /** One fixed message per event (timeout, memory limit); never the file's content */
  log?: (message: string) => void;
}

/**
 * Check, migrate and clean the uploaded database at `dbPath` in the child process. Resolves
 * when the file is ready; rejects with `ArchiveRejection` (`invalid` | `damaged` | `newer`),
 * a disk-full error (`code` ENOSPC), `BackupCheckAbortedError`, or `BackupFailedError` when the
 * check cannot run at all.
 */
export async function runUntrustedDatabaseCheck(
  dbPath: string,
  options: CheckOptions = {},
): Promise<void> {
  const limits = { ...backupCheckLimits };
  if (!existsSync(limits.scriptPath)) {
    throw new BackupFailedError('Backup database check is not available');
  }
  if (options.signal?.aborted) throw new BackupCheckAbortedError();

  const dir = path.dirname(dbPath);
  let child: ChildProcess;
  try {
    child = spawn(
      process.execPath,
      [
        `--max-old-space-size=${limits.nodeMaxOldSpaceMb}`,
        limits.scriptPath,
        dbPath,
        // The child gives up by itself a little after our own limit (see backupCheckChild.ts)
        String(limits.timeoutMs + CHILD_GRACE_MS),
      ],
      { cwd: dir, env: { SQLITE_TMPDIR: dir }, stdio: 'ignore', shell: false, windowsHide: true },
    );
  } catch (e) {
    throw new BackupFailedError('Backup database check could not be started', e);
  }
  liveChildren.add(child);

  let stopped: 'timeout' | 'memory' | 'aborted' | undefined;
  const kill = (why: 'timeout' | 'memory' | 'aborted'): void => {
    if (stopped) return;
    stopped = why;
    child.kill('SIGKILL');
  };
  const timer = setTimeout(() => {
    options.log?.('Backup database check timed out and was stopped');
    kill('timeout');
  }, limits.timeoutMs);
  let polling = false;
  const poller =
    typeof child.pid === 'number'
      ? setInterval(() => {
          if (polling || stopped || typeof child.pid !== 'number') return;
          polling = true;
          void residentBytes(child.pid).then((rss) => {
            polling = false;
            if (rss !== null && rss > limits.maxRssBytes) {
              options.log?.('Backup database check used too much memory and was stopped');
              kill('memory');
            }
          });
        }, limits.rssPollMs)
      : undefined;
  const onAbort = (): void => kill('aborted');
  options.signal?.addEventListener('abort', onAbort, { once: true });

  const outcome = await new Promise<{ code: number | null; spawnError?: unknown }>((resolve) => {
    child.on('error', (spawnError) => resolve({ code: null, spawnError }));
    child.once('close', (code) => resolve({ code }));
  });

  clearTimeout(timer);
  if (poller) clearInterval(poller);
  options.signal?.removeEventListener('abort', onAbort);
  liveChildren.delete(child);

  if (stopped === 'aborted') throw new BackupCheckAbortedError();
  if (outcome.spawnError !== undefined) {
    throw new BackupFailedError('Backup database check could not be started', outcome.spawnError);
  }
  if (stopped) {
    throw new ArchiveRejection('invalid', 'Backup database check was stopped');
  }
  switch (outcome.code) {
    case CHECK_EXIT.ok:
      await assertPlainFileWithoutSidecars(dbPath);
      return;
    case CHECK_EXIT.damaged:
      throw new ArchiveRejection('damaged', 'Backup database failed the integrity check');
    case CHECK_EXIT.newer:
      throw new ArchiveRejection('newer', 'Backup is from a newer version of Cornerstone');
    case CHECK_EXIT.noSpace:
      throw Object.assign(new Error('No space left for the backup database check'), {
        code: 'ENOSPC',
      });
    default:
      // invalid, a crash, a signal (out of memory) or an unknown code: all mean "not accepted"
      throw new ArchiveRejection('invalid', 'Backup database failed the integrity check');
  }
}
