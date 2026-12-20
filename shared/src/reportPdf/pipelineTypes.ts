/**
 * Types for the report PDF pipeline. Byte-based (no `Blob`), so the same code runs in the
 * browser and on the server; the client wrappers convert at the edge.
 */
import type { TDocumentDefinitions } from 'pdfmake/interfaces';
import type { PDFDocument } from 'pdf-lib';
import type { ReportColumnKey } from './columns.js';
import type { ReportSkipReason } from './contentTypes.js';

/**
 * The PDF engine, injected by the host: renders a pdfmake definition to PDF bytes and supplies
 * pdf-lib's `PDFDocument` class (for validating and merging attachments). Shared code imports
 * neither library at runtime.
 */
export interface ReportPdfEngine {
  renderDocument(definition: TDocumentDefinitions): Promise<Uint8Array>;
  PDFDocument: typeof PDFDocument;
}

/** Bytes of a linked document's preview PDF, or null when it could not be retrieved. */
export type FetchReportDocument = (
  documentId: number,
  signal?: AbortSignal,
) => Promise<Uint8Array | null>;

export interface ReportPdfOptions {
  attachDocuments: boolean;
  /** Columns hidden by the user in the report wizard's preview. Omitted/empty = hide nothing. */
  hiddenColumns?: ReadonlySet<ReportColumnKey>;
}

export interface SkippedDocument {
  invoiceId: string;
  documentId: string;
  reason: ReportSkipReason;
  vendorName: string;
  invoiceNumber: string | null;
}

export interface RenderedReport {
  bytes: Uint8Array;
  skippedDocuments: SkippedDocument[];
}

// --- Multi-PDF split (#2161) ---

export interface ReportAttachment {
  key: string; // `${invoiceId}:${documentId}`
  invoiceId: string;
  documentId: number;
  title: string | null;
  vendorName: string;
  invoiceNumber: string | null;
  bytes: Uint8Array;
  size: number; // === bytes.byteLength
}

export type CachedDocument = { status: 'ok'; bytes: Uint8Array } | { status: 'invalid' };
/** Keyed by documentId. */
export type AttachmentCache = Map<number, CachedDocument>;

export interface FailedFetch {
  invoiceId: string;
  documentId: number;
  title: string | null;
  vendorName: string;
  invoiceNumber: string | null;
}

export interface AcquireResult {
  attachments: ReportAttachment[];
  skippedDocuments: SkippedDocument[];
  failedFetches: FailedFetch[];
}

export interface RenderedReportPart {
  index: number;
  bytes: Uint8Array;
  size: number;
  attachmentKeys: string[];
  invoiceIds: string[];
  overLimit: boolean;
}

export type ReportPartWarning =
  | {
      kind: 'oversizedAttachment';
      invoiceId: string;
      vendorName: string;
      invoiceNumber: string | null;
      documentId: number;
      documentTitle: string | null;
      size: number;
      limitBytes: number;
    }
  | { kind: 'reportExceedsLimit'; size: number; limitBytes: number; hasAttachments: boolean }
  | { kind: 'partOverLimit'; partIndex: number; size: number; limitBytes: number };

export interface RenderedReportParts {
  parts: RenderedReportPart[];
  skippedDocuments: SkippedDocument[];
  warnings: ReportPartWarning[];
  limitBytes: number;
}
