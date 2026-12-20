/**
 * E2E: the OAuth consent flow against the real backend (#2422, EPIC-22).
 *
 * Runs in its OWN container with MCP on (`MCP_ENABLED=true`, `EXTERNAL_URL` a fake origin), because
 * the shared suite container has MCP off. The container starts in `beforeAll` and stops in
 * `afterAll`, never in globalSetup, so other shards do not pay for it. Desktop project only,
 * serial, deliberately not tagged @smoke or @responsive (tablet and mobile layouts are covered by
 * the mocked `consent-page.spec.ts` and the a11y sweep).
 *
 * The browser talks to the mapped `baseUrl`; the fake origin only appears as `iss` on redirects
 * and as the MCP address. The loopback redirect URI has no listener: `interceptLoopback` answers
 * the browser's request to it. Exchanging the code at `POST /oauth/token` is a SETUP step so a
 * real grant appears in Connected apps (the full MCP client flow belongs to #2424).
 *
 * Scenarios:
 * - 1 Signed-out authorize -> sign-in -> consent (same request id) -> Allow -> loopback redirect
 *     with code, state, iss; the client name is rendered literally
 * - 2 Deny -> redirect with error=access_denied, state, iss, no code
 * - 3 A used, an unknown and a foreign request show "no longer available"
 * - 4 Unknown client / unregistered redirect URI -> consent error page, nothing sent to the app
 * - 5 Administration offered only to an admin, off by default; token scope follows the box
 * - 6 Connected apps lists the real grant; Revoke removes it and the refresh token is refused
 * - 7 The /connect document is frame-protected and limits form actions
 */

import { test, expect } from '@playwright/test';
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test';
import { Network } from 'testcontainers';
import type { StartedNetwork, StartedTestContainer } from 'testcontainers';
import { startCornerstoneContainer } from '../../containers/cornerstoneContainer.js';
import { seedAdminUser, loginAsUser } from '../../fixtures/seed.js';
import { API } from '../../fixtures/testData.js';
import {
  LOOPBACK_ORIGIN,
  LOOPBACK_REDIRECT,
  MCP_ADDRESS,
  MCP_ISSUER,
  authorizeUrl,
  exchangeCode,
  interceptLoopback,
  pkcePair,
  randomState,
  refreshToken,
  registerClient,
  requestIdOf,
  waitForLoopback,
} from '../../fixtures/oauthFlow.js';
import type { RegisteredClient } from '../../fixtures/oauthFlow.js';
import { LoginPage } from '../../pages/LoginPage.js';
import { OAuthConsentPage } from '../../pages/OAuthConsentPage.js';
import { ProfilePage } from '../../pages/ProfilePage.js';

const ADMIN = {
  email: 'consent-admin@example.com',
  name: 'Consent Admin',
  password: 'ConsentAdminPassw0rd!',
};
const MEMBER = {
  email: 'consent-member@example.com',
  name: 'Consent Member',
  password: 'ConsentMemberPassw0rd!',
};

const runId = Date.now().toString(36);
/** Hostile name: markup and a URL must render as plain text. */
const NASTY_NAME = `E2E Agent ${runId} <b>x</b> https://evil.example`;
const PLAIN_NAME = `E2E Plain Agent ${runId}`;

test.describe.configure({ mode: 'serial', timeout: 240_000 });

