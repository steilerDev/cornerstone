/**
 * Document fetcher for the server-side bank report (#2426): the server counterpart of the
 * browser's `fetch(getDocumentPreviewUrl(id))`. Only the configured Paperless-ngx instance is ever
 * contacted, and every document passes the same filter-tag check as the preview route.
 */
import type { FetchReportDocument } from '@cornerstone/shared/reportPdf';
import * as paperlessService from '../paperlessService.js';

/** Per-document limit; a larger document is skipped as `footnoteFetchFailed`. */
export const REPORT_MAX_DOCUMENT_BYTES = 25_000_000;
/** Per-document fetch timeout (filter-tag check and preview download, each). */
export const REPORT_DOCUMENT_TIMEOUT_MS = 15_000;

export interface PaperlessFetcherConfig {
  baseUrl: string;
  token: string;
  filterTag: string | null | undefined;
}

export interface PaperlessFetcherOptions {
  timeoutMs?: number;
  maxBytes?: number;
  /**
   * Aborts the whole preparation (prepare budget, attachment total). When it fires the fetcher
   * throws an `AbortError` instead of returning `null`, so a slow Paperless-ngx cannot turn into a
   * report with every document skipped.
   */
  abortSignal?: AbortSignal;
}

/**
 * `null` (skip the document) for any failure of a single document: not found, outside the filter
 * tag, over the size limit, timeout, network error. An abort of `abortSignal` or of the caller's
 * signal is rethrown as an `AbortError`.
 */
export function createPaperlessDocumentFetcher(
  config: PaperlessFetcherConfig,
  options: PaperlessFetcherOptions = {},
): FetchReportDocument {
  const timeoutMs = options.timeoutMs ?? REPORT_DOCUMENT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? REPORT_MAX_DOCUMENT_BYTES;

  return async (documentId, signal) => {
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (options.abortSignal) signals.push(options.abortSignal);
    if (signal) signals.push(signal);
    const combined = AbortSignal.any(signals);
    const aborted = (): boolean => !!(options.abortSignal?.aborted || signal?.aborted);

    try {
      if (aborted()) throw new DOMException('Aborted', 'AbortError');
      await paperlessService.assertDocumentReadable(
        config.baseUrl,
        config.token,
        documentId,
        config.filterTag,
        { signal: combined },
      );
      return await paperlessService.fetchDocumentPreviewBytes(
        config.baseUrl,
        config.token,
        documentId,
        { signal: combined, maxBytes },
      );
    } catch {
      if (aborted()) throw new DOMException('Aborted', 'AbortError');
      return null;
    }
  };
}
