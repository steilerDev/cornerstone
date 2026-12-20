/**
 * Node PDF engine for the server-side bank report (#2426): pdfmake's Node printer plus pdf-lib.
 *
 * Fonts are the Roboto TTFs inside the pdfmake package (the same files `vfs_fonts` carries into the
 * browser bundle), resolved lazily at the first render and cached; no font file lives in git.
 * pdfmake may read only those four files and may fetch no URL, so a document definition can never
 * make the server read a local file or call out.
 */
import { createRequire } from 'node:module';
import type * as PdfmakeModule from 'pdfmake';
import { dirname, join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import type { TDocumentDefinitions } from 'pdfmake/interfaces';
import type { ReportPdfEngine } from '@cornerstone/shared/reportPdf';

const FONT_FILES = {
  normal: 'Roboto-Regular.ttf',
  bold: 'Roboto-Medium.ttf',
  italics: 'Roboto-Italic.ttf',
  bolditalics: 'Roboto-MediumItalic.ttf',
} as const;

/** Absolute paths of the four font files pdfmake may read (empty until the first render). */
export const FONT_PATHS: Set<string> = new Set();

let engine: ReportPdfEngine | null = null;

/** Test hook: forget the cached engine so the next call resolves the fonts again. */
export function _resetReportPdfEngine(): void {
  engine = null;
  FONT_PATHS.clear();
}

function createEngine(): ReportPdfEngine {
  const require = createRequire(import.meta.url);
  const pdfmake = require('pdfmake') as typeof PdfmakeModule;
  const fontDir = join(dirname(require.resolve('pdfmake/package.json')), 'fonts', 'Roboto');

  const fonts: Record<keyof typeof FONT_FILES, string> = {
    normal: join(fontDir, FONT_FILES.normal),
    bold: join(fontDir, FONT_FILES.bold),
    italics: join(fontDir, FONT_FILES.italics),
    bolditalics: join(fontDir, FONT_FILES.bolditalics),
  };
  FONT_PATHS.clear();
  for (const path of Object.values(fonts)) FONT_PATHS.add(path);

  pdfmake.setFonts({ Roboto: fonts });
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy((path) => FONT_PATHS.has(path));

  return {
    renderDocument: async (definition: TDocumentDefinitions) =>
      new Uint8Array(await pdfmake.createPdf(definition).getBuffer()),
    PDFDocument,
  };
}

/**
 * The server's report PDF engine (lazy singleton). Throws when pdfmake or its font files cannot be
 * resolved; the caller turns that into a 500.
 */
export function getReportPdfEngine(): ReportPdfEngine {
  engine ??= createEngine();
  return engine;
}
