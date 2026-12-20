/**
 * Types for the report PDF pipeline. The byte-based pipeline types live in
 * `@cornerstone/shared/reportPdf` (shared with the server); the `Generated*` types here are the
 * browser-facing shapes, with `Blob`s instead of bytes.
 */
import type { ReportPartWarning, SkippedDocument } from '@cornerstone/shared/reportPdf';

export type {
  ReportPdfOptions,
  SkippedDocument,
  ReportAttachment,
  CachedDocument,
  AttachmentCache,
  FailedFetch,
  AcquireResult,
  ReportPartWarning,
} from '@cornerstone/shared/reportPdf';

export interface GeneratedReport {
  blob: Blob;
  skippedDocuments: SkippedDocument[];
}

export interface GeneratedReportPart {
  index: number;
  blob: Blob;
  size: number;
  attachmentKeys: string[];
  invoiceIds: string[];
  overLimit: boolean;
}

export interface GeneratedReportParts {
  parts: GeneratedReportPart[];
  skippedDocuments: SkippedDocument[];
  warnings: ReportPartWarning[];
  limitBytes: number;
}
