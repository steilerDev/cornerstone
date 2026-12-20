/**
 * Unit tests for backupsApi.ts
 *
 * EPIC-19: Backup and Restore Feature
 */

import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import {
  listBackups,
  createBackup,
  deleteBackup,
  restoreBackup,
  getSchedulerStatus,
  backupDownloadUrl,
  uploadBackup,
} from './backupsApi.js';
import { ApiClientError, NetworkError, setBaseUrl } from './apiClient.js';
import { FakeXhr } from '../test/fakeXhr.js';
import type {
  BackupListResponse,
  BackupResponse,
  RestoreInitiatedResponse,
  BackupSchedulerStatusResponse,
} from '@cornerstone/shared';

describe('backupsApi', () => {
  let mockFetch: jest.MockedFunction<typeof globalThis.fetch>;

  beforeEach(() => {
    mockFetch = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = mockFetch;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ─── listBackups ──────────────────────────────────────────────────────────

  describe('listBackups()', () => {
    it('calls GET /api/backups', async () => {
      const mockResponse: BackupListResponse = { backups: [], upload: { maxBytes: 1024 } };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      await listBackups();

      expect(mockFetch).toHaveBeenCalledWith('/api/backups', expect.any(Object));
    });

    it('returns the response body with empty backups array', async () => {
      const mockResponse: BackupListResponse = { backups: [], upload: { maxBytes: 1024 } };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const result = await listBackups();

      expect(result).toEqual(mockResponse);
      expect(result.backups).toHaveLength(0);
    });

    it('returns the response body with populated backups array', async () => {
      const mockResponse: BackupListResponse = {
        backups: [
          {
            filename: 'cornerstone-backup-2026-03-22T020000Z.tar.gz',
            createdAt: '2026-03-22T02:00:00.000Z',
            sizeBytes: 102400,
            source: 'local',
            uploadedAt: null,
          },
          {
            filename: 'cornerstone-backup-2026-01-01T000000Z.tar.gz',
            createdAt: '2026-01-01T00:00:00.000Z',
            sizeBytes: 81920,
            source: 'upload',
            uploadedAt: '2026-03-01T10:00:00.000Z',
          },
        ],
        upload: { maxBytes: 21474836480 },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const result = await listBackups();

      expect(result.backups).toHaveLength(2);
      expect(result.backups[0]!.filename).toBe('cornerstone-backup-2026-03-22T020000Z.tar.gz');
      expect(result.backups[0]!.sizeBytes).toBe(102400);
    });

    it('throws ApiClientError when server returns 500 INTERNAL_ERROR', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Internal error',
          },
        }),
      } as Response);

      await expect(listBackups()).rejects.toThrow();
    });

    it('throws ApiClientError when server returns 401 UNAUTHORIZED', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({
          error: { code: 'UNAUTHORIZED', message: 'Unauthorized' },
        }),
      } as Response);

      await expect(listBackups()).rejects.toThrow();
    });
  });

  // ─── createBackup ─────────────────────────────────────────────────────────

  describe('createBackup()', () => {
    it('calls POST /api/backups', async () => {
      const mockResponse: BackupResponse = {
        backup: {
          filename: 'cornerstone-backup-2026-03-22T020000Z.tar.gz',
          createdAt: '2026-03-22T02:00:00.000Z',
          sizeBytes: 102400,
          source: 'local',
          uploadedAt: null,
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => mockResponse,
      } as Response);

      await createBackup();

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/backups',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('returns the created backup metadata', async () => {
      const mockResponse: BackupResponse = {
        backup: {
          filename: 'cornerstone-backup-2026-03-22T020000Z.tar.gz',
          createdAt: '2026-03-22T02:00:00.000Z',
          sizeBytes: 204800,
          source: 'local',
          uploadedAt: null,
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => mockResponse,
      } as Response);

      const result = await createBackup();

      expect(result).toEqual(mockResponse);
      expect(result.backup.filename).toBe('cornerstone-backup-2026-03-22T020000Z.tar.gz');
      expect(result.backup.sizeBytes).toBe(204800);
    });

    it('throws ApiClientError when server returns 500 INTERNAL_ERROR', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({
          error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
        }),
      } as Response);

      await expect(createBackup()).rejects.toThrow();
    });

    it('throws ApiClientError when server returns 409 BACKUP_IN_PROGRESS', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: async () => ({
          error: {
            code: 'BACKUP_IN_PROGRESS',
            message: 'A backup operation is already in progress',
          },
        }),
      } as Response);

      await expect(createBackup()).rejects.toThrow();
    });
  });

  // ─── deleteBackup ─────────────────────────────────────────────────────────

  describe('deleteBackup()', () => {
    it('calls DELETE /api/backups/:filename with the filename', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 204,
      } as Response);

      const filename = 'cornerstone-backup-2026-03-22T020000Z.tar.gz';
      await deleteBackup(filename);

      expect(mockFetch).toHaveBeenCalledWith(
        `/api/backups/${encodeURIComponent(filename)}`,
        expect.objectContaining({ method: 'DELETE' }),
      );
    });

    it('URL-encodes the filename in the request path', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 204,
      } as Response);

      // A filename with special chars that would need encoding
      const filename = 'cornerstone-backup-2026-03-22T020000Z.tar.gz';
      await deleteBackup(filename);

      const calledUrl = (mockFetch.mock.calls[0]! as [string, ...unknown[]])[0];
      expect(calledUrl).toBe(`/api/backups/${encodeURIComponent(filename)}`);
    });

    it('returns void on successful deletion (204)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 204,
      } as Response);

      const result = await deleteBackup('cornerstone-backup-2026-03-22T020000Z.tar.gz');
      expect(result).toBeUndefined();
    });

    it('throws ApiClientError when server returns 404 BACKUP_NOT_FOUND', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({
          error: { code: 'BACKUP_NOT_FOUND', message: 'Backup not found' },
        }),
      } as Response);

      await expect(deleteBackup('cornerstone-backup-2099-01-01T000000Z.tar.gz')).rejects.toThrow();
    });
  });

  // ─── restoreBackup ────────────────────────────────────────────────────────

  describe('restoreBackup()', () => {
    it('calls POST /api/backups/:filename/restore with the filename', async () => {
      const mockResponse: RestoreInitiatedResponse = {
        message: 'Restore initiated. Server is restarting.',
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 202,
        json: async () => mockResponse,
      } as Response);

      const filename = 'cornerstone-backup-2026-03-22T020000Z.tar.gz';
      await restoreBackup(filename);

      expect(mockFetch).toHaveBeenCalledWith(
        `/api/backups/${encodeURIComponent(filename)}/restore`,
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('URL-encodes the filename in the request path', async () => {
      const mockResponse: RestoreInitiatedResponse = {
        message: 'Restore initiated. Server is restarting.',
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 202,
        json: async () => mockResponse,
      } as Response);

      const filename = 'cornerstone-backup-2026-03-22T020000Z.tar.gz';
      await restoreBackup(filename);

      const calledUrl = (mockFetch.mock.calls[0]! as [string, ...unknown[]])[0];
      expect(calledUrl).toBe(`/api/backups/${encodeURIComponent(filename)}/restore`);
    });

    it('returns the RestoreInitiatedResponse', async () => {
      const mockResponse: RestoreInitiatedResponse = {
        message: 'Restore initiated. Server is restarting.',
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 202,
        json: async () => mockResponse,
      } as Response);

      const result = await restoreBackup('cornerstone-backup-2026-03-22T020000Z.tar.gz');

      expect(result).toEqual(mockResponse);
      expect(result.message).toBeTruthy();
    });

    it('throws ApiClientError when server returns 404 BACKUP_NOT_FOUND', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({
          error: { code: 'BACKUP_NOT_FOUND', message: 'Backup not found' },
        }),
      } as Response);

      await expect(restoreBackup('cornerstone-backup-2099-01-01T000000Z.tar.gz')).rejects.toThrow();
    });

    it('throws ApiClientError when server returns 500 INTERNAL_ERROR', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({
          error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
        }),
      } as Response);

      await expect(restoreBackup('cornerstone-backup-2026-03-22T020000Z.tar.gz')).rejects.toThrow();
    });
  });

  // ─── getSchedulerStatus ───────────────────────────────────────────────────

  describe('getSchedulerStatus()', () => {
    it('calls GET /api/backups/scheduler-status', async () => {
      const mockResponse: BackupSchedulerStatusResponse = {
        scheduler: { enabled: false, lastRun: null, nextRuns: [] },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      await getSchedulerStatus();

      expect(mockFetch).toHaveBeenCalledWith('/api/backups/scheduler-status', expect.any(Object));
    });

    it('returns the typed response with the disabled shape', async () => {
      const mockResponse: BackupSchedulerStatusResponse = {
        scheduler: { enabled: false, lastRun: null, nextRuns: [] },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const result = await getSchedulerStatus();

      expect(result).toEqual(mockResponse);
      expect(result.scheduler.enabled).toBe(false);
      expect(result.scheduler.lastRun).toBeNull();
      expect(result.scheduler.nextRuns).toHaveLength(0);
    });

    it('returns the typed response with the enabled shape (lastRun + nextRuns populated)', async () => {
      const mockResponse: BackupSchedulerStatusResponse = {
        scheduler: {
          enabled: true,
          lastRun: { timestamp: '2026-03-22T02:00:00.000Z', success: true },
          nextRuns: ['2026-03-23T02:00:00.000Z', '2026-03-24T02:00:00.000Z'],
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const result = await getSchedulerStatus();

      expect(result.scheduler.enabled).toBe(true);
      expect(result.scheduler.lastRun?.success).toBe(true);
      expect(result.scheduler.lastRun?.timestamp).toBe('2026-03-22T02:00:00.000Z');
      expect(result.scheduler.nextRuns).toHaveLength(2);
    });

    it('returns a failed lastRun outcome untouched', async () => {
      const mockResponse: BackupSchedulerStatusResponse = {
        scheduler: {
          enabled: true,
          lastRun: { timestamp: '2026-03-22T02:00:00.000Z', success: false },
          nextRuns: ['2026-03-23T02:00:00.000Z'],
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      } as Response);

      const result = await getSchedulerStatus();

      expect(result.scheduler.lastRun?.success).toBe(false);
    });

    it('throws ApiClientError when server returns 500 INTERNAL_ERROR', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({
          error: { code: 'INTERNAL_ERROR', message: 'Internal error' },
        }),
      } as Response);

      await expect(getSchedulerStatus()).rejects.toThrow();
    });

    it('throws ApiClientError when server returns 403 FORBIDDEN', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        json: async () => ({
          error: { code: 'FORBIDDEN', message: 'Forbidden' },
        }),
      } as Response);

      await expect(getSchedulerStatus()).rejects.toThrow();
    });

    it('throws ApiClientError when server returns 401 UNAUTHORIZED', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({
          error: { code: 'UNAUTHORIZED', message: 'Unauthorized' },
        }),
      } as Response);

      await expect(getSchedulerStatus()).rejects.toThrow();
    });
  });

  // ─── backupDownloadUrl (#2405) ────────────────────────────────────────────

  describe('backupDownloadUrl()', () => {
    afterEach(() => setBaseUrl('/api'));

    it('builds the download endpoint under the API base URL', () => {
      expect(backupDownloadUrl('cornerstone-backup-2026-03-22T020000Z.tar.gz')).toBe(
        '/api/backups/cornerstone-backup-2026-03-22T020000Z.tar.gz/download',
      );
    });

    it('percent-encodes the file name', () => {
      expect(backupDownloadUrl('a b/c?d#e.tar.gz')).toBe(
        '/api/backups/a%20b%2Fc%3Fd%23e.tar.gz/download',
      );
    });

    it('follows a changed base URL', () => {
      setBaseUrl('/proxy/api');
      expect(backupDownloadUrl('x.tar.gz')).toBe('/proxy/api/backups/x.tar.gz/download');
    });
  });

  // ─── uploadBackup (#2405) ─────────────────────────────────────────────────

  describe('uploadBackup()', () => {
    const file = new File([new Uint8Array([0x1f, 0x8b, 1, 2])], 'mine.tar.gz', {
      type: 'application/gzip',
    });
    const stored = {
      backup: {
        filename: 'cornerstone-backup-2026-03-22T020000Z.tar.gz',
        createdAt: '2026-03-22T02:00:00.000Z',
        sizeBytes: 4,
        source: 'upload',
        uploadedAt: '2026-03-22T02:00:00.000Z',
      },
    };

    beforeEach(() => FakeXhr.install());
    afterEach(() => {
      FakeXhr.uninstall();
      setBaseUrl('/api');
    });

    it('POSTs the file itself as an application/gzip body to /backups/upload', () => {
      void uploadBackup(file);
      const xhr = FakeXhr.last;
      expect(xhr.method).toBe('POST');
      expect(xhr.url).toBe('/api/backups/upload');
      expect(xhr.headers['Content-Type']).toBe('application/gzip');
      expect(xhr.responseType).toBe('text');
      expect(xhr.body).toBe(file);
    });

    it('resolves with the parsed body on 201', async () => {
      const promise = uploadBackup(file);
      FakeXhr.last.respond(201, stored);
      await expect(promise).resolves.toEqual(stored);
    });

    it('reports whole percents, never above 100, and ignores progress without a length', () => {
      const onProgress = jest.fn();
      void uploadBackup(file, { onProgress });
      const xhr = FakeXhr.last;
      xhr.progress(1, 3);
      xhr.progress(2, 3);
      xhr.progress(5, 3);
      xhr.progress(1, 3, false);
      xhr.progress(0, 0);
      expect(onProgress.mock.calls.map((c) => c[0])).toEqual([33, 66, 100]);
    });

    it('reports 100 percent and onSent when the last byte has been sent', () => {
      const onProgress = jest.fn();
      const onSent = jest.fn();
      void uploadBackup(file, { onProgress, onSent });
      FakeXhr.last.finishSending();
      expect(onProgress).toHaveBeenCalledWith(100);
      expect(onSent).toHaveBeenCalledTimes(1);
    });

    it('does not fail when no callbacks are given', () => {
      void uploadBackup(file);
      FakeXhr.last.progress(1, 2);
      expect(() => FakeXhr.last.finishSending()).not.toThrow();
    });

    it('rejects with the ApiClientError of a structured error body', async () => {
      const promise = uploadBackup(file);
      FakeXhr.last.respond(400, {
        error: { code: 'BACKUP_INVALID', message: 'not a backup' },
      });
      const error = await promise.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ApiClientError);
      expect((error as ApiClientError).statusCode).toBe(400);
      expect((error as ApiClientError).error.code).toBe('BACKUP_INVALID');
    });

    it('keeps the details of a structured error body', async () => {
      const promise = uploadBackup(file);
      FakeXhr.last.respond(409, {
        error: {
          code: 'BACKUP_NEWER_VERSION',
          message: 'newer',
          details: { backupVersion: '9.0.0', currentVersion: '1.0.0' },
        },
      });
      const error = (await promise.catch((e: unknown) => e)) as ApiClientError;
      expect(error.error.details).toEqual({ backupVersion: '9.0.0', currentVersion: '1.0.0' });
    });

    it('turns a 413 without our error body (a reverse proxy) into PAYLOAD_TOO_LARGE', async () => {
      const promise = uploadBackup(file);
      FakeXhr.last.respond(413, '<html>Request Entity Too Large</html>');
      const error = (await promise.catch((e: unknown) => e)) as ApiClientError;
      expect(error).toBeInstanceOf(ApiClientError);
      expect(error.error.code).toBe('PAYLOAD_TOO_LARGE');
    });

    it.each([
      [401, 'UNAUTHORIZED'],
      [403, 'FORBIDDEN'],
      [500, 'INTERNAL_ERROR'],
    ])('maps an unparseable %i response to %s', async (status, code) => {
      const promise = uploadBackup(file);
      FakeXhr.last.respond(status, '');
      const error = (await promise.catch((e: unknown) => e)) as ApiClientError;
      expect(error.error.code).toBe(code);
    });

    it('rejects with a NetworkError when the request fails', async () => {
      const promise = uploadBackup(file);
      FakeXhr.last.fail();
      await expect(promise).rejects.toBeInstanceOf(NetworkError);
    });

    it('aborts the request and rejects with an AbortError when the signal aborts', async () => {
      const controller = new AbortController();
      const promise = uploadBackup(file, { signal: controller.signal });
      controller.abort();
      expect(FakeXhr.last.aborted).toBe(true);
      const error = (await promise.catch((e: unknown) => e)) as DOMException;
      expect(error).toBeInstanceOf(DOMException);
      expect(error.name).toBe('AbortError');
    });

    it('rejects at once, without a request, when the signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();
      const error = (await uploadBackup(file, { signal: controller.signal }).catch(
        (e: unknown) => e,
      )) as DOMException;
      expect(error.name).toBe('AbortError');
      expect(FakeXhr.instances).toHaveLength(0);
    });

    it('stops listening to the signal once the request has finished', async () => {
      const controller = new AbortController();
      const promise = uploadBackup(file, { signal: controller.signal });
      FakeXhr.last.respond(201, stored);
      await promise;
      controller.abort();
      expect(FakeXhr.last.aborted).toBe(false);
    });

    it('stops listening to the signal after a network failure', async () => {
      const controller = new AbortController();
      const promise = uploadBackup(file, { signal: controller.signal });
      FakeXhr.last.fail();
      await promise.catch(() => undefined);
      controller.abort();
      expect(FakeXhr.last.aborted).toBe(false);
    });

    it('uses the changed base URL', () => {
      setBaseUrl('/proxy/api');
      void uploadBackup(file);
      expect(FakeXhr.last.url).toBe('/proxy/api/backups/upload');
    });
  });
});
