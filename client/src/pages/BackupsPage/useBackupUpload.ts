import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BackupMeta } from '@cornerstone/shared';
import { ApiClientError, NetworkError } from '../../lib/apiClient.js';
import { translateApiError } from '../../lib/errorTranslation.js';
import { useFormatters } from '../../lib/formatters.js';
import { uploadBackup } from '../../lib/backupsApi.js';
import { useToast } from '../../components/Toast/ToastContext.js';

/** The button of the error banner: pick another file, or send the kept file again. */
export type UploadErrorAction = 'chooseAnother' | 'retry';

export type UploadState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'uploading'; readonly file: File; readonly percent: number }
  | { readonly phase: 'checking'; readonly file: File }
  | {
      readonly phase: 'error';
      readonly file: File;
      readonly message: string;
      readonly action: UploadErrorAction;
    };

export interface UseBackupUploadOptions {
  /** Upload limit from the list response; null while unknown (no size pre-check then). */
  readonly maxBytes: number | null;
  /** The server stored the file. */
  readonly onUploaded: (backup: BackupMeta) => void;
  /** The user cancelled a running upload. */
  readonly onCancelled: () => void;
  /** Polite announcement in the page's live region. */
  readonly announce: (message: string) => void;
}

const GZIP_MAGIC = [0x1f, 0x8b] as const;

