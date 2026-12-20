/**
 * Tests for backupUploadService.ts (#2405, ADR-042 §3) over a real HTTP socket.
 *
 * Every refusal must leave the backup directory as it was, free the lock, and let the next
 * upload work at once (AC 12). All archives are synthetic and built in the test.
 */

import { jest, describe, it, expect, beforeEach, afterEach, afterAll } from '@jest/globals';
import fs, { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import net from 'node:net';
import zlib from 'node:zlib';
import { disposableTempDir } from '../test-helpers/disposables.js';
import type { DisposableTempDir } from '../test-helpers/disposables.js';
import {
  backupArchive,
  backupEntries,
  gzip,
  migratedDatabase,
  tarBytes,
  MANIFEST_NAME,
  PHOTO_ID,
  SNAPSHOT_NAME,
} from '../test-helpers/backupArchives.js';
import type { ServiceServer } from '../test-helpers/uploadHarness.js';
import type { AppConfig } from '../plugins/config.js';

// The service's check runs in a child process that does not exist under ts-jest: use the
// in-process stand-in (the runner itself has its own tests with stub scripts)
jest.unstable_mockModule('./backupCheckRunner.js', async () =>
  (await import('../test-helpers/inProcessCheckRunner.js')).inProcessCheckRunner(),
);
const { send, startSend, startServiceServer, waitFor } =
  await import('../test-helpers/uploadHarness.js');
const { listBackups } = await import('./backupService.js');
const { isUploadInProgress, uploadLimits, UPLOAD_TMP_PREFIX } =
  await import('./backupUploadService.js');

const DEFAULT_LIMITS = { ...uploadLimits };

let dir: DisposableTempDir;
let backupDir: string;
let server: ServiceServer;
let config: AppConfig;
let validArchive: Buffer;

function makeConfig(over: Partial<AppConfig> = {}): AppConfig {
  return { backupDir, backupUploadMaxSizeMb: 20480, ...over } as AppConfig;
}

async function start(
  over: Partial<AppConfig> = {},
  now?: () => Date,
  options: { keepAliveTimeout?: number } = {},
): Promise<void> {
  config = makeConfig(over);
  server = await startServiceServer(config, now, options);
}

beforeEach(async () => {
  dir = disposableTempDir('cornerstone-upload-svc-');
  backupDir = join(dir.path, 'backups');
  mkdirSync(backupDir, { recursive: true });
  validArchive ??= backupArchive();
  await start();
});

afterEach(async () => {
  jest.restoreAllMocks();
  Object.assign(uploadLimits, DEFAULT_LIMITS);
  await server.close();
  await waitFor(() => !isUploadInProgress());
  dir[Symbol.dispose]();
});

afterAll(() => {
  Object.assign(uploadLimits, DEFAULT_LIMITS);
});

/** Complete HTTP/1.1 responses (status line, headers, Content-Length body) in a byte stream. */
function parseResponses(data: Buffer): Array<{ status: number; body: string }> {
  const out: Array<{ status: number; body: string }> = [];
  let offset = 0;
  for (;;) {
    const end = data.indexOf('\r\n\r\n', offset);
    if (end === -1) return out;
    const head = data.subarray(offset, end).toString('latin1');
    const length = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? 0);
    const bodyStart = end + 4;
    if (data.length < bodyStart + length) return out;
    out.push({
      status: Number(/^HTTP\/1\.1 (\d{3})/.exec(head)?.[1]),
      body: data.subarray(bodyStart, bodyStart + length).toString('utf-8'),
    });
    offset = bodyStart + length;
  }
}

const dirListing = (): string[] => readdirSync(backupDir).sort();

/** Refusal with the exact code and status; nothing left behind; the next upload works at once. */
async function expectRefusal(
  body: Buffer,
  code: string | string[],
  status = 400,
  options: Partial<Parameters<typeof send>[1]> = {},
): Promise<Awaited<ReturnType<typeof send>>> {
  const before = dirListing();
  const result = await send(server.port, { body, ...options });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(status);
  if (Array.isArray(code)) expect(code).toContain(result.body?.code);
  else expect(result.body?.code).toBe(code);
  await waitFor(() => !isUploadInProgress());
  // Guards: a leftover temporary directory, a published file, or a leaked lock
  expect(dirListing()).toEqual(before);
  // The next upload runs under normal conditions
  jest.restoreAllMocks();
  Object.assign(uploadLimits, DEFAULT_LIMITS);
  const next = await send(server.port, { body: validArchive });
  expect(next.status).toBe(201);
  fs.unlinkSync(join(backupDir, next.body!.backup!.filename as string));
  expect(dirListing()).toEqual(before);
  return result;
}

