/**
 * @jest-environment jsdom
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { ApiToken, ApiTokenListResponse, CreateApiTokenResponse } from '@cornerstone/shared';
import { ApiClientError } from '../../lib/apiClient.js';
import { installMatchMedia } from '../../test/matchMediaControl.js';
import type { MatchMediaControl } from '../../test/matchMediaControl.js';
import type * as ApiTypes from '../../lib/apiTokensApi.js';
import type * as CardTypes from './ApiTokensCard.js';
import type * as ProviderTypes from '../../objectForms/ApiTokenCreateProvider.js';
import type * as ToastTypes from '../../components/Toast/ToastContext.js';

let mockUser: { id: string } | null = { id: 'u1' };
jest.unstable_mockModule('../../contexts/AuthContext.js', () => ({
  useAuth: () => ({ user: mockUser }),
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

const mockList = jest.fn<typeof ApiTypes.listApiTokens>();
const mockCreate = jest.fn<typeof ApiTypes.createApiToken>();
const mockRevoke = jest.fn<typeof ApiTypes.revokeApiToken>();
jest.unstable_mockModule('../../lib/apiTokensApi.js', () => ({
  listApiTokens: mockList,
  createApiToken: mockCreate,
  revokeApiToken: mockRevoke,
}));

const SECRET = `cst_${'f'.repeat(64)}`;

const token = (id: string, over: Partial<ApiToken> = {}): ApiToken => ({
  id,
  name: `Token ${id}`,
  hint: 'ab12',
  createdAt: '2026-03-01T10:00:00.000Z',
  expiresAt: '2099-01-15T10:00:00.000Z',
  lastUsedAt: null,
  isExpired: false,
  ...over,
});

describe('ApiTokensCard', () => {
  let ApiTokensCard: typeof CardTypes.ApiTokensCard;
  let ApiTokenCreateProvider: typeof ProviderTypes.ApiTokenCreateProvider;
  let ToastProvider: typeof ToastTypes.ToastProvider;
  let media: MatchMediaControl;
  let server: ApiToken[];
  let limit: number;
  let created: number;

  beforeEach(async () => {
    mockUser = { id: 'u1' };
    server = [];
    limit = 20;
    created = 0;
    mockList.mockReset();
    mockList.mockImplementation(async (): Promise<ApiTokenListResponse> => ({
      tokens: [...server],
      limit,
    }));
    mockCreate.mockReset();
    mockCreate.mockImplementation(async (body): Promise<CreateApiTokenResponse> => {
      created += 1;
      const added = token(`new-${created}`, { name: body.name });
      server = [added, ...server];
      return { token: added, secret: SECRET };
    });
    mockRevoke.mockReset();
    mockRevoke.mockImplementation(async (id) => {
      server = server.filter((entry) => entry.id !== id);
    });
    media = installMatchMedia({ '(min-width: 768px)': true });
    if (!ApiTokensCard) {
      ({ ApiTokensCard } = await import('./ApiTokensCard.js'));
      ({ ApiTokenCreateProvider } = await import('../../objectForms/ApiTokenCreateProvider.js'));
      ({ ToastProvider } = await import('../../components/Toast/ToastContext.js'));
    }
  });

  afterEach(() => {
    cleanup();
    media.restore();
    jest.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  function tree() {
    return (
      <MemoryRouter initialEntries={['/settings/profile']}>
        <ToastProvider>
          <ApiTokenCreateProvider>
            <ApiTokensCard />
          </ApiTokenCreateProvider>
        </ToastProvider>
      </MemoryRouter>
    );
  }

  const renderCard = () => render(tree());

  async function renderLoaded(tokens: ApiToken[] = [token('t1')]) {
    server = tokens;
    const view = renderCard();
    if (tokens.length > 0) await screen.findByTestId(`account-api-tokens-row-${tokens[0]!.id}`);
    else await screen.findByText(/No API tokens yet/);
    return view;
  }

  const newTokenButton = () => screen.getByRole('button', { name: 'New token' });
  const status = () => screen.getByTestId('account-api-status');
  const panel = () => screen.queryByTestId('account-api-token-panel');
  const rowIds = () =>
    screen
      .queryAllByTestId(/^account-api-tokens-row-/)
      .map((el) => el.getAttribute('data-testid')!.replace('account-api-tokens-row-', ''));

  async function createViaDialog(user: UserEvent, name = 'Backup script') {
    await user.click(newTokenButton());
    await user.type(await screen.findByTestId('api-token-name-input'), name);
    await user.click(screen.getByTestId('api-token-form-save'));
    await screen.findByTestId('account-api-token-panel');
  }

  async function openRevoke(user: UserEvent, id: string) {
    await user.click(screen.getByTestId(`account-api-tokens-actions-${id}`));
    await user.click(await screen.findByTestId(`account-api-tokens-revoke-${id}`));
    return screen.findByRole('alertdialog');
  }

  describe('states', () => {
    it('labels the section by its h2 and describes what a token can do', async () => {
      await renderLoaded();
      const section = screen.getByTestId('account-api');
      const heading = screen.getByRole('heading', { level: 2, name: 'API access' });
      expect(section).toHaveAttribute('aria-labelledby', 'account-api-access');
      expect(section).toHaveClass('settingsGridFull');
      expect(heading).toHaveAttribute('id', 'account-api-access');
      expect(heading).toHaveAttribute('tabindex', '-1');
      expect(section).toHaveTextContent(
        /Use a token to let a script or an agent work in Cornerstone/,
      );
      expect(section).toHaveTextContent(/can't change sign-in, users or backups/);
    });

    it('shows the heading and a skeleton while the list loads', async () => {
      let resolve!: (value: ApiTokenListResponse) => void;
      mockList.mockReturnValue(
        new Promise((r) => {
          resolve = r;
        }),
      );
      renderCard();
      expect(screen.getByRole('heading', { level: 2, name: 'API access' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 3, name: 'Tokens' })).toBeInTheDocument();
      expect(screen.queryByTestId('account-api-tokens-add')).toBeNull();
      expect(screen.queryByRole('button', { name: 'New token' })).toBeNull();

      resolve({ tokens: [token('t1')], limit: 20 });
      expect(await screen.findByTestId('account-api-tokens-row-t1')).toBeInTheDocument();
    });

    it('shows a load error with Retry, and Retry reloads the list', async () => {
      const user = userEvent.setup();
      server = [token('t1')];
      mockList.mockRejectedValueOnce(new Error('boom'));
      renderCard();

      expect(await screen.findByText('Could not load your tokens. Try again.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'New token' })).toBeNull();

      await user.click(screen.getByRole('button', { name: 'Try again' }));

      expect(await screen.findByTestId('account-api-tokens-row-t1')).toBeInTheDocument();
      expect(screen.queryByText('Could not load your tokens. Try again.')).toBeNull();
      expect(mockList).toHaveBeenCalledTimes(2);
    });

    it('shows the load error again when Retry fails too', async () => {
      const user = userEvent.setup();
      mockList.mockRejectedValue(new Error('boom'));
      renderCard();
      await screen.findByText('Could not load your tokens. Try again.');

      await user.click(screen.getByRole('button', { name: 'Try again' }));

      await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
      expect(await screen.findByText('Could not load your tokens. Try again.')).toBeInTheDocument();
    });

    it('shows the empty state with its one New token button and no header button', async () => {
      await renderLoaded([]);
      expect(
        screen.getByText(
          'No API tokens yet. Create one to let a script or an agent use Cornerstone as you.',
        ),
      ).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'New token' })).toHaveLength(1);
      expect(screen.queryByTestId('account-api-tokens-add')).toBeNull();
      expect(screen.queryByTestId('account-api-limit')).toBeNull();
    });

    it('offers no New token button when the create provider is missing (signed out)', async () => {
      mockUser = null;
      await renderLoaded([]);
      expect(screen.queryByRole('button', { name: 'New token' })).toBeNull();
    });

    it('lists an active token with name, created, expiry, never used and the hint', async () => {
      await renderLoaded([token('t1', { name: 'Backup script' })]);
      const row = screen.getByTestId('account-api-tokens-row-t1');
      expect(within(row).getByText('Backup script')).toBeInTheDocument();
      expect(row).toHaveTextContent(/Created .*2026/);
      expect(row).toHaveTextContent(/Expires .*2099/);
      expect(row).toHaveTextContent('Never used');
      expect(row).toHaveTextContent('ends in ab12');
      expect(row.textContent).toContain(' · ');
      expect(screen.queryByTestId('account-api-tokens-expired-t1')).toBeNull();
    });

    it('shows the hint characters in the mono font class', async () => {
      await renderLoaded([token('t1', { hint: 'cd34' })]);
      const hint = screen.getByText('cd34');
      expect(hint.className).toMatch(/mono/);
    });

    it('shows Last used with a date for a token that was used', async () => {
      await renderLoaded([token('t1', { lastUsedAt: '2026-04-02T08:00:00.000Z' })]);
      const row = screen.getByTestId('account-api-tokens-row-t1');
      expect(row).toHaveTextContent(/Last used .*2026/);
      expect(row).not.toHaveTextContent('Never used');
    });

    it('shows No expiry for a token without an expiry date', async () => {
      await renderLoaded([token('t1', { expiresAt: null })]);
      const row = screen.getByTestId('account-api-tokens-row-t1');
      expect(row).toHaveTextContent('No expiry');
      expect(row).not.toHaveTextContent('Expires');
    });

    it('marks an expired token with an Expired chip and an Expired date', async () => {
      await renderLoaded([
        token('t1', { expiresAt: '2026-02-01T10:00:00.000Z', isExpired: true }),
        token('t2'),
      ]);
      expect(screen.getByTestId('account-api-tokens-expired-t1')).toHaveTextContent('Expired');
      const row = screen.getByTestId('account-api-tokens-row-t1');
      expect(row).toHaveTextContent(/Expired .*2026/);
      expect(row).not.toHaveTextContent('Expires');
      expect(screen.queryByTestId('account-api-tokens-expired-t2')).toBeNull();
    });

    it('keeps an expired token revocable', async () => {
      await renderLoaded([token('t1', { expiresAt: '2026-02-01T10:00:00.000Z', isExpired: true })]);
      expect(screen.getByTestId('account-api-tokens-actions-t1')).toBeInTheDocument();
    });
  });

  describe('limit', () => {
    it('shows no limit line below the limit and an enabled New token button', async () => {
      limit = 3;
      await renderLoaded([token('t1'), token('t2')]);
      expect(screen.queryByTestId('account-api-limit')).toBeNull();
      expect(screen.getByTestId('account-api-tokens-add')).not.toHaveAttribute('aria-disabled');
    });

    it('shows the visible limit line and disables New token at the limit, without opening the form', async () => {
      const user = userEvent.setup();
      limit = 2;
      await renderLoaded([token('t1'), token('t2')]);

      expect(screen.getByTestId('account-api-limit')).toHaveTextContent(
        'You have reached the limit of 2 tokens. Revoke one to create another.',
      );
      const add = screen.getByTestId('account-api-tokens-add');
      expect(add).toHaveAttribute('aria-disabled', 'true');
      expect(add).toHaveAccessibleDescription(
        'You have reached the limit of 2 tokens. Revoke one to create another.',
      );

      await user.click(add);

      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('counts expired tokens against the limit', async () => {
      limit = 2;
      await renderLoaded([
        token('t1'),
        token('t2', { expiresAt: '2026-02-01T10:00:00.000Z', isExpired: true }),
      ]);
      expect(screen.getByTestId('account-api-limit')).toBeInTheDocument();
    });

    it('takes the limit from the server response', async () => {
      limit = 1;
      await renderLoaded([token('t1')]);
      expect(screen.getByTestId('account-api-limit')).toHaveTextContent('limit of 1 tokens');
    });

    it('lifts the limit line and re-enables New token after one revoke', async () => {
      const user = userEvent.setup();
      limit = 2;
      await renderLoaded([token('t1'), token('t2')]);

      await openRevoke(user, 't1');
      await user.click(screen.getByTestId('api-token-revoke-confirm'));

      await waitFor(() => expect(screen.queryByTestId('account-api-limit')).toBeNull());
      expect(screen.getByTestId('account-api-tokens-add')).not.toHaveAttribute('aria-disabled');
    });

    it('shows the limit line right after a create fills the last slot', async () => {
      const user = userEvent.setup();
      limit = 1;
      await renderLoaded([]);

      await createViaDialog(user);

      await waitFor(() => expect(screen.getByTestId('account-api-limit')).toBeInTheDocument());
    });
  });

  describe('create', () => {
    it('opens the form from the empty state, shows the secret once and moves focus to Copy', async () => {
      const user = userEvent.setup();
      await renderLoaded([]);

      await createViaDialog(user, 'Backup script');

      expect(mockCreate).toHaveBeenCalledWith({ name: 'Backup script', expiresInDays: 90 });
      expect(screen.getByTestId('account-api-token')).toHaveTextContent(SECRET);
      const panelEl = screen.getByTestId('account-api-token-panel');
      expect(within(panelEl).getByText('Backup script')).toBeInTheDocument();
      expect(within(panelEl).getByText('Copy this token now. It cannot be shown again.')).toBe(
        within(panelEl).getByText(/cannot be shown again/),
      );
      await waitFor(() => expect(screen.getByTestId('account-api-copy')).toHaveFocus());
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('reloads the list so the new token appears as a row', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1')]);

      await createViaDialog(user, 'Backup script');

      expect(await screen.findByTestId('account-api-tokens-row-new-1')).toHaveTextContent(
        'Backup script',
      );
      expect(rowIds()).toEqual(['new-1', 't1']);
      expect(mockList).toHaveBeenCalledTimes(2);
    });

    it('announces the creation in the one status region, without the secret', async () => {
      const user = userEvent.setup();
      await renderLoaded([]);

      await createViaDialog(user, 'Backup script');

      expect(status()).toHaveTextContent('Token Backup script created.');
      expect(status().textContent).not.toContain(SECRET);
    });

    it('never puts the secret inside a live region', async () => {
      const user = userEvent.setup();
      await renderLoaded([]);
      await createViaDialog(user);

      const secret = screen.getByTestId('account-api-token');
      expect(secret.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
      for (const region of document.querySelectorAll(
        '[role="status"], [role="alert"], [aria-live]',
      )) {
        expect(region.textContent).not.toContain(SECRET);
      }
    });

    it('shows the new token as a row even when the follow-up reload fails', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1')]);
      mockList.mockRejectedValue(new Error('boom'));

      await createViaDialog(user, 'Backup script');

      expect(await screen.findByTestId('account-api-tokens-row-new-1')).toBeInTheDocument();
      expect(rowIds()).toEqual(['new-1', 't1']);
      expect(screen.queryByText('Could not load your tokens. Try again.')).toBeNull();
      expect(screen.getByTestId('account-api-token')).toHaveTextContent(SECRET);
    });

    it('keeps the old rows during the reload (no skeleton flash)', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1')]);
      let resolve!: (value: ApiTokenListResponse) => void;
      mockList.mockReturnValue(
        new Promise((r) => {
          resolve = r;
        }),
      );

      await createViaDialog(user);

      expect(screen.getByTestId('account-api-tokens-row-t1')).toBeInTheDocument();
      resolve({ tokens: [...server], limit });
      expect(await screen.findByTestId('account-api-tokens-row-new-1')).toBeInTheDocument();
    });

    it('does nothing when the form is cancelled, and the opener keeps focus', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1')]);
      const add = screen.getByTestId('account-api-tokens-add');

      await user.click(add);
      await screen.findByRole('dialog');
      await user.click(screen.getByTestId('api-token-form-cancel'));

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(mockCreate).not.toHaveBeenCalled();
      expect(panel()).toBeNull();
      expect(status()).toHaveTextContent('');
      expect(mockList).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(add).toHaveFocus());
    });

    it('does nothing when the server refuses with the limit error, and the form shows it', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1')]);
      mockCreate.mockRejectedValue(
        new ApiClientError(409, {
          code: 'API_TOKEN_LIMIT_REACHED',
          message: 'm',
          details: { limit: 20 },
        }),
      );

      await user.click(screen.getByTestId('account-api-tokens-add'));
      await user.type(await screen.findByTestId('api-token-name-input'), 'x');
      await user.click(screen.getByTestId('api-token-form-save'));

      expect(
        await screen.findByText('You have reached the token limit. Revoke one to create another.'),
      ).toBeInTheDocument();
      expect(panel()).toBeNull();
    });
  });

  describe('copy and done', () => {
    it('announces Copied once the token was copied', async () => {
      const user = userEvent.setup();
      const writeText = jest.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
      await renderLoaded([]);
      await createViaDialog(user);
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

      fireEvent.click(screen.getByTestId('account-api-copy'));

      await waitFor(() => expect(status()).toHaveTextContent('Token copied.'));
      expect(writeText).toHaveBeenCalledWith(SECRET);
      expect(screen.getByTestId('account-api-copy')).toHaveTextContent('Copied');
      Reflect.deleteProperty(navigator, 'clipboard');
    });

    it('shows no copy error for a second token after a copy failed on the first', async () => {
      const user = userEvent.setup();
      await renderLoaded([]);
      await createViaDialog(user, 'First');
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error('denied')) },
      });
      Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
      fireEvent.click(screen.getByTestId('account-api-copy'));
      expect(
        await screen.findByText('Could not copy. Select the token and copy it by hand.'),
      ).toBeInTheDocument();

      await user.click(screen.getByTestId('account-api-tokens-add'));
      await user.type(await screen.findByTestId('api-token-name-input'), 'Second');
      await user.click(screen.getByTestId('api-token-form-save'));

      await waitFor(() =>
        expect(
          within(screen.getByTestId('account-api-token-panel')).getByText('Second'),
        ).toBeInTheDocument(),
      );
      expect(screen.queryByText(/Could not copy/)).toBeNull();
      expect(screen.getByTestId('account-api-copy')).toHaveTextContent('Copy');
      Reflect.deleteProperty(navigator, 'clipboard');
      Reflect.deleteProperty(document, 'execCommand');
    });

    it('Done drops the secret from the page and focuses New token', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1')]);
      await createViaDialog(user);
      await screen.findByTestId('account-api-tokens-row-new-1');

      await user.click(screen.getByTestId('account-api-hide'));

      expect(panel()).toBeNull();
      expect(screen.queryByTestId('account-api-token')).toBeNull();
      expect(document.body.textContent).not.toContain(SECRET);
      expect(screen.getByTestId('account-api-tokens-add')).toHaveFocus();
      expect(status()).toHaveTextContent('');
    });

    it('Done focuses the empty state button when the list is empty', async () => {
      const user = userEvent.setup();
      await renderLoaded([]);
      mockList.mockResolvedValue({ tokens: [], limit });
      await createViaDialog(user);
      await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));

      await user.click(screen.getByTestId('account-api-hide'));

      await waitFor(() => expect(newTokenButton()).toHaveFocus());
    });

    it('does not show the secret again after Done, even when the list reloads', async () => {
      const user = userEvent.setup();
      await renderLoaded([]);
      await createViaDialog(user);
      await user.click(screen.getByTestId('account-api-hide'));

      await user.click(screen.getByTestId('account-api-tokens-add'));
      await user.click(await screen.findByTestId('api-token-form-cancel'));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      expect(document.body.textContent).not.toContain(SECRET);
    });

    it('does not show the secret after the card is unmounted and mounted again (reload)', async () => {
      const user = userEvent.setup();
      const view = await renderLoaded([]);
      await createViaDialog(user);
      expect(document.body.textContent).toContain(SECRET);

      view.unmount();
      expect(document.body.textContent).not.toContain(SECRET);

      renderCard();
      await screen.findByTestId('account-api-tokens-row-new-1');
      expect(panel()).toBeNull();
      expect(document.body.textContent).not.toContain(SECRET);
    });
  });

  describe('secret handling', () => {
    it('asks the browser to confirm leaving only while the secret shows', async () => {
      const user = userEvent.setup();
      await renderLoaded([]);
      const fire = () => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      };
      expect(fire()).toBe(false);

      await createViaDialog(user);
      expect(fire()).toBe(true);

      await user.click(screen.getByTestId('account-api-hide'));
      expect(fire()).toBe(false);
    });

    it('removes the leave guard when the card unmounts with the secret showing', async () => {
      const user = userEvent.setup();
      const view = await renderLoaded([]);
      await createViaDialog(user);

      view.unmount();

      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    });

    it('writes the secret to no storage, URL, history state or console', async () => {
      const user = userEvent.setup();
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
        jest.spyOn(console, level).mockImplementation(() => undefined),
      );
      const setItem = jest.spyOn(Storage.prototype, 'setItem');
      await renderLoaded([]);

      await createViaDialog(user);
      await user.click(screen.getByTestId('account-api-hide'));

      expect(setItem).not.toHaveBeenCalled();
      for (const store of [window.localStorage, window.sessionStorage]) {
        for (let i = 0; i < store.length; i += 1) {
          expect(store.getItem(store.key(i)!) ?? '').not.toContain(SECRET);
        }
      }
      expect(window.location.href).not.toContain(SECRET);
      expect(JSON.stringify(window.history.state ?? null)).not.toContain(SECRET);
      for (const spy of spies) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(SECRET);
      }
    });
  });

  describe('revoke', () => {
    it('names the token in the title and explains the effect', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1', { name: 'Backup script' })]);

      const dialog = await openRevoke(user, 't1');

      expect(within(dialog).getByText('Revoke Backup script?')).toBeInTheDocument();
      expect(
        within(dialog).getByText('Anything using this token stops working right away.'),
      ).toBeInTheDocument();
      expect(screen.getByTestId('api-token-revoke-confirm')).toHaveTextContent('Revoke');
      expect(mockRevoke).not.toHaveBeenCalled();
    });

    it('Cancel closes the dialog without revoking', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1')]);
      await openRevoke(user, 't1');

      await user.click(screen.getByTestId('api-token-revoke-cancel'));

      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(mockRevoke).not.toHaveBeenCalled();
      expect(screen.getByTestId('account-api-tokens-row-t1')).toBeInTheDocument();
    });

    it('revokes the token, removes the row and announces it', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1', { name: 'Backup script' }), token('t2')]);
      await openRevoke(user, 't1');

      await user.click(screen.getByTestId('api-token-revoke-confirm'));

      await waitFor(() => expect(screen.queryByTestId('account-api-tokens-row-t1')).toBeNull());
      expect(mockRevoke).toHaveBeenCalledWith('t1');
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(rowIds()).toEqual(['t2']);
      expect(status()).toHaveTextContent('Token Backup script revoked.');
    });

    it('shows Revoking… while the request is pending', async () => {
      const user = userEvent.setup();
      let resolve!: () => void;
      mockRevoke.mockReturnValue(
        new Promise<void>((r) => {
          resolve = r;
        }),
      );
      await renderLoaded([token('t1')]);
      await openRevoke(user, 't1');

      await user.click(screen.getByTestId('api-token-revoke-confirm'));

      expect(screen.getByTestId('api-token-revoke-confirm')).toHaveTextContent('Revoking…');
      resolve();
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    });

    it('moves focus to the next row actions after revoking a middle row', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1'), token('t2'), token('t3')]);
      await openRevoke(user, 't2');

      await user.click(screen.getByTestId('api-token-revoke-confirm'));

      await waitFor(() =>
        expect(screen.getByTestId('account-api-tokens-actions-t3')).toHaveFocus(),
      );
    });

    it('moves focus to the previous row actions after revoking the last row', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1'), token('t2')]);
      await openRevoke(user, 't2');

      await user.click(screen.getByTestId('api-token-revoke-confirm'));

      await waitFor(() =>
        expect(screen.getByTestId('account-api-tokens-actions-t1')).toHaveFocus(),
      );
    });

    it('moves focus to New token after revoking the only row', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1')]);
      await openRevoke(user, 't1');

      await user.click(screen.getByTestId('api-token-revoke-confirm'));

      await waitFor(() => expect(newTokenButton()).toHaveFocus());
      expect(screen.getByText(/No API tokens yet/)).toBeInTheDocument();
    });

    it('counts a 404 as revoked: the row goes and no error shows', async () => {
      const user = userEvent.setup();
      mockRevoke.mockRejectedValue(new ApiClientError(404, { code: 'NOT_FOUND', message: 'gone' }));
      await renderLoaded([token('t1', { name: 'Backup script' }), token('t2')]);
      await openRevoke(user, 't1');

      await user.click(screen.getByTestId('api-token-revoke-confirm'));

      await waitFor(() => expect(screen.queryByTestId('account-api-tokens-row-t1')).toBeNull());
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.queryByText('Could not revoke the token. Try again.')).toBeNull();
      expect(status()).toHaveTextContent('Token Backup script revoked.');
    });

    it('keeps the dialog and the row on any other failure, and a retry can succeed', async () => {
      const user = userEvent.setup();
      mockRevoke.mockRejectedValueOnce(
        new ApiClientError(500, { code: 'INTERNAL_ERROR', message: 'boom' }),
      );
      await renderLoaded([token('t1')]);
      await openRevoke(user, 't1');

      await user.click(screen.getByTestId('api-token-revoke-confirm'));

      expect(await screen.findByText('Could not revoke the token. Try again.')).toBeInTheDocument();
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      expect(screen.getByTestId('account-api-tokens-row-t1')).toBeInTheDocument();
      expect(status()).toHaveTextContent('');
      expect(screen.getByTestId('api-token-revoke-confirm')).toHaveTextContent('Revoke');

      await user.click(screen.getByTestId('api-token-revoke-confirm'));

      await waitFor(() => expect(screen.queryByTestId('account-api-tokens-row-t1')).toBeNull());
      expect(screen.queryByText('Could not revoke the token. Try again.')).toBeNull();
    });

    it('clears an earlier revoke error when the dialog is opened for another token', async () => {
      const user = userEvent.setup();
      mockRevoke.mockRejectedValueOnce(new Error('boom'));
      await renderLoaded([token('t1'), token('t2')]);
      await openRevoke(user, 't1');
      await user.click(screen.getByTestId('api-token-revoke-confirm'));
      await screen.findByText('Could not revoke the token. Try again.');
      await user.click(screen.getByTestId('api-token-revoke-cancel'));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

      await openRevoke(user, 't2');

      expect(screen.queryByText('Could not revoke the token. Try again.')).toBeNull();
    });

    it('drops the secret when the token whose secret is shown gets revoked', async () => {
      const user = userEvent.setup();
      await renderLoaded([]);
      await createViaDialog(user, 'Backup script');
      await screen.findByTestId('account-api-tokens-row-new-1');

      await openRevoke(user, 'new-1');
      await user.click(screen.getByTestId('api-token-revoke-confirm'));

      await waitFor(() => expect(panel()).toBeNull());
      expect(document.body.textContent).not.toContain(SECRET);
      expect(status()).toHaveTextContent('Token Backup script revoked.');
    });

    it('keeps the secret when another token gets revoked', async () => {
      const user = userEvent.setup();
      await renderLoaded([token('t1')]);
      await createViaDialog(user, 'Backup script');
      await screen.findByTestId('account-api-tokens-row-new-1');

      await openRevoke(user, 't1');
      await user.click(screen.getByTestId('api-token-revoke-confirm'));

      await waitFor(() => expect(screen.queryByTestId('account-api-tokens-row-t1')).toBeNull());
      expect(screen.getByTestId('account-api-token')).toHaveTextContent(SECRET);
    });
  });

  describe('deep link', () => {
    it('focuses the h2 when the URL hash is #account-api-access', async () => {
      server = [token('t1')];
      render(
        <MemoryRouter initialEntries={['/settings/profile#account-api-access']}>
          <ToastProvider>
            <ApiTokenCreateProvider>
              <ApiTokensCard />
            </ApiTokenCreateProvider>
          </ToastProvider>
        </MemoryRouter>,
      );
      await screen.findByTestId('account-api-tokens-row-t1');

      await waitFor(() =>
        expect(screen.getByRole('heading', { level: 2, name: 'API access' })).toHaveFocus(),
      );
    });
  });
});
