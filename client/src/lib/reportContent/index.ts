/**
 * Report content library — text derivation for editable reports.
 *
 * The builders live in `@cornerstone/shared/reportPdf` (shared with the server); this barrel
 * re-exports them so existing client imports keep working, plus the client-only
 * `applyAiContent`.
 */

export type {
  ReportContent,
  ReportContentRow,
  ReportContentSummaryRow,
  ReportContentFootnote,
  ReportContentCoverLetter,
  ReportContentLabels,
  ReportContentOverrides,
  ReportContentPartTexts,
  ReportSkipReason,
  ReportColumnKey,
} from '@cornerstone/shared/reportPdf';

export {
  buildReportContent,
  applyOverrides,
  overrideKey,
  reportColumnsForUseCase,
  visibleReportColumns,
  isColumnLocked,
  REQUIRED_REPORT_COLUMN,
} from '@cornerstone/shared/reportPdf';
export { applyAiContent } from './applyAiContent.js';
