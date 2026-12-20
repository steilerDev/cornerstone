/**
 * Locale-aware currency and date formatting shared by the client and the server report builders.
 * `formatCurrency` and `formatDate` are the single implementation behind
 * `client/src/lib/formatters.ts`.
 */

/** BCP 47 tag per supported app locale. */
export const LOCALE_TAGS = { en: 'en-US', de: 'de-DE' } as const;
export type AppLocale = keyof typeof LOCALE_TAGS;
export const APP_LOCALES = ['en', 'de'] as const satisfies readonly AppLocale[];

/**
 * Format a number as a currency string.
 *
 * Uses `Intl.NumberFormat` so the output respects locale conventions for
 * thousands separators and decimal points while always showing 2 fraction
 * digits and the currency symbol.
 *
 * Negative values are rendered correctly (e.g. −€1,234.56).
 *
 * @param amount - The numeric amount to format (may be negative).
 * @param locale - The locale for number formatting (default: 'en-US').
 * @param currency - The currency code (default: 'EUR').
 * @returns A locale-formatted currency string, e.g. "€1,234.56".
 */
export function formatCurrency(amount: number, locale = 'en-US', currency = 'EUR'): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

/**
 * Format an ISO date string (YYYY-MM-DD or ISO timestamp) as a human-readable
 * localized date.
 *
 * Parses the date components directly from the string to avoid UTC midnight
 * timezone shift issues that can occur when passing an ISO string to
 * `new Date()` directly.
 *
 * @param dateStr - An ISO date string or null/undefined.
 * @param locale - The locale for formatting (default: 'en-US').
 * @param fallback - Value returned when dateStr is null/undefined/invalid. Defaults to '—'.
 * @param monthStyle - The month format style: 'short' (e.g. "Feb") or 'long' (e.g. "February"). Defaults to 'short'.
 * @returns A localized date string, e.g. "Feb 27, 2026", or the fallback value.
 */
export function formatDate(
  dateStr: string | null | undefined,
  locale = 'en-US',
  fallback = '—',
  monthStyle: 'short' | 'long' = 'short',
): string {
  if (!dateStr) return fallback;
  const [year, month, day] = dateStr.slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return fallback;
  return new Date(year, month - 1, day).toLocaleDateString(locale, {
    year: 'numeric',
    month: monthStyle,
    day: 'numeric',
  });
}
