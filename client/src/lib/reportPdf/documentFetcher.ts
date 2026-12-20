/**
 * Browser document fetcher for the shared report pipeline: the preview PDF of a linked
 * Paperless document, fetched with the session cookie.
 */
import type { FetchReportDocument } from '@cornerstone/shared/reportPdf';
import { getDocumentPreviewUrl } from '../paperlessApi.js';

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/** Bytes of the document's preview PDF, or `null` when it could not be retrieved. */
export const fetchPreviewDocument: FetchReportDocument = async (documentId, signal) => {
  try {
    const response = await fetch(getDocumentPreviewUrl(documentId), {
      credentials: 'include',
      signal,
    });
    if (!response.ok) return null;
    return new Uint8Array(await response.arrayBuffer());
  } catch (err) {
    if (isAbortError(err)) throw err;
    return null;
  }
};
