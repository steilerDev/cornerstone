/**
 * Report builders shared by the browser wizard and the server: data -> `ReportContent` ->
 * pdfmake document definition, the part plan, and the single/multi-PDF orchestrations. Published
 * as the subpath `@cornerstone/shared/reportPdf` (not through the main barrel) so the layout code
 * and the pdfmake types stay out of the app-wide bundle.
 *
 * The PDF engine, the document fetcher, the translator and the formatters are injected by the
 * host; nothing here imports pdfmake, pdf-lib, i18next or a DOM API at runtime.
 */
export type { ReportT, ReportFormatters } from './reportFormatters.js';
export { createReportFormatters } from './reportFormatters.js';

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
} from './contentTypes.js';
export { REPORT_SKIP_REASONS } from './contentTypes.js';

export { buildReportContent } from './buildReportContent.js';
export { applyOverrides } from './applyOverrides.js';
export { overrideKey } from './overrideKeys.js';
export {
  reportColumnsForUseCase,
  visibleReportColumns,
  isColumnLocked,
  REQUIRED_REPORT_COLUMN,
} from './columns.js';
export type { ReportColumnKey } from './columns.js';
export { applyLineExclusions } from './lineExclusions.js';

export { buildPageHeader, buildPageFooter, TABLE_LAYOUT } from './pdfLayout.js';
export { PDF_STYLES, PDF_DEFAULT_STYLE } from './pageGeometry.js';
export { buildReportDocDefinition } from './docDefinition.js';
export { buildCoverLetterContent } from './coverLetterPdf.js';
export type { CoverLetterOptions } from './coverLetterPdf.js';
export { buildContinuationLetterContent } from './continuationLetterPdf.js';
export type { ContinuationLetterText } from './continuationLetterPdf.js';
export { buildOverviewContent } from './overviewPdf.js';

export { BYTES_PER_MB, parseMaxFileSizeInput, planReportParts, shiftLastItem } from './partPlan.js';
export type { MaxFileSizeParse, PlanItem, PlanInput, PlannedPart, PartPlan } from './partPlan.js';
export { reportBaseName, padPartNumber, partFileName } from './partNaming.js';

export type {
  ReportPdfEngine,
  FetchReportDocument,
  ReportPdfOptions,
  SkippedDocument,
  RenderedReport,
  ReportAttachment,
  CachedDocument,
  AttachmentCache,
  FailedFetch,
  AcquireResult,
  RenderedReportPart,
  ReportPartWarning,
  RenderedReportParts,
} from './pipelineTypes.js';
export {
  acquireAttachments,
  countIncludedDocuments,
  countUncachedDocuments,
} from './attachments.js';
export type { AcquireOptions } from './attachments.js';
export { renderReportPdf } from './renderReport.js';
export type { RenderReportInput } from './renderReport.js';
export { renderReportParts } from './renderReportParts.js';
export type { RenderReportPartsInput } from './renderReportParts.js';

export {
  PAGE_MARGIN_X,
  PAGE_TOP_MARGIN,
  PAGE_MARGIN_BOTTOM,
  TABLE_BODY_FONT_SIZE,
  printableWidth,
  tableOffsetsTotal,
} from './pageGeometry.js';
export {
  USAGE_WIDTH_7COL,
  USAGE_WIDTH_6COL,
  USAGE_SAFE_TOKEN_CHARS_7COL,
  USAGE_SAFE_TOKEN_CHARS_6COL,
  MAX_SAFE_USAGE_CHUNK_CHARS,
  HEADER_ROW_HEIGHT_MAX,
  MIN_CONTINUATION_ROW_FLOOR_CHARS,
  packUsageCellRowsWithMinimum,
  usageChunkCharsForWidth,
} from './overviewPdf.js';
export type { UsageCellSegment } from './overviewPdf.js';
