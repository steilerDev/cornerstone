/**
 * Unit tests for client/src/lib/reportPdf/documentFetcher.ts (#2426): the browser implementation
 * of the shared `FetchReportDocument` seam. `fetch` is stubbed; the preview URL comes from the
 * real `getDocumentPreviewUrl`.
 */
import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { fetchPreviewDocument } from './documentFetcher.js';
import { getDocumentPreviewUrl } from '../paperlessApi.js';

const originalFetch = globalThis.fetch;
let mockFetch: jest.MockedFunction<typeof globalThis.fetch>;

function response(ok: boolean, status: number, bytes?: Uint8Array): Response {
  return {
    ok,
    status,
    arrayBuffer: async () =>
      bytes!.buffer.slice(bytes!.byteOffset, bytes!.byteOffset + bytes!.byteLength),
  } as unknown as Response;
}

beforeEach(() => {
  mockFetch = jest.fn<typeof globalThis.fetch>();
  globalThis.fetch = mockFetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('fetchPreviewDocument', () => {
  it('returns the response body as bytes for an ok response', async () => {
    const bytes = new Uint8Array([37, 80, 68, 70, 45]);
    mockFetch.mockResolvedValue(response(true, 200, bytes));

    const result = await fetchPreviewDocument(12);

    expect(Array.from(result!)).toEqual([37, 80, 68, 70, 45]);
    expect(result!.byteLength).toBe(5);
  });

  it('requests the document preview URL with credentials and passes the abort signal on', async () => {
    mockFetch.mockResolvedValue(response(true, 200, new Uint8Array([1])));
    const controller = new AbortController();

    await fetchPreviewDocument(12, controller.signal);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith(getDocumentPreviewUrl(12), {
      credentials: 'include',
      signal: controller.signal,
    });
    expect(getDocumentPreviewUrl(12)).toContain('12');
  });

  it.each([404, 500, 401])('returns null for a %i response', async (status) => {
    mockFetch.mockResolvedValue(response(false, status));

    expect(await fetchPreviewDocument(12)).toBeNull();
  });

  it('returns null when the request fails with a network error', async () => {
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));

    expect(await fetchPreviewDocument(12)).toBeNull();
  });

  it('returns null when reading the body fails', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => {
        throw new Error('body stream broke');
      },
    } as unknown as Response);

    expect(await fetchPreviewDocument(12)).toBeNull();
  });

  it('rethrows an AbortError so a cancelled run stops instead of counting as a failed fetch', async () => {
    mockFetch.mockRejectedValue(new DOMException('The operation was aborted.', 'AbortError'));

    await expect(fetchPreviewDocument(12)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not treat other DOMExceptions as an abort', async () => {
    mockFetch.mockRejectedValue(new DOMException('blocked', 'SecurityError'));

    expect(await fetchPreviewDocument(12)).toBeNull();
  });
});
