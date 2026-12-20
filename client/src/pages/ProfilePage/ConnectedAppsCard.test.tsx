/**
 * @jest-environment jsdom
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import { StrictMode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import type { OAuthGrant, OAuthGrantListResponse } from '@cornerstone/shared';
import { ApiClientError } from '../../lib/apiClient.js';
import { installMatchMedia } from '../../test/matchMediaControl.js';
import type { MatchMediaControl } from '../../test/matchMediaControl.js';
import type * as ApiTypes from '../../lib/oauthApi.js';
import type * as CardTypes from './ConnectedAppsCard.js';
import type * as ToastTypes from '../../components/Toast/ToastContext.js';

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

jest.unstable_mockModule('../../contexts/HouseNameContext.js', () => ({
  useEntriesLanguage: () => 'de',
}));

const mockList = jest.fn<typeof ApiTypes.listOAuthGrants>();
const mockRevoke = jest.fn<typeof ApiTypes.revokeOAuthGrant>();
jest.unstable_mockModule('../../lib/oauthApi.js', () => ({
  listOAuthGrants: mockList,
  revokeOAuthGrant: mockRevoke,
  getAuthorizationRequest: jest.fn(),
  decideAuthorizationRequest: jest.fn(),
}));

const MCP_URL = 'https://cornerstone.example.test/mcp';

const grant = (id: string, over: Partial<OAuthGrant> = {}): OAuthGrant => ({
  id,
  clientId: `client-${id}`,
  clientName: `E2E Agent ${id}`,
  redirectDisplay: '127.0.0.1:53682',
  scopes: ['project'],
  createdAt: '2026-03-01T12:00:00.000Z',
  lastUsedAt: null,
  ...over,
});

describe('ConnectedAppsCard', () => {
  let ConnectedAppsCard: typeof CardTypes.ConnectedAppsCard;
  let ToastProvider: typeof ToastTypes.ToastProvider;
  let media: MatchMediaControl;
  let server: OAuthGrant[];
  let limit: number;
  let mcpUrl: string | null;

  beforeEach(async () => {
    server = [];
    limit = 20;
    mcpUrl = MCP_URL;
    mockList.mockReset();
    mockList.mockImplementation(async (): Promise<OAuthGrantListResponse> => ({
      grants: [...server],
      limit,
      mcpUrl,
    }));
    mockRevoke.mockReset();
    mockRevoke.mockImplementation(async (id) => {
      server = server.filter((entry) => entry.id !== id);
    });
    media = installMatchMedia({ '(min-width: 768px)': true });
    if (!ConnectedAppsCard) {
      ({ ConnectedAppsCard } = await import('./ConnectedAppsCard.js'));
      ({ ToastProvider } = await import('../../components/Toast/ToastContext.js'));
    }
  });

  afterEach(() => {
    cleanup();
    media.restore();
    jest.restoreAllMocks();
  });

  const tree = (entry = '/settings/profile') => (
    <MemoryRouter initialEntries={[entry]}>
      <ToastProvider>
        <ConnectedAppsCard />
      </ToastProvider>
    </MemoryRouter>
  );

  async function renderLoaded(grants: OAuthGrant[] = [grant('g1')]) {
    server = grants;
    const view = render(tree());
    if (grants.length > 0) await screen.findByTestId(`account-oauth-grants-row-${grants[0]!.id}`);
    else await screen.findByText(/No connected apps/);
    return view;
  }

  const row = (id: string) => screen.getByTestId(`account-oauth-grants-row-${id}`);
  const status = () => screen.getByTestId('account-connected-apps-status');
  const rowIds = () =>
    screen
      .queryAllByTestId(/^account-oauth-grants-row-/)
      .map((el) => el.getAttribute('data-testid')!.replace('account-oauth-grants-row-', ''));

  async function openRevoke(user: UserEvent, id: string) {
    await user.click(screen.getByTestId(`account-oauth-grants-actions-${id}`));
    await user.click(await screen.findByTestId(`account-oauth-grants-revoke-${id}`));
    return screen.findByRole('alertdialog');
  }

  describe('list', () => {
    it('labels the section by its h2 and shows a skeleton heading while loading', async () => {
      let resolve!: (value: OAuthGrantListResponse) => void;
      mockList.mockReturnValue(
        new Promise((r) => {
          resolve = r;
        }),
      );
      render(tree());
      const section = screen.getByTestId('account-connected-apps');
      expect(section).toHaveAttribute('aria-labelledby', 'account-connected-apps');
      expect(screen.getByRole('heading', { level: 2, name: 'Connected apps' })).toHaveAttribute(
        'id',
        'account-connected-apps',
      );
      expect(screen.queryByTestId(/^account-oauth-grants-row-/)).toBeNull();
      resolve({ grants: [grant('g1')], limit: 20, mcpUrl });
      expect(await screen.findByTestId('account-oauth-grants-row-g1')).toBeInTheDocument();
    });

    it('lists the grants in the order the server returned them', async () => {
      await renderLoaded([grant('g3'), grant('g1'), grant('g2')]);
      expect(rowIds()).toEqual(['g3', 'g1', 'g2']);
      expect(screen.getByRole('heading', { level: 3, name: 'Apps (3)' })).toBeInTheDocument();
    });

    it('shows scopes, connected date, never used and the address a row opens', async () => {
      await renderLoaded([grant('g1')]);
      expect(row('g1')).toHaveTextContent(
        /E2E Agent g1.*Can use: All building data · Connected .*2026.* · Never used · Sends you back to 127\.0\.0\.1:53682/s,
      );
    });

    it('shows Last used with a formatted date instead of Never used', async () => {
      await renderLoaded([grant('g1', { lastUsedAt: '2026-04-02T12:00:00.000Z' })]);
      expect(row('g1')).toHaveTextContent(/Last used .*2026/);
      expect(row('g1')).not.toHaveTextContent('Never used');
      expect(row('g1')).not.toHaveTextContent('2026-04-02T');
    });

    it('lists both scopes for an administration grant', async () => {
      await renderLoaded([grant('g1', { scopes: ['project', 'admin'] })]);
      expect(row('g1')).toHaveTextContent('Can use: All building data and Administration');
    });

    it('never mentions an expiry', async () => {
      await renderLoaded([grant('g1', { lastUsedAt: '2026-04-02T12:00:00.000Z' })]);
      expect(screen.getByTestId('account-connected-apps').textContent).not.toMatch(/expir/i);
    });

    it('omits the Sends-you-back-to fact when the redirect display is empty', async () => {
      await renderLoaded([grant('g1', { redirectDisplay: '' })]);
      expect(row('g1')).not.toHaveTextContent('Sends you back to');
    });

    it('shows the Unverified badge on every row', async () => {
      await renderLoaded([grant('g1'), grant('g2')]);
      for (const id of ['g1', 'g2']) {
        expect(screen.getByTestId(`account-oauth-grants-unverified-${id}`)).toHaveTextContent(
          'Unverified',
        );
      }
    });

    it('renders the client name as literal user text with lang and userText', async () => {
      await renderLoaded([grant('g1', { clientName: '<b>x</b> https://evil.example' })]);
      const title = screen.getByText('<b>x</b> https://evil.example');
      expect(title).toHaveAttribute('lang', 'de');
      expect(title.className).toContain('userText');
      expect(row('g1').querySelector('b, a, img')).toBeNull();
    });

    it('falls back to "Unnamed app" without lang or userText', async () => {
      await renderLoaded([grant('g1', { clientName: null })]);
      const title = within(row('g1')).getByText('Unnamed app');
      expect(title).not.toHaveAttribute('lang');
      expect(title.className).not.toContain('userText');
    });
  });

  describe('MCP address and empty states', () => {
    it('shows the address as plain text, not a link, when MCP is on', async () => {
      await renderLoaded([grant('g1')]);
      const address = screen.getByTestId('account-connected-apps-address');
      expect(address).toHaveTextContent(MCP_URL);
      expect(address).toHaveAttribute('translate', 'no');
      expect(address.closest('a')).toBeNull();
      expect(screen.queryByText(/switched off/)).toBeNull();
    });

    it('shows the empty message when MCP is on and there are no grants', async () => {
      await renderLoaded([]);
      expect(screen.getByText(/When an app connects, you are asked here/)).toBeInTheDocument();
      expect(screen.getByTestId('account-connected-apps-address')).toBeInTheDocument();
    });

    it('shows the muted off note, no address, and still lists and revokes grants when MCP is off', async () => {
      mcpUrl = null;
      const user = userEvent.setup();
      await renderLoaded([grant('g1')]);
      expect(screen.queryByTestId('account-connected-apps-address')).toBeNull();
      expect(screen.getByText(/Connecting new apps is switched off on this server/)).toBeVisible();
      await openRevoke(user, 'g1');
      await user.click(screen.getByTestId('oauth-grant-revoke-confirm'));
      await waitFor(() => expect(mockRevoke).toHaveBeenCalledWith('g1'));
      await waitFor(() => expect(screen.queryByTestId('account-oauth-grants-row-g1')).toBeNull());
    });

    it('shows the off empty state, and no off note, with no grants when MCP is off', async () => {
      mcpUrl = null;
      await renderLoaded([]);
      expect(
        screen.getByText('No connected apps. Connecting apps is switched off on this server.'),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Connecting new apps is switched off/)).toBeNull();
    });

    it('shows the limit line only at the limit', async () => {
      limit = 2;
      const { unmount } = await renderLoaded([grant('g1')]);
      expect(screen.queryByTestId('account-connected-apps-limit')).toBeNull();
      unmount();
      await renderLoaded([grant('g1'), grant('g2')]);
      expect(screen.getByTestId('account-connected-apps-limit')).toHaveTextContent(
        'You have reached the limit of 2 connected apps. Revoke one to connect another.',
      );
    });

    it('shows the limit line for 20 of 20 grants', async () => {
      await renderLoaded(Array.from({ length: 20 }, (_, i) => grant(`g${i + 1}`)));
      expect(screen.getByTestId('account-connected-apps-limit')).toHaveTextContent('limit of 20');
    });
  });

  describe('load failure', () => {
    it('shows the error and Retry refetches and renders the list', async () => {
      const user = userEvent.setup();
      mockList.mockRejectedValueOnce(new Error('network'));
      server = [grant('g1')];
      render(tree());
      expect(
        await screen.findByText('Could not load your connected apps. Try again.'),
      ).toBeVisible();
      expect(screen.queryByTestId('account-oauth-grants-row-g1')).toBeNull();

      await user.click(screen.getByRole('button', { name: 'Try again' }));

      expect(await screen.findByTestId('account-oauth-grants-row-g1')).toBeInTheDocument();
      expect(mockList).toHaveBeenCalledTimes(2);
      expect(screen.queryByText('Could not load your connected apps. Try again.')).toBeNull();
    });

    it('shows the error again when the retry fails too', async () => {
      const user = userEvent.setup();
      mockList.mockRejectedValue(new Error('network'));
      render(tree());
      await screen.findByText('Could not load your connected apps. Try again.');
      await user.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
      expect(
        await screen.findByText('Could not load your connected apps. Try again.'),
      ).toBeVisible();
    });

    type Settle = {
      resolve: (value: OAuthGrantListResponse) => void;
      reject: (reason: unknown) => void;
    };
    async function renderStrictWithPendingLoads() {
      const pending: Settle[] = [];
      mockList.mockImplementation(
        () =>
          new Promise<OAuthGrantListResponse>((resolve, reject) => {
            pending.push({ resolve, reject });
          }),
      );
      render(<StrictMode>{tree()}</StrictMode>);
      await waitFor(() => expect(pending.length).toBeGreaterThanOrEqual(2));
      return pending;
    }

    it('keeps the newer list when an older load fails late (StrictMode double load)', async () => {
      const pending = await renderStrictWithPendingLoads();

      pending[pending.length - 1]!.resolve({ grants: [grant('new')], limit: 20, mcpUrl });
      await screen.findByTestId('account-oauth-grants-row-new');
      await act(async () => {
        pending[0]!.reject(new Error('network'));
      });

      expect(rowIds()).toEqual(['new']);
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });

    it('keeps the newer result when an older load answers late (StrictMode double load)', async () => {
      const pending = await renderStrictWithPendingLoads();

      pending[pending.length - 1]!.resolve({ grants: [grant('new')], limit: 20, mcpUrl });
      await screen.findByTestId('account-oauth-grants-row-new');
      await act(async () => {
        pending[0]!.resolve({ grants: [grant('old')], limit: 20, mcpUrl });
      });

      expect(rowIds()).toEqual(['new']);
    });
  });

  describe('revoke', () => {
    it('opens an irreversible dialog naming the app, without calling the server yet', async () => {
      const user = userEvent.setup();
      await renderLoaded([grant('g1', { clientName: 'E2E Agent' })]);

      const dialog = await openRevoke(user, 'g1');

      expect(within(dialog).getByText('Revoke E2E Agent?')).toBeInTheDocument();
      expect(
        within(dialog).getByText(
          'This app loses access at once. This cannot be undone: the app has to ask for access again.',
        ),
      ).toBeInTheDocument();
      expect(screen.getByTestId('oauth-grant-revoke-confirm')).toHaveTextContent('Revoke');
      expect(mockRevoke).not.toHaveBeenCalled();
    });

    it('names an unnamed app by the fallback in the title and the announcement', async () => {
      const user = userEvent.setup();
      await renderLoaded([grant('g1', { clientName: null })]);
      const dialog = await openRevoke(user, 'g1');
      expect(within(dialog).getByText('Revoke Unnamed app?')).toBeInTheDocument();
      await user.click(screen.getByTestId('oauth-grant-revoke-confirm'));
      await waitFor(() => expect(status()).toHaveTextContent('Access revoked for Unnamed app.'));
    });

    it('Cancel closes the dialog and calls nothing', async () => {
      const user = userEvent.setup();
      await renderLoaded([grant('g1')]);
      await openRevoke(user, 'g1');

      await user.click(screen.getByTestId('oauth-grant-revoke-cancel'));

      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(mockRevoke).not.toHaveBeenCalled();
      expect(row('g1')).toBeInTheDocument();
    });

    it('revokes, removes the row, announces it and shows no Undo toast', async () => {
      const user = userEvent.setup();
      await renderLoaded([grant('g1', { clientName: 'E2E Agent' }), grant('g2')]);
      await openRevoke(user, 'g1');

      await user.click(screen.getByTestId('oauth-grant-revoke-confirm'));

      await waitFor(() => expect(screen.queryByTestId('account-oauth-grants-row-g1')).toBeNull());
      expect(mockRevoke).toHaveBeenCalledTimes(1);
      expect(mockRevoke).toHaveBeenCalledWith('g1');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(rowIds()).toEqual(['g2']);
      expect(status()).toHaveTextContent('Access revoked for E2E Agent.');
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('shows Revoking… while the request is pending', async () => {
      const user = userEvent.setup();
      let resolve!: () => void;
      mockRevoke.mockReturnValue(
        new Promise<void>((r) => {
          resolve = r;
        }),
      );
      await renderLoaded([grant('g1')]);
      await openRevoke(user, 'g1');

      await user.click(screen.getByTestId('oauth-grant-revoke-confirm'));

      expect(screen.getByTestId('oauth-grant-revoke-confirm')).toHaveTextContent('Revoking…');
      resolve();
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    });

    it('moves focus to the next row actions after revoking a middle row', async () => {
      const user = userEvent.setup();
      await renderLoaded([grant('g1'), grant('g2'), grant('g3')]);
      await openRevoke(user, 'g2');
      await user.click(screen.getByTestId('oauth-grant-revoke-confirm'));
      await waitFor(() =>
        expect(screen.getByTestId('account-oauth-grants-actions-g3')).toHaveFocus(),
      );
    });

    it('moves focus to the previous row actions after revoking the last row', async () => {
      const user = userEvent.setup();
      await renderLoaded([grant('g1'), grant('g2')]);
      await openRevoke(user, 'g2');
      await user.click(screen.getByTestId('oauth-grant-revoke-confirm'));
      await waitFor(() =>
        expect(screen.getByTestId('account-oauth-grants-actions-g1')).toHaveFocus(),
      );
    });

    it('moves focus to the heading after revoking the only row', async () => {
      const user = userEvent.setup();
      await renderLoaded([grant('g1')]);
      await openRevoke(user, 'g1');
      await user.click(screen.getByTestId('oauth-grant-revoke-confirm'));
      await waitFor(() => expect(screen.queryByTestId('account-oauth-grants-row-g1')).toBeNull());
      await waitFor(() =>
        expect(screen.getByRole('heading', { level: 2, name: 'Connected apps' })).toHaveFocus(),
      );
    });

    it('counts a 404 as revoked: the row goes and no error shows', async () => {
      const user = userEvent.setup();
      mockRevoke.mockRejectedValue(new ApiClientError(404, { code: 'NOT_FOUND', message: 'gone' }));
      await renderLoaded([grant('g1'), grant('g2')]);
      await openRevoke(user, 'g1');

      await user.click(screen.getByTestId('oauth-grant-revoke-confirm'));

      await waitFor(() => expect(screen.queryByTestId('account-oauth-grants-row-g1')).toBeNull());
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.queryByText('Could not revoke this app. Try again.')).toBeNull();
      expect(status()).toHaveTextContent('Access revoked for E2E Agent g1.');
    });

    it('keeps the dialog and the row on any other failure, and a retry can succeed', async () => {
      const user = userEvent.setup();
      mockRevoke.mockRejectedValueOnce(
        new ApiClientError(500, { code: 'INTERNAL_ERROR', message: 'boom' }),
      );
      await renderLoaded([grant('g1'), grant('g2')]);
      await openRevoke(user, 'g2');

      await user.click(screen.getByTestId('oauth-grant-revoke-confirm'));

      expect(await screen.findByText('Could not revoke this app. Try again.')).toBeVisible();
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      expect(row('g2')).toBeInTheDocument();
      expect(status()).toHaveTextContent('');

      await user.click(screen.getByTestId('oauth-grant-revoke-confirm'));
      await waitFor(() => expect(screen.queryByTestId('account-oauth-grants-row-g2')).toBeNull());
      expect(mockRevoke).toHaveBeenCalledTimes(2);
    });

    it('treats a non-API error like any other failure', async () => {
      const user = userEvent.setup();
      mockRevoke.mockRejectedValueOnce(new TypeError('offline'));
      await renderLoaded([grant('g1')]);
      await openRevoke(user, 'g1');
      await user.click(screen.getByTestId('oauth-grant-revoke-confirm'));
      expect(await screen.findByText('Could not revoke this app. Try again.')).toBeVisible();
      expect(row('g1')).toBeInTheDocument();
    });

    it('clears an earlier failure message when the dialog is opened again', async () => {
      const user = userEvent.setup();
      mockRevoke.mockRejectedValueOnce(
        new ApiClientError(500, { code: 'INTERNAL_ERROR', message: 'boom' }),
      );
      await renderLoaded([grant('g1')]);
      await openRevoke(user, 'g1');
      await user.click(screen.getByTestId('oauth-grant-revoke-confirm'));
      await screen.findByText('Could not revoke this app. Try again.');
      await user.click(screen.getByTestId('oauth-grant-revoke-cancel'));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      await openRevoke(user, 'g1');
      expect(screen.queryByText('Could not revoke this app. Try again.')).toBeNull();
    });
  });

  describe('deep link', () => {
    it('focuses the heading when the URL hash is #account-connected-apps', async () => {
      server = [grant('g1')];
      render(tree('/settings/profile#account-connected-apps'));
      await screen.findByTestId('account-oauth-grants-row-g1');
      await waitFor(() =>
        expect(screen.getByRole('heading', { level: 2, name: 'Connected apps' })).toHaveFocus(),
      );
    });
  });
});
