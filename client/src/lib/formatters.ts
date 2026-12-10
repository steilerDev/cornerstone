/**
 * Shared formatting utilities for the Cornerstone frontend.
 *
 * All pages use these helpers to ensure consistent presentation
 * of currency, percentages, and dates throughout the application.
 */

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
 * Returns the currency symbol for a given ISO 4217 currency code and locale
 * (e.g. 'EUR' + 'en-US' → '€'). Falls back to the currency code itself if
 * Intl cannot resolve a symbol.
 *
 * @param currency - ISO 4217 currency code (default: 'EUR').
 * @param locale - The locale for symbol resolution (default: 'en-US').
 * @returns The currency symbol string.
 */
export function getCurrencySymbol(currency = 'EUR', locale = 'en-US'): string {
  const parts = new Intl.NumberFormat(locale, { style: 'currency', currency }).formatToParts(0);
  return parts.find((p) => p.type === 'currency')?.value ?? currency;
}

/**
 * Format a number as a percentage string using `Intl.NumberFormat`.
 *
 * Uses `Intl.NumberFormat` so the output respects locale conventions for
 * decimal separators (e.g. comma in de-DE). No space before the `%` sign.
 *
 * @param rate - The raw percentage value (e.g. 3.5 → "3.50%").
 * @param locale - The locale for number formatting (default: 'en-US').
 * @param digits - The number of fraction digits to display (default: 2).
 * @returns A formatted percentage string.
 */
export function formatPercent(rate: number, locale = 'en-US', digits = 2): string {
  return `${new Intl.NumberFormat(locale, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(rate)}%`;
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

/**
 * Format a date as day + short month ("Sep 29" en-US, "29. Sept." de-DE); the year is added
 * when it differs from the year of `today`.
 */
export function formatDayMonth(
  dateStr: string | null | undefined,
  locale = 'en-US',
  fallback = '—',
  today: Date = new Date(),
): string {
  if (!dateStr) return fallback;
  const [year, month, day] = dateStr.slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return fallback;
  return new Date(year, month - 1, day).toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    ...(year !== today.getFullYear() ? { year: 'numeric' } : {}),
  });
}

/**
 * Format a `YYYY-MM-DD` date with the long weekday and month ("Tuesday, October 6, 2026").
 * Timezone-safe: the parts build a local Date.
 */
export function formatLongDate(
  dateStr: string | null | undefined,
  locale = 'en-US',
  fallback = '—',
): string {
  if (!dateStr) return fallback;
  const [year, month, day] = dateStr.slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return fallback;
  return new Date(year, month - 1, day).toLocaleDateString(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/**
 * Format a currency amount with an explicit sign for non-zero values (a minus before a negative
 * amount, a plus before a positive one). Same fraction rules as `formatCurrency`.
 */
export function formatSignedCurrency(amount: number, locale = 'en-US', currency = 'EUR'): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay: 'exceptZero',
  }).format(amount);
}

/**
 * Format an ISO timestamp as a localized time string (HH:MM).
 *
 * @param timestamp - An ISO timestamp string or null/undefined.
 * @param locale - The locale for formatting (default: 'en-US').
 * @param fallback - Value returned when timestamp is null/undefined. Defaults to '—'.
 * @returns A localized time string, e.g. "2:45 PM" (en-US) or "14:45" (de-DE), or the fallback value.
 */
export function formatTime(
  timestamp: string | null | undefined,
  locale = 'en-US',
  fallback = '—',
): string {
  if (!timestamp) return fallback;
  try {
    const date = new Date(timestamp);
    return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date);
  } catch {
    return fallback;
  }
}

/**
 * Format a wall-clock `HH:mm` value (no date, no timezone) in the given locale.
 *
 * @param hhmm - A 24-hour `HH:mm` string.
 * @param locale - The locale for formatting (default: 'en-US').
 * @param fallback - Returned when `hhmm` is not a valid time. Defaults to '—'.
 */
export function formatClockTime(hhmm: string, locale = 'en-US', fallback = '—'): string {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!match) return fallback;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 23 || m > 59) return fallback;
  try {
    return new Intl.DateTimeFormat(locale, {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(2000, 0, 1, h, m)));
  } catch {
    return fallback;
  }
}