describe('a valid upload', () => {
  it('is published under a server-made name with identical bytes and listed as an upload', async () => {
    const result = await send(server.port, { body: validArchive });

    expect(result.status).toBe(201);
    const backup = result.body!.backup!;
    expect(backup.filename).toMatch(
      /^cornerstone-upload-\d{4}-\d{2}-\d{2}T\d{6}Z-created-2026-03-22T020000Z\.tar\.gz$/,
    );
    expect(backup.source).toBe('upload');
    expect(backup.sizeBytes).toBe(validArchive.length);
    expect(backup.createdAt).toBe('2026-03-22T02:00:00.000Z');
    expect(typeof backup.uploadedAt).toBe('string');
    expect(readFileSync(join(backupDir, backup.filename as string)).equals(validArchive)).toBe(
      true,
    );
    expect(dirListing()).toEqual([backup.filename]);
    expect(await listBackups(backupDir)).toEqual([backup]);
    expect(isUploadInProgress()).toBe(false);
  });

  it('is published with owner-only access', async () => {
    const result = await send(server.port, { body: validArchive });
    const mode = fs.statSync(join(backupDir, result.body!.backup!.filename as string)).mode & 0o777;
    expect(mode & 0o077).toBe(0);
  });

  it('works without Content-Length (chunked)', async () => {
    const result = await send(server.port, { body: validArchive, chunked: true });
    expect(result.status).toBe(201);
    expect(result.body!.backup!.sizeBytes).toBe(validArchive.length);
  });

  it('works when the body arrives in tiny chunks', async () => {
    const result = await send(server.port, {
      body: validArchive,
      firstChunk: 1,
      chunkSize: 4096,
    });
    expect(result.status).toBe(201);
  });

  it('accepts a v1 archive without a manifest and uses its newest snapshot', async () => {
    const older = migratedDatabase();
    const body = gzip(
      tarBytes([
        { name: 'data/', type: '5' },
        { name: 'data/cornerstone-backup-2026-01-01T000000Z.db', data: older },
        { name: 'data/cornerstone-backup-2026-02-01T000000Z.db', data: migratedDatabase() },
      ]),
    );
    const result = await send(server.port, { body });
    expect(result.status).toBe(201);
    expect(result.body!.backup!.createdAt).toBe('2026-02-01T00:00:00.000Z');
  });

  it('refuses a raw database file without any snapshot name (a v1 archive of a bare cornerstone.db)', async () => {
    const body = gzip(
      tarBytes([
        { name: 'data/', type: '5' },
        { name: 'data/cornerstone.db', data: migratedDatabase() },
      ]),
    );
    await expectRefusal(body, 'BACKUP_INVALID');
  });

  it('uses the upload time as the creation time when the snapshot time lies in the future', async () => {
    const snapshot = 'cornerstone-backup-2999-01-01T000000Z.db';
    const result = await send(server.port, { body: backupArchive({ snapshot }) });
    expect(result.status).toBe(201);
    const created = new Date(result.body!.backup!.createdAt as string).getTime();
    expect(created).toBeLessThanOrEqual(Date.now());
  });

  it('uses the upload time as the creation time when the snapshot name has no valid time', async () => {
    const snapshot = 'cornerstone-backup-nonsense.db';
    const result = await send(server.port, { body: backupArchive({ snapshot }) });
    expect(result.status).toBe(201);
    expect(result.body!.backup!.createdAt).toBe(result.body!.backup!.uploadedAt);
  });

  it('keeps entries of the archive that the service does not need out of memory and out of the way', async () => {
    const body = backupArchive({
      extra: [
        { name: 'data/photos/', type: '5' },
        { name: 'data/photos/a.jpg', data: Buffer.alloc(300_000, 7) },
      ],
    });
    const result = await send(server.port, { body });
    expect(result.status).toBe(201);
    expect(dirListing()).toEqual([result.body!.backup!.filename]);
  });

  it('gives the same file twice as two separate entries (AC 14), also within one second', async () => {
    const fixed = new Date('2026-05-05T10:00:00.400Z');
    await server.close();
    await start({}, () => fixed);

    const first = await send(server.port, { body: validArchive });
    const second = await send(server.port, { body: validArchive });
    const third = await send(server.port, { body: validArchive });

    const names = [first, second, third].map((r) => r.body!.backup!.filename as string);
    expect(new Set(names).size).toBe(3);
    expect(names[0]).toContain('cornerstone-upload-2026-05-05T100000Z-created-');
    expect(names[1]).toContain('cornerstone-upload-2026-05-05T100001Z-created-');
    expect(names[2]).toContain('cornerstone-upload-2026-05-05T100002Z-created-');
    expect(dirListing()).toEqual([...names].sort());
    for (const name of names) {
      expect(readFileSync(join(backupDir, name)).equals(validArchive)).toBe(true);
    }
  });

  it('never replaces an existing backup that has the name it would take', async () => {
    const fixed = new Date('2026-05-05T10:00:00.000Z');
    await server.close();
    await start({}, () => fixed);
    const taken = 'cornerstone-upload-2026-05-05T100000Z-created-2026-03-22T020000Z.tar.gz';
    writeFileSync(join(backupDir, taken), 'older upload');

    const result = await send(server.port, { body: validArchive });

    expect(result.status).toBe(201);
    expect(readFileSync(join(backupDir, taken), 'utf-8')).toBe('older upload');
    expect(result.body!.backup!.filename).not.toBe(taken);
  });

  it('publishes without hard links (exFAT, FAT and some mounts refuse them): the file is renamed in', async () => {
    const link = jest
      .spyOn(fs.promises, 'link')
      .mockRejectedValue(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
    const rename = jest.spyOn(fs.promises, 'rename');

    const result = await send(server.port, { body: validArchive });

    expect(result.status).toBe(201);
    expect(link).not.toHaveBeenCalled();
    expect(rename).toHaveBeenCalledTimes(1);
    expect(dirListing()).toEqual([result.body!.backup!.filename]);
    expect(
      readFileSync(join(backupDir, result.body!.backup!.filename as string)).equals(validArchive),
    ).toBe(true);
  });

  it('fails with BACKUP_FAILED and leaves nothing behind when the final rename fails', async () => {
    jest
      .spyOn(fs.promises, 'rename')
      .mockRejectedValue(Object.assign(new Error(`EXDEV at ${backupDir}`), { code: 'EXDEV' }));
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(500);
    expect(result.body?.code).toBe('BACKUP_FAILED');
    expect(JSON.stringify(result.body)).not.toContain(dir.path);
    await waitFor(() => !isUploadInProgress());
    expect(dirListing()).toEqual([]);
  });

  it('creates the backup directory when it does not exist yet', async () => {
    fs.rmSync(backupDir, { recursive: true });
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(201);
    expect(existsSync(join(backupDir, result.body!.backup!.filename as string))).toBe(true);
  });

  it('fails with BACKUP_FAILED when the backup directory cannot be created', async () => {
    fs.rmSync(backupDir, { recursive: true });
    writeFileSync(backupDir, 'a file where the directory should be');
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(500);
    expect(result.body?.code).toBe('BACKUP_FAILED');
    // Fixed text: no path
    expect(result.body?.message).not.toContain(dir.path);
    expect(isUploadInProgress()).toBe(false);
  });
});

describe('refusals that are not a Cornerstone backup (BACKUP_INVALID)', () => {
  it('a text file', async () => {
    await expectRefusal(Buffer.from('this is not an archive at all '.repeat(50)), 'BACKUP_INVALID');
  });

  it('an empty body', async () => {
    await expectRefusal(Buffer.alloc(0), 'BACKUP_INVALID');
  });

  it('gzip around something that is not a tar', async () => {
    await expectRefusal(gzip(Buffer.from('plain text, not a tar '.repeat(100))), 'BACKUP_INVALID');
  });

  it('a gzip inside the gzip, even when the first chunk is a single byte', async () => {
    await expectRefusal(gzip(validArchive), 'BACKUP_INVALID', 400, { firstChunk: 1 });
  });

  it('a zstd stream inside the gzip', async () => {
    const zstd = Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.alloc(600, 1)]);
    await expectRefusal(gzip(zstd), 'BACKUP_INVALID', 400, { firstChunk: 1 });
  });

  it('a tar without any database', async () => {
    const body = gzip(
      tarBytes([
        { name: 'data/', type: '5' },
        { name: 'data/photos/a.jpg', data: 'photo' },
      ]),
    );
    await expectRefusal(body, 'BACKUP_INVALID');
  });

  it('a tar that holds only a root directory', async () => {
    await expectRefusal(gzip(tarBytes([{ name: 'data/', type: '5' }])), 'BACKUP_INVALID');
  });

  it('a tar with no entries at all', async () => {
    await expectRefusal(gzip(tarBytes([])), 'BACKUP_INVALID');
  });

  it.each([
    ['a symbolic link', { name: 'data/link', type: '2', linkname: '/etc/passwd' }],
    ['a hard link', { name: 'data/link', type: '1', linkname: `data/${SNAPSHOT_NAME}` }],
    ['a FIFO', { name: 'data/fifo', type: '6' }],
    ['a character device', { name: 'data/tty', type: '3' }],
    ['a block device', { name: 'data/disk', type: '4' }],
    ['a sparse file', { name: 'data/sparse', type: 'S', data: Buffer.alloc(512) }],
    ['an unknown entry type', { name: 'data/odd', type: 'Z', data: 'x' }],
    ['a path with ".." segments', { name: 'data/../escape.txt', data: 'x' }],
    ['an absolute path', { name: '/etc/escape.txt', data: 'x' }],
    ['a backslash in a name', { name: 'data\\escape.txt', data: 'x' }],
    ['a second top-level directory', { name: 'other/file.txt', data: 'x' }],
    ['a "." segment', { name: 'data/./x', data: 'x' }],
  ])('%s (refused, never skipped)', async (_label, entry) => {
    const body = gzip(tarBytes(backupEntries({ extra: [entry] })));
    await expectRefusal(body, 'BACKUP_INVALID');
  });

  describe('a link target and control characters in the scan (T1)', () => {
    const entry = (e: Record<string, unknown>) =>
      gzip(tarBytes(backupEntries({ extra: [e as never] })));

    it.each([
      // Strict tar refuses this by itself ("linkpath forbidden"), after the first valid entries
      [
        'a file with a link target in its header',
        { name: 'data/photos/a.jpg', data: 'x', linkname: 'data/elsewhere' },
      ],
      [
        'a file with a link target from a PAX header',
        { name: 'data/photos/a.jpg', data: 'x', pax: { linkpath: 'data/elsewhere' } },
      ],
      ['a path with a newline', { name: 'data/photos/a\nb.jpg', data: 'x' }],
      ['a path with an escape character', { name: 'data/photos/a\x1bb.jpg', data: 'x' }],
      ['a path with a carriage return', { name: 'data/photos/a\rb.jpg', data: 'x' }],
      [
        'a path with an escape character from a PAX header',
        { name: 'data/photos/ok.jpg', data: 'x', pax: { path: 'data/photos/a\x1bb.jpg' } },
      ],
      [
        'a directory with a link target',
        { name: 'data/photos/', type: '5', linkname: 'data/elsewhere' },
      ],
    ])('refuses %s', async (_label, e) => {
      // BACKUP_DAMAGED when strict tar stops the stream itself; never accepted
      await expectRefusal(entry(e), ['BACKUP_INVALID', 'BACKUP_DAMAGED']);
    });

    it('refuses a PAX link target and a PAX path with a control character as invalid, by our own check', async () => {
      await expectRefusal(
        entry({ name: 'data/photos/a.jpg', data: 'x', pax: { linkpath: 'data/elsewhere' } }),
        'BACKUP_INVALID',
      );
      await expectRefusal(
        entry({ name: 'data/photos/ok.jpg', data: 'x', pax: { path: 'data/photos/a\x1bb.jpg' } }),
        'BACKUP_INVALID',
      );
    });

    it('still accepts a genuine archive with a long path from a PAX header', async () => {
      const longName = `data/photos/${'a'.repeat(150)}.jpg`;
      const body = entry({ name: 'data/photos/short.jpg', data: 'x', pax: { path: longName } });
      const result = await send(server.port, { body });
      expect(result.status).toBe(201);
    });

    it('still accepts a genuine archive with spaces and unicode in a name', async () => {
      const body = entry({ name: 'data/photos/Küche final (1).jpg', data: 'x' });
      const result = await send(server.port, { body });
      expect(result.status).toBe(201);
    });
  });

  it('a manifest that is not JSON', async () => {
    await expectRefusal(backupArchive({ manifest: '{oops' }), 'BACKUP_INVALID');
  });

  it('a manifest that names a database that is not in the archive', async () => {
    const manifest = JSON.stringify({
      formatVersion: 2,
      database: 'cornerstone-backup-2020-01-01T000000Z.db',
    });
    await expectRefusal(backupArchive({ manifest }), 'BACKUP_INVALID');
  });

  it('a manifest that names a path', async () => {
    const manifest = JSON.stringify({ formatVersion: 2, database: '../cornerstone-backup-x.db' });
    await expectRefusal(backupArchive({ manifest }), 'BACKUP_INVALID');
  });

  it('two manifests', async () => {
    const body = gzip(
      tarBytes(
        backupEntries({
          extra: [{ name: `data/${MANIFEST_NAME}`, data: '{}' }],
        }),
      ),
    );
    await expectRefusal(body, 'BACKUP_INVALID');
  });

  it('two copies of the same snapshot', async () => {
    const body = gzip(
      tarBytes(
        backupEntries({ extra: [{ name: `data/${SNAPSHOT_NAME}`, data: migratedDatabase() }] }),
      ),
    );
    await expectRefusal(body, 'BACKUP_INVALID');
  });

  it('a database without a _migrations table', async () => {
    const database = migratedDatabase((db) => db.exec('DROP TABLE _migrations'));
    await expectRefusal(backupArchive({ database }), 'BACKUP_INVALID');
  });

  it('a database that is a virtual table in disguise', async () => {
    const database = migratedDatabase((db) => db.exec('CREATE VIRTUAL TABLE evil USING fts5(x)'));
    await expectRefusal(backupArchive({ database }), 'BACKUP_INVALID');
  });

  it('a database with a photo whose id is a path', async () => {
    const database = migratedDatabase((db) =>
      db.prepare('UPDATE photos SET id = ?').run('../../x'),
    );
    await expectRefusal(backupArchive({ database }), 'BACKUP_INVALID');
  });

  it('a database with a photo whose MIME type is not an image type we serve', async () => {
    const database = migratedDatabase((db) =>
      db.prepare('UPDATE photos SET mime_type = ?').run('text/html'),
    );
    await expectRefusal(backupArchive({ database }), 'BACKUP_INVALID');
  });

  it('a database that cannot be upgraded', async () => {
    const database = migratedDatabase((db) =>
      db.exec(`DELETE FROM _migrations WHERE name = (SELECT MAX(name) FROM _migrations)`),
    );
    await expectRefusal(backupArchive({ database }), 'BACKUP_INVALID');
  });

  it.each(['TRIGGER', 'VIEW'])(
    'a database with an object whose stored type is %s',
    async (type) => {
      const database = migratedDatabase((db) => {
        db.exec(
          type === 'TRIGGER'
            ? `CREATE TRIGGER evil AFTER INSERT ON users BEGIN SELECT 1; END`
            : `CREATE VIEW evil AS SELECT 1 AS x`,
        );
        db.unsafeMode(true);
        db.pragma('writable_schema = ON');
        db.prepare(`UPDATE sqlite_master SET type = ? WHERE name = 'evil'`).run(type);
        db.pragma('writable_schema = OFF');
      });
      await expectRefusal(backupArchive({ database }), 'BACKUP_INVALID');
    },
  );

  it('a database whose sessions table has the stored type TABLE', async () => {
    const database = migratedDatabase((db) => {
      db.unsafeMode(true);
      db.pragma('writable_schema = ON');
      db.prepare(`UPDATE sqlite_master SET type = 'TABLE' WHERE name = 'sessions'`).run();
      db.pragma('writable_schema = OFF');
    });
    await expectRefusal(backupArchive({ database }), 'BACKUP_INVALID');
  });

  it.each([
    ['a trigger', `CREATE TRIGGER evil AFTER INSERT ON users BEGIN SELECT 1; END`],
    ['a view', `CREATE VIEW evil_view AS SELECT 1 AS x`],
    ['a table', `CREATE TABLE evil_table (x TEXT)`],
    ['an index', `CREATE INDEX evil_index ON users (display_name)`],
  ])(
    'a database with an extra %s (nothing is dropped any more: it is refused)',
    async (_label, sql) => {
      const database = migratedDatabase((db) => db.exec(sql));
      await expectRefusal(backupArchive({ database }), 'BACKUP_INVALID');
    },
  );
});

