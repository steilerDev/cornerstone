/**
 * Download and upload routes of backups (#2405, ADR-042), over a real socket.
 *
 * `app.inject()` cannot show a drain, an abort or a response that arrives before the body has
 * been sent, so the app listens on port 0 and the tests use node:http. Synthetic data only.
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import fs, {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import * as realFastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import type { AddressInfo } from 'node:net';
import type { BackupListResponse } from '@cornerstone/shared';
import * as userService from '../services/userService.js';
import * as sessionService from '../services/sessionService.js';
import * as apiTokenService from '../services/apiTokenService.js';
import { disposableTempDir } from '../test-helpers/disposables.js';
import type { DisposableTempDir } from '../test-helpers/disposables.js';
import { backupArchive, backupEntries, gzip, tarBytes } from '../test-helpers/backupArchives.js';

// Route the app's logger into a captured stream (set `logStream` before buildApp())
let logStream: Writable | null = null;
jest.unstable_mockModule('fastify', () => ({
  ...realFastify,
  default: (opts: FastifyServerOptions) => {
    const logger = logStream
      ? { ...(opts.logger as object), level: 'trace', stream: logStream }
      : opts.logger;
    return realFastify.default({ ...opts, logger } as FastifyServerOptions);
  },
}));
// The check of an uploaded database runs in a child process that does not exist under ts-jest:
// the in-process stand-in runs the same check (the runner has its own tests)
jest.unstable_mockModule('../services/backupCheckRunner.js', async () =>
  (await import('../test-helpers/inProcessCheckRunner.js')).inProcessCheckRunner(),
);
const { startSend, waitFor } = await import('../test-helpers/uploadHarness.js');
const { buildApp } = await import('../app.js');
const { isUploadInProgress, uploadLimits } = await import('../services/backupUploadService.js');

const DEFAULT_LIMITS = { ...uploadLimits };
const LOCAL = 'cornerstone-backup-2026-03-22T020000Z.tar.gz';
const UPLOAD = 'cornerstone-upload-2026-04-01T101500Z-created-2026-03-22T020000Z.tar.gz';
const PASSWORD = 'password123456';

describe('backup download and upload routes (#2405)', () => {
  let app: FastifyInstance;
  let port: number;
  let appData: DisposableTempDir;
  let backups: DisposableTempDir;
  let backupDir: string;
  let originalEnv: NodeJS.ProcessEnv;
  let adminCookie: string;
  let adminId: string;
  let valid: Buffer;
  let lines: string[];

  async function start(env: Record<string, string> = {}): Promise<void> {
    Object.assign(process.env, env);
    app = await buildApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
    const admin = await userService.createLocalUser(
      app.db,
      'admin@test.example',
      'Admin',
      PASSWORD,
      'admin',
    );
    adminId = admin.id;
    adminCookie = `cornerstone_session=${sessionService.createSession(app.db, admin.id, 3600)}`;
  }

  beforeEach(() => {
    originalEnv = { ...process.env };
    appData = disposableTempDir('cornerstone-xfer-routes-data-');
    backups = disposableTempDir('cornerstone-xfer-routes-backups-');
    backupDir = join(backups.path, 'backups');
    mkdirSync(backupDir, { recursive: true });
    process.env.DATABASE_URL = join(appData.path, 'test.db');
    process.env.SECURE_COOKIES = 'false';
    process.env.BACKUP_DIR = backupDir;
    process.env.LOG_LEVEL = 'fatal';
    lines = [];
    logStream = null;
    valid ??= backupArchive();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    Object.assign(uploadLimits, DEFAULT_LIMITS);
    logStream = null;
    if (app) {
      app.server.closeAllConnections();
      await app.close();
    }
    process.env = originalEnv;
    appData[Symbol.dispose]();
    backups[Symbol.dispose]();
  });

  interface Reply {
    status: number;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
    json: () => {
      error?: { code: string; details?: unknown };
      backup?: Record<string, unknown>;
    } & BackupListResponse;
  }

  function request(
    method: string,
    path: string,
    options: { headers?: Record<string, string>; body?: Buffer } = {},
  ): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, method, path, agent: false, headers: options.headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const body = Buffer.concat(chunks);
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body,
              json: () => JSON.parse(body.toString('utf-8')),
            });
          });
        },
      );
      req.on('error', reject);
      if (options.body) req.write(options.body);
      req.end();
    });
  }

  const asAdmin = (extra: Record<string, string> = {}) => ({ cookie: adminCookie, ...extra });
  const upload = (body: Buffer, headers: Record<string, string> = asAdmin()) =>
    request('POST', '/api/backups/upload', {
      body,
      headers: {
        'content-type': 'application/gzip',
        'content-length': String(body.length),
        ...headers,
      },
    });
  const listing = () => readdirSync(backupDir).sort();

  async function memberCookie(): Promise<string> {
    const member = await userService.createLocalUser(
      app.db,
      'member@test.example',
      'Member',
      PASSWORD,
      'member',
    );
    return `cornerstone_session=${sessionService.createSession(app.db, member.id, 3600)}`;
  }

  async function tokenFor(userId: string): Promise<string> {
    return apiTokenService.createToken(app.db, userId, { name: 'test', expiresInDays: 30 }).secret;
  }

  // ─── Upload ────────────────────────────────────────────────────────────────

  describe('POST /api/backups/upload', () => {
    it('stores the file, lists it as an upload and leaves live data and the session alone (AC 5, 7)', async () => {
      await start();
      app.db.$client.exec(
        `CREATE TABLE live_marker (v TEXT); INSERT INTO live_marker VALUES ('kept')`,
      );
      const sessionsBefore = app.db.$client.prepare('SELECT COUNT(*) AS n FROM sessions').get();

      const res = await upload(valid);

      expect(res.status).toBe(201);
      const { backup } = res.json();
      expect(backup).toMatchObject({ source: 'upload', sizeBytes: valid.length });
      expect(readFileSync(join(backupDir, backup!.filename as string)).equals(valid)).toBe(true);
      expect(listing()).toEqual([backup!.filename]);
      const list = await request('GET', '/api/backups', { headers: asAdmin() });
      expect(list.json().backups).toEqual([backup]);
      // Live data and the admin's session are untouched, and the uploaded users did not arrive
      expect(app.db.$client.prepare('SELECT v FROM live_marker').all()).toEqual([{ v: 'kept' }]);
      expect(app.db.$client.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual(
        sessionsBefore,
      );
      expect(app.db.$client.prepare(`SELECT id FROM users WHERE id = 'u1'`).all()).toEqual([]);
      expect((await request('GET', '/api/backups', { headers: asAdmin() })).status).toBe(200);
    });

    it('lists the upload limit in bytes with the backups', async () => {
      await start({ BACKUP_UPLOAD_MAX_SIZE_MB: '512' });
      const res = await request('GET', '/api/backups', { headers: asAdmin() });
      expect(res.json().upload).toEqual({ maxBytes: 512 * 1024 * 1024 });
    });

    it('gives the same file twice as two entries and keeps both byte-identical (AC 14)', async () => {
      await start();
      const first = (await upload(valid)).json().backup!;
      const second = (await upload(valid)).json().backup!;
      expect(first.filename).not.toBe(second.filename);
      expect(listing()).toEqual([first.filename as string, second.filename as string].sort());
    });

    it('answers 401 without a session', async () => {
      await start();
      const res = await upload(valid, {});
      expect(res.status).toBe(401);
      expect(listing()).toEqual([]);
    });

    it('answers 403 for a member and stores nothing', async () => {
      await start();
      const res = await upload(valid, { cookie: await memberCookie() });
      expect(res.status).toBe(403);
      expect(res.json().error?.code).toBe('FORBIDDEN');
      expect(listing()).toEqual([]);
    });

    it.each([
      ['application/gzip', true],
      ['application/json', false],
    ])('answers 403 SESSION_REQUIRED for an admin API token (%s body)', async (type, isGzip) => {
      await start();
      const secret = await tokenFor(adminId);
      const body = isGzip ? valid : Buffer.from('{}');
      const res = await request('POST', '/api/backups/upload', {
        body,
        headers: {
          'content-type': type,
          'content-length': String(body.length),
          authorization: `Bearer ${secret}`,
        },
      });
      // 403, not 415: authentication runs before the body is judged
      expect(res.status).toBe(403);
      expect(res.json().error?.code).toBe('SESSION_REQUIRED');
      expect(listing()).toEqual([]);
    });

    it.each([
      ['no content type', {}],
      ['JSON', { 'content-type': 'application/json' }],
      ['plain text', { 'content-type': 'text/plain' }],
      ['octet-stream', { 'content-type': 'application/octet-stream' }],
      ['multipart', { 'content-type': 'multipart/form-data; boundary=x' }],
    ])('answers 415 for %s', async (_label, headers) => {
      await start();
      const body = Buffer.from(JSON.stringify({ a: 1 }));
      const res = await request('POST', '/api/backups/upload', {
        body,
        headers: { cookie: adminCookie, 'content-length': String(body.length), ...headers },
      });
      expect(res.status).toBe(415);
      expect(listing()).toEqual([]);
    });

    it('accepts a content type with parameters or in capitals', async () => {
      await start();
      const res = await upload(
        valid,
        asAdmin({ 'content-type': 'Application/GZIP; charset=binary' }),
      );
      expect(res.status).toBe(201);
    });

    it('does not let any other route accept a gzip body', async () => {
      await start();
      for (const [method, path] of [
        ['POST', '/api/backups'],
        ['POST', `/api/backups/${LOCAL}/restore`],
        ['POST', '/api/users'],
      ]) {
        const res = await request(method!, path!, {
          body: valid,
          headers: asAdmin({
            'content-type': 'application/gzip',
            'content-length': String(valid.length),
          }),
        });
        expect(res.status).toBe(415);
      }
      expect(listing()).toEqual([]);
    });

    it('answers every refusal with the typed code, and the next upload works at once (AC 12)', async () => {
      await start();
      const cases: Array<[Buffer, string, number]> = [
        [Buffer.from('not an archive '.repeat(60)), 'BACKUP_INVALID', 400],
        [valid.subarray(0, Math.floor(valid.length * 0.5)), 'BACKUP_DAMAGED', 400],
        [
          backupArchive({ manifest: JSON.stringify({ formatVersion: 3, database: 'x.db' }) }),
          'BACKUP_NEWER_VERSION',
          400,
        ],
        [
          gzip(
            tarBytes([
              ...backupEntries(),
              { name: 'data/link', type: '2', linkname: '/etc/passwd' },
            ]),
          ),
          'BACKUP_INVALID',
          400,
        ],
      ];
      for (const [body, code, status] of cases) {
        const res = await upload(body);
        expect(res.status).toBe(status);
        expect(res.json().error?.code).toBe(code);
        expect(listing()).toEqual([]);
        await waitFor(() => !isUploadInProgress());
      }
      const ok = await upload(valid);
      expect(ok.status).toBe(201);
    });

    it('names both versions for a newer backup', async () => {
      await start();
      const previous = process.env.APP_VERSION;
      process.env.APP_VERSION = '2.0.0';
      try {
        const manifest = JSON.stringify({
          formatVersion: 3,
          database: 'cornerstone-backup-2026-03-22T020000Z.db',
          appVersion: '3.1.0',
        });
        const res = await upload(backupArchive({ manifest }));
        expect(res.status).toBe(400);
        expect(res.json().error).toMatchObject({
          code: 'BACKUP_NEWER_VERSION',
          details: { backupVersion: '3.1.0', currentVersion: '2.0.0' },
        });
      } finally {
        if (previous === undefined) delete process.env.APP_VERSION;
        else process.env.APP_VERSION = previous;
      }
    });

    it('answers 409 while another upload is running', async () => {
      await start();
      const first = startSend(port, {
        body: valid,
        path: '/api/backups/upload',
        headers: { cookie: adminCookie },
        stallAfter: 10_000,
      });
      await first.written;
      await waitFor(() => isUploadInProgress());

      const second = await upload(valid);

      expect(second.status).toBe(409);
      expect(second.json().error?.code).toBe('BACKUP_UPLOAD_IN_PROGRESS');
      first.req.destroy();
      await waitFor(() => !isUploadInProgress());
      expect(listing()).toEqual([]);
    });

    it('answers 413 with the limit before the body is sent, and the response arrives (no reset)', async () => {
      await start({ BACKUP_UPLOAD_MAX_SIZE_MB: '1' });
      const big = randomBytes(16 * 1024 * 1024);

      const sending = startSend(port, {
        body: big,
        path: '/api/backups/upload',
        headers: { cookie: adminCookie },
        chunkSize: 256 * 1024,
      });
      const result = await sending.result;

      expect(result.error).toBeUndefined();
      expect(result.status).toBe(413);
      expect(
        (result.body as unknown as { error: { code: string; details: unknown } }).error,
      ).toMatchObject({
        code: 'BACKUP_UPLOAD_TOO_LARGE',
        details: { maxBytes: 1024 * 1024 },
      });
      await waitFor(() => !isUploadInProgress());
      expect(listing()).toEqual([]);
    });

    it('answers 413 without Content-Length too (chunked)', async () => {
      await start({ BACKUP_UPLOAD_MAX_SIZE_MB: '1' });
      const big = gzip(
        tarBytes(
          backupEntries({
            extra: [
              { name: 'data/photos/', type: '5' },
              { name: 'data/photos/n.bin', data: randomBytes(3 * 1024 * 1024) },
            ],
          }),
        ),
      );
      const sending = startSend(port, {
        body: big,
        chunked: true,
        path: '/api/backups/upload',
        headers: { cookie: adminCookie },
      });
      const result = await sending.result;
      expect(result.status).toBe(413);
      await waitFor(() => !isUploadInProgress());
      expect(listing()).toEqual([]);
    });

    it('does not break a client that sends faster than the server answers: the next request on a new connection works', async () => {
      await start({ BACKUP_UPLOAD_MAX_SIZE_MB: '1' });
      const res = await upload(Buffer.alloc(0), asAdmin());
      expect([400, 413]).toContain(res.status);
      expect((await request('GET', '/api/backups', { headers: asAdmin() })).status).toBe(200);
    });

    it('stops without a trace when the client leaves while the file is being sent', async () => {
      await start();
      const sending = startSend(port, {
        body: valid,
        path: '/api/backups/upload',
        headers: { cookie: adminCookie },
        stallAfter: 20_000,
      });
      await sending.written;
      await waitFor(() => readdirSync(backupDir).length > 0);
      sending.req.destroy();
      await waitFor(() => !isUploadInProgress());
      expect(listing()).toEqual([]);
      expect((await upload(valid)).status).toBe(201);
    });

    it('stops without a trace when the client leaves while the server checks the file', async () => {
      await start();
      const sending = startSend(port, {
        body: valid,
        path: '/api/backups/upload',
        headers: { cookie: adminCookie },
      });
      await sending.written;
      sending.req.destroy();
      await waitFor(() => !isUploadInProgress());
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(listing()).toEqual([]);
    });

    it('removes the published file when the client leaves just before the answer', async () => {
      await start();
      const holder: { client?: http.ClientRequest } = {};
      const realRename = fs.promises.rename.bind(fs.promises);
      jest.spyOn(fs.promises, 'rename').mockImplementation((async (...args: unknown[]) => {
        await (realRename as (...a: unknown[]) => Promise<void>)(...args);
        // The file is in place; the client goes away before the answer is written
        holder.client?.destroy();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }) as never);
      const sending = startSend(port, {
        body: valid,
        path: '/api/backups/upload',
        headers: { cookie: adminCookie },
      });
      holder.client = sending.req;
      await sending.result;

      await waitFor(() => listing().length === 0);
      expect(listing()).toEqual([]);
      jest.restoreAllMocks();
      expect((await upload(valid)).status).toBe(201);
    });

    it('stops a client that stalls (idle timeout) and leaves nothing behind', async () => {
      await start();
      uploadLimits.idleTimeoutMs = 200;
      const sending = startSend(port, {
        body: valid,
        path: '/api/backups/upload',
        headers: { cookie: adminCookie },
        stallAfter: 5000,
      });
      await sending.written;
      await waitFor(() => !isUploadInProgress());
      expect(listing()).toEqual([]);
      sending.req.destroy();
    });

    it('logs the user id and the file name only', async () => {
      logStream = new Writable({
        write(chunk, _enc, cb) {
          lines.push(String(chunk));
          cb();
        },
      });
      await start({ LOG_LEVEL: 'trace' });
      const afterStart = lines.length;
      const res = await upload(valid);
      const name = res.json().backup!.filename as string;
      const entry = lines
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((l) => l.msg === 'Backup uploaded');
      expect(entry).toMatchObject({ userId: adminId, filename: name });
      const text = lines.slice(afterStart).join('');
      expect(text).not.toContain(backupDir);
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain('session-from-archive-1');
    });

    it('does not log paths or archive content for a refusal', async () => {
      logStream = new Writable({
        write(chunk, _enc, cb) {
          lines.push(String(chunk));
          cb();
        },
      });
      await start({ LOG_LEVEL: 'trace' });
      const afterStart = lines.length;
      const hostile = 'HOSTILE-ENTRY-NAME';
      const res = await upload(
        gzip(
          tarBytes([
            ...backupEntries(),
            { name: `data/${hostile}`, type: '2', linkname: '/etc/x' },
          ]),
        ),
      );
      expect(res.status).toBe(400);
      const text = lines.slice(afterStart).join('');
      expect(text).not.toContain(hostile);
      expect(text).not.toContain(backupDir);
    });
  });

  // ─── Download ──────────────────────────────────────────────────────────────

  describe('GET /api/backups/:filename/download', () => {
    const put = (name: string, bytes: Buffer) => writeFileSync(join(backupDir, name), bytes);
    const download = (name: string, headers: Record<string, string> = asAdmin()) =>
      request('GET', `/api/backups/${name}/download`, { headers });

    it.each([LOCAL, UPLOAD])('sends %s byte for byte with the download headers', async (name) => {
      await start();
      const content = randomBytes(150_000);
      put(name, content);

      const res = await download(name);

      expect(res.status).toBe(200);
      expect(res.body.equals(content)).toBe(true);
      expect(res.headers['content-type']).toBe('application/gzip');
      expect(res.headers['content-length']).toBe(String(content.length));
      expect(res.headers['content-disposition']).toBe(`attachment; filename="${name}"`);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(res.headers['accept-ranges']).toBe('none');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      // Not compressed, whatever the client accepts
      expect(res.headers['content-encoding']).toBeUndefined();
    });

    it('does not compress even when the client asks for it', async () => {
      await start();
      put(LOCAL, randomBytes(50_000));
      const res = await download(LOCAL, asAdmin({ 'accept-encoding': 'gzip, br, deflate' }));
      expect(res.headers['content-encoding']).toBeUndefined();
      expect(res.headers['content-length']).toBe('50000');
    });

    it('serves what an upload stored, identical to the file that was sent', async () => {
      await start();
      const name = (await upload(valid)).json().backup!.filename as string;
      const res = await download(name);
      expect(res.status).toBe(200);
      expect(res.body.equals(valid)).toBe(true);
    });

    it('answers 404 for an unknown name, a name with traversal and a partial file', async () => {
      await start();
      put('.cornerstone-backup-2026-03-22T020000Z.partial', Buffer.from('half'));
      for (const name of [
        'cornerstone-backup-2020-01-01T000000Z.tar.gz',
        '..%2F..%2Fetc%2Fpasswd',
        '.cornerstone-backup-2026-03-22T020000Z.partial',
        'notes.txt',
      ]) {
        const res = await download(name);
        expect(res.status).toBe(404);
        expect(res.json().error?.code).toBe('BACKUP_NOT_FOUND');
      }
    });

    it('answers 404 for a symbolic link with a backup name, and never reads its target', async () => {
      await start();
      writeFileSync(join(backups.path, 'secret.txt'), 'secret outside the backup directory');
      symlinkSync(join(backups.path, 'secret.txt'), join(backupDir, LOCAL));
      const res = await download(LOCAL);
      expect(res.status).toBe(404);
      expect(res.body.toString()).not.toContain('secret outside');
    });

    it('answers 404 for a directory with a backup name', async () => {
      await start();
      mkdirSync(join(backupDir, LOCAL));
      expect((await download(LOCAL)).status).toBe(404);
    });

    it.each([
      ['cross-site', 403],
      ['same-site', 403],
      ['same-origin', 200],
      ['none', 200],
    ])('Sec-Fetch-Site %s answers %i', async (site, status) => {
      await start();
      put(LOCAL, Buffer.from('content'));
      const res = await download(LOCAL, asAdmin({ 'sec-fetch-site': site }));
      expect(res.status).toBe(status);
      if (status === 403) {
        expect(res.json().error?.code).toBe('FORBIDDEN');
        expect(res.body.toString()).not.toContain('content');
      }
    });

    it('answers 200 without a Sec-Fetch-Site header', async () => {
      await start();
      put(LOCAL, Buffer.from('content'));
      expect((await download(LOCAL)).status).toBe(200);
    });

    it('has no HEAD route (the file is not read to answer one)', async () => {
      await start();
      put(LOCAL, Buffer.from('content'));
      const res = await request('HEAD', `/api/backups/${LOCAL}/download`, { headers: asAdmin() });
      expect(res.status).toBe(404);
    });

    it('answers 401 without a session and 403 for a member', async () => {
      await start();
      put(LOCAL, Buffer.from('content'));
      expect((await download(LOCAL, {})).status).toBe(401);
      const res = await download(LOCAL, { cookie: await memberCookie() });
      expect(res.status).toBe(403);
      expect(res.body.toString()).not.toContain('content');
    });

    it('answers 403 SESSION_REQUIRED for an admin API token', async () => {
      await start();
      put(LOCAL, Buffer.from('content'));
      const secret = await tokenFor(adminId);
      const res = await download(LOCAL, { authorization: `Bearer ${secret}` });
      expect(res.status).toBe(403);
      expect(res.json().error?.code).toBe('SESSION_REQUIRED');
      expect(res.body.toString()).not.toContain('content');
    });

    it('finishes a download in progress when the backup is deleted meanwhile', async () => {
      await start();
      const content = randomBytes(8 * 1024 * 1024);
      put(LOCAL, content);

      const res = await new Promise<Buffer>((resolve, reject) => {
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            path: `/api/backups/${LOCAL}/download`,
            agent: false,
            headers: asAdmin(),
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.pause();
            response.once('readable', () => {
              // Read a first piece, delete through the API, then read the rest
              chunks.push(response.read(1024) as Buffer);
              request('DELETE', `/api/backups/${LOCAL}`, { headers: asAdmin() }).then((del) => {
                expect(del.status).toBe(204);
                response.on('data', (c: Buffer) => chunks.push(c));
                response.on('end', () => resolve(Buffer.concat(chunks)));
                response.resume();
              }, reject);
            });
          },
        );
        req.on('error', reject);
        req.end();
      });

      expect(existsSync(join(backupDir, LOCAL))).toBe(false);
      expect(res.equals(content)).toBe(true);
    });

    it('logs the user id and the file name only', async () => {
      logStream = new Writable({
        write(chunk, _enc, cb) {
          lines.push(String(chunk));
          cb();
        },
      });
      await start({ LOG_LEVEL: 'trace' });
      const afterStart = lines.length;
      put(LOCAL, Buffer.from('content'));
      await download(LOCAL);
      const entry = lines
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((l) => l.msg === 'Backup download started');
      expect(entry).toMatchObject({ userId: adminId, filename: LOCAL });
      expect(lines.slice(afterStart).join('')).not.toContain(backupDir);
    });
  });

  // ─── Create, delete and restore through the routes ────────────────────────

  describe('the other routes after #2405', () => {
    it('create answers with the source fields and the list carries them', async () => {
      await start();
      const created = await request('POST', '/api/backups', { headers: asAdmin() });
      expect(created.status).toBe(201);
      expect(created.json().backup).toMatchObject({ source: 'local', uploadedAt: null });
      const list = await request('GET', '/api/backups', { headers: asAdmin() });
      expect(list.json().backups[0]).toMatchObject({ source: 'local', uploadedAt: null });
    });

    it('a backup made here contains no session, and restoring it signs everybody out but keeps tokens', async () => {
      await start();
      const secret = await tokenFor(adminId);
      const created = (await request('POST', '/api/backups', { headers: asAdmin() })).json()
        .backup!;
      const exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
      const restore = await request('POST', `/api/backups/${created.filename}/restore`, {
        headers: asAdmin(),
      });
      expect(restore.status).toBe(202);
      await waitFor(() => exit.mock.calls.length > 0, 15000);

      const restored = new Database(join(appData.path, 'test.db'), { readonly: true });
      try {
        expect(restored.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
        expect(restored.prepare('SELECT COUNT(*) AS n FROM api_tokens').get()).toEqual({ n: 1 });
      } finally {
        restored.close();
      }
      expect(secret.startsWith('cst_')).toBe(true);
    });

    it('restoring an uploaded backup removes its sessions and tokens', async () => {
      await start();
      const name = (await upload(valid)).json().backup!.filename as string;
      const exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
      const restore = await request('POST', `/api/backups/${name}/restore`, { headers: asAdmin() });
      expect(restore.status).toBe(202);
      await waitFor(() => exit.mock.calls.length > 0, 15000);

      const restored = new Database(join(appData.path, 'test.db'), { readonly: true });
      try {
        expect(restored.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 });
        expect(restored.prepare('SELECT COUNT(*) AS n FROM api_tokens').get()).toEqual({ n: 0 });
        expect(restored.prepare('SELECT id, dav_token FROM users').all()).toEqual([
          { id: 'u1', dav_token: null },
        ]);
      } finally {
        restored.close();
      }
    });

    it('answers 404 when the name to restore is a symbolic link, and takes no lock', async () => {
      await start();
      writeFileSync(join(backups.path, 'outside.tar.gz'), gzip(tarBytes(backupEntries())));
      symlinkSync(join(backups.path, 'outside.tar.gz'), join(backupDir, LOCAL));
      const exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

      const res = await request('POST', `/api/backups/${LOCAL}/restore`, { headers: asAdmin() });

      expect(res.status).toBe(404);
      expect(res.json().error?.code).toBe('BACKUP_NOT_FOUND');
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(exit).not.toHaveBeenCalled();
      // The operation lock is free: a backup can be made at once
      expect((await request('POST', '/api/backups', { headers: asAdmin() })).status).toBe(201);
    });

    it('answers 404 when the name to restore is a directory', async () => {
      await start();
      mkdirSync(join(backupDir, LOCAL));
      const res = await request('POST', `/api/backups/${LOCAL}/restore`, { headers: asAdmin() });
      expect(res.status).toBe(404);
    });

    it('deletes an uploaded backup like a local one', async () => {
      await start();
      const name = (await upload(valid)).json().backup!.filename as string;
      const del = await request('DELETE', `/api/backups/${name}`, { headers: asAdmin() });
      expect(del.status).toBe(204);
      expect(listing()).toEqual([]);
    });
  });

  // ─── Startup sweep ────────────────────────────────────────────────────────

  describe('startup sweep', () => {
    it('removes leftovers of an interrupted backup or upload when the app starts, and keeps archives', async () => {
      writeFileSync(join(backupDir, LOCAL), 'keep');
      writeFileSync(join(backupDir, UPLOAD), 'keep');
      writeFileSync(join(backupDir, '.cornerstone-backup-2026-03-22T020000Z.partial'), 'half');
      mkdirSync(join(backupDir, '.cornerstone-upload-dead-beef/nested'), { recursive: true });
      writeFileSync(join(backupDir, '.cornerstone-upload-dead-beef/archive.tar.gz'), 'half');

      await start();

      expect(listing()).toEqual([LOCAL, UPLOAD].sort());
    });

    it('starts when the backup directory does not exist', async () => {
      fs.rmSync(backupDir, { recursive: true });
      await start();
      expect((await request('GET', '/api/backups', { headers: asAdmin() })).status).toBe(200);
    });
  });
});

void tmpdir;
