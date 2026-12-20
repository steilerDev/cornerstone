/**
 * E2E tests for the Backups page download and upload surfaces (#2405), against mocked endpoints.
 * The real backend path (create, download, upload, restore) is `backup-upload-roundtrip.spec.ts`.
 *
 * Scenarios covered:
 * - U1 [responsive] List: Download link per row, Uploaded badge on uploaded rows only, the keep-safe
 *   and limit notes, no keep-safe note while the list is empty
 * - U2 Restore dialog: the extra paragraph shows for an uploaded backup, not for a local one
 * - U3 [responsive] Progress panel while uploading, Cancel closes it, announces, focuses the button
 * - U4 [responsive] A proxy 413 without our error body: the proxy message
 * - U5 [responsive] Connection lost, then Retry sends the kept file and the row gets the focus
 * - U6 Leaving the page during an upload shows the info toast
 * - U7 Download of a file that is gone: banner, no download, list unchanged; a failing list: banner
 * - U8 A file that is too large or not a gzip file is refused before anything is sent
 * - U9 Restore and Upload backup are aria-disabled while an upload runs; Delete stays usable
 * - U10 [responsive] 320 px: cards, no sideways scroll, 44 px targets, axe in both themes with the
 *   error banner, and with the upload panel
 * - U11 [responsive] German labels
 *
 * All data is synthetic. The upload endpoint is mocked, so no file is ever stored.
 */

import { gzipSync } from 'node:zlib';
import type { Page, Route } from '@playwright/test';
import { test, expect } from '../../fixtures/auth.js';
import { enableDarkTheme } from '../../fixtures/darkMode.js';
import {
  expectNoAxeViolations,
  expectNoHorizontalOverflow,
  expectTouchTargets,
} from '../../fixtures/a11y.js';
import { AppShellPage } from '../../pages/AppShellPage.js';
import {
  BackupsPage,
  MOCK_UPLOAD_MAX_BYTES,
  mockBackupMeta,
  mockUploadedBackupMeta,
} from '../../pages/BackupsPage.js';
import { ToastRegion } from '../../pages/components/ToastRegion.js';
import { API } from '../../fixtures/testData.js';

const LOCAL = mockBackupMeta();
const UPLOADED = mockUploadedBackupMeta();
const UPLOAD_URL = '**/api/backups/upload';

/** A small valid gzip stream: passes the page's signature check, never reaches a real server. */
const GZIP_FILE = {
  name: 'my-house-backup.tar.gz',
  mimeType: 'application/gzip',
  buffer: gzipSync(Buffer.from('synthetic backup content')),
};

/**
 * Hold the upload request until `release()` is called, so the panel stays on screen. After the
 * release the request is aborted (nothing is stored).
 */
async function holdUpload(page: Page): Promise<{ release: () => void; hits: () => number }> {
  let hits = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(UPLOAD_URL, async (route: Route) => {
    hits += 1;
    await gate;
    await route.abort('failed').catch(() => undefined);
  });
  return { release, hits: () => hits };
}

