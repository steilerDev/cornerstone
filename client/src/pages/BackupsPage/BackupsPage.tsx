import { useState, useEffect, useRef, useCallback, type ChangeEvent, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';
import { useStatusBadgeVariants } from '../../hooks/useStatusBadgeVariants.js';
import { IntegrationsLink } from '../../navigation/IntegrationsLink.js';
import type { BackupMeta, BackupSchedulerStatus } from '@cornerstone/shared';
import { PageLayout } from '../../components/PageLayout/PageLayout.js';
import { ConfirmDialog } from '../../components/ConfirmDialog/ConfirmDialog.js';
import { EmptyState } from '../../components/EmptyState/EmptyState.js';
import { Skeleton } from '../../components/Skeleton/Skeleton.js';
import { Badge } from '../../components/Badge/Badge.js';
import { UploadStatus } from '../../components/FileList/index.js';
import { ApiClientError } from '../../lib/apiClient.js';
import { translateApiError } from '../../lib/errorTranslation.js';
import { useFormatters } from '../../lib/formatters.js';
import {
  listBackups,
  createBackup,
  deleteBackup,
  restoreBackup,
  getSchedulerStatus,
  backupDownloadUrl,
} from '../../lib/backupsApi.js';
import {
  dataTableTestId,
  type DataTableSurface,
} from '../../components/DataTable/dataTableTestId.js';
import { useBackupUpload } from './useBackupUpload.js';
import sharedStyles from '../../styles/shared.module.css';
import styles from './BackupsPage.module.css';

/** Starts the browser download of `url` without leaving the page. */
function startBrowserDownload(url: string, filename: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.hidden = true;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function isModifiedClick(event: MouseEvent): boolean {
  return event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

const UPLOAD_REASON_ID = 'backups-upload-running-reason';

export function BackupsPage() {
  const { t } = useTranslation('settings');
  const { t: tCommon } = useTranslation('common');
  const { t: tErrors } = useTranslation('errors');
  const pageTitle = tCommon('navigation.backups');
  useDocumentTitle(pageTitle);
  const { formatDate, formatDateTime, formatFileSize } = useFormatters();
  const variants = useStatusBadgeVariants();

  // Data state
  const [backups, setBackups] = useState<BackupMeta[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>('');

  // Create backup state
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string>('');

  // Delete modal state
  const [deleteTarget, setDeleteTarget] = useState<BackupMeta | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string>('');

  // Restore modal state
  const [restoreTarget, setRestoreTarget] = useState<BackupMeta | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [restoreInitiated, setRestoreInitiated] = useState(false);
  const [restoreError, setRestoreError] = useState<string>('');

  // Upload limit from the list response (null until the list has loaded)
  const [maxBytes, setMaxBytes] = useState<number | null>(null);

  // Download state
  const [downloadError, setDownloadError] = useState<string>('');

  // Live region text (one message at a time, never per percent)
  const [announcement, setAnnouncement] = useState<{ seq: number; text: string }>({
    seq: 0,
    text: '',
  });
  const announce = useCallback((text: string) => {
    setAnnouncement((prev) => ({ seq: prev.seq + 1, text }));
  }, []);

  // Focus targets
  const uploadButtonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const errorActionRef = useRef<HTMLButtonElement>(null);
  const cancelUploadRef = useRef<HTMLButtonElement>(null);
  const rowElementsRef = useRef(new Map<string, HTMLElement>());
  const pendingFocusRef = useRef<string | null>(null);
  const pendingErrorFocusRef = useRef(false);
  // A dialog on top keeps focus: the moves below wait until it has closed.
  const dialogOpen = deleteTarget !== null || restoreTarget !== null;

  // Scheduler status state
  const [schedulerStatus, setSchedulerStatus] = useState<BackupSchedulerStatus | null>(null);
  const [isSchedulerLoading, setIsSchedulerLoading] = useState(true);
  const [schedulerError, setSchedulerError] = useState<string>('');

  // Load backups on mount
  useEffect(() => {
    const loadBackupsData = async () => {
      setIsLoading(true);
      setLoadError('');

      try {
        const response = await listBackups();
        setBackups(response.backups);
        setMaxBytes(response.upload.maxBytes);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setLoadError(translateApiError(err.error.code, tErrors));
        } else {
          setLoadError(t('backups.loadError'));
        }
      } finally {
        setIsLoading(false);
      }
    };

    void loadBackupsData();
  }, [t, tErrors]);

  // Load scheduler status independently
  useEffect(() => {
    const loadSchedulerStatus = async () => {
      setIsSchedulerLoading(true);
      setSchedulerError('');
      try {
        const response = await getSchedulerStatus();
        setSchedulerStatus(response.scheduler);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setSchedulerError(translateApiError(err.error.code, tErrors));
        } else {
          setSchedulerError(t('backups.scheduler.loadError'));
        }
      } finally {
        setIsSchedulerLoading(false);
      }
    };

    void loadSchedulerStatus();
  }, [t, tErrors]);

  const handleCreateBackup = async () => {
    setIsCreating(true);
    setCreateError('');

    try {
      const response = await createBackup();
      setBackups((prev) => [
        response.backup,
        ...prev.filter((b) => b.filename !== response.backup.filename),
      ]);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setCreateError(translateApiError(err.error.code, tErrors));
      } else {
        setCreateError(t('backups.createError'));
      }
    } finally {
      setIsCreating(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;

    setIsDeleting(true);
    setDeleteError('');

    try {
      await deleteBackup(deleteTarget.filename);
      setBackups((prev) => prev.filter((b) => b.filename !== deleteTarget.filename));
      setDeleteTarget(null);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setDeleteError(translateApiError(err.error.code, tErrors));
      } else {
        setDeleteError(t('backups.deleteModal.error'));
      }
    } finally {
      setIsDeleting(false);
    }
  };

  const handleRestoreConfirm = async () => {
    if (!restoreTarget) return;

    setIsRestoring(true);
    setRestoreError('');

    try {
      await restoreBackup(restoreTarget.filename);
      setRestoreInitiated(true);
      setRestoreTarget(null);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setRestoreError(translateApiError(err.error.code, tErrors));
      } else {
        setRestoreError(t('backups.restoreModal.error'));
      }
    } finally {
      setIsRestoring(false);
    }
  };

  /** Reloads the list without the loading state (that would unmount the content). */
  const reloadSilently = useCallback(async (): Promise<BackupMeta[] | null> => {
    try {
      const response = await listBackups();
      setBackups(response.backups);
      setMaxBytes(response.upload.maxBytes);
      return response.backups;
    } catch {
      return null;
    }
  }, []);

  const upload = useBackupUpload({
    maxBytes,
    announce,
    onUploaded: (backup) => {
      // The effect below focuses the row once the reloaded list has rendered.
      pendingFocusRef.current = backup.filename;
      void reloadSilently().then((list) => {
        if (list === null) {
          setBackups((prev) =>
            prev.some((b) => b.filename === backup.filename) ? prev : [backup, ...prev],
          );
        }
      });
    },
    onCancelled: () => {
      uploadButtonRef.current?.focus();
      void reloadSilently();
    },
  });
  const uploadRunning = upload.isRunning;
  const uploadError = upload.state.phase === 'error' ? upload.state : null;

  // After an upload: focus the new row or card on the visible surface and scroll it into view.
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (pending === null || dialogOpen) return;
    const candidates = (['table', 'card'] as const).map((surface) =>
      rowElementsRef.current.get(`${surface}:${pending}`),
    );
    const target = candidates.find((el) => el && el.getClientRects().length > 0);
    if (!target) return;
    target.focus({ preventScroll: true });
    if (typeof target.scrollIntoView === 'function') {
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      target.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
    }
    pendingFocusRef.current = null;
  }, [backups, dialogOpen]);

  // An error replaces the panel the focused Cancel button was in: move focus to the banner button.
  useEffect(() => {
    pendingErrorFocusRef.current = uploadError !== null;
  }, [uploadError]);
  useEffect(() => {
    if (!pendingErrorFocusRef.current || dialogOpen) return;
    errorActionRef.current?.focus();
    pendingErrorFocusRef.current = false;
  }, [uploadError, dialogOpen]);

  // An upload started from the error banner (Retry, or a file chosen there) removes the focused
  // banner button: move focus to Cancel upload instead of letting it fall to <body>.
  const uploadPhase = upload.state.phase;
  useEffect(() => {
    if (uploadPhase !== 'uploading') return;
    const active = document.activeElement;
    if (!active || active === document.body) cancelUploadRef.current?.focus();
  }, [uploadPhase]);

  const handleFileChosen = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void upload.start(file);
  };

  const openFilePicker = () => {
    if (!uploadRunning) fileInputRef.current?.click();
  };

  const handleDownload = async (event: MouseEvent<HTMLAnchorElement>, backup: BackupMeta) => {
    // Modified clicks (new tab, save as) stay native.
    if (isModifiedClick(event)) return;
    event.preventDefault();
    setDownloadError('');
    try {
      const response = await listBackups();
      if (!response.backups.some((b) => b.filename === backup.filename)) {
        setDownloadError(t('backups.download.missing'));
        return;
      }
    } catch {
      setDownloadError(t('backups.download.failed'));
      return;
    }
    startBrowserDownload(backupDownloadUrl(backup.filename), backup.filename);
    announce(t('backups.download.started', { name: backup.filename }));
  };

  const setRowRef = (surface: DataTableSurface, backup: BackupMeta) => (el: HTMLElement | null) => {
    const key = `${surface}:${backup.filename}`;
    if (el) rowElementsRef.current.set(key, el);
    else rowElementsRef.current.delete(key);
  };

  const renderActions = (backup: BackupMeta, surface: DataTableSurface) => (
    <>
      <a
        href={backupDownloadUrl(backup.filename)}
        download
        className={styles.download}
        onClick={(event) => void handleDownload(event, backup)}
        aria-label={t('backups.actions.downloadNamed', { name: backup.filename })}
        data-testid={dataTableTestId('backup-download', backup.filename, surface)}
      >
        {t('backups.actions.download')}
      </a>
      <button
        type="button"
        className={sharedStyles.btnSecondary}
        onClick={() => {
          if (!uploadRunning) setRestoreTarget(backup);
        }}
        aria-disabled={uploadRunning || undefined}
        aria-describedby={uploadRunning ? UPLOAD_REASON_ID : undefined}
        aria-label={t('backups.actions.restoreNamed', { name: backup.filename })}
        data-testid={dataTableTestId('backup-restore-open', backup.filename, surface)}
      >
        {t('backups.actions.restore')}
      </button>
      <button
        type="button"
        className={sharedStyles.btnConfirmDelete}
        onClick={() => setDeleteTarget(backup)}
        aria-label={t('backups.actions.deleteNamed', { name: backup.filename })}
        data-testid={dataTableTestId('backup-delete-open', backup.filename, surface)}
      >
        {t('backups.actions.delete')}
      </button>
    </>
  );

  const rowProps = (backup: BackupMeta, surface: DataTableSurface) => ({
    ref: setRowRef(surface, backup),
    tabIndex: -1,
    'aria-label':
      backup.source === 'upload'
        ? t('backups.upload.rowLabel', { name: backup.filename })
        : undefined,
    'data-testid': dataTableTestId('backup-row', backup.filename, surface),
  });

  const uploadedBadge = (backup: BackupMeta) =>
    backup.source === 'upload' ? <Badge variants={variants.backupOrigin} value="uploaded" /> : null;

  // If restore has been initiated, show the restarting message
  if (restoreInitiated) {
    return (
      <PageLayout title={pageTitle}>
        <EmptyState icon="⏳" message={t('backups.restartingMessage')} />
      </PageLayout>
    );
  }

  return (
    <PageLayout title={pageTitle}>
      {/* Loading state */}
      {isLoading && <Skeleton lines={5} loadingLabel={t('backups.loading')} />}

      {/* Error state */}
      {!isLoading && loadError && (
        <div className={sharedStyles.bannerError} role="alert">
          {loadError}
        </div>
      )}

      {/* Backups content */}
      {!isLoading && (
        <>
          <section className={styles.schedulerStatus} aria-labelledby="scheduler-status-heading">
            <h2 id="scheduler-status-heading" className={styles.schedulerStatusHeading}>
              {t('backups.scheduler.heading')}
            </h2>

            {isSchedulerLoading && (
              <Skeleton lines={2} loadingLabel={t('backups.scheduler.loading')} />
            )}

            {!isSchedulerLoading && schedulerError && (
              <div className={sharedStyles.bannerError} role="alert">
                {schedulerError}
              </div>
            )}

            {!isSchedulerLoading && !schedulerError && schedulerStatus && (
              <dl className={styles.schedulerStatusGrid}>
                <div className={styles.schedulerStatusRow}>
                  <dt>{t('backups.scheduler.statusLabel')}</dt>
                  <dd>
                    <Badge
                      variants={variants.integration}
                      value={schedulerStatus.enabled ? 'on' : 'off'}
                    />
                  </dd>
                </div>

                {schedulerStatus.enabled && (
                  <>
                    <div className={styles.schedulerStatusRow}>
                      <dt>{t('backups.scheduler.lastRunLabel')}</dt>
                      <dd>
                        {schedulerStatus.lastRun ? (
                          <>
                            <span className={styles.schedulerStatusTimestamp}>
                              {formatDateTime(schedulerStatus.lastRun.timestamp)}
                            </span>
                            <Badge
                              variants={variants.backupRun}
                              value={schedulerStatus.lastRun.success ? 'succeeded' : 'failed'}
                            />
                          </>
                        ) : (
                          <span className={styles.schedulerStatusMuted}>
                            {t('backups.scheduler.noRunsYet')}
                          </span>
                        )}
                      </dd>
                    </div>

                    <div className={styles.schedulerStatusRow}>
                      <dt>{t('backups.scheduler.nextRunLabel')}</dt>
                      <dd>
                        <span className={styles.schedulerStatusTimestamp}>
                          {formatDateTime(schedulerStatus.nextRuns[0])}
                        </span>
                        {schedulerStatus.nextRuns[1] && (
                          <span className={styles.schedulerStatusMuted}>
                            {' · '}
                            {t('backups.scheduler.thenLabel')}{' '}
                            {formatDateTime(schedulerStatus.nextRuns[1])}
                          </span>
                        )}
                      </dd>
                    </div>
                  </>
                )}
              </dl>
            )}

            {!isSchedulerLoading &&
              !schedulerError &&
              schedulerStatus &&
              !schedulerStatus.enabled && (
                <p className={styles.schedulerStatusHint} data-testid="backups-scheduler-off">
                  {t('backups.scheduler.off')}{' '}
                  <IntegrationsLink anchor="automatic-backups" testId="backups-integrations-link" />
                </p>
              )}
          </section>

          <div className={styles.toolbar}>
            <button
              type="button"
              className={sharedStyles.btnPrimary}
              onClick={handleCreateBackup}
              disabled={isCreating}
            >
              {isCreating ? t('backups.creating') : t('backups.createButton')}
            </button>
            <button
              type="button"
              ref={uploadButtonRef}
              className={sharedStyles.btnSecondary}
              onClick={openFilePicker}
              aria-disabled={uploadRunning || undefined}
              aria-describedby={uploadRunning ? UPLOAD_REASON_ID : undefined}
              data-testid="backup-upload-button"
            >
              {t('backups.upload.button')}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              hidden
              accept=".gz,.tar.gz,application/gzip"
              onChange={handleFileChosen}
              data-testid="backup-upload-input"
            />
          </div>

          <div className={styles.notes}>
            {(backups.length > 0 || uploadRunning || uploadError) && (
              <p className={styles.note} data-testid="backups-keep-safe">
                {t('backups.keepSafe')}
              </p>
            )}
            <p className={styles.note} data-testid="backups-upload-note">
              {maxBytes !== null && !loadError && (
                <>{t('backups.upload.limit', { limit: formatFileSize(maxBytes) })} </>
              )}
              {t('backups.upload.kept')}
            </p>
          </div>

          {uploadRunning && (
            <span id={UPLOAD_REASON_ID} hidden>
              {t('backups.upload.running')}
            </span>
          )}

          {(upload.state.phase === 'uploading' || upload.state.phase === 'checking') && (
            <UploadStatus
              fileName={upload.state.file.name}
              sizeLabel={formatFileSize(upload.state.file.size)}
              phase={upload.state.phase}
              percent={upload.state.phase === 'uploading' ? upload.state.percent : 100}
              onCancel={upload.cancel}
              labels={{
                cancel: t('backups.upload.cancel'),
                checking: t('backups.upload.checking'),
              }}
              testIdPrefix="backup-upload-status"
              cancelRef={cancelUploadRef}
            />
          )}

          {uploadError && (
            <div
              className={`${sharedStyles.bannerError} ${styles.uploadError}`}
              role="alert"
              data-testid="backup-upload-error"
            >
              <p className={styles.uploadErrorText}>{uploadError.message}</p>
              <button
                type="button"
                ref={errorActionRef}
                className={sharedStyles.btnSecondary}
                onClick={uploadError.action === 'retry' ? upload.retry : openFilePicker}
                data-testid="backup-upload-error-action"
              >
                {uploadError.action === 'retry'
                  ? tCommon('button.retry')
                  : t('backups.upload.chooseAnother')}
              </button>
            </div>
          )}

          {createError && (
            <div className={sharedStyles.bannerError} role="alert">
              {createError}
            </div>
          )}

          {downloadError && (
            <div
              className={sharedStyles.bannerError}
              role="alert"
              data-testid="backup-download-error"
            >
              {downloadError}
            </div>
          )}

          {backups.length === 0 ? (
            <EmptyState
              icon="📦"
              message={t('backups.emptyStateMessage')}
              description={t('backups.emptyStateDescription')}
            />
          ) : (
            <div className={styles.listRoot}>
              <div className={styles.tableSurface}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th className={styles.colFilename}>{t('backups.tableHeaders.filename')}</th>
                      <th className={styles.colCreatedAt}>{t('backups.tableHeaders.createdAt')}</th>
                      <th className={styles.colSize}>{t('backups.tableHeaders.size')}</th>
                      <th className={styles.colActions}>{t('backups.tableHeaders.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {backups.map((backup) => (
                      <tr
                        key={backup.filename}
                        className={styles.row}
                        {...rowProps(backup, 'table')}
                      >
                        <td className={styles.colFilename}>
                          <span className={styles.filename}>{backup.filename}</span>
                          {uploadedBadge(backup)}
                        </td>
                        <td className={styles.colCreatedAt}>{formatDate(backup.createdAt)}</td>
                        <td className={styles.colSize}>{formatFileSize(backup.sizeBytes)}</td>
                        <td className={styles.colActions}>
                          <div className={styles.actions}>{renderActions(backup, 'table')}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className={styles.cardSurface}>
                {backups.map((backup) => (
                  <li key={backup.filename} className={styles.card} {...rowProps(backup, 'card')}>
                    <div className={styles.cardTitle}>
                      <span className={styles.filename}>{backup.filename}</span>
                      {uploadedBadge(backup)}
                    </div>
                    <p className={styles.cardMeta}>
                      <span>{formatDate(backup.createdAt)}</span>
                      <span aria-hidden="true"> · </span>
                      <span>{formatFileSize(backup.sizeBytes)}</span>
                    </p>
                    <div className={styles.cardActions}>{renderActions(backup, 'card')}</div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className={sharedStyles.srOnly} role="status" data-testid="backups-live-region">
            <span key={announcement.seq}>{announcement.text}</span>
          </div>
        </>
      )}

      {/* Delete confirmation */}
      {deleteTarget && (
        <ConfirmDialog
          title={tCommon('confirmDialog.deleteTitle', { name: deleteTarget.filename })}
          irreversible
          confirmLabel={tCommon('button.delete')}
          busyLabel={tCommon('confirmDialog.deleting')}
          busy={isDeleting}
          error={deleteError || null}
          onConfirm={() => void handleDeleteConfirm()}
          onCancel={() => setDeleteTarget(null)}
          testIdPrefix="backup-delete"
        />
      )}

      {/* Restore confirmation */}
      {restoreTarget && (
        <ConfirmDialog
          title={t('backups.restoreModal.title', { name: restoreTarget.filename })}
          lead={
            restoreTarget.source === 'upload' ? (
              <>
                <p>{t('backups.restoreModal.warning')}</p>
                <p>{t('backups.restoreModal.uploadedWarning')}</p>
              </>
            ) : (
              t('backups.restoreModal.warning')
            )
          }
          irreversible
          confirmLabel={t('backups.restoreModal.confirm')}
          busyLabel={t('backups.restoreModal.confirming')}
          busy={isRestoring}
          error={restoreError || null}
          onConfirm={() => void handleRestoreConfirm()}
          onCancel={() => setRestoreTarget(null)}
          testIdPrefix="backup-restore"
        />
      )}
    </PageLayout>
  );
}

export default BackupsPage;