describe('refusals of damaged files (BACKUP_DAMAGED)', () => {
  it('a truncated archive', async () => {
    await expectRefusal(
      validArchive.subarray(0, Math.floor(validArchive.length * 0.6)),
      'BACKUP_DAMAGED',
    );
  });

  it('an archive with one altered byte', async () => {
    const altered = Buffer.from(validArchive);
    const at = Math.floor(altered.length / 2);
    altered[at] = altered[at]! ^ 0xff;
    await expectRefusal(altered, 'BACKUP_DAMAGED');
  });

  it('an archive whose database is damaged', async () => {
    const database = migratedDatabase();
    const start = Math.floor(database.length / 2);
    database.fill(0xab, start, Math.min(database.length, start + 16384));
    await expectRefusal(backupArchive({ database }), 'BACKUP_DAMAGED');
  });
});

describe('refusals of newer backups (BACKUP_NEWER_VERSION)', () => {
  it('a database with a newer migration, naming both versions', async () => {
    const database = migratedDatabase((db) =>
      db.prepare(`INSERT INTO _migrations (name) VALUES ('9999_future.sql')`).run(),
    );
    const previous = process.env.APP_VERSION;
    process.env.APP_VERSION = '2.0.0';
    try {
      const result = await expectRefusal(backupArchive({ database }), 'BACKUP_NEWER_VERSION');
      expect(result.body?.details).toEqual({ backupVersion: '1.0.0', currentVersion: '2.0.0' });
    } finally {
      if (previous === undefined) delete process.env.APP_VERSION;
      else process.env.APP_VERSION = previous;
    }
  });

  it.each([3, 4, 99])('a manifest with formatVersion %i', async (formatVersion) => {
    const manifest = JSON.stringify({
      formatVersion,
      database: SNAPSHOT_NAME,
      appVersion: '9.1.0',
    });
    const result = await expectRefusal(backupArchive({ manifest }), 'BACKUP_NEWER_VERSION');
    expect(result.body?.details).toMatchObject({ backupVersion: '9.1.0' });
  });

  it('reports an unknown backup version as null when the manifest carries none or a bad one', async () => {
    for (const appVersion of [undefined, '<script>', 42]) {
      const manifest = JSON.stringify({ formatVersion: 3, database: SNAPSHOT_NAME, appVersion });
      const result = await expectRefusal(backupArchive({ manifest }), 'BACKUP_NEWER_VERSION');
      expect(result.body?.details).toMatchObject({ backupVersion: null });
    }
  });

  it('reports an unknown current version as null when the app version is not set', async () => {
    const previous = process.env.APP_VERSION;
    delete process.env.APP_VERSION;
    try {
      const manifest = JSON.stringify({ formatVersion: 3, database: SNAPSHOT_NAME });
      const result = await expectRefusal(backupArchive({ manifest }), 'BACKUP_NEWER_VERSION');
      expect(result.body?.details).toEqual({ backupVersion: null, currentVersion: null });
    } finally {
      if (previous !== undefined) process.env.APP_VERSION = previous;
    }
  });
});

