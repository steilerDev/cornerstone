/**
 * Tests for backupCheckRunner.ts (#2405, ADR-042 §5): the child process of the uploaded-database
 * check. Under ts-jest the compiled `backupCheckChild.js` does not exist, so every test points
 * `backupCheckLimits.scriptPath` at a small stub script that behaves in the way under test.
 * The check itself (`prepareBackupDatabase`) has its own tests.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import fs from 'node:fs';
import { join } from 'node:path';
import { disposableTempDir } from '../test-helpers/disposables.js';
import type { DisposableTempDir } from '../test-helpers/disposables.js';
import { ArchiveRejection } from './backupArchive.js';
import { CHECK_EXIT } from './backupCheckProtocol.js';
import {
  BackupCheckAbortedError,
  backupCheckLimits,
  killAllBackupChecks,
  runUntrustedDatabaseCheck,
} from './backupCheckRunner.js';

const DEFAULT_LIMITS = { ...backupCheckLimits };

let dir: DisposableTempDir;
let scripts: DisposableTempDir;
let dbPath: string;
let n = 0;

/** Write a stub script and point the runner at it. */
function stub(body: string): string {
  n += 1;
  const file = join(scripts.path, `stub-${n}.mjs`);
  writeFileSync(file, body);
  backupCheckLimits.scriptPath = file;
  return file;
}

/** A stub that records its pid next to the database, then runs `body`. */
const withPid = (body: string): string =>
  `import { writeFileSync } from 'node:fs'; writeFileSync('child.pid', String(process.pid)); ${body}`;

const pidOf = (): number => Number(readFileSync(join(dir.path, 'child.pid'), 'utf-8'));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function outcome(promise: Promise<void>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (e: unknown) => e,
  );
}

beforeEach(() => {
  dir = disposableTempDir('cornerstone-check-runner-');
  scripts = disposableTempDir('cornerstone-check-stubs-');
  dbPath = join(dir.path, 'upload.db');
  writeFileSync(dbPath, 'the database stays as the stub leaves it');
  Object.assign(backupCheckLimits, DEFAULT_LIMITS);
});

afterEach(() => {
  killAllBackupChecks();
  Object.assign(backupCheckLimits, DEFAULT_LIMITS);
  delete process.env.CORNERSTONE_TEST_SECRET;
  jest.restoreAllMocks();
  dir[Symbol.dispose]();
  scripts[Symbol.dispose]();
});

describe('exit codes', () => {
  it('resolves for exit 0 when the database file is still a plain file', async () => {
    stub('process.exit(0);');
    await expect(runUntrustedDatabaseCheck(dbPath)).resolves.toBeUndefined();
  });

  it.each([
    [CHECK_EXIT.invalid, 'invalid', 'Backup database failed the integrity check'],
    [CHECK_EXIT.damaged, 'damaged', 'Backup database failed the integrity check'],
    [CHECK_EXIT.newer, 'newer', 'Backup is from a newer version of Cornerstone'],
  ])('maps exit %i to a %s rejection with a fixed message', async (code, reason, message) => {
    stub(`process.exit(${code});`);
    const error = (await outcome(runUntrustedDatabaseCheck(dbPath))) as ArchiveRejection;
    expect(error).toBeInstanceOf(ArchiveRejection);
    expect(error.reason).toBe(reason);
    expect(error.message).toBe(message);
  });

  it('maps exit 23 to a disk-full error (code ENOSPC)', async () => {
    stub(`process.exit(${CHECK_EXIT.noSpace});`);
    const error = (await outcome(runUntrustedDatabaseCheck(dbPath))) as { code?: string };
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('ENOSPC');
  });

  it.each([1, 2, 99, 255])(
    'treats the unknown exit code %i as invalid, never as a server error',
    async (code) => {
      stub(`process.exit(${code});`);
      const error = (await outcome(runUntrustedDatabaseCheck(dbPath))) as ArchiveRejection;
      expect(error).toBeInstanceOf(ArchiveRejection);
      expect(error.reason).toBe('invalid');
    },
  );

  it('treats an uncaught exception in the child as invalid', async () => {
    stub(`throw new Error('boom from the child');`);
    const error = (await outcome(runUntrustedDatabaseCheck(dbPath))) as ArchiveRejection;
    expect(error).toBeInstanceOf(ArchiveRejection);
    expect(error.reason).toBe('invalid');
    // Nothing the child printed travels back
    expect(String(error.message)).not.toContain('boom');
  });

  it('ignores everything the child writes to stdout and stderr', async () => {
    stub(
      `process.stdout.write('SECRET-STDOUT'); process.stderr.write('SECRET-STDERR'); process.exit(${CHECK_EXIT.damaged});`,
    );
    const error = (await outcome(runUntrustedDatabaseCheck(dbPath))) as ArchiveRejection;
    expect(error.reason).toBe('damaged');
    expect(JSON.stringify([error.message, error.cause])).not.toContain('SECRET');
  });
});

