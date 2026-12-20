/**
 * Unit tests for client/src/lib/reportPdf/engine.ts (#2426): `loadReportPdfEngine` adapts the
 * lazily loaded pdfmake/pdf-lib pair to the shared `ReportPdfEngine` (bytes out, not Blob).
 * `./loader.js` is mocked so no real PDF library loads here (the real render path is covered by
 * equivalence.test.ts and realRender.test.ts).
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type * as EngineModule from './engine.js';

const mockGetBlob = jest.fn<() => Promise<Blob>>();
const mockCreatePdf = jest.fn((_definition: unknown) => ({ getBlob: mockGetBlob }));
const FakePDFDocument = { load: jest.fn(), create: jest.fn() };
const mockLoadPdfLibs = jest.fn(async () => ({
  pdfMake: { createPdf: mockCreatePdf },
  PDFDocument: FakePDFDocument,
}));

jest.unstable_mockModule('./loader.js', () => ({ loadPdfLibs: mockLoadPdfLibs }));

let loadReportPdfEngine: typeof EngineModule.loadReportPdfEngine;

/** jsdom's Blob lacks arrayBuffer(); a blob-shaped stand-in keeps this test about the adapter. */
function blobOf(bytes: number[]): Blob {
  return {
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  } as unknown as Blob;
}

beforeEach(async () => {
  ({ loadReportPdfEngine } = (await import('./engine.js')) as typeof EngineModule);
  mockGetBlob.mockReset();
  mockCreatePdf.mockClear();
  mockLoadPdfLibs.mockClear();
});

describe('loadReportPdfEngine', () => {
  it("loads the PDF libraries once per call and exposes pdf-lib's PDFDocument", async () => {
    const engine = await loadReportPdfEngine();

    expect(mockLoadPdfLibs).toHaveBeenCalledTimes(1);
    expect(engine.PDFDocument).toBe(FakePDFDocument);
  });

  it('renders a definition with pdfmake and returns the PDF as bytes', async () => {
    mockGetBlob.mockResolvedValue(blobOf([37, 80, 68, 70]));
    const engine = await loadReportPdfEngine();
    const definition = { content: [{ text: 'Hello' }] };

    const bytes = await engine.renderDocument(definition);

    expect(mockCreatePdf).toHaveBeenCalledTimes(1);
    expect(mockCreatePdf).toHaveBeenCalledWith(definition);
    expect(Array.from(bytes)).toEqual([37, 80, 68, 70]);
    expect(bytes.byteLength).toBe(4);
  });

  it('passes a pdfmake failure on to the caller', async () => {
    mockGetBlob.mockRejectedValue(new Error('layout failed'));
    const engine = await loadReportPdfEngine();

    await expect(engine.renderDocument({ content: [] })).rejects.toThrow('layout failed');
  });
});
