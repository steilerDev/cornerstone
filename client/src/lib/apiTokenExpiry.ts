import { API_TOKEN_EXPIRY_DAYS } from '@cornerstone/shared';
import type { ApiTokenExpiryDays } from '@cornerstone/shared';

/** Value of the "No expiry" choice in the New API token form. */
export const NO_EXPIRY = 'none';

export type ApiTokenExpiryChoice = `${ApiTokenExpiryDays}` | typeof NO_EXPIRY;

/** The form's Expires choices, in order: every API option, then No expiry (#2394). */
export const API_TOKEN_EXPIRY_CHOICES: readonly ApiTokenExpiryChoice[] = [
  ...API_TOKEN_EXPIRY_DAYS.map((days): ApiTokenExpiryChoice => `${days}`),
  NO_EXPIRY,
];

/** The form's default choice. */
export const DEFAULT_EXPIRY_CHOICE: ApiTokenExpiryChoice = '90';

/**
 * Days for a form value; `null` for No expiry; `undefined` for anything that is not a choice, so
 * an unknown value is never turned into a default.
 */
export function parseExpiryChoice(value: unknown): ApiTokenExpiryDays | null | undefined {
  if (value === NO_EXPIRY) return null;
  return API_TOKEN_EXPIRY_DAYS.find((days) => `${days}` === value);
}
