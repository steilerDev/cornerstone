/**
 * E2E tests for the "API access" section of the Account page (#2394, personal API tokens)
 *
 * Scenarios covered:
 * - Scenario 1: [smoke] Create a token (default 90 days): the secret shows once with focus on Copy,
 *   the secret works without cookies (GET /api/users/me), Done + reload drops the secret, the row stays
 * - Scenario 2: The same token on a session-only route answers 403 SESSION_REQUIRED
 * - Scenario 3: Revoke through the dialog naming the token: the row leaves, the next call is 401
 * - Scenario 4: Create with No expiry: hint text, then the row says "No expiry"
 * - Scenario 5: Empty name and a 101-character name: field error, nothing created
 * - Scenario 6: Mocked list: expired row, the 20-token limit, the empty state
 * - Scenario 7: [responsive] 320 px with the secret open, 44 px buttons, full-screen form below
 *   768 px, deep link `#account-api-access` focuses the heading
 * - Scenario 8: German heading and button
 * - Scenario 9: axe in both themes with the secret panel open (mocked endpoints)
 *
 * Real-token tests share the admin's token list, so they run under one lock and delete only tokens
 * whose name starts with the test's own prefix. A secret is never logged or put in a message.
 */

import type { APIRequestContext, PlaywrightWorkerArgs } from '@playwright/test';
import { test, expect } from '../../fixtures/auth.js';
import { mockApiToken, ProfilePage } from '../../pages/ProfilePage.js';
import { openAsLocaleUser } from '../../fixtures/localeUser.js';
import type { LocaleSession } from '../../fixtures/localeUser.js';
import { enableDarkTheme } from '../../fixtures/darkMode.js';
import { expectNoAxeViolations, expectNoHorizontalOverflow } from '../../fixtures/a11y.js';

const ADMIN_EMAIL = 'admin@e2e-test.local';
/** Synthetic secret returned by the mocked create endpoint. */
const MOCK_SECRET = 'cst_e2e-synthetic-secret-0000000000000000';

/** A request context with no cookies: only the Authorization header can authenticate it. */
async function cookieLessContext(
  playwright: PlaywrightWorkerArgs['playwright'],
  baseURL: string | undefined,
  secret: string,
): Promise<APIRequestContext> {
  return playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { Authorization: `Bearer ${secret}` },
  });
}

/** Create a token with the session cookie; returns its id and secret. */
async function createTokenViaApi(
  profilePage: ProfilePage,
  name: string,
): Promise<{ id: string; secret: string }> {
  const res = await profilePage.page.request.post('/api/users/me/api-tokens', {
    data: { name, expiresInDays: 30 },
  });
  expect(res.status()).toBe(201);
  const body = (await res.json()) as { token: { id: string }; secret: string };
  return { id: body.token.id, secret: body.secret };
}

/** Mock the list (empty) and create endpoints so no real token is made. */
async function mockCreateFlow(profilePage: ProfilePage): Promise<void> {
  await profilePage.mockApiTokenList([]);
  await profilePage.page.route('**/api/users/me/api-tokens', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({
        token: mockApiToken(1, { name: 'Mock script', expiresAt: '2026-12-31T00:00:00.000Z' }),
        secret: MOCK_SECRET,
      }),
    });
  });
}

