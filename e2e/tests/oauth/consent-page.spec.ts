/**
 * E2E: the OAuth consent page UI on every viewport, with the consent API mocked (#2422).
 *
 * The shared E2E container has MCP off, so `/api/oauth/authorization-requests/**` is mocked with
 * the shared response types (`e2e/fixtures/oauthMocks.ts`). The real flow against the backend is
 * `consent-flow.spec.ts`. The browser request to the loopback redirect is answered by
 * `interceptLoopback` (nothing listens there).
 *
 * Scenarios:
 * - 8  Layout: Deny before Allow, targets >= 44 px, stacked below 640 px, a row from 640 px,
 *      no sideways overflow at 320 px with a 100-character name; dark mode
 * - 9a-c Allow (project only, with Administration) and Deny post the right bodies and land on the
 *      redirect URL
 * - 10 Grant limit (409): banner, focused "Open Connected apps" link, the link opens the card
 * - 11 A decision 404 -> not available; a load error -> Retry -> consent
 * - 12 Redirect fallback text after 5 s (loopback aborted); no link to the redirect
 * - 13 Keyboard only: Tab order, Space on the box, one request from Enter on Allow
 */

import { test, expect } from '../../fixtures/auth.js';
import type { Page } from '@playwright/test';
import { OAuthConsentPage } from '../../pages/OAuthConsentPage.js';
import { ProfilePage } from '../../pages/ProfilePage.js';
import {
  A11Y_CONSENT_REQUEST_ID,
  GRANT_LIMIT_ERROR,
  REQUEST_NOT_FOUND_ERROR,
  MOCK_CALLBACK_URL,
  adminConsentView,
  consentView,
  mockConsentRequest,
  mockConsentRequestSequence,
  mockDecision,
} from '../../fixtures/oauthMocks.js';
import { LOOPBACK_ORIGIN, interceptLoopback, waitForLoopback } from '../../fixtures/oauthFlow.js';
import { enableDarkTheme, expectLegibleInDark } from '../../fixtures/darkMode.js';
import {
  expectNoHorizontalOverflow,
  expectTouchTargets,
  TOUCH_TARGET_MIN,
} from '../../fixtures/a11y.js';

const LONG_NAME = `E2E${'x'.repeat(97)}`;

async function openConsent(page: Page): Promise<OAuthConsentPage> {
  const consent = new OAuthConsentPage(page);
  await consent.goto(A11Y_CONSENT_REQUEST_ID);
  await consent.waitForForm();
  return consent;
}

