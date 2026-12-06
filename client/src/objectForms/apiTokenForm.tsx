import { useTranslation } from 'react-i18next';
import { API_TOKEN_NAME_MAX_LENGTH, routeUrl } from '@cornerstone/shared';
import type { ApiTokenExpiryDays, CreateApiTokenResponse } from '@cornerstone/shared';
import type {
  ObjectFormErrors,
  ObjectFormSchema,
  ObjectFormValues,
} from '../components/ObjectForm/types.js';
import { useEntriesLanguage } from '../contexts/HouseNameContext.js';
import { createApiToken } from '../lib/apiTokensApi.js';
import { useFormatters } from '../lib/formatters.js';

const DAY_MS = 86_400_000;
const NO_EXPIRY = 'none';
const DEFAULT_EXPIRY = '90';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function expiryDays(value: unknown): ApiTokenExpiryDays | null {
  if (value === '30') return 30;
  if (value === '365') return 365;
  if (value === NO_EXPIRY) return null;
  return 90;
}

export interface ApiTokenFormOptions {
  /** Receives the response (it holds the one-time secret) before the form closes. */
  readonly onSaved: (response: CreateApiTokenResponse) => void;
}

/**
 * The New API token form: name and expiry. Field names are the API body keys, so the server's
 * `details.fields[].path` (`/name`) maps onto the Name field. The limit error shows as the banner.
 */
export function useApiTokenFormSchema({ onSaved }: ApiTokenFormOptions): ObjectFormSchema {
  const { t } = useTranslation('settings');
  const { formatDate } = useFormatters();
  const entriesLanguage = useEntriesLanguage() ?? undefined;

  const validate = (values: ObjectFormValues): ObjectFormErrors => {
    const name = text(values.name);
    if (!name) return { name: t('apiTokens.form.nameRequired') };
    if (name.length > API_TOKEN_NAME_MAX_LENGTH) {
      return { name: t('apiTokens.form.nameTooLong', { max: API_TOKEN_NAME_MAX_LENGTH }) };
    }
    return {};
  };

  return {
    id: 'apiToken',
    title: t('apiTokens.form.title'),
    submitLabel: t('apiTokens.form.submit'),
    submittingLabel: t('apiTokens.form.submitting'),
    initialValues: { name: '', expiresInDays: DEFAULT_EXPIRY },
    fields: [
      {
        name: 'name',
        label: t('apiTokens.form.name'),
        kind: 'text',
        essential: true,
        required: true,
        autoComplete: 'off',
        lang: entriesLanguage,
        hint: t('apiTokens.form.nameHint'),
        testId: 'api-token-name-input',
      },
      {
        name: 'expiresInDays',
        label: t('apiTokens.form.expires'),
        kind: 'select',
        essential: true,
        required: true,
        options: [
          { value: '30', label: t('apiTokens.form.days30') },
          { value: '90', label: t('apiTokens.form.days90') },
          { value: '365', label: t('apiTokens.form.days365') },
          { value: NO_EXPIRY, label: t('apiTokens.form.none') },
        ],
        hint: (values) => {
          const days = expiryDays(values.expiresInDays);
          if (days === null) return t('apiTokens.form.noExpiryHint');
          return t('apiTokens.form.expiresHint', {
            date: formatDate(new Date(Date.now() + days * DAY_MS).toISOString()),
          });
        },
        testId: 'api-token-expires-select',
      },
    ],
    validate,
    submit: async (values) => {
      const name = text(values.name);
      const response = await createApiToken({
        name,
        expiresInDays: expiryDays(values.expiresInDays),
      });
      onSaved(response);
      return { id: response.token.id, href: routeUrl('settingsProfile'), label: name };
    },
  };
}
