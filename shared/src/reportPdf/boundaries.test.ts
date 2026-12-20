/**
 * Boundary guards for the shared report builders (#2426). The builders run in the browser and on
 * the server, so nothing under shared/src/reportPdf (or the shared formatting/key helpers they
 * use) may import a PDF engine, an i18n library or a DOM/browser API at runtime — those are
 * injected by the host. And the layout code is published only as the subpath
 * `@cornerstone/shared/reportPdf`, never through the main barrel every page imports.
 *
 * The scan reads source text, so it does not depend on `shared/dist`.
 */
import { describe, it, expect } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as mainBarrel from '../index.js';
import * as reportPdfBarrel from './index.js';

const reportPdfDir = fileURLToPath(new URL('.', import.meta.url));
const sharedSrc = join(reportPdfDir, '..');

/** Production sources under test: the builders plus the two helpers they depend on. */
function productionFiles(): string[] {
  const builders = readdirSync(reportPdfDir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => join(reportPdfDir, f));
  return [
    ...builders,
    join(sharedSrc, 'lib', 'formatting.ts'),
    join(sharedSrc, 'lib', 'reportKeys.ts'),
  ];
}

/** Drops block and line comments so prose such as "no Blob" cannot trip the scan. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

const FORBIDDEN_MODULES = ['pdfmake', 'pdf-lib', 'i18next', 'react', 'react-dom'];

/** Runtime (non-`import type`) imports and re-exports of a forbidden module. */
function forbiddenImports(source: string): string[] {
  const code = stripComments(source);
  const found: string[] = [];
  const pattern = /^\s*(import|export)\s+(type\s+)?([^;]*?)\s+from\s+['"]([^'"]+)['"]/gm;
  for (const m of code.matchAll(pattern)) {
    const [, , isType, , specifier] = m;
    if (isType) continue;
    if (FORBIDDEN_MODULES.some((mod) => specifier === mod || specifier!.startsWith(`${mod}/`))) {
      found.push(specifier!);
    }
  }
  // side-effect and dynamic imports
  for (const m of code.matchAll(
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]/gm,
  )) {
    const specifier = m[1] ?? m[2]!;
    if (FORBIDDEN_MODULES.some((mod) => specifier === mod || specifier.startsWith(`${mod}/`))) {
      found.push(specifier);
    }
  }
  return found;
}

