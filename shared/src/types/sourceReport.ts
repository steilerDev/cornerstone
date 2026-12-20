import type { AttachmentType } from './document.js';
import type { ReportSkipReason } from '../lib/reportKeys.js';
import type { AppLocale } from '../lib/formatting.js';
import type { BudgetSourceType } from './budgetSource.js';
import type { InvoiceStatus, InvoiceDepositStatus, InvoiceDepositEntryType } from './invoice.js';

/**
 * Runtime source of truth for the union — add new members here; the i18n parity guard in `client/src/i18n/unionKeys.test.ts` then requires a locale key (#2029).
 */
export const SOURCE_REPORT_TYPES = ['budget-overview', 'claim', 'proof-of-funds'] as const;
export type SourceReportType = (typeof SOURCE_REPORT_TYPES)[number];

/**
 * Invoice statuses (and progress-payment statuses) each report type includes. Single source for
 * the server's report sets and the client's selection helpers (#2243).
 */
export const REPORT_TYPE_INVOICE_STATUSES = {
  'budget-overview': ['quotation', 'pending', 'paid', 'claimed'],
  claim: ['pending', 'paid'],
  'proof-of-funds': ['claimed'],
} as const satisfies Record<SourceReportType, readonly InvoiceStatus[]>;

/** Linked item (work item or household item) associated with a budget line. */
export interface SourceReportLinkedItem {
  type: 'work_item' | 'household_item';
  id: string;
  name: string;
  areaId: string | null;
  areaName: string | null;
}

/** Budget line subtraction row: allocatedPortion is subtraction-only, never independently summed. */
export interface SourceReportBudgetLine {
  id: string;
  description: string | null;
  allocatedPortion: number;
  linkedItem: SourceReportLinkedItem | null;
}

/** Informational deposit row: never summed, filtered server-side to untagged-or-this-source only. */
export interface SourceReportDeposit {
  id: string;
  amount: number;
  status: InvoiceDepositStatus;
  entryType: InvoiceDepositEntryType;
  dueDate: string;
  paidDate: string | null;
  claimedDate: string | null;
  budgetSourceId: string | null;
}

/** A single Paperless-ngx document reference resolved for a report line. */
export interface SourceReportDocument {
  documentId: number;
  /** null if Paperless is unreachable/unconfigured — degrade to ID-only, never omit the doc. */
  archiveSerialNumber: number | null;
  title: string | null;
  attachmentType: AttachmentType | null;
}

/** One invoice's contribution to this source within the requested report's status slice. */
export interface SourceReportInvoice {
  invoiceId: string;
  vendorId: string;
  vendorName: string;
  invoiceNumber: string | null;
  date: string;
  status: InvoiceStatus;
  invoiceAmount: number;
  /** Net contribution to this source for the report's status slice, rounded to 2dp. Negative for refund-adjustment lines. */
  allocatedAmount: number;
  lineKind: 'invoice' | 'refund-adjustment';
  /** True iff the invoice's funding spans 2+ distinct budget sources across budget lines and tagged deposits. */
  isSplit: boolean;
  /**
   * Discriminates why the invoice's funding spans multiple budget sources: 'lines' (a budget
   * line resolves to a source other than the requested one), 'deposits' (a tagged deposit
   * references a different source), 'both', or null when the invoice is not split. Structurally,
   * splitKind !== null iff isSplit === true. Never carries the other source's identity — only
   * the categorical value crosses the API boundary (#1911).
   */
  splitKind: 'lines' | 'deposits' | 'both' | null;
  documents: SourceReportDocument[];
  /**
   * Budget lines allocated to this invoice for the requested source only. Other sources' lines are
   * absent (not present with zero portion). Used as a subtraction basis for line-exclusion math.
   * Absence semantics: `[]` means "none of this invoice's lines belong to this source (or, for
   * claim reports, none contribute non-zero)" — NOT "this invoice has no lines". Never derive an
   * unscoped fact (e.g. "is this invoice split?") from this array; use `isSplit`/`splitKind` (#2017, ADR-036 (#2019)).
   */
  budgetLinesForSource: SourceReportBudgetLine[];
  /**
   * Deposit rows: all deposits for this invoice, filtered to untagged-or-this-source only.
   * Deposits tagged to a different source are absent. Absence semantics: `[]` means "no untagged
   * and no this-source-tagged deposits" — NOT "this invoice has no deposits". Same-scope predicates
   * (e.g. "does THIS source have a tagged deposit?") are sound over this array; unscoped ones are not (#2017, ADR-036 (#2019)).
   */
  depositsVisibleToSource: SourceReportDeposit[];
}

