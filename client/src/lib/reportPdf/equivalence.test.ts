/**
 * Equivalence of the client wrapper path and the shared builders (#2426, AC "wizard behaviour and
 * PDF output unchanged"). For one synthetic report, `generateReportPdf` (client wrapper: engine
 * from `loadReportPdfEngine`, fetcher from `fetchPreviewDocument`, Blob out) and a direct
 * `renderReportPdf` call with the same engine and a plain fetcher must produce PDFs with the same
 * page count, the same per-page text and the same appended pages.
 *
 * Real pdfmake and pdf-lib run (no mocks). The per-page text is read the way realRender.test.ts
 * reads layout: pdfmake records `.positions[].pageNumber` on every rendered node of the definition
 * it was given, so the definition captured from `createPdf` carries the text of each page.
 */
import { describe, it, expect, jest, beforeAll, afterEach } from '@jest/globals';
import { PDFDocument } from 'pdf-lib';
import type { SourceReportInvoice, SourceReportResponse } from '@cornerstone/shared';
import {
  buildReportContent,
  createReportFormatters,
  renderReportPdf,
} from '@cornerstone/shared/reportPdf';
import type { ReportContent } from '@cornerstone/shared/reportPdf';
import { generateReportPdf } from './merge.js';
import { loadReportPdfEngine } from './engine.js';
import { loadPdfLibs } from './loader.js';

beforeAll(() => {
  // jsdom's Blob lacks .arrayBuffer() (see merge.test.ts); real browsers have it.
  if (typeof Blob.prototype.arrayBuffer !== 'function') {
    Blob.prototype.arrayBuffer = function (this: Blob): Promise<ArrayBuffer> {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(this);
      });
    };
  }
});

afterEach(() => {
  jest.restoreAllMocks();
});

const echoT = ((key: string, opts?: Record<string, unknown>) =>
  opts ? `${key}::${JSON.stringify(opts)}` : key) as unknown as Parameters<
  typeof buildReportContent
>[3];

function invoice(id: string, documentIds: number[]): SourceReportInvoice {
  return {
    invoiceId: id,
    vendorId: `vend-${id}`,
    vendorName: `Vendor ${id}`,
    invoiceNumber: `INV-${id}`,
    date: '2026-01-10',
    status: 'pending',
    invoiceAmount: 1000,
    allocatedAmount: 1000,
    lineKind: 'invoice',
    isSplit: false,
    splitKind: null,
    documents: documentIds.map((documentId) => ({
      documentId,
      archiveSerialNumber: null,
      title: `Document ${documentId}`,
      attachmentType: null,
    })),
    budgetLinesForSource: [],
    depositsVisibleToSource: [],
  };
}

const report: SourceReportResponse = {
  type: 'claim',
  source: {
    id: 'src-1',
    name: 'Home Loan',
    sourceType: 'bank_loan',
    reference: 'REF-1',
    contactAddress: null,
  },
  invoices: [invoice('a', [1]), invoice('b', [2, 3]), invoice('c', [])],
  totalAmount: 3000,
  unallocatedInvoices: [],
  generatedAt: '2026-01-15T00:00:00.000Z',
};
const includedIds = new Set(['a', 'b', 'c']);

function content(): ReportContent {
  return buildReportContent(
    report,
    new Set(includedIds),
    'claim',
    echoT,
    createReportFormatters('en', 'EUR'),
    {
      includeCoverLetter: true,
      household: {
        householdName: 'The Smiths',
        householdAddress: '1 Main St',
        entriesLanguage: 'en',
      },
      user: { displayName: 'Jane Doe' },
      today: '2026-12-20',
    },
  );
}

/** Attachment fixtures: document 3 is not a PDF, so the skip path runs in both pipelines. */
async function attachmentBytes(): Promise<Map<number, Uint8Array>> {
  const make = async (pages: number): Promise<Uint8Array> => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < pages; i++) doc.addPage([200 + i, 300]);
    return doc.save();
  };
  return new Map([
    [1, await make(1)],
    [2, await make(2)],
    [3, new Uint8Array([1, 2, 3])],
  ]);
}

