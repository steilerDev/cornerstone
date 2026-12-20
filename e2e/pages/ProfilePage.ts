/**
 * Page Object Model for the Account page (/settings/profile, #2214)
 *
 * Six sections in page order: Your details (the Profile section), Calendar & contacts sync,
 * API access, Connected apps, Preferences, Password. Each section carries a `data-testid`
 * (account-profile, account-sync, account-api, account-connected-apps, account-preferences,
 * account-password).
 */

import type { Page, Locator } from '@playwright/test';
import { expect } from '@playwright/test';
import { ROUTES } from '../fixtures/testData.js';
import { ConfirmDialogControl } from './components/ConfirmDialogControl.js';
import { ObjectFormDialog } from './components/ObjectFormDialog.js';

interface ProfileInfo {
  email: string;
  role: string;
  /** "Sign-in method" value; null when the row is not shown (no single sign-on involved). */
  signInMethod: string | null;
  memberSince: string;
}

/** Synthetic server address the mocked token status reports as `davUrl`. */
export const MOCK_DAV_URL = 'https://house.example.test/dav/';

export class ProfilePage {
  readonly page: Page;
  readonly heading: Locator;

  // Sections (in page order)
  readonly profileSection: Locator;
  readonly syncSection: Locator;
  /** The server address shown for manual setup (the server's `davUrl`, not the browser origin). */
  readonly syncServerUrl: Locator;
  readonly preferencesSection: Locator;
  readonly passwordSection: Locator;

  // Profile: display name form
  readonly displayNameInput: Locator;
  readonly displayNameErrorField: Locator;
  readonly saveDisplayNameButton: Locator;
  readonly displayNameSuccessBanner: Locator;
  readonly displayNameErrorBanner: Locator;

  // Preferences
  readonly languageSelect: Locator;
  readonly themeSelect: Locator;

  // Password form (local auth only)
  readonly currentPasswordInput: Locator;
  readonly newPasswordInput: Locator;
  readonly confirmPasswordInput: Locator;
  readonly changePasswordButton: Locator;
  readonly passwordSuccessBanner: Locator;
  readonly passwordErrorBanner: Locator;

  // Single sign-on note (replaces the password form)
  readonly oidcMessage: Locator;

  // Calendar & contacts sync (rendered by DavAccessCard)
  /** The section's h2 (`#calendar-sync`): the deep-link target and the dialog focus-return point. */
  readonly syncHeading: Locator;
  readonly generateTokenButton: Locator;
  readonly regenerateTokenButton: Locator;
  readonly revokeTokenButton: Locator;
  readonly copyButton: Locator;
  readonly hideTokenButton: Locator;
  /** Visually hidden "Token copied" live region (always mounted, not atomic). */
  readonly copyStatus: Locator;
  /** Regenerate confirmation (testid prefix dav-regenerate, role alertdialog). */
  readonly regenerateDialog: ConfirmDialogControl;
  /** Revoke confirmation (testid prefix dav-revoke, role alertdialog). */
  readonly revokeDialog: ConfirmDialogControl;
  readonly tokenDisplay: Locator;
  readonly downloadProfileLink: Locator;

  // API access (rendered by ApiTokensCard, #2394)
  readonly apiSection: Locator;
  /** The section's h2 (`#account-api-access`): the deep-link target and dialog focus-return point. */
  readonly apiHeading: Locator;
  /** Visually hidden live region: created, copied, revoked. */
  readonly apiStatus: Locator;
  /** The visible "reached the limit" line (only at the limit). */
  readonly apiLimitLine: Locator;
  /** The one-time secret panel (only while a created secret is shown). */
  readonly apiSecretPanel: Locator;
  readonly apiSecret: Locator;
  readonly apiCopyButton: Locator;
  /** "Done": drops the secret. */
  readonly apiHideButton: Locator;
  /** The "New token" button, in the empty state or the header (the empty one has no test id). */
  readonly newTokenButton: Locator;
  /** The New API token ObjectForm dialog (test id prefix api-token-form). */
  readonly apiTokenForm: ObjectFormDialog;
  /** Revoke confirmation (testid prefix api-token-revoke, role alertdialog). */
  readonly apiRevokeDialog: ConfirmDialogControl;

