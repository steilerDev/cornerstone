/**
 * E2E: backup download and upload through the Backups page with the real backend (#2405).
 *
 * Create a backup on the page, download it, change data, delete the local backup, upload the
 * downloaded file, see it marked Uploaded, download that entry (same bytes), refuse a truncated and
 * a non-backup file, restore the uploaded entry, restart, and check that everyone must sign in
 * again while the backed-up data is back and tokens are gone.
 *
 * Runs in its OWN container (like `backup-restore-roundtrip.spec.ts`): the restore swaps the data
 * directory and exits the process. Never touches the shared suite container or its auth state, and
 * never creates real backups there (the Home setup tests depend on its state).
 *
 * Desktop project only; deliberately not tagged @smoke or @responsive. All data is synthetic.
 */

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { gzipSync } from 'zlib';
import { test, expect } from '@playwright/test';
import type { APIRequestContext, BrowserContext, Page } from '@playwright/test';
import { Network, getContainerRuntimeClient } from 'testcontainers';
import type { StartedNetwork, StartedTestContainer } from 'testcontainers';
import { startCornerstoneContainer } from '../../containers/cornerstoneContainer.js';
import { seedAdminUser, loginAsUser } from '../../fixtures/seed.js';
import { API } from '../../fixtures/testData.js';
import { BackupsPage } from '../../pages/BackupsPage.js';

const TEST_PHOTO_PNG = readFileSync(
  fileURLToPath(new URL('../../fixtures/test-photo-100x100.png', import.meta.url)),
);

const ADMIN_EMAIL = 'upload-admin@example.com';
const ADMIN_PASSWORD = 'UploadRoundtripPassw0rd!';
const MEMBER_EMAIL = 'upload-member@example.com';
const MEMBER_PASSWORD = 'UploadMemberPassw0rd!';
const POLL_TIMEOUT_MS = 60_000;

interface ListedWorkItem {
  title: string;
}

// Project default is 15s; image start, restore exit and restart polls need far more.
test.describe.configure({ mode: 'serial', timeout: 240_000 });

