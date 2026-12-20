/**
 * PDF generation and merging pipeline. The orchestration lives in
 * `@cornerstone/shared/reportPdf` (`renderReportPdf`); this wrapper injects the browser engine
 * and fetcher and hands the wizard a `Blob`.
 */
import type { SourceReportResponse } from '@cornerstone/shared';
import { renderReportPdf } from '@cornerstone/shared/reportPdf';
import type { ReportContent } from '../reportContent/index.js';
import { loadReportPdfEngine } from './engine.js';
import { fetchPreviewDocument } from './documentFetcher.js';
import type { GeneratedReport, ReportPdfOptions } from './types.js';

export async function generateReportPdf(
  report: SourceReportResponse,
  includedInvoiceIds: ReadonlySet<string>,
  reportContent: ReportContent,
  options: ReportPdfOptions,
): Promise<GeneratedReport> {
  const { bytes, skippedDocuments } = await renderReportPdf({
    report,
    includedInvoiceIds,
    content: reportContent,
    options,
    engine: await loadReportPdfEngine(),
    fetchDocument: fetchPreviewDocument,
  });
  return { blob: new Blob([bytes as BufferSource], { type: 'application/pdf' }), skippedDocuments };
}
