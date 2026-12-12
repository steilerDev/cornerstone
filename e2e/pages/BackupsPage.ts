/**
 * Page Object Model for the Backups page (/settings/backups)
 */

import type { Page, Locator, Route } from '@playwright/test';
import { ROUTES } from '../fixtures/testData.js';
import type { BackupMeta, BackupSchedulerStatus } from '@cornerstone/shared';

/** A local backup entry for a mocked list (#2405 added `source` and `uploadedAt`). */
export function mockBackupMeta(overrides: Partial<BackupMeta> = {}): BackupMeta {
  return {
    filename: 'cornerstone-backup-2026-03-22T100000Z.tar.gz',
    createdAt: '2026-03-22T10:00:00.000Z',
    sizeBytes: 1048576,
    source: 'local',
    uploadedAt: null,
    ...overrides,
  };
}

/** An uploaded backup entry (server-made name, Uploaded badge). */
export function mockUploadedBackupMeta(overrides: Partial<BackupMeta> = {}): BackupMeta {
  return mockBackupMeta({
    filename: 'cornerstone-upload-2026-03-25T090000Z-created-2026-03-20T070000Z.tar.gz',
    createdAt: '2026-03-20T07:00:00.000Z',
    source: 'upload',
    uploadedAt: '2026-03-25T09:00:00.000Z',
    ...overrides,
  });
}

/** Upload limit used by mocked lists: 20 MB (the real default is 20 GB). */
export const MOCK_UPLOAD_MAX_BYTES = 20 * 1024 * 1024;

/** Test ids of a list row part: table `<prefix>-<file>`, card `<prefix>-mobile-<file>`. */
function rowPartIds(prefix: string, filename: string): string[] {
  return [`${prefix}-${filename}`, `${prefix}-mobile-${filename}`];
}

export class BackupsPage {
  readonly page: Page;
  readonly heading: Locator;
  readonly createBackupButton: Locator;
  readonly backupTable: Locator;
  readonly emptyState: Locator;
  readonly errorBanner: Locator;

  // Toolbar, notes and live region (#2405)
  readonly uploadButton: Locator;
  /** The hidden file input behind Upload backup (use `setInputFiles`). */
  readonly fileInput: Locator;
  readonly keepSafeNote: Locator;
  readonly uploadNote: Locator;
  readonly liveRegion: Locator;

  // Upload panel and banners (#2405)
  readonly uploadStatus: Locator;
  readonly uploadProgress: Locator;
  readonly uploadChecking: Locator;
  readonly uploadCancelButton: Locator;
  readonly uploadError: Locator;
  readonly uploadErrorAction: Locator;
  readonly downloadError: Locator;

  // Delete modal (conditionally rendered — use .not.toBeVisible() for absent checks)
  readonly deleteModal: Locator;
  readonly deleteConfirmButton: Locator;
  readonly deleteCancelButton: Locator;
  readonly deleteFilenameText: Locator;
  readonly deleteWarningText: Locator;

  // Restore modal (conditionally rendered — use .not.toBeVisible() for absent checks)
  readonly restoreModal: Locator;
  readonly restoreConfirmButton: Locator;
  readonly restoreCancelButton: Locator;
  readonly restoreWarningText: Locator;

