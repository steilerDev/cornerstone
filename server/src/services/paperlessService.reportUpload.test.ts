/**
 * Paperless service additions for the server-built bank report (#2426): `uploadDocument` with
 * tags / correspondent / document type / signal, `fetchDocumentPreviewBytes` and
 * `assertPaperlessMetadataIds`. `global.fetch` is replaced per test.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import * as paperlessService from './paperlessService.js';

const BASE_URL = 'http://paperless.test:8000';
const TOKEN = 'tok-synthetic';
const mockFetch = jest.fn<typeof fetch>();
let original: typeof fetch;

beforeEach(() => {
  original = global.fetch;
  global.fetch = mockFetch as unknown as typeof fetch;
  mockFetch.mockReset();
  paperlessService._resetFilterTagCache();
});
afterEach(() => {
  global.fetch = original;
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}
const TAGS = { count: 1, results: [{ id: 5, name: 'house', color: '#112233', document_count: 1 }] };
const INPUT = { buffer: Buffer.from('%PDF-1.4 x'), filename: 'r.pdf', title: 'Report' };

function uploadBody(callIndex: number): FormData {
  return mockFetch.mock.calls[callIndex]![1]!.body as FormData;
}

describe('uploadDocument() report metadata', () => {
  it('sends every requested tag once, with the filter tag added and de-duplicated', async () => {
    mockFetch.mockResolvedValueOnce(json(TAGS)).mockResolvedValueOnce(json('task-1'));

    await paperlessService.uploadDocument(BASE_URL, TOKEN, {
      ...INPUT,
      filterTagName: 'house',
      tagIds: [9, 5, 11],
    });

    expect(uploadBody(1).getAll('tags').sort()).toEqual(['11', '5', '9']);
  });

  it('adds the filter tag when no extra tags are given', async () => {
    mockFetch.mockResolvedValueOnce(json(TAGS)).mockResolvedValueOnce(json('task-1'));

    await paperlessService.uploadDocument(BASE_URL, TOKEN, { ...INPUT, filterTagName: 'house' });

    expect(uploadBody(1).getAll('tags')).toEqual(['5']);
  });

  it('sends correspondent and document_type when given', async () => {
    mockFetch.mockResolvedValueOnce(json('task-1'));

    await paperlessService.uploadDocument(BASE_URL, TOKEN, {
      ...INPUT,
      correspondentId: 3,
      documentTypeId: 8,
    });

    const body = uploadBody(0);
    expect(body.get('correspondent')).toBe('3');
    expect(body.get('document_type')).toBe('8');
  });

  it('leaves the request unchanged when no metadata is given', async () => {
    mockFetch.mockResolvedValueOnce(json('task-1'));

    await paperlessService.uploadDocument(BASE_URL, TOKEN, INPUT);

    const body = uploadBody(0);
    expect(body.has('tags')).toBe(false);
    expect(body.has('correspondent')).toBe(false);
    expect(body.has('document_type')).toBe(false);
    expect([...body.keys()].sort()).toEqual(['document', 'title']);
  });

  it('passes the abort signal to the upload request', async () => {
    mockFetch.mockResolvedValueOnce(json('task-1'));
    const ctrl = new AbortController();

    await paperlessService.uploadDocument(BASE_URL, TOKEN, { ...INPUT, signal: ctrl.signal });

    expect(mockFetch.mock.calls[0]![1]!.signal).toBe(ctrl.signal);
  });

  it('rejects a non-string task id', async () => {
    mockFetch.mockResolvedValueOnce(json({ id: 1 }));

    await expect(paperlessService.uploadDocument(BASE_URL, TOKEN, INPUT)).rejects.toMatchObject({
      code: 'PAPERLESS_ERROR',
      statusCode: 502,
    });
  });
});

describe('requireFilterTagId() / assertDocumentReadable() signal', () => {
  it('passes the signal on to the tag lookup', async () => {
    mockFetch.mockResolvedValueOnce(json(TAGS));
    const ctrl = new AbortController();

    const id = await paperlessService.requireFilterTagId(BASE_URL, TOKEN, 'house', {
      signal: ctrl.signal,
    });

    expect(id).toBe(5);
    expect(mockFetch.mock.calls[0]![1]!.signal).toBe(ctrl.signal);
  });

  it('passes the signal on to the document metadata read', async () => {
    mockFetch.mockResolvedValueOnce(json(TAGS)).mockResolvedValueOnce(json({ id: 7, tags: [5] }));
    const ctrl = new AbortController();

    await paperlessService.assertDocumentReadable(BASE_URL, TOKEN, 7, 'house', {
      signal: ctrl.signal,
    });

    expect(mockFetch.mock.calls[1]![1]!.signal).toBe(ctrl.signal);
  });
});

describe('fetchDocumentPreviewBytes()', () => {
  it('returns the bytes and refuses redirects', async () => {
    mockFetch.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));

    const bytes = await paperlessService.fetchDocumentPreviewBytes(BASE_URL, TOKEN, 7, {
      maxBytes: 100,
    });

    expect([...bytes]).toEqual([1, 2, 3]);
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toBe(`${BASE_URL}/api/documents/7/preview/`);
    expect(init!.redirect).toBe('error');
    expect((init!.headers as Record<string, string>).Authorization).toBe(`Token ${TOKEN}`);
  });

  it('joins several chunks in order', async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array([1, 2]));
            c.enqueue(new Uint8Array([3]));
            c.close();
          },
        }),
      ),
    );

    const bytes = await paperlessService.fetchDocumentPreviewBytes(BASE_URL, TOKEN, 7, {
      maxBytes: 100,
    });

    expect([...bytes]).toEqual([1, 2, 3]);
  });

  it('returns an empty array for an empty body without a stream', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: { get: () => null },
      body: null,
    } as unknown as Response);

    const bytes = await paperlessService.fetchDocumentPreviewBytes(BASE_URL, TOKEN, 7, {
      maxBytes: 100,
    });

    expect(bytes.byteLength).toBe(0);
  });

  it('maps a redirect (fetch error) to PAPERLESS_UNREACHABLE', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('unexpected redirect'));

    await expect(
      paperlessService.fetchDocumentPreviewBytes(BASE_URL, TOKEN, 7, { maxBytes: 100 }),
    ).rejects.toMatchObject({ code: 'PAPERLESS_UNREACHABLE', statusCode: 502 });
  });

  it('maps 404 to NOT_FOUND and other non-2xx to PAPERLESS_ERROR', async () => {
    mockFetch
      .mockResolvedValueOnce(new Response('', { status: 404 }))
      .mockResolvedValueOnce(new Response('', { status: 500 }));

    await expect(
      paperlessService.fetchDocumentPreviewBytes(BASE_URL, TOKEN, 7, { maxBytes: 100 }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
    await expect(
      paperlessService.fetchDocumentPreviewBytes(BASE_URL, TOKEN, 7, { maxBytes: 100 }),
    ).rejects.toMatchObject({ code: 'PAPERLESS_ERROR', statusCode: 502 });
  });

  it('rejects with PAYLOAD_TOO_LARGE on a declared Content-Length over the cap', async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(new Uint8Array(10), { headers: { 'content-length': '101' } }),
    );

    await expect(
      paperlessService.fetchDocumentPreviewBytes(BASE_URL, TOKEN, 7, { maxBytes: 100 }),
    ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE', statusCode: 413 });
  });

  it('stops reading and rejects when the streamed body passes the cap', async () => {
    let cancelled = false;
    let pulls = 0;
    mockFetch.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          pull(c) {
            pulls++;
            if (pulls > 20) c.close();
            else c.enqueue(new Uint8Array(60));
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
    );

    await expect(
      paperlessService.fetchDocumentPreviewBytes(BASE_URL, TOKEN, 7, { maxBytes: 100 }),
    ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE', statusCode: 413 });
    await new Promise((r) => setTimeout(r, 0));
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThan(10);
  });

  it('maps a stream read error to PAPERLESS_UNREACHABLE', async () => {
    mockFetch.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(c) {
            c.error(new Error('socket hang up'));
          },
        }),
      ),
    );

    await expect(
      paperlessService.fetchDocumentPreviewBytes(BASE_URL, TOKEN, 7, { maxBytes: 100 }),
    ).rejects.toMatchObject({ code: 'PAPERLESS_UNREACHABLE', statusCode: 502 });
  });
});

describe('assertPaperlessMetadataIds()', () => {
  const OPTS = { timeoutMs: 5000 };

  it('does nothing and sends no request when no ids are given', async () => {
    await paperlessService.assertPaperlessMetadataIds(BASE_URL, TOKEN, {}, OPTS);

    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('checks each tag, the correspondent and the document type on their own endpoints', async () => {
    mockFetch.mockImplementation(async () => json({ id: 1 }));

    await paperlessService.assertPaperlessMetadataIds(
      BASE_URL,
      TOKEN,
      { tagIds: [3, 4], correspondentId: 6, documentTypeId: 8 },
      OPTS,
    );

    expect(mockFetch.mock.calls.map(([u]) => String(u))).toEqual([
      `${BASE_URL}/api/tags/3/`,
      `${BASE_URL}/api/tags/4/`,
      `${BASE_URL}/api/correspondents/6/`,
      `${BASE_URL}/api/document_types/8/`,
    ]);
    for (const [, init] of mockFetch.mock.calls) expect(init!.redirect).toBe('error');
  });

  it.each([
    ['tags', { tagIds: [3, 99] }, 99, '/api/tags/99/'],
    ['correspondent', { correspondentId: 77 }, 77, '/api/correspondents/77/'],
    ['documentType', { documentTypeId: 55 }, 55, '/api/document_types/55/'],
  ])(
    'answers 400 VALIDATION_ERROR with field and id for an unknown %s',
    async (field, ids, id, path) => {
      mockFetch.mockImplementation(async (input) =>
        String(input).endsWith(path) ? json({}, 404) : json({ id: 1 }),
      );

      await expect(
        paperlessService.assertPaperlessMetadataIds(BASE_URL, TOKEN, ids, OPTS),
      ).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        statusCode: 400,
        details: { field, id },
      });
    },
  );

  it('maps a network failure to 502 PAPERLESS_UNREACHABLE', async () => {
    mockFetch.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    await expect(
      paperlessService.assertPaperlessMetadataIds(BASE_URL, TOKEN, { tagIds: [3] }, OPTS),
    ).rejects.toMatchObject({ code: 'PAPERLESS_UNREACHABLE', statusCode: 502 });
  });

  it('maps another non-2xx status to 502 PAPERLESS_ERROR', async () => {
    mockFetch.mockResolvedValueOnce(json({}, 500));

    await expect(
      paperlessService.assertPaperlessMetadataIds(BASE_URL, TOKEN, { tagIds: [3] }, OPTS),
    ).rejects.toMatchObject({ code: 'PAPERLESS_ERROR', statusCode: 502 });
  });

  it('stops with an unreachable error when the whole-check signal is already aborted', async () => {
    mockFetch.mockImplementation(async (_u, init) => {
      init!.signal!.throwIfAborted();
      return json({});
    });
    const ctrl = new AbortController();
    ctrl.abort();

    await expect(
      paperlessService.assertPaperlessMetadataIds(
        BASE_URL,
        TOKEN,
        { tagIds: [3] },
        { ...OPTS, signal: ctrl.signal },
      ),
    ).rejects.toMatchObject({ code: 'PAPERLESS_UNREACHABLE' });
  });
});

describe('abort signal on every request (#2426 B1)', () => {
  const RAW_DOC = {
    id: 42,
    title: 'Synthetic scan',
    content: null,
    tags: [5],
    created: '2026-01-15',
    added: '2026-01-16T08:30:00Z',
    modified: '2026-01-16T08:30:00Z',
    correspondent: 3,
    document_type: 8,
    archive_serial_number: 7,
    original_file_name: 'scan.pdf',
    page_count: 1,
  };

  it('getDocuments hands the caller signal to every fetch it makes', async () => {
    mockFetch.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/tags/')) return json(TAGS);
      if (url.includes('/api/documents/?')) return json({ count: 1, results: [RAW_DOC] });
      return json({ id: 1, name: 'Synthetic name' });
    });
    const ctrl = new AbortController();
    ctrl.abort();

    const docs = await paperlessService.getDocuments(BASE_URL, TOKEN, [42], 'house', {
      signal: ctrl.signal,
    });

    expect(docs.size).toBe(1);
    const urls = mockFetch.mock.calls.map(([u]) => String(u));
    for (const needle of [
      '/api/tags/?',
      '/api/documents/?',
      '/api/correspondents/3/',
      '/api/document_types/8/',
    ]) {
      expect(urls.some((u) => u.includes(needle))).toBe(true);
    }
    // The filter tag lookup and the tags map are both requests to the tag list.
    expect(urls.filter((u) => u.includes('/api/tags/?')).length).toBeGreaterThanOrEqual(2);
    for (const [url, init] of mockFetch.mock.calls) {
      expect([String(url), init!.signal]).toEqual([String(url), ctrl.signal]);
    }
  });

  it('getDocuments without options sends requests as before (no signal)', async () => {
    mockFetch.mockImplementation(async (input) =>
      String(input).includes('/api/documents/?')
        ? json({ count: 1, results: [{ ...RAW_DOC, correspondent: null, document_type: null }] })
        : json(TAGS),
    );

    const docs = await paperlessService.getDocuments(BASE_URL, TOKEN, [42], 'house');

    expect(docs.size).toBe(1);
    for (const [, init] of mockFetch.mock.calls) expect(init!.signal).toBeUndefined();
  });

  it('uploadDocument gives its filter-tag lookup the upload signal when the tag cache is empty', async () => {
    mockFetch.mockResolvedValueOnce(json(TAGS)).mockResolvedValueOnce(json('task-1'));
    const ctrl = new AbortController();

    await paperlessService.uploadDocument(BASE_URL, TOKEN, {
      ...INPUT,
      filterTagName: 'house',
      signal: ctrl.signal,
    });

    expect(String(mockFetch.mock.calls[0]![0])).toContain('/api/tags/');
    expect(mockFetch.mock.calls[0]![1]!.signal).toBe(ctrl.signal);
    expect(mockFetch.mock.calls[1]![1]!.signal).toBe(ctrl.signal);
  });
});
