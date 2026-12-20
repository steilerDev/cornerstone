/**
 * Attachment acquisition for the multi-PDF split (#2161). The algorithm lives in
 * `@cornerstone/shared/reportPdf`; this wrapper injects the browser engine (pdf-lib) and the
 * preview-document fetcher, keeping the wizard's signature.
 */
import type { SourceReportResponse } from '@cornerstone/shared';
import {
  acquireAttachments as acquireAttachmentsShared,
  countIncludedDocuments,
  countUncachedDocuments,
} from '@cornerstone/shared/reportPdf';
import { loadReportPdfEngine } from './engine.js';
import { fetchPreviewDocument } from './documentFetcher.js';
import type { AcquireResult, AttachmentCache } from './types.js';

export interface AcquireOptions {
  /** documentIds the user chose to continue without; skipped without fetching. */
  skipFetch?: ReadonlySet<number>;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

export { countIncludedDocuments, countUncachedDocuments };

export async function acquireAttachments(
  report: SourceReportResponse,
  includedInvoiceIds: ReadonlySet<string>,
  cache: AttachmentCache,
  options?: AcquireOptions,
): Promise<AcquireResult> {
  const engine = await loadReportPdfEngine();
  return acquireAttachmentsShared(report, includedInvoiceIds, cache, {
    ...options,
    engine,
    fetchDocument: fetchPreviewDocument,
  });
}
