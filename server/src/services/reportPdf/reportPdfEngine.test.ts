/**
 * Server report PDF engine (#2426): pdfmake Node printer with URL access denied and local file
 * access limited to the four Roboto font files. The report definitions embed images only as data
 * URLs, so a URL or any other local path in a definition is an attack, never a feature.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import type { TDocumentDefinitions } from 'pdfmake/interfaces';
import { FONT_PATHS, _resetReportPdfEngine, getReportPdfEngine } from './reportPdfEngine.js';

/** A 1x1 transparent PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const DEF: TDocumentDefinitions = {
  content: [
    'Synthetic report',
    { text: 'Bold line', bold: true },
    { text: 'Italic', italics: true },
  ],
  defaultStyle: { font: 'Roboto' },
};

describe('reportPdfEngine', () => {
  let warn: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    _resetReportPdfEngine();
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
    _resetReportPdfEngine();
  });

  it('renders a definition to PDF bytes', async () => {
    const bytes = await getReportPdfEngine().renderDocument(DEF);

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(bytes.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it('exposes the pdf-lib PDFDocument class for merging', () => {
    expect(getReportPdfEngine().PDFDocument).toBe(PDFDocument);
  });

  it('returns the same engine until reset, then a new one', () => {
    const a = getReportPdfEngine();

    expect(getReportPdfEngine()).toBe(a);
    _resetReportPdfEngine();
    expect(getReportPdfEngine()).not.toBe(a);
  });

  it('allows exactly the four Roboto TTF files that exist on disk', () => {
    getReportPdfEngine();

    expect(FONT_PATHS.size).toBe(4);
    const names = [...FONT_PATHS].map((p) => p.split('/').pop()).sort();
    expect(names).toEqual([
      'Roboto-Italic.ttf',
      'Roboto-Medium.ttf',
      'Roboto-MediumItalic.ttf',
      'Roboto-Regular.ttf',
    ]);
    for (const path of FONT_PATHS) expect(existsSync(path)).toBe(true);
  });

  it('empties FONT_PATHS on reset', () => {
    getReportPdfEngine();
    _resetReportPdfEngine();

    expect(FONT_PATHS.size).toBe(0);
  });

  it('refuses an image loaded from a URL (SSRF) and never requests it', async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits++;
      res.setHeader('content-type', 'image/png');
      res.end(PNG);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const def: TDocumentDefinitions = {
        images: { logo: `http://127.0.0.1:${port}/logo.png` },
        content: [{ image: 'logo', width: 20 }],
      };

      await expect(getReportPdfEngine().renderDocument(def)).rejects.toThrow();
      expect(hits).toBe(0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('refuses a valid image file on local disk that is not a font file (LFI)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cornerstone-engine-lfi-'));
    const file = join(dir, 'secret.png');
    writeFileSync(file, PNG);
    try {
      const def: TDocumentDefinitions = { content: [{ image: file, width: 20 }] };

      await expect(getReportPdfEngine().renderDocument(def)).rejects.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('renders the same image when it is given as a data URL (the allowed way)', async () => {
    const def: TDocumentDefinitions = {
      content: [{ image: `data:image/png;base64,${PNG.toString('base64')}`, width: 20 }],
    };

    const bytes = await getReportPdfEngine().renderDocument(def);

    expect(Buffer.from(bytes.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
  });

  it('refuses /etc/passwd as an image', async () => {
    const def: TDocumentDefinitions = { content: [{ image: '/etc/passwd' }] };

    await expect(getReportPdfEngine().renderDocument(def)).rejects.toThrow();
  });

  it('refuses a relative-path traversal to a font file name that is not allowed', async () => {
    getReportPdfEngine();
    const [firstFont] = [...FONT_PATHS];
    const def: TDocumentDefinitions = {
      content: [{ image: `${firstFont}/../../../package.json` }],
    };

    await expect(getReportPdfEngine().renderDocument(def)).rejects.toThrow();
  });

  it('fails the render when a font file is missing, instead of producing a PDF', async () => {
    getReportPdfEngine();
    const fonts = [...FONT_PATHS];
    FONT_PATHS.clear(); // local access policy now allows no font file
    const rendered = getReportPdfEngine().renderDocument(DEF);

    await expect(rendered).rejects.toThrow();
    for (const p of fonts) expect(existsSync(p)).toBe(true);
  });

  it('writes no console warnings while rendering', async () => {
    await getReportPdfEngine().renderDocument(DEF);

    expect(warn).not.toHaveBeenCalled();
  });
});
