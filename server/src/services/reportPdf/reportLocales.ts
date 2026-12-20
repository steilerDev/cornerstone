/**
 * Report-language translator for the server-side bank report (#2426).
 *
 * The strings are the client's own `budget` and `common` locale files (no duplicate copies): the
 * server build copies them to `dist/i18n/{lng}/{ns}.json`, and under Jest (source tree) they are
 * read from `client/src/i18n`. The i18next instance is local to this module (never the global
 * singleton) and mirrors the text-affecting options of `client/src/i18n/index.ts`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import i18next from 'i18next';
import type { i18n as I18nInstance, Resource } from 'i18next';
import type { AppLocale } from '@cornerstone/shared';
import type { ReportT } from '@cornerstone/shared/reportPdf';

const LANGUAGES: readonly AppLocale[] = ['en', 'de'];
const NAMESPACES = ['budget', 'common'] as const;

/** First existing locale directory: the build copy (dist), else the client source (src, Jest). */
function resolveLocaleDir(): string {
  const candidates = [
    fileURLToPath(new URL('../../i18n/', import.meta.url)),
    fileURLToPath(new URL('../../../../client/src/i18n/', import.meta.url)),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, 'en', 'budget.json'))) return dir;
  }
  throw new Error('Report locales not found (run the server build)');
}

let instance: I18nInstance | null = null;

function getInstance(): I18nInstance {
  if (instance) return instance;
  const dir = resolveLocaleDir();
  const resources: Resource = {};
  for (const lng of LANGUAGES) {
    resources[lng] = {};
    for (const ns of NAMESPACES) {
      resources[lng][ns] = JSON.parse(readFileSync(join(dir, lng, `${ns}.json`), 'utf8')) as Record<
        string,
        unknown
      >;
    }
  }
  const created = i18next.createInstance();
  void created.init({
    resources,
    fallbackLng: 'en',
    ns: [...NAMESPACES],
    defaultNS: 'budget',
    interpolation: { escapeValue: false },
    initAsync: false,
  });
  instance = created;
  return created;
}

/** Translator bound to the report language and the `budget` namespace (as the wizard's). */
export function getReportT(language: AppLocale): ReportT {
  return getInstance().getFixedT(language, 'budget') as unknown as ReportT;
}

/** Test hook: drop the cached instance. */
export function _resetReportLocales(): void {
  instance = null;
}