/**
 * Format an ISO timestamp as a localized date and time string.
 *
 * @param timestamp - An ISO timestamp string or null/undefined.
 * @param locale - The locale for formatting (default: 'en-US').
 * @param fallback - Value returned when timestamp is null/undefined. Defaults to '—'.
 * @returns A localized date and time string, e.g. "Feb 27, 2026, 2:45 PM" (en-US) or "27. Feb. 2026, 14:45" (de-DE), or the fallback value.
 */
export function formatDateTime(
  timestamp: string | null | undefined,
  locale = 'en-US',
  fallback = '—',
): string {
  if (!timestamp) return fallback;
  try {
    const date = new Date(timestamp);
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(date);
  } catch {
    return fallback;
  }
}

/**
 * Computes the actual/effective duration in calendar days from start and end date strings.
 * For items in-progress with only a start date, computes elapsed days from start to today.
 * Returns null if the start date is not available.
 *
 * @param startDate - ISO date string for the start date, or null.
 * @param endDate - ISO date string for the end date, or null (uses today if omitted).
 * @param today - The current date reference used when endDate is null.
 * @returns Duration in whole calendar days, or null if startDate is not available.
 */
export function computeActualDuration(
  startDate: string | null,
  endDate: string | null,
  today: Date,
): number | null {
  if (!startDate) return null;
  const startMs = new Date(startDate).getTime();
  const endMs = endDate ? new Date(endDate).getTime() : today.getTime();
  const diffDays = Math.round((endMs - startMs) / (1000 * 60 * 60 * 24));
  return diffDays >= 0 ? diffDays : null;
}

/**
 * Computes work duration in hours from two HH:mm time strings.
 * Returns hours rounded to 2 decimal places, or null if either input is
 * null/undefined, invalid, or if end ≤ start.
 */
export function computeWorkDuration(
  start: string | null | undefined,
  end: string | null | undefined,
): number | null {
  if (!start || !end) return null;
  const HH_MM = /^\d{2}:\d{2}$/;
  if (!HH_MM.test(start) || !HH_MM.test(end)) return null;
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  if (sh === undefined || sm === undefined || eh === undefined || em === undefined) return null;
  const startMinutes = sh * 60 + sm;
  const endMinutes = eh * 60 + em;
  const diffMinutes = endMinutes - startMinutes;
  if (diffMinutes <= 0) return null;
  return Math.round((diffMinutes / 60) * 100) / 100;
}

/**
 * Format a Date as a short localized weekday label (e.g. "Mon", "Mo").
 *
 * @param date - The date to format.
 * @param locale - The locale for formatting (default: 'en-US').
 * @returns A short weekday string.
 */
export function formatWeekdayShort(date: Date, locale = 'en-US'): string {
  return date.toLocaleDateString(locale, { weekday: 'short' });
}

/**
 * Format a Date as a short weekday + short month + day label, with no year
 * (e.g. "Mon, Feb 24"). Used for compact technical/chart-axis labels.
 *
 * @param date - The date to format.
 * @param locale - The locale for formatting (default: 'en-US').
 * @returns A formatted string.
 */
export function formatWeekdayMonthDay(date: Date, locale = 'en-US'): string {
  return date.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' });
}

/**
 * Format a date range as one phrase: "October 4 – 10, 2026" (en-US),
 * "4.–10. Oktober 2026" (de-DE). Dates are UTC midnight.
 */
export function formatDayRange(start: Date, end: Date, locale = 'en-US'): string {
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).formatRange(start, end);
}

/**
 * Format a byte count as a human-readable, locale-aware file size string
 * (e.g. "1.5 MB", "1,5 MB" in de-DE). Unit suffixes (B/KB/MB) are not
 * translated — they are standard abbreviations in both supported locales.
 *
 * @param bytes - The size in bytes.
 * @param locale - The locale for number formatting (default: 'en-US').
 * @returns A formatted file size string.
 */
