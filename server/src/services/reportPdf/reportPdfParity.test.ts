/**
 * Parity of the server report engine with the browser build (#2426, AC1): the same shared builders
 * run once with the server engine (pdfmake Node printer, `getReportT`) and once with the
 * browser-build pdfmake in Node (virtual-file-system fonts, an i18next instance set up like
 * `client/src/i18n/index.ts`). A report filed from the server must read exactly like one
 * the wizard downloads: same content, same pages, same text per page, same parts.
 *
 * A failure here is a production finding, not a reason to loosen the assertions.
 */
import { describe, it, expect, beforeAll } from '@jest/globals';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import i18next from 'i18next';
import type { i18n as I18nInstance } from 'i18next';
import { PDFDocument } from 'pdf-lib';
import { extractText, getDocumentProxy } from 'unpdf';
import type { TDocumentDefinitions } from 'pdfmake/interfaces';
import {
  acquireAttachments,
  applyLineExclusions,
  buildReportContent,
  createReportFormatters,
  renderReportParts,
  renderReportPdf,
} from '@cornerstone/shared/reportPdf';
import type {
  ReportColumnKey,
  ReportContent,
  ReportPdfEngine,
  ReportT,
} from '@cornerstone/shared/reportPdf';
import type { AppLocale } from '@cornerstone/shared';
import { FONT_PATHS, _resetReportPdfEngine, getReportPdfEngine } from './reportPdfEngine.js';
import { getReportT, _resetReportLocales } from './reportLocales.js';
import { makePdf, makeSourceReport, pageCountOf } from '../../test/reportFixtures.js';

const require = createRequire(import.meta.url);
const CLIENT_I18N = fileURLToPath(new URL('../../../../client/src/i18n/', import.meta.url));

/** The browser build of pdfmake, set up exactly like client/src/lib/reportPdf/loader.ts. */
function createBrowserEngine(): ReportPdfEngine {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pm = require('pdfmake/build/pdfmake') as any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const vfs = require('pdfmake/build/vfs_fonts') as any;
  pm.addVirtualFileSystem(vfs.default ?? vfs);
  pm.addFonts({
    Roboto: {
      normal: 'Roboto-Regular.ttf',
      bold: 'Roboto-Medium.ttf',
      italics: 'Roboto-Italic.ttf',
      bolditalics: 'Roboto-MediumItalic.ttf',
    },
  });
  return {
    renderDocument: async (def: TDocumentDefinitions) =>
      new Uint8Array(await pm.createPdf(def).getBuffer()),
    PDFDocument,
  };
}

/** An i18next instance initialised like the client's, with the budget and common namespaces. */
async function createClientI18n(): Promise<I18nInstance> {
  const read = (lng: string, ns: string): Record<string, unknown> =>
    JSON.parse(readFileSync(`${CLIENT_I18N}${lng}/${ns}.json`, 'utf8')) as Record<string, unknown>;
  const instance = i18next.createInstance();
  await instance.init({
    resources: {
      en: { budget: read('en', 'budget'), common: read('en', 'common') },
      de: { budget: read('de', 'budget'), common: read('de', 'common') },
    },
    lng: 'en',
    fallbackLng: 'en',
    defaultNS: 'common',
    ns: ['common', 'budget'],
    interpolation: { escapeValue: false },
  });
  return instance;
}

async function pagesText(bytes: Uint8Array): Promise<string[]> {
  const proxy = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(proxy, { mergePages: false });
  return text as string[];
}

interface ParityCase {
  name: string;
  type: 'claim' | 'budget-overview';
  invoices: number;
  docs: Record<number, number[]>;
  cover: boolean;
  hidden: ReportColumnKey[];
  limitBytes: number | null;
  attachDocuments: boolean;
}

