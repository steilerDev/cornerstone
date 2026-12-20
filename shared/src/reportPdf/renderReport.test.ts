/**
 * Unit tests for shared/src/reportPdf/renderReport.ts (#2426): the single-PDF pipeline with an
 * injected engine and document fetcher. The engine is a fake whose text PDF is a real pdf-lib
 * document and whose `PDFDocument` is the real pdf-lib class, so merged page counts and appendix
 * order are real. The content builders run for real; assertions on the pdfmake definition look
 * at what the engine received.
 */
import { describe, it, expect, jest } from '@jest/globals';
import { PDFDocument } from 'pdf-lib';
import type { FetchReportDocument, ReportPdfEngine } from './pipelineTypes.js';
import { renderReportPdf } from './renderReport.js';
import {
  buildPdf,
  makeContent,
  makeEngine,
  makeInvoice,
  makeReport,
  pageWidths,
} from './test/fixtures.js';

interface Throws {
  throws: unknown;
}

function fetcher(
  byId: Record<number, Uint8Array | null | Throws>,
): jest.MockedFunction<FetchReportDocument> {
  return jest.fn<FetchReportDocument>(async (id) => {
    const entry = byId[id];
    if (entry && 'throws' in entry) throw entry.throws;
    return entry ?? null;
  });
}

const GARBAGE = new Uint8Array([9, 9, 9]);

describe('renderReportPdf — without attachments', () => {
  it('returns the engine bytes untouched and never fetches when attachDocuments is off', async () => {
    const report = makeReport([makeInvoice('a', [1])]);
    const engine = makeEngine();
    const fetchDocument = fetcher({ 1: await buildPdf() });

    const result = await renderReportPdf({
      report,
      includedInvoiceIds: new Set(['a']),
      content: makeContent(report),
      options: { attachDocuments: false },
      engine,
      fetchDocument,
    });

    expect(fetchDocument).not.toHaveBeenCalled();
    expect(engine.renderDocument).toHaveBeenCalledTimes(1);
    expect(result.skippedDocuments).toEqual([]);
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
  });

  it('renders the A4 document definition with the report content', async () => {
    const report = makeReport([makeInvoice('a')]);
    const content = makeContent(report);
    const engine = makeEngine();

    await renderReportPdf({
      report,
      includedInvoiceIds: new Set(['a']),
      content,
      options: { attachDocuments: false },
      engine,
      fetchDocument: fetcher({}),
    });

    const definition = engine.definitions[0]!;
    expect(definition.pageSize).toBe('A4');
    expect(JSON.stringify(definition.content)).toContain(content.tableTitle);
  });

  it('prepends the cover letter only when the content carries one', async () => {
    const report = makeReport([makeInvoice('a')]);
    const plain = makeEngine();
    const withLetter = makeEngine();
    const base = {
      report,
      includedInvoiceIds: new Set(['a']),
      options: { attachDocuments: false },
      fetchDocument: fetcher({}),
    };

    await renderReportPdf({ ...base, content: makeContent(report), engine: plain });
    await renderReportPdf({
      ...base,
      content: makeContent(report, { cover: true }),
      engine: withLetter,
    });

    const plainNodes = (plain.definitions[0]!.content as unknown[]).length;
    const letterNodes = (withLetter.definitions[0]!.content as unknown[]).length;
    expect(letterNodes).toBeGreaterThan(plainNodes);
    expect(JSON.stringify(withLetter.definitions[0]!.content)).toContain('Jane Doe');
  });

  it('hides the columns named in options.hiddenColumns', async () => {
    const report = makeReport([makeInvoice('a')]);
    const content = makeContent(report);
    const shown = makeEngine();
    const hidden = makeEngine();
    const base = {
      report,
      includedInvoiceIds: new Set(['a']),
      content,
      fetchDocument: fetcher({}),
    };

    await renderReportPdf({ ...base, options: { attachDocuments: false }, engine: shown });
    await renderReportPdf({
      ...base,
      options: { attachDocuments: false, hiddenColumns: new Set(['invoiceNumber'] as const) },
      engine: hidden,
    });

    expect(JSON.stringify(hidden.definitions[0]!.content)).not.toBe(
      JSON.stringify(shown.definitions[0]!.content),
    );
  });
});