test.describe('API access (real tokens)', { lock: 'admin-api-tokens' }, () => {
  test.afterEach(async ({ page, testPrefix }) => {
    await new ProfilePage(page).deleteApiTokensStartingWith(testPrefix);
  });

  test(
    '[smoke] Create a token, use it without cookies, hide it, and keep the row',
    { tag: '@smoke' },
    async ({ page, testPrefix, playwright, baseURL }) => {
      const profilePage = new ProfilePage(page);
      const name = `${testPrefix} deploy script`;
      await profilePage.goto();
      await expect(profilePage.apiSection).toBeVisible();

      await profilePage.newTokenButton.click();
      await profilePage.apiTokenForm.waitForOpen();
      // Default expiry is 90 days.
      await expect(profilePage.apiTokenForm.field('expiresInDays')).toHaveValue('90');
      await profilePage.apiTokenForm.field('name').fill(name);
      await profilePage.apiTokenForm.saveButton.click();

      // The secret shows once, and focus lands on Copy.
      await expect(profilePage.apiSecretPanel).toBeVisible();
      await expect(profilePage.apiCopyButton).toBeFocused();
      const secret = (await profilePage.apiSecret.textContent()) ?? '';
      expect(secret).toMatch(/^cst_/);
      await expect(profilePage.apiStatus).toHaveText(`Token ${name} created.`);

      // The secret authenticates a request that carries no cookie.
      const anon = await cookieLessContext(playwright, baseURL, secret);
      try {
        const me = await anon.get('/api/users/me');
        expect(me.status()).toBe(200);
        expect(((await me.json()) as { email: string }).email).toBe(ADMIN_EMAIL);
      } finally {
        await anon.dispose();
      }

      // Done drops the secret, and a reload keeps only the row.
      await profilePage.apiHideButton.click();
      await expect(profilePage.apiSecretPanel).toBeHidden();
      await page.reload();
      await expect(profilePage.apiHeading).toBeVisible();
      await expect(profilePage.apiSecretPanel).toBeHidden();
      const row = profilePage.apiTokenRow(name);
      await expect(row).toBeVisible();
      await expect(row).toContainText('Expires');
      await expect(row).toContainText(`ends in ${secret.slice(-4)}`);
    },
  );

  test('A token is refused on a session-only route with 403 SESSION_REQUIRED', async ({
    page,
    testPrefix,
    playwright,
    baseURL,
  }) => {
    const profilePage = new ProfilePage(page);
    await profilePage.goto();
    const { secret } = await createTokenViaApi(profilePage, `${testPrefix} session check`);

    const anon = await cookieLessContext(playwright, baseURL, secret);
    try {
      const res = await anon.post('/api/users/me/api-tokens', {
        data: { name: `${testPrefix} by token`, expiresInDays: 30 },
      });
      expect(res.status()).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'SESSION_REQUIRED',
      );
    } finally {
      await anon.dispose();
    }
  });

  test('Revoke names the token, removes the row, and the next call answers 401', async ({
    page,
    testPrefix,
    playwright,
    baseURL,
  }) => {
    const profilePage = new ProfilePage(page);
    const name = `${testPrefix} revoke me`;
    await profilePage.goto();
    const { secret } = await createTokenViaApi(profilePage, name);
    await page.reload();
    await expect(profilePage.apiTokenRow(name)).toBeVisible();

    const anon = await cookieLessContext(playwright, baseURL, secret);
    try {
      expect((await anon.get('/api/users/me')).status()).toBe(200);

      const row = profilePage.apiTokenRow(name);
      await row.getByTestId(/^account-api-tokens-actions-/).click();
      await page.getByTestId(/^account-api-tokens-revoke-/).click();
      await expect(profilePage.apiRevokeDialog.dialog).toBeVisible();
      await expect(
        profilePage.apiRevokeDialog.dialog.getByRole('heading', { name: `Revoke ${name}?` }),
      ).toBeVisible();
      await profilePage.apiRevokeDialog.confirm();
      await expect(profilePage.apiRevokeDialog.dialog).toBeHidden();

      await expect(profilePage.apiTokenRow(name)).toHaveCount(0);
      await expect(profilePage.apiStatus).toHaveText(`Token ${name} revoked.`);
      expect((await anon.get('/api/users/me')).status()).toBe(401);
    } finally {
      await anon.dispose();
    }
  });

  test('No expiry: the form hint says so and the row reads "No expiry"', async ({
    page,
    testPrefix,
  }) => {
    const profilePage = new ProfilePage(page);
    const name = `${testPrefix} forever`;
    await profilePage.goto();

    await profilePage.newTokenButton.click();
    await profilePage.apiTokenForm.waitForOpen();
    await profilePage.apiTokenForm.field('name').fill(name);
    await profilePage.apiTokenForm.field('expiresInDays').selectOption({ label: 'No expiry' });
    await expect(profilePage.apiTokenForm.dialog).toContainText(
      'This token works until you revoke it.',
    );
    await profilePage.apiTokenForm.saveButton.click();
    await expect(profilePage.apiSecretPanel).toBeVisible();
    await profilePage.apiHideButton.click();

    await expect(profilePage.apiTokenRow(name)).toContainText('No expiry');
  });

  test('An empty name and a 101-character name show a field error and create nothing', async ({
    page,
    testPrefix,
  }) => {
    const profilePage = new ProfilePage(page);
    await profilePage.goto();
    const before = await profilePage.apiTokenRows().count();
    let posts = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/api/users/me/api-tokens')) {
        posts += 1;
      }
    });

    await profilePage.newTokenButton.click();
    await profilePage.apiTokenForm.waitForOpen();
    await profilePage.apiTokenForm.saveButton.click();
    await expect(profilePage.apiTokenForm.fieldError('name')).toHaveText('Enter a name.');

    await profilePage.apiTokenForm.field('name').fill('x'.repeat(101));
    await profilePage.apiTokenForm.saveButton.click();
    await expect(profilePage.apiTokenForm.fieldError('name')).toHaveText(
      'Use at most 100 characters.',
    );

    expect(posts).toBe(0);
    await profilePage.apiTokenForm.cancel();
    await expect(profilePage.apiSecretPanel).toBeHidden();
    await expect(profilePage.apiTokenRows()).toHaveCount(before);
    // Nothing of this test's prefix exists on the server either.
    const list = await page.request.get('/api/users/me/api-tokens');
    const body = (await list.json()) as { tokens: Array<{ name: string }> };
    expect(body.tokens.filter((t) => t.name.startsWith(testPrefix))).toEqual([]);
  });
});