const CASES: ParityCase[] = [
  {
    name: 'claim with cover letter and two attachments as one PDF',
    type: 'claim',
    invoices: 3,
    docs: { 0: [101], 2: [102] },
    cover: true,
    hidden: [],
    limitBytes: null,
    attachDocuments: true,
  },
  {
    name: 'budget overview without letter, hidden date column, nine invoices, no attachments',
    type: 'budget-overview',
    invoices: 9,
    docs: {},
    cover: false,
    hidden: ['date'],
    limitBytes: null,
    attachDocuments: false,
  },
  {
    name: 'claim split into parts by a size limit',
    type: 'claim',
    invoices: 4,
    docs: { 0: [201], 1: [202], 2: [203], 3: [204] },
    cover: true,
    hidden: [],
    limitBytes: 1_000_000,
    attachDocuments: true,
  },
];

/** `content` with its part-text functions replaced by what they return for sample arguments. */
function comparable(content: ReportContent): unknown {
  const { partTexts, ...rest } = content;
  if (!partTexts) return rest;
  const row = { vendor: 'V', invoiceNumber: 'N', dateText: 'D' };
  return {
    ...rest,
    partTexts: {
      identifier: partTexts.identifier,
      continuationInvoicesHeading: partTexts.continuationInvoicesHeading,
      continuationSubject: [
        partTexts.continuationSubject(2, 3),
        partTexts.continuationSubject(3, 3),
      ],
      continuationBody: [partTexts.continuationBody(2, 3), partTexts.continuationBody(3, 3)],
      continuationInvoiceLine: partTexts.continuationInvoiceLine(row),
      multiPartNotice: [partTexts.multiPartNotice(2), partTexts.multiPartNotice(3)],
      multiPartNoticeNoLetter: [
        partTexts.multiPartNoticeNoLetter(2),
        partTexts.multiPartNoticeNoLetter(3),
      ],
      paperlessTitle: [
        partTexts.paperlessTitle('Title', '1', 2),
        partTexts.paperlessTitle('Title', '02', 12),
      ],
    },
  };
}

interface Outcome {
  content: ReportContent;
  files: Uint8Array[];
  attachmentKeys: string[][];
}

