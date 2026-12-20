/**
 * Failure modes of the database check that a normal file system never produces (#2405):
 * a full disk reported by SQLite (SQLITE_FULL) and a failed switch out of WAL mode.
 *
 * better-sqlite3 is wrapped so a flag can make one call fail; everything else is the real
 * library. Services are imported after the mock is registered.
 */

import { createRequire } from 'node:module';
import type BetterSqlite3 from 'better-sqlite3';
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { disposableTempDir } from '../test-helpers/disposables.js';
import type { DisposableTempDir } from '../test-helpers/disposables.js';
import {
  backupArchive,
  lastMigrationTables,
  migratedDatabase,
  undoLastMigration,
} from '../test-helpers/backupArchives.js';
import type { AppConfig } from '../plugins/config.js';

const require = createRequire(import.meta.url);
const RealDatabase = require('better-sqlite3') as typeof BetterSqlite3;

const flags = { full: false, journal: false };
// Computed before the mock is registered: the first table of the newest migration
const LAST_TABLE_PATTERN = new RegExp(`CREATE TABLE[^;]*\\b${lastMigrationTables()[0]}\\b`, 'i');

class PatchedDatabase extends RealDatabase {
  override exec(sql: string): this {
    if (flags.full && LAST_TABLE_PATTERN.test(sql)) {
      throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' });
    }
    return super.exec(sql);
  }
  override pragma(source: string, options?: { simple?: boolean }): unknown {
    if (flags.journal && /journal_mode = DELETE/i.test(source)) {
      // The switch did not happen (the checkpoint on close failed): SQLite answers "wal"
      return 'wal';
    }
    return super.pragma(source, options);
  }
}

jest.unstable_mockModule('better-sqlite3', () => ({ default: PatchedDatabase }));
// The check of an uploaded database runs in a child process that does not exist under ts-jest:
// the in-process stand-in runs the same check, here on top of the patched library
jest.unstable_mockModule('./backupCheckRunner.js', async () =>
  (await import('../test-helpers/inProcessCheckRunner.js')).inProcessCheckRunner(),
);

const { prepareBackupDatabase } = await import('./backupDatabase.js');
const { ArchiveRejection } = await import('./backupArchive.js');
const { beginRestore, executeRestore } = await import('./backupService.js');
const { startServiceServer, send, waitFor } = await import('../test-helpers/uploadHarness.js');
const { isUploadInProgress } = await import('./backupUploadService.js');

let dir: DisposableTempDir;

/** A database that has one pending migration (the last one, whose table is dropped). */
const pending = (): Buffer => migratedDatabase((db) => undoLastMigration(db));

beforeEach(() => {
  dir = disposableTempDir('cornerstone-failure-modes-');
  flags.full = false;
  flags.journal = false;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  flags.full = false;
  flags.journal = false;
  jest.restoreAllMocks();
  dir[Symbol.dispose]();
});

