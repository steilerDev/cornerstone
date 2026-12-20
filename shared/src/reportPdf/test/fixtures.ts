/**
 * Shared fixtures for the report pipeline tests (renderReport, renderReportParts, attachments and
 * the client equivalence test). Synthetic data only. The PDF engine is a fake whose text PDF comes
 * from real pdf-lib, so merged page counts and byte sizes are real while no pdfmake is needed.
 */
import { jest } from '@jest/globals';
import { PDFDocument } from 'pdf-lib';
import type { TDocumentDefinitions } from 'pdfmake/interfaces';
import type {
  SourceReportInvoice,
  SourceReportResponse,
  SourceReportDocument,
} from '../../types/sourceReport.js';
import { buildReportContent } from '../buildReportContent.js';
import type { ReportContent } from '../contentTypes.js';
import type { ReportT } from '../reportFormatters.js';
import { createReportFormatters } from '../reportFormatters.js';
import type { ReportAttachment, ReportPdfEngine } from '../pipelineTypes.js';

/** A translator that echoes the key (and the interpolation values), as the existing tests do. */
export const echoT = ((key: string, opts?: Record<string, unknown>) =>
  opts ? `${key}::${JSON.stringify(opts)}` : key) as unknown as ReportT;

/** Deterministic printable noise: deflate cannot shrink it much, so sizes track `length`. */
function noise(length: number): string {
  let seed = 12345;
  let out = '';
  for (let i = 0; i < length; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    out += String.fromCharCode(33 + (seed % 90));
  }
  return out;
}

/**
 * A real PDF with `pages` pages. `padBytes` draws that many characters of noise on every page
 * (pdf-lib copies the content stream on merge, so the size survives `copyPages`).
 */
export async function buildPdf(pages = 1, padBytes = 0): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([200 + i, 200]);
    if (padBytes > 0) page.drawText(noise(padBytes));
  }
  return doc.save();
}

export interface FakeEngine extends ReportPdfEngine {
  /** Every definition handed to `renderDocument`, in call order. */
  definitions: TDocumentDefinitions[];
  renderDocument: jest.MockedFunction<ReportPdfEngine['renderDocument']>;
}

/** Engine whose `renderDocument` returns a real `textPages`-page PDF of about `textPad` bytes. */
export function makeEngine(textPages = 1, textPad = 0): FakeEngine {
  const definitions: TDocumentDefinitions[] = [];
  const renderDocument = jest.fn<ReportPdfEngine['renderDocument']>(async (definition) => {
    definitions.push(definition);
    return buildPdf(textPages, textPad);
  });
  return { definitions, renderDocument, PDFDocument };
}

export function makeInvoice(
  invoiceId: string,
  documentIds: number[] = [],
  overrides: Partial<SourceReportInvoice> = {},
): SourceReportInvoice {
  const documents: SourceReportDocument[] = documentIds.map((documentId) => ({
    documentId,
    archiveSerialNumber: null,
    title: `Document ${documentId}`,
    attachmentType: null,
  }));
  return {
    invoiceId,
    vendorId: `vend-${invoiceId}`,
    vendorName: `Vendor ${invoiceId}`,
    invoiceNumber: `INV-${invoiceId}`,
    date: '2026-01-10',
    status: 'pending',
    invoiceAmount: 1000,
    allocatedAmount: 1000,
    lineKind: 'invoice',
    isSplit: false,
    splitKind: null,
    documents,
    budgetLinesForSource: [],
    depositsVisibleToSource: [],
    ...overrides,
  };
}

export function makeReport(invoices: SourceReportInvoice[]): SourceReportResponse {
  return {
    type: 'claim',
    source: {
      id: 'src-1',
      name: 'Home Loan',
      sourceType: 'bank_loan',
      reference: null,
      contactAddress: null,
    },
    invoices,
    totalAmount: invoices.reduce((sum, inv) => sum + inv.allocatedAmount, 0),
    unallocatedInvoices: [],
    generatedAt: '2026-01-15T00:00:00.000Z',
  };
}

/** Report content built by the real builder with the echo translator and en-US formatters. */
export function makeContent(
  report: SourceReportResponse,
  options: { cover?: boolean; partTexts?: boolean } = {},
): ReportContent {
  const ids = new Set(report.invoices.map((inv) => inv.invoiceId));
  return buildReportContent(report, ids, 'claim', echoT, createReportFormatters('en', 'EUR'), {
    includeCoverLetter: options.cover ?? false,
    household: options.cover
      ? { householdName: 'The Smiths', householdAddress: '1 Main St', entriesLanguage: 'en' }
      : null,
    user: options.cover ? { displayName: 'Jane Doe' } : null,
    includePartTexts: options.partTexts ?? false,
    today: '2026-12-20',
  });
}

export async function makeAttachment(
  invoiceId: string,
  documentId: number,
  padBytes: number,
  pages = 1,
): Promise<ReportAttachment> {
  const bytes = await buildPdf(pages, padBytes);
  return {
    key: `${invoiceId}:${documentId}`,
    invoiceId,
    documentId,
    title: `Document ${documentId}`,
    vendorName: `Vendor ${invoiceId}`,
    invoiceNumber: `INV-${invoiceId}`,
    bytes,
    size: bytes.byteLength,
  };
}

/** Page widths of a PDF in order — the fixture encodes the source in `200 + pageIndex`. */
export async function pageWidths(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => Math.round(p.getWidth()));
}