describe('a crash', () => {
  it('a signal (as from the kernel on a crash or on running out of memory) is invalid', async () => {
    stub(withPid(`process.kill(process.pid, 'SIGSEGV'); setInterval(() => {}, 1000);`));
    const error = (await outcome(runUntrustedDatabaseCheck(dbPath))) as ArchiveRejection;
    expect(error).toBeInstanceOf(ArchiveRejection);
    expect(error.reason).toBe('invalid');
    expect(alive(pidOf())).toBe(false);
  });

  it('SIGKILL from outside is invalid as well', async () => {
    stub(withPid(`process.kill(process.pid, 'SIGKILL');`));
    const error = (await outcome(runUntrustedDatabaseCheck(dbPath))) as ArchiveRejection;
    expect(error.reason).toBe('invalid');
  });
});

describe('the time limit', () => {
  it('kills a child that runs too long, says so once in the log, and has the process gone on return', async () => {
    backupCheckLimits.timeoutMs = 400;
    stub(withPid('setInterval(() => {}, 1000);'));
    const log = jest.fn();

    const started = Date.now();
    const error = (await outcome(runUntrustedDatabaseCheck(dbPath, { log }))) as ArchiveRejection;
    const elapsed = Date.now() - started;

    expect(error).toBeInstanceOf(ArchiveRejection);
    expect(error.reason).toBe('invalid');
    expect(error.message).toBe('Backup database check was stopped');
    expect(elapsed).toBeGreaterThanOrEqual(350);
    expect(elapsed).toBeLessThan(5000);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('Backup database check timed out and was stopped');
    // Guards: returning before the process is gone (the caller would delete a folder in use)
    expect(alive(pidOf())).toBe(false);
  });

  it('kills a child stuck in a busy loop that nothing in-process could interrupt', async () => {
    backupCheckLimits.timeoutMs = 300;
    stub(withPid('for (;;) {}'));
    const error = (await outcome(runUntrustedDatabaseCheck(dbPath))) as ArchiveRejection;
    expect(error.reason).toBe('invalid');
    expect(alive(pidOf())).toBe(false);
  });

  it('does not kill a child that finishes in time, and stops the timer', async () => {
    backupCheckLimits.timeoutMs = 5000;
    stub('process.exit(0);');
    const log = jest.fn();
    await runUntrustedDatabaseCheck(dbPath, { log });
    expect(log).not.toHaveBeenCalled();
  });
});

describe('the memory limit', () => {
  it('kills a child that grows beyond the limit, says so in the log, and has the process gone', async () => {
    backupCheckLimits.maxRssBytes = 150 * 1024 * 1024;
    backupCheckLimits.rssPollMs = 20;
    backupCheckLimits.timeoutMs = 30_000;
    stub(
      withPid(
        `const keep = []; for (;;) { keep.push(Buffer.alloc(16 * 1024 * 1024, 1)); await new Promise((r) => setTimeout(r, 5)); }`,
      ),
    );
    const log = jest.fn();

    const started = Date.now();
    const error = (await outcome(runUntrustedDatabaseCheck(dbPath, { log }))) as ArchiveRejection;

    expect(error).toBeInstanceOf(ArchiveRejection);
    expect(error.reason).toBe('invalid');
    expect(log).toHaveBeenCalledWith('Backup database check used too much memory and was stopped');
    // Far sooner than the time limit
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(alive(pidOf())).toBe(false);
  });
});

