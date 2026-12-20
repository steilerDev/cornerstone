/**
 * Injection seams for the report builders: the translator and the formatters come from outside
 * (the client's i18next instance and formatter hook, or the server's translator), so this
 * package imports no i18n library.
 */
import { LOCALE_TAGS, formatCurrency, formatDate } from '../lib/formatting.js';
import type { AppLocale } from '../lib/formatting.js';

/**
 * Report-language translator. Structurally compatible with i18next's `t` as the builders call it:
 * a key, optionally with interpolation values and an `ns` option.
 */
export interface ReportT {
  (key: string): string;
  (key: string, options: Record<string, unknown>): string;
}

/** The formatter subset the report builders use. */
export interface ReportFormatters {
  formatCurrency: (amount: number) => string;
  formatDate: (
    dateStr: string | null | undefined,
    fallback?: string,
    monthStyle?: 'short' | 'long',
  ) => string;
}

/** Report formatters for a locale and currency (the closures the client builds per render). */
export function createReportFormatters(locale: AppLocale, currency: string): ReportFormatters {
  const tag = LOCALE_TAGS[locale];
  return {
    formatCurrency: (amount) => formatCurrency(amount, tag, currency),
    formatDate: (dateStr, fallback, monthStyle) => formatDate(dateStr, tag, fallback, monthStyle),
  };
}