describe('limits', () => {
  const MIB = 1024 * 1024;

  /** A well-formed archive of at least `bytes` that gzip cannot shrink (so the limit is what fires). */
  function incompressibleArchive(bytes: number): Buffer {
    return gzip(
      tarBytes(
        backupEntries({
          extra: [
            { name: 'data/photos/', type: '5' },
            { name: 'data/photos/noise.bin', data: randomBytes(bytes) },
          ],
        }),
      ),
    );
  }

  it('refuses a declared size over the limit before reading any byte (413 with maxBytes)', async () => {
    await server.close();
    await start({ backupUploadMaxSizeMb: 1 });
    const result = await expectRefusal(Buffer.alloc(16), 'BACKUP_UPLOAD_TOO_LARGE', 413, {
      declaredLength: 2 * MIB,
    });
    expect(result.body?.details).toEqual({ maxBytes: MIB });
  });

  it('refuses a body over the limit when there is no Content-Length', async () => {
    await server.close();
    await start({ backupUploadMaxSizeMb: 1 });
    const result = await expectRefusal(
      incompressibleArchive(3 * MIB),
      'BACKUP_UPLOAD_TOO_LARGE',
      413,
      {
        chunked: true,
      },
    );
    expect(result.body?.details).toEqual({ maxBytes: MIB });
  });

  it('answers an early refusal of a large body with the response, not a connection reset', async () => {
    await server.close();
    await start({ backupUploadMaxSizeMb: 1 });
    const body = Buffer.alloc(24 * MIB, 3);

    const result = await send(server.port, { body, chunkSize: 256 * 1024 });

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(413);
    expect(result.body?.code).toBe('BACKUP_UPLOAD_TOO_LARGE');
    await waitFor(() => !isUploadInProgress());
    expect(dirListing()).toEqual([]);
  });

  it('keeps one connection usable after an early refusal of a 100 MB body (the rest is drained)', async () => {
    // The limit fits the valid archive but not the first body
    await server.close();
    await start({ backupUploadMaxSizeMb: Math.ceil(validArchive.length / MIB) + 1 });
    const bodyBytes = 100 * MIB;
    const socket = net.connect(server.port, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    });
    let received = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
    });
    // Resolves when `count` complete HTTP responses are in `received`
    const responses = async (count: number): Promise<Array<{ status: number; body: string }>> => {
      await waitFor(() => parseResponses(received).length >= count, 20_000);
      return parseResponses(received);
    };
    const head = (length: number): string =>
      `POST /upload HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/gzip\r\nContent-Length: ${length}\r\nConnection: keep-alive\r\n\r\n`;

    // Request 1: a body far over the limit. The answer comes first, the sender keeps sending.
    socket.write(head(bodyBytes));
    const chunk = Buffer.alloc(MIB, 7);
    let sent = 0;
    while (sent < bodyBytes) {
      if (!socket.write(chunk)) await once(socket, 'drain');
      sent += chunk.length;
    }
    const first = (await responses(1))[0]!;
    expect(first.status).toBe(413);
    expect(JSON.parse(first.body).code).toBe('BACKUP_UPLOAD_TOO_LARGE');
    // Nothing was reset: the whole body went out on this socket
    expect(socket.destroyed).toBe(false);

    // Request 2 on the same socket: a valid upload
    socket.write(head(validArchive.length));
    socket.write(validArchive);
    const second = (await responses(2))[1]!;
    expect(second.status).toBe(201);
    expect(socket.destroyed).toBe(false);
    socket.destroy();
    await waitFor(() => !isUploadInProgress());
    expect(dirListing()).toHaveLength(1);
  });

  describe('bounded drain after a refusal', () => {
    interface Raw {
      socket: net.Socket;
      /** Complete responses read so far */
      responses: () => Array<{ status: number; body: string }>;
      /** True once the server has closed (or reset) the connection */
      closed: () => boolean;
      /** Body bytes written by this client so far */
      written: () => number;
    }

    /** A raw client: the request head with a declared body size, no body yet. */
    async function rawRequest(declared: number): Promise<Raw> {
      const socket = net.connect(server.port, '127.0.0.1');
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
      });
      let received = Buffer.alloc(0);
      let isClosed = false;
      let written = 0;
      socket.on('data', (c: Buffer) => {
        received = Buffer.concat([received, c]);
      });
      socket.on('error', () => {
        isClosed = true;
      });
      socket.on('close', () => {
        isClosed = true;
      });
      socket.on('end', () => {
        isClosed = true;
      });
      socket.write(
        `POST /upload HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/gzip\r\nContent-Length: ${declared}\r\nConnection: keep-alive\r\n\r\n`,
      );
      const raw: Raw = {
        socket,
        responses: () => parseResponses(received),
        closed: () => isClosed || socket.destroyed,
        written: () => written,
      };
      const write = socket.write.bind(socket);
      socket.write = ((chunk: unknown, ...rest: unknown[]) => {
        if (Buffer.isBuffer(chunk) && chunk.length < 1000 === false) written += chunk.length;
        return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
      }) as typeof socket.write;
      return raw;
    }

    /** Write `total` bytes in 256 KiB chunks until done or the connection is gone. */
    async function pump(raw: Raw, total: number): Promise<void> {
      const chunk = Buffer.alloc(256 * 1024, 5);
      let sent = 0;
      while (sent < total && !raw.closed()) {
        if (!raw.socket.write(chunk)) {
          // A reset or close while waiting is the point of some tests: not an error here
          await Promise.race([once(raw.socket, 'drain'), once(raw.socket, 'close')]).catch(
            () => {},
          );
        }
        sent += chunk.length;
      }
    }

    beforeEach(async () => {
      await server.close();
      await start({ backupUploadMaxSizeMb: 1 });
    });

    it('closes the connection after the byte cap, once the answer is out', async () => {
      uploadLimits.drainMaxBytes = MIB;
      const total = 200 * MIB;
      const raw = await rawRequest(total);

      await pump(raw, total);

      // The answer went out first (the client is not cut off blind) ...
      expect(raw.responses()[0]?.status).toBe(413);
      expect(JSON.parse(raw.responses()[0]!.body).code).toBe('BACKUP_UPLOAD_TOO_LARGE');
      // ... then the server stopped reading: far less than the whole body was accepted
      await waitFor(() => raw.closed(), 10_000);
      expect(raw.written()).toBeLessThan(total);
      await waitFor(() => !isUploadInProgress());
      expect(dirListing()).toEqual([]);
    });

    it('closes the connection after the time cap, also for a client that keeps sending slowly', async () => {
      uploadLimits.drainMaxMs = 300;
      const raw = await rawRequest(50 * MIB);
      await pump(raw, 2 * MIB);
      await waitFor(() => raw.responses().length > 0, 10_000);
      expect(raw.responses()[0]!.status).toBe(413);

      // A trickle keeps the idle timeout quiet; only the time cap can end this
      const trickle = setInterval(() => {
        if (!raw.closed()) raw.socket.write(Buffer.alloc(1024, 1));
      }, 30);
      try {
        await waitFor(() => raw.closed(), 10_000);
      } finally {
        clearInterval(trickle);
      }
      expect(raw.closed()).toBe(true);
    });

    it('closes the connection when the client stops sending (idle timeout), once the answer is out', async () => {
      uploadLimits.idleTimeoutMs = 250;
      // Without Node's keep-alive timeout, which replaces the socket timeout after the answer
      await server.close();
      await start({ backupUploadMaxSizeMb: 1 }, undefined, { keepAliveTimeout: 0 });
      const raw = await rawRequest(50 * MIB);
      await pump(raw, 2 * MIB);
      await waitFor(() => raw.responses().length > 0, 10_000);
      expect(raw.responses()[0]!.status).toBe(413);
      expect(raw.closed()).toBe(false);

      // No more data at all: only the idle timeout can end this
      await waitFor(() => raw.closed(), 10_000);
      await waitFor(() => !isUploadInProgress());
    });

    it('keeps the connection while the client is within the caps and still sending', async () => {
      const raw = await rawRequest(6 * MIB);
      await pump(raw, 6 * MIB);
      await waitFor(() => raw.responses().length > 0, 10_000);
      expect(raw.responses()[0]!.status).toBe(413);
      expect(raw.closed()).toBe(false);
      raw.socket.destroy();
    });
  });

  it('refuses an archive that expands far more than it was sent (ratio)', async () => {
    uploadLimits.ratio = 2;
    uploadLimits.ratioBaseBytes = 4096;
    const bomb = gzip(
      tarBytes(
        backupEntries({
          extra: [
            { name: 'data/photos/', type: '5' },
            { name: 'data/photos/zeros.bin', data: Buffer.alloc(2 * MIB) },
          ],
        }),
      ),
    );
    await expectRefusal(bomb, 'BACKUP_INVALID');
  });

  it('refuses an archive with more entries than allowed', async () => {
    uploadLimits.maxEntries = 5;
    const extra = Array.from({ length: 10 }, (_, i) => ({ name: `data/f${i}.txt`, data: 'x' }));
    await expectRefusal(backupArchive({ extra }), 'BACKUP_INVALID');
  });

  it('accepts an archive with exactly the allowed number of entries', async () => {
    uploadLimits.maxEntries = backupEntries().length;
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(201);
  });

  it('refuses databases that are too large together', async () => {
    uploadLimits.maxDatabaseBytes = 1000;
    await expectRefusal(validArchive, 'BACKUP_INVALID');
  });

  it('refuses a manifest that is too large', async () => {
    uploadLimits.maxManifestBytes = 10;
    await expectRefusal(validArchive, 'BACKUP_INVALID');
  });
});

