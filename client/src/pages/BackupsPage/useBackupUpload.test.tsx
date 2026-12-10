/**
 * @jest-environment jsdom
 */
import { jest, describe, it, expect, beforeAll, beforeEach, afterEach } from '@jest/globals';
import { renderHook, act, waitFor } from '@testing-library/react';
import { ApiClientError, NetworkError } from '../../lib/apiClient.js';
import enErrors from '../../i18n/en/errors.json';
import {
  createUploadBackupMock,
  makeBackupMeta,
  makeGzipFile,
  makeNonGzipFile,
  polyfillBlobArrayBuffer,
} from '../../test/backupUploadFixtures.js';
import type * as BackupsApiTypes from '../../lib/backupsApi.js';
import type { ErrorCode } from '@cornerstone/shared';

const upload = createUploadBackupMock();
jest.unstable_mockModule('../../lib/backupsApi.js', () => ({
  uploadBackup: upload.mock as unknown as typeof BackupsApiTypes.uploadBackup,
}));

const mockShowToast = jest.fn();
jest.unstable_mockModule('../../components/Toast/ToastContext.js', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}));

// useFormatters needs a LocaleProvider; the hook only formats sizes for the "too large" text.
jest.unstable_mockModule('../../lib/formatters.js', () => ({
  useFormatters: () => ({
    formatFileSize: (bytes: number) =>
      bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`,
  }),
}));

const { useBackupUpload } = await import('./useBackupUpload.js');

const MB = 1024 * 1024;

function apiError(code: ErrorCode, details?: Record<string, unknown>, status = 400) {
  return new ApiClientError(status, { code, message: 'server prose', details });
}

function setup(maxBytes: number | null = 10 * MB) {
  const onUploaded = jest.fn();
  const onCancelled = jest.fn();
  const announce = jest.fn();
  const view = renderHook(
    (props: { maxBytes: number | null }) =>
      useBackupUpload({ maxBytes: props.maxBytes, onUploaded, onCancelled, announce }),
    { initialProps: { maxBytes } },
  );
  return { ...view, onUploaded, onCancelled, announce };
}

/** Starts an upload of a valid file and waits until the (mocked) request is on its way. */
async function startRunning(h: ReturnType<typeof setup>, file = makeGzipFile()) {
  const calls = upload.calls.length;
  await act(async () => {
    void h.result.current.start(file);
  });
  await waitFor(() => expect(upload.calls.length).toBe(calls + 1));
  return file;
}

beforeAll(() => polyfillBlobArrayBuffer());
beforeEach(() => {
  upload.calls.length = 0;
  upload.mock.mockClear();
  mockShowToast.mockClear();
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('useBackupUpload', () => {
  describe('before anything is sent', () => {
    it('starts idle and not running', () => {
      const h = setup();
      expect(h.result.current.state).toEqual({ phase: 'idle' });
      expect(h.result.current.isRunning).toBe(false);
    });

    it('refuses a file over the limit with the size and the limit, and sends nothing', async () => {
      const h = setup(1024);
      const big = new File([new Uint8Array(2048)], 'big.tar.gz');
      await act(async () => h.result.current.start(big));
      expect(upload.mock).not.toHaveBeenCalled();
      expect(h.result.current.state).toEqual({
        phase: 'error',
        file: big,
        message: 'This file is too large (2.0 KB). The limit is 1.0 KB.',
        action: 'chooseAnother',
      });
      expect(h.result.current.isRunning).toBe(false);
    });

    it('accepts a file exactly at the limit', async () => {
      const file = makeGzipFile('exact.tar.gz', 8); // 10 bytes
      const h = setup(file.size);
      await startRunning(h, file);
      expect(upload.last.file).toBe(file);
    });

    it('sends without a size check while the limit is still unknown', async () => {
      const h = setup(null);
      await startRunning(
        h,
        new File([new Uint8Array([0x1f, 0x8b, ...new Array(5000).fill(1)])], 'x'),
      );
      expect(h.result.current.state.phase).toBe('uploading');
    });

    it('refuses a file that is not gzip with the invalid-backup text, and sends nothing', async () => {
      const h = setup();
      const png = makeNonGzipFile();
      await act(async () => h.result.current.start(png));
      expect(upload.mock).not.toHaveBeenCalled();
      expect(h.result.current.state).toEqual({
        phase: 'error',
        file: png,
        message: enErrors.BACKUP_INVALID,
        action: 'chooseAnother',
      });
    });

    it.each([
      ['an empty file', new File([], 'empty.tar.gz')],
      ['a one-byte file', new File([new Uint8Array([0x1f])], 'one.tar.gz')],
    ])('refuses %s as invalid', async (_label, file) => {
      const h = setup();
      await act(async () => h.result.current.start(file));
      expect(upload.mock).not.toHaveBeenCalled();
      expect(h.result.current.state).toMatchObject({
        phase: 'error',
        message: enErrors.BACKUP_INVALID,
        action: 'chooseAnother',
      });
    });

    it('refuses a file whose first byte is wrong', async () => {
      const h = setup();
      const file = new File([new Uint8Array([0x1e, 0x8b, 1, 2])], 'off.tar.gz');
      await act(async () => h.result.current.start(file));
      expect(upload.mock).not.toHaveBeenCalled();
      expect(h.result.current.state.phase).toBe('error');
    });

    it('refuses a file whose second byte is wrong', async () => {
      const h = setup();
      const file = new File([new Uint8Array([0x1f, 0x8c, 1, 2])], 'near.tar.gz');
      await act(async () => h.result.current.start(file));
      expect(upload.mock).not.toHaveBeenCalled();
      expect(h.result.current.state.phase).toBe('error');
    });

    it('checks the size before the signature (a big non-gzip file says "too large")', async () => {
      const h = setup(4);
      await act(async () => h.result.current.start(makeNonGzipFile()));
      expect(h.result.current.state).toMatchObject({
        phase: 'error',
        message: expect.stringContaining('too large') as unknown as string,
      });
    });

    it('shows the generic failure with Retry when the file cannot be read, and sends nothing', async () => {
      const h = setup();
      const file = makeGzipFile();
      Object.defineProperty(file, 'slice', {
        value: () => ({ arrayBuffer: () => Promise.reject(new Error('NotReadableError')) }),
      });
      await act(async () => h.result.current.start(file));
      expect(upload.mock).not.toHaveBeenCalled();
      expect(h.result.current.state).toEqual({
        phase: 'error',
        file,
        message: 'The upload failed. Try again.',
        action: 'retry',
      });
      expect(h.result.current.isRunning).toBe(false);
    });

    it('ignores an unreadable file after unmount', async () => {
      const h = setup();
      const file = makeGzipFile();
      Object.defineProperty(file, 'slice', {
        value: () => ({ arrayBuffer: () => Promise.reject(new Error('x')) }),
      });
      let started!: Promise<void>;
      act(() => {
        started = h.result.current.start(file);
      });
      h.unmount();
      await started;
      expect(upload.mock).not.toHaveBeenCalled();
    });

    it('does not announce anything for a refused file', async () => {
      const h = setup();
      await act(async () => h.result.current.start(makeNonGzipFile()));
      expect(h.announce).not.toHaveBeenCalled();
    });
  });

  describe('a successful upload', () => {
    it('goes uploading at 0 percent, announces the start, and uses the file and an abort signal', async () => {
      const h = setup();
      const file = await startRunning(h);
      expect(h.result.current.state).toEqual({ phase: 'uploading', file, percent: 0 });
      expect(h.result.current.isRunning).toBe(true);
      expect(h.announce).toHaveBeenCalledWith('Uploading house-backup.tar.gz.');
      expect(upload.last.file).toBe(file);
      expect(upload.last.signal?.aborted).toBe(false);
    });

    it('follows progress without announcing any percent', async () => {
      const h = setup();
      const file = await startRunning(h);
      act(() => upload.last.onProgress?.(37));
      expect(h.result.current.state).toEqual({ phase: 'uploading', file, percent: 37 });
      act(() => upload.last.onProgress?.(80));
      expect(h.result.current.state).toEqual({ phase: 'uploading', file, percent: 80 });
      expect(h.announce).toHaveBeenCalledTimes(1);
    });

    it('moves to checking when the last byte is sent, and announces it once', async () => {
      const h = setup();
      const file = await startRunning(h);
      act(() => upload.last.onSent?.());
      expect(h.result.current.state).toEqual({ phase: 'checking', file });
      expect(h.result.current.isRunning).toBe(true);
      expect(h.announce).toHaveBeenLastCalledWith('Checking the backup…');
      expect(h.announce).toHaveBeenCalledTimes(2);
    });

    it('returns to idle, announces the stored name and reports the backup', async () => {
      const h = setup();
      await startRunning(h);
      act(() => upload.last.onSent?.());
      const stored = makeBackupMeta({ filename: 'server-made-name.tar.gz', source: 'upload' });
      await act(async () => upload.last.done.resolve({ backup: stored }));
      expect(h.result.current.state).toEqual({ phase: 'idle' });
      expect(h.result.current.isRunning).toBe(false);
      expect(h.announce).toHaveBeenLastCalledWith('Backup server-made-name.tar.gz uploaded.');
      expect(h.onUploaded).toHaveBeenCalledWith(stored);
      expect(h.onCancelled).not.toHaveBeenCalled();
    });

    it('lets a second upload follow the first', async () => {
      const h = setup();
      await startRunning(h);
      await act(async () => upload.last.done.resolve({ backup: makeBackupMeta() }));
      await startRunning(h, makeGzipFile('second.tar.gz'));
      expect(h.result.current.state).toMatchObject({ phase: 'uploading' });
      expect(upload.calls).toHaveLength(2);
    });

    it('uses the latest callbacks, not the ones from the first render', async () => {
      const first = jest.fn();
      const second = jest.fn();
      const { result, rerender } = renderHook(
        (props: { onUploaded: () => void }) =>
          useBackupUpload({
            maxBytes: null,
            onUploaded: props.onUploaded,
            onCancelled: jest.fn(),
            announce: jest.fn(),
          }),
        { initialProps: { onUploaded: first } },
      );
      await act(async () => {
        void result.current.start(makeGzipFile());
      });
      await waitFor(() => expect(upload.calls).toHaveLength(1));
      rerender({ onUploaded: second });
      await act(async () => upload.last.done.resolve({ backup: makeBackupMeta() }));
      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledTimes(1);
    });
  });

  describe('error texts and buttons', () => {
    async function failWith(error: unknown, h = setup()) {
      await startRunning(h);
      await act(async () => upload.last.done.reject(error));
      return h;
    }

    it.each([
      ['BACKUP_INVALID', enErrors.BACKUP_INVALID],
      ['BACKUP_DAMAGED', enErrors.BACKUP_DAMAGED],
    ] as const)('%s shows its own text with "choose another file"', async (code, text) => {
      const h = await failWith(apiError(code));
      expect(h.result.current.state).toMatchObject({
        phase: 'error',
        message: text,
        action: 'chooseAnother',
      });
      expect(h.result.current.isRunning).toBe(false);
    });

    it('BACKUP_UPLOAD_TOO_LARGE names the file size and the limit from the server details', async () => {
      const file = makeGzipFile('mine.tar.gz', 8); // 10 bytes
      const h = setup(10 * MB);
      await startRunning(h, file);
      await act(async () =>
        upload.last.done.reject(apiError('BACKUP_UPLOAD_TOO_LARGE', { maxBytes: 2048 }, 413)),
      );
      expect(h.result.current.state).toMatchObject({
        message: 'This file is too large (10 B). The limit is 2.0 KB.',
        action: 'chooseAnother',
      });
    });

    it('BACKUP_UPLOAD_TOO_LARGE falls back to the list limit when the details carry none', async () => {
      const h = setup(4096);
      await startRunning(h, makeGzipFile('mine.tar.gz', 8));
      await act(async () => upload.last.done.reject(apiError('BACKUP_UPLOAD_TOO_LARGE', {}, 413)));
      expect(h.result.current.state).toMatchObject({
        message: 'This file is too large (10 B). The limit is 4.0 KB.',
      });
    });

    it('BACKUP_UPLOAD_TOO_LARGE ignores a non-numeric maxBytes detail', async () => {
      const h = setup(4096);
      await startRunning(h);
      await act(async () =>
        upload.last.done.reject(apiError('BACKUP_UPLOAD_TOO_LARGE', { maxBytes: 'lots' }, 413)),
      );
      expect(h.result.current.state).toMatchObject({
        message: expect.stringContaining('The limit is 4.0 KB') as unknown as string,
      });
    });

    it('BACKUP_UPLOAD_TOO_LARGE with no limit anywhere uses the generic translated text', async () => {
      const h = setup(null);
      await startRunning(h);
      await act(async () =>
        upload.last.done.reject(apiError('BACKUP_UPLOAD_TOO_LARGE', undefined, 413)),
      );
      expect(h.result.current.state).toMatchObject({
        message: enErrors.BACKUP_UPLOAD_TOO_LARGE,
        action: 'chooseAnother',
      });
    });

    it('a proxy 413 (PAYLOAD_TOO_LARGE) says the proxy limit is too low', async () => {
      const h = await failWith(apiError('PAYLOAD_TOO_LARGE', undefined, 413));
      expect(h.result.current.state).toMatchObject({
        message:
          'The file is too large for the proxy in front of Cornerstone. Raise its upload limit, then try again.',
        action: 'chooseAnother',
      });
    });

    it('BACKUP_NEWER_VERSION names both versions from the details', async () => {
      const h = await failWith(
        apiError('BACKUP_NEWER_VERSION', { backupVersion: '9.1.0', currentVersion: '1.2.3' }, 409),
      );
      expect(h.result.current.state).toMatchObject({
        message:
          'This backup was made with Cornerstone 9.1.0. This is version 1.2.3. Update Cornerstone first, then upload it again.',
        action: 'chooseAnother',
      });
    });

    it('BACKUP_NEWER_VERSION takes the app version when the details have no current version', async () => {
      const h = await failWith(apiError('BACKUP_NEWER_VERSION', { backupVersion: '9.1.0' }, 409));
      expect(h.result.current.state).toMatchObject({
        message: expect.stringContaining('This is version 0.0.0-test.') as unknown as string,
      });
    });

    it('BACKUP_NEWER_VERSION without a backup version uses the "newer version" text', async () => {
      const h = await failWith(
        apiError('BACKUP_NEWER_VERSION', { backupVersion: null, currentVersion: '1.2.3' }, 409),
      );
      expect(h.result.current.state).toMatchObject({
        message:
          'This backup was made with a newer version of Cornerstone than this one (1.2.3). Update Cornerstone first, then upload it again.',
        action: 'chooseAnother',
      });
    });

    it('BACKUP_NEWER_VERSION without any details uses the unknown-version text and the app version', async () => {
      const h = await failWith(apiError('BACKUP_NEWER_VERSION', undefined, 409));
      expect(h.result.current.state).toMatchObject({
        message: expect.stringContaining('than this one (0.0.0-test)') as unknown as string,
      });
    });

    it('treats an empty-string version detail as missing', async () => {
      const h = await failWith(
        apiError('BACKUP_NEWER_VERSION', { backupVersion: '', currentVersion: '' }, 409),
      );
      expect(h.result.current.state).toMatchObject({
        message: expect.stringContaining('than this one (0.0.0-test)') as unknown as string,
      });
    });

    it.each([
      ['BACKUP_UPLOAD_NO_SPACE', 507],
      ['BACKUP_UPLOAD_IN_PROGRESS', 409],
      ['UNAUTHORIZED', 401],
      ['FORBIDDEN', 403],
    ] as const)('%s shows its translated text with Retry', async (code, status) => {
      const h = await failWith(apiError(code, undefined, status));
      expect(h.result.current.state).toMatchObject({
        phase: 'error',
        message: enErrors[code],
        action: 'retry',
      });
    });

    it('a lost connection says nothing was saved, with Retry', async () => {
      const h = await failWith(new NetworkError('Network request failed', null));
      expect(h.result.current.state).toMatchObject({
        message:
          'The connection was lost before the upload finished. Nothing was saved. Check your connection and try again.',
        action: 'retry',
      });
    });

    it.each([
      [
        'BACKUP_FAILED (its text says "could not be created")',
        apiError('BACKUP_FAILED', undefined, 500),
      ],
      ['INTERNAL_ERROR', apiError('INTERNAL_ERROR', undefined, 500)],
      ['RATE_LIMIT_EXCEEDED', apiError('RATE_LIMIT_EXCEEDED', undefined, 429)],
      ['an unknown Error', new Error('boom')],
      ['a thrown string', 'boom'],
      ['a DOMException that is not an abort', new DOMException('quota', 'QuotaExceededError')],
    ])('%s shows "The upload failed. Try again." with Retry', async (_label, error) => {
      const h = await failWith(error);
      expect(h.result.current.state).toMatchObject({
        message: 'The upload failed. Try again.',
        action: 'retry',
      });
      expect((h.result.current.state as { message: string }).message).not.toBe(
        enErrors.BACKUP_FAILED,
      );
    });

    it('never shows server prose from the error body', async () => {
      const h = await failWith(apiError('BACKUP_DAMAGED'));
      expect((h.result.current.state as { message: string }).message).not.toContain('server prose');
    });

    it('keeps the chosen file in the error state for Retry', async () => {
      const h = setup();
      const file = await startRunning(h);
      await act(async () => upload.last.done.reject(apiError('BACKUP_FAILED', undefined, 500)));
      expect((h.result.current.state as { file: File }).file).toBe(file);
    });

    it('does not announce a failure (the host shows an alert and moves focus)', async () => {
      const h = await failWith(apiError('BACKUP_FAILED', undefined, 500));
      expect(h.announce).toHaveBeenCalledTimes(1); // only "Uploading …"
      expect(h.onUploaded).not.toHaveBeenCalled();
    });

    it('can fail while the server was checking', async () => {
      const h = setup();
      await startRunning(h);
      act(() => upload.last.onSent?.());
      await act(async () => upload.last.done.reject(apiError('BACKUP_DAMAGED')));
      expect(h.result.current.state).toMatchObject({ phase: 'error', action: 'chooseAnother' });
    });
  });

  describe('retry', () => {
    it('sends the kept file again and clears the error', async () => {
      const h = setup();
      const file = await startRunning(h);
      await act(async () => upload.last.done.reject(new NetworkError('x', null)));
      expect(h.result.current.state.phase).toBe('error');

      await act(async () => {
        h.result.current.retry();
      });
      await waitFor(() => expect(upload.calls).toHaveLength(2));
      expect(upload.last.file).toBe(file);
      expect(h.result.current.state).toEqual({ phase: 'uploading', file, percent: 0 });
    });

    it('re-runs the pre-checks on the kept file', async () => {
      const h = setup(null);
      const png = makeNonGzipFile();
      await act(async () => h.result.current.start(png));
      await act(async () => {
        h.result.current.retry();
      });
      await waitFor(() => expect(h.result.current.state.phase).toBe('error'));
      expect(upload.mock).not.toHaveBeenCalled();
    });

    it('does nothing while idle', async () => {
      const h = setup();
      await act(async () => {
        h.result.current.retry();
      });
      expect(upload.mock).not.toHaveBeenCalled();
      expect(h.result.current.state).toEqual({ phase: 'idle' });
    });

    it('does nothing while an upload is running', async () => {
      const h = setup();
      await startRunning(h);
      await act(async () => {
        h.result.current.retry();
      });
      expect(upload.calls).toHaveLength(1);
    });

    it('can succeed after a failed first try', async () => {
      const h = setup();
      await startRunning(h);
      await act(async () => upload.last.done.reject(new NetworkError('x', null)));
      await act(async () => {
        h.result.current.retry();
      });
      await waitFor(() => expect(upload.calls).toHaveLength(2));
      await act(async () => upload.last.done.resolve({ backup: makeBackupMeta() }));
      expect(h.result.current.state).toEqual({ phase: 'idle' });
      expect(h.onUploaded).toHaveBeenCalledTimes(1);
    });
  });

  describe('cancel', () => {
    it.each(['uploading', 'checking'] as const)(
      'while %s: aborts the request, returns to idle, announces and reports it',
      async (phase) => {
        const h = setup();
        await startRunning(h);
        if (phase === 'checking') act(() => upload.last.onSent?.());
        expect(h.result.current.state.phase).toBe(phase);

        await act(async () => h.result.current.cancel());

        expect(upload.last.signal?.aborted).toBe(true);
        expect(h.result.current.state).toEqual({ phase: 'idle' });
        expect(h.result.current.isRunning).toBe(false);
        expect(h.announce).toHaveBeenLastCalledWith('Upload cancelled.');
        expect(h.onCancelled).toHaveBeenCalledTimes(1);
        expect(h.onUploaded).not.toHaveBeenCalled();
        expect(mockShowToast).not.toHaveBeenCalled();
      },
    );

    it('shows no error after the abort rejection arrives', async () => {
      const h = setup();
      await startRunning(h);
      await act(async () => h.result.current.cancel());
      await act(async () => Promise.resolve());
      expect(h.result.current.state).toEqual({ phase: 'idle' });
    });

    it('ignores a response that races with the cancel', async () => {
      const h = setup();
      await startRunning(h);
      await act(async () => h.result.current.cancel());
      await act(async () => upload.last.done.resolve({ backup: makeBackupMeta() }));
      expect(h.onUploaded).not.toHaveBeenCalled();
      expect(h.announce).not.toHaveBeenCalledWith(expect.stringContaining('uploaded.'));
      expect(h.result.current.state).toEqual({ phase: 'idle' });
    });

    it('ignores progress and "sent" events that arrive after the cancel', async () => {
      const h = setup();
      await startRunning(h);
      await act(async () => h.result.current.cancel());
      act(() => {
        upload.last.onProgress?.(55);
        upload.last.onSent?.();
      });
      expect(h.result.current.state).toEqual({ phase: 'idle' });
      expect(h.announce).not.toHaveBeenCalledWith('Checking the backup…');
    });

    it('does nothing when no upload is running', async () => {
      const h = setup();
      await act(async () => h.result.current.cancel());
      expect(h.announce).not.toHaveBeenCalled();
      expect(h.onCancelled).not.toHaveBeenCalled();
    });

    it('does nothing after a failure', async () => {
      const h = setup();
      await startRunning(h);
      await act(async () => upload.last.done.reject(new NetworkError('x', null)));
      await act(async () => h.result.current.cancel());
      expect(h.onCancelled).not.toHaveBeenCalled();
      expect(h.result.current.state.phase).toBe('error');
    });

    it('does nothing twice when clicked twice', async () => {
      const h = setup();
      await startRunning(h);
      await act(async () => {
        h.result.current.cancel();
        h.result.current.cancel();
      });
      expect(h.onCancelled).toHaveBeenCalledTimes(1);
    });

    it('allows a new upload right after a cancel, unaffected by the old one', async () => {
      const h = setup();
      await startRunning(h);
      await act(async () => h.result.current.cancel());
      const second = await startRunning(h, makeGzipFile('again.tar.gz'));
      expect(upload.calls[0]!.signal?.aborted).toBe(true);
      expect(upload.last.signal?.aborted).toBe(false);
      expect(h.result.current.state).toEqual({ phase: 'uploading', file: second, percent: 0 });
    });
  });

  describe('a newer start replaces an older one', () => {
    it('ignores the finished older upload and keeps the newer state', async () => {
      const h = setup();
      await startRunning(h, makeGzipFile('first.tar.gz'));
      const firstCall = upload.last;
      await startRunning(h, makeGzipFile('second.tar.gz'));
      await act(async () => firstCall.done.resolve({ backup: makeBackupMeta() }));
      expect(h.onUploaded).not.toHaveBeenCalled();
      expect(h.result.current.state).toMatchObject({ phase: 'uploading' });
      expect((h.result.current.state as { file: File }).file.name).toBe('second.tar.gz');
    });

    it('ignores a failure of the older upload', async () => {
      const h = setup();
      await startRunning(h, makeGzipFile('first.tar.gz'));
      const firstCall = upload.last;
      await startRunning(h, makeGzipFile('second.tar.gz'));
      await act(async () => firstCall.done.reject(new NetworkError('x', null)));
      expect(h.result.current.state.phase).toBe('uploading');
    });
  });

  describe('leaving the page with beforeunload', () => {
    function guards(spy: jest.SpiedFunction<typeof window.addEventListener>) {
      return spy.mock.calls.filter((c) => c[0] === 'beforeunload');
    }

    it('adds no guard while idle', () => {
      const add = jest.spyOn(window, 'addEventListener');
      setup();
      expect(guards(add)).toHaveLength(0);
    });

    it('adds a guard while uploading, which asks the browser to confirm', async () => {
      const add = jest.spyOn(window, 'addEventListener');
      const h = setup();
      await startRunning(h);
      const calls = guards(add);
      expect(calls).toHaveLength(1);
      const handler = calls[0]![1] as (event: BeforeUnloadEvent) => void;
      const event = { preventDefault: jest.fn(), returnValue: undefined as unknown };
      handler(event as unknown as BeforeUnloadEvent);
      expect(event.preventDefault).toHaveBeenCalledTimes(1);
      expect(event.returnValue).toBe('');
    });

    it('keeps the same guard across the checking phase (no re-add)', async () => {
      const add = jest.spyOn(window, 'addEventListener');
      const h = setup();
      await startRunning(h);
      act(() => upload.last.onProgress?.(50));
      act(() => upload.last.onSent?.());
      expect(guards(add)).toHaveLength(1);
    });

    it.each([
      ['it succeeds', async () => upload.last.done.resolve({ backup: makeBackupMeta() })],
      ['it fails', async () => upload.last.done.reject(new NetworkError('x', null))],
    ])('removes the guard when %s', async (_label, finish) => {
      const remove = jest.spyOn(window, 'removeEventListener');
      const h = setup();
      await startRunning(h);
      await act(finish);
      expect(remove.mock.calls.filter((c) => c[0] === 'beforeunload')).toHaveLength(1);
    });

    it('removes the guard when the upload is cancelled', async () => {
      const remove = jest.spyOn(window, 'removeEventListener');
      const h = setup();
      await startRunning(h);
      await act(async () => h.result.current.cancel());
      expect(remove.mock.calls.filter((c) => c[0] === 'beforeunload')).toHaveLength(1);
    });

    it('removes the guard on unmount and no closing browser tab is asked afterwards', async () => {
      const add = jest.spyOn(window, 'addEventListener');
      const remove = jest.spyOn(window, 'removeEventListener');
      const h = setup();
      await startRunning(h);
      h.unmount();
      const added = guards(add)[0]![1];
      expect(remove.mock.calls.some((c) => c[0] === 'beforeunload' && c[1] === added)).toBe(true);
    });
  });

  describe('leaving the page inside the app', () => {
    it('aborts a running upload and shows an info toast, so it is never lost silently', async () => {
      const h = setup();
      await startRunning(h);
      h.unmount();
      expect(upload.last.signal?.aborted).toBe(true);
      expect(mockShowToast).toHaveBeenCalledTimes(1);
      expect(mockShowToast).toHaveBeenCalledWith(
        'info',
        'The upload stopped because you left the page. Nothing was saved.',
      );
    });

    it('does the same while the server is checking the file', async () => {
      const h = setup();
      await startRunning(h);
      act(() => upload.last.onSent?.());
      h.unmount();
      expect(upload.last.signal?.aborted).toBe(true);
      expect(mockShowToast).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['idle', async () => undefined],
      ['after success', async () => upload.last.done.resolve({ backup: makeBackupMeta() })],
      ['after failure', async () => upload.last.done.reject(new NetworkError('x', null))],
      ['after cancel', async () => undefined],
    ])('shows no toast when nothing runs (%s)', async (label, finish) => {
      const h = setup();
      if (label !== 'idle') {
        await startRunning(h);
        if (label === 'after cancel') await act(async () => h.result.current.cancel());
        else await act(finish);
      }
      h.unmount();
      expect(mockShowToast).not.toHaveBeenCalled();
    });

    it('does not touch state or callbacks when the response arrives after unmount', async () => {
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const h = setup();
      await startRunning(h);
      const call = upload.last;
      h.unmount();
      call.onProgress?.(70);
      call.onSent?.();
      call.done.resolve({ backup: makeBackupMeta() });
      await Promise.resolve();
      await Promise.resolve();
      expect(h.onUploaded).not.toHaveBeenCalled();
      expect(h.announce).not.toHaveBeenCalledWith(expect.stringContaining('uploaded.'));
      expect(errors).not.toHaveBeenCalled();
    });

    it('does not start the request when unmounted during the signature check', async () => {
      const h = setup();
      let started!: Promise<void>;
      act(() => {
        started = h.result.current.start(makeGzipFile());
      });
      h.unmount();
      await started;
      expect(upload.mock).not.toHaveBeenCalled();
    });

    it('does not set an error state when unmounted during the signature check of a bad file', async () => {
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const h = setup();
      let started!: Promise<void>;
      act(() => {
        started = h.result.current.start(makeNonGzipFile());
      });
      h.unmount();
      await started;
      expect(errors).not.toHaveBeenCalled();
    });

    it('ignores a failure that arrives after unmount', async () => {
      const h = setup();
      await startRunning(h);
      const call = upload.last;
      h.unmount();
      call.done.reject(new NetworkError('x', null));
      await Promise.resolve();
      expect(mockShowToast).toHaveBeenCalledTimes(1); // only the toast of the unmount
    });
  });

  describe('limit changes', () => {
    it('applies a new limit to the next start', async () => {
      const file = makeGzipFile('mine.tar.gz', 8); // 10 bytes
      const h = setup(5);
      await act(async () => h.result.current.start(file));
      expect(h.result.current.state.phase).toBe('error');
      h.rerender({ maxBytes: 10 });
      await startRunning(h, file);
      expect(h.result.current.state.phase).toBe('uploading');
    });
  });
});
