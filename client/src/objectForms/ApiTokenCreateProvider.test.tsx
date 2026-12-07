/**
 * @jest-environment jsdom
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import type { CreateApiTokenResponse } from '@cornerstone/shared';
import { ApiClientError } from '../lib/apiClient.js';
import { installMatchMedia } from '../test/matchMediaControl.js';
import type { MatchMediaControl } from '../test/matchMediaControl.js';
import type * as ApiTypes from '../lib/apiTokensApi.js';
import type * as ProviderTypes from './ApiTokenCreateProvider.js';
import type * as HookTypes from './useApiTokenCreate.js';

let mockUser: { id: string } | null = { id: 'u1' };
jest.unstable_mockModule('../contexts/AuthContext.js', () => ({
  useAuth: () => ({ user: mockUser }),
}));

jest.unstable_mockModule('../contexts/LocaleContext.js', () => ({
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

const mockCreateApiToken = jest.fn<typeof ApiTypes.createApiToken>();
jest.unstable_mockModule('../lib/apiTokensApi.js', () => ({
  createApiToken: mockCreateApiToken,
}));

const RESPONSE: CreateApiTokenResponse = {
  token: {
    id: 'tok-1',
    name: 'Backup script',
    hint: 'ab12',
    createdAt: '2026-03-01T10:00:00.000Z',
    expiresAt: '2026-05-30T10:00:00.000Z',
    lastUsedAt: null,
    isExpired: false,
  },
  secret: `cst_${'e'.repeat(64)}`,
};

describe('ApiTokenCreateProvider', () => {
  let Provider: typeof ProviderTypes.ApiTokenCreateProvider;
  let useApiTokenCreate: typeof HookTypes.useApiTokenCreate;
  let media: MatchMediaControl;

  beforeEach(async () => {
    mockUser = { id: 'u1' };
    mockCreateApiToken.mockReset();
    mockCreateApiToken.mockResolvedValue(RESPONSE);
    media = installMatchMedia({ '(min-width: 768px)': true });
    if (!Provider) {
      ({ ApiTokenCreateProvider: Provider } = await import('./ApiTokenCreateProvider.js'));
      ({ useApiTokenCreate } = await import('./useApiTokenCreate.js'));
    }
  });

  afterEach(() => {
    media.restore();
  });

  let latest: ReturnType<typeof HookTypes.useApiTokenCreate> | null = null;
  function Probe() {
    latest = useApiTokenCreate();
    return (
      <>
        <button type="button" data-testid="opener">
          opener
        </button>
        <output data-testid="creating">{String(latest.isCreating)}</output>
      </>
    );
  }

  function Nav() {
    const navigate = useNavigate();
    const location = useLocation();
    return (
      <>
        <output data-testid="where">{`${location.pathname}${location.search}`}</output>
        <button type="button" data-testid="go-other" onClick={() => void navigate('/other')} />
        <button type="button" data-testid="push-query" onClick={() => void navigate('?x=1')} />
      </>
    );
  }

  function setup() {
    latest = null;
    return render(
      <MemoryRouter initialEntries={['/settings/profile']}>
        <Provider>
          <Probe />
          <Nav />
        </Provider>
      </MemoryRouter>,
    );
  }

  function open(returnFocus?: HTMLElement | null) {
    let result: Promise<CreateApiTokenResponse | null> = Promise.resolve(null);
    act(() => {
      result = latest!.request!(returnFocus);
    });
    return { result };
  }

  const nameInput = () => screen.getByTestId('api-token-name-input');
  const save = () => screen.getByTestId('api-token-form-save');
  const cancel = () => screen.getByTestId('api-token-form-cancel');

  it('renders no dialog until the card asks for one', () => {
    setup();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(latest?.request).toBeDefined();
  });

  it('opens the New API token form in place with 90 days preselected', async () => {
    setup();
    open();

    expect(await screen.findByRole('dialog', { name: 'New API token' })).toBeInTheDocument();
    expect(screen.getByTestId('api-token-form')).toBeInTheDocument();
    expect((screen.getByTestId('api-token-expires-select') as HTMLSelectElement).value).toBe('90');
    expect(save()).toHaveTextContent('Create token');
  });

  it('resolves the created token and its secret on Create token and closes the dialog', async () => {
    const user = userEvent.setup();
    setup();
    const { result } = open();
    await screen.findByRole('dialog');

    await user.type(nameInput(), 'Backup script');
    await user.click(save());

    await expect(result).resolves.toEqual(RESPONSE);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mockCreateApiToken).toHaveBeenCalledWith({ name: 'Backup script', expiresInDays: 90 });
  });

  it('never leaves the secret in the DOM after the dialog closed', async () => {
    const user = userEvent.setup();
    setup();
    const { result } = open();
    await screen.findByRole('dialog');
    await user.type(nameInput(), 'Backup script');
    await user.click(save());
    await result;
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(document.body.textContent).not.toContain(RESPONSE.secret);
  });

  it('resolves null on Cancel without calling the API', async () => {
    const user = userEvent.setup();
    setup();
    const { result } = open();
    await screen.findByRole('dialog');

    await user.click(cancel());

    await expect(result).resolves.toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mockCreateApiToken).not.toHaveBeenCalled();
  });

  it('keeps the dialog open and resolves nothing when the server refuses (limit reached)', async () => {
    const user = userEvent.setup();
    mockCreateApiToken.mockRejectedValue(
      new ApiClientError(409, {
        code: 'API_TOKEN_LIMIT_REACHED',
        message: 'server text',
        details: { limit: 20 },
      }),
    );
    setup();
    const settled = jest.fn();
    const { result } = open();
    void result.then(settled);
    await screen.findByRole('dialog');

    await user.type(nameInput(), 'Backup script');
    await user.click(save());

    expect(
      await screen.findByText('You have reached the token limit. Revoke one to create another.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(settled).not.toHaveBeenCalled();

    // A later Cancel (after discarding the typed name) resolves null: nothing leaks out.
    await user.click(cancel());
    await user.click(await screen.findByTestId('api-token-form-discard-confirm'));
    await expect(result).resolves.toBeNull();
  });

  it('does not reuse a response of an earlier request after Cancel', async () => {
    const user = userEvent.setup();
    setup();
    const first = open();
    await screen.findByRole('dialog');
    await user.type(nameInput(), 'Backup script');
    await user.click(save());
    await first.result;
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const second = open();
    await screen.findByRole('dialog');
    await user.click(cancel());

    await expect(second.result).resolves.toBeNull();
  });

  it('returns focus to the opener when Cancel closes the form', async () => {
    const user = userEvent.setup();
    setup();
    const opener = screen.getByTestId('opener');
    opener.focus();
    const { result } = open(opener);
    await screen.findByRole('dialog');

    await user.click(cancel());
    await result;

    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('answers a second request with null while the first dialog is open', async () => {
    setup();
    open();
    await screen.findByRole('dialog');

    const second = open();

    await expect(second.result).resolves.toBeNull();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('isCreating is true while the dialog is open', async () => {
    const user = userEvent.setup();
    setup();
    expect(screen.getByTestId('creating')).toHaveTextContent('false');

    const { result } = open();
    await screen.findByRole('dialog');
    expect(screen.getByTestId('creating')).toHaveTextContent('true');

    await user.click(cancel());
    await result;
    await waitFor(() => expect(screen.getByTestId('creating')).toHaveTextContent('false'));
  });

  it('offers no request function and opens no dialog without a signed-in user', async () => {
    mockUser = null;
    setup();

    expect(latest?.request).toBeUndefined();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('leaving the pathname resolves the request with null and unmounts the form', async () => {
    const user = userEvent.setup();
    setup();
    const { result } = open();
    await screen.findByRole('dialog');

    await user.click(screen.getByTestId('go-other'));

    await expect(result).resolves.toBeNull();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mockCreateApiToken).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('creating')).toHaveTextContent('false'));
  });

  it('a query-only change keeps the form open', async () => {
    const user = userEvent.setup();
    setup();
    open();
    await screen.findByRole('dialog');

    await user.click(screen.getByTestId('push-query'));

    expect(screen.getByTestId('where')).toHaveTextContent('/settings/profile?x=1');
    expect(screen.getByRole('dialog', { name: 'New API token' })).toBeInTheDocument();
  });

  it('never navigates on open, create or cancel', async () => {
    const user = userEvent.setup();
    setup();
    const first = open();
    await screen.findByRole('dialog');
    await user.type(nameInput(), 'Backup script');
    await user.click(save());
    await first.result;
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('where')).toHaveTextContent('/settings/profile');

    open();
    await screen.findByRole('dialog');
    await user.click(cancel());

    expect(screen.getByTestId('where')).toHaveTextContent('/settings/profile');
  });
});