  // Connected apps (rendered by ConnectedAppsCard, #2422)
  readonly connectedApps: Locator;
  /** The section's h2 (`#account-connected-apps`): the deep-link target. */
  readonly connectedAppsHeading: Locator;
  /** The "give it this address" line's address (only while MCP is on). */
  readonly connectedAppsAddress: Locator;
  readonly connectedAppsStatus: Locator;
  /** Revoke confirmation (testid prefix oauth-grant-revoke, role alertdialog). */
  readonly grantRevokeDialog: ConfirmDialogControl;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { level: 1, name: 'Account', exact: true });
    this.connectedApps = page.getByTestId('account-connected-apps');
    this.connectedAppsHeading = page.locator('#account-connected-apps');
    this.connectedAppsAddress = page.getByTestId('account-connected-apps-address');
    this.connectedAppsStatus = page.getByTestId('account-connected-apps-status');
    this.grantRevokeDialog = new ConfirmDialogControl(page, 'oauth-grant-revoke');

    this.profileSection = page.getByTestId('account-profile');
    this.syncSection = page.getByTestId('account-sync');
    this.syncServerUrl = this.syncSection
      .getByText('Server URL for manual setup', { exact: true })
      .locator('xpath=following-sibling::div[1]');
    this.preferencesSection = page.getByTestId('account-preferences');
    this.passwordSection = page.getByTestId('account-password');

    // Profile: display name form
    this.displayNameInput = page.locator('#displayName');
    this.displayNameErrorField = page.locator('#displayName-error');
    this.saveDisplayNameButton = page.getByTestId('account-display-name-save');
    this.displayNameSuccessBanner = this.profileSection
      .locator('[role="status"]')
      .filter({ hasText: 'successfully' });
    this.displayNameErrorBanner = this.profileSection.locator('[role="alert"]');

    // Preferences
    this.languageSelect = page.locator('#languageSelect');
    this.themeSelect = page.locator('#themeSelect');

    // Password form
    this.currentPasswordInput = page.locator('#currentPassword');
    this.newPasswordInput = page.locator('#newPassword');
    this.confirmPasswordInput = page.locator('#confirmPassword');
    this.changePasswordButton = page.getByTestId('account-password-submit');
    this.passwordSuccessBanner = this.passwordSection
      .locator('[role="status"]')
      .filter({ hasText: 'successfully' });
    this.passwordErrorBanner = this.passwordSection.locator('[role="alert"]');

    // Single sign-on note
    this.oidcMessage = page.getByText('Your password is managed by your single sign-on provider.');

    // Calendar & contacts sync
    this.syncHeading = page.locator('#calendar-sync');
    this.generateTokenButton = page.getByTestId('account-sync-generate');
    this.regenerateTokenButton = page.getByTestId('account-sync-regenerate');
    this.revokeTokenButton = page.getByTestId('account-sync-revoke');
    this.copyButton = page.getByTestId('account-sync-copy');
    this.hideTokenButton = page.getByTestId('account-sync-hide');
    this.copyStatus = page.getByTestId('account-sync-copy-status');
    this.regenerateDialog = new ConfirmDialogControl(page, 'dav-regenerate');
    this.revokeDialog = new ConfirmDialogControl(page, 'dav-revoke');
    this.tokenDisplay = page.getByTestId('account-sync-token');
    this.downloadProfileLink = page.getByTestId('account-sync-download');

    // API access
    this.apiSection = page.getByTestId('account-api');
    this.apiHeading = page.locator('#account-api-access');
    this.apiStatus = page.getByTestId('account-api-status');
    this.apiLimitLine = page.getByTestId('account-api-limit');
    this.apiSecretPanel = page.getByTestId('account-api-token-panel');
    this.apiSecret = page.getByTestId('account-api-token');
    this.apiCopyButton = page.getByTestId('account-api-copy');
    this.apiHideButton = page.getByTestId('account-api-hide');
    this.newTokenButton = this.apiSection.getByRole('button', {
      name: /^(New token|Neues Token)$/,
    });
    this.apiTokenForm = new ObjectFormDialog(page, 'New API token', 'api-token-form');
    this.apiRevokeDialog = new ConfirmDialogControl(page, 'api-token-revoke');
  }

  async goto(): Promise<void> {
    await this.page.goto(ROUTES.profile);
    await this.heading.waitFor({ state: 'visible', timeout: 15000 });
  }

  /** All connected-app rows. */
  grantRows(): Locator {
    return this.connectedApps.getByTestId(/^account-oauth-grants-row-/);
  }

  /** One connected-app row, by its exact title. */
  grantRow(name: string): Locator {
    return this.grantRows().filter({ has: this.page.getByText(name, { exact: true }) });
  }

  /** The Revoke item in an open row menu (the menu is portalled, so it is page-scoped). */
  revokeMenuItem(id?: string): Locator {
    return this.page.getByTestId(
      id === undefined ? /^account-oauth-grants-revoke-/ : `account-oauth-grants-revoke-${id}`,
    );
  }

  /** Revoke a connected app through its row menu and the confirmation dialog; returns once gone. */
  async revokeGrant(row: Locator): Promise<void> {
    await row.getByTestId(/^account-oauth-grants-actions-/).click();
    await this.revokeMenuItem().click();
    await this.grantRevokeDialog.waitForOpen();
    await this.grantRevokeDialog.confirmAndWaitClosed();
  }

  /** The `dd` value of a fact row in the Profile section, by exact `dt` label (null if absent). */
  async getFact(label: string): Promise<string | null> {
    const term = this.profileSection.locator('dt').filter({ hasText: new RegExp(`^${label}$`) });
    if ((await term.count()) === 0) return null;
    return (await term.locator('xpath=following-sibling::dd[1]').textContent()) ?? '';
  }

  async getProfileInfo(): Promise<ProfileInfo> {
    await this.profileSection.waitFor({ state: 'visible' });
    return {
      email: (await this.getFact('Email')) ?? '',
      role: (await this.getFact('Role')) ?? '',
      signInMethod: await this.getFact('Sign-in method'),
      memberSince: (await this.getFact('Member since')) ?? '',
    };
  }

  async updateDisplayName(name: string): Promise<void> {
    await this.displayNameInput.fill(name);
    await this.saveDisplayNameButton.click();
  }

  async changePassword(
    currentPassword: string,
    newPassword: string,
    confirmPassword: string,
  ): Promise<void> {
    await this.currentPasswordInput.fill(currentPassword);
    await this.newPasswordInput.fill(newPassword);
    await this.confirmPasswordInput.fill(confirmPassword);
    await this.changePasswordButton.click();
  }

  async getDisplayNameSuccessBanner(): Promise<string | null> {
    try {
      await this.displayNameSuccessBanner.waitFor({ state: 'visible' });
      return await this.displayNameSuccessBanner.textContent();
    } catch {
      return null;
    }
  }

  async getDisplayNameErrorBanner(): Promise<string | null> {
    try {
      await this.displayNameErrorBanner.waitFor({ state: 'visible' });
      return await this.displayNameErrorBanner.textContent();
    } catch {
      return null;
    }
  }

  async getPasswordSuccessBanner(): Promise<string | null> {
    try {
      await this.passwordSuccessBanner.waitFor({ state: 'visible' });
      return await this.passwordSuccessBanner.textContent();
    } catch {
      return null;
    }
  }

  async getPasswordErrorBanner(): Promise<string | null> {
    try {
      await this.passwordErrorBanner.waitFor({ state: 'visible' });
      return await this.passwordErrorBanner.textContent();
    } catch {
      return null;
    }
  }

  async isOidcUser(): Promise<boolean> {
    return await this.oidcMessage.isVisible();
  }

  async getOidcMessage(): Promise<string | null> {
    const isVisible = await this.oidcMessage.isVisible();
    return isVisible ? await this.oidcMessage.textContent() : null;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Calendar & contacts sync helpers
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Generate a new token by clicking "Generate token".
   * Waits for the POST /api/users/me/dav/token response, then returns the
   * token text shown in the token display code element.
   */
  async generateToken(): Promise<string> {
    const responsePromise = this.page.waitForResponse(
      (r) => r.url().includes('/api/users/me/dav/token') && r.request().method() === 'POST',
    );
    await this.generateTokenButton.click();
    await responsePromise;
    await this.tokenDisplay.waitFor({ state: 'visible' });
    return (await this.tokenDisplay.textContent()) ?? '';
  }

  /**
   * Regenerate the token: click "Regenerate token", confirm "Create a new token?", wait for
   * the POST and return the new token text.
   */
  async regenerateToken(): Promise<string> {
    const responsePromise = this.page.waitForResponse(
      (r) => r.url().includes('/api/users/me/dav/token') && r.request().method() === 'POST',
    );
    await this.regenerateTokenButton.click();
    await this.regenerateDialog.confirm();
    await responsePromise;
    await this.tokenDisplay.waitFor({ state: 'visible' });
    return (await this.tokenDisplay.textContent()) ?? '';
  }

  /**
   * Revoke the token by clicking "Revoke token" and confirming the ConfirmDialog
   * ("Revoke calendar access?", #2209 - no native window.confirm any more).
   * Waits for the DELETE /api/users/me/dav/token response.
   */
  async revokeToken(): Promise<void> {
    const responsePromise = this.page.waitForResponse(
      (r) => r.url().includes('/api/users/me/dav/token') && r.request().method() === 'DELETE',
    );
    await this.revokeTokenButton.click();
    await this.revokeDialog.confirm();
    await responsePromise;
    await this.revokeDialog.dialog.waitFor({ state: 'hidden' });
  }

  /**
   * Mock the token endpoints so a test needs no real generation (POST is limited to 10 per
   * hour). The GET status starts at `hasToken: false` and flips to an active token after the
   * mocked POST. Returns the synthetic token and a counter of POSTs seen.
   */
  async mockTokenEndpoints(
    token = 'e2e-synthetic-token-0001',
    initiallyActive = false,
    davUrl = MOCK_DAV_URL,
  ): Promise<{ token: string; posts: () => number }> {
    let active = initiallyActive;
    let posts = 0;
    await this.page.route('**/api/users/me/dav/token', async (route) => {
      const method = route.request().method();
      if (method === 'POST') {
        posts += 1;
        active = true;
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({ token }),
        });
      } else if (method === 'DELETE') {
        active = false;
        await route.fulfill({ status: 204 });
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            active
              ? { hasToken: true, createdAt: '2026-01-15T09:00:00.000Z', davUrl }
              : { hasToken: false, davUrl },
          ),
        });
      }
    });
    return { token, posts: () => posts };
  }

  /**
   * Returns true if a token is currently active (the "Regenerate token" button is visible,
   * meaning status.hasToken is true).
   */
  async isDavTokenActive(): Promise<boolean> {
    return await this.regenerateTokenButton.isVisible();
  }

  /**
   * Ensure no token is active for the authenticated user.
   * Calls DELETE /api/users/me/dav/token directly via the API — used in test setup.
   */
  async clearDavTokenViaApi(): Promise<void> {
    await this.page.request.delete('/api/users/me/dav/token');
  }

  // ─────────────────────────────────────────────────────────────────────────
  // API access helpers (#2394)
  // ─────────────────────────────────────────────────────────────────────────

  /** The token rows of the API access list (all of them). */
  apiTokenRows(): Locator {
    return this.apiSection.getByTestId(/^account-api-tokens-row-/);
  }

  /** One token row, by its exact name (the row title). */
  apiTokenRow(name: string): Locator {
    return this.apiTokenRows().filter({ has: this.page.getByText(name, { exact: true }) });
  }

  /**
   * Open the New API token dialog, fill the name, optionally pick an expiry option label
   * ("30 days", "1 year", "No expiry"), and create. Returns the secret shown once; callers must
   * never log it.
   */
  async createToken(name: string, expiry?: string): Promise<string> {
    await this.newTokenButton.click();
    await this.apiTokenForm.waitForOpen();
    await this.apiTokenForm.field('name').fill(name);
    if (expiry) await this.apiTokenForm.field('expiresInDays').selectOption({ label: expiry });
    const created = this.page.waitForResponse(
      (r) => r.url().endsWith('/api/users/me/api-tokens') && r.request().method() === 'POST',
    );
    await this.apiTokenForm.saveButton.click();
    expect((await created).status()).toBe(201);
    await this.apiSecret.waitFor({ state: 'visible' });
    return (await this.apiSecret.textContent()) ?? '';
  }

  /** Revoke a token through its row menu and the confirmation dialog naming it. */
  async revokeApiToken(name: string, row: Locator = this.apiTokenRow(name)): Promise<void> {
    await row.getByTestId(/^account-api-tokens-actions-/).click();
    await this.page.getByTestId(/^account-api-tokens-revoke-/).click();
    await this.apiRevokeDialog.waitForOpen();
    const revoked = this.page.waitForResponse(
      (r) =>
        /\/api\/users\/me\/api-tokens\/[^/]+$/.test(r.url()) && r.request().method() === 'DELETE',
    );
    await this.apiRevokeDialog.confirm();
    await revoked;
    await this.apiRevokeDialog.dialog.waitFor({ state: 'hidden' });
  }

  /**
   * Delete this run's leftover tokens via the API: only those whose name starts with `prefix`.
   * The shared admin may hold tokens from other specs; those are never touched.
   */
  async deleteApiTokensStartingWith(prefix: string): Promise<void> {
    const res = await this.page.request.get('/api/users/me/api-tokens');
    if (!res.ok()) return;
    const body = (await res.json()) as { tokens: Array<{ id: string; name: string }> };
    for (const token of body.tokens) {
      if (token.name.startsWith(prefix)) {
        await this.page.request.delete(`/api/users/me/api-tokens/${token.id}`);
      }
    }
  }

  /** Mock the list endpoint (GET) only, for states the real one cannot reach cheaply. */
  async mockApiTokenList(tokens: MockApiToken[], limit = 20): Promise<void> {
    await this.page.route('**/api/users/me/api-tokens', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ tokens, limit }),
      });
    });
  }
}

export interface MockApiToken {
  id: string;
  name: string;
  hint: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  isExpired: boolean;
}

/** A synthetic token row for mocked lists. */
export function mockApiToken(index: number, overrides: Partial<MockApiToken> = {}): MockApiToken {
  return {
    id: `mock-token-${index}`,
    name: `Mock script ${index}`,
    hint: 'a1b2',
    createdAt: '2026-01-15T09:00:00.000Z',
    expiresAt: null,
    lastUsedAt: null,
    isExpired: false,
    ...overrides,
  };
}