test.describe('API access (mocked list)', () => {
  test('An expired token shows the Expired badge and its expiry date', async ({ page }) => {
    const profilePage = new ProfilePage(page);
    await profilePage.mockApiTokenList([
      mockApiToken(1, {
        name: 'Old script',
        expiresAt: '2026-01-02T00:00:00.000Z',
        isExpired: true,
      }),
      mockApiToken(2, { name: 'Live script', lastUsedAt: '2026-03-04T10:00:00.000Z' }),
    ]);
    await profilePage.goto();

    const expired = profilePage.apiTokenRow('Old script');
    await expect(expired.getByTestId('account-api-tokens-expired-mock-token-1')).toHaveText(
      'Expired',
    );
    await expect(expired).toContainText(/Expired .*2026/);
    await expect(expired).toContainText('Never used');
    const live = profilePage.apiTokenRow('Live script');
    await expect(live.getByTestId(/^account-api-tokens-expired-/)).toHaveCount(0);
    await expect(live).toContainText('No expiry');
    await expect(live).toContainText('Last used');
    await expect(profilePage.apiLimitLine).toBeHidden();
  });

  test('At 20 tokens the limit line shows and New token is disabled', async ({ page }) => {
    const profilePage = new ProfilePage(page);
    await profilePage.mockApiTokenList(Array.from({ length: 20 }, (_, i) => mockApiToken(i + 1)));
    await profilePage.goto();

    await expect(profilePage.apiLimitLine).toHaveText(
      'You have reached the limit of 20 tokens. Revoke one to create another.',
    );
    await expect(profilePage.newTokenButton).toHaveAttribute('aria-disabled', 'true');
    await profilePage.newTokenButton.click({ force: true });
    await expect(profilePage.apiTokenForm.dialog).toBeHidden();
  });

  test('With no tokens the empty state offers New token', async ({ page }) => {
    const profilePage = new ProfilePage(page);
    await profilePage.mockApiTokenList([]);
    await profilePage.goto();

    await expect(profilePage.apiSection).toContainText('No API tokens yet.');
    await expect(profilePage.apiTokenRows()).toHaveCount(0);
    await expect(profilePage.newTokenButton).toBeVisible();
    await expect(profilePage.apiLimitLine).toBeHidden();
  });
});

test.describe('API access (layout and accessibility)', () => {
  test(
    '[responsive] 320 px with the secret open, 44 px buttons, full-screen form, deep link',
    { tag: '@responsive' },
    async ({ page }) => {
      const profilePage = new ProfilePage(page);
      await page.setViewportSize({ width: 320, height: 700 });
      await mockCreateFlow(profilePage);

      // Deep link: the heading takes focus.
      await page.goto('/settings/profile#account-api-access');
      await expect(profilePage.apiHeading).toBeFocused();

      await profilePage.newTokenButton.click();
      await profilePage.apiTokenForm.waitForOpen();
      await profilePage.apiTokenForm.settled();
      // Below 768 px the form fills the screen.
      const box = await profilePage.apiTokenForm.box();
      expect(box.width).toBeGreaterThanOrEqual(319);
      expect(box.height).toBeGreaterThanOrEqual(699);

      await profilePage.apiTokenForm.field('name').fill('Mock script');
      await profilePage.apiTokenForm.saveButton.click();
      await expect(profilePage.apiSecretPanel).toBeVisible();

      await expectNoHorizontalOverflow(page, { label: 'API access with the secret open at 320px' });
      for (const button of [profilePage.apiCopyButton, profilePage.apiHideButton]) {
        const buttonBox = await button.boundingBox();
        expect(buttonBox?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      await profilePage.apiHideButton.click();
      const newBox = await profilePage.newTokenButton.boundingBox();
      expect(newBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    },
  );

  for (const theme of ['light', 'dark'] as const) {
    test(`No axe violations with the secret panel open (${theme})`, async ({ page }) => {
      const profilePage = new ProfilePage(page);
      await mockCreateFlow(profilePage);
      await profilePage.goto();
      if (theme === 'dark') await enableDarkTheme(page);

      await profilePage.newTokenButton.click();
      await profilePage.apiTokenForm.waitForOpen();
      await profilePage.apiTokenForm.field('name').fill('Mock script');
      await profilePage.apiTokenForm.saveButton.click();
      await expect(profilePage.apiSecretPanel).toBeVisible();

      await expectNoAxeViolations(page, {
        label: `Account API access with the secret open (${theme})`,
        include: '[data-testid="account-api"]',
      });
      // Done before the test ends: the secret panel arms the beforeunload guard.
      await profilePage.apiHideButton.click();
      await expect(profilePage.apiSecretPanel).toBeHidden();
    });
  }
});

test.describe('API access (German)', () => {
  test('The heading and the New token button are in German', async ({
    browser,
    page,
    testPrefix,
  }) => {
    let session: LocaleSession | null = null;
    try {
      session = await openAsLocaleUser(browser, page, testPrefix, '/settings/profile');
      const de = session.page;
      const profilePage = new ProfilePage(de);
      await expect(profilePage.apiSection.getByRole('heading', { level: 2 })).toHaveText(
        'API-Zugriff',
      );
      await expect(profilePage.newTokenButton).toHaveText('Neues Token');
      await expect(profilePage.apiSection).not.toContainText('apiTokens.');
    } finally {
      await session?.dispose();
    }
  });
});
