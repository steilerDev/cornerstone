/**
 * Unit tests for shared/src/lib/formatting.ts (#2426). `formatCurrency` and `formatDate` moved
 * verbatim from `client/src/lib/formatters.ts`; the literals below are the strings the client
 * produced before the move, for both locales.
 */
import { describe, it, expect } from '@jest/globals';
import { APP_LOCALES, LOCALE_TAGS, formatCurrency, formatDate } from './formatting.js';

const NBSP = '\u00a0';

describe('LOCALE_TAGS / APP_LOCALES', () => {
  it('maps the two app locales to their BCP 47 tags', () => {
    expect(LOCALE_TAGS).toEqual({ en: 'en-US', de: 'de-DE' });
  });

  it('lists exactly the keys of LOCALE_TAGS', () => {
    expect([...APP_LOCALES]).toEqual(['en', 'de']);
    expect(Object.keys(LOCALE_TAGS)).toEqual([...APP_LOCALES]);
  });
});

describe('formatCurrency', () => {
  it('formats 1234.56 in en-US and de-DE', () => {
    expect(formatCurrency(1234.56, 'en-US', 'EUR')).toBe('€1,234.56');
    expect(formatCurrency(1234.56, 'de-DE', 'EUR')).toBe(`1.234,56${NBSP}€`);
  });

  it('defaults to en-US and EUR', () => {
    expect(formatCurrency(1234.56)).toBe('€1,234.56');
  });

  it('always shows two fraction digits', () => {
    expect(formatCurrency(5, 'en-US', 'EUR')).toBe('€5.00');
    expect(formatCurrency(0.005, 'en-US', 'EUR')).toBe('€0.01');
    expect(formatCurrency(1000000, 'de-DE', 'EUR')).toBe(`1.000.000,00${NBSP}€`);
  });

  it('renders negative amounts and other currencies', () => {
    expect(formatCurrency(-1234.56, 'en-US', 'EUR')).toBe('-€1,234.56');
    expect(formatCurrency(-1234.56, 'de-DE', 'EUR')).toBe(`-1.234,56${NBSP}€`);
    expect(formatCurrency(12.5, 'en-US', 'USD')).toBe('$12.50');
    expect(formatCurrency(12.5, 'en-US', 'CHF')).toBe('CHF 12.50'.replace(' ', NBSP));
  });
});

describe('formatDate', () => {
  it('formats 2026-12-20 in en-US and de-DE with the short month', () => {
    expect(formatDate('2026-12-20', 'en-US')).toBe('Dec 20, 2026');
    expect(formatDate('2026-12-20', 'de-DE')).toBe('20. Dez. 2026');
  });

  it('defaults to en-US and the short month', () => {
    expect(formatDate('2026-03-15')).toBe('Mar 15, 2026');
  });

  it('supports the long month style', () => {
    expect(formatDate('2026-12-20', 'en-US', '—', 'long')).toBe('December 20, 2026');
    expect(formatDate('2026-12-20', 'de-DE', '—', 'long')).toBe('20. Dezember 2026');
  });

  it('uses the date part of an ISO timestamp and does not shift across timezones', () => {
    expect(formatDate('2026-01-01T00:00:00.000Z', 'en-US')).toBe('Jan 1, 2026');
    expect(formatDate('2026-12-31T23:59:59.000Z', 'en-US')).toBe('Dec 31, 2026');
  });

  it('returns the fallback (default an en dash) for null, undefined, empty or invalid input', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDate(undefined)).toBe('—');
    expect(formatDate('')).toBe('—');
    expect(formatDate('garbage')).toBe('—');
    expect(formatDate('2026-00-10')).toBe('—');
    expect(formatDate(null, 'en-US', 'n/a')).toBe('n/a');
  });
});
