import { jest } from '@jest/globals';
import type { BackupMeta } from '@cornerstone/shared';

/** jsdom's Blob has no arrayBuffer(); the upload pre-check reads the first two bytes with it. */
export function polyfillBlobArrayBuffer(): void {
  if (typeof Blob.prototype.arrayBuffer === 'function') return;
  Blob.prototype.arrayBuffer = function arrayBuffer(this: Blob): Promise<ArrayBuffer> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(this);
    });
  };
}

/** A synthetic file that starts with the gzip signature (1f 8b). */
export function makeGzipFile(name = 'house-backup.tar.gz', extraBytes = 8): File {
  return new File([new Uint8Array([0x1f, 0x8b, ...new Array(extraBytes).fill(7)])], name, {
    type: 'application/gzip',
  });
}

/** A synthetic file that is not gzip (PNG signature). */
export function makeNonGzipFile(name = 'photo.png'): File {
  return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], name, {
    type: 'image/png',
  });
}

export function makeBackupMeta(overrides: Partial<BackupMeta> = {}): BackupMeta {
  return {
    filename: 'cornerstone-backup-2026-03-22T020000Z.tar.gz',
    createdAt: '2026-03-22T02:00:00.000Z',
    sizeBytes: 102400,
    source: 'local',
    uploadedAt: null,
    ...overrides,
  };
}

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export interface UploadCall {
  file: File;
  signal: AbortSignal | undefined;
  onProgress: ((percent: number) => void) | undefined;
  onSent: (() => void) | undefined;
  done: Deferred<{ backup: BackupMeta }>;
}

/**
 * A stand-in for `uploadBackup` that records every call and lets the test finish it. Like the
 * real function it rejects with an AbortError as soon as its signal aborts.
 */
export function createUploadBackupMock() {
  const calls: UploadCall[] = [];
  const mock = jest.fn(
    (
      file: File,
      options: {
        onProgress?: (percent: number) => void;
        onSent?: () => void;
        signal?: AbortSignal;
      } = {},
    ) => {
      const done = deferred<{ backup: BackupMeta }>();
      options.signal?.addEventListener('abort', () =>
        done.reject(new DOMException('Upload aborted', 'AbortError')),
      );
      calls.push({
        file,
        signal: options.signal,
        onProgress: options.onProgress,
        onSent: options.onSent,
        done,
      });
      return done.promise;
    },
  );
  return {
    mock,
    calls,
    get last(): UploadCall {
      const call = calls[calls.length - 1];
      if (!call) throw new Error('uploadBackup was not called');
      return call;
    },
  };
}
