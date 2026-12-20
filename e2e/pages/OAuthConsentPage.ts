/**
 * Page Object Model for the OAuth consent page (`/connect?request=…`, #2422).
 *
 * A standalone page (inside the auth guard, outside the app shell). States: loading, consent
 * form, "no longer available", a consent error from /oauth/authorize (`?error=…`), a retryable
 * load failure, and the redirecting state after a decision.
 */

import type { Locator, Page } from '@playwright/test';
import { routeUrl } from '../../shared/src/routes/index.js';

export class OAuthConsentPage {
  readonly page: Page;
  readonly heading: Locator;
  /** The app name the client gave itself (user text, never a link). */
  readonly clientName: Locator;
  readonly unverifiedBadge: Locator;
  /** "An app on this computer (127.0.0.1:53682)" and the like. */
  readonly redirectFact: Locator;
  /** The "App registered" fact value. */
  readonly registeredFact: Locator;
  readonly projectScopeRow: Locator;
  readonly adminScopeRow: Locator;
  readonly adminCheckbox: Locator;
  readonly allowButton: Locator;
  readonly denyButton: Locator;
  /** The visually hidden live region (loading, allowing, redirecting, fallback text). */
  readonly statusRegion: Locator;
  readonly backLink: Locator;
  readonly grantLimitLink: Locator;
  readonly retryButton: Locator;
  readonly alert: Locator;
  readonly card: Locator;

  constructor(page: Page) {
    this.page = page;
    this.heading = page.getByRole('heading', { level: 1 });
    this.card = page.getByRole('main');
    this.clientName = page.locator('[aria-labelledby="consent-app-label"] p').first();
    this.unverifiedBadge = page.getByTestId('oauth-consent-unverified');
    this.redirectFact = page.getByTestId('oauth-consent-redirect');
    this.registeredFact = page
      .locator('dl > div')
      .filter({ hasText: 'App registered' })
      .locator('dd');
    this.projectScopeRow = page.getByTestId('oauth-consent-scope-project');
    this.adminScopeRow = page.getByTestId('oauth-consent-scope-admin');
    this.adminCheckbox = this.adminScopeRow.getByRole('checkbox');
    this.allowButton = page.getByTestId('oauth-consent-allow');
    this.denyButton = page.getByTestId('oauth-consent-deny');
    this.statusRegion = page.getByRole('main').getByRole('status');
    this.backLink = page.getByRole('link', { name: 'Back to Cornerstone' });
    this.grantLimitLink = page.getByTestId('oauth-consent-limit-link');
    this.retryButton = page.getByRole('button', { name: 'Retry' });
    this.alert = page.getByRole('alert');
  }

  /** URL of the page for a request id (app URLs only through `routeUrl`). */
  static urlFor(requestId: string): string {
    return routeUrl('oauthConsent', undefined, { request: requestId });
  }

  async goto(requestId: string): Promise<void> {
    await this.page.goto(OAuthConsentPage.urlFor(requestId));
  }

  /** Waits until the consent form (not a loading or terminal state) is shown. */
  async waitForForm(): Promise<void> {
    await this.allowButton.waitFor({ state: 'visible' });
  }

  async allow(): Promise<void> {
    await this.allowButton.click();
  }

  async deny(): Promise<void> {
    await this.denyButton.click();
  }
}
