/**
 * E2E: the "Connected apps" card of Settings > Account (#2422).
 *
 * The shared E2E container has MCP off, so the real endpoint answers `mcpUrl: null` and an empty
 * list; richer states use mocks typed with the shared response types. The real grant (Allow,
 * exchange, list, Revoke) is covered against an MCP-on container in `oauth/consent-flow.spec.ts`.
 *
 * Scenarios:
 * - 14 Real backend, MCP off: the card sits right after API access with the "switched off" empty state
 * - 15 Mocked list: rows with facts, "Unnamed app", the off note; Revoke removes the row while
 *      MCP is off
 * - 16 Mocked: with an address the card shows it and the plain empty state; at the limit the
 *      limit line shows
 * - 17 Load failure offers Retry
 * - 18 axe in both themes with rows
 */

import { test, expect } from '../../fixtures/auth.js';
import { ProfilePage } from '../../pages/ProfilePage.js';
import { grantFixture, mockGrants, mockRevoke } from '../../fixtures/oauthMocks.js';
import { enableDarkTheme } from '../../fixtures/darkMode.js';
import { expectNoAxeViolations } from '../../fixtures/a11y.js';

const ADMIN_GRANT = grantFixture({
  id: 'grant-admin',
  clientName: 'Example Agent',
  scopes: ['project', 'admin'],
  lastUsedAt: '2026-11-20T10:00:00.000Z',
});
const UNNAMED_GRANT = grantFixture({
  id: 'grant-unnamed',
  clientId: 'mock-client-2',
  clientName: null,
  redirectDisplay: 'com.example.app:',
});

test.describe('Connected apps card', { tag: '@responsive' }, () => {
  test('14: with MCP off the card follows API access and says connecting is switched off', async ({
    page,
  }) => {
    const profile = new ProfilePage(page);
    await profile.goto();

    await expect(profile.connectedApps).toBeVisible();
    await expect(profile.connectedApps.getByRole('heading', { level: 2 })).toHaveText(
      'Connected apps',
    );
    await expect(profile.connectedApps).toContainText(
      'No connected apps. Connecting apps is switched off on this server.',
    );
    await expect(profile.connectedAppsAddress).toHaveCount(0);

    // Right after the API access card
    const followsApi = await profile.apiSection.evaluate(
      (api, selector) => api.nextElementSibling === document.querySelector(selector),
      '[data-testid="account-connected-apps"]',
    );
    expect(followsApi, 'Connected apps directly follows API access').toBe(true);
  });

  test('15: rows show facts and Unnamed app; Revoke removes a row while MCP is off', async ({
    page,
  }) => {
    await mockGrants(page, { grants: [ADMIN_GRANT, UNNAMED_GRANT], limit: 20, mcpUrl: null });
    const deleted = await mockRevoke(page, 204);
    const profile = new ProfilePage(page);
    await profile.goto();

    await expect(profile.connectedApps).toContainText(
      'Connecting new apps is switched off on this server. Apps listed here can still be revoked.',
    );
    await expect(profile.grantRows()).toHaveCount(2);
    const named = profile.grantRow('Example Agent');
    await expect(named).toContainText('Can use: All building data and Administration');
    await expect(named).toContainText('Connected');
    await expect(named).toContainText('Last used');
    await expect(named.getByText('Unverified')).toBeVisible();
    const unnamed = profile.grantRow('Unnamed app');
    await expect(unnamed).toContainText('Can use: All building data');
    await expect(unnamed).toContainText('Never used');
    await expect(unnamed).toContainText('Sends you back to com.example.app:');

    // Revoke the unnamed app: dialog, then the row leaves with no Undo
    await unnamed.getByTestId(/^account-oauth-grants-actions-/).click();
    await profile.revokeMenuItem(UNNAMED_GRANT.id).click();
    await profile.grantRevokeDialog.waitForOpen();
    await expect(profile.grantRevokeDialog.dialog).toContainText('Revoke Unnamed app?');
    await expect(profile.grantRevokeDialog.dialog).toContainText('cannot be undone');
    await profile.grantRevokeDialog.confirmAndWaitClosed();

    await expect(profile.grantRows()).toHaveCount(1);
    await expect(profile.grantRow('Unnamed app')).toHaveCount(0);
    await expect(profile.connectedAppsStatus).toHaveText('Access revoked for Unnamed app.');
    await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
    expect(deleted).toEqual([UNNAMED_GRANT.id]);
  });

  test('16: with an address the card shows it; at the limit the limit line shows', async ({
    page,
  }) => {
    const profile = new ProfilePage(page);

    await mockGrants(page, {
      grants: [],
      limit: 20,
      mcpUrl: 'https://house.example.test/mcp',
    });
    await profile.goto();
    await expect(profile.connectedAppsAddress).toHaveText('https://house.example.test/mcp');
    await expect(profile.connectedApps).toContainText('No connected apps yet.');
    await expect(profile.connectedApps).not.toContainText('switched off');

    await mockGrants(page, {
      grants: [ADMIN_GRANT, UNNAMED_GRANT],
      limit: 2,
      mcpUrl: 'https://house.example.test/mcp',
    });
    await page.reload();
    await expect(profile.grantRows()).toHaveCount(2);
    await expect(profile.connectedApps).toContainText(
      'You have reached the limit of 2 connected apps. Revoke one to connect another.',
    );
  });

  test('17: a load failure shows an error with Retry', async ({ page }) => {
    const profile = new ProfilePage(page);
    await mockGrants(page, { status: 500 });
    await profile.goto();
    await expect(profile.connectedApps).toContainText(
      'Could not load your connected apps. Try again.',
    );

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mockGrants(page, { grants: [ADMIN_GRANT], limit: 20, mcpUrl: null });
    await profile.connectedApps.getByRole('button', { name: 'Try again' }).click();
    await expect(profile.grantRow('Example Agent')).toBeVisible();
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`18: no axe violations with rows (${theme})`, async ({ page }) => {
      await mockGrants(page, { grants: [ADMIN_GRANT, UNNAMED_GRANT], limit: 20, mcpUrl: null });
      const profile = new ProfilePage(page);
      await profile.goto();
      await expect(profile.grantRows()).toHaveCount(2);
      if (theme === 'dark') await enableDarkTheme(page);
      await expectNoAxeViolations(page, {
        label: `Connected apps with rows (${theme})`,
        include: '[data-testid="account-connected-apps"]',
      });
    });
  }
});
