// The server renders bank reports in the report language with the client's translations
// (no duplicate locale files). tsc does not copy JSON assets, so copy the four files the
// report builders read from the client i18n folder to dist/i18n/{lng}/{ns}.json
// (build, dev). Under Jest the loader reads client/src/i18n directly.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const LANGUAGES = ['en', 'de'];
const NAMESPACES = ['budget', 'common'];

const srcRoot = join(import.meta.dirname, '..', '..', 'client', 'src', 'i18n');
const destRoot = join(import.meta.dirname, '..', 'dist', 'i18n');

const missing = [];
for (const lng of LANGUAGES) {
  for (const ns of NAMESPACES) {
    if (!existsSync(join(srcRoot, lng, `${ns}.json`))) missing.push(`${lng}/${ns}.json`);
  }
}
if (missing.length > 0) {
  console.error(
    `copy-report-locales: missing source locale files in ${srcRoot}: ${missing.join(', ')}`,
  );
  process.exit(1);
}

for (const lng of LANGUAGES) {
  mkdirSync(join(destRoot, lng), { recursive: true });
  for (const ns of NAMESPACES) {
    cpSync(join(srcRoot, lng, `${ns}.json`), join(destRoot, lng, `${ns}.json`));
  }
}
