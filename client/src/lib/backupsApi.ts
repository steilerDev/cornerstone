import { get, post, del, getBaseUrl, toApiClientError, NetworkError } from './apiClient.js';
import type {
  BackupListResponse,
  BackupResponse,
  RestoreInitiatedResponse,
  BackupSchedulerStatusResponse,
} from '@cornerstone/shared';

/**
 * List all backup archives.
 */
export function listBackups(): Promise<BackupListResponse> {
  return get<BackupListResponse>('/backups');
}

/**
 * Create a new backup archive.
 */
export function createBackup(): Promise<BackupResponse> {
  return post<BackupResponse>('/backups');
}

/**
 * Delete a backup archive by filename.
 */
export function deleteBackup(filename: string): Promise<void> {
  return del<void>(`/backups/${encodeURIComponent(filename)}`);
}

/**
 * Restore a backup archive by filename.
 * Initiates the restore process and restarts the server.
 */
export function restoreBackup(filename: string): Promise<RestoreInitiatedResponse> {
  return post<RestoreInitiatedResponse>(`/backups/${encodeURIComponent(filename)}/restore`);
}

/**
 * Get the automatic backup scheduler's current status.
 */
export function getSchedulerStatus(): Promise<BackupSchedulerStatusResponse> {
  return get<BackupSchedulerStatusResponse>('/backups/scheduler-status');
}

/**
 * URL of a backup's download endpoint. The endpoint answers errors as JSON, so the page checks
 * the list first (see BackupsPage) and then starts the browser download with this link.
 */
export function backupDownloadUrl(filename: string): string {
  return `${getBaseUrl()}/backups/${encodeURIComponent(filename)}/download`;
}

export interface UploadBackupOptions {
  /** Whole percent of the body sent so far (0 to 100). */
  onProgress?: (percent: number) => void;
  /** The last byte left the browser; the server is now checking the file. */
  onSent?: () => void;
  signal?: AbortSignal;
}

function parseBody(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * Upload a backup archive as a raw `application/gzip` body. Uses XMLHttpRequest because `fetch`
 * has no upload progress. Rejects with ApiClientError (non-2xx; a 413 without our error body
 * comes from a reverse proxy and becomes PAYLOAD_TOO_LARGE), NetworkError, or an AbortError
 * DOMException when `signal` aborts.
 */
export function uploadBackup(
  file: File,
  options: UploadBackupOptions = {},
): Promise<BackupResponse> {
  const { onProgress, onSent, signal } = options;
  return new Promise<BackupResponse>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Upload aborted', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbortSignal = () => xhr.abort();
    const cleanup = () => signal?.removeEventListener('abort', onAbortSignal);

    xhr.open('POST', `${getBaseUrl()}/backups/upload`);
    xhr.setRequestHeader('Content-Type', 'application/gzip');
    xhr.responseType = 'text';

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(Math.min(100, Math.floor((event.loaded / event.total) * 100)));
      }
    };
    xhr.upload.onload = () => {
      onProgress?.(100);
      onSent?.();
    };
    xhr.onload = () => {
      cleanup();
      const body = parseBody(xhr.responseText);
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(body as BackupResponse);
      } else {
        reject(toApiClientError(xhr.status, body));
      }
    };
    xhr.onerror = () => {
      cleanup();
      reject(new NetworkError('Network request failed', null));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException('Upload aborted', 'AbortError'));
    };

    signal?.addEventListener('abort', onAbortSignal, { once: true });
    xhr.send(file);
  });
}
