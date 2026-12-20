/**
 * Report PDF generation library.
 */

export { loadPdfLibs, type PdfLibs } from './loader.js';
export { type ReportPdfOptions, type GeneratedReport, type SkippedDocument } from './types.js';
export {
  buildPageHeader,
  buildPageFooter,
  TABLE_LAYOUT,
  buildCoverLetterContent,
  buildOverviewContent,
} from '@cornerstone/shared/reportPdf';
export { generateReportPdf } from './merge.js';
export { downloadPdf, createPreviewUrl, uploadToPaperless } from './sinks.js';
export type { ReportContent } from '../reportContent/index.js';
