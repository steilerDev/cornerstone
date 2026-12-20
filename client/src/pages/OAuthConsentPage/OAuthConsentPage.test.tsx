/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import type {
  ErrorCode,
  OAuthAuthorizationRequestView,
  OAuthDecisionResponse,
} from '@cornerstone/shared';
import { ApiClientError } from '../../lib/apiClient.js';
import type * as ApiTypes from '../../lib/oauthApi.js';
import type * as LocationTypes from '../../lib/browserLocation.js';
import type * as PageTypes from './OAuthConsentPage.js';

jest.unstable_mockModule('../../contexts/AuthContext.js', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
}));

jest.unstable_mockModule('../../contexts/LocaleContext.js', () => ({
  useLocale: jest.fn(() => ({
    locale: 'en' as const,
    resolvedLocale: 'en' as const,
    vatRate: 0.19,
    currency: 'EUR',
    setLocale: jest.fn(),
    syncWithServer: jest.fn(),
  })),
  LocaleProvider: ({ children }: { children: React.ReactNode }) => children,
}));

jest.unstable_mockModule('../../contexts/ThemeContext.js', () => ({
  useTheme: () => ({ theme: 'light', resolvedTheme: 'light', setTheme: jest.fn() }),
}));

jest.unstable_mockModule('../../contexts/HouseNameContext.js', () => ({
  useEntriesLanguage: () => 'de',
  useHouseName: () => ({ houseName: null }),
}));

const mockGet = jest.fn<typeof ApiTypes.getAuthorizationRequest>();
const mockDecide = jest.fn<typeof ApiTypes.decideAuthorizationRequest>();
jest.unstable_mockModule('../../lib/oauthApi.js', () => ({
  getAuthorizationRequest: mockGet,
  decideAuthorizationRequest: mockDecide,
  listOAuthGrants: jest.fn(),
  revokeOAuthGrant: jest.fn(),
}));

const mockAssign = jest.fn<typeof LocationTypes.assignLocation>();
jest.unstable_mockModule('../../lib/browserLocation.js', () => ({
  assignLocation: mockAssign,
}));

const REQUEST_ID = `csq_${'a'.repeat(64)}`;
const SERVER_URL = 'http://127.0.0.1:53682/callback?code=csac_x%2Fy&state=s%26t&iss=http%3A%2F%2Fh';
const LIMIT_TEXT = 'You have reached the limit of connected apps. Revoke one to connect another.';
const DECISION_FAILED = 'Could not save your decision. Try again.';

const view = (
  over: Partial<OAuthAuthorizationRequestView> = {},
): OAuthAuthorizationRequestView => ({
  id: REQUEST_ID,
  client: {
    id: 'client-1',
    name: 'E2E Agent',
    registeredAt: '2026-03-01T12:00:00.000Z',
    applicationType: 'native',
  },
  redirect: { kind: 'loopback', display: '127.0.0.1:53682' },
  requestedScopes: ['project'],
  grantableScopes: ['project'],
  expiresAt: '2099-01-01T00:00:00.000Z',
  ...over,
});

const adminView = () =>
  view({ requestedScopes: ['project', 'admin'], grantableScopes: ['project', 'admin'] });

const apiError = (status: number, code: ErrorCode) =>
  new ApiClientError(status, { code, message: code });

