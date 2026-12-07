/**
 * @jest-environment jsdom
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { API_TOKEN_NAME_MAX_LENGTH, routeUrl } from '@cornerstone/shared';
import type { ApiToken, ApiTokenExpiryDays, CreateApiTokenResponse } from '@cornerstone/shared';
import { ApiClientError } from '../lib/apiClient.js';
import { installMatchMedia } from '../test/matchMediaControl.js';
import type { MatchMediaControl } from '../test/matchMediaControl.js';
import type {
  ObjectFormField,
  ObjectFormResult,
  ObjectFormValues,
} from '../components/ObjectForm/types.js';
import { API_TOKEN_EXPIRY_CHOICES } from '../lib/apiTokenExpiry.js';
import type * as ApiTypes from '../lib/apiTokensApi.js';
import type * as FormTypes from './apiTokenForm.js';
import type * as ObjectFormTypes from '../components/ObjectForm/ObjectForm.js';
import type * as FormatterTypes from '../lib/formatters.js';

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

const TOKEN: ApiToken = {
  id: 'tok-1',
  name: 'Backup script',
  hint: 'ab12',
  createdAt: '2026-03-01T10:00:00.000Z',
  expiresAt: '2026-05-30T10:00:00.000Z',
  lastUsedAt: null,
  isExpired: false,
};
const RESPONSE: CreateApiTokenResponse = { token: TOKEN, secret: `cst_${'c'.repeat(64)}` };

describe('apiTokenForm', () => {
  let Form: typeof FormTypes;
  let FormComponent: typeof ObjectFormTypes;
  let Formatters: typeof FormatterTypes;
  let media: MatchMediaControl;
  const onSaved = jest.fn<(response: CreateApiTokenResponse) => void>();
  const onCreated = jest.fn<(result: ObjectFormResult) => void>();

  beforeEach(async () => {
    mockCreateApiToken.mockReset();
    mockCreateApiToken.mockResolvedValue(RESPONSE);
    onSaved.mockReset();
    onCreated.mockReset();
    media = installMatchMedia({ '(min-width: 768px)': true });
    if (!Form) {
      Form = await import('./apiTokenForm.js');
      FormComponent = await import('../components/ObjectForm/ObjectForm.js');
      Formatters = await import('../lib/formatters.js');
    }
  });

  afterEach(() => {
    media.restore();
    jest.restoreAllMocks();
  });

  const schema = () => renderHook(() => Form.useApiTokenFormSchema({ onSaved })).result.current;
  const field = (name: string): ObjectFormField =>
    schema().fields.find((f) => f.name === name) as ObjectFormField;

  function Harness() {
    const s = Form.useApiTokenFormSchema({ onSaved });
    return (
      <FormComponent.ObjectForm
        schema={s}
        onCreated={onCreated}
        onCancel={() => {}}
        testId="api-token-form"
      />
    );
  }
  const renderForm = () =>
    render(
      <MemoryRouter>
        <Harness />
      </MemoryRouter>,
    );

  const nameInput = () => screen.getByTestId('api-token-name-input') as HTMLInputElement;
  const expires = () => screen.getByTestId('api-token-expires-select') as HTMLSelectElement;
  const save = () => screen.getByTestId('api-token-form-save');

  describe('schema', () => {
    it('has the name and expiry fields, both essential and required', () => {
      const s = schema();
      expect(s.id).toBe('apiToken');
      expect(s.title).toBe('New API token');
      expect(s.fields.map((f) => f.name)).toEqual(['name', 'expiresInDays']);
      expect(s.fields.every((f) => f.essential && f.required)).toBe(true);
      expect(field('name')).toMatchObject({ kind: 'text', autoComplete: 'off' });
      expect(field('name')).not.toHaveProperty('maxLength');
      expect(field('expiresInDays')).toMatchObject({ kind: 'select' });
    });

    it('defaults to 90 days and an empty name', () => {
      expect(schema().initialValues).toEqual({ name: '', expiresInDays: '90' });
    });

    it('offers 30 days, 90 days, 1 year and No expiry', () => {
      const options = field('expiresInDays').options!;
      expect(options.map((o) => o.value)).toEqual([...API_TOKEN_EXPIRY_CHOICES]);
      expect(options.map((o) => [o.value, o.label])).toEqual([
        ['30', '30 days'],
        ['90', '90 days'],
        ['365', '1 year'],
        ['none', 'No expiry'],
      ]);
    });

    it('names the Create token and Creating… submit labels', () => {
      const s = schema();
      expect(s.submitLabel).toBe('Create token');
      expect(s.submittingLabel).toBe('Creating…');
    });
  });

  describe('expiry hint', () => {
    const hintFor = (days: unknown) => {
      const hint = field('expiresInDays').hint as (values: ObjectFormValues) => string | undefined;
      return hint({ name: 'x', expiresInDays: days });
    };

    it.each([
      ['30', 30],
      ['90', 90],
      ['365', 365],
    ])('for %s days names the date the token stops working', (value, days) => {
      const now = Date.parse('2026-03-01T12:00:00.000Z');
      jest.spyOn(Date, 'now').mockReturnValue(now);
      const { formatDate } = renderHook(() => Formatters.useFormatters()).result.current;
      const date = formatDate(new Date(now + days * 86_400_000).toISOString());

      expect(hintFor(value)).toBe(`The token stops working on ${date}.`);
    });

    it('for No expiry says it works until revoked', () => {
      expect(hintFor('none')).toBe('This token works until you revoke it.');
    });

    it.each([undefined, '', 'abc', '45', 90, null])(
      'shows no hint for the unknown expiry %j (never a default)',
      (value) => {
        expect(hintFor(value)).toBeUndefined();
      },
    );

    it('updates in the rendered form when the expiry changes', async () => {
      const user = userEvent.setup();
      renderForm();
      expect(screen.getByText(/The token stops working on/)).toBeInTheDocument();

      await user.selectOptions(expires(), 'none');

      expect(screen.getByText('This token works until you revoke it.')).toBeInTheDocument();
      expect(screen.queryByText(/The token stops working on/)).toBeNull();
    });
  });

  describe('validation', () => {
    const run = (name: unknown) => schema().validate({ name, expiresInDays: '90' });

    it('requires a name, also when blank, missing or not a string', () => {
      expect(run('')).toEqual({ name: 'Enter a name.' });
      expect(run('   ')).toEqual({ name: 'Enter a name.' });
      expect(run(undefined)).toEqual({ name: 'Enter a name.' });
      expect(run(7)).toEqual({ name: 'Enter a name.' });
    });

    it(`accepts ${API_TOKEN_NAME_MAX_LENGTH} characters after trimming and rejects one more`, () => {
      const max = 'a'.repeat(API_TOKEN_NAME_MAX_LENGTH);
      expect(run(max)).toEqual({});
      expect(run(`  ${max}  `)).toEqual({});
      expect(run(`${max}a`)).toEqual({
        name: `Use at most ${API_TOKEN_NAME_MAX_LENGTH} characters.`,
      });
    });

    it.each([undefined, '', 'abc', '45', 90, null])(
      'returns expiresRequired for the unknown expiry %j',
      (value) => {
        expect(schema().validate({ name: 'Backup script', expiresInDays: value })).toEqual({
          expiresInDays: 'Choose when the token expires.',
        });
      },
    );

    it('reports a name error before an expiry error', () => {
      expect(schema().validate({ name: '', expiresInDays: 'abc' })).toEqual({
        name: 'Enter a name.',
      });
    });

    it('accepts every offered expiry choice', () => {
      for (const choice of API_TOKEN_EXPIRY_CHOICES) {
        expect(schema().validate({ name: 'x', expiresInDays: choice })).toEqual({});
      }
    });

    it('shows the required error in the form and does not call the API', async () => {
      const user = userEvent.setup();
      renderForm();

      await user.click(save());

      expect(await screen.findByText('Enter a name.')).toBeInTheDocument();
      expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
      expect(mockCreateApiToken).not.toHaveBeenCalled();
    });

    it('shows the too-long error in the form, does not truncate, and does not call the API', async () => {
      const user = userEvent.setup();
      renderForm();
      const long = 'n'.repeat(API_TOKEN_NAME_MAX_LENGTH + 1);

      await user.click(nameInput());
      await user.paste(long);
      await user.click(save());

      expect(
        await screen.findByText(`Use at most ${API_TOKEN_NAME_MAX_LENGTH} characters.`),
      ).toBeInTheDocument();
      expect(nameInput().value).toBe(long);
      expect(mockCreateApiToken).not.toHaveBeenCalled();
    });
  });

  describe('submit', () => {
    it.each<[string, ApiTokenExpiryDays | null]>([
      ['30', 30],
      ['90', 90],
      ['365', 365],
      ['none', null],
    ])('sends expiresInDays for %s as %s', async (value, expected) => {
      const result = await schema().submit({ name: 'Backup script', expiresInDays: value });

      expect(mockCreateApiToken).toHaveBeenCalledWith({
        name: 'Backup script',
        expiresInDays: expected,
      });
      expect(result).toBeDefined();
    });

    it('trims the name, passes the response to onSaved and returns the object result', async () => {
      const result = await schema().submit({ name: '  Backup script  ', expiresInDays: '90' });

      expect(mockCreateApiToken).toHaveBeenCalledWith({ name: 'Backup script', expiresInDays: 90 });
      expect(onSaved).toHaveBeenCalledWith(RESPONSE);
      expect(result).toEqual({
        id: 'tok-1',
        href: routeUrl('settingsProfile'),
        label: 'Backup script',
      });
    });

    it.each([undefined, '', 'abc', '45'])(
      'throws for the unknown expiry %j and never calls the API',
      async (value) => {
        await expect(schema().submit({ name: 'x', expiresInDays: value })).rejects.toThrow(
          'Unknown expiry choice',
        );
        expect(mockCreateApiToken).not.toHaveBeenCalled();
        expect(onSaved).not.toHaveBeenCalled();
      },
    );

    it('does not call onSaved when the API rejects', async () => {
      mockCreateApiToken.mockRejectedValue(new Error('boom'));
      await expect(schema().submit({ name: 'x', expiresInDays: '90' })).rejects.toThrow('boom');
      expect(onSaved).not.toHaveBeenCalled();
    });

    it('creates a token from the rendered form with the default 90 days', async () => {
      const user = userEvent.setup();
      renderForm();
      expect(save()).toHaveTextContent('Create token');
      expect(expires().value).toBe('90');

      await user.type(nameInput(), 'Backup script');
      await user.click(save());

      await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
      expect(mockCreateApiToken).toHaveBeenCalledWith({ name: 'Backup script', expiresInDays: 90 });
      expect(onSaved).toHaveBeenCalledWith(RESPONSE);
    });

    it('sends null for No expiry from the rendered form', async () => {
      const user = userEvent.setup();
      renderForm();

      await user.type(nameInput(), 'Backup script');
      await user.selectOptions(expires(), 'none');
      await user.click(save());

      await waitFor(() => expect(mockCreateApiToken).toHaveBeenCalled());
      expect(mockCreateApiToken).toHaveBeenCalledWith({
        name: 'Backup script',
        expiresInDays: null,
      });
    });

    it('reads Creating… while the request is pending', async () => {
      const user = userEvent.setup();
      let resolve!: (r: CreateApiTokenResponse) => void;
      mockCreateApiToken.mockReturnValue(
        new Promise((r) => {
          resolve = r;
        }),
      );
      renderForm();
      await user.type(nameInput(), 'Backup script');
      await user.click(save());

      expect(save()).toHaveTextContent('Creating…');

      resolve(RESPONSE);
      await waitFor(() => expect(onCreated).toHaveBeenCalled());
    });

    it('shows the limit error as the form banner in our own words', async () => {
      const user = userEvent.setup();
      mockCreateApiToken.mockRejectedValue(
        new ApiClientError(409, {
          code: 'API_TOKEN_LIMIT_REACHED',
          message: 'server text',
          details: { limit: 20 },
        }),
      );
      renderForm();
      await user.type(nameInput(), 'Backup script');
      await user.click(save());

      expect(
        await screen.findByText('You have reached the token limit. Revoke one to create another.'),
      ).toBeInTheDocument();
      expect(document.body.textContent).not.toContain('server text');
      expect(onCreated).not.toHaveBeenCalled();
      expect(onSaved).not.toHaveBeenCalled();
    });

    it('maps a server /name error onto the Name field', async () => {
      const user = userEvent.setup();
      mockCreateApiToken.mockRejectedValue(
        new ApiClientError(400, {
          code: 'VALIDATION_ERROR',
          message: 'm',
          details: { fields: [{ path: '/name', message: 'm' }] },
        }),
      );
      renderForm();
      await user.type(nameInput(), 'Backup script');
      await user.click(save());

      await waitFor(() => expect(nameInput()).toHaveAttribute('aria-invalid', 'true'));
    });
  });
});