describe('a full disk reported by SQLite (SQLITE_FULL)', () => {
  it('prepareBackupDatabase lets it through as it is, so callers can tell the user', () => {
    for (const untrusted of [false, true]) {
      const file = join(dir.path, `db-${untrusted}.db`);
      writeFileSync(file, pending());
      flags.full = true;
      let caught: unknown;
      try {
        prepareBackupDatabase(file, { untrusted });
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeDefined();
      expect(caught).not.toBeInstanceOf(ArchiveRejection);
      expect((caught as { code?: string }).code).toBe('SQLITE_FULL');
    }
  });

  it('an upload is answered with 507 BACKUP_UPLOAD_NO_SPACE and leaves nothing behind', async () => {
    const backupDir = join(dir.path, 'backups');
    mkdirSync(backupDir);
    const server = await startServiceServer({
      backupDir,
      backupUploadMaxSizeMb: 20480,
    } as AppConfig);
    try {
      flags.full = true;
      const result = await send(server.port, { body: backupArchive({ database: pending() }) });
      expect(result.status).toBe(507);
      expect(result.body?.code).toBe('BACKUP_UPLOAD_NO_SPACE');
      await waitFor(() => !isUploadInProgress());
      expect(readdirSync(backupDir)).toEqual([]);
    } finally {
      await server.close();
    }
  });
});

describe('a restore with a database that cannot be finished', () => {
  const UPLOAD_NAME = 'cornerstone-upload-2026-04-01T101500Z-created-2026-03-22T020000Z.tar.gz';
  const LOCAL_NAME = 'cornerstone-backup-2026-03-22T020000Z.tar.gz';

  function setup(name: string, database: Buffer) {
    const dataDir = join(dir.path, 'data');
    const backupDir = join(dir.path, 'backups');
    mkdirSync(dataDir);
    mkdirSync(backupDir);
    const dbPath = join(dataDir, 'cornerstone.db');
    const live = new RealDatabase(dbPath);
    live.exec(`CREATE TABLE items (v TEXT); INSERT INTO items VALUES ('live')`);
    writeFileSync(join(dataDir, 'notes.txt'), 'original notes');
    writeFileSync(join(backupDir, name), backupArchive({ database }));
    const config = {
      databaseUrl: dbPath,
      backupDir,
      backupUploadMaxSizeMb: 20480,
    } as AppConfig;
    const logger = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      flush: jest.fn(),
    };
    return { dataDir, backupDir, dbPath, live, config, logger };
  }

  async function runRestore(name: string, database: Buffer) {
    const env = setup(name, database);
    const exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const before = readdirSync(env.dataDir).sort();
    const notes = readFileSync(join(env.dataDir, 'notes.txt'), 'utf-8');
    await beginRestore(env.config, name);
    const failure = await executeRestore(
      drizzle(env.live),
      env.config,
      name,
      env.logger as never,
    ).catch((e: unknown) => e);
    return { env, exit, before, notes, failure };
  }

  it('keeps the data when the journal mode cannot be switched out of WAL', async () => {
    flags.journal = true;
    const { env, exit, before, notes, failure } = await runRestore(LOCAL_NAME, migratedDatabase());

    expect(failure).toMatchObject({
      code: 'RESTORE_FAILED',
      message: 'Backup database could not be upgraded',
    });
    expect(exit).not.toHaveBeenCalled();
    // Guards: swapping in a database that still has a -wal that the swap would not move
    expect(readdirSync(env.dataDir).sort()).toEqual(before);
    expect(readFileSync(join(env.dataDir, 'notes.txt'), 'utf-8')).toBe(notes);
    expect(env.live.open).toBe(true);
    expect(env.live.prepare('SELECT v FROM items').all()).toEqual([{ v: 'live' }]);
  });

  it('keeps the data for an uploaded archive as well', async () => {
    flags.journal = true;
    const { env, exit, before, failure } = await runRestore(UPLOAD_NAME, migratedDatabase());
    expect(failure).toMatchObject({ code: 'RESTORE_FAILED' });
    expect(exit).not.toHaveBeenCalled();
    expect(readdirSync(env.dataDir).sort()).toEqual(before);
  });

  it('answers a full disk with the free-space message and keeps the data', async () => {
    flags.full = true;
    const { env, exit, before, notes, failure } = await runRestore(LOCAL_NAME, pending());

    expect(failure).toMatchObject({
      code: 'RESTORE_FAILED',
      message: 'Not enough free disk space to restore this backup',
    });
    expect(exit).not.toHaveBeenCalled();
    expect(readdirSync(env.dataDir).sort()).toEqual(before);
    expect(readFileSync(join(env.dataDir, 'notes.txt'), 'utf-8')).toBe(notes);
    expect(existsSync(join(env.dataDir, '.restore-state.json'))).toBe(false);
    expect(env.live.open).toBe(true);
  });
});

describe('prepareBackupDatabase and the journal mode', () => {
  it('rejects with a fixed message when the switch to rollback-journal mode does not happen', () => {
    const file = join(dir.path, 'db.db');
    writeFileSync(file, migratedDatabase());
    flags.journal = true;
    let caught: unknown;
    try {
      prepareBackupDatabase(file, { untrusted: false });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ArchiveRejection);
    expect((caught as Error).message).toBe('Backup database could not be finalized');
  });
});
