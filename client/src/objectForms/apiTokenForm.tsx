import { useTranslation } from 'react-i18next';
import { API_TOKEN_NAME_MAX_LENGTH, routeUrl } from '@cornerstone/shared';
import type { CreateApiTokenResponse } from '@cornerstone/shared';
import type {
  ObjectFormErrors,
  ObjectFormSchema,
  ObjectFormValues,
} from '../components/ObjectForm/types.js';
import { useEntriesLanguage } from '../contexts/HouseNameContext.js';
import { createApiToken } from '../lib/apiTokensApi.js';
import { useFormatters } from '../lib/formatters.js';
import {
  API_TOKEN_EXPIRY_CHOICES,
  DEFAULT_EXPIRY_CHOICE,
  parseExpiryChoice,
} from '../lib/apiTokenExpiry.js';
import { I18N_UNION_KEYS } from '../i18n/unionKeys.js';

const DAY_MS = 86_400_000;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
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
  const { t: tCommon } = useTranslation('common');
  const { formatDate } = useFormatters();
  const entriesLanguage = useEntriesLanguage() ?? undefined;

  const validate = (values: ObjectFormValues): ObjectFormErrors => {
    const name = text(values.name);
    if (!name) return { name: t('apiTokens.form.nameRequired') };
    if (name.length > API_TOKEN_NAME_MAX_LENGTH) {
      return { name: t('apiTokens.form.nameTooLong', { max: API_TOKEN_NAME_MAX_LENGTH }) };
    }
    if (parseExpiryChoice(values.expiresInDays) === undefined) {
      return { expiresInDays: t('apiTokens.form.expiresRequired') };
    }
    return {};
  };

  return {
    id: 'apiToken',
    title: t('apiTokens.form.title'),
    submitLabel: t('apiTokens.form.submit'),
    submittingLabel: t('apiTokens.form.submitting'),
    initialValues: { name: '', expiresInDays: DEFAULT_EXPIRY_CHOICE },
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
        options: API_TOKEN_EXPIRY_CHOICES.map((choice) => ({
          value: choice,
          label: tCommon(I18N_UNION_KEYS.apiTokenExpiry.key(choice)),
        })),
        hint: (values) => {
          const days = parseExpiryChoice(values.expiresInDays);
          if (days === undefined) return undefined;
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
      const expiresInDays = parseExpiryChoice(values.expiresInDays);
      // validate() already rejects an unknown choice; never fall back to a default here.
      if (expiresInDays === undefined) throw new Error('Unknown expiry choice');
      const response = await createApiToken({ name, expiresInDays });
      onSaved(response);
      return { id: response.token.id, href: routeUrl('settingsProfile'), label: name };
    },
  };
}