interface PdfNode {
  text?: unknown;
  positions?: { pageNumber: number }[];
  [key: string]: unknown;
}

/** Plain text of a pdfmake `text` value (string, or an array of strings / `{ text }` runs). */
function plainText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(plainText).join('');
  if (value && typeof value === 'object' && 'text' in value) {
    return plainText((value as { text: unknown }).text);
  }
  return '';
}

/** Per-page rendered text of a definition that pdfmake has laid out (`positions` set). */
function textByPage(
  node: unknown,
  pages: Map<number, string[]> = new Map(),
): Map<number, string[]> {
  if (Array.isArray(node)) {
    node.forEach((child) => textByPage(child, pages));
  } else if (node && typeof node === 'object') {
    const n = node as PdfNode;
    const text = plainText(n.text);
    const page = n.positions?.[0]?.pageNumber;
    if (text && page !== undefined) {
      pages.set(page, [...(pages.get(page) ?? []), text]);
    }
    for (const key of ['text', 'stack', 'table', 'body', 'columns', 'ul', 'ol']) {
      const child = n[key];
      if (child && typeof child === 'object') textByPage(child, pages);
    }
  }
  return pages;
}

async function pageWidthsOf(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => Math.round(p.getWidth()));
}

describe('client wrapper vs direct shared call', () => {
  it.each([false, true])(
    'render the same pages and text (attachDocuments: %s)',
    async (attachDocuments) => {
      const { pdfMake } = await loadPdfLibs();
      const createPdf = jest.spyOn(pdfMake, 'createPdf');
      const docs = await attachmentBytes();
      const fetchedIds: number[] = [];
      globalThis.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const id = Number(String(input).match(/documents\/(\d+)\//)![1]);
        fetchedIds.push(id);
        const bytes = docs.get(id)!;
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () =>
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        } as unknown as Response;
      }) as typeof globalThis.fetch;

      // Path 1: the client wrapper (real engine, real fetcher over the stubbed fetch, Blob out)
      const viaWrapper = await generateReportPdf(report, includedIds, content(), {
        attachDocuments,
      });
      const wrapperBytes = new Uint8Array(await viaWrapper.blob.arrayBuffer());
      const wrapperDefinition = createPdf.mock.calls[0]![0];

      // Path 2: the shared function directly, with the same engine and a plain fetcher
      const viaShared = await renderReportPdf({
        report,
        includedInvoiceIds: includedIds,
        content: content(),
        options: { attachDocuments },
        engine: await loadReportPdfEngine(),
        fetchDocument: async (id) => docs.get(id) ?? null,
      });
      const sharedDefinition = createPdf.mock.calls[1]![0];

      expect(viaWrapper.blob.type).toBe('application/pdf');
      expect(viaWrapper.skippedDocuments).toEqual(viaShared.skippedDocuments);
      expect(await pageWidthsOf(wrapperBytes)).toEqual(await pageWidthsOf(viaShared.bytes));

      const wrapperPages = textByPage(wrapperDefinition.content);
      const sharedPages = textByPage(sharedDefinition.content);
      expect(wrapperPages.size).toBeGreaterThanOrEqual(1);
      expect([...wrapperPages.entries()]).toEqual([...sharedPages.entries()]);
      // the text is real report text, not an empty comparison
      const allText = [...wrapperPages.values()].flat().join('\n');
      expect(allText).toContain('Vendor a');
      expect(allText).toContain('Jane Doe');
      expect(wrapperPages.get(1)!.join('\n')).toContain('Jane Doe'); // the cover letter opens the report

      if (attachDocuments) {
        expect(fetchedIds).toEqual([1, 2, 3]);
        // text pages are A4 (595 wide); the appended pages are the fixtures (200, then 200 + 201)
        const widths = await pageWidthsOf(wrapperBytes);
        expect(widths.slice(-3)).toEqual([200, 200, 201]);
        expect(viaWrapper.skippedDocuments.map((s) => s.reason)).toEqual(['footnoteInvalidPdf']);
      } else {
        expect(fetchedIds).toEqual([]);
        expect(viaWrapper.skippedDocuments).toEqual([]);
      }
    },
  );
});
