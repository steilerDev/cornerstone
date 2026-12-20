/**
 * i18n key sets for the report builders (`reportPdf/buildReportContent.ts`), shared by the client
 * and the server translator. The client registers the same objects in `I18N_UNION_KEYS`
 * (`client/src/i18n/unionKeys.ts`), so the exhaustiveness tests cover them.
 */
import { SOURCE_REPORT_TYPES } from '../types/sourceReport.js';
import { BUDGET_SOURCE_TYPES } from '../types/budgetSource.js';
import { ATTACHMENT_TYPES } from '../types/document.js';
import { INVOICE_STATUSES } from '../types/invoice.js';

/** Why a linked document was left out of a generated report. */
export const REPORT_SKIP_REASONS = ['footnoteFetchFailed', 'footnoteInvalidPdf'] as const;
export type ReportSkipReason = (typeof REPORT_SKIP_REASONS)[number];

/** Namespaces the report key sets live in. */
export type ReportKeyNamespace = 'budget' | 'common';

export interface ReportKeySet<U extends string> {
  /** Namespace the consuming translator is bound to. */
  readonly ns: ReportKeyNamespace;
  /** Dot-path under which each member is a leaf key. */
  readonly prefix: string;
  /** Every union member — the runtime tuple itself (same reference). */
  readonly members: readonly U[];
  /** Full key (no namespace) for a member. METHOD shorthand on purpose: method parameters are
   *  bivariant, which lets the heterogeneous registry be iterated as ReportKeySet<string>. */
  key(member: U): string;
}

function reportKeySet<U extends string>(
  ns: ReportKeyNamespace,
  prefix: string,
  members: readonly U[],
): ReportKeySet<U> {
  return Object.freeze({ ns, prefix, members, key: (member: U) => `${prefix}.${member}` });
}

export const REPORT_KEY_SETS = Object.freeze({
  /** budget — PDF table title per report use case. */
  reportTitle: reportKeySet('budget', 'sourceReports.table.title', SOURCE_REPORT_TYPES),
  /** budget — PDF cover-letter subject per use case. */
  reportCoverLetterSubject: reportKeySet(
    'budget',
    'sourceReports.coverLetter.subject',
    SOURCE_REPORT_TYPES,
  ),
  /** budget — PDF cover-letter body per use case (takes {{total}}). */
  reportCoverLetterBody: reportKeySet(
    'budget',
    'sourceReports.coverLetter.body',
    SOURCE_REPORT_TYPES,
  ),
  /** budget — PDF source-type label. */
  reportSourceType: reportKeySet('budget', 'sourceReports.sourceType', BUDGET_SOURCE_TYPES),
  /** budget — PDF attachment-type note. */
  reportAttachmentType: reportKeySet(
    'budget',
    'sourceReports.table.attachmentType',
    ATTACHMENT_TYPES,
  ),
  /** common — invoice status label (the overview table's status column). */
  invoiceStatus: reportKeySet('common', 'statusVocabulary.invoice', INVOICE_STATUSES),
  /** budget — reason a report document was skipped. */
  reportSkipReason: reportKeySet('budget', 'sourceReports.table', REPORT_SKIP_REASONS),
});