async function hasGzipSignature(file: File): Promise<boolean> {
  if (file.size < GZIP_MAGIC.length) return false;
  const head = new Uint8Array(await file.slice(0, GZIP_MAGIC.length).arrayBuffer());
  return head[0] === GZIP_MAGIC[0] && head[1] === GZIP_MAGIC[1];
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function stringDetail(details: Record<string, unknown> | undefined, key: string): string | null {
  const value = details?.[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

function numberDetail(details: Record<string, unknown> | undefined, key: string): number | null {
  const value = details?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * The upload state machine of Settings > Backups: size and signature pre-checks, XHR upload with
 * progress, Cancel, Retry, a `beforeunload` guard while it runs, and an abort with a toast when
 * the page unmounts (the app cannot block in-app navigation, so a stop is never silent).
 */
export function useBackupUpload({
  maxBytes,
  onUploaded,
  onCancelled,
  announce,
}: UseBackupUploadOptions) {
  const { t } = useTranslation('settings');
  const { t: tErrors } = useTranslation('errors');
  const { formatFileSize } = useFormatters();
  const { showToast } = useToast();
  const [state, setState] = useState<UploadState>({ phase: 'idle' });

  const controllerRef = useRef<AbortController | null>(null);
  const runRef = useRef(0);
  const mountedRef = useRef(true);
  const callbacksRef = useRef({ onUploaded, onCancelled, announce });
  useEffect(() => {
    callbacksRef.current = { onUploaded, onCancelled, announce };
  });

  const isRunning = state.phase === 'uploading' || state.phase === 'checking';

  const describeError = useCallback(
    (error: unknown, file: File): { message: string; action: UploadErrorAction } => {
      const chooseAnother = (message: string) => ({
        message,
        action: 'chooseAnother' as const,
      });
      const retry = (message: string) => ({ message, action: 'retry' as const });

      if (error instanceof NetworkError) return retry(t('backups.upload.connectionLost'));
      if (!(error instanceof ApiClientError)) return retry(t('backups.upload.failed'));

      const { code, details } = error.error;
      switch (code) {
        case 'BACKUP_INVALID':
        case 'BACKUP_DAMAGED':
          return chooseAnother(translateApiError(code, tErrors));
        case 'BACKUP_UPLOAD_TOO_LARGE': {
          const limit = numberDetail(details, 'maxBytes') ?? maxBytes;
          return chooseAnother(
            limit === null
              ? translateApiError(code, tErrors)
              : t('backups.upload.tooLarge', {
                  size: formatFileSize(file.size),
                  limit: formatFileSize(limit),
                }),
          );
        }
        case 'PAYLOAD_TOO_LARGE':
          return chooseAnother(t('backups.upload.proxyTooLarge'));
        case 'BACKUP_NEWER_VERSION': {
          const backupVersion = stringDetail(details, 'backupVersion');
          const currentVersion = stringDetail(details, 'currentVersion') ?? __APP_VERSION__;
          return chooseAnother(
            backupVersion === null
              ? t('backups.upload.newerVersionUnknown', { currentVersion })
              : t('backups.upload.newerVersion', { backupVersion, currentVersion }),
          );
        }
        case 'BACKUP_UPLOAD_NO_SPACE':
        case 'BACKUP_UPLOAD_IN_PROGRESS':
        case 'UNAUTHORIZED':
        case 'FORBIDDEN':
          return retry(translateApiError(code, tErrors));
        default:
          // Includes BACKUP_FAILED: its text says "could not be created".
          return retry(t('backups.upload.failed'));
      }
    },
    [formatFileSize, maxBytes, t, tErrors],
  );

  const start = useCallback(
    async (file: File) => {
      const run = ++runRef.current;
      const current = () => mountedRef.current && runRef.current === run;

      if (maxBytes !== null && file.size > maxBytes) {
        setState({
          phase: 'error',
          file,
          message: t('backups.upload.tooLarge', {
            size: formatFileSize(file.size),
            limit: formatFileSize(maxBytes),
          }),
          action: 'chooseAnother',
        });
        return;
      }
      let isGzip: boolean;
      try {
        isGzip = await hasGzipSignature(file);
      } catch {
        // The file cannot be read (moved, or a cloud file that is not on the device).
        if (!current()) return;
        setState({ phase: 'error', file, message: t('backups.upload.failed'), action: 'retry' });
        return;
      }
      if (!isGzip) {
        if (!current()) return;
        setState({
          phase: 'error',
          file,
          message: translateApiError('BACKUP_INVALID', tErrors),
          action: 'chooseAnother',
        });
        return;
      }
      if (!current()) return;

      const controller = new AbortController();
      controllerRef.current = controller;
      setState({ phase: 'uploading', file, percent: 0 });
      callbacksRef.current.announce(t('backups.upload.uploading', { name: file.name }));

      try {
        const response = await uploadBackup(file, {
          signal: controller.signal,
          onProgress: (percent) => {
            if (current()) setState({ phase: 'uploading', file, percent });
          },
          onSent: () => {
            if (!current()) return;
            setState({ phase: 'checking', file });
            callbacksRef.current.announce(t('backups.upload.checking'));
          },
        });
        if (!current()) return;
        controllerRef.current = null;
        setState({ phase: 'idle' });
        callbacksRef.current.announce(t('backups.upload.done', { name: response.backup.filename }));
        callbacksRef.current.onUploaded(response.backup);
      } catch (error) {
        if (!current() || isAbortError(error)) return;
        controllerRef.current = null;
        setState({ phase: 'error', file, ...describeError(error, file) });
      }
    },
    [describeError, formatFileSize, maxBytes, t, tErrors],
  );

  const cancel = useCallback(() => {
    if (!controllerRef.current) return;
    runRef.current += 1;
    controllerRef.current.abort();
    controllerRef.current = null;
    setState({ phase: 'idle' });
    callbacksRef.current.announce(t('backups.upload.cancelled'));
    callbacksRef.current.onCancelled();
  }, [t]);

  const retry = useCallback(() => {
    if (state.phase === 'error') void start(state.file);
  }, [start, state]);

  // The browser asks before closing or reloading while a file is on its way.
  useEffect(() => {
    if (!isRunning) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [isRunning]);

  // Leaving in-app stops the upload; the toast makes sure that is never silent (R4).
  const toastRef = useRef({ showToast, message: t('backups.upload.stoppedByLeaving') });
  useEffect(() => {
    toastRef.current = { showToast, message: t('backups.upload.stoppedByLeaving') };
  });
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (controllerRef.current) {
        controllerRef.current.abort();
        controllerRef.current = null;
        toastRef.current.showToast('info', toastRef.current.message);
      }
    };
  }, []);

  return { state, isRunning, start, cancel, retry };
}
