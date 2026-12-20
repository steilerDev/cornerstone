import { OAUTH_CONSENT_ERRORS } from '@cornerstone/shared';
import type { OAuthConsentError } from '@cornerstone/shared';

export const MAX_REQUEST_ID_LENGTH = 128;

export type ConsentEntry =
  | { readonly kind: 'error'; readonly error: OAuthConsentError }
  | { readonly kind: 'request'; readonly id: string }
  | { readonly kind: 'missing' };

function usableRequestId(value: string | null): value is string {
  return (
    value !== null &&
    value.length > 0 &&
    value.length <= MAX_REQUEST_ID_LENGTH &&
    value !== '.' &&
    value !== '..'
  );
}

/** `error` (a known OAUTH_CONSENT_ERRORS value) wins; else a usable `request`; else missing. */
export function readConsentEntry(search: string): ConsentEntry {
  const params = new URLSearchParams(search);
  const error = params.get('error');
  if (error !== null && (OAUTH_CONSENT_ERRORS as readonly string[]).includes(error)) {
    return { kind: 'error', error: error as OAuthConsentError };
  }
  const request = params.get('request');
  return usableRequestId(request) ? { kind: 'request', id: request } : { kind: 'missing' };
}

const BLOCKED_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'blob:', 'file:', 'about:']);

/** False for unparsable URLs and the schemes javascript:, data:, vbscript:, blob:, file:, about:. */
export function isNavigableRedirect(url: string): boolean {
  try {
    return !BLOCKED_SCHEMES.has(new URL(url).protocol.toLowerCase());
  } catch {
    return false;
  }
}

/** True when `iso` falls on the same local calendar day as `now`. */
export function isSameLocalDay(iso: string, now: Date): boolean {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}