export function formatFileSize(bytes: number, locale = 'en-US'): string {
  const oneDecimal = (value: number) =>
    new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
      value,
    );
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${oneDecimal(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${oneDecimal(bytes / (1024 * 1024))} MB`;
  return `${oneDecimal(bytes / (1024 * 1024 * 1024))} GB`;
}

/**
 * Format a byte count using the decimal (SI) convention: 1 kB = 1000 B, 1 MB = 1,000,000 B.
 * Used for the user-set maximum file size and every size shown next to it (#2161), so the limit
 * and the displayed part sizes never mix decimal and binary units. `formatFileSize` is unchanged.
 *
 * @param bytes - The size in bytes.
 * @param locale - The locale for number formatting (default: 'en-US').
 * @returns A formatted file size string (e.g. "9.5 MB").
 */
export function formatFileSizeDecimal(bytes: number, locale = 'en-US'): string {
  const oneDecimal = (value: number) =>
    new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
      value,
    );
  if (bytes < 1000) return `${bytes} B`;
  // Choose the unit after rounding so 999,999 B renders as "1.0 MB", not "1,000.0 kB".
  const kb = Math.round((bytes / 1000) * 10) / 10;
  if (kb < 1000) return `${oneDecimal(kb)} kB`;
  return `${oneDecimal(bytes / 1_000_000)} MB`;
}

/**
 * Format a duration in hours as a locale-aware string with 2 decimal places
 * (e.g. "7.50 h" in en-US, "7,50 h" in de-DE).
 *
 * @param hours - The duration in hours.
 * @param locale - The locale for number formatting (default: 'en-US').
 * @returns A formatted duration string.
 */
export function formatHours(hours: number, locale = 'en-US'): string {
  return `${new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(hours)} h`;
}

/**
 * Format a quantity (cost line quantity, e.g. 12 or 2.5) with up to three decimals and no
 * trailing zeros, grouped by the locale.
 */
export function formatQuantity(quantity: number, locale = 'en-US'): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(quantity);
}

/**
 * Format a Date as a localized date + time string including the time zone
 * abbreviation (e.g. "Feb 24, 2026, 2:45 PM GMT+1"). Used where the output
 * is burned into a static artifact (e.g. a signature image) and must be
 * unambiguous about time zone.
 *
 * @param date - The date/time to format.
 * @param locale - The locale for formatting (default: 'en-US').
 * @returns A formatted date-time-with-zone string.
 */
export function formatDateTimeWithZone(date: Date, locale = 'en-US'): string {
  return date.toLocaleString(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}

/**
 * Formatters interface for PDF builders (subset of full formatters).
 * Contains only formatCurrency and formatDate methods.
 */
export interface Formatters {
  formatCurrency: (amount: number) => string;
  formatDate: (
    dateStr: string | null | undefined,
    fallback?: string,
    monthStyle?: 'short' | 'long',
  ) => string;
}

/**
 * Full set of formatter closures returned by createFormatters()/useFormatters(): the
 * PDF-builder subset (Formatters) plus the remaining ten app-wide formatters. Declaring this
 * explicitly (rather than letting createFormatters()'s return type be inferred) makes the
 * "Formatters is a subset of AppFormatters" relationship a compile-time contract instead of a
 * structural coincidence that could silently drift.
 */
export interface AppFormatters extends Formatters {
  getCurrencySymbol: () => string;
  formatTime: (timestamp: string | null | undefined, fallback?: string) => string;
  formatClockTime: (hhmm: string, fallback?: string) => string;
  formatDateTime: (timestamp: string | null | undefined, fallback?: string) => string;
  formatPercent: (rate: number, digits?: number) => string;
  formatWeekdayShort: (date: Date) => string;
  formatWeekdayMonthDay: (date: Date) => string;
  formatFileSize: (bytes: number) => string;
  formatHours: (hours: number) => string;
  formatQuantity: (quantity: number) => string;
  formatDateTimeWithZone: (date: Date) => string;
  formatDayMonth: (dateStr: string | null | undefined, fallback?: string) => string;
  /** Range of two `YYYY-MM-DD` dates: "October 12 – 18, 2026". */
  formatDayRange: (start: string, end: string) => string;
  /** Long weekday + full date: "Tuesday, October 6, 2026". */
  formatLongDate: (dateStr: string | null | undefined, fallback?: string) => string;
  /** Currency with an explicit sign for non-zero amounts. */
  formatSignedCurrency: (amount: number) => string;
}

import type { ResolvedLocale } from '../contexts/LocaleContext.js';

/**
 * Maps a ResolvedLocale ('en'/'de') to its BCP 47 locale tag for Intl formatting.
 * Single source of truth for this mapping — extend the map for a new locale rather than
 * scattering an inline ternary at each call site.
 */
const BCP47_LOCALE_MAP: Record<ResolvedLocale, string> = { en: 'en-US', de: 'de-DE' };

export function toBcp47Locale(locale: ResolvedLocale): string {
  return BCP47_LOCALE_MAP[locale];
}

/**
 * Create locale-aware formatting functions for a given locale and currency.
 *
 * Returns all 11 formatter closures bound to the specified locale string and currency.
 * Used by both useFormatters() hook and PDF generation with fixed locales.
 *
 * @param locale - The locale string (e.g., 'en-US', 'de-DE').
 * @param currency - The currency code (e.g., 'EUR').
 * @returns An object containing all 11 formatter functions.
 */
export function createFormatters(locale: string, currency: string): AppFormatters {
  return {
    /**
     * Format a number as a currency string using the bound locale and currency.
     */
    formatCurrency: (amount: number) => formatCurrency(amount, locale, currency),

    /**
     * Get the currency symbol for the bound currency and locale.
     */
    getCurrencySymbol: () => getCurrencySymbol(currency, locale),

    /**
     * Format a date string using the bound locale.
     */
    formatDate: (
      dateStr: string | null | undefined,
      fallback?: string,
      monthStyle?: 'short' | 'long',
    ) => formatDate(dateStr, locale, fallback, monthStyle),

    /**
     * Format a date as day + short month (year only when not the current year).
     */
    formatDayMonth: (dateStr: string | null | undefined, fallback?: string) =>
      formatDayMonth(dateStr, locale, fallback),

    formatDayRange: (start: string, end: string) =>
      formatDayRange(new Date(`${start}T00:00:00Z`), new Date(`${end}T00:00:00Z`), locale),

    formatLongDate: (dateStr: string | null | undefined, fallback?: string) =>
      formatLongDate(dateStr, locale, fallback),

    formatSignedCurrency: (amount: number) => formatSignedCurrency(amount, locale, currency),

    /**
     * Format a time string using the bound locale.
     */
    formatTime: (timestamp: string | null | undefined, fallback?: string) =>
      formatTime(timestamp, locale, fallback),

    /**
     * Format an `HH:mm` wall-clock value using the bound locale.
     */
    formatClockTime: (hhmm: string, fallback?: string) => formatClockTime(hhmm, locale, fallback),

    /**
     * Format a datetime string using the bound locale.
     */
    formatDateTime: (timestamp: string | null | undefined, fallback?: string) =>
      formatDateTime(timestamp, locale, fallback),

    /**
     * Format a percentage number using the bound locale.
     */
    formatPercent: (rate: number, digits?: number) => formatPercent(rate, locale, digits),

    /**
     * Format a Date as a short localized weekday label using the bound locale.
     */
    formatWeekdayShort: (date: Date) => formatWeekdayShort(date, locale),

    /**
     * Format a Date as a short weekday + short month + day label using the bound locale.
     */
    formatWeekdayMonthDay: (date: Date) => formatWeekdayMonthDay(date, locale),

    /**
     * Format a byte count as a human-readable file size string using the bound locale.
     */
    formatFileSize: (bytes: number) => formatFileSize(bytes, locale),

    /**
     * Format a duration in hours as a locale-aware string using the bound locale.
     */
    formatHours: (hours: number) => formatHours(hours, locale),

    /**
     * Format a quantity with up to three decimals using the bound locale.
     */
    formatQuantity: (quantity: number) => formatQuantity(quantity, locale),

    /**
     * Format a Date as a localized date + time string including time zone using the bound locale.
     */
    formatDateTimeWithZone: (date: Date) => formatDateTimeWithZone(date, locale),
  };
}

import { useLocale } from '../contexts/LocaleContext.js';

/**
 * Hook that provides locale-aware formatting functions.
 * Uses the user's current locale and currency preferences.
 *
 * Usage:
 * ```tsx
 * const { formatCurrency, formatDate, formatTime, formatDateTime, formatPercent, formatFileSize, formatHours } = useFormatters();
 * // Use these functions — they automatically apply the user's locale and currency
 * ```
 */
export function useFormatters() {
  const { resolvedLocale, currency } = useLocale();

  return createFormatters(toBcp47Locale(resolvedLocale), currency);
}
