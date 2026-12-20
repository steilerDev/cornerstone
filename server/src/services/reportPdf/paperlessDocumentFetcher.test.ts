/**
 * Paperless document fetcher for server-built reports (#2426). Contract: a document that cannot be
 * used (outside the filter tag, missing, over the byte cap, slow, network error) resolves to null
 * so the report notes it; a caller or prepare-budget abort rejects with an AbortError so the whole
 * generation stops.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { _resetFilterTagCache } from '../paperlessService.js';
import {
  REPORT_DOCUMENT_TIMEOUT_MS,
  REPORT_MAX_DOCUMENT_BYTES,
  createPaperlessDocumentFetcher,
} from './paperlessDocumentFetcher.js';

const BASE = 'http://paperless.test:8000';
const CONFIG = { baseUrl: BASE, token: 'tok-synthetic', filterTag: 'house' };
const TAGS = { count: 1, results: [{ id: 5, name: 'house', color: '#112233', document_count: 1 }] };
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3]);

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('createPaperlessDocumentFetcher', () => {
  const mockFetch = jest.fn<typeof fetch>();
  let original: typeof fetch;
  let urls: string[];

  /** Default router: tag lookup, document metadata (tagged), preview bytes. */
  function route(
    overrides: Partial<Record<'meta' | 'preview', () => Response | Promise<Response>>> = {},
  ) {
    mockFetch.mockImplementation(async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/api/tags/')) return jsonRes(TAGS);
      if (url.includes('/preview/')) {
        return overrides.preview ? overrides.preview() : new Response(PDF);
      }
      if (url.match(/\/api\/documents\/\d+\/$/)) {
        return overrides.meta ? overrides.meta() : jsonRes({ id: 7, tags: [5] });
      }
      throw new Error(`unexpected ${url}`);
    });
  }

  beforeEach(() => {
    original = global.fetch;
    global.fetch = mockFetch as unknown as typeof fetch;
    mockFetch.mockReset();
    urls = [];
    _resetFilterTagCache();
  });

  afterEach(() => {
    global.fetch = original;
    jest.useRealTimers();
  });

  it('exports the 25 MB and 15 s per-document limits', () => {
    expect(REPORT_MAX_DOCUMENT_BYTES).toBe(25_000_000);
    expect(REPORT_DOCUMENT_TIMEOUT_MS).toBe(15_000);
  });

  it('returns the preview bytes of a document that carries the filter tag', async () => {
    route();

    const bytes = await createPaperlessDocumentFetcher(CONFIG)(7);

    expect(Buffer.from(bytes!)).toEqual(Buffer.from(PDF));
    expect(urls.some((u) => u.startsWith(`${BASE}/api/documents/7/preview/`))).toBe(true);
  });

  it('only talks to the configured Paperless origin and never follows redirects', async () => {
    route();
    await createPaperlessDocumentFetcher(CONFIG)(7);

    expect(urls.every((u) => u.startsWith(BASE))).toBe(true);
    const previewCall = mockFetch.mock.calls.find(([u]) => String(u).includes('/preview/'))!;
    expect((previewCall[1] as RequestInit).redirect).toBe('error');
  });

  it('returns null and never requests the preview for a document outside the filter tag', async () => {
    route({ meta: () => jsonRes({ id: 7, tags: [9] }) });

    expect(await createPaperlessDocumentFetcher(CONFIG)(7)).toBeNull();
    expect(urls.some((u) => u.includes('/preview/'))).toBe(false);
  });

  it('returns null when the document metadata answers 404', async () => {
    route({ meta: () => jsonRes({}, 404) });

    expect(await createPaperlessDocumentFetcher(CONFIG)(7)).toBeNull();
    expect(urls.some((u) => u.includes('/preview/'))).toBe(false);
  });

  it.each([
    ['404', () => new Response('x', { status: 404 })],
    ['500', () => new Response('x', { status: 500 })],
  ])('returns null when the preview answers %s', async (_n, preview) => {
    route({ preview });

    expect(await createPaperlessDocumentFetcher(CONFIG)(7)).toBeNull();
  });

  it('returns null on a network error', async () => {
    route({
      preview: () => {
        throw new TypeError('fetch failed');
      },
    });

    expect(await createPaperlessDocumentFetcher(CONFIG)(7)).toBeNull();
  });

  it('returns null when the filter tag cannot be resolved (fail closed)', async () => {
    mockFetch.mockImplementation(async (input) => {
      urls.push(String(input));
      return jsonRes({ count: 0, results: [] });
    });

    expect(await createPaperlessDocumentFetcher(CONFIG)(7)).toBeNull();
    expect(urls.some((u) => u.includes('/preview/'))).toBe(false);
  });

  it('works without a filter tag and skips the tag check', async () => {
    route();

    const bytes = await createPaperlessDocumentFetcher({ ...CONFIG, filterTag: undefined })(7);

    expect(bytes).not.toBeNull();
    expect(urls.some((u) => u.includes('/api/tags/'))).toBe(false);
  });

  it('returns null when a stream passes the byte cap, even without a Content-Length', async () => {
    const chunk = new Uint8Array(40);
    route({
      preview: () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(chunk);
              c.enqueue(chunk);
              c.enqueue(chunk);
              c.close();
            },
          }),
        ),
    });

    expect(await createPaperlessDocumentFetcher(CONFIG, { maxBytes: 100 })(7)).toBeNull();
  });

  it('returns null when Content-Length declares more than the cap', async () => {
    route({ preview: () => new Response(PDF, { headers: { 'content-length': '5000' } }) });

    expect(await createPaperlessDocumentFetcher(CONFIG, { maxBytes: 100 })(7)).toBeNull();
  });

  it('accepts a document exactly at the cap', async () => {
    route({ preview: () => new Response(new Uint8Array(100)) });

    const bytes = await createPaperlessDocumentFetcher(CONFIG, { maxBytes: 100 })(7);

    expect(bytes?.byteLength).toBe(100);
  });

  it('returns null when one document takes longer than its own timeout', async () => {
    // A hanging fetch must still end through the signal handed to fetch.
    mockFetch.mockImplementation((input, init) => {
      urls.push(String(input));
      const url = String(input);
      if (url.includes('/api/tags/')) return Promise.resolve(jsonRes(TAGS));
      if (url.match(/\/api\/documents\/\d+\/$/))
        return Promise.resolve(jsonRes({ id: 7, tags: [5] }));
      return new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new DOMException('t', 'TimeoutError')));
      });
    });

    expect(await createPaperlessDocumentFetcher(CONFIG, { timeoutMs: 30 })(7)).toBeNull();
  });

  it('rejects with AbortError when the caller signal is already aborted, without any request', async () => {
    route();
    const ctrl = new AbortController();
    ctrl.abort();

    await expect(createPaperlessDocumentFetcher(CONFIG)(7, ctrl.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('rejects with AbortError, not null, when the caller aborts mid-request', async () => {
    const ctrl = new AbortController();
    mockFetch.mockImplementation((input, init) => {
      const url = String(input);
      if (url.includes('/api/tags/')) return Promise.resolve(jsonRes(TAGS));
      if (url.match(/\/api\/documents\/\d+\/$/))
        return Promise.resolve(jsonRes({ id: 7, tags: [5] }));
      return new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new DOMException('x', 'AbortError')));
        queueMicrotask(() => ctrl.abort());
      });
    });

    await expect(createPaperlessDocumentFetcher(CONFIG)(7, ctrl.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('rejects with AbortError, not null, when the prepare budget signal aborts', async () => {
    route();
    const budget = new AbortController();
    budget.abort();

    await expect(
      createPaperlessDocumentFetcher(CONFIG, { abortSignal: budget.signal })(7),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