const BROWSER_GLOBALS: [string, RegExp][] = [
  ['fetch', /\bfetch\s*\(/],
  ['Blob', /\bBlob\b/],
  ['FileReader', /\bFileReader\b/],
  ['document', /(?<![\w/.])document\s*[.[]/],
  ['window', /(?<![\w/.])window\s*[.[]/],
  ['navigator', /(?<![\w/.])navigator\s*[.[]/],
  ['localStorage', /\blocalStorage\b/],
  ['URL.createObjectURL', /\bURL\.createObjectURL\b/],
  ['XMLHttpRequest', /\bXMLHttpRequest\b/],
];

function browserGlobals(source: string): string[] {
  const code = stripComments(source);
  return BROWSER_GLOBALS.filter(([, re]) => re.test(code)).map(([name]) => name);
}

describe('scanner self-checks (the guards below can fail)', () => {
  it('flags a runtime import of every forbidden module and ignores type-only imports', () => {
    expect(forbiddenImports("import pdfMake from 'pdfmake/build/pdfmake';")).toEqual([
      'pdfmake/build/pdfmake',
    ]);
    expect(forbiddenImports("import { PDFDocument } from 'pdf-lib';")).toEqual(['pdf-lib']);
    expect(forbiddenImports("export { default } from 'i18next';")).toEqual(['i18next']);
    expect(forbiddenImports("import React from 'react';")).toEqual(['react']);
    expect(forbiddenImports("const m = await import('pdf-lib');")).toEqual(['pdf-lib']);
    expect(forbiddenImports("import 'pdfmake/build/vfs_fonts';")).toEqual([
      'pdfmake/build/vfs_fonts',
    ]);
    expect(forbiddenImports("import type { Content } from 'pdfmake/interfaces';")).toEqual([]);
    expect(forbiddenImports("import type { PDFDocument } from 'pdf-lib';")).toEqual([]);
    expect(forbiddenImports("import { x } from './local.js'; // pdf-lib in a comment")).toEqual([]);
  });

  it('flags browser globals in code and ignores them in comments', () => {
    expect(browserGlobals('const r = await fetch(url);')).toEqual(['fetch']);
    expect(browserGlobals('new Blob([x]); document.title;')).toEqual(['Blob', 'document']);
    expect(browserGlobals('URL.createObjectURL(b)')).toContain('URL.createObjectURL');
    expect(browserGlobals("import type { A } from '../types/document.js';")).toEqual([]);
    expect(browserGlobals('// no fetch( or Blob here\n/* document.title */ const a = 1;')).toEqual(
      [],
    );
  });
});

describe('shared report builders stay host-agnostic', () => {
  const files = productionFiles();

  it('scans the whole builder set (so a new file cannot slip past the guard)', () => {
    const names = files.map((f) => f.slice(sharedSrc.length + 1));
    expect(names).toEqual(
      expect.arrayContaining([
        'reportPdf/renderReport.ts',
        'reportPdf/renderReportParts.ts',
        'reportPdf/attachments.ts',
        'reportPdf/overviewPdf.ts',
        'reportPdf/index.ts',
        'lib/formatting.ts',
        'lib/reportKeys.ts',
      ]),
    );
    expect(files.length).toBeGreaterThanOrEqual(20);
  });

  it.each(files.map((f) => [f.slice(sharedSrc.length + 1), f] as const))(
    '%s has no runtime import of pdfmake, pdf-lib, i18next or react',
    (_name, file) => {
      expect(forbiddenImports(readFileSync(file, 'utf8'))).toEqual([]);
    },
  );

  it.each(files.map((f) => [f.slice(sharedSrc.length + 1), f] as const))(
    '%s uses no fetch, Blob, document, window or other browser API',
    (_name, file) => {
      expect(browserGlobals(readFileSync(file, 'utf8'))).toEqual([]);
    },
  );
});

describe('subpath publication', () => {
  it('keeps the layout code out of the main barrel', () => {
    const main = new Set(Object.keys(mainBarrel));
    const layout = [
      'buildReportContent',
      'buildOverviewContent',
      'buildCoverLetterContent',
      'buildContinuationLetterContent',
      'buildReportDocDefinition',
      'buildPageHeader',
      'buildPageFooter',
      'TABLE_LAYOUT',
      'PDF_STYLES',
      'PDF_DEFAULT_STYLE',
      'renderReportPdf',
      'renderReportParts',
      'acquireAttachments',
      'planReportParts',
      'createReportFormatters',
    ];
    for (const name of layout) {
      expect(main.has(name)).toBe(false);
    }
  });

  it('exports none of the report subpath runtime names from the main barrel', () => {
    const main = new Set(Object.keys(mainBarrel));
    // REPORT_SKIP_REASONS is the one deliberate overlap: a tiny tuple needed app-wide.
    const overlap = Object.keys(reportPdfBarrel).filter((k) => main.has(k));
    expect(overlap).toEqual(['REPORT_SKIP_REASONS']);
  });

  it('does not re-export the subpath from the main barrel source', () => {
    const source = readFileSync(join(sharedSrc, 'index.ts'), 'utf8');
    expect(source).not.toMatch(/reportPdf\//);
  });

  it('keeps the small app-wide helpers on the main barrel', () => {
    for (const name of [
      'formatCurrency',
      'formatDate',
      'LOCALE_TAGS',
      'APP_LOCALES',
      'REPORT_KEY_SETS',
      'REPORT_SKIP_REASONS',
    ]) {
      expect(Object.keys(mainBarrel)).toContain(name);
    }
  });

  it('declares the ./reportPdf subpath in the package exports, pointing into dist/reportPdf', () => {
    const pkg = JSON.parse(readFileSync(join(sharedSrc, '..', 'package.json'), 'utf8')) as {
      exports: Record<string, { types: string; import: string }>;
    };

    expect(pkg.exports['./reportPdf']).toEqual({
      types: './dist/reportPdf/index.d.ts',
      import: './dist/reportPdf/index.js',
    });
    expect(Object.keys(pkg.exports)).toEqual(['.', './reportPdf']);
  });
});