describe('snapshot entries (F2)', () => {
  const snapshotName = (i: number): string =>
    `cornerstone-backup-2026-03-22T0200${String(i).padStart(2, '0')}Z.db`;

  it('refuses more than 16 snapshot-named entries', async () => {
    const extra = Array.from({ length: 16 }, (_, i) => ({
      name: `data/${snapshotName(i + 1)}`,
      data: 'x',
    }));
    // The valid one makes 17
    await expectRefusal(backupArchive({ extra }), 'BACKUP_INVALID');
  });

  it('accepts exactly 16 snapshot-named entries', async () => {
    const extra = Array.from({ length: 15 }, (_, i) => ({
      name: `data/${snapshotName(i + 1)}`,
      data: 'x',
    }));
    const result = await send(server.port, { body: backupArchive({ extra }) });
    expect(result.status).toBe(201);
  });

  it('refuses many empty snapshot entries quickly, creating nothing', async () => {
    const extra = Array.from({ length: 2000 }, (_, i) => ({
      name: `data/cornerstone-backup-e${i}.db`,
    }));
    const started = Date.now();
    await expectRefusal(backupArchive({ extra }), 'BACKUP_INVALID');
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('creates no file for a snapshot of size zero', async () => {
    // Send the archive up to its gzip trailer and wait: the temp directory is visible meanwhile
    const body = gzip(
      tarBytes([
        { name: 'data/', type: '5' },
        { name: 'data/cornerstone-backup-2026-01-01T000000Z.db' },
        { name: 'data/cornerstone-backup-2026-01-02T000000Z.db' },
        { name: 'data/cornerstone-backup-2026-01-03T000000Z.db' },
      ]),
    );
    const sending = startSend(server.port, { body, stallAfter: body.length - 8 });
    await sending.written;
    await waitFor(() => readdirSync(backupDir).some((n) => n.startsWith(UPLOAD_TMP_PREFIX)));
    // Give the parser time to see the entries
    await new Promise((resolve) => setTimeout(resolve, 200));
    const tmp = readdirSync(backupDir).find((n) => n.startsWith(UPLOAD_TMP_PREFIX))!;
    expect(readdirSync(join(backupDir, tmp))).toEqual(['archive.tar.gz']);
    sending.req.destroy();
    await waitFor(() => !isUploadInProgress());
  });

  it('refuses an archive whose only database is a snapshot of size zero', async () => {
    const body = gzip(
      tarBytes([
        { name: 'data/', type: '5' },
        { name: 'data/cornerstone-backup-2026-01-01T000000Z.db' },
      ]),
    );
    await expectRefusal(body, 'BACKUP_INVALID');
  });

  it('uses the real database when empty snapshots sit next to it', async () => {
    const body = backupArchive({
      extra: [
        { name: 'data/cornerstone-backup-2020-01-01T000000Z.db' },
        { name: 'data/cornerstone-backup-2020-01-02T000000Z.db' },
      ],
    });
    const result = await send(server.port, { body });
    expect(result.status).toBe(201);
  });
});

describe('a client that trickles (F5, sliding window)', () => {
  /** An archive that gzip cannot shrink, so there is a body worth bursting. */
  const bigArchive = (): Buffer =>
    backupArchive({
      extra: [
        { name: 'data/photos/', type: '5' },
        { name: 'data/photos/noise.bin', data: randomBytes(900_000) },
      ],
    });

  function fastLimits(overrides: Partial<typeof uploadLimits> = {}): void {
    Object.assign(uploadLimits, {
      rateGraceMs: 300,
      rateWindowMs: 400,
      rateCheckIntervalMs: 50,
      minBytesPerWindow: 100_000,
      ...overrides,
    });
  }

  it('is aborted when a window brings fewer bytes than the minimum, and the lock is freed', async () => {
    fastLimits();
    const body = bigArchive();
    const sending = startSend(server.port, { body, stallAfter: 1000 });
    await sending.written;
    // About 13 KB per window: under the minimum, and always some data, so the idle timeout is quiet
    const trickle = setInterval(() => {
      if (!sending.req.destroyed) sending.req.write(Buffer.alloc(1024, 1));
    }, 30);
    try {
      await waitFor(() => !isUploadInProgress(), 10_000);
    } finally {
      clearInterval(trickle);
      sending.req.destroy();
    }
    expect(dirListing()).toEqual([]);
    Object.assign(uploadLimits, DEFAULT_LIMITS);
    const next = await send(server.port, { body: validArchive });
    expect(next.status).toBe(201);
  });

  it('is aborted after a fast start followed by a trickle (a good average does not hide it)', async () => {
    fastLimits();
    const body = bigArchive();
    // 500 KB in one go: 1000 bytes per millisecond at the start, an excellent average
    const sending = startSend(server.port, { body, stallAfter: 500_000 });
    await sending.written;
    const started = Date.now();
    const trickle = setInterval(() => {
      if (!sending.req.destroyed) sending.req.write(Buffer.alloc(512, 1));
    }, 30);
    try {
      await waitFor(() => !isUploadInProgress(), 10_000);
    } finally {
      clearInterval(trickle);
      sending.req.destroy();
    }
    // Over the whole upload the average is far above the minimum per window...
    expect(500_000 / ((Date.now() - started) / 400)).toBeGreaterThan(100_000);
    // ...and the upload still went
    expect(dirListing()).toEqual([]);
  });

  it('does not abort within the grace period, however slow', async () => {
    fastLimits({ rateGraceMs: 60_000, minBytesPerWindow: 1_000_000_000 });
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(201);
  });

  it('does not abort a client that brings enough in every window after the grace period', async () => {
    fastLimits({ rateGraceMs: 50, rateWindowMs: 200, minBytesPerWindow: 1000 });
    const body = bigArchive();
    const sending = startSend(server.port, { body, stallAfter: 1000 });
    await sending.written;
    const chunk = 60_000;
    for (let at = 1000; at < body.length; at += chunk) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      sending.req.write(body.subarray(at, Math.min(body.length, at + chunk)));
    }
    sending.req.end();
    const result = await sending.result;
    expect(result.status).toBe(201);
  });

  it('survives a pause shorter than the window', async () => {
    fastLimits({ rateGraceMs: 50, rateWindowMs: 600, minBytesPerWindow: 50_000 });
    const body = bigArchive();
    const sending = startSend(server.port, { body, stallAfter: 300_000 });
    await sending.written;
    await new Promise((resolve) => setTimeout(resolve, 200));
    sending.req.write(body.subarray(300_000));
    sending.req.end();
    const result = await sending.result;
    expect(result.status).toBe(201);
  });
});

describe('free space', () => {
  it('answers 507 BACKUP_UPLOAD_NO_SPACE when the volume is below the reserve', async () => {
    jest
      .spyOn(fs.promises, 'statfs')
      .mockResolvedValue({ bavail: 1, bsize: 4096, blocks: 1_000_000 } as never);
    await expectRefusal(validArchive, 'BACKUP_UPLOAD_NO_SPACE', 507);
  });

  it('answers 507 when the declared size would not fit', async () => {
    jest.spyOn(fs.promises, 'statfs').mockResolvedValue({
      bavail: (uploadLimits.freeSpaceReserveBytes + 1000) / 4096,
      bsize: 4096,
      blocks: 1_000_000,
    } as never);
    const result = await send(server.port, { body: validArchive, declaredLength: 10_000_000 });
    // The real body is shorter than declared, so only the size check can have answered
    expect(result.status).toBe(507);
    expect(result.body?.code).toBe('BACKUP_UPLOAD_NO_SPACE');
    expect(dirListing()).toEqual([]);
  });

  it('checks again while the body arrives and answers 507 when the reserve is reached', async () => {
    uploadLimits.freeSpaceCheckIntervalBytes = 1024;
    const real = fs.promises.statfs.bind(fs.promises);
    let calls = 0;
    jest.spyOn(fs.promises, 'statfs').mockImplementation((async (...args: unknown[]) => {
      calls += 1;
      if (calls === 1) return (real as (...a: unknown[]) => Promise<unknown>)(...args);
      return { bavail: 1, bsize: 4096, blocks: 1_000_000 };
    }) as never);
    await expectRefusal(validArchive, 'BACKUP_UPLOAD_NO_SPACE', 507);
    expect(calls).toBeGreaterThan(1);
  });

  it('fails with BACKUP_FAILED when the archive file on disk is shorter than what was received', async () => {
    const realOpen = fs.promises.open.bind(fs.promises);
    jest.spyOn(fs.promises, 'open').mockImplementation((async (...args: unknown[]) => {
      const handle = await (realOpen as (...a: unknown[]) => Promise<fs.promises.FileHandle>)(
        ...args,
      );
      if (String(args[0]).endsWith('archive.tar.gz')) {
        // A write that reports success but stores nothing
        handle.writeFile = (async () => undefined) as never;
      }
      return handle;
    }) as never);
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(500);
    expect(result.body?.code).toBe('BACKUP_FAILED');
    await waitFor(() => !isUploadInProgress());
    expect(dirListing()).toEqual([]);
  });

  it('answers 507 when a snapshot in the archive declares more than the volume can hold', async () => {
    jest.spyOn(fs.promises, 'statfs').mockResolvedValue({
      bavail: (uploadLimits.freeSpaceReserveBytes + 1000) / 4096,
      bsize: 4096,
      blocks: 1_000_000,
    } as never);
    // No Content-Length: only the declared size of the snapshot entry can notice
    const result = await send(server.port, { body: validArchive, chunked: true });
    expect(result.status).toBe(507);
    expect(result.body?.code).toBe('BACKUP_UPLOAD_NO_SPACE');
    await waitFor(() => !isUploadInProgress());
    expect(dirListing()).toEqual([]);
  });

  it('fails with BACKUP_FAILED when the temporary archive file cannot be created', async () => {
    const realOpen = fs.promises.open.bind(fs.promises);
    jest.spyOn(fs.promises, 'open').mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]).endsWith('archive.tar.gz')) {
        throw Object.assign(new Error(`EACCES at ${args[0]}`), { code: 'EACCES' });
      }
      return (realOpen as (...a: unknown[]) => Promise<fs.promises.FileHandle>)(...args);
    }) as never);
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(500);
    expect(result.body?.code).toBe('BACKUP_FAILED');
    expect(JSON.stringify(result.body)).not.toContain(dir.path);
    await waitFor(() => !isUploadInProgress());
    expect(dirListing()).toEqual([]);
  });

  it('fails with BACKUP_FAILED when no free name is found', async () => {
    jest.spyOn(fs.promises, 'access').mockResolvedValue(undefined);
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(500);
    expect(result.body?.code).toBe('BACKUP_FAILED');
    await waitFor(() => !isUploadInProgress());
    expect(dirListing()).toEqual([]);
  });

  it('fails with BACKUP_FAILED when the name check itself fails', async () => {
    jest
      .spyOn(fs.promises, 'access')
      .mockRejectedValue(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(500);
    expect(result.body?.code).toBe('BACKUP_FAILED');
    await waitFor(() => !isUploadInProgress());
    expect(dirListing()).toEqual([]);
  });

  it('skips the space check on a file system that reports no blocks at all (some network mounts)', async () => {
    jest
      .spyOn(fs.promises, 'statfs')
      .mockResolvedValue({ bavail: 0, bsize: 4096, blocks: 0 } as never);
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(201);
  });

  it('still checks when the file system reports blocks but none are free', async () => {
    jest
      .spyOn(fs.promises, 'statfs')
      .mockResolvedValue({ bavail: 0, bsize: 4096, blocks: 10 } as never);
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(507);
    jest.restoreAllMocks();
  });

  it('maps a full disk while writing (ENOSPC) to 507 and leaves nothing behind', async () => {
    const realOpen = fs.promises.open.bind(fs.promises);
    jest.spyOn(fs.promises, 'open').mockImplementation((async (...args: unknown[]) => {
      const handle = await (realOpen as (...a: unknown[]) => Promise<fs.promises.FileHandle>)(
        ...args,
      );
      if (String(args[0]).endsWith('archive.tar.gz')) {
        handle.writeFile = (async () => {
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        }) as never;
      }
      return handle;
    }) as never);
    const before = dirListing();
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(507);
    expect(result.body?.code).toBe('BACKUP_UPLOAD_NO_SPACE');
    await waitFor(() => !isUploadInProgress());
    expect(dirListing()).toEqual(before);
  });

  it('maps another write failure to BACKUP_FAILED with a fixed message', async () => {
    const realOpen = fs.promises.open.bind(fs.promises);
    jest.spyOn(fs.promises, 'open').mockImplementation((async (...args: unknown[]) => {
      const handle = await (realOpen as (...a: unknown[]) => Promise<fs.promises.FileHandle>)(
        ...args,
      );
      if (String(args[0]).endsWith('archive.tar.gz')) {
        handle.writeFile = (async () => {
          throw Object.assign(new Error(`EIO at ${args[0]}`), { code: 'EIO' });
        }) as never;
      }
      return handle;
    }) as never);
    const result = await send(server.port, { body: validArchive });
    expect(result.status).toBe(500);
    expect(result.body?.code).toBe('BACKUP_FAILED');
    expect(JSON.stringify(result.body)).not.toContain(dir.path);
    await waitFor(() => !isUploadInProgress());
    expect(dirListing()).toEqual([]);
  });
});

