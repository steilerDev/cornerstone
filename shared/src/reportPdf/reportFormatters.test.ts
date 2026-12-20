/**
 * Unit tests for shared/src/reportPdf/reportFormatters.ts (#2426). The expected strings are
 * literals (not recomputed with Intl) so a change of the locale tags or the format options fails.
 */
import { describe, it, expect } from '@jest/globals';
import { createReportFormatters } from './reportFormatters.js';

const NBSP = '\u00a0';

describe('createReportFormatters', () => {
  it('formats currency the en-US way for the en locale', () => {
    const f = createReportFormatters('en', 'EUR');

    expect(f.formatCurrency(1234.56)).toBe('€1,234.56');
    expect(f.formatCurrency(0)).toBe('€0.00');
    expect(f.formatCurrency(-1234.56)).toBe('-€1,234.56');
  });

  it('formats currency the de-DE way for the de locale', () => {
    const f = createReportFormatters('de', 'EUR');

    expect(f.formatCurrency(1234.56)).toBe(`1.234,56${NBSP}€`);
    expect(f.formatCurrency(-1234.56)).toBe(`-1.234,56${NBSP}€`);
  });

  it('uses the currency it was created with', () => {
    expect(createReportFormatters('en', 'USD').formatCurrency(1234.56)).toBe('$1,234.56');
    expect(createReportFormatters('de', 'USD').formatCurrency(1234.56)).toBe(`1.234,56${NBSP}$`);
  });

  it('formats dates in the short month style by default', () => {
    expect(createReportFormatters('en', 'EUR').formatDate('2026-12-20')).toBe('Dec 20, 2026');
    expect(createReportFormatters('de', 'EUR').formatDate('2026-12-20')).toBe('20. Dez. 2026');
  });

  it('formats dates in the long month style when asked', () => {
    expect(createReportFormatters('en', 'EUR').formatDate('2026-12-20', undefined, 'long')).toBe(
      'December 20, 2026',
    );
    expect(createReportFormatters('de', 'EUR').formatDate('2026-12-20', undefined, 'long')).toBe(
      '20. Dezember 2026',
    );
  });

  it('reads the date from an ISO timestamp without a timezone shift', () => {
    expect(createReportFormatters('en', 'EUR').formatDate('2026-12-20T23:59:59.000Z')).toBe(
      'Dec 20, 2026',
    );
  });

  it('returns an en dash for a missing or invalid date and the given fallback when there is one', () => {
    const f = createReportFormatters('en', 'EUR');

    expect(f.formatDate(null)).toBe('—');
    expect(f.formatDate(undefined)).toBe('—');
    expect(f.formatDate('not-a-date')).toBe('—');
    expect(f.formatDate(null, 'n/a')).toBe('n/a');
  });
});