test.describe('OAuth consent flow (real container, MCP on)', () => {
  let network: StartedNetwork | undefined;
  let container: StartedTestContainer;
  let baseUrl: string;
  let setupContext: BrowserContext;
  let api: APIRequestContext;
  let nastyClient: RegisteredClient;
  let plainClient: RegisteredClient;

  test.beforeAll(async ({ browser }) => {
    if (test.info().project.name !== 'desktop') return;
    network = await new Network().start();
    const started = await startCornerstoneContainer({
      network,
      environment: { MCP_ENABLED: 'true', EXTERNAL_URL: MCP_ISSUER },
    });
    container = started.container;
    baseUrl = started.baseUrl;
    setupContext = await browser.newContext({ baseURL: baseUrl });
    api = setupContext.request;

    await seedAdminUser(api, baseUrl, ADMIN.email, ADMIN.name, ADMIN.password);
    await loginAsUser(api, baseUrl, ADMIN.email, ADMIN.password);
    const created = await api.post(`${baseUrl}${API.users}`, {
      data: {
        email: MEMBER.email,
        displayName: MEMBER.name,
        password: MEMBER.password,
        role: 'member',
      },
    });
    expect(created.status(), 'POST member').toBe(201);

    // Registration is limited to 10 per hour per IP: register once, reuse in every scenario.
    nastyClient = await registerClient(api, baseUrl, { name: NASTY_NAME });
    plainClient = await registerClient(api, baseUrl, { name: PLAIN_NAME });
  });

  test.afterAll(async () => {
    await setupContext?.close().catch(() => undefined);
    await container?.stop().catch(() => undefined);
    await network?.stop().catch(() => undefined);
  });

  /** A browser context signed in through the API (cookies set), plus a page. */
  async function signedInPage(
    browser: Browser,
    user: { email: string; password: string },
  ): Promise<{ context: BrowserContext; page: Page }> {
    const context = await browser.newContext({ baseURL: baseUrl });
    await loginAsUser(context.request, baseUrl, user.email, user.password);
    return { context, page: await context.newPage() };
  }

  /** Starts an authorization and returns the consent request id and the PKCE verifier. */
  async function startAuthorization(
    page: Page,
    client: RegisteredClient,
    options: { scope?: string } = {},
  ): Promise<{ requestId: string; verifier: string; state: string }> {
    const { verifier, challenge } = pkcePair();
    const state = randomState();
    await page.goto(
      authorizeUrl({ clientId: client.clientId, challenge, state, scope: options.scope }),
    );
    await expect(page).toHaveURL((url) => url.searchParams.has('request'));
    const requestId = requestIdOf(page.url());
    expect(requestId, 'request id on /connect').toMatch(/^csq_/);
    return { requestId: requestId as string, verifier, state };
  }

  /** Allow, then return the code of the loopback redirect. */
  async function allowAndGetCode(page: Page, consent: OAuthConsentPage): Promise<string> {
    await interceptLoopback(page);
    await consent.allow();
    const redirect = await waitForLoopback(page);
    const code = redirect.searchParams.get('code');
    expect(code, 'code on the loopback redirect').toMatch(/^csac_/);
    return code as string;
  }

  test('1: signed-out authorize returns to the consent page after sign-in; Allow redirects with code, state and iss', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: baseUrl,
      storageState: { cookies: [], origins: [] },
    });
    const page = await context.newPage();
    try {
      const login = new LoginPage(page);
      const consent = new OAuthConsentPage(page);
      const { challenge } = pkcePair();
      const state = randomState();

      // Given: a signed-out browser starts the authorization
      await page.goto(authorizeUrl({ clientId: nastyClient.clientId, challenge, state }));
      await expect(login.heading).toBeVisible();
      const next = new URL(page.url()).searchParams.get('next') ?? '';
      expect(next).toMatch(/^\/connect\?request=csq_/);
      const requestId = new URL(next, baseUrl).searchParams.get('request');

      // When: the member signs in locally
      await login.login(MEMBER.email, MEMBER.password);

      // Then: the browser is back on the same consent request
      await expect(page).toHaveURL((url) => url.searchParams.get('request') === requestId);
      await expect(consent.heading).toHaveText('Connect an app to Cornerstone');
      await expect(consent.heading).toBeFocused();
      await consent.waitForForm();

      // And: the name is plain text with an Unverified badge, never markup or a link
      await expect(consent.clientName).toHaveText(NASTY_NAME);
      await expect(consent.clientName.locator('b')).toHaveCount(0);
      await expect(consent.card.getByRole('link')).toHaveCount(0);
      await expect(consent.unverifiedBadge).toHaveText('Unverified');
      await expect(consent.redirectFact).toHaveText('An app on this computer (127.0.0.1:53682)');
      await expect(consent.registeredFact).toHaveText('Today');
      await expect(consent.projectScopeRow).toContainText('All building data');
      await expect(consent.adminScopeRow).toHaveCount(0);

      // When: the member allows (the loopback has no listener; the browser request is answered)
      const seen = await interceptLoopback(page);
      await consent.allow();
      const redirect = await waitForLoopback(page);

      // Then: the redirect carries the code, the sent state and the issuer
      expect(redirect.origin + redirect.pathname).toBe(LOOPBACK_REDIRECT);
      expect(redirect.searchParams.get('code')).toMatch(/^csac_/);
      expect(redirect.searchParams.get('state')).toBe(state);
      expect(redirect.searchParams.get('iss')).toBe(MCP_ISSUER);
      expect(seen).toHaveLength(1);
    } finally {
      await context.close();
    }
  });

  test('2: Deny redirects with access_denied, state and iss, and no code', async ({ browser }) => {
    const { context, page } = await signedInPage(browser, MEMBER);
    try {
      const consent = new OAuthConsentPage(page);
      const { state } = await startAuthorization(page, plainClient);
      await consent.waitForForm();

      await interceptLoopback(page);
      await consent.deny();
      const redirect = await waitForLoopback(page);

      expect(redirect.searchParams.get('error')).toBe('access_denied');
      expect(redirect.searchParams.get('state')).toBe(state);
      expect(redirect.searchParams.get('iss')).toBe(MCP_ISSUER);
      expect(redirect.searchParams.has('code')).toBe(false);
    } finally {
      await context.close();
    }
  });

  test('3: a used, an unknown and a foreign request are not available', async ({ browser }) => {
    const member = await signedInPage(browser, MEMBER);
    const admin = await signedInPage(browser, ADMIN);
    try {
      const consent = new OAuthConsentPage(member.page);

      // A used request: decide, then open it again
      const { requestId } = await startAuthorization(member.page, plainClient);
      await consent.waitForForm();
      await interceptLoopback(member.page);
      await consent.deny();
      await waitForLoopback(member.page);
      await consent.goto(requestId);
      await expect(consent.heading).toHaveText('This request is no longer available');
      await expect(consent.allowButton).toHaveCount(0);
      await expect(consent.backLink).toBeVisible();

      // An unknown or expired request id (same 404 path)
      await consent.goto(`csq_${'0'.repeat(64)}`);
      await expect(consent.heading).toHaveText('This request is no longer available');
      await expect(consent.allowButton).toHaveCount(0);

      // A request the admin opened first is not available to the member
      const foreign = await startAuthorization(admin.page, plainClient);
      await new OAuthConsentPage(admin.page).waitForForm();
      await consent.goto(foreign.requestId);
      await expect(consent.heading).toHaveText('This request is no longer available');
      await expect(consent.allowButton).toHaveCount(0);
    } finally {
      await member.context.close();
      await admin.context.close();
    }
  });

  test('4: an unknown client or an unregistered redirect URI shows an error page and sends nothing to the app', async ({
    browser,
  }) => {
    const { context, page } = await signedInPage(browser, MEMBER);
    try {
      const consent = new OAuthConsentPage(page);
      const seen = await interceptLoopback(page);
      const { challenge } = pkcePair();

      await page.goto(
        authorizeUrl({ clientId: 'unknown-client', challenge, state: randomState() }),
      );
      await expect(page).toHaveURL((url) => url.searchParams.get('error') === 'invalid_client');
      await expect(consent.heading).toHaveText('Cornerstone does not know this app');
      await expect(consent.allowButton).toHaveCount(0);

      await page.goto(
        authorizeUrl({
          clientId: plainClient.clientId,
          challenge,
          state: randomState(),
          redirectUri: `${LOOPBACK_ORIGIN}/not-registered`,
        }),
      );
      await expect(page).toHaveURL(
        (url) => url.searchParams.get('error') === 'invalid_redirect_uri',
      );
      await expect(consent.heading).toHaveText(
        'This app asked to be sent to an address that is not allowed',
      );
      await expect(consent.allowButton).toHaveCount(0);

      expect(seen, 'no request to the loopback origin').toHaveLength(0);
    } finally {
      await context.close();
    }
  });

  test('5: Administration is offered only to an admin, is off by default and decides the token scope', async ({
    browser,
  }) => {
    const admin = await signedInPage(browser, ADMIN);
    const member = await signedInPage(browser, MEMBER);
    try {
      // Admin, box left alone: scope project
      const adminConsent = new OAuthConsentPage(admin.page);
      const first = await startAuthorization(admin.page, plainClient, { scope: 'project admin' });
      await adminConsent.waitForForm();
      await expect(adminConsent.adminScopeRow).toContainText('Administration');
      await expect(adminConsent.adminCheckbox).not.toBeChecked();
      const plainCode = await allowAndGetCode(admin.page, adminConsent);
      const plainTokens = await exchangeCode(api, baseUrl, {
        clientId: plainClient.clientId,
        code: plainCode,
        verifier: first.verifier,
      });
      expect(plainTokens.scope.split(' ').sort()).toEqual(['project']);

      // Admin, box ticked: scope project and admin
      const second = await startAuthorization(admin.page, plainClient, { scope: 'project admin' });
      await adminConsent.waitForForm();
      await adminConsent.adminCheckbox.check();
      const adminCode = await allowAndGetCode(admin.page, adminConsent);
      const adminTokens = await exchangeCode(api, baseUrl, {
        clientId: plainClient.clientId,
        code: adminCode,
        verifier: second.verifier,
      });
      expect(adminTokens.scope.split(' ').sort()).toEqual(['admin', 'project']);

      // Member asking for admin: the box is not offered
      const memberConsent = new OAuthConsentPage(member.page);
      await startAuthorization(member.page, plainClient, { scope: 'project admin' });
      await memberConsent.waitForForm();
      await expect(memberConsent.adminScopeRow).toHaveCount(0);
      await expect(memberConsent.adminCheckbox).toHaveCount(0);
    } finally {
      await admin.context.close();
      await member.context.close();
    }
  });

  test('6: Connected apps lists the grant, Revoke removes it at once and the refresh token is refused', async ({
    browser,
  }) => {
    const admin = await signedInPage(browser, ADMIN);
    const member = await signedInPage(browser, MEMBER);
    try {
      // Given: a real grant (Allow, then the setup-only code exchange)
      const consent = new OAuthConsentPage(admin.page);
      const { verifier } = await startAuthorization(admin.page, nastyClient);
      await consent.waitForForm();
      const code = await allowAndGetCode(admin.page, consent);
      const tokens = await exchangeCode(api, baseUrl, {
        clientId: nastyClient.clientId,
        code,
        verifier,
      });

      // Then: the admin's card lists it with its facts and shows the MCP address
      const profile = new ProfilePage(admin.page);
      await profile.goto();
      await expect(profile.connectedApps).toBeVisible();
      await expect(profile.connectedAppsAddress).toHaveText(MCP_ADDRESS);
      const row = profile.grantRow(NASTY_NAME);
      await expect(row).toBeVisible();
      await expect(row.locator('b')).toHaveCount(0);
      await expect(row.getByText('Unverified')).toBeVisible();
      await expect(row).toContainText('Can use: All building data');
      await expect(row).toContainText(/Connected /);
      // The code exchange sets activatedAt and lastUsedAt together (oauthTokenService), so a
      // fresh grant reads "Last used", never "Never used"
      await expect(row).toContainText('Last used ');
      await expect(row).not.toContainText('Never used');
      await expect(row).toContainText('Sends you back to 127.0.0.1:53682');

      // And: another user's list does not show it
      const memberProfile = new ProfilePage(member.page);
      await memberProfile.goto();
      await expect(memberProfile.connectedApps).toBeVisible();
      await expect(memberProfile.grantRow(NASTY_NAME)).toHaveCount(0);

      // When: the admin revokes it through the confirm dialog
      await row.getByTestId(/^account-oauth-grants-actions-/).click();
      await profile.revokeMenuItem().click();
      await profile.grantRevokeDialog.waitForOpen();
      await expect(profile.grantRevokeDialog.dialog).toContainText(`Revoke ${NASTY_NAME}?`);
      await expect(profile.grantRevokeDialog.dialog).toContainText('loses access at once');
      await expect(profile.grantRevokeDialog.dialog).toContainText('cannot be undone');
      await profile.grantRevokeDialog.confirmAndWaitClosed();

      // Then: the row is gone and there is no Undo toast
      await expect(profile.grantRow(NASTY_NAME)).toHaveCount(0);
      await expect(admin.page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
      await expect(profile.connectedAppsStatus).toHaveText(`Access revoked for ${NASTY_NAME}.`);

      // And: the refresh token no longer works
      const refused = await refreshToken(api, baseUrl, {
        clientId: nastyClient.clientId,
        refreshToken: tokens.refresh_token,
      });
      expect(refused.status()).toBe(400);
      expect(((await refused.json()) as { error: string }).error).toBe('invalid_grant');
    } finally {
      await admin.context.close();
      await member.context.close();
    }
  });

  test('7: the consent document cannot be framed and limits form actions', async ({ browser }) => {
    const { context, page } = await signedInPage(browser, MEMBER);
    try {
      const response = await page.goto(OAuthConsentPage.urlFor(`csq_${'0'.repeat(64)}`));
      const headers = response?.headers() ?? {};
      expect(headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(headers['content-security-policy']).toContain("form-action 'self'");
    } finally {
      await context.close();
    }
  });
});