describe('one upload at a time', () => {
  it('answers a second upload with 409 and does not disturb the first', async () => {
    const first = startSend(server.port, { body: validArchive, stallAfter: 20_000 });
    await first.written;
    await waitFor(() => isUploadInProgress());
    // The lock is taken before the temp directory is made, so wait for the directory too
    await waitFor(() => readdirSync(backupDir).some((n) => n.startsWith(UPLOAD_TMP_PREFIX)));
    const firstTmp = readdirSync(backupDir).filter((n) => n.startsWith(UPLOAD_TMP_PREFIX));
    expect(firstTmp).toHaveLength(1);

    const second = await send(server.port, { body: validArchive });
    expect(second.status).toBe(409);
    expect(second.body?.code).toBe('BACKUP_UPLOAD_IN_PROGRESS');
    // The refused upload neither released the lock nor removed the first upload's files
    expect(isUploadInProgress()).toBe(true);
    expect(readdirSync(backupDir).filter((n) => n.startsWith(UPLOAD_TMP_PREFIX))).toEqual(firstTmp);

    // The first upload still completes
    first.req.write(validArchive.subarray(20_000));
    first.req.end();
    const done = await first.result;
    expect(done.status).toBe(201);
    expect(isUploadInProgress()).toBe(false);
  });

  it('frees the lock after every outcome, so the next upload starts at once', async () => {
    await send(server.port, { body: Buffer.from('nope') });
    expect(isUploadInProgress()).toBe(false);
    const ok = await send(server.port, { body: validArchive });
    expect(ok.status).toBe(201);
    expect(isUploadInProgress()).toBe(false);
  });
});