/** Informational row: matching-status invoice with zero budget lines (not itemized to any source). */
export interface SourceReportUnallocatedInvoice {
  invoiceId: string;
  vendorId: string;
  vendorName: string;
  invoiceNumber: string | null;
  date: string;
  status: InvoiceStatus;
  invoiceAmount: number;
}

export interface SourceReportSourceSummary {
  id: string;
  name: string;
  sourceType: BudgetSourceType;
  reference: string | null;
  contactAddress: string | null;
}

export interface SourceReportResponse {
  type: SourceReportType;
  source: SourceReportSourceSummary;
  invoices: SourceReportInvoice[];
  /** Sum of invoices[].allocatedAmount, computed from the already-rounded per-line values. */
  totalAmount: number;
  unallocatedInvoices: SourceReportUnallocatedInvoice[];
  generatedAt: string;
}

export interface MarkClaimedRequest {
  sourceId: string;
  invoiceIds: string[];
  depositIds: string[];
}

export interface MarkClaimedResponse {
  /** The submission batch id carried by every system event of this call (#2243). */
  batchId: string;
  claimedInvoiceIds: string[];
  claimedDepositIds: string[];
}

/** Result of reverting a submission (POST /api/source-reports/batches/:batchId/revert). */
export interface RevertSubmissionResponse {
  /** The revert's own batch id (`revertOf` on its events names the submission). */
  batchId: string;
  restoredInvoiceIds: string[];
  restoredDepositIds: string[];
}

/** One item that blocked a revert (`details.items` of SUBMISSION_CHANGED); for clients and tests only. */
export interface SubmissionChangedItem {
  type: 'invoice' | 'progress_payment';
  id: string;
  /** Live status, or null when the row no longer exists. */
  status: string | null;
}

/** Request to generate AI-assisted report content. Story #1901. */
export interface GenerateReportContentRequest {
  type: SourceReportType;
  sourceId: string;
  language: 'en' | 'de';
  includedInvoiceIds: string[];
  excludedLineIds?: string[];
}

/** Response with AI-generated report content. Story #1901. */
export interface GenerateReportContentResponse {
  letterSubject: string;
  letterBody: string;
  descriptions: Record<string, string>;
}

/** Report columns an agent may hide (`allocatedAmount` is always shown). Story #2426. */
export const REPORT_HIDEABLE_COLUMNS = [
  'vendor',
  'invoiceNumber',
  'date',
  'status',
  'invoiceAmount',
  'usage',
] as const;
export type ReportHideableColumn = (typeof REPORT_HIDEABLE_COLUMNS)[number];

/** Kinds of size warning a filed report can carry. */
export const FILE_REPORT_WARNING_KINDS = [
  'oversizedAttachment',
  'reportExceedsLimit',
  'partOverLimit',
] as const;
export type FileSourceReportWarningKind = (typeof FILE_REPORT_WARNING_KINDS)[number];

/** Request to create a bank report on the server and file it in Paperless-ngx. Story #2426. */
export interface FileSourceReportRequest {
  type: SourceReportType;
  sourceId: string;
  language: AppLocale;
  includedInvoiceIds?: string[];
  excludedLineIds?: string[];
  includeCoverLetter?: boolean;
  attachDocuments?: boolean;
  hiddenColumns?: ReportHideableColumn[];
  maxFileSizeMb?: number;
  coverLetter?: {
    sender?: string;
    recipient?: string;
    reference?: string;
    subject?: string;
    body?: string;
    signature?: string;
  };
  /** Invoice id -> usage text. */
  usageTexts?: Record<string, string>;
  title: string;
  /** Paperless tag ids (the filter tag is always added). */
  tags?: number[];
  /** Paperless correspondent id. */
  correspondent?: number;
  /** Paperless document type id. */
  documentType?: number;
}

/** A size warning of a filed report: ids and sizes only, never names or titles. */
export interface FileSourceReportWarning {
  kind: FileSourceReportWarningKind;
  /** 0-based part index; null where the kind has none. */
  partIndex: number | null;
  documentId: number | null;
  sizeBytes: number;
  limitBytes: number;
}

/** Response of filing a bank report: Paperless task ids and part facts, never the file. */
export interface FileSourceReportResponse {
  /** `taskIds[i]` belongs to `parts[i]`. */
  taskIds: string[];
  parts: Array<{ fileName: string; sizeBytes: number }>;
  invoiceCount: number;
  skippedDocuments: Array<{
    invoiceId: string;
    documentId: number;
    reason: ReportSkipReason;
  }>;
  warnings: FileSourceReportWarning[];
}
