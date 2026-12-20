/**
 * `formatCurrency` and `formatDate` moved to `@cornerstone/shared` (#2426) so the server report
 * builders format exactly like the browser. The client keeps exporting them from `formatters.ts`;
 * this pins that re-export and the literal output the report PDFs rely on, in both locales.
 */
import { describe, it, expect } from '@jest/globals';
import { formatCurrency as sharedCurrency, formatDate as sharedDate } from '@cornerstone/shared';
import { createReportFormatters } from '@cornerstone/shared/reportPdf';
import { formatCurrency, formatDate } from './formatters.js';

describe('client formatters re-export the shared implementation', () => {
  it('are the same functions', () => {
    expect(formatCurrency).toBe(sharedCurrency);
    expect(formatDate).toBe(sharedDate);
  });

  it('give the report formatters the same output as the client formatters in en and de', () => {
    const en = createReportFormatters('en', 'EUR');
    const de = createReportFormatters('de', 'EUR');

    expect(en.formatCurrency(1234.56)).toBe(formatCurrency(1234.56, 'en-US', 'EUR'));
    expect(de.formatCurrency(1234.56)).toBe(formatCurrency(1234.56, 'de-DE', 'EUR'));
    expect(en.formatDate('2026-12-20')).toBe(formatDate('2026-12-20', 'en-US'));
    expect(de.formatDate('2026-12-20', '—', 'long')).toBe(
      formatDate('2026-12-20', 'de-DE', '—', 'long'),
    );
    expect(de.formatDate('2026-12-20', '—', 'long')).toBe('20. Dezember 2026');
  });
});