describe('aborts and stalls leave nothing behind', () => {
  it('a client that disconnects while sending', async () => {
    const sending = startSend(server.port, { body: validArchive, stallAfter: 30_000 });
    await sending.written;
    await waitFor(() => readdirSync(backupDir).some((n) => n.startsWith(UPLOAD_TMP_PREFIX)));

    sending.req.destroy();

    await waitFor(() => !isUploadInProgress());
    expect(dirListing()).toEqual([]);
    const next = await send(server.port, { body: validArchive });
    expect(next.status).toBe(201);
  });

  it('a client that disconnects while the server checks the finished upload', async () => {
    const sending = startSend(server.port, { body: validArchive });
    await sending.written;
    // Everything is on the wire; leave before the answer
    sending.req.destroy();

    await waitFor(() => !isUploadInProgress());
    expect(dirListing()).toEqual([]);
  });

  it('a client that stalls is cut off by the idle timeout', async () => {
    uploadLimits.idleTimeoutMs = 150;
    const sending = startSend(server.port, { body: validArchive, stallAfter: 5000 });
    await sending.written;

    await waitFor(() => !isUploadInProgress());

    expect(dirListing()).toEqual([]);
    sending.req.destroy();
    const next = await send(server.port, { body: validArchive });
    expect(next.status).toBe(201);
  });

  it('does not cut off a slow client that keeps sending', async () => {
    uploadLimits.idleTimeoutMs = 400;
    const sending = startSend(server.port, { body: validArchive, stallAfter: 1000 });
    await sending.written;
    for (let at = 1000; at < validArchive.length; at += 50_000) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      sending.req.write(validArchive.subarray(at, Math.min(validArchive.length, at + 50_000)));
    }
    sending.req.end();
    const result = await sending.result;
    expect(result.status).toBe(201);
  });
});

describe('no content or path of the archive leaks into answers', () => {
  it('uses fixed messages for every refusal', async () => {
    const hostile = 'SECRET-NAME-XYZ';
    const bodies = [
      gzip(
        tarBytes(
          backupEntries({ extra: [{ name: `data/${hostile}`, type: '2', linkname: '/x' }] }),
        ),
      ),
      gzip(tarBytes(backupEntries({ extra: [{ name: `${hostile}/f`, data: 'x' }] }))),
      backupArchive({ manifest: `{"database":"${hostile}"` }),
    ];
    for (const body of bodies) {
      const result = await send(server.port, { body });
      expect(result.status).toBe(400);
      expect(JSON.stringify(result.body)).not.toContain(hostile);
      expect(JSON.stringify(result.body)).not.toContain(dir.path);
    }
  });

  it('is not fooled by the photo id constant (guards the fixtures)', () => {
    expect(PHOTO_ID).toMatch(/^[0-9a-f-]{36}$/);
    expect(zlib.gunzipSync(validArchive).length).toBeGreaterThan(1000);
  });
});
