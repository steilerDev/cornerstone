/**
 * The browser implementation of the shared report pipeline's engine: pdfmake's browser build
 * renders the document definition, pdf-lib supplies `PDFDocument`. The shared code stays free of
 * both libraries; bytes cross the boundary as `Uint8Array`. Built on `loadPdfLibs()` so the
 * libraries stay lazily loaded.
 */
import type { ReportPdfEngine } from '@cornerstone/shared/reportPdf';
import { loadPdfLibs } from './loader.js';

export async function loadReportPdfEngine(): Promise<ReportPdfEngine> {
  const { pdfMake, PDFDocument } = await loadPdfLibs();
  return {
    renderDocument: async (definition) => {
      const blob = await pdfMake.createPdf(definition).getBlob();
      return new Uint8Array(await blob.arrayBuffer());
    },
    PDFDocument,
  };
}
