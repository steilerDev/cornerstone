/**
 * Restore of an uploaded backup with the real check runner (#2405). Under ts-jest the compiled
 * child script does not exist, which is exactly the "script missing" case: the restore fails
 * closed, keeps the data, and the server log still names the real reason.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { FastifyBaseLogger } from 'fastify';
import { disposableTempDir } from '../test-helpers/disposables.js';
import type { DisposableTempDir } from '../test-helpers/disposables.js';
import { backupArchive } from '../test-helpers/backupArchives.js';
import type { AppConfig } from '../plugins/config.js';
import { beginRestore, createBackup, executeRestore, stopScheduler } from './backupService.js';
import { backupCheckLimits } from './backupCheckRunner.js';

const UPLOAD = 'cornerstone-upload-2026-04-01T101500Z-created-2026-03-22T020000Z.tar.gz';
const LOCAL = 'cornerstone-backup-2026-03-22T020000Z.tar.gz';
const DEFAULT_SCRIPT = backupCheckLimits.scriptPath;

describe('restore of an uploaded backup when the check script is missing', () => {
  let appData: DisposableTempDir;
  let backups: DisposableTempDir;
  let config: AppConfig;
  let live: BetterSqlite3.Database;
  let exitSpy: jest.SpiedFunction<typeof process.exit>;
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    flush: jest.fn(),
  };

  beforeEach(() => {
    appData = disposableTempDir('cornerstone-restore-check-data-');
    backups = disposableTempDir('cornerstone-restore-check-backups-');
    const dbPath = join(appData.path, 'cornerstone.db');
    config = {
      databaseUrl: dbPath,
      backupDir: join(backups.path, 'backups'),
      backupUploadMaxSizeMb: 20480,
      photoStoragePath: join(appData.path, 'photos'),
    } as AppConfig;
    mkdirSync(config.backupDir, { recursive: true });
    live = new BetterSqlite3(dbPath);
    live.exec(`CREATE TABLE items (v TEXT); INSERT INTO items VALUES ('live')`);
    writeFileSync(join(appData.path, 'notes.txt'), 'original notes');
    exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    jest.clearAllMocks();
    backupCheckLimits.scriptPath = join(backups.path, 'no-such-script.js');
  });

  afterEach(() => {
    backupCheckLimits.scriptPath = DEFAULT_SCRIPT;
    jest.restoreAllMocks();
    stopScheduler();
    if (live.open) live.close();
    appData[Symbol.dispose]();
    backups[Symbol.dispose]();
  });

  async function restore(name: string): Promise<unknown> {
    await beginRestore(config, name);
    return executeRestore(
      drizzle(live),
      config,
      name,
      logger as unknown as FastifyBaseLogger,
    ).catch((e: unknown) => e);
  }

  it('fails closed, keeps the data and the lock is free', async () => {
    writeFileSync(join(config.backupDir, UPLOAD), backupArchive());
    const before = readdirSync(appData.path).sort();

    const failure = await restore(UPLOAD);

    expect(failure).toMatchObject({ code: 'RESTORE_FAILED', statusCode: 500 });
    expect(exitSpy).not.toHaveBeenCalled();
    expect(readdirSync(appData.path).sort()).toEqual(before);
    expect(readFileSync(join(appData.path, 'notes.txt'), 'utf-8')).toBe('original notes');
    expect(live.prepare('SELECT v FROM items').all()).toEqual([{ v: 'live' }]);
    // The lock was released: a backup can be made at once
    await expect(createBackup(drizzle(live), config)).resolves.toMatchObject({ source: 'local' });
  });

  it('keeps its own message as the cause, so the server log names the real reason', async () => {
    writeFileSync(join(config.backupDir, UPLOAD), backupArchive());

    const failure = (await restore(UPLOAD)) as Error & { message: string; cause?: unknown };

    // The user sees a fixed text; the cause carries what happened (never archive content)
    expect(failure.message).not.toContain(config.backupDir);
    const causeText = String(
      (failure.cause as { message?: string } | undefined)?.message ?? failure.cause,
    );
    expect(causeText).toContain('Backup database check is not available');
  });

  it('does not use the script for a local backup, which is checked in the server process', async () => {
    writeFileSync(join(config.backupDir, LOCAL), backupArchive());

    const failure = await restore(LOCAL);

    expect(failure).toBeUndefined();
    expect(exitSpy).toHaveBeenCalledWith(0);
  });
});