describe('renderReportPdf — attaching invoice documents', () => {
  it('appends every valid document after the text pages, in invoice then document order', async () => {
    // Fixture pages are 200+index points wide: a one-page PDF is 200 wide, a two-page one 200, 201.
    const docs = { 1: await buildPdf(1), 2: await buildPdf(2), 3: await buildPdf(1) };
    const report = makeReport([makeInvoice('a', [1, 2]), makeInvoice('b', [3])]);
    const engine = makeEngine(2);
    const fetchDocument = fetcher(docs);

    const result = await renderReportPdf({
      report,
      includedInvoiceIds: new Set(['a', 'b']),
      content: makeContent(report),
      options: { attachDocuments: true },
      engine,
      fetchDocument,
    });

    expect(fetchDocument.mock.calls.map((c) => c[0])).toEqual([1, 2, 3]);
    expect(result.skippedDocuments).toEqual([]);
    // 2 text pages (200, 201) + doc 1 (200) + doc 2 (200, 201) + doc 3 (200)
    expect(await pageWidths(result.bytes)).toEqual([200, 201, 200, 200, 201, 200]);
  });

  it('follows the order of report.invoices, not the order of the included id set', async () => {
    const report = makeReport([makeInvoice('a', [1]), makeInvoice('b', [2])]);
    const engine = makeEngine(1);
    const result = await renderReportPdf({
      report,
      includedInvoiceIds: new Set(['b', 'a']),
      content: makeContent(report),
      options: { attachDocuments: true },
      engine,
      fetchDocument: fetcher({ 1: await buildPdf(1), 2: await buildPdf(3) }),
    });

    expect(await pageWidths(result.bytes)).toEqual([200, 200, 200, 201, 202]);
  });

  it('does not fetch documents of invoices that are not included or have no documents', async () => {
    const report = makeReport([makeInvoice('a', [1]), makeInvoice('b', [2]), makeInvoice('c', [])]);
    const fetchDocument = fetcher({ 1: await buildPdf(), 2: await buildPdf() });

    const result = await renderReportPdf({
      report,
      includedInvoiceIds: new Set(['a', 'c']),
      content: makeContent(report),
      options: { attachDocuments: true },
      engine: makeEngine(),
      fetchDocument,
    });

    expect(fetchDocument.mock.calls.map((c) => c[0])).toEqual([1]);
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(2);
  });

  it('records a null fetch as footnoteFetchFailed and keeps the text PDF when nothing else attaches', async () => {
    const report = makeReport([makeInvoice('a', [1])]);
    const engine = makeEngine();

    const result = await renderReportPdf({
      report,
      includedInvoiceIds: new Set(['a']),
      content: makeContent(report),
      options: { attachDocuments: true },
      engine,
      fetchDocument: fetcher({ 1: null }),
    });

    expect(result.skippedDocuments).toEqual([
      {
        invoiceId: 'a',
        documentId: '1',
        reason: 'footnoteFetchFailed',
        vendorName: 'Vendor a',
        invoiceNumber: 'INV-a',
      },
    ]);
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
  });

  it('records a throwing fetcher as footnoteFetchFailed and still attaches the other documents', async () => {
    const report = makeReport([makeInvoice('a', [1, 2])]);

    const result = await renderReportPdf({
      report,
      includedInvoiceIds: new Set(['a']),
      content: makeContent(report),
      options: { attachDocuments: true },
      engine: makeEngine(),
      fetchDocument: fetcher({ 1: { throws: new Error('boom') }, 2: await buildPdf(2) }),
    });

    expect(result.skippedDocuments.map((s) => `${s.documentId}:${s.reason}`)).toEqual([
      '1:footnoteFetchFailed',
    ]);
    expect(await pageWidths(result.bytes)).toEqual([200, 200, 201]);
  });

  it('propagates an AbortError from the fetcher and renders nothing after it', async () => {
    const report = makeReport([makeInvoice('a', [1, 2, 3])]);
    const engine = makeEngine();
    const fetchDocument = fetcher({
      1: await buildPdf(1),
      2: { throws: new DOMException('Aborted', 'AbortError') },
      3: await buildPdf(1),
    });
    let rendersAtAbort = -1;
    const inner = fetchDocument.getMockImplementation()!;
    fetchDocument.mockImplementation(async (id, signal) => {
      if (id === 2) rendersAtAbort = engine.renderDocument.mock.calls.length;
      return inner(id, signal);
    });

    await expect(
      renderReportPdf({
        report,
        includedInvoiceIds: new Set(['a']),
        content: makeContent(report),
        options: { attachDocuments: true },
        engine,
        fetchDocument,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(rendersAtAbort).toBeGreaterThanOrEqual(0);
    expect(engine.renderDocument.mock.calls.length).toBe(rendersAtAbort);
    expect(fetchDocument.mock.calls.map((c) => c[0])).toEqual([1, 2]);
  });

  it('still turns any non-abort throw into a skip', async () => {
    const report = makeReport([makeInvoice('a', [1])]);

    const result = await renderReportPdf({
      report,
      includedInvoiceIds: new Set(['a']),
      content: makeContent(report),
      options: { attachDocuments: true },
      engine: makeEngine(),
      fetchDocument: fetcher({ 1: { throws: new DOMException('t', 'TimeoutError') } }),
    });

    expect(result.skippedDocuments.map((s) => s.reason)).toEqual(['footnoteFetchFailed']);
  });

  it('records bytes pdf-lib cannot parse as footnoteInvalidPdf', async () => {
    const report = makeReport([makeInvoice('a', [1, 2])]);

    const result = await renderReportPdf({
      report,
      includedInvoiceIds: new Set(['a']),
      content: makeContent(report),
      options: { attachDocuments: true },
      engine: makeEngine(),
      fetchDocument: fetcher({ 1: GARBAGE, 2: await buildPdf(1) }),
    });

    expect(result.skippedDocuments.map((s) => `${s.documentId}:${s.reason}`)).toEqual([
      '1:footnoteInvalidPdf',
    ]);
    expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(2);
  });

  it('tells the overview which documents were skipped so it can footnote them', async () => {
    const report = makeReport([makeInvoice('a', [1])]);
    const content = makeContent(report);
    const skipped = makeEngine();
    const clean = makeEngine();
    const base = {
      report,
      includedInvoiceIds: new Set(['a']),
      content,
      options: { attachDocuments: true },
    };

    await renderReportPdf({ ...base, engine: skipped, fetchDocument: fetcher({ 1: null }) });
    await renderReportPdf({
      ...base,
      engine: clean,
      fetchDocument: fetcher({ 1: await buildPdf() }),
    });

    expect(JSON.stringify(skipped.definitions[0]!.content)).not.toBe(
      JSON.stringify(clean.definitions[0]!.content),
    );
    expect(JSON.stringify(skipped.definitions[0]!.content)).toContain(
      content.labels.skipReasonLabels.footnoteFetchFailed,
    );
  });

  it('records a document that parsed at fetch time but fails at merge time and drops only its pages', async () => {
    const report = makeReport([makeInvoice('a', [1, 2])]);
    const doc1 = await buildPdf(1);
    const doc2 = await buildPdf(2);
    const loadsByBytes = new Map<Uint8Array, number>();
    const flakyEngine: ReportPdfEngine = {
      ...makeEngine(),
      PDFDocument: {
        create: () => PDFDocument.create(),
        // The second load of document 1 (the merge step) fails.
        load: async (bytes: Uint8Array) => {
          const n = (loadsByBytes.get(bytes) ?? 0) + 1;
          loadsByBytes.set(bytes, n);
          if (bytes === doc1 && n === 2) throw new Error('corrupted on merge');
          return PDFDocument.load(bytes);
        },
      } as unknown as typeof PDFDocument,
    };

    const result = await renderReportPdf({
      report,
      includedInvoiceIds: new Set(['a']),
      content: makeContent(report),
      options: { attachDocuments: true },
      engine: flakyEngine,
      fetchDocument: fetcher({ 1: doc1, 2: doc2 }),
    });

    expect(result.skippedDocuments.map((s) => `${s.documentId}:${s.reason}`)).toEqual([
      '1:footnoteInvalidPdf',
    ]);
    // text page + document 2 only
    expect(await pageWidths(result.bytes)).toEqual([200, 200, 201]);
  });
  it('treats an invoice without a documents array as having nothing to attach', async () => {
    const content = makeContent(makeReport([makeInvoice('a', [])]));
    const bare = makeInvoice('a', []);
    delete (bare as { documents?: unknown }).documents;
    const report = makeReport([bare]);
    const fetchDocument = fetcher({});

    const result = await renderReportPdf({
      report,
      includedInvoiceIds: new Set(['a']),
      content,
      options: { attachDocuments: true },
      engine: makeEngine(),
      fetchDocument,
    });

    expect(fetchDocument).not.toHaveBeenCalled();
    expect(result.skippedDocuments).toEqual([]);
  });

  it('records every skipped document of one invoice, in document order', async () => {
    const report = makeReport([makeInvoice('a', [1, 2])]);

    const result = await renderReportPdf({
      report,
      includedInvoiceIds: new Set(['a']),
      content: makeContent(report),
      options: { attachDocuments: true },
      engine: makeEngine(),
      fetchDocument: fetcher({ 1: null, 2: GARBAGE }),
    });

    expect(result.skippedDocuments.map((s) => `${s.documentId}:${s.reason}`)).toEqual([
      '1:footnoteFetchFailed',
      '2:footnoteInvalidPdf',
    ]);
  });
});
