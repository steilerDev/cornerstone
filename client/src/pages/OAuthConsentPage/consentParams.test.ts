import { describe, it, expect } from '@jest/globals';
import {
  MAX_REQUEST_ID_LENGTH,
  isNavigableRedirect,
  isSameLocalDay,
  readConsentEntry,
} from './consentParams.js';

describe('readConsentEntry', () => {
  it('returns the error even when a request is also present', () => {
    expect(readConsentEntry('?error=invalid_client&request=csq_x')).toEqual({
      kind: 'error',
      error: 'invalid_client',
    });
    expect(readConsentEntry('?error=invalid_redirect_uri')).toEqual({
      kind: 'error',
      error: 'invalid_redirect_uri',
    });
  });

  it('ignores an unknown error and falls back to the request, or to missing', () => {
    expect(readConsentEntry('?error=access_denied')).toEqual({ kind: 'missing' });
    expect(readConsentEntry('?error=nope&request=csq_x')).toEqual({ kind: 'request', id: 'csq_x' });
  });

  it('reads a usable request id', () => {
    expect(readConsentEntry('?request=csq_abc')).toEqual({ kind: 'request', id: 'csq_abc' });
  });

  it.each([
    ['empty', '?request='],
    ['absent', ''],
    ['dot', '?request=.'],
    ['dot dot', '?request=..'],
    ['too long', `?request=${'a'.repeat(MAX_REQUEST_ID_LENGTH + 1)}`],
  ])('treats a %s request as missing', (_name, search) => {
    expect(readConsentEntry(search)).toEqual({ kind: 'missing' });
  });

  it('accepts a request exactly at the length limit (128)', () => {
    const id = 'a'.repeat(128);
    expect(MAX_REQUEST_ID_LENGTH).toBe(128);
    expect(readConsentEntry(`?request=${id}`)).toEqual({ kind: 'request', id });
  });
});

describe('isNavigableRedirect', () => {
  it.each([
    'http://127.0.0.1:53682/cb?code=x',
    'https://agent.example.com/cb',
    'com.example.app:/cb',
  ])('allows %s', (url) => {
    expect(isNavigableRedirect(url)).toBe(true);
  });

  it.each([
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<b>x</b>',
    'vbscript:msgbox(1)',
    'blob:https://example.com/abc',
    'file:///x',
    'about:blank',
    'not a url',
    '',
  ])('refuses %s', (url) => {
    expect(isNavigableRedirect(url)).toBe(false);
  });
});

describe('isSameLocalDay', () => {
  const now = new Date(2026, 5, 15, 12, 0, 0);

  it('is true for another time on the same local day, including both midnight edges', () => {
    expect(isSameLocalDay(new Date(2026, 5, 15, 0, 0, 0, 0).toISOString(), now)).toBe(true);
    expect(isSameLocalDay(new Date(2026, 5, 15, 23, 59, 59, 999).toISOString(), now)).toBe(true);
  });

  it('is false for the previous and the next local day', () => {
    expect(isSameLocalDay(new Date(2026, 5, 14, 23, 59, 59, 999).toISOString(), now)).toBe(false);
    expect(isSameLocalDay(new Date(2026, 5, 16, 0, 0, 0, 0).toISOString(), now)).toBe(false);
  });

  it('is false for the same day of another month or year', () => {
    expect(isSameLocalDay(new Date(2026, 4, 15, 12).toISOString(), now)).toBe(false);
    expect(isSameLocalDay(new Date(2025, 5, 15, 12).toISOString(), now)).toBe(false);
  });

  it('is false for an unparsable date', () => {
    expect(isSameLocalDay('not a date', now)).toBe(false);
  });
});