  // Scheduler status section (Scoped via aria-labelledby to avoid collisions with other
  // page content.)
  readonly schedulerSection: Locator;
  readonly schedulerHeading: Locator;
  readonly schedulerErrorBanner: Locator;
  /** "Automatic backups are off." line shown when the scheduler is off. */
  readonly schedulerDisabledHint: Locator;
  /** Admin-only "See Integrations" link inside the off hint. */
  readonly schedulerIntegrationsLink: Locator;
  readonly schedulerNoRunsYetText: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { level: 1, name: 'Backups', exact: true });
    this.createBackupButton = page.getByRole('button', { name: /Create Backup|Creating backup/i });
    this.backupTable = page.locator('table');
    this.emptyState = page.getByText('No backups yet', { exact: false });
    this.errorBanner = page.locator('[role="alert"]');

    this.uploadButton = page.getByTestId('backup-upload-button');
    this.fileInput = page.getByTestId('backup-upload-input');
    this.keepSafeNote = page.getByTestId('backups-keep-safe');
    this.uploadNote = page.getByTestId('backups-upload-note');
    this.liveRegion = page.getByTestId('backups-live-region');
    this.uploadStatus = page.getByTestId('backup-upload-status');
    this.uploadProgress = page.getByTestId('backup-upload-status-progress');
    this.uploadChecking = page.getByTestId('backup-upload-status-checking');
    this.uploadCancelButton = page.getByTestId('backup-upload-status-cancel');
    this.uploadError = page.getByTestId('backup-upload-error');
    this.uploadErrorAction = page.getByTestId('backup-upload-error-action');
    this.downloadError = page.getByTestId('backup-download-error');

    this.schedulerSection = page.locator('section[aria-labelledby="scheduler-status-heading"]');
    this.schedulerHeading = page.locator('#scheduler-status-heading');
    this.schedulerErrorBanner = this.schedulerSection.locator('[role="alert"]');
    this.schedulerDisabledHint = page.getByTestId('backups-scheduler-off');
    this.schedulerIntegrationsLink = page.getByTestId('backups-integrations-link');
    this.schedulerNoRunsYetText = this.schedulerSection.getByText(
      'No automatic backups have run yet',
      { exact: false },
    );

    // Delete dialog: the shared ConfirmDialog (role="alertdialog", #2209), title "Delete <file>?"
    this.deleteModal = page
      .getByRole('alertdialog')
      .filter({ has: page.getByTestId('backup-delete-cancel') });
    this.deleteConfirmButton = this.deleteModal.getByTestId('backup-delete-confirm');
    this.deleteCancelButton = this.deleteModal.getByTestId('backup-delete-cancel');
    // The file name is part of the dialog title
    this.deleteFilenameText = this.deleteModal.getByRole('heading', { level: 2 });
    this.deleteWarningText = this.deleteModal.getByText("This can't be undone.");

    // Restore dialog: ConfirmDialog, title "Restore <file>?", confirm "Restore"
    this.restoreModal = page
      .getByRole('alertdialog')
      .filter({ has: page.getByTestId('backup-restore-cancel') });
    this.restoreConfirmButton = this.restoreModal.getByTestId('backup-restore-confirm');
    this.restoreCancelButton = this.restoreModal.getByTestId('backup-restore-cancel');
    this.restoreWarningText = this.restoreModal.getByText(
      'permanently replace all current application data',
      { exact: false },
    );
  }

  async goto(): Promise<void> {
    await this.page.goto(ROUTES.backups);
    // Wait for heading to confirm navigation completed and page rendered
    await this.heading.waitFor({ state: 'visible' });
  }

  /**
   * Wait for the page to finish loading (empty state, a visible row on either surface, or
   * error banner visible). Races between the possible loaded states: the table is hidden on
   * narrow lists, where the card list shows instead.
   */
  async waitForLoaded(): Promise<void> {
    await Promise.race([
      this.emptyState.waitFor({ state: 'visible' }),
      this.visibleRows.first().waitFor({ state: 'visible' }),
      this.errorBanner.first().waitFor({ state: 'visible' }),
    ]);
  }

  /** Every backup row on the surface that is visible (table row or card). */
  get visibleRows(): Locator {
    return this.page.locator('[data-testid^="backup-row-"]').filter({ visible: true });
  }

  /** The visible row (table or card) of one backup file. */
  row(filename: string): Locator {
    return this.page
      .locator(
        rowPartIds('backup-row', filename)
          .map((id) => `[data-testid="${id}"]`)
          .join(', '),
      )
      .filter({ visible: true });
  }

  /** The visible row of the first uploaded backup (name starts with `cornerstone-upload-`). */
  get uploadedRows(): Locator {
    return this.page
      .locator('[data-testid^="backup-row-"][data-testid*="cornerstone-upload-"]')
      .filter({
        visible: true,
      });
  }

  /** The Uploaded badge text inside a row. */
  uploadedBadge(row: Locator): Locator {
    return row.getByText('Uploaded', { exact: true });
  }

  private rowAction(prefix: string, filename: string): Locator {
    return this.page
      .locator(
        rowPartIds(prefix, filename)
          .map((id) => `[data-testid="${id}"]`)
          .join(', '),
      )
      .filter({ visible: true });
  }

  /** The Download link of a file's visible row. */
  downloadLink(filename: string): Locator {
    return this.rowAction('backup-download', filename);
  }

  /** The Restore button of a file's visible row. */
  restoreButton(filename: string): Locator {
    return this.rowAction('backup-restore-open', filename);
  }

  /** The Delete button of a file's visible row. */
  deleteButton(filename: string): Locator {
    return this.rowAction('backup-delete-open', filename);
  }

  /** Choose a file in the hidden input (the same path as the native picker). */
  async chooseFile(file: { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
    await this.fileInput.setInputFiles(file);
  }

  /**
   * Mock `GET /api/backups` with a list (or a function returning the list at request time);
   * other methods fall through to the next route.
   */
  async mockList(
    backups: BackupMeta[] | (() => BackupMeta[]),
    maxBytes: number = MOCK_UPLOAD_MAX_BYTES,
  ): Promise<void> {
    await this.page.route('**/api/backups', async (route, request) => {
      if (request.method() !== 'GET') {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          backups: typeof backups === 'function' ? backups() : backups,
          upload: { maxBytes },
        }),
      });
    });
  }

  async clickCreateBackup(): Promise<void> {
    const responsePromise = this.page.waitForResponse(
      (r) => r.url().includes('/api/backups') && r.request().method() === 'POST',
    );
    await this.createBackupButton.click();
    await responsePromise;
  }

  async getBackupRows(): Promise<Locator[]> {
    return this.backupTable.locator('tbody tr').all();
  }

  async clickDeleteForRow(index: number): Promise<void> {
    const rows = await this.getBackupRows();
    const row = rows[index];
    if (!row) throw new Error(`No backup row at index ${index}`);
    await row.getByRole('button', { name: /^Delete / }).click();
    await this.deleteModal.waitFor({ state: 'visible' });
  }

  async clickRestoreForRow(index: number): Promise<void> {
    const rows = await this.getBackupRows();
    const row = rows[index];
    if (!row) throw new Error(`No backup row at index ${index}`);
    await row.getByRole('button', { name: /^Restore / }).click();
    await this.restoreModal.waitFor({ state: 'visible' });
  }

  async confirmDelete(): Promise<void> {
    const responsePromise = this.page.waitForResponse(
      (r) => r.url().includes('/api/backups/') && r.request().method() === 'DELETE',
    );
    await this.deleteConfirmButton.click();
    await responsePromise;
  }

  /**
   * Locate the <dd> value cell for a scheduler status row, matched by its <dt> label text.
   * The dt/dd pair are siblings inside a single `.schedulerStatusRow` wrapper div.
   */
  private schedulerRowValue(dtLabel: string): Locator {
    return this.schedulerSection
      .locator('dt', { hasText: dtLabel })
      .locator('xpath=following-sibling::dd[1]');
  }

  /** The "Automatic backups" row value — contains the On/Off badge. */
  get schedulerStatusValue(): Locator {
    return this.schedulerRowValue('Automatic backups');
  }

  /** The "Last scheduled run" row value — contains the timestamp + Succeeded/Failed badge,
   * or the "No automatic backups have run yet" muted text. */
  get schedulerLastRunValue(): Locator {
    return this.schedulerRowValue('Last scheduled run');
  }

  /** The "Next scheduled run" row value — contains the primary time and optional "then" text. */
  get schedulerNextRunValue(): Locator {
    return this.schedulerRowValue('Next scheduled run');
  }

  /**
   * Wait for the scheduler status section to finish loading — races between the possible
   * terminal states (status rendered or error banner).
   */
  async waitForSchedulerLoaded(): Promise<void> {
    await Promise.race([
      this.schedulerStatusValue.waitFor({ state: 'visible' }),
      this.schedulerErrorBanner.waitFor({ state: 'visible' }),
    ]);
  }

  /**
   * Mock GET /api/backups/scheduler-status.
   *
   * @param status - HTTP status code to return (200 for a normal payload, 500/503 for errors)
   * @param body - Response body. For status 200, pass a `BackupSchedulerStatus` object (it will
   *   be wrapped in `{ scheduler: ... }`). For error statuses, pass the raw error envelope.
   */
  async mockSchedulerStatus(
    status: number,
    body: BackupSchedulerStatus | { error: { code: string; message: string } },
  ): Promise<void> {
    await this.page.route('**/api/backups/scheduler-status', async (route: Route) => {
      const responseBody = status === 200 ? { scheduler: body } : body;
      await route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(responseBody),
      });
    });
  }
}