describe('server report engine parity with the browser build', () => {
  let serverEngine: ReportPdfEngine;
  let browserEngine: ReportPdfEngine;
  let clientI18n: I18nInstance;
  const docBytes = new Map<number, Uint8Array>();

  beforeAll(async () => {
    _resetReportPdfEngine();
    _resetReportLocales();
    serverEngine = getReportPdfEngine();
    browserEngine = createBrowserEngine();
    clientI18n = await createClientI18n();
    docBytes.set(101, await makePdf(2));
    docBytes.set(102, await makePdf(3));
    for (const id of [201, 202, 203, 204]) docBytes.set(id, await makePdf(2, 700_000));
  });

  async function run(
    engine: ReportPdfEngine,
    t: ReportT,
    c: ParityCase,
    language: AppLocale,
  ): Promise<Outcome> {
    const report = makeSourceReport(c.invoices, { type: c.type, docs: c.docs });
    const effective = applyLineExclusions(report, new Set());
    const included = new Set(effective.invoices.map((i) => i.invoiceId));
    const content = buildReportContent(
      effective,
      included,
      c.type,
      t,
      createReportFormatters(language, 'EUR'),
      {
        includeCoverLetter: c.cover,
        household: c.cover
          ? {
              householdName: 'Synthetic Household',
              householdAddress: '2 Sample Road',
              entriesLanguage: language,
            }
          : null,
        user: c.cover ? { displayName: 'Synthetic User' } : null,
        includePartTexts: c.limitBytes !== null,
        today: '2026-12-20',
      },
    );
    const fetchDocument = async (id: number) => docBytes.get(id) ?? null;
    const hiddenColumns = new Set<ReportColumnKey>(c.hidden);

    if (c.limitBytes === null) {
      const out = await renderReportPdf({
        report: effective,
        includedInvoiceIds: included,
        content,
        options: { attachDocuments: c.attachDocuments, hiddenColumns },
        engine,
        fetchDocument,
      });
      return { content, files: [out.bytes], attachmentKeys: [[]] };
    }
    const acquired = await acquireAttachments(effective, included, new Map(), {
      engine,
      fetchDocument,
    });
    const multi = await renderReportParts({
      report: effective,
      includedInvoiceIds: included,
      content,
      hiddenColumns,
      acquired,
      limitBytes: c.limitBytes,
      engine,
    });
    return {
      content,
      files: multi.parts.map((p) => p.bytes),
      attachmentKeys: multi.parts.map((p) => p.attachmentKeys),
    };
  }

  const both = (c: ParityCase, language: AppLocale) =>
    Promise.all([
      run(serverEngine, getReportT(language), c, language),
      run(
        browserEngine,
        clientI18n.getFixedT(language, 'budget') as unknown as ReportT,
        c,
        language,
      ),
    ]);

  describe.each(['en', 'de'] as const)('language %s', (language) => {
    it.each(CASES)('$name: same content, pages, text and parts', async (c) => {
      const [server, browser] = await both(c, language);

      // Content (the builder output) is equal: only the translator differs. Part-text functions are
      // compared by what they return.
      expect(comparable(server.content)).toEqual(comparable(browser.content));
      // The same number of files, and the same attachments in each.
      expect(server.files).toHaveLength(browser.files.length);
      expect(server.attachmentKeys).toEqual(browser.attachmentKeys);
      if (c.limitBytes !== null) expect(server.files.length).toBeGreaterThanOrEqual(2);

      for (let i = 0; i < server.files.length; i++) {
        const a = server.files[i]!;
        const b = browser.files[i]!;
        expect(await pageCountOf(a)).toBe(await pageCountOf(b));
        expect(await pagesText(a)).toEqual(await pagesText(b));
        expect(Math.abs(a.byteLength - b.byteLength) / b.byteLength).toBeLessThan(0.01);
      }
    });
  });

  it('counts the attached document pages exactly: pages with documents minus pages without', async () => {
    const c = CASES[0]!;
    const [withDocs] = await both(c, 'en');
    const [withoutDocs] = await both({ ...c, attachDocuments: false }, 'en');

    const total =
      (await pageCountOf(withDocs.files[0]!)) - (await pageCountOf(withoutDocs.files[0]!));
    const fixturePages =
      (await pageCountOf(docBytes.get(101)!)) + (await pageCountOf(docBytes.get(102)!));
    expect(total).toBe(fixturePages);
  });

  it('negative control: a different language gives different text on the same pages', async () => {
    const c = CASES[1]!;
    const [en] = await both(c, 'en');
    const [de] = await both(c, 'de');

    expect(await pagesText(en.files[0]!)).not.toEqual(await pagesText(de.files[0]!));
    expect(comparable(en.content)).not.toEqual(comparable(de.content));
  });

  it('negative control: another title in one side would be caught (text really is compared)', async () => {
    const c = CASES[1]!;
    const [server] = await both(c, 'en');
    const other = await run(
      browserEngine,
      ((key: string, o?: Record<string, unknown>) =>
        `${(clientI18n.getFixedT('en', 'budget') as unknown as ReportT)(key as never, o as never)}!`) as unknown as ReportT,
      c,
      'en',
    );

    expect(await pagesText(other.files[0]!)).not.toEqual(await pagesText(server.files[0]!));
  });

  it('embeds the same Roboto font bytes as the browser virtual file system', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vfs = require('pdfmake/build/vfs_fonts') as any;
    const fonts = (vfs.default ?? vfs) as Record<string, string>;
    getReportPdfEngine();

    expect(FONT_PATHS.size).toBe(4);
    for (const path of FONT_PATHS) {
      const name = path.split('/').pop()!;
      const fromVfs = Buffer.from(fonts[name]!, 'base64');
      expect(fromVfs.length).toBeGreaterThan(10_000);
      expect(Buffer.compare(fromVfs, readFileSync(path))).toBe(0);
    }
  });
});
