/**
 * Report locales (#2426): the server-side i18next instance behind `getReportT`. It must be a
 * private instance (never the global one), carry en + de, resolve `common` keys through
 * `{ ns: 'common' }`, fall back to en, and find its files in dist or in the client sources.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import i18next from 'i18next';
import type * as NodeFs from 'node:fs';
import type * as ReportLocalesModule from './reportLocales.js';

const realFs = createRequire(import.meta.url)('node:fs') as typeof NodeFs;

const CLIENT_I18N = fileURLToPath(new URL('../../../../client/src/i18n/', import.meta.url));
const DIST_I18N = fileURLToPath(new URL('../../i18n/', import.meta.url));

function loadJson(lng: string, ns: string): Record<string, unknown> {
  return JSON.parse(readFileSync(`${CLIENT_I18N}${lng}/${ns}.json`, 'utf8')) as Record<
    string,
    unknown
  >;
}
function lookup(obj: Record<string, unknown>, path: string): string {
  return path
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], obj) as string;
}

describe('getReportT', () => {
  let mod: typeof ReportLocalesModule;

  beforeEach(async () => {
    mod = await import('./reportLocales.js');
    mod._resetReportLocales();
  });

  afterEach(() => {
    mod._resetReportLocales();
    jest.restoreAllMocks();
  });

  it('returns the English and the German table header from budget.json', () => {
    const budgetEn = loadJson('en', 'budget');
    const budgetDe = loadJson('de', 'budget');
    const key = 'sourceReports.table.vendor';
    const en = mod.getReportT('en')(key);
    const de = mod.getReportT('de')(key);

    expect(en).toBe(lookup(budgetEn, key));
    expect(de).toBe(lookup(budgetDe, key));
    expect(en).not.toBe(de);
  });

  it('resolves plural counts of attachmentsNote in both languages', () => {
    const t = mod.getReportT('en');
    const key = 'sourceReports.table.attachmentsNote';

    expect(t(key, { count: 1, types: 'invoice' })).toBe('1 attachment: invoice');
    expect(t(key, { count: 2, types: 'invoice, quote' })).toBe('2 attachments: invoice, quote');
    expect(mod.getReportT('de')(key, { count: 2, types: 'x' })).toContain('2');
  });

  it('resolves common-namespace keys through { ns: "common" }', () => {
    const common = loadJson('de', 'common');
    const t = mod.getReportT('de');

    expect(t('statusVocabulary.invoice.paid', { ns: 'common' })).toBe(
      lookup(common, 'statusVocabulary.invoice.paid'),
    );
  });

  it('does not interpolation-escape values', () => {
    const t = mod.getReportT('en');

    expect(t('sourceReports.table.attachmentsNote', { count: 2, types: 'A & B' })).toContain(
      'A & B',
    );
  });

  it('never touches the global i18next instance', () => {
    mod.getReportT('en');

    expect(i18next.isInitialized).toBeFalsy();
  });

  it('returns a stable instance across calls and a fresh one after reset', () => {
    const a = mod.getReportT('en');
    const b = mod.getReportT('en');
    expect(a('sourceReports.table.vendor')).toBe(b('sourceReports.table.vendor'));
    mod._resetReportLocales();
    expect(mod.getReportT('en')('sourceReports.table.vendor')).toBe(
      a('sourceReports.table.vendor'),
    );
  });
});

describe('getReportT without locale files', () => {
  afterEach(() => {
    jest.resetModules();
    jest.restoreAllMocks();
  });

  it('throws a clear error when neither the dist nor the client locale directory exists', async () => {
    jest.resetModules();
    jest.unstable_mockModule('node:fs', async () => {
      return { ...realFs, default: realFs, existsSync: () => false };
    });
    const mod = await import('./reportLocales.js');

    expect(() => mod.getReportT('en')).toThrow('Report locales not found (run the server build)');
    jest.unstable_unmockModule('node:fs');
  });

  it('reads from the dist directory when it exists and falls back to English for a missing German key', async () => {
    jest.resetModules();
    const reads: string[] = [];
    jest.unstable_mockModule('node:fs', async () => {
      const fake = {
        ...realFs,
        existsSync: (p: string) => String(p).startsWith(DIST_I18N) || realFs.existsSync(p),
        readFileSync: (p: string, enc: BufferEncoding) => {
          reads.push(String(p));
          // German budget strings are emptied: every German lookup must fall back to English.
          if (String(p).endsWith('de/budget.json')) return '{}';
          return realFs.readFileSync(String(p).replace(DIST_I18N, CLIENT_I18N), enc);
        },
      };
      return { ...fake, default: fake };
    });
    const mod = await import('./reportLocales.js');

    const vendorEn = mod.getReportT('en')('sourceReports.table.vendor');

    expect(reads.length).toBe(4);
    expect(reads.every((p) => p.startsWith(DIST_I18N))).toBe(true);
    expect(mod.getReportT('de')('sourceReports.table.vendor')).toBe(vendorEn);
    jest.unstable_unmockModule('node:fs');
  });
});