describe('abort', () => {
  it('kills the child when the signal aborts, throws the aborted error and has the process gone', async () => {
    stub(withPid('setInterval(() => {}, 1000);'));
    const abort = new AbortController();

    const running = outcome(runUntrustedDatabaseCheck(dbPath, { signal: abort.signal }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    const pid = pidOf();
    expect(alive(pid)).toBe(true);
    abort.abort();
    const error = await running;

    expect(error).toBeInstanceOf(BackupCheckAbortedError);
    expect(alive(pid)).toBe(false);
  });

  it('does not start a child when the signal is aborted already', async () => {
    stub(withPid('setInterval(() => {}, 1000);'));
    const abort = new AbortController();
    abort.abort();

    const error = await outcome(runUntrustedDatabaseCheck(dbPath, { signal: abort.signal }));

    expect(error).toBeInstanceOf(BackupCheckAbortedError);
    expect(existsSync(join(dir.path, 'child.pid'))).toBe(false);
  });

  it('aborted wins over a timeout that fires at the same time', async () => {
    backupCheckLimits.timeoutMs = 250;
    stub(withPid('setInterval(() => {}, 1000);'));
    const abort = new AbortController();
    const running = outcome(runUntrustedDatabaseCheck(dbPath, { signal: abort.signal }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    abort.abort();
    expect(await running).toBeInstanceOf(BackupCheckAbortedError);
  });
});

describe('server shutdown', () => {
  it('killAllBackupChecks stops every running child, and the checks end as not accepted', async () => {
    stub(withPid('setInterval(() => {}, 1000);'));
    const first = outcome(runUntrustedDatabaseCheck(dbPath));
    const otherDir = disposableTempDir('cornerstone-check-runner-b-');
    try {
      const otherDb = join(otherDir.path, 'other.db');
      writeFileSync(otherDb, 'x');
      const second = outcome(runUntrustedDatabaseCheck(otherDb));
      await new Promise((resolve) => setTimeout(resolve, 500));
      const pids = [pidOf(), Number(readFileSync(join(otherDir.path, 'child.pid'), 'utf-8'))];
      expect(pids.every(alive)).toBe(true);

      killAllBackupChecks();

      const errors = await Promise.all([first, second]);
      for (const error of errors) expect(error).toBeInstanceOf(ArchiveRejection);
      expect(pids.some(alive)).toBe(false);
    } finally {
      otherDir[Symbol.dispose]();
    }
  });

  it('is harmless when nothing is running', () => {
    expect(() => killAllBackupChecks()).not.toThrow();
  });
});

describe('fail closed', () => {
  it('does not check in the server process when the script is missing', async () => {
    backupCheckLimits.scriptPath = join(scripts.path, 'does-not-exist.js');
    const before = readFileSync(dbPath);

    const error = (await outcome(runUntrustedDatabaseCheck(dbPath))) as {
      code?: string;
      message: string;
    };

    expect(error).toMatchObject({
      code: 'BACKUP_FAILED',
      message: 'Backup database check is not available',
    });
    // Nothing touched the file, and no folder was added
    expect(readFileSync(dbPath).equals(before)).toBe(true);
    expect(readdirSync(dir.path)).toEqual(['upload.db']);
  });
});

describe('the child environment', () => {
  it('has nothing but SQLITE_TMPDIR, the folder of the file as its working directory, and no secrets', async () => {
    process.env.CORNERSTONE_TEST_SECRET = 'must-not-reach-the-child';
    process.env.DATABASE_URL = '/secret/place/cornerstone.db';
    stub(
      `import { writeFileSync } from 'node:fs'; writeFileSync('env.json', JSON.stringify({ env: process.env, cwd: process.cwd(), argv: process.argv.slice(2) })); process.exit(0);`,
    );
    try {
      await runUntrustedDatabaseCheck(dbPath);
    } finally {
      delete process.env.DATABASE_URL;
    }

    const seen = JSON.parse(readFileSync(join(dir.path, 'env.json'), 'utf-8')) as {
      env: Record<string, string>;
      cwd: string;
      argv: string[];
    };
    expect(Object.keys(seen.env)).toEqual(['SQLITE_TMPDIR']);
    expect(fs.realpathSync(seen.env.SQLITE_TMPDIR!)).toBe(fs.realpathSync(dir.path));
    expect(fs.realpathSync(seen.cwd)).toBe(fs.realpathSync(dir.path));
    expect(JSON.stringify(seen)).not.toContain('must-not-reach-the-child');
    expect(JSON.stringify(seen)).not.toContain('/secret/place');
    // The file, then the child's own deadline a little after the parent's (backupCheckChild.ts)
    expect(seen.argv[0]).toBe(dbPath);
    expect(Number(seen.argv[1])).toBeGreaterThan(backupCheckLimits.timeoutMs);
    expect(seen.argv).toHaveLength(2);
  });

  it("limits the heap of the child with Node's own flag", async () => {
    backupCheckLimits.nodeMaxOldSpaceMb = 64;
    stub(
      `import { writeFileSync } from 'node:fs'; import v8 from 'node:v8'; writeFileSync('heap.json', JSON.stringify(v8.getHeapStatistics().heap_size_limit)); process.exit(0);`,
    );
    await runUntrustedDatabaseCheck(dbPath);
    const limit = Number(readFileSync(join(dir.path, 'heap.json'), 'utf-8'));
    // 64 MB of old space plus the young generation: far below the default of about 2 GB
    expect(limit).toBeLessThan(400 * 1024 * 1024);
  });
});

describe('what is left behind', () => {
  it('after a killed check the folder holds only what the child made itself', async () => {
    backupCheckLimits.timeoutMs = 300;
    stub(withPid('setInterval(() => {}, 1000);'));
    await outcome(runUntrustedDatabaseCheck(dbPath));
    expect(readdirSync(dir.path).sort()).toEqual(['child.pid', 'upload.db']);
  });

  it.each(['-wal', '-shm', '-journal'])(
    'refuses a database that was left with a %s sidecar, although the child said ok',
    async (suffix) => {
      stub(
        `import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[2] + '${suffix}', 'x'); process.exit(0);`,
      );
      const error = (await outcome(runUntrustedDatabaseCheck(dbPath))) as ArchiveRejection;
      expect(error).toBeInstanceOf(ArchiveRejection);
      expect(error.reason).toBe('invalid');
    },
  );

  it('refuses a database that the child replaced by a symbolic link', async () => {
    writeFileSync(join(dir.path, 'elsewhere.db'), 'x');
    stub(
      `import { rmSync, symlinkSync } from 'node:fs'; rmSync(process.argv[2]); symlinkSync('elsewhere.db', process.argv[2]); process.exit(0);`,
    );
    const error = (await outcome(runUntrustedDatabaseCheck(dbPath))) as ArchiveRejection;
    expect(error.reason).toBe('invalid');
    void symlinkSync;
  });

  it('refuses a database that the child removed', async () => {
    stub(`import { rmSync } from 'node:fs'; rmSync(process.argv[2]); process.exit(0);`);
    const error = (await outcome(runUntrustedDatabaseCheck(dbPath))) as ArchiveRejection;
    expect(error.reason).toBe('invalid');
  });
});

describe('the server stays responsive', () => {
  it('the event loop keeps turning while a child is stuck in a busy loop', async () => {
    backupCheckLimits.timeoutMs = 1200;
    stub('for (;;) {}');
    let last = Date.now();
    let worstGap = 0;
    const ticker = setInterval(() => {
      const now = Date.now();
      worstGap = Math.max(worstGap, now - last);
      last = now;
    }, 10);
    try {
      await outcome(runUntrustedDatabaseCheck(dbPath));
    } finally {
      clearInterval(ticker);
    }
    // A check in this process would have blocked for the whole second
    expect(worstGap).toBeLessThan(400);
  });

  it('runs two checks at once without blocking each other', async () => {
    backupCheckLimits.timeoutMs = 600;
    stub('for (;;) {}');
    const otherDir = disposableTempDir('cornerstone-check-runner-c-');
    try {
      const otherDb = join(otherDir.path, 'other.db');
      writeFileSync(otherDb, 'x');
      const started = Date.now();
      await Promise.all([
        outcome(runUntrustedDatabaseCheck(dbPath)),
        outcome(runUntrustedDatabaseCheck(otherDb)),
      ]);
      // Sequential checks would need twice the limit
      expect(Date.now() - started).toBeLessThan(1150);
    } finally {
      otherDir[Symbol.dispose]();
    }
  });
});

describe('defaults', () => {
  it('has limits that are tight enough to matter and loose enough for a genuine file', () => {
    expect(DEFAULT_LIMITS.timeoutMs).toBeGreaterThanOrEqual(30_000);
    expect(DEFAULT_LIMITS.timeoutMs).toBeLessThanOrEqual(600_000);
    expect(DEFAULT_LIMITS.maxRssBytes).toBeGreaterThanOrEqual(256 * 1024 * 1024);
    expect(DEFAULT_LIMITS.scriptPath).toMatch(/backupCheckChild\.js$/);
    mkdirSync(join(dir.path, 'unused'));
  });
});