test.describe('OAuth consent page (mocked)', { tag: '@responsive' }, () => {
  test('8: layout, targets, long name and dark mode', async ({ page }) => {
    const baseView = consentView();
    await mockConsentRequest(
      page,
      consentView({ client: { ...baseView.client, name: LONG_NAME } }),
    );
    const consent = await openConsent(page);

    await expect(consent.heading).toHaveText('Connect an app to Cornerstone');
    await expect(consent.heading).toBeFocused();
    await expect(consent.unverifiedBadge).toHaveText('Unverified');
    await expect(consent.redirectFact).toHaveText('An app on this computer (127.0.0.1:53682)');
    await expect(consent.projectScopeRow).toContainText('All building data');

    // Deny comes before Allow in the DOM; Allow is the one primary
    const denyFirst = await consent.denyButton.evaluate(
      (deny, allowSelector) =>
        Boolean(
          deny.compareDocumentPosition(document.querySelector(allowSelector) as Element) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      '[data-testid="oauth-consent-allow"]',
    );
    expect(denyFirst, 'Deny precedes Allow in the DOM').toBe(true);

    const deny = (await consent.denyButton.boundingBox())!;
    const allow = (await consent.allowButton.boundingBox())!;
    const card = (await consent.card.locator('> div').first().boundingBox())!;
    expect(deny.height).toBeGreaterThanOrEqual(TOUCH_TARGET_MIN);
    expect(allow.height).toBeGreaterThanOrEqual(TOUCH_TARGET_MIN);
    expect(deny.width).toBeGreaterThanOrEqual(TOUCH_TARGET_MIN);
    const viewportWidth = page.viewportSize()!.width;
    if (viewportWidth >= 640) {
      // A row, right-aligned: Deny left of Allow, Allow at the card's right edge
      expect(Math.abs(deny.y - allow.y)).toBeLessThan(2);
      expect(deny.x).toBeLessThan(allow.x);
      expect(card.x + card.width - (allow.x + allow.width)).toBeLessThan(60);
      expect(allow.width).toBeLessThan(card.width / 2);
    } else {
      // Stacked, full width
      expect(deny.y).toBeLessThan(allow.y);
      expect(Math.abs(deny.width - allow.width)).toBeLessThan(2);
      expect(allow.width).toBeGreaterThan(viewportWidth - 80);
    }

    // The 100-character name never makes the page scroll sideways, also at 320 px
    await expectNoHorizontalOverflow(page, { label: `consent at ${viewportWidth}px` });
    await page.setViewportSize({ width: 320, height: 640 });
    await expectNoHorizontalOverflow(page, { label: 'consent at 320px' });
    const narrowDeny = (await consent.denyButton.boundingBox())!;
    const narrowAllow = (await consent.allowButton.boundingBox())!;
    expect(narrowDeny.y).toBeLessThan(narrowAllow.y);
    expect(narrowAllow.height).toBeGreaterThanOrEqual(TOUCH_TARGET_MIN);

    // Dark mode stays legible
    await enableDarkTheme(page);
    await expectLegibleInDark(consent.heading);
    await expectLegibleInDark(consent.redirectFact);
  });

  test('9a: Allow without the admin box posts project only and lands on the redirect URL', async ({
    page,
  }) => {
    await mockConsentRequest(page, adminConsentView());
    const decision = await mockDecision(page, { status: 200 });
    await interceptLoopback(page);
    const consent = await openConsent(page);

    await consent.allow();

    const redirect = await waitForLoopback(page);
    expect(decision.bodies).toEqual([{ decision: 'allow', scopes: ['project'] }]);
    expect(redirect.href).toBe(MOCK_CALLBACK_URL);
  });

  test('9b: Allow with the admin box posts project and admin', async ({ page }) => {
    await mockConsentRequest(page, adminConsentView());
    const decision = await mockDecision(page, { status: 200 });
    await interceptLoopback(page);
    const consent = await openConsent(page);

    await consent.adminCheckbox.check();
    await consent.allow();

    const redirect = await waitForLoopback(page);
    expect(decision.bodies).toEqual([{ decision: 'allow', scopes: ['project', 'admin'] }]);
    expect(redirect.href).toBe(MOCK_CALLBACK_URL);
  });

  test('9c: Deny posts no scopes', async ({ page }) => {
    await mockConsentRequest(page, consentView());
    const decision = await mockDecision(page, { status: 200 });
    await interceptLoopback(page);
    const consent = await openConsent(page);

    await consent.deny();

    const redirect = await waitForLoopback(page);
    expect(decision.bodies).toEqual([{ decision: 'deny' }]);
    expect(redirect.href).toBe(MOCK_CALLBACK_URL);
  });

  test('10: the grant limit shows a banner and a focused link to Connected apps', async ({
    page,
  }) => {
    await mockConsentRequest(page, consentView());
    await mockDecision(page, { status: 409, body: GRANT_LIMIT_ERROR });
    const consent = await openConsent(page);

    await consent.allow();

    await expect(consent.alert).toContainText('You have reached the limit of connected apps');
    await expect(consent.grantLimitLink).toHaveText('Open Connected apps');
    await expect(consent.grantLimitLink).toBeFocused();
    // The buttons work again after the failure
    await expect(consent.allowButton).not.toHaveAttribute('aria-disabled', 'true');
    await expectTouchTargets(page, { label: 'consent grant limit' });

    await consent.grantLimitLink.click();
    const profile = new ProfilePage(page);
    await expect(profile.heading).toBeVisible();
    await expect(page).toHaveURL(/#account-connected-apps$/);
    await expect(profile.connectedAppsHeading).toBeFocused();
  });

  test('11: a decision 404 shows "not available"; a load error offers Retry', async ({ page }) => {
    // Decision 404
    await mockConsentRequest(page, consentView());
    await mockDecision(page, { status: 404, body: REQUEST_NOT_FOUND_ERROR });
    const consent = await openConsent(page);
    await consent.allow();
    await expect(consent.heading).toHaveText('This request is no longer available');
    await expect(consent.allowButton).toHaveCount(0);
    await expect(consent.backLink).toBeVisible();
    await page.unrouteAll({ behavior: 'ignoreErrors' });

    // Load error, then Retry succeeds
    const sequence = await mockConsentRequestSequence(page, [{ status: 500 }, consentView()]);
    await consent.goto(A11Y_CONSENT_REQUEST_ID);
    await expect(consent.alert).toHaveText('Could not load the request. Try again.');
    await expect(consent.allowButton).toHaveCount(0);
    await consent.retryButton.click();
    await consent.waitForForm();
    await expect(consent.heading).toHaveText('Connect an app to Cornerstone');
    expect(sequence.calls()).toBe(2);
  });

  test('12: the redirect fallback text replaces the status after 5 seconds', async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop', 'timing logic is viewport independent');
    await mockConsentRequest(page, consentView());
    await mockDecision(page, { status: 200 });
    // A navigation that is cancelled leaves the page where it is
    await page.route(`${LOOPBACK_ORIGIN}/**`, (route) => route.abort('aborted'));
    const consent = await openConsent(page);
    await page.clock.install();

    await consent.allow();
    await expect(consent.statusRegion).toHaveText('Taking you back to the app…');

    await page.clock.fastForward(5000);
    await expect(consent.statusRegion).toContainText(
      'Access is allowed. You can close this tab and return to the app.',
    );
    // Never a link or button to the redirect address
    await expect(consent.card.getByRole('link')).toHaveCount(0);
    await expect(consent.allowButton).toHaveCount(0);
    await expect(consent.denyButton).toHaveCount(0);
  });

  test('13: keyboard only: tab order, Space on the box, Enter on Allow submits once', async ({
    page,
  }) => {
    test.skip(test.info().project.name !== 'desktop', 'Tab order is checked on desktop');
    await mockConsentRequest(page, adminConsentView());
    const decision = await mockDecision(page, { status: 200 });
    await interceptLoopback(page);
    const consent = await openConsent(page);

    await expect(consent.heading).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(consent.adminCheckbox).toBeFocused();
    await page.keyboard.press('Space');
    await expect(consent.adminCheckbox).toBeChecked();
    await page.keyboard.press('Tab');
    await expect(consent.denyButton).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(consent.allowButton).toBeFocused();

    await page.keyboard.press('Enter');
    await waitForLoopback(page);
    expect(decision.bodies).toEqual([{ decision: 'allow', scopes: ['project', 'admin'] }]);
  });
});
