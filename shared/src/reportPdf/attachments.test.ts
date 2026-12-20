/**
 * Unit tests for shared/src/reportPdf/attachments.ts (#2161, #2426): acquireAttachments with an
 * injected document fetcher and PDF engine, plus the two document counters. The engine is real
 * pdf-lib (valid bytes load, garbage bytes fail); the fetcher is a jest fake.
 */
import { describe, it, expect, jest } from '@jest/globals';
import { PDFDocument } from 'pdf-lib';
import type { AttachmentCache, FetchReportDocument } from './pipelineTypes.js';
import {
  acquireAttachments,
  countIncludedDocuments,
  countUncachedDocuments,
} from './attachments.js';
import { buildPdf, makeInvoice, makeReport } from './test/fixtures.js';

const engine = { PDFDocument };
const GARBAGE = new Uint8Array([1, 2, 3, 4]);

interface Throws {
  throws: unknown;
}

/** Fetch fake: bytes, `null` (not retrievable) or `{ throws }` per document id. */
function fetcher(
  byId: Record<number, Uint8Array | null | Throws>,
): jest.MockedFunction<FetchReportDocument> {
  return jest.fn<FetchReportDocument>(async (id) => {
    const entry = byId[id];
    if (entry && 'throws' in entry) throw entry.throws;
    return entry ?? null;
  });
}

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