describe('OAuthConsentPage', () => {
  let OAuthConsentPage: typeof PageTypes.default;
  let REDIRECT_FALLBACK_MS: number;

  beforeEach(async () => {
    mockGet.mockReset();
    mockGet.mockResolvedValue(view());
    mockDecide.mockReset();
    mockDecide.mockResolvedValue({ redirectUrl: SERVER_URL } satisfies OAuthDecisionResponse);
    mockAssign.mockReset();
    if (!OAuthConsentPage) {
      const mod = await import('./OAuthConsentPage.js');
      OAuthConsentPage = mod.default;
      REDIRECT_FALLBACK_MS = mod.REDIRECT_FALLBACK_MS;
    }
  });

  afterEach(() => {
    cleanup();
    jest.useRealTimers();
    jest.restoreAllMocks();
    document.title = '';
  });

  const renderPage = (search = `?request=${REQUEST_ID}`) =>
    render(
      <MemoryRouter initialEntries={[`/connect${search}`]}>
        <OAuthConsentPage />
      </MemoryRouter>,
    );

  async function renderConsent(over?: Partial<OAuthAuthorizationRequestView>, search?: string) {
    if (over) mockGet.mockResolvedValue(view(over));
    const result = renderPage(search);
    await screen.findByTestId('oauth-consent-allow');
    return result;
  }

  const allow = () => screen.getByTestId('oauth-consent-allow');
  const deny = () => screen.getByTestId('oauth-consent-deny');
  const h1 = () => screen.getByRole('heading', { level: 1 });
  const status = () => document.querySelector('span[role="status"]') as HTMLElement;
  const before = (a: Element, b: Element) =>
    Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  describe('loading', () => {
    it('shows the h1, a skeleton and the Loading status, with no buttons', async () => {
      let resolve!: (v: OAuthAuthorizationRequestView) => void;
      mockGet.mockReturnValue(
        new Promise((r) => {
          resolve = r;
        }),
      );
      renderPage();
      expect(h1()).toHaveTextContent('Connect an app to Cornerstone');
      expect(status()).toHaveTextContent('');
      expect(screen.getByLabelText('Loading...')).toBeInTheDocument();
      expect(screen.queryByRole('button')).toBeNull();
      expect(mockGet).toHaveBeenCalledWith(REQUEST_ID);
      resolve(view());
      await screen.findByTestId('oauth-consent-allow');
      expect(status()).toHaveTextContent('');
    });
  });

  describe('consent screen', () => {
    it('renders in the order: app, redirect, registered, permissions, hint, Deny, Allow', async () => {
      await renderConsent();
      const app = screen.getByRole('heading', { level: 2, name: 'App' });
      const parts = [
        app,
        screen.getByText('E2E Agent'),
        screen.getByTestId('oauth-consent-unverified'),
        screen.getByText('Name given by the app itself. Cornerstone cannot verify it.'),
        screen.getByText('After you decide, your browser goes to'),
        screen.getByText('App registered'),
        screen.getByText('What this app can do'),
        screen.getByText(/You can see and revoke this app at any time/),
        deny(),
        allow(),
      ];
      for (let i = 0; i < parts.length - 1; i += 1) {
        expect(before(parts[i]!, parts[i + 1]!)).toBe(true);
      }
    });

    it('never programmatically focuses Allow or Deny (no autofocus)', async () => {
      const focus = jest.spyOn(HTMLElement.prototype, 'focus');
      try {
        await renderConsent();
        await waitFor(() => expect(h1()).toHaveFocus());
        const targets = focus.mock.contexts as unknown[];
        expect(targets).toContain(h1());
        expect(targets).not.toContain(allow());
        expect(targets).not.toContain(deny());
      } finally {
        focus.mockRestore();
      }
    });

    it('focuses the h1 after load, not a button', async () => {
      await renderConsent();
      await waitFor(() => expect(h1()).toHaveFocus());
      expect(allow()).not.toHaveFocus();
      expect(deny()).not.toHaveFocus();
    });

    it('tabs from the heading to Deny and then Allow', async () => {
      const user = userEvent.setup();
      await renderConsent();
      await waitFor(() => expect(h1()).toHaveFocus());
      await user.tab();
      expect(deny()).toHaveFocus();
      await user.tab();
      expect(allow()).toHaveFocus();
    });

    it('tabs through the Administration checkbox, then Deny, then Allow', async () => {
      const user = userEvent.setup();
      await renderConsent(adminView());
      await waitFor(() => expect(h1()).toHaveFocus());
      await user.tab();
      expect(screen.getByRole('checkbox')).toHaveFocus();
      await user.tab();
      expect(deny()).toHaveFocus();
      await user.tab();
      expect(allow()).toHaveFocus();
    });

    it('has no form, both buttons are type=button, and Allow describes itself by the lead', async () => {
      const { container } = await renderConsent();
      expect(container.querySelector('form')).toBeNull();
      expect(allow()).toHaveAttribute('type', 'button');
      expect(deny()).toHaveAttribute('type', 'button');
      expect(allow()).not.toHaveAttribute('autofocus');
      const lead = document.getElementById(allow().getAttribute('aria-describedby')!);
      expect(lead).toHaveTextContent('The app acts as you in Cornerstone, with your permissions.');
    });

    it('has exactly one primary button, and it is Allow', async () => {
      await renderConsent();
      const css = readFileSync(new URL('./OAuthConsentPage.module.css', import.meta.url), 'utf8');
      const primaryRules = css.match(/\.\w+\s*\{[^}]*composes:\s*btnPrimary/g) ?? [];
      expect(primaryRules).toHaveLength(1);
      expect(primaryRules[0]).toMatch(/^\.allow\b/);
      expect(allow().className).toContain('allow');
      expect(deny().className).not.toContain('allow');
      expect(screen.getAllByRole('button')).toHaveLength(2);
    });

    it('shows the project scope as always included and no expiry or extra text', async () => {
      await renderConsent();
      const project = screen.getByTestId('oauth-consent-scope-project');
      expect(project).toHaveTextContent('All building data');
      expect(project).toHaveTextContent('Always included');
      expect(project).toHaveTextContent(
        'tasks, purchases, money, invoices, site diary and companies',
      );
    });

    it('always shows the Unverified badge, also for an unnamed app', async () => {
      const { unmount } = await renderConsent();
      expect(screen.getByTestId('oauth-consent-unverified')).toHaveTextContent('Unverified');
      unmount();
      await renderConsent({ client: { ...view().client, name: null } });
      expect(screen.getByTestId('oauth-consent-unverified')).toHaveTextContent('Unverified');
    });
  });

  describe('redirect and registration facts', () => {
    it('names a loopback app by its address', async () => {
      await renderConsent();
      expect(screen.getByTestId('oauth-consent-redirect')).toHaveTextContent(
        'An app on this computer (127.0.0.1:53682)',
      );
    });

    it('shows an https host in <strong translate="no">', async () => {
      await renderConsent({ redirect: { kind: 'https', display: 'agent.example.com' } });
      const strong = screen.getByTestId('oauth-consent-redirect').querySelector('strong');
      expect(strong).toHaveTextContent('agent.example.com');
      expect(strong).toHaveAttribute('translate', 'no');
    });

    it('names a private scheme app by its scheme', async () => {
      await renderConsent({ redirect: { kind: 'private-scheme', display: 'com.example.app' } });
      expect(screen.getByTestId('oauth-consent-redirect')).toHaveTextContent(
        'An app on this device that opens with com.example.app',
      );
    });

    it('shows Today for an app registered today', async () => {
      await renderConsent({ client: { ...view().client, registeredAt: new Date().toISOString() } });
      expect(screen.getByText('Today')).toBeInTheDocument();
    });

    it('shows a formatted date for an app registered on an earlier day', async () => {
      await renderConsent();
      expect(screen.queryByText('Today')).toBeNull();
      const fact = screen.getByText('App registered').closest('div')!;
      expect(fact).toHaveTextContent(/2026/);
      expect(fact).not.toHaveTextContent('2026-03-01T');
    });
  });

  describe('markup safety', () => {
    it('renders a hostile client name and redirect display as literal text', async () => {
      await renderConsent({
        client: { ...view().client, name: '<b>x</b> https://evil.example' },
        redirect: { kind: 'https', display: '<i>y</i>' },
      });
      const appSection = screen.getByRole('region', { name: 'App' });
      const name = within(appSection).getByText('<b>x</b> https://evil.example');
      expect(name.children).toHaveLength(0);
      expect(appSection.querySelector('b, a, img, i')).toBeNull();
      const redirect = screen.getByTestId('oauth-consent-redirect');
      expect(redirect).toHaveTextContent('<i>y</i>');
      expect(redirect.querySelector('i, a, img, b')).toBeNull();
      expect(document.querySelector('a[href*="evil"]')).toBeNull();
    });

    it('marks the client name as user text with lang and the userText class', async () => {
      await renderConsent();
      const name = screen.getByText('E2E Agent');
      expect(name).toHaveAttribute('lang', 'de');
      expect(name.className).toContain('userText');
    });

    it('shows "Unnamed app" without lang or the userText class for a null name', async () => {
      await renderConsent({ client: { ...view().client, name: null } });
      const name = screen.getByText('Unnamed app');
      expect(name).not.toHaveAttribute('lang');
      expect(name.className).not.toContain('userText');
    });
  });

  describe('Administration box', () => {
    it('shows an unchecked checkbox only when the user may grant admin', async () => {
      await renderConsent(adminView());
      const box = screen.getByRole('checkbox', { name: 'Administration' });
      expect(box).not.toBeChecked();
      expect(screen.getByTestId('oauth-consent-scope-admin')).toHaveTextContent(
        'Create, change and delete user accounts, and create, delete and restore backups.',
      );
    });

    it('shows nothing about Administration when the user cannot grant it (member)', async () => {
      await renderConsent(
        view({ requestedScopes: ['project', 'admin'], grantableScopes: ['project'] }),
      );
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.queryByText(/Administration/)).toBeNull();
    });

    it('shows nothing about Administration when the app did not ask for it (admin user)', async () => {
      await renderConsent(view({ requestedScopes: ['project'], grantableScopes: ['project'] }));
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.queryByText(/Administration/)).toBeNull();
    });

    it('sends scopes exactly as chosen: project only by default, both when ticked', async () => {
      const user = userEvent.setup();
      await renderConsent(adminView());
      await user.click(allow());
      await waitFor(() => expect(mockDecide).toHaveBeenCalledTimes(1));
      expect(mockDecide).toHaveBeenLastCalledWith(REQUEST_ID, {
        decision: 'allow',
        scopes: ['project'],
      });
      cleanup();

      mockDecide.mockClear();
      await renderConsent(adminView());
      await user.click(screen.getByRole('checkbox', { name: 'Administration' }));
      expect(screen.getByRole('checkbox')).toBeChecked();
      await user.click(allow());
      await waitFor(() => expect(mockDecide).toHaveBeenCalledTimes(1));
      expect(mockDecide).toHaveBeenLastCalledWith(REQUEST_ID, {
        decision: 'allow',
        scopes: ['project', 'admin'],
      });
    });

    it('sends no scopes key on Deny, even with the box ticked', async () => {
      const user = userEvent.setup();
      await renderConsent(adminView());
      await user.click(screen.getByRole('checkbox'));
      await user.click(deny());
      await waitFor(() => expect(mockDecide).toHaveBeenCalledTimes(1));
      const body = mockDecide.mock.calls[0]![1];
      expect(body).toEqual({ decision: 'deny' });
      expect(Object.keys(body)).toEqual(['decision']);
    });

    it('starts unchecked again when the request is reloaded', async () => {
      const user = userEvent.setup();
      mockGet.mockResolvedValue(adminView());
      mockGet.mockRejectedValueOnce(apiError(500, 'INTERNAL_ERROR'));
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      expect(await screen.findByRole('checkbox')).not.toBeChecked();
    });

    it('ignores the checkbox while a decision is being saved', async () => {
      mockDecide.mockReturnValue(new Promise(() => {}));
      await renderConsent(adminView());
      const box = screen.getByRole('checkbox');
      fireEvent.click(box);
      expect(box).toBeChecked();
      fireEvent.click(allow());
      expect(box).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(box);
      expect(box).toBeChecked();
    });
  });

  describe('decision', () => {
    it('Allow sends the default scopes, then goes to exactly the URL the server returned', async () => {
      const user = userEvent.setup();
      await renderConsent();
      await user.click(allow());
      await waitFor(() => expect(mockAssign).toHaveBeenCalledTimes(1));
      expect(mockDecide).toHaveBeenCalledWith(REQUEST_ID, {
        decision: 'allow',
        scopes: ['project'],
      });
      expect(mockAssign).toHaveBeenCalledWith(SERVER_URL);
      expect(status()).toHaveTextContent('Taking you back to the app…');
      expect(screen.queryByTestId('oauth-consent-allow')).toBeNull();
      expect(screen.queryByTestId('oauth-consent-deny')).toBeNull();
    });

    it('Deny sends only the decision and goes to the URL the server returned', async () => {
      const user = userEvent.setup();
      await renderConsent();
      await user.click(deny());
      await waitFor(() => expect(mockAssign).toHaveBeenCalledTimes(1));
      expect(mockDecide).toHaveBeenCalledWith(REQUEST_ID, { decision: 'deny' });
      expect(mockAssign).toHaveBeenCalledWith(SERVER_URL);
      expect(status()).toHaveTextContent('Taking you back to the app… It will not get access.');
    });

    it('never reads a redirect target from the query string', async () => {
      const user = userEvent.setup();
      const hostile = encodeURIComponent('https://evil.example/steal');
      await renderConsent(
        undefined,
        `?request=${REQUEST_ID}&redirect_uri=${hostile}&redirectUrl=${hostile}&next=${hostile}&return_to=${hostile}`,
      );
      await user.click(allow());
      await waitFor(() => expect(mockAssign).toHaveBeenCalledTimes(1));
      expect(mockAssign).toHaveBeenCalledWith(SERVER_URL);
      expect(mockAssign.mock.calls[0]![0]).not.toContain('evil');
      expect(mockDecide.mock.calls[0]![0]).toBe(REQUEST_ID);
      expect(JSON.stringify(mockDecide.mock.calls)).not.toContain('evil');
      expect(document.querySelector('a[href*="evil"]')).toBeNull();
    });

    it('goes to a private-scheme URL the server returned', async () => {
      mockDecide.mockResolvedValue({ redirectUrl: 'com.example.app:/cb?code=csac_z' });
      await renderConsent();
      fireEvent.click(allow());
      await waitFor(() =>
        expect(mockAssign).toHaveBeenCalledWith('com.example.app:/cb?code=csac_z'),
      );
    });

    it('submits once on a double click and ignores Deny while saving', async () => {
      let resolve!: (v: OAuthDecisionResponse) => void;
      mockDecide.mockReturnValue(
        new Promise((r) => {
          resolve = r;
        }),
      );
      await renderConsent();
      fireEvent.click(allow());
      fireEvent.click(allow());
      fireEvent.click(deny());
      expect(mockDecide).toHaveBeenCalledTimes(1);
      resolve({ redirectUrl: SERVER_URL });
      await waitFor(() => expect(mockAssign).toHaveBeenCalledTimes(1));
      expect(mockDecide).toHaveBeenCalledTimes(1);
    });

    it('marks both buttons aria-disabled (never disabled) and relabels while saving', async () => {
      mockDecide.mockReturnValue(new Promise(() => {}));
      await renderConsent();
      fireEvent.click(allow());
      expect(allow()).toHaveAttribute('aria-disabled', 'true');
      expect(deny()).toHaveAttribute('aria-disabled', 'true');
      expect(allow()).not.toBeDisabled();
      expect(deny()).not.toBeDisabled();
      expect(allow()).toHaveTextContent('Allowing…');
      expect(deny()).toHaveTextContent('Deny');
      expect(status()).toHaveTextContent('Allowing the app…');
    });

    it('relabels Deny and announces Denying the app while saving a Deny', async () => {
      mockDecide.mockReturnValue(new Promise(() => {}));
      await renderConsent();
      fireEvent.click(deny());
      expect(deny()).toHaveTextContent('Denying…');
      expect(allow()).toHaveTextContent('Allow');
      expect(status()).toHaveTextContent('Denying the app…');
    });

    it('does not submit anything on render or on Enter in the page', async () => {
      const user = userEvent.setup();
      await renderConsent();
      await waitFor(() => expect(h1()).toHaveFocus());
      await user.keyboard('{Enter}');
      await user.keyboard('{Enter}');
      expect(mockDecide).not.toHaveBeenCalled();
      expect(mockAssign).not.toHaveBeenCalled();
    });
  });

  describe('request binding', () => {
    it('posts to the request on screen, not to a newer id in the URL still loading', async () => {
      const idA = `csq_${'a'.repeat(64)}`;
      const idB = `csq_${'b'.repeat(64)}`;
      mockGet.mockResolvedValueOnce(view({ id: idA }));
      mockGet.mockReturnValueOnce(new Promise(() => {}));
      let go!: (to: string) => void;
      function Nav() {
        go = useNavigate();
        return null;
      }
      render(
        <MemoryRouter initialEntries={[`/connect?request=${idA}`]}>
          <Nav />
          <OAuthConsentPage />
        </MemoryRouter>,
      );
      await screen.findByTestId('oauth-consent-allow');

      act(() => go(`/connect?request=${idB}`));
      await waitFor(() => expect(mockGet).toHaveBeenCalledWith(idB));
      fireEvent.click(allow());

      await waitFor(() => expect(mockDecide).toHaveBeenCalledTimes(1));
      expect(mockDecide.mock.calls[0]![0]).toBe(idA);
      expect(mockDecide).not.toHaveBeenCalledWith(idB, expect.anything());
    });

    const idA = `csq_${'a'.repeat(64)}`;
    const idB = `csq_${'b'.repeat(64)}`;
    const named = (id: string, name: string) => view({ id, client: { ...view().client, name } });

    /** Two loads that settle by hand: A for the first URL, B after the URL changes to it. */
    async function renderWithTwoPendingLoads() {
      let settleA!: {
        resolve: (v: OAuthAuthorizationRequestView) => void;
        reject: (e: unknown) => void;
      };
      let settleB!: {
        resolve: (v: OAuthAuthorizationRequestView) => void;
        reject: (e: unknown) => void;
      };
      mockGet.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          settleA = { resolve, reject };
        }),
      );
      mockGet.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          settleB = { resolve, reject };
        }),
      );
      let go!: (to: string) => void;
      function Nav() {
        go = useNavigate();
        return null;
      }
      render(
        <MemoryRouter initialEntries={[`/connect?request=${idA}`]}>
          <Nav />
          <OAuthConsentPage />
        </MemoryRouter>,
      );
      await waitFor(() => expect(mockGet).toHaveBeenCalledWith(idA));
      act(() => go(`/connect?request=${idB}`));
      await waitFor(() => expect(mockGet).toHaveBeenCalledWith(idB));
      return { settleA, settleB };
    }

    it('keeps the newer request when the older one answers late', async () => {
      const { settleA, settleB } = await renderWithTwoPendingLoads();
      await act(async () => {
        settleB.resolve(named(idB, 'Example B'));
      });
      await screen.findByText('Example B');

      await act(async () => {
        settleA.resolve(named(idA, 'Example A'));
      });

      expect(screen.getByText('Example B')).toBeInTheDocument();
      expect(screen.queryByText('Example A')).toBeNull();
      fireEvent.click(allow());
      await waitFor(() => expect(mockDecide).toHaveBeenCalledTimes(1));
      expect(mockDecide.mock.calls[0]![0]).toBe(idB);
    });

    it('ignores a late failure of the older request', async () => {
      const { settleA, settleB } = await renderWithTwoPendingLoads();
      await act(async () => {
        settleB.resolve(named(idB, 'Example B'));
      });
      await screen.findByText('Example B');

      await act(async () => {
        settleA.reject(apiError(404, 'OAUTH_REQUEST_NOT_FOUND'));
      });

      expect(screen.getByText('Example B')).toBeInTheDocument();
      expect(allow()).toBeInTheDocument();
      expect(screen.queryByText('This request is no longer available')).toBeNull();
      expect(screen.queryByText('Could not load the request. Try again.')).toBeNull();
    });
  });

  describe('decision failures', () => {
    it('refuses a javascript: URL from the server: no navigation, banner, buttons usable', async () => {
      mockDecide.mockResolvedValueOnce({ redirectUrl: 'javascript:alert(1)' });
      await renderConsent();
      fireEvent.click(allow());
      expect(await screen.findByText(DECISION_FAILED)).toBeVisible();
      expect(mockAssign).not.toHaveBeenCalled();
      expect(allow()).not.toHaveAttribute('aria-disabled');
      expect(deny()).not.toHaveAttribute('aria-disabled');
      fireEvent.click(allow());
      await waitFor(() => expect(mockAssign).toHaveBeenCalledWith(SERVER_URL));
      expect(mockDecide).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['400', apiError(400, 'VALIDATION_ERROR')],
      ['500', apiError(500, 'INTERNAL_ERROR')],
      ['a network error', new TypeError('Failed to fetch')],
    ])(
      'shows the decision-failed banner on %s and keeps focus on the clicked button',
      async (_n, error) => {
        mockDecide.mockRejectedValueOnce(error);
        await renderConsent();
        allow().focus();
        fireEvent.click(allow());
        expect(await screen.findByText(DECISION_FAILED)).toBeVisible();
        expect(allow()).toHaveFocus();
        expect(mockAssign).not.toHaveBeenCalled();
        expect(allow()).not.toHaveAttribute('aria-disabled');
      },
    );

    it('turns a 404 on decide into the unavailable state with the h1 focused and no Allow', async () => {
      mockDecide.mockRejectedValueOnce(apiError(404, 'OAUTH_REQUEST_NOT_FOUND'));
      await renderConsent();
      fireEvent.click(allow());
      expect(await screen.findByText('This request is no longer available')).toBeVisible();
      expect(screen.queryByTestId('oauth-consent-allow')).toBeNull();
      await waitFor(() => expect(h1()).toHaveFocus());
      expect(mockAssign).not.toHaveBeenCalled();
    });

    it('shows the grant-limit banner and a link to Connected apps, focused; Allow stays usable', async () => {
      mockDecide.mockRejectedValueOnce(apiError(409, 'OAUTH_GRANT_LIMIT_REACHED'));
      await renderConsent();
      fireEvent.click(allow());
      expect(await screen.findByText(LIMIT_TEXT)).toBeVisible();
      const link = screen.getByRole('link', { name: 'Open Connected apps' });
      expect(link).toHaveAttribute('href', '/settings/profile#account-connected-apps');
      await waitFor(() => expect(link).toHaveFocus());
      expect(allow()).not.toHaveAttribute('aria-disabled');
      fireEvent.click(allow());
      await waitFor(() => expect(mockAssign).toHaveBeenCalledWith(SERVER_URL));
      expect(mockDecide).toHaveBeenCalledTimes(2);
    });

    it('clears the banner when the user decides again', async () => {
      mockDecide.mockRejectedValueOnce(apiError(500, 'INTERNAL_ERROR'));
      mockDecide.mockReturnValueOnce(new Promise(() => {}));
      await renderConsent();
      fireEvent.click(allow());
      await screen.findByText(DECISION_FAILED);
      fireEvent.click(deny());
      await waitFor(() => expect(screen.queryByText(DECISION_FAILED)).toBeNull());
    });
  });

  describe('load states', () => {
    it.each([
      ['OAUTH_REQUEST_NOT_FOUND', 'OAUTH_REQUEST_NOT_FOUND'],
      ['NOT_FOUND', 'NOT_FOUND'],
    ] as const)(
      'treats a 404 (%s) as no longer available, with no Allow and no further calls',
      async (_n, code) => {
        mockGet.mockRejectedValue(apiError(404, code));
        renderPage();
        expect(await screen.findByText('This request is no longer available')).toBeVisible();
        expect(h1()).toHaveTextContent('This request is no longer available');
        expect(screen.getByText(/It may have expired, been used already/)).toBeVisible();
        expect(screen.queryByTestId('oauth-consent-allow')).toBeNull();
        expect(screen.queryByTestId('oauth-consent-deny')).toBeNull();
        expect(mockGet).toHaveBeenCalledTimes(1);
        expect(mockDecide).not.toHaveBeenCalled();
        await waitFor(() => expect(h1()).toHaveFocus());
        expect(screen.getByRole('link', { name: 'Back to Cornerstone' })).toHaveAttribute(
          'href',
          '/',
        );
      },
    );

    it.each([
      ['a 500', apiError(500, 'INTERNAL_ERROR')],
      ['a network error', new TypeError('Failed to fetch')],
    ])(
      'shows a retryable load failure on %s and Retry renders the consent screen',
      async (_n, error) => {
        const user = userEvent.setup();
        mockGet.mockRejectedValueOnce(error);
        renderPage();
        expect(await screen.findByText('Could not load the request. Try again.')).toBeVisible();
        expect(screen.queryByTestId('oauth-consent-allow')).toBeNull();
        await waitFor(() =>
          expect(
            screen.getByText('Could not load the request. Try again.').closest('[tabindex]'),
          ).toHaveFocus(),
        );

        await user.click(screen.getByRole('button', { name: 'Retry' }));

        expect(await screen.findByTestId('oauth-consent-allow')).toBeInTheDocument();
        expect(mockGet).toHaveBeenCalledTimes(2);
        expect(screen.queryByText('Could not load the request. Try again.')).toBeNull();
      },
    );

    it('shows the loading state again while a retry is in flight', async () => {
      const user = userEvent.setup();
      mockGet.mockRejectedValueOnce(apiError(500, 'INTERNAL_ERROR'));
      mockGet.mockReturnValueOnce(new Promise(() => {}));
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      expect(status()).toHaveTextContent('');
      expect(screen.getByLabelText('Loading...')).toBeInTheDocument();
      expect(screen.queryByText('Could not load the request. Try again.')).toBeNull();
    });

    it.each([
      ['no request parameter', ''],
      ['an empty request', '?request='],
      ['a dot request', '?request=.'],
      ['an overlong request', `?request=${'a'.repeat(129)}`],
    ])('is unavailable without any fetch for %s', async (_n, search) => {
      renderPage(search);
      expect(await screen.findByText('This request is no longer available')).toBeVisible();
      expect(mockGet).not.toHaveBeenCalled();
      expect(screen.queryByTestId('oauth-consent-allow')).toBeNull();
      await waitFor(() => expect(h1()).toHaveFocus());
    });

    it.each([
      [
        'invalid_client',
        'Cornerstone does not know this app',
        'The app is not registered with Cornerstone. Go back to the app and connect again.',
      ],
      [
        'invalid_redirect_uri',
        'This app asked to be sent to an address that is not allowed',
        'For your safety, Cornerstone did not continue. Nothing was shared with the app.',
      ],
    ])('shows the %s error without fetching and links back', async (error, title, text) => {
      renderPage(`?error=${error}&request=${REQUEST_ID}`);
      expect(await screen.findByText(text)).toBeVisible();
      expect(h1()).toHaveTextContent(title);
      expect(mockGet).not.toHaveBeenCalled();
      expect(screen.queryByTestId('oauth-consent-allow')).toBeNull();
      expect(screen.getByRole('link', { name: 'Back to Cornerstone' })).toHaveAttribute(
        'href',
        '/',
      );
      await waitFor(() => expect(h1()).toHaveFocus());
    });

    it('sets the document title from the heading of each state', async () => {
      const { unmount } = await renderConsent();
      expect(document.title).toContain('Connect an app to Cornerstone');
      unmount();
      renderPage('?error=invalid_client');
      await waitFor(() => expect(document.title).toContain('Cornerstone does not know this app'));
      cleanup();
      renderPage('');
      await waitFor(() => expect(document.title).toContain('This request is no longer available'));
    });
  });

  describe('redirecting fallback', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    async function toRedirecting(button: () => HTMLElement) {
      renderPage();
      await act(async () => {
        await Promise.resolve();
      });
      fireEvent.click(button());
      await act(async () => {
        await Promise.resolve();
      });
      expect(mockAssign).toHaveBeenCalledTimes(1);
    }

    it('shows the interim text, and the allowed fallback exactly at 5000 ms', async () => {
      await toRedirecting(allow);
      expect(REDIRECT_FALLBACK_MS).toBe(5000);
      expect(status()).toHaveTextContent('Taking you back to the app…');
      act(() => {
        jest.advanceTimersByTime(4999);
      });
      expect(status()).toHaveTextContent('Taking you back to the app…');
      expect(screen.queryByText(/You can close this tab/)).toBeNull();
      act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(status()).toHaveTextContent(
        'Access is allowed. You can close this tab and return to the app. If the app does not continue, start the connection again.',
      );
      expect(document.querySelector('a[href^="http"], a[href^="com."]')).toBeNull();
      expect(screen.queryByRole('button')).toBeNull();
    });

    it('shows the denied fallback after a Deny', async () => {
      await toRedirecting(deny);
      act(() => {
        jest.advanceTimersByTime(5000);
      });
      expect(status()).toHaveTextContent(
        'Access was not given. You can close this tab and return to the app.',
      );
      expect(status()).not.toHaveTextContent('Access is allowed');
    });

    it('shows the fallback at once on a pageshow restored from the cache', async () => {
      await toRedirecting(allow);
      act(() => {
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
      });
      expect(status()).toHaveTextContent('Taking you back to the app…');
      act(() => {
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
      });
      expect(status()).toHaveTextContent('Access is allowed.');
    });

    it('clears the timer and the listener on unmount (no late state update)', async () => {
      const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
      const removed = jest.spyOn(window, 'removeEventListener');
      const set = jest.spyOn(globalThis, 'setTimeout');
      const cleared = jest.spyOn(globalThis, 'clearTimeout');
      const { unmount } = (await (async () => {
        const result = renderPage();
        await act(async () => {
          await Promise.resolve();
        });
        fireEvent.click(allow());
        await act(async () => {
          await Promise.resolve();
        });
        return result;
      })()) as ReturnType<typeof renderPage>;
      const fallbackCall = set.mock.calls.findIndex(([, delay]) => delay === REDIRECT_FALLBACK_MS);
      expect(fallbackCall).toBeGreaterThanOrEqual(0);
      const timerId = set.mock.results[fallbackCall]!.value as ReturnType<typeof setTimeout>;
      unmount();
      expect(cleared).toHaveBeenCalledWith(timerId);
      expect(removed).toHaveBeenCalledWith('pageshow', expect.any(Function));
      act(() => {
        jest.advanceTimersByTime(REDIRECT_FALLBACK_MS * 2);
      });
      expect(errors).not.toHaveBeenCalled();
    });
  });
});