test.describe('Backup download and upload round-trip (real container)', () => {
  let network: StartedNetwork | undefined;
  let container: StartedTestContainer;
  let baseUrl: string;
  let context: BrowserContext;
  let page: Page;
  let backups: BackupsPage;
  let api: APIRequestContext;

  let localFilename: string;
  let uploadedFilename: string;
  let downloadedBytes: Buffer;
  let photoId: string;
  let servedPhotoBytes: Buffer;
  let apiTokenSecret: string;

  test.beforeAll(async ({ browser }) => {
    if (test.info().project.name !== 'desktop') return;
    network = await new Network().start();
    const started = await startCornerstoneContainer({ network });
    container = started.container;
    baseUrl = started.baseUrl;
    context = await browser.newContext({ baseURL: baseUrl });
    page = await context.newPage();
    backups = new BackupsPage(page);
    api = context.request;
  });

  test.afterAll(async () => {
    await context?.close().catch(() => undefined);
    // The container has already exited after the restore; stopping must tolerate that.
    await container?.stop().catch(() => undefined);
    await network?.stop().catch(() => undefined);
  });

  async function listWorkItemTitles(ctx: APIRequestContext): Promise<string[]> {
    const response = await ctx.get(`${baseUrl}${API.workItems}?pageSize=100`);
    expect(response.status(), 'GET /api/work-items').toBe(200);
    const body = (await response.json()) as { items: ListedWorkItem[] };
    return body.items.map((i) => i.title);
  }

  /** Download through the page's link and return the suggested name and the saved bytes. */
  async function downloadViaPage(filename: string): Promise<{ name: string; bytes: Buffer }> {
    const downloadPromise = page.waitForEvent('download');
    await backups.downloadLink(filename).click();
    const download = await downloadPromise;
    const path = await download.path();
    return { name: download.suggestedFilename(), bytes: readFileSync(path) };
  }

  test('seeds data: admin, task, diary photo, API token, calendar token', async () => {
    await seedAdminUser(api, baseUrl, ADMIN_EMAIL, 'Upload Admin', ADMIN_PASSWORD);
    await loginAsUser(api, baseUrl, ADMIN_EMAIL, ADMIN_PASSWORD);

    const wi = await api.post(`${baseUrl}${API.workItems}`, { data: { title: 'Upload-Before' } });
    expect(wi.status(), 'POST Upload-Before').toBe(201);

    const entry = await api.post(`${baseUrl}${API.diaryEntries}`, {
      data: {
        entryType: 'general_note',
        entryDate: '2026-01-15',
        body: 'Upload roundtrip diary entry',
        title: 'Upload roundtrip diary',
      },
    });
    expect(entry.ok(), 'POST diary entry').toBeTruthy();
    const entryId = ((await entry.json()) as { id: string }).id;

    const upload = await api.post(`${baseUrl}/api/photos`, {
      multipart: {
        file: { name: 'test-photo.png', mimeType: 'image/png', buffer: TEST_PHOTO_PNG },
        entityType: 'diary_entry',
        entityId: entryId,
      },
    });
    expect(upload.ok(), 'POST /api/photos').toBeTruthy();
    photoId = ((await upload.json()) as { photo: { id: string } }).photo.id;
    const served = await api.get(`${baseUrl}/api/photos/${photoId}/file`);
    expect(served.status(), 'GET photo file before backup').toBe(200);
    servedPhotoBytes = await served.body();

    const token = await api.post(`${baseUrl}/api/users/me/api-tokens`, {
      data: { name: 'Roundtrip token', expiresInDays: 30 },
    });
    expect(token.status(), 'POST api token').toBe(201);
    apiTokenSecret = ((await token.json()) as { secret: string }).secret;

    const dav = await api.post(`${baseUrl}/api/users/me/dav/token`);
    expect(dav.status(), 'POST dav token').toBe(200);
  });

  test('creates a backup on the page and downloads it', async () => {
    await backups.goto();
    await backups.waitForLoaded();
    await backups.clickCreateBackup();

    // The new row is the only one; its name is the server-made local name
    await expect(backups.visibleRows).toHaveCount(1);
    const testId = await backups.visibleRows.first().getAttribute('data-testid');
    localFilename = (testId ?? '').replace(/^backup-row-/, '');
    expect(localFilename).toMatch(/^cornerstone-backup-.*\.tar\.gz$/);
    await expect(backups.uploadedBadge(backups.row(localFilename))).toHaveCount(0);

    // Download: the suggested name matches the list and the file is a gzip stream
    const { name, bytes } = await downloadViaPage(localFilename);
    expect(name).toBe(localFilename);
    expect(bytes.length).toBeGreaterThan(100);
    expect(bytes[0]).toBe(0x1f);
    expect(bytes[1]).toBe(0x8b);
    downloadedBytes = bytes;
    await expect(backups.liveRegion).toContainText(`Downloading ${localFilename}.`);
    await expect(backups.downloadError).toHaveCount(0);
  });

  test('an API token can neither download nor upload a backup', async ({ playwright }) => {
    const tokenOnly = await playwright.request.newContext({
      baseURL: baseUrl,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { Authorization: `Bearer ${apiTokenSecret}` },
    });
    try {
      const download = await tokenOnly.get(
        `${API.backups}/${encodeURIComponent(localFilename)}/download`,
      );
      expect(download.status(), 'token on download').toBe(403);
      const upload = await tokenOnly.post(`${API.backups}/upload`, {
        headers: { 'Content-Type': 'application/gzip' },
        data: downloadedBytes,
      });
      expect(upload.status(), 'token on upload').toBe(403);
      // The refused upload stored nothing
      await expect
        .poll(
          async () =>
            ((await (await api.get(`${baseUrl}${API.backups}`)).json()) as { backups: unknown[] })
              .backups.length,
        )
        .toBe(1);
    } finally {
      await tokenOnly.dispose();
    }
  });

  test('a member can neither list, download nor upload a backup', async ({ playwright }) => {
    const created = await api.post(`${baseUrl}${API.users}`, {
      data: {
        email: MEMBER_EMAIL,
        displayName: 'Upload Member',
        role: 'member',
        password: MEMBER_PASSWORD,
      },
    });
    expect(created.status(), 'POST member').toBe(201);

    const memberApi = await playwright.request.newContext({ baseURL: baseUrl });
    try {
      await loginAsUser(memberApi, baseUrl, MEMBER_EMAIL, MEMBER_PASSWORD);
      expect((await memberApi.get(API.backups)).status(), 'member list').toBe(403);
      expect(
        (
          await memberApi.get(`${API.backups}/${encodeURIComponent(localFilename)}/download`)
        ).status(),
        'member download',
      ).toBe(403);
      const upload = await memberApi.post(`${API.backups}/upload`, {
        headers: { 'Content-Type': 'application/gzip' },
        data: downloadedBytes,
      });
      expect(upload.status(), 'member upload').toBe(403);
    } finally {
      await memberApi.dispose();
    }
  });

  test('uploads the downloaded file: the entry is marked Uploaded and the session stays', async () => {
    // Given: more data after the backup, and the local backup deleted
    const after = await api.post(`${baseUrl}${API.workItems}`, { data: { title: 'Upload-After' } });
    expect(after.status(), 'POST Upload-After').toBe(201);

    await page.reload();
    await backups.waitForLoaded();
    await backups.deleteButton(localFilename).click();
    await backups.confirmDelete();
    await expect(backups.visibleRows).toHaveCount(0);

    // When: the kept file is uploaded through the page
    await backups.chooseFile({
      name: localFilename,
      mimeType: 'application/gzip',
      buffer: downloadedBytes,
    });

    // Then: one new row, named by the server, with the Uploaded badge and the focus
    await expect(backups.uploadedRows).toHaveCount(1);
    const row = backups.uploadedRows.first();
    const testId = await row.getAttribute('data-testid');
    uploadedFilename = (testId ?? '').replace(/^backup-row-/, '');
    expect(uploadedFilename).toMatch(/^cornerstone-upload-.*-created-.*\.tar\.gz$/);
    await expect(backups.uploadedBadge(row)).toBeVisible();
    await expect(row).toBeFocused();
    await expect(backups.liveRegion).toContainText(`Backup ${uploadedFilename} uploaded.`);
    await expect(backups.uploadError).toHaveCount(0);
    await expect(backups.uploadStatus).toHaveCount(0);

    // And: the data and the session are untouched (an upload alone changes nothing)
    expect(await listWorkItemTitles(api)).toEqual(
      expect.arrayContaining(['Upload-Before', 'Upload-After']),
    );
    expect((await api.get(`${baseUrl}${API.profile}`)).status(), 'session after upload').toBe(200);
  });

  test('downloading the uploaded entry gives back the same bytes', async () => {
    const { name, bytes } = await downloadViaPage(uploadedFilename);
    expect(name).toBe(uploadedFilename);
    expect(Buffer.compare(bytes, downloadedBytes)).toBe(0);
  });

  test('refuses a truncated file and files that are not backups; the list stays', async () => {
    await expect(backups.visibleRows).toHaveCount(1);

    // A truncated copy still looks like gzip: the server decides
    await backups.chooseFile({
      name: 'truncated.tar.gz',
      mimeType: 'application/gzip',
      buffer: downloadedBytes.subarray(0, Math.floor(downloadedBytes.length / 2)),
    });
    await expect(backups.uploadError).toContainText(
      /This backup is damaged and cannot be used\.|This file is not a Cornerstone backup\./,
    );
    await expect(backups.uploadErrorAction).toBeFocused();
    await expect(backups.visibleRows).toHaveCount(1);

    // A text file renamed to .tar.gz: refused by the page before anything is sent
    await backups.chooseFile({
      name: 'notes.tar.gz',
      mimeType: 'application/gzip',
      buffer: Buffer.from('plain text, not a backup'),
    });
    await expect(backups.uploadError).toContainText('This file is not a Cornerstone backup.');
    await expect(backups.visibleRows).toHaveCount(1);

    // A real gzip stream that is not a tar archive: refused by the server
    await backups.chooseFile({
      name: 'plain.tar.gz',
      mimeType: 'application/gzip',
      buffer: gzipSync(Buffer.from('plain text inside a valid gzip stream')),
    });
    await expect(backups.uploadError).toContainText('This file is not a Cornerstone backup.');
    await expect(backups.visibleRows).toHaveCount(1);

    // Nothing was kept on the server either
    const list = (await (await api.get(`${baseUrl}${API.backups}`)).json()) as {
      backups: { filename: string }[];
    };
    expect(list.backups.map((b) => b.filename)).toEqual([uploadedFilename]);
  });

  test('restores the uploaded entry; the container exits with code 0', async () => {
    await backups.restoreButton(uploadedFilename).click();
    await expect(backups.restoreModal).toBeVisible();
    // Uploaded backups carry the extra paragraph about users and tokens
    await expect(
      backups.restoreModal.getByText(
        'Users and passwords from this backup replace the current ones.',
      ),
    ).toBeVisible();
    await backups.restoreConfirmButton.click();

    const client = await getContainerRuntimeClient();
    const dockerContainer = client.container.getById(container.getId());
    await expect
      .poll(async () => (await dockerContainer.inspect()).State.Running, {
        timeout: POLL_TIMEOUT_MS,
        message: 'container should exit after restore',
      })
      .toBe(false);
    // 0 = successful swap; a failed swap rolls back and exits 1.
    expect((await dockerContainer.inspect()).State.ExitCode).toBe(0);
  });

  test('after restart: everyone signs in again, data is back, tokens are gone', async ({
    playwright,
  }) => {
    await container.restart();
    // The mapped host port can change across a restart.
    baseUrl = `http://localhost:${container.getMappedPort(3000)}`;
    const fresh = await playwright.request.newContext({ baseURL: baseUrl });
    try {
      await expect
        .poll(async () => (await fresh.get('/api/health/ready')).status(), {
          timeout: POLL_TIMEOUT_MS,
          message: 'app should become ready after restart',
        })
        .toBe(200);

      // The old session cookie (same host, any port) no longer signs in
      const oldCookies = await context.cookies(baseUrl);
      expect(oldCookies.length, 'the old browser session still has its cookie').toBeGreaterThan(0);
      expect((await context.request.get(`${baseUrl}${API.profile}`)).status()).toBe(401);

      // The password still works: the backup carries the users
      await loginAsUser(fresh, baseUrl, ADMIN_EMAIL, ADMIN_PASSWORD);
      const titles = await listWorkItemTitles(fresh);
      expect(titles).toContain('Upload-Before');
      expect(titles).not.toContain('Upload-After');

      const photo = await fresh.get(`/api/photos/${photoId}/file`);
      expect(photo.status(), 'GET photo file').toBe(200);
      expect(Buffer.compare(await photo.body(), servedPhotoBytes)).toBe(0);

      // An uploaded backup loses its tokens: the API token answers 401, no calendar token remains
      const tokenOnly = await playwright.request.newContext({
        baseURL: baseUrl,
        storageState: { cookies: [], origins: [] },
        extraHTTPHeaders: { Authorization: `Bearer ${apiTokenSecret}` },
      });
      try {
        expect((await tokenOnly.get(API.workItems)).status(), 'API token after restore').toBe(401);
      } finally {
        await tokenOnly.dispose();
      }
      const dav = await fresh.get('/api/users/me/dav/token');
      expect(dav.status()).toBe(200);
      expect(((await dav.json()) as { hasToken: boolean }).hasToken).toBe(false);
    } finally {
      await fresh.dispose();
    }
  });
});