test.describe('Backups page: download and upload surfaces (mocked)', () => {
  test(
    'U1: rows have a Download link, only uploaded rows have the badge, notes show the limit',
    { tag: '@responsive' },
    async ({ page }) => {
      const backups = new BackupsPage(page);
      await backups.mockList([LOCAL, UPLOADED]);
      await backups.goto();
      await backups.waitForLoaded();

      const localRow = backups.row(LOCAL.filename);
      const uploadedRow = backups.row(UPLOADED.filename);
      await expect(localRow).toBeVisible();
      await expect(uploadedRow).toBeVisible();

      // Then: each row has a Download link to the endpoint, named after its file
      for (const meta of [LOCAL, UPLOADED]) {
        const link = backups.downloadLink(meta.filename);
        await expect(link).toHaveAttribute(
          'href',
          `${API.backups}/${encodeURIComponent(meta.filename)}/download`,
        );
        await expect(link).toHaveAttribute('download', '');
        await expect(link).toHaveAccessibleName(`Download ${meta.filename}`);
        await expect(backups.restoreButton(meta.filename)).toHaveAccessibleName(
          `Restore ${meta.filename}`,
        );
        await expect(backups.deleteButton(meta.filename)).toHaveAccessibleName(
          `Delete ${meta.filename}`,
        );
      }

      // And: the Uploaded badge is on the uploaded row only
      await expect(backups.uploadedBadge(uploadedRow)).toBeVisible();
      await expect(backups.uploadedBadge(localRow)).toHaveCount(0);

      // And: the safety note and the limit and retention note are visible
      await expect(backups.keepSafeNote).toContainText('Keep downloaded backups safe');
      await expect(backups.uploadNote).toContainText('You can upload a backup of up to 20');
      await expect(backups.uploadNote).toContainText(
        'Uploaded backups stay until you delete them.',
      );
      await expect(backups.uploadButton).toBeVisible();
    },
  );

  test('U1b: the safety note is not shown while the list is empty, the limit note is', async ({
    page,
  }) => {
    const backups = new BackupsPage(page);
    await backups.mockList([]);
    await backups.goto();
    await backups.waitForLoaded();

    await expect(backups.emptyState).toBeVisible();
    await expect(backups.keepSafeNote).toHaveCount(0);
    await expect(backups.uploadNote).toContainText('Uploaded backups stay until you delete them.');
  });

  test('U2: the restore dialog explains users and tokens for an uploaded backup only', async ({
    page,
  }) => {
    const backups = new BackupsPage(page);
    await backups.mockList([LOCAL, UPLOADED]);
    await backups.goto();
    await backups.waitForLoaded();
    const extra = backups.restoreModal.getByText('Users and passwords from this backup replace', {
      exact: false,
    });

    await backups.restoreButton(UPLOADED.filename).click();
    await expect(backups.restoreModal).toBeVisible();
    await expect(backups.restoreWarningText).toBeVisible();
    await expect(extra).toBeVisible();
    await expect(extra).toContainText('API tokens must be set up again');
    await backups.restoreCancelButton.click();
    await expect(backups.restoreModal).not.toBeVisible();

    await backups.restoreButton(LOCAL.filename).click();
    await expect(backups.restoreModal).toBeVisible();
    await expect(backups.restoreWarningText).toBeVisible();
    await expect(extra).toHaveCount(0);
  });

  test(
    'U3: the panel shows progress, Cancel closes it, announces it and focuses Upload backup',
    { tag: '@responsive' },
    async ({ page }) => {
      const backups = new BackupsPage(page);
      await backups.mockList([LOCAL]);
      const held = await holdUpload(page);
      await backups.goto();
      await backups.waitForLoaded();

      await backups.chooseFile(GZIP_FILE);

      // Then: the panel names the file, shows a progress bar and Cancel
      await expect(backups.uploadStatus).toBeVisible();
      await expect(backups.uploadStatus).toContainText(GZIP_FILE.name);
      await expect(backups.uploadProgress).toBeVisible();
      await expect(backups.uploadCancelButton).toHaveText('Cancel upload');
      await expect(backups.liveRegion).toContainText(`Uploading ${GZIP_FILE.name}.`);

      // When: Cancel
      await backups.uploadCancelButton.click();

      // Then: the panel is gone, nothing failed, the page says so and the focus is on the button
      await expect(backups.uploadStatus).toHaveCount(0);
      await expect(backups.uploadError).toHaveCount(0);
      await expect(backups.liveRegion).toContainText('Upload cancelled.');
      await expect(backups.uploadButton).toBeFocused();
      await expect(backups.row(LOCAL.filename)).toBeVisible();
      held.release();
    },
  );

  test(
    'U4: a proxy 413 without our error body names the proxy',
    { tag: '@responsive' },
    async ({ page }) => {
      const backups = new BackupsPage(page);
      await backups.mockList([LOCAL]);
      await page.route(UPLOAD_URL, (route) =>
        route.fulfill({
          status: 413,
          contentType: 'text/html',
          body: '<html><body>413 Request Entity Too Large</body></html>',
        }),
      );
      await backups.goto();
      await backups.waitForLoaded();

      await backups.chooseFile(GZIP_FILE);

      await expect(backups.uploadError).toContainText(
        'too large for the proxy in front of Cornerstone',
      );
      await expect(backups.uploadErrorAction).toHaveText('Choose another file');
      await expect(backups.uploadErrorAction).toBeFocused();
      await expect(backups.row(LOCAL.filename)).toBeVisible();
    },
  );

  test(
    'U5: connection lost, then Retry sends the kept file and focuses the new row',
    { tag: '@responsive' },
    async ({ page }) => {
      const backups = new BackupsPage(page);
      const list = [LOCAL];
      await backups.mockList(() => [...list]);
      let attempts = 0;
      await page.route(UPLOAD_URL, async (route) => {
        attempts += 1;
        if (attempts === 1) {
          await route.abort('failed');
          return;
        }
        list.unshift(UPLOADED);
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ backup: UPLOADED }),
        });
      });
      await backups.goto();
      await backups.waitForLoaded();

      await backups.chooseFile(GZIP_FILE);

      // Then: the banner says nothing was saved and offers Retry, focused
      await expect(backups.uploadError).toContainText('The connection was lost');
      await expect(backups.uploadError).toContainText('Nothing was saved.');
      await expect(backups.uploadErrorAction).toHaveText('Retry');
      await expect(backups.uploadErrorAction).toBeFocused();
      await expect(backups.row(UPLOADED.filename)).toHaveCount(0);

      // When: Retry
      await backups.uploadErrorAction.click();

      // Then: the banner closes, the new row has the badge and the focus, the page announces it
      await expect(backups.uploadError).toHaveCount(0);
      const row = backups.row(UPLOADED.filename);
      await expect(row).toBeVisible();
      await expect(backups.uploadedBadge(row)).toBeVisible();
      await expect(row).toBeFocused();
      await expect(backups.liveRegion).toContainText(`Backup ${UPLOADED.filename} uploaded.`);
      expect(attempts).toBe(2);
    },
  );

  test('U6: leaving the page during an upload stops it and shows an info toast', async ({
    page,
  }) => {
    const backups = new BackupsPage(page);
    const shell = new AppShellPage(page);
    const toasts = new ToastRegion(page);
    await backups.mockList([LOCAL]);
    const held = await holdUpload(page);
    await backups.goto();
    await backups.waitForLoaded();
    await backups.chooseFile(GZIP_FILE);
    await expect(backups.uploadStatus).toBeVisible();

    // When: the user moves to another page inside the app
    await shell.navigateTo('home');

    // Then: the stop is announced, never silent
    await expect(toasts.infoToast).toContainText('The upload stopped because you left the page.');
    await expect(toasts.infoToast).toContainText('Nothing was saved.');
    held.release();
  });

  test('U7: Download of a file that is gone shows a banner and starts no download', async ({
    page,
  }) => {
    const backups = new BackupsPage(page);
    // The page checks the list first: the second answer no longer has the file
    let calls = 0;
    await backups.mockList(() => {
      calls += 1;
      return calls === 1 ? [LOCAL] : [];
    });
    const downloads: string[] = [];
    page.on('download', (download) => downloads.push(download.suggestedFilename()));
    await backups.goto();
    await backups.waitForLoaded();

    await backups.downloadLink(LOCAL.filename).click();

    await expect(backups.downloadError).toHaveText('This backup is no longer on the server.');
    // The list stays as it was
    await expect(backups.row(LOCAL.filename)).toBeVisible();
    expect(downloads).toEqual([]);
  });

  test('U7b: Download while the list cannot be loaded shows a banner and starts no download', async ({
    page,
  }) => {
    const backups = new BackupsPage(page);
    let calls = 0;
    await page.route(`**${API.backups}`, async (route, request) => {
      if (request.method() !== 'GET') {
        await route.fallback();
        return;
      }
      calls += 1;
      if (calls > 1) {
        await route.abort('failed');
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ backups: [LOCAL], upload: { maxBytes: MOCK_UPLOAD_MAX_BYTES } }),
      });
    });
    const downloads: string[] = [];
    page.on('download', (download) => downloads.push(download.suggestedFilename()));
    await backups.goto();
    await backups.waitForLoaded();

    await backups.downloadLink(LOCAL.filename).click();

    await expect(backups.downloadError).toHaveText('The download could not start. Try again.');
    await expect(backups.row(LOCAL.filename)).toBeVisible();
    expect(downloads).toEqual([]);
  });

  test('U8: a too large file and a non-gzip file are refused before anything is sent', async ({
    page,
  }) => {
    const backups = new BackupsPage(page);
    // A 1 KiB limit makes a small file "too large" without a big buffer
    await backups.mockList([LOCAL], 1024);
    let sent = 0;
    await page.route(UPLOAD_URL, async (route) => {
      sent += 1;
      await route.abort('failed');
    });
    await backups.goto();
    await backups.waitForLoaded();
    await expect(backups.uploadNote).toContainText('up to 1.0 KB');

    // When: a file above the limit
    await backups.chooseFile({
      name: 'big.tar.gz',
      mimeType: 'application/gzip',
      buffer: gzipSync(Buffer.alloc(4096, 'x'.charCodeAt(0)), { level: 0 }),
    });

    // Then: the message names its size and the limit
    await expect(backups.uploadError).toContainText('This file is too large (');
    await expect(backups.uploadError).toContainText('The limit is 1.0 KB.');
    await expect(backups.uploadErrorAction).toHaveText('Choose another file');

    // When: a text file with a .tar.gz name (a small one, within the limit)
    await backups.chooseFile({
      name: 'notes.tar.gz',
      mimeType: 'application/gzip',
      buffer: Buffer.from('this is plain text'),
    });

    // Then: it is not a Cornerstone backup
    await expect(backups.uploadError).toContainText('This file is not a Cornerstone backup.');
    expect(sent).toBe(0);
    await expect(backups.row(LOCAL.filename)).toBeVisible();
  });

  test('U9: Restore and Upload backup are aria-disabled during an upload; Delete stays usable', async ({
    page,
  }) => {
    const backups = new BackupsPage(page);
    await backups.mockList([LOCAL]);
    const held = await holdUpload(page);
    await backups.goto();
    await backups.waitForLoaded();
    await backups.chooseFile(GZIP_FILE);
    await expect(backups.uploadStatus).toBeVisible();

    // Then: the two actions that would break the upload say why
    await expect(backups.uploadButton).toHaveAttribute('aria-disabled', 'true');
    await expect(backups.restoreButton(LOCAL.filename)).toHaveAttribute('aria-disabled', 'true');
    await expect(backups.restoreButton(LOCAL.filename)).toHaveAccessibleDescription(
      'An upload is running.',
    );

    // And: clicking Restore opens nothing
    // (force: an aria-disabled button is still clickable, it just does nothing)
    await backups.restoreButton(LOCAL.filename).click({ force: true });
    await expect(backups.restoreModal).not.toBeVisible();

    // And: Delete stays usable
    await backups.deleteButton(LOCAL.filename).click();
    await expect(backups.deleteModal).toBeVisible();
    await backups.deleteCancelButton.click();

    held.release();
  });

  test(
    'U10a: at 320 px the cards fit, the error banner is readable and axe is clean in both themes',
    { tag: '@responsive' },
    async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 720 });
      const longName = mockUploadedBackupMeta({
        filename:
          'cornerstone-upload-2026-03-25T090000Z-created-2026-03-20T070000Z-very-long-name.tar.gz',
      });
      const backups = new BackupsPage(page);
      await backups.mockList([LOCAL, longName]);
      await backups.goto();
      await backups.waitForLoaded();

      // Then: the card list shows (the table does not)
      await expect(page.getByTestId(`backup-row-mobile-${LOCAL.filename}`)).toBeVisible();
      await expect(page.getByTestId(`backup-row-${LOCAL.filename}`)).toBeHidden();

      // When: a refused file puts the error banner on screen
      await backups.chooseFile({
        name: 'notes.tar.gz',
        mimeType: 'application/gzip',
        buffer: Buffer.from('plain text'),
      });
      await expect(backups.uploadError).toBeVisible();

      // Then: no sideways scroll, 44 px targets, axe in both themes
      await expectNoHorizontalOverflow(page, { label: 'backups 320 error' });
      await expectTouchTargets(page, { label: 'backups 320 error' });
      await expectNoAxeViolations(page, { label: 'backups 320 error light' });
      await enableDarkTheme(page);
      await expectNoAxeViolations(page, { label: 'backups 320 error dark' });
    },
  );

  test(
    'U10b: at 320 px the upload panel fits and axe is clean in both themes',
    { tag: '@responsive' },
    async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 720 });
      const backups = new BackupsPage(page);
      await backups.mockList([LOCAL, UPLOADED]);
      const held = await holdUpload(page);
      await backups.goto();
      await backups.waitForLoaded();
      await backups.chooseFile({
        ...GZIP_FILE,
        name: 'a-rather-long-backup-file-name-for-the-house-project-2026-03-25.tar.gz',
      });
      await expect(backups.uploadStatus).toBeVisible();

      await expectNoHorizontalOverflow(page, { label: 'backups 320 panel' });
      await expectTouchTargets(page, { label: 'backups 320 panel' });
      await expectNoAxeViolations(page, { label: 'backups 320 panel light' });
      await enableDarkTheme(page);
      await expectNoAxeViolations(page, { label: 'backups 320 panel dark' });
      held.release();
    },
  );

  test.describe('German', () => {
    // First visit with a German browser: the admin has no stored language preference
    test.use({ locale: 'de-DE' });

    test(
      'U11: labels, badge and the restore note are in German',
      { tag: '@responsive' },
      async ({ page }) => {
        const backups = new BackupsPage(page);
        await backups.mockList([LOCAL, UPLOADED]);
        await page.goto('/settings/backups');
        await backups.waitForLoaded();

        await expect(backups.uploadButton).toHaveText('Sicherung hochladen');
        await expect(backups.downloadLink(LOCAL.filename)).toHaveText('Herunterladen');
        await expect(backups.downloadLink(LOCAL.filename)).toHaveAccessibleName(
          `${LOCAL.filename} herunterladen`,
        );
        await expect(backups.row(UPLOADED.filename)).toContainText('Hochgeladen');
        await expect(backups.keepSafeNote).toContainText('Bewahre heruntergeladene Sicherungen');
        await expect(backups.uploadNote).toContainText('Du kannst eine Sicherung mit bis zu');

        // A refused file: the German message and button
        await backups.chooseFile({
          name: 'notes.tar.gz',
          mimeType: 'application/gzip',
          buffer: Buffer.from('plain text'),
        });
        await expect(backups.uploadError).toContainText(
          'Diese Datei ist keine Cornerstone-Sicherung.',
        );
        await expect(backups.uploadErrorAction).toHaveText('Andere Datei wählen');
      },
    );
  });
});