describe('acquireAttachments — fetching and validating', () => {
  it('fetches a valid PDF once, caches it and attaches it with its byte size', async () => {
    const bytes = await buildPdf(2);
    const fetchDocument = fetcher({ 5: bytes });
    const cache: AttachmentCache = new Map();
    const report = makeReport([makeInvoice('a', [5])]);

    const result = await acquireAttachments(report, new Set(['a']), cache, {
      engine,
      fetchDocument,
    });

    expect(fetchDocument).toHaveBeenCalledTimes(1);
    expect(fetchDocument).toHaveBeenCalledWith(5, undefined);
    expect(result.attachments).toEqual([
      {
        key: 'a:5',
        invoiceId: 'a',
        documentId: 5,
        title: 'Document 5',
        vendorName: 'Vendor a',
        invoiceNumber: 'INV-a',
        bytes,
        size: bytes.byteLength,
      },
    ]);
    expect(result.skippedDocuments).toEqual([]);
    expect(result.failedFetches).toEqual([]);
    expect(cache.get(5)).toEqual({ status: 'ok', bytes });
  });

  it('passes the abort signal to the fetcher', async () => {
    const controller = new AbortController();
    const fetchDocument = fetcher({ 5: await buildPdf() });

    await acquireAttachments(makeReport([makeInvoice('a', [5])]), new Set(['a']), new Map(), {
      engine,
      fetchDocument,
      signal: controller.signal,
    });

    expect(fetchDocument).toHaveBeenCalledWith(5, controller.signal);
  });

  it('skips invoices that are not included and invoices without documents', async () => {
    const fetchDocument = fetcher({ 1: await buildPdf(), 2: await buildPdf() });
    const noDocs = makeInvoice('c', []);
    delete (noDocs as { documents?: unknown }).documents;
    const report = makeReport([makeInvoice('a', [1]), makeInvoice('b', [2]), noDocs]);

    const result = await acquireAttachments(report, new Set(['a', 'c']), new Map(), {
      engine,
      fetchDocument,
    });

    expect(fetchDocument).toHaveBeenCalledTimes(1);
    expect(result.attachments.map((a) => a.key)).toEqual(['a:1']);
  });

  it('records a null fetch result as footnoteFetchFailed and as a failed fetch with its context', async () => {
    const fetchDocument = fetcher({ 7: null });
    const report = makeReport([makeInvoice('a', [7])]);

    const result = await acquireAttachments(report, new Set(['a']), new Map(), {
      engine,
      fetchDocument,
    });

    expect(result.attachments).toEqual([]);
    expect(result.skippedDocuments).toEqual([
      {
        invoiceId: 'a',
        documentId: '7',
        reason: 'footnoteFetchFailed',
        vendorName: 'Vendor a',
        invoiceNumber: 'INV-a',
      },
    ]);
    expect(result.failedFetches).toEqual([
      {
        invoiceId: 'a',
        documentId: 7,
        title: 'Document 7',
        vendorName: 'Vendor a',
        invoiceNumber: 'INV-a',
      },
    ]);
  });

  it('treats a non-abort throw from the fetcher like a failed fetch', async () => {
    const fetchDocument = fetcher({ 7: { throws: new Error('network down') } });
    const report = makeReport([makeInvoice('a', [7])]);

    const result = await acquireAttachments(report, new Set(['a']), new Map(), {
      engine,
      fetchDocument,
    });

    expect(result.skippedDocuments.map((s) => s.reason)).toEqual(['footnoteFetchFailed']);
    expect(result.failedFetches.map((f) => f.documentId)).toEqual([7]);
  });

  it('propagates an AbortError thrown by the fetcher', async () => {
    const fetchDocument = fetcher({ 7: { throws: abortError() } });
    const report = makeReport([makeInvoice('a', [7])]);

    await expect(
      acquireAttachments(report, new Set(['a']), new Map(), { engine, fetchDocument }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('records bytes that pdf-lib cannot parse as invalid and caches that verdict', async () => {
    const fetchDocument = fetcher({ 9: GARBAGE });
    const cache: AttachmentCache = new Map();
    const report = makeReport([makeInvoice('a', [9])]);

    const result = await acquireAttachments(report, new Set(['a']), cache, {
      engine,
      fetchDocument,
    });

    expect(result.attachments).toEqual([]);
    expect(result.skippedDocuments.map((s) => s.reason)).toEqual(['footnoteInvalidPdf']);
    expect(result.failedFetches).toEqual([]);
    expect(cache.get(9)).toEqual({ status: 'invalid' });
  });

  it('fetches a document linked to two invoices once and attaches it twice', async () => {
    const bytes = await buildPdf();
    const fetchDocument = fetcher({ 5: bytes });
    const report = makeReport([makeInvoice('a', [5]), makeInvoice('b', [5])]);

    const result = await acquireAttachments(report, new Set(['a', 'b']), new Map(), {
      engine,
      fetchDocument,
    });

    expect(fetchDocument).toHaveBeenCalledTimes(1);
    expect(result.attachments.map((a) => a.key)).toEqual(['a:5', 'b:5']);
    expect(result.attachments.every((a) => a.bytes === bytes)).toBe(true);
  });

  it('does not refetch a document that already failed in this run but reports it for each invoice', async () => {
    const fetchDocument = fetcher({ 5: null });
    const report = makeReport([makeInvoice('a', [5]), makeInvoice('b', [5])]);

    const result = await acquireAttachments(report, new Set(['a', 'b']), new Map(), {
      engine,
      fetchDocument,
    });

    expect(fetchDocument).toHaveBeenCalledTimes(1);
    expect(result.skippedDocuments.map((s) => `${s.invoiceId}:${s.reason}`)).toEqual([
      'a:footnoteFetchFailed',
      'b:footnoteFetchFailed',
    ]);
    expect(result.failedFetches.map((f) => f.invoiceId)).toEqual(['a', 'b']);
  });
});

describe('acquireAttachments — cache, skipFetch and progress', () => {
  it('uses a cached ok document without fetching or re-validating it', async () => {
    const bytes = await buildPdf(3);
    const fetchDocument = fetcher({});
    const cache: AttachmentCache = new Map([[8, { status: 'ok', bytes }]]);
    const loadSpy = jest.spyOn(PDFDocument, 'load');
    loadSpy.mockClear();

    const result = await acquireAttachments(
      makeReport([makeInvoice('a', [8])]),
      new Set(['a']),
      cache,
      { engine, fetchDocument },
    );

    expect(fetchDocument).not.toHaveBeenCalled();
    expect(loadSpy).not.toHaveBeenCalled();
    loadSpy.mockRestore();
    expect(result.attachments).toHaveLength(1);
    expect(result.attachments[0]?.bytes).toBe(bytes);
    expect(result.attachments[0]?.size).toBe(bytes.byteLength);
  });

  it('reports a cached invalid document as footnoteInvalidPdf without fetching', async () => {
    const fetchDocument = fetcher({});
    const cache: AttachmentCache = new Map([[8, { status: 'invalid' }]]);

    const result = await acquireAttachments(
      makeReport([makeInvoice('a', [8])]),
      new Set(['a']),
      cache,
      { engine, fetchDocument },
    );

    expect(fetchDocument).not.toHaveBeenCalled();
    expect(result.attachments).toEqual([]);
    expect(result.skippedDocuments.map((s) => s.reason)).toEqual(['footnoteInvalidPdf']);
    expect(result.failedFetches).toEqual([]);
  });

  it('skips a document in skipFetch as footnoteFetchFailed without fetching and without a failed-fetch entry', async () => {
    const fetchDocument = fetcher({ 8: await buildPdf() });

    const result = await acquireAttachments(
      makeReport([makeInvoice('a', [8])]),
      new Set(['a']),
      new Map(),
      { engine, fetchDocument, skipFetch: new Set([8]) },
    );

    expect(fetchDocument).not.toHaveBeenCalled();
    expect(result.skippedDocuments.map((s) => s.reason)).toEqual(['footnoteFetchFailed']);
    expect(result.failedFetches).toEqual([]);
  });

  it('prefers a cached ok document over skipFetch', async () => {
    const bytes = await buildPdf();
    const cache: AttachmentCache = new Map([[8, { status: 'ok', bytes }]]);

    const result = await acquireAttachments(
      makeReport([makeInvoice('a', [8])]),
      new Set(['a']),
      cache,
      { engine, fetchDocument: fetcher({}), skipFetch: new Set([8]) },
    );

    expect(result.attachments).toHaveLength(1);
    expect(result.skippedDocuments).toEqual([]);
  });

  it('reports progress after every document including cached, skipped and failed ones', async () => {
    const good = await buildPdf();
    const fetchDocument = fetcher({ 1: good, 3: null });
    const cache: AttachmentCache = new Map([[2, { status: 'invalid' }]]);
    const report = makeReport([makeInvoice('a', [1, 2]), makeInvoice('b', [3, 4])]);
    const onProgress = jest.fn<(done: number, total: number) => void>();

    await acquireAttachments(report, new Set(['a', 'b']), cache, {
      engine,
      fetchDocument,
      skipFetch: new Set([4]),
      onProgress,
    });

    expect(onProgress.mock.calls).toEqual([
      [1, 4],
      [2, 4],
      [3, 4],
      [4, 4],
    ]);
  });

  it('does not report progress when there are no documents', async () => {
    const onProgress = jest.fn();

    const result = await acquireAttachments(
      makeReport([makeInvoice('a', [])]),
      new Set(['a']),
      new Map(),
      { engine, fetchDocument: fetcher({}), onProgress },
    );

    expect(result).toEqual({ attachments: [], skippedDocuments: [], failedFetches: [] });
    expect(onProgress).not.toHaveBeenCalled();
  });
});

describe('acquireAttachments — abort', () => {
  it('throws an AbortError before fetching when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchDocument = fetcher({ 1: await buildPdf() });

    await expect(
      acquireAttachments(makeReport([makeInvoice('a', [1])]), new Set(['a']), new Map(), {
        engine,
        fetchDocument,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchDocument).not.toHaveBeenCalled();
  });

  it('stops before the next document when the signal aborts after the first', async () => {
    const controller = new AbortController();
    const good = await buildPdf();
    const fetchDocument = jest.fn<FetchReportDocument>(async () => {
      controller.abort();
      return good;
    });
    const report = makeReport([makeInvoice('a', [1, 2])]);

    await expect(
      acquireAttachments(report, new Set(['a']), new Map(), {
        engine,
        fetchDocument,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchDocument).toHaveBeenCalledTimes(1);
  });
});

describe('countIncludedDocuments / countUncachedDocuments', () => {
  const noDocs = makeInvoice('c', []);
  delete (noDocs as { documents?: unknown }).documents;
  const report = makeReport([makeInvoice('a', [1, 2]), makeInvoice('b', [2, 3]), noDocs]);

  it('counts the (invoice, document) pairs of the included invoices only', () => {
    expect(countIncludedDocuments(report, new Set(['a', 'b', 'c']))).toBe(4);
    expect(countIncludedDocuments(report, new Set(['b']))).toBe(2);
    expect(countIncludedDocuments(report, new Set())).toBe(0);
  });

  it('counts only the pairs whose document is not cached, per pair rather than per document', () => {
    const cache: AttachmentCache = new Map([[2, { status: 'invalid' }]]);

    expect(countUncachedDocuments(report, new Set(['a', 'b', 'c']), new Map())).toBe(4);
    expect(countUncachedDocuments(report, new Set(['a', 'b', 'c']), cache)).toBe(2);
    expect(countUncachedDocuments(report, new Set(['b']), cache)).toBe(1);
    expect(countUncachedDocuments(report, new Set(['c']), cache)).toBe(0);
  });
});
