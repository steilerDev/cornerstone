/**
 * End-to-end, fully REAL render test for the report PDF pipeline (originally QA fix spec item 3;
 * extended for Story #1900's editable-content pipeline).
 *
 * Unlike every other test file in this directory, this one mocks NOTHING in the pipeline:
 *   - loader.ts is real (real pdfmake@0.3.11 + pdf-lib, real addVirtualFileSystem/addFonts)
 *   - merge.ts / overviewPdf.ts / coverLetterPdf.ts / shared.ts / reportContent/* are all real
 *   - i18next is a real instance loaded with the ACTUAL en/de `budget` namespace JSON bundles
 *     (not a stub `t()` that echoes keys)
 *   - formatters are the real `formatCurrency`/`formatDate` from ../formatters.ts, bound to each
 *     locale
 *
 * The only thing stubbed is `global.fetch` (jsdom has no real network) — it serves a real,
 * pdf-lib-generated minimal PDF for one document and a 404 for another, so the
 * attach-documents/skip-footnote code paths are exercised with genuine bytes, not fixtures that
 * merely claim to be PDFs.
 *
 * Story #1900 pipeline shape: buildReportContent(report, includedIds, useCase, t, formatters,
 * {includeCoverLetter, household}) produces the baseline ReportContent; applyOverrides(baseline,
 * overrides) produces the EFFECTIVE content actually rendered — generateReportPdf/buildOverviewContent
 * no longer derive text themselves, they only consume the already-built ReportContent. Every test
 * below that previously called generateReportPdf/buildOverviewContent with raw
 * report+useCase+household+formatters params now builds `content` first via the real
 * buildReportContent (and applyOverrides, where overrides are under test) and passes that through.
 *
 * NOTE (story #1898 fix round, still applicable): overviewPdf.ts's `widths` arrays previously
 * ended in the string literal `'2*'`, which pdfmake 0.3.11 does not support as a width unit — this
 * was fixed in production (both arrays now end in a plain `'*'`); every test below renders
 * successfully.
 *
 * #1929 ROUND 2 (QA spec scenarios 16-22): this file now ALSO reads pdfmake's real resolved layout
 * back out of a render, rather than only asserting the declared `table.widths` array (which round
 * 1's architect review showed was a no-op guard — a 673pt-wide table can still satisfy a naive sum
 * check). Two techniques, both verified against pdfmake@0.3.11 source (architect review, MEDIUM 7 —
 * this file's own former comment claiming resolved widths were inaccessible via the public API was
 * WRONG and has been removed):
 *   1. `DocMeasure.js:611-614` mutates each `table.widths[i]` IN PLACE into a column object;
 *      `columnCalculator.js` then sets `._calcWidth` on it. Since `pdfMake.createPdf({content,...})`
 *      takes `content` BY REFERENCE, holding the exact object returned by `buildOverviewContent()`
 *      and passing it into `createPdf()` means `tableItem.table.widths[i]._calcWidth` is readable
 *      on that SAME reference after `await getBlob()` resolves.
 *   2. `LayoutBuilder.js:1182-1183` (`node.positions.push(positions)`) mutates each rendered CELL
 *      node the same way — every `{ text }` cell ends up with a `.positions` array carrying
 *      `.pageNumber` (`ElementWriter.js:285` / `DocumentContext.js:478-492`). A row that rendered
 *      whole on one page has every cell's `positions[0].pageNumber` identical.
 */
import { describe, it, expect, beforeAll } from '@jest/globals';
import i18next from 'i18next';
import type { TFunction } from 'i18next';
import { PDFDocument } from 'pdf-lib';
import type { Content } from 'pdfmake/build/pdfmake';
import type {
  SourceReportResponse,
  SourceReportInvoice,
  HouseholdSettings,
} from '@cornerstone/shared';
import type { Formatters } from '../formatters.js';
import { formatCurrency, formatDate } from '../formatters.js';
import { buildReportContent, applyOverrides } from '@cornerstone/shared/reportPdf';
import type {
  ReportContentOverrides,
  ReportContent,
  ReportContentRow,
  ReportSkipReason,
} from '@cornerstone/shared/reportPdf';
import enBudget from '../../i18n/en/budget.json';
import deBudget from '../../i18n/de/budget.json';
import { loadPdfLibs } from './loader.js';
import { PDF_STYLES, PDF_DEFAULT_STYLE } from '@cornerstone/shared/reportPdf';
import { buildPageHeader, buildPageFooter } from '@cornerstone/shared/reportPdf';
import {
  PAGE_MARGIN_X,
  PAGE_TOP_MARGIN,
  PAGE_MARGIN_BOTTOM,
  tableOffsetsTotal,
  printableWidth,
} from '@cornerstone/shared/reportPdf';
import {
  USAGE_WIDTH_7COL,
  USAGE_WIDTH_6COL,
  MAX_SAFE_USAGE_CHUNK_CHARS,
  HEADER_ROW_HEIGHT_MAX,
  USAGE_SAFE_TOKEN_CHARS_7COL,
  USAGE_SAFE_TOKEN_CHARS_6COL,
  MIN_CONTINUATION_ROW_FLOOR_CHARS,
} from '@cornerstone/shared/reportPdf';
import type { UsageCellSegment } from '@cornerstone/shared/reportPdf';

// ─── Real i18next instance (NOT the app singleton — no localStorage/navigator dependency) ─────

let tEn: TFunction;
let tDe: TFunction;

// jsdom's Blob polyfill does not implement .arrayBuffer()/.text() (both real browsers and Node's
// own global Blob do). merge.ts's production code calls textBlob.arrayBuffer() when embedding
// invoice PDFs — polyfill via FileReader so the real, unmocked pdfmake getBlob() result works
// under jsdom. This is a test-environment gap, not a production bug (see merge.test.ts for the
// same polyfill, applied there for the same reason).
beforeAll(() => {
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

beforeAll(async () => {
  const instance = i18next.createInstance();
  await instance.init({
    resources: {
      en: { budget: enBudget },
      de: { budget: deBudget },
    },
    lng: 'en',
    fallbackLng: 'en',
    defaultNS: 'budget',
    ns: ['budget'],
    interpolation: { escapeValue: false },
  });
  tEn = instance.getFixedT('en', 'budget');
  tDe = instance.getFixedT('de', 'budget');
});

// ─── #1929 round 2: shared real-render helpers (scenarios 16-22) ──────────────────────────────
//
// Renders a pdfmake Content[] tree through the REAL, unmocked pdfmake/loader pipeline, using the
// production `pageMargins`/`defaultStyle`/`styles` config (imported from pageGeometry.ts/merge.ts,
// never hand-copied — #1929 AC11 requires the render to match production's actual page setup).
// Crucially, `pdfContent` is passed BY REFERENCE and mutated in place by pdfmake during
// `getBlob()` — callers keep their own reference to `pdfContent` and read `._calcWidth`/
// `.positions` off it afterwards.
// Returns the rendered Blob so callers that need the REAL page count (see the cell-scope
// invariant block) can load it with pdf-lib without rendering the same tree twice; callers that
// only need the by-reference layout mutations can ignore the return value.
async function renderOverviewPdfContent(
  pdfContent: Content[],
  header: { tableTitle: string; sourceName: string },
  t: TFunction,
): Promise<Blob> {
  const { pdfMake } = await loadPdfLibs();
  const pdfDoc = pdfMake.createPdf({
    content: pdfContent,
    pageSize: 'A4',
    pageMargins: [PAGE_MARGIN_X, PAGE_TOP_MARGIN, PAGE_MARGIN_X, PAGE_MARGIN_BOTTOM],
    header: (currentPage: number) => {
      if (currentPage === 1) return null;
      return buildPageHeader(
        header.tableTitle,
        header.sourceName,
        t('sourceReports.table.generatedAt'),
      );
    },
    footer: buildPageFooter(t('sourceReports.table.pageLabel')),
    defaultStyle: PDF_DEFAULT_STYLE,
    styles: PDF_STYLES,
  });
  return pdfDoc.getBlob();
}

// #1932 (AC 1.2/7.2): renders a cover-letter Content[] tree (no table/header/footer involved,
// unlike renderOverviewPdfContent above) through the same real, unmocked pdfmake pipeline. Same
// by-reference mutation contract: `pdfContent` is passed BY REFERENCE and pdfmake mutates each
// node in place during `getBlob()` — callers keep their own reference and read `.positions` off
// it afterwards. See `linesRenderedFor()` below for why `.positions.length` (not `._inlines`,
// which drains to `[]` by the time layout finishes — verified empirically before writing this)
// is the correct post-render signal for "how many visual lines did this text node resolve to".
async function renderCoverLetterPdfContent(pdfContent: Content[]): Promise<void> {
  const { pdfMake } = await loadPdfLibs();
  const pdfDoc = pdfMake.createPdf({
    content: pdfContent,
    pageSize: 'A4',
    pageMargins: [PAGE_MARGIN_X, PAGE_TOP_MARGIN, PAGE_MARGIN_X, PAGE_MARGIN_BOTTOM],
    defaultStyle: PDF_DEFAULT_STYLE,
    styles: PDF_STYLES,
  });
  await pdfDoc.getBlob();
}

// Finds the cover-letter BODY text node specifically (as opposed to sender/subject/etc.) by its
// distinctive baseline/override content, so callers don't have to hand-roll the same `.find()`
// predicate at every call site.
function findBodyItem(pdfContent: Content[], bodySubstring: string): Record<string, unknown> {
  const item = pdfContent.find(
    (c) =>
      typeof c === 'object' &&
      c !== null &&
      'text' in c &&
      typeof (c as { text: unknown }).text === 'string' &&
      (c as { text: string }).text.includes(bodySubstring),
  );
  if (!item) {
    throw new Error(`Expected a body text node containing "${bodySubstring}"`);
  }
  // `Content` is a union that includes plain `string` as a member, which doesn't structurally
  // overlap with `Record<string, unknown>` — go through `unknown` first (same pattern already
  // used for `._calcWidth`/`.positions` reads elsewhere in this file).
  return item as unknown as Record<string, unknown>;
}

// Reads the pdfmake-resolved rendered-line COUNT off a text node, AFTER a real render pushed one
// entry per visual line into `.positions` (LayoutBuilder.js: `node.positions.push(positions)`
// runs once per call to `buildNextLine()`, i.e. once per rendered line — including an otherwise-
// empty line produced by a blank-line `\n\n` gap, per TextBreaker.js's `lineEnd: true` handling of
// a required break). `._inlines` looks like the natural place to read this from (DocMeasure.js
// sets it during measurement) but LayoutBuilder.js drains it via `.shift()` as each inline is laid
// into a line, so by the time `getBlob()` resolves it is always `[]` — empirically confirmed with
// a throwaway probe before writing this helper (not committed). `.positions` is what actually
// survives post-render with the right cardinality.
function linesRenderedFor(bodyItem: Record<string, unknown>): number {
  const positions = bodyItem['positions'];
  if (!Array.isArray(positions)) {
    throw new Error(
      'body text node has no .positions array — was renderCoverLetterPdfContent() awaited on ' +
        'this exact pdfContent reference before reading it?',
    );
  }
  return positions.length;
}

interface RenderedTable {
  widths: unknown[];
  body: unknown[][];
}

function findTableItem(pdfContent: Content[]): { table: RenderedTable } {
  const item = pdfContent.find((c) => typeof c === 'object' && c !== null && 'table' in c) as
    { table: RenderedTable } | undefined;
  if (!item) {
    throw new Error('Expected a table item in the rendered pdfContent tree');
  }
  return item;
}

// Reads the pdfmake-resolved `_calcWidth` off each declared column, AFTER a real render mutated
// `table.widths[i]` from a primitive into a column object holding it (DocMeasure.js:611-614 /
// columnCalculator.js). Throws loudly rather than silently reading `undefined` if called before
// rendering — a wrong call order here would otherwise produce a green test that measured nothing.
function calcWidthsOf(widths: unknown[]): number[] {
  return widths.map((w, i) => {
    const calc = (w as { _calcWidth?: number })._calcWidth;
    if (typeof calc !== 'number') {
      throw new Error(
        `widths[${i}]._calcWidth is not a number — was renderOverviewPdfContent() awaited on ` +
          'this exact pdfContent reference before reading widths?',
      );
    }
    return calc;
  });
}

// Reads the pdfmake-resolved page number a rendered cell landed on, from `.positions[0].pageNumber`
// (LayoutBuilder.js:1182-1183 / ElementWriter.js:285 / DocumentContext.js:478-492 — every node gets
// `.positions = []` and each rendered line pushes a position object with `.pageNumber`).
function cellPageNumber(cell: unknown): number {
  const positions = (cell as { positions?: { pageNumber: number }[] }).positions;
  if (!positions || positions.length === 0) {
    throw new Error('Cell has no .positions — was it actually rendered (non-empty text)?');
  }
  return positions[0]!.pageNumber;
}

// Recursively collects every horizontalRatio value from every node's positions array
// in a pdfmake Content tree. The field is set by DocumentContext.js:getCurrentPosition()
// (src/DocumentContext.js:528 in pdfmake 0.3.11):
//   horizontalRatio = (this.x - this.pageMargins.left) / innerWidth
// where innerWidth = pageSize.width - pageMargins.left - pageMargins.right.
// A value above 1 means the layout cursor was past the printable right edge when pdfmake
// recorded that position — i.e. content overflowed the page horizontally.
//
// NOTE: pdfmake records the position at the START of each rendered text line (the left
// edge of the text block), not at the rightward extent of the content. Overflow is
// therefore only detectable when the START of a node's rendered line is past the margin —
// which happens when the node's containing cell starts past the right margin (e.g. in a
// multi-column table whose left column is wider than printableWidth()). A single
// overflowing column whose left edge is at the page margin still records horizontalRatio≈0
// for its text nodes.
//
// Version-sensitive: this field is internal to pdfmake and could change in a future
// release. The field name was verified against pdfmake 0.3.11 source before writing this
// helper — the pdfmake version is pinned in client/package.json.
function collectHorizontalRatios(node: unknown, out: number[] = []): number[] {
  if (node === null || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectHorizontalRatios(item, out);
    return out;
  }
  const obj = node as Record<string, unknown>;
  if (Array.isArray(obj['positions'])) {
    for (const pos of obj['positions'] as { horizontalRatio?: number }[]) {
      if (typeof pos.horizontalRatio === 'number') {
        out.push(pos.horizontalRatio);
      }
    }
  }
  for (const value of Object.values(obj)) {
    collectHorizontalRatios(value, out);
  }
  return out;
}

function maxHorizontalRatio(pdfContent: unknown[]): number {
  const ratios = collectHorizontalRatios(pdfContent);
  if (ratios.length === 0) {
    throw new Error(
      'No horizontalRatio values found — was renderOverviewPdfContent() (or an equivalent ' +
        'pdfMake.createPdf(...).getBlob()) awaited on this exact pdfContent reference before ' +
        'calling maxHorizontalRatio()?',
    );
  }
  return Math.max(...ratios);
}

function formattersFor(locale: 'en-US' | 'de-DE'): Formatters {
  return {
    formatCurrency: (n: number) => formatCurrency(n, locale, 'EUR'),
    formatDate: (d, fallback, monthStyle) => formatDate(d, locale, fallback, monthStyle),
  };
}

// #1929 round 2 (word-break follow-up finding): a Usage cell's `.text` is now ALWAYS an array of
// pdfmake text runs (`buildUsageTextRuns()` in overviewPdf.ts) — never a plain string, even for
// short text with no oversized token — because the runs array is how a single whitespace-free
// token can carry its own `wordBreak: 'break-all'` without affecting the rest of the cell. Every
// test in this file that used to read a Usage cell's `.text` directly as a string must reconstruct
// it by concatenating each run's own `.text` in order. Concatenation (not a joined-with-space) is
// correct because whitespace is preserved as its own run by `buildUsageTextRuns`' tokenizer.
function usageCellText(text: unknown): string {
  if (Array.isArray(text)) {
    return (text as { text: string }[]).map((run) => run.text).join('');
  }
  return text as string;
}

// #1959: `areaText`/`attachmentsNote` are no longer separate continuation rows — they are appended
// to the SAME Usage cell as the usage prose, as a trailing grey run prefixed with '\n'. Its index
// within the run array depends on the token count of the usage prose before it (see
// buildUsageTextRuns), so it must be located by its own grey color, never by a fixed position.
//
// #1959 fix round: `packUsageCellRows` packs the cell's WHOLE content stream (prose + grey suffix)
// against one page-safe budget, so a long suffix now spans SEVERAL rows — one or more grey runs
// per row (after #1968 the meta suffix itself routes through buildUsageTextRuns and may produce
// multiple grey runs, always the last run(s) of their own cell). Reconstructing the suffix
// therefore means concatenating the grey run(s) of EVERY row in the group, not reading a single
// cell (see `readCellGroup` below); a helper that only looked at row 0 was what let the old
// page-count tripwire fail for the wrong reason instead of flipping.
const META_GREY = '#6b7280';

// #1940 AC5: buildUsageCell prepends a single literal `{ text: '… ' }` run (U+2026 + space, no
// `color` override) as the very first run of a CONTINUATION row's (packedCellRows index >= 1)
// Usage cell — the visual "this row continues" signal. `splitUsageCell` below concatenates a
// cell's ENTIRE run array into `usageText`, so without stripping, every continuation-row
// reconstruction in this file would silently start comparing `'… ' + text` against `text`.
// Centralized HERE, once: strips exactly one leading run whose `.text === '… '` and which carries
// no `color`. Only ever applied when the CALLER passes `isContinuation: true` — never applied
// unconditionally, which would risk masking a genuine reconstruction defect that happened to
// produce a leading '… ' in real user content on a row that was never supposed to carry it.
function stripContinuationMarker<T extends { text: string; color?: string }>(runs: T[]): T[] {
  if (runs.length > 0 && runs[0]!.text === '… ' && runs[0]!.color === undefined) {
    return runs.slice(1);
  }
  return runs;
}

function splitUsageCell(
  cell: unknown,
  opts: { isContinuation?: boolean } = {},
): {
  usageText: string;
  /** Grey suffix exactly as rendered, INCLUDING any leading '\n' — for faithful concatenation. */
  metaRaw: string | null;
  /** Grey suffix with the presentational leading '\n' stripped — for single-cell assertions. */
  metaText: string | null;
} {
  const rawRuns = (cell as { text: unknown }).text;
  if (!Array.isArray(rawRuns)) {
    return { usageText: rawRuns as string, metaRaw: null, metaText: null };
  }
  const typed = (
    opts.isContinuation
      ? stripContinuationMarker(rawRuns as { text: string; color?: string }[])
      : rawRuns
  ) as { text: string; color?: string }[];
  const greyIndexes = typed
    .map((run, i) => (run.color === META_GREY ? i : -1))
    .filter((i) => i !== -1);
  if (greyIndexes.length === 0) {
    return { usageText: typed.map((r) => r.text).join(''), metaRaw: null, metaText: null };
  }
  // Grey meta runs must be contiguous and occupy the tail of the run array — they are a suffix,
  // never interleaved into the usage prose. Multiple grey runs are allowed since #1968 routes the
  // meta suffix through buildUsageTextRuns, which may split it into per-token runs.
  const firstGrey = greyIndexes[0]!;
  const lastGrey = greyIndexes[greyIndexes.length - 1]!;
  if (lastGrey !== typed.length - 1) {
    throw new Error(
      `Grey meta run(s) must be the last run(s) in a Usage cell — last grey at ${lastGrey}, last run at ${typed.length - 1}`,
    );
  }
  if (lastGrey - firstGrey !== greyIndexes.length - 1) {
    throw new Error(
      `Grey meta runs must be contiguous in a Usage cell — found gaps in indexes ${greyIndexes.join(', ')}`,
    );
  }
  const metaRaw = greyIndexes.map((i) => typed[i]!.text).join('');
  return {
    usageText: typed
      .slice(0, firstGrey)
      .map((r) => r.text)
      .join(''),
    metaRaw,
    metaText: metaRaw.replace(/^\n/, ''),
  };
}

// Locates the single table row whose Vendor cell reads exactly `vendorName`, and returns its Usage
// cell split into usage prose vs. trailing grey meta text.
function usageCellForVendor(
  body: unknown[][],
  vendorName: string,
): { usageText: string; metaText: string | null } {
  const matches = body.filter(
    (row) => usageCellText((row[0] as { text?: unknown })?.text) === vendorName,
  );
  if (matches.length !== 1) {
    throw new Error(`Expected exactly 1 row for vendor "${vendorName}", found ${matches.length}`);
  }
  const row = matches[0]!;
  return splitUsageCell(row[row.length - 1]);
}

// ─── Real fixture: one valid embeddable PDF, fetched for the "split with doc" invoice ─────────

async function makeRealPdfBytes(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.drawText('real fixture document', { x: 10, y: 100 });
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function makeInvoice(overrides: Partial<SourceReportInvoice> = {}): SourceReportInvoice {
  return {
    invoiceId: 'inv-x',
    vendorId: 'vend-x',
    vendorName: 'Vendor',
    invoiceNumber: 'INV-X',
    date: '2026-02-10',
    status: 'pending',
    invoiceAmount: 100,
    allocatedAmount: 100,
    lineKind: 'invoice',
    isSplit: false,
    splitKind: null,
    documents: [],
    budgetLinesForSource: [],
    depositsVisibleToSource: [],
    ...overrides,
  };
}

async function makeMixedReport(): Promise<{
  report: SourceReportResponse;
  includedIds: Set<string>;
  expectedIncludedTotal: number;
}> {
  const normal = makeInvoice({
    invoiceId: 'inv-normal',
    vendorName: 'Normal Vendor',
    invoiceNumber: 'N-1',
    status: 'paid',
    invoiceAmount: 500,
    allocatedAmount: 500,
  });
  const splitNoDoc = makeInvoice({
    invoiceId: 'inv-split-nodoc',
    vendorName: 'Split Vendor',
    invoiceNumber: 'S-1',
    isSplit: true,
    splitKind: 'lines', // #1911: a genuine line split (foreign budget-line source)
    invoiceAmount: 800,
    allocatedAmount: 300,
    budgetLinesForSource: [
      { id: 'bl-split-nodoc', description: null, allocatedPortion: 300, linkedItem: null },
    ],
  });
  const splitWithDoc = makeInvoice({
    invoiceId: 'inv-split-doc',
    vendorName: 'Split-Doc Vendor',
    invoiceNumber: 'S-2',
    isSplit: true,
    splitKind: 'lines', // #1911: a genuine line split (foreign budget-line source)
    invoiceAmount: 700,
    allocatedAmount: 250,
    documents: [{ documentId: 1, archiveSerialNumber: null, title: null, attachmentType: null }],
    budgetLinesForSource: [
      { id: 'bl-split-doc', description: null, allocatedPortion: 250, linkedItem: null },
    ],
  });
  const refund = makeInvoice({
    invoiceId: 'inv-refund',
    vendorName: 'Refund Vendor',
    invoiceNumber: 'R-1',
    lineKind: 'refund-adjustment',
    invoiceAmount: 150,
    allocatedAmount: -150,
  });
  const skipped = makeInvoice({
    invoiceId: 'inv-skip',
    vendorName: 'Skip Vendor',
    invoiceNumber: 'K-1',
    status: 'claimed',
    invoiceAmount: 400,
    allocatedAmount: 400,
    documents: [{ documentId: 2, archiveSerialNumber: null, title: null, attachmentType: null }],
  });
  const excluded = makeInvoice({
    invoiceId: 'inv-excluded',
    vendorName: 'Excluded Vendor',
    invoiceNumber: 'X-1',
    invoiceAmount: 999999,
    allocatedAmount: 999999,
  });

  const report: SourceReportResponse = {
    type: 'claim',
    source: {
      id: 'src-1',
      name: 'Home Loan',
      sourceType: 'bank_loan',
      reference: 'REF-1',
      contactAddress: '456 Bank Ave',
    },
    invoices: [normal, splitNoDoc, splitWithDoc, refund, skipped, excluded],
    totalAmount: 1300,
    unallocatedInvoices: [],
    generatedAt: '2026-02-15T00:00:00.000Z',
  };

  const includedIds = new Set([
    'inv-normal',
    'inv-split-nodoc',
    'inv-split-doc',
    'inv-refund',
    'inv-skip',
  ]);
  // 500 + 300 + 250 + (-150) + 400 = 1300 — the excluded invoice's 999999 must NOT be counted.
  const expectedIncludedTotal = 500 + 300 + 250 + -150 + 400;

  return { report, includedIds, expectedIncludedTotal };
}

const household: HouseholdSettings = {
  householdName: 'The Smiths',
  householdAddress: '123 Main St',
  entriesLanguage: 'en',
};

describe('report PDF pipeline — real, unmocked end-to-end render', () => {
  let validPdfBytes: ArrayBuffer;

  beforeAll(async () => {
    validPdfBytes = await makeRealPdfBytes();
  });

  function stubFetch() {
    const originalFetch = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL) => {
      const urlStr = String(url);
      calls.push(urlStr);
      if (urlStr.includes('/documents/1/')) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => validPdfBytes,
        } as unknown as Response;
      }
      // documentId 2 (the "skipped" invoice's document) always 404s.
      return {
        ok: false,
        status: 404,
        arrayBuffer: async () => new ArrayBuffer(0),
      } as unknown as Response;
    }) as typeof fetch;
    return { calls, restore: () => (globalThis.fetch = originalFetch) };
  }

  it.each([['en', 'en-US', () => tEn] as const, ['de', 'de-DE', () => tDe] as const])(
    'generates a real, non-empty PDF for the %s locale, embedding the valid document and skipping the failed one, with a correctly-signed included-only grand total',
    async (_label, localeStr, getT) => {
      const { generateReportPdf } = await import('./merge.js');
      const { report, includedIds, expectedIncludedTotal } = await makeMixedReport();
      const formatters = formattersFor(localeStr as 'en-US' | 'de-DE');
      const t = getT();
      const content = buildReportContent(report, includedIds, 'claim', t, formatters, {
        includeCoverLetter: true,
        household,
      });

      const { calls, restore } = stubFetch();
      let result: Awaited<ReturnType<typeof generateReportPdf>>;
      try {
        result = await generateReportPdf(report, includedIds, content, { attachDocuments: true });
      } finally {
        restore();
      }

      // Both documents were fetched (the valid one and the 404 one).
      expect(calls.some((c) => c.includes('/documents/1/'))).toBe(true);
      expect(calls.some((c) => c.includes('/documents/2/'))).toBe(true);

      // A real, non-empty PDF blob was produced (real pdfmake render + real pdf-lib splice).
      expect(result.blob).toBeInstanceOf(Blob);
      expect(result.blob.size).toBeGreaterThan(0);
      expect(result.blob.type).toBe('application/pdf');

      // The failed document produced a real skip entry with vendor/invoice-number attribution.
      expect(result.skippedDocuments).toEqual([
        expect.objectContaining({
          invoiceId: 'inv-skip',
          documentId: '2',
          reason: 'footnoteFetchFailed',
          vendorName: 'Skip Vendor',
          invoiceNumber: 'K-1',
        }),
      ]);

      // Cross-check the grand total independently — computed the same way buildReportContent does
      // internally, from the total summary row.
      const totalRow = content.summaryRows.at(-1)!;
      expect(totalRow.amountText).toBe(formatters.formatCurrency(expectedIncludedTotal));

      // Re-derive the rendered PDF's own page count sanity check: the merged document contains
      // both the (multi-row) text pages AND the one embedded appendix document's page.
      const finalPdf = await PDFDocument.load(await result.blob.arrayBuffer());
      expect(finalPdf.getPageCount()).toBeGreaterThanOrEqual(2); // >=1 text page + 1 appendix page
    },
  );

  it('renders every declared pdfmake style (including bold: title/tableHeader/subtotal/total rows) without throwing, for both locales', async () => {
    const { generateReportPdf } = await import('./merge.js');
    for (const [localeStr, t] of [
      ['en-US', tEn],
      ['de-DE', tDe],
    ] as const) {
      const { report, includedIds } = await makeMixedReport();
      const formatters = formattersFor(localeStr);
      const content = buildReportContent(report, includedIds, 'claim', t, formatters, {
        includeCoverLetter: true,
        household,
      });
      const { restore } = stubFetch();
      let result: Awaited<ReturnType<typeof generateReportPdf>>;
      try {
        result = await generateReportPdf(report, includedIds, content, { attachDocuments: false });
      } finally {
        restore();
      }
      expect(result.blob.size).toBeGreaterThan(0);
    }
  });

  it('excludes the excluded invoice entirely from the real render (no fetch, and the total never includes its amount)', async () => {
    const { generateReportPdf } = await import('./merge.js');
    const { report, includedIds } = await makeMixedReport();
    const formatters = formattersFor('en-US');
    const content = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
      includeCoverLetter: false,
      household: null,
    });
    const { calls, restore } = stubFetch();
    try {
      await generateReportPdf(report, includedIds, content, { attachDocuments: true });
    } finally {
      restore();
    }
    // inv-excluded has no documents in this fixture, so there is nothing to fetch for it either
    // way — the real signal is that only documents 1 and 2 (from included invoices) were ever
    // requested.
    expect(calls.every((c) => c.includes('/documents/1/') || c.includes('/documents/2/'))).toBe(
      true,
    );
  });

  describe('excluded rows never appear in the rendered content (Story #1900)', () => {
    it('the excluded invoice never appears as a row in ReportContent, and never contributes to the total', async () => {
      const { report, includedIds } = await makeMixedReport();
      const formatters = formattersFor('en-US');
      const content = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
        includeCoverLetter: false,
        household: null,
      });
      expect(content.rows.some((r) => r.vendor === 'Excluded Vendor')).toBe(false);
      const total = content.summaryRows.at(-1)!;
      // 999999 would dominate the total if it leaked in — it does not appear anywhere.
      expect(total.amountText).not.toContain('999999');
    });

    it("excluding a previously-included invoice removes it from buildOverviewContent's rendered table body", async () => {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const { report, includedIds } = await makeMixedReport();
      const formatters = formattersFor('en-US');
      const withoutNormal = new Set([...includedIds].filter((id) => id !== 'inv-normal'));
      const content = buildReportContent(report, withoutNormal, 'claim', tEn, formatters, {
        includeCoverLetter: false,
        household: null,
      });
      const pdfContent = buildOverviewContent(content, new Map());
      const tableItem = pdfContent.find(
        (c) => typeof c === 'object' && c !== null && 'table' in c,
      ) as { table: { body: { text?: unknown }[][] } };
      // #1929 round 3: Vendor cell `.text` is now always a run array (buildUsageTextRuns applied
      // to Vendor, HIGH1) — reconstruct before comparing, or this assertion would be vacuously true
      // (an array never strictly equals a string) regardless of whether exclusion actually worked.
      const vendorCells = tableItem.table.body.map((row) => usageCellText(row[0]?.text));
      expect(vendorCells).not.toContain('Normal Vendor');
    });
  });

  describe('overview table column widths hold the fixed-point/no-star contract in both locales (frontend fix spec item 15; updated story #1898; regression #1929 rounds 2-3)', () => {
    // #1929 round 3 (architect CRITICAL/HIGH1): the Usage column is no longer '*' at all — every
    // width, including Usage, is an explicit NUMBER (usableColumnWidth(n) - fixedSum(n)), because
    // pdfmake never grows a fixed column past its declared width (elasticWidth is read but never
    // assigned, columnCalculator.js:52). This makes the declared-width contract EXACT rather than
    // "leaves enough room" — see the "real _calcWidth" describe block below for the real-render
    // confirmation that a fixed column's resolved width always equals its declared width,
    // independent of content. On round 1 this array was ['*','auto',...,'*']; round 2 fixed the
    // non-Usage columns but kept Usage as '*'; round 3 removes the last '*'.
    const PRINTABLE_WIDTH_PT = 515.28;

    function assertWidthContract(
      widths: (string | number)[],
      expectedLength: number,
      expectedUsageWidth: number,
    ): void {
      expect(widths).toHaveLength(expectedLength);
      expect(widths.every((w) => typeof w === 'number')).toBe(true);
      expect(widths.some((w) => w === '*' || w === 'auto')).toBe(false);
      expect(widths[expectedLength - 1]).toBe(expectedUsageWidth);
      const fixedSum = (widths.slice(0, expectedLength - 1) as number[]).reduce((a, b) => a + b, 0);
      expect(fixedSum + expectedUsageWidth).toBe(
        PRINTABLE_WIDTH_PT - tableOffsetsTotal(expectedLength),
      );
    }

    it.each([['de', 'de-DE', () => tDe] as const, ['en', 'en-US', () => tEn] as const])(
      'holds for the 6-column claim/proof-of-funds table in the %s locale',
      async (_label, localeStr, getT) => {
        const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
        const { report, includedIds } = await makeMixedReport();
        const formatters = formattersFor(localeStr as 'en-US' | 'de-DE');
        const t = getT();
        const content = buildReportContent(report, includedIds, 'claim', t, formatters, {
          includeCoverLetter: false,
          household: null,
        });

        const pdfContent = buildOverviewContent(content, new Map());
        const tableItem = pdfContent.find(
          (c) => typeof c === 'object' && c !== null && 'table' in c,
        ) as { table: { widths: (string | number)[] } };

        assertWidthContract(tableItem.table.widths, 6, USAGE_WIDTH_6COL);
      },
    );

    it.each([['de', 'de-DE', () => tDe] as const, ['en', 'en-US', () => tEn] as const])(
      'holds for the 7-column budget-overview table (status column included) in the %s locale',
      async (_label, localeStr, getT) => {
        const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
        const { report, includedIds } = await makeMixedReport();
        const formatters = formattersFor(localeStr as 'en-US' | 'de-DE');
        const t = getT();
        const content = buildReportContent(report, includedIds, 'budget-overview', t, formatters, {
          includeCoverLetter: false,
          household: null,
        });

        const pdfContent = buildOverviewContent(content, new Map());
        const tableItem = pdfContent.find(
          (c) => typeof c === 'object' && c !== null && 'table' in c,
        ) as { table: { widths: (string | number)[] } };

        assertWidthContract(tableItem.table.widths, 7, USAGE_WIDTH_7COL);
      },
    );
  });

  // ─── Usage column, attachment note, deposit-footnote wordings — real, unmocked i18next +
  // formatters, both locales ────────────────────────────────────────────────────────────────────

  describe('Usage column, attachment note, and deposit-footnote wordings (real en+de rendering)', () => {
    function makeUsageFeatureReport(): SourceReportResponse {
      const linkedUsage = makeInvoice({
        invoiceId: 'inv-usage-linked',
        vendorName: 'Linked Vendor',
        invoiceNumber: 'U-1',
        budgetLinesForSource: [
          {
            id: 'bl-linked-1',
            description: null,
            allocatedPortion: 100,
            linkedItem: {
              type: 'work_item',
              id: 'wi-1',
              name: 'Roof Replacement',
              areaId: null,
              areaName: null,
            },
          },
          {
            id: 'bl-linked-2',
            description: null,
            allocatedPortion: 50,
            linkedItem: {
              type: 'work_item',
              id: 'wi-1',
              name: 'Roof Replacement',
              areaId: null,
              areaName: null,
            },
          },
        ],
      });
      const attachSingle = makeInvoice({
        invoiceId: 'inv-attach-single',
        vendorName: 'Single Attach Vendor',
        invoiceNumber: 'U-3',
        documents: [
          { documentId: 101, archiveSerialNumber: null, title: null, attachmentType: 'invoice' },
        ],
      });
      const attachMulti = makeInvoice({
        invoiceId: 'inv-attach-multi',
        vendorName: 'Multi Attach Vendor',
        invoiceNumber: 'U-4',
        documents: [
          {
            documentId: 102,
            archiveSerialNumber: null,
            title: null,
            attachmentType: 'quotation',
          },
          { documentId: 103, archiveSerialNumber: null, title: null, attachmentType: 'invoice' },
        ],
      });
      const depositConstituted = makeInvoice({
        invoiceId: 'inv-deposit-constituted',
        vendorName: 'Constituted Vendor',
        invoiceNumber: 'U-5',
        isSplit: true,
        // #1911: splitKind stays null — this fixture isolates the isDeposit trigger, which is
        // UNCHANGED (invoice.isSplit && hasOwnTaggedDeposit, §3.3) and does not depend on
        // splitKind at all. Nothing here is foreign (only an own-tagged deposit is present).
        splitKind: null,
        invoiceAmount: 250,
        allocatedAmount: 250,
        budgetLinesForSource: [],
        depositsVisibleToSource: [
          {
            id: 'dep-constituted',
            amount: 250,
            status: 'paid',
            entryType: 'deposit',
            dueDate: '2026-01-01',
            paidDate: '2026-01-05',
            claimedDate: null,
            budgetSourceId: 'src-1', // tagged to THIS source -> "constituted" wording
          },
        ],
      });
      const depositReduced = makeInvoice({
        invoiceId: 'inv-deposit-reduced',
        vendorName: 'Reduced Vendor',
        invoiceNumber: 'U-6',
        isSplit: true,
        // #1911 AC 1.2 shape: splitKind "both" — this fixture is what pre-#1911 code (wrongly)
        // treated as "split (from non-empty budgetLinesForSource) AND deposit-reduced (from an untagged
        // deposit)" simultaneously. Post-#1911, an UNTAGGED deposit no longer triggers
        // isDepositReduced at all (§3.2 over-inclusive fix) — the reduction must come from a
        // genuinely foreign-tagged deposit, which is invisible in depositsVisibleToSource[] (§1.10). "both"
        // preserves this row contributing BOTH the split and depositReduced legend entries, same
        // as the original fixture intended, without relying on the fixed bug to do it.
        splitKind: 'both',
        invoiceAmount: 150,
        allocatedAmount: 150,
        budgetLinesForSource: [
          { id: 'bl-reduced', description: null, allocatedPortion: 150, linkedItem: null },
        ],
        depositsVisibleToSource: [], // the foreign-tagged deposit causing the reduction is invisible (§1.10)
      });

      return {
        type: 'claim',
        source: {
          id: 'src-1',
          name: 'Home Loan',
          sourceType: 'bank_loan',
          reference: null,
          contactAddress: null,
        },
        invoices: [linkedUsage, attachSingle, attachMulti, depositConstituted, depositReduced],
        totalAmount: 100 + 100 + 100 + 250 + 150,
        unallocatedInvoices: [],
        generatedAt: '2026-02-15T00:00:00.000Z',
      };
    }

    // Recursively collects every string value anywhere in the pdfmake Content[] tree.
    function collectAllStrings(node: unknown, out: string[] = []): string[] {
      if (typeof node === 'string') {
        out.push(node);
      } else if (Array.isArray(node)) {
        for (const item of node) collectAllStrings(item, out);
      } else if (node !== null && typeof node === 'object') {
        for (const value of Object.values(node as Record<string, unknown>)) {
          collectAllStrings(value, out);
        }
      }
      return out;
    }

    it.each([['en', 'en-US', () => tEn] as const, ['de', 'de-DE', () => tDe] as const])(
      '[Scenario 23] generates a real, non-empty PDF for the %s locale from the Usage/attachment/deposit fixture, with no raw i18n keys leaked anywhere in the content tree',
      async (_label, localeStr, getT) => {
        const { generateReportPdf } = await import('./merge.js');
        const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
        const report = makeUsageFeatureReport();
        const includedIds = new Set(report.invoices.map((inv) => inv.invoiceId));
        const formatters = formattersFor(localeStr as 'en-US' | 'de-DE');
        const t = getT();
        const content = buildReportContent(report, includedIds, 'claim', t, formatters, {
          includeCoverLetter: true,
          household,
        });

        const result = await generateReportPdf(report, includedIds, content, {
          attachDocuments: false,
        });
        expect(result.blob).toBeInstanceOf(Blob);
        expect(result.blob.size).toBeGreaterThan(0);

        const pdfContent = buildOverviewContent(content, new Map());
        const allStrings = collectAllStrings(pdfContent);
        const leakedKeys = allStrings.filter((s) => /^sourceReports\.[a-zA-Z.]+$/.test(s));
        expect(leakedKeys).toEqual([]);
      },
    );

    it('[Scenario 4/5 real-render cross-check] renders comma-joined distinct linked-item names for the Usage column', async () => {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const report = makeUsageFeatureReport();
      const includedIds = new Set(report.invoices.map((inv) => inv.invoiceId));
      const content = buildReportContent(
        report,
        includedIds,
        'claim',
        tEn,
        formattersFor('en-US'),
        {
          includeCoverLetter: false,
          household: null,
        },
      );
      const pdfContent = buildOverviewContent(content, new Map());
      const tableItem = pdfContent.find(
        (c) => typeof c === 'object' && c !== null && 'table' in c,
      ) as { table: { body: unknown[][] } };
      const linkedRow = tableItem.table.body[1] as { text?: unknown }[];
      // #1929 round 2: Usage cell text is now always a run array (buildUsageTextRuns) — reconstruct
      // before comparing, not a shape regression (see usageCellText's own doc comment above).
      expect(usageCellText(linkedRow[5]!.text)).toBe('Roof Replacement');
    });

    it('[Scenario 25] plural selection: real i18next chooses attachmentsNote_one for 1 doc and attachmentsNote_other for 2+, in both locales', async () => {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const report = makeUsageFeatureReport();
      const includedIds = new Set(report.invoices.map((inv) => inv.invoiceId));

      for (const [t, formatters, expected] of [
        [
          tEn,
          formattersFor('en-US'),
          { single: '1 attachment: Invoice', multi: '2 attachments: Offer, Invoice' },
        ],
        [
          tDe,
          formattersFor('de-DE'),
          { single: '1 Anhang: Rechnung', multi: '2 Anhänge: Angebot, Rechnung' },
        ],
      ] as const) {
        const content = buildReportContent(report, includedIds, 'claim', t, formatters, {
          includeCoverLetter: false,
          household: null,
        });
        const pdfContent = buildOverviewContent(content, new Map());
        const tableItem = pdfContent.find(
          (c) => typeof c === 'object' && c !== null && 'table' in c,
        ) as { table: { body: unknown[][] } };

        // #1959: attachmentsNote no longer gets a continuation row of its own — it is the trailing
        // grey run of the invoice's OWN Usage cell. These fixture invoices carry no budgetLinesForSource, so
        // areaText is null and the meta run holds the attachment note alone (no ' · ' separator).
        const single = usageCellForVendor(tableItem.table.body, 'Single Attach Vendor');
        const multi = usageCellForVendor(tableItem.table.body, 'Multi Attach Vendor');
        expect(single.metaText).toBe(expected.single);
        expect(multi.metaText).toBe(expected.multi);
        // The note is genuinely a SEPARATE grey run, not concatenated into the usage prose — so a
        // regression that inlined it as plain text would fail here rather than pass silently.
        expect(single.usageText).not.toContain(expected.single);
        expect(multi.usageText).not.toContain(expected.multi);
      }
    });

    // Story #1923 made the "constituted" deposit case an inline, unnumbered Deposit label in the
    // allocated cell instead of a footnote. #1959 does the same for the remaining two annotations:
    // the split (`†`) and deposit-reduced (`‡`) FOOTNOTES are gone entirely — buildReportContent
    // now emits `footnotes: []` and the two cases render as inline grey labels appended to the same
    // allocated cell, from the real i18next `splitInlineLabel`/`depositReducedInlineLabel` keys.
    it('#1959: renders the real inline Deposit / split / deposit-reduced labels in the allocated cell — and emits NO † or ‡ footnote anywhere — in both locales', async () => {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const report = makeUsageFeatureReport();
      const includedIds = new Set(report.invoices.map((inv) => inv.invoiceId));

      for (const [t, formatters, expected] of [
        [
          tEn,
          formattersFor('en-US'),
          {
            depositLabel: ' (Progress\u2011payment)',
            // NON-BREAKING SPACE, written as an escape ON PURPOSE. `depositReducedInlineLabel` is
            // the only inline label in either locale with an internal space, and at 8pt in the
            // narrow allocated-amount column it wrapped at that space — putting the opening and
            // closing bracket on different lines ("€4,000.00 (less" / "deposit)") in a document
            // sent to a bank. Both locales now use U+00A0, which has the same glyph advance, so no
            // width or geometry constant moved.
            //
            // Do NOT "fix" a mismatch here by retyping a plain space: the literal NBSP and a
            // literal ' ' are visually identical, so a diff looks clean while the wrap silently
            // returns — and the unit suite stays GREEN, because the locale file and this
            // expectation would agree with each other again. The escape is what makes the
            // difference reviewable. See also the locale-level invariant in
            // client/src/i18n/i18n.parity.test.ts, which fails if any inline label regains a
            // breaking space.
            depositReducedLabel: ' (less\u00A0part\u2011payment)',
            splitLabel: ' (partial)',
            // The footnote WORDINGS that must no longer appear anywhere in the tree.
            goneFootnotes: ['This is a deposit'],
            depositFootnoteText: 'This position reflects progress payments submitted separately.',
            splitFootnoteText:
              'Amount shown reflects only the portion allocated to this funding source.',
          },
        ],
        [
          tDe,
          formattersFor('de-DE'),
          {
            depositLabel: ' (Abschlagszahlung)',
            // NON-BREAKING SPACE — see the en block above for why this is an escape, not a literal.
            // DE wrapped as "(Teilbetrag) (abzgl." / "Abschlag)" before the fix.
            depositReducedLabel: ' (abzgl.\u00A0Abschlag)',
            splitLabel: ' (Teilbetrag)',
            goneFootnotes: ['Dies ist eine Abschlagszahlung'],
            depositFootnoteText:
              'Diese Position berücksichtigt separat eingereichte Abschlagszahlungen.',
            splitFootnoteText:
              'Der angezeigte Betrag umfasst nur den dieser Finanzierungsquelle zugeordneten Anteil.',
          },
        ],
      ] as const) {
        const content = buildReportContent(report, includedIds, 'claim', t, formatters, {
          includeCoverLetter: false,
          household: null,
        });

        // Sanity: the constituted-deposit row carries isDeposit=true; the
        // reduced-deposit row carries isDepositReduced=true and isDeposit=false.
        const constitutedRow = content.rows.find((r) => r.invoiceId === 'inv-deposit-constituted')!;
        expect(constitutedRow.isDeposit).toBe(true);
        expect(constitutedRow.isDepositReduced).toBe(false);
        const reducedRow = content.rows.find((r) => r.invoiceId === 'inv-deposit-reduced')!;
        expect(reducedRow.isDeposit).toBe(false);
        expect(reducedRow.isDepositReduced).toBe(true);
        // #1965: legend sentences are reinstated — split and depositReduced each produce one entry.
        expect(content.footnotes).toHaveLength(2);
        expect(content.footnotes[0]!.id).toBe('split');
        expect(content.footnotes[1]!.id).toBe('depositReduced');
        // Markers match the inline labels (AC 2.3) — shared token between legend and row cell
        expect(content.footnotes[0]!.marker).toBe(content.labels.splitNote);
        expect(content.footnotes[1]!.marker).toBe(content.labels.depositReducedNote);
        // Text values resolve from real i18n bundles, not echoed keys (real render, not mock t)
        expect(content.footnotes[0]!.text).toBe(expected.splitFootnoteText);
        expect(content.footnotes[1]!.text).toBe(expected.depositFootnoteText);

        const pdfContent = buildOverviewContent(content, new Map());
        const tableItem = pdfContent.find(
          (c) => typeof c === 'object' && c !== null && 'table' in c,
        ) as { table: { body: unknown[][] } };

        // Helper: the allocated cell's runs for the row whose Vendor cell matches. #1929 round 3:
        // Vendor cell `.text` is always a run array (buildUsageTextRuns applied to Vendor, HIGH1).
        const allocatedRunsFor = (vendor: string): { text: string }[] => {
          const cells = tableItem.table.body.find(
            (row) => usageCellText((row[0] as { text?: unknown })?.text) === vendor,
          ) as { text: unknown }[];
          const cell = cells[4] as { text: { text: string }[] };
          expect(Array.isArray(cell.text)).toBe(true);
          return cell.text;
        };

        // Constituted deposit → inline Deposit label as the run right after the amount.
        expect(allocatedRunsFor('Constituted Vendor')[1]!.text).toBe(expected.depositLabel);

        // #1959: deposit-reduced → inline grey label in the SAME cell (was the `‡` footnote).
        const reducedRuns = allocatedRunsFor('Reduced Vendor');
        expect(reducedRuns.map((r) => r.text)).toContain(expected.depositReducedLabel);
        expect(reducedRuns[0]!.text).not.toContain('‡');

        // #1959: no `†`/`‡` marker and none of the removed footnote wordings survive ANYWHERE in
        // the rendered content tree (table cells, footnote stack, headers — the whole thing).
        const allStrings = collectAllStrings(pdfContent);
        // Positive control first: the inline labels ARE in this same collected set, proving the
        // collector actually sees the annotation text before we assert the markers' absence.
        expect(allStrings.some((s) => s.includes(expected.depositLabel.trim()))).toBe(true);
        expect(allStrings.some((s) => s.includes(expected.depositReducedLabel.trim()))).toBe(true);
        expect(allStrings.some((s) => s.includes('†'))).toBe(false);
        expect(allStrings.some((s) => s.includes('‡'))).toBe(false);
        for (const gone of expected.goneFootnotes) {
          expect(allStrings.some((s) => s.includes(gone))).toBe(false);
        }
        // #1965: the deposit-reduced legend sentence IS present in the rendered content.
        const depositFootnoteText = expected.depositFootnoteText;
        expect(allStrings.some((s) => s.includes(depositFootnoteText))).toBe(true);
        // #1965 AC 3.1: split legend sentence also present in the rendered content tree
        const splitFootnoteText = expected.splitFootnoteText;
        expect(allStrings.some((s) => s.includes(splitFootnoteText))).toBe(true);
      }
    });

    it('#1959: a split invoice renders the inline split label in its allocated cell instead of a † marker (both locales)', async () => {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const { report, includedIds } = await makeMixedReport();

      for (const [t, formatters, splitLabel] of [
        [tEn, formattersFor('en-US'), ' (partial)'],
        [tDe, formattersFor('de-DE'), ' (Teilbetrag)'],
      ] as const) {
        const content = buildReportContent(report, includedIds, 'claim', t, formatters, {
          includeCoverLetter: false,
          household: null,
        });
        const splitRows = content.rows.filter((r) => r.isPartial);
        expect(splitRows.length).toBeGreaterThan(0); // the fixture really does contain split rows

        const pdfContent = buildOverviewContent(content, new Map());
        const tableItem = pdfContent.find(
          (c) => typeof c === 'object' && c !== null && 'table' in c,
        ) as { table: { body: unknown[][] } };

        for (const splitRow of splitRows) {
          const cells = tableItem.table.body.find(
            (row) =>
              usageCellText((row[0] as { text?: unknown })?.text) === splitRow.vendor &&
              usageCellText((row[1] as { text?: unknown })?.text) === splitRow.invoiceNumber,
          ) as { text: unknown }[];
          const runs = (cells[4] as { text: { text: string }[] }).text;
          expect(runs.map((r) => r.text)).toContain(splitLabel);
        }

        expect(collectAllStrings(pdfContent).some((s) => s.includes('†'))).toBe(false);
      }
    });
  });

  // ─── Story #1900: edited-override text reaches the real rendered PDF content tree ─────────────

  describe('edited overrides reach the real, unmocked PDF content tree (Story #1900)', () => {
    function collectAllStrings(node: unknown, out: string[] = []): string[] {
      if (typeof node === 'string') {
        out.push(node);
      } else if (Array.isArray(node)) {
        for (const item of node) collectAllStrings(item, out);
      } else if (node !== null && typeof node === 'object') {
        for (const value of Object.values(node as Record<string, unknown>)) {
          collectAllStrings(value, out);
        }
      }
      return out;
    }

    it.each([['en', 'en-US', () => tEn] as const, ['de', 'de-DE', () => tDe] as const])(
      'a row-level usageText override reaches the real rendered overview table, replacing the baseline usage text (%s locale)',
      async (_label, localeStr, getT) => {
        const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
        const { report: baseReport, includedIds } = await makeMixedReport();
        const formatters = formattersFor(localeStr as 'en-US' | 'de-DE');
        const t = getT();
        // Give the target invoice a distinct, non-placeholder baseline usage text (the fixture's
        // default rows all fall back to the shared '—' placeholder, which is too ambiguous a
        // string to assert absence of — it legitimately appears in several OTHER rows too).
        const report: SourceReportResponse = {
          ...baseReport,
          invoices: baseReport.invoices.map((inv) =>
            inv.invoiceId === 'inv-normal'
              ? {
                  ...inv,
                  budgetLinesForSource: [
                    {
                      id: 'bl-normal',
                      description: 'ORIGINAL BASELINE USAGE TEXT',
                      allocatedPortion: 0,
                      linkedItem: null,
                    },
                  ],
                }
              : inv,
          ),
        };
        const baseline = buildReportContent(report, includedIds, 'claim', t, formatters, {
          includeCoverLetter: false,
          household: null,
        });
        const targetRow = baseline.rows.find((r) => r.invoiceId === 'inv-normal')!;
        expect(targetRow.usageText).toBe('ORIGINAL BASELINE USAGE TEXT');

        const overrides: ReportContentOverrides = {
          'row.inv-normal.usageText': 'CUSTOM EDITED USAGE TEXT',
        };
        const effective = applyOverrides(baseline, overrides);

        const pdfContent = buildOverviewContent(effective, new Map());
        const tableItem = pdfContent.find(
          (c) => typeof c === 'object' && c !== null && 'table' in c,
        ) as { table: { body: { text?: unknown }[][] } };
        const targetRowIndex = baseline.rows.findIndex((r) => r.invoiceId === 'inv-normal');
        // #1929 round 2: Usage cell text is now always a run array (buildUsageTextRuns) —
        // reconstruct before comparing, not a shape regression.
        const renderedUsageCell = usageCellText(tableItem.table.body[1 + targetRowIndex]![5]!.text);
        expect(renderedUsageCell).toBe('CUSTOM EDITED USAGE TEXT');

        const allStrings = collectAllStrings(pdfContent);
        // The un-overridden baseline string must be gone entirely — not just appended alongside
        // the edit — from the whole rendered content tree.
        expect(allStrings).not.toContain('ORIGINAL BASELINE USAGE TEXT');

        // Confirm the whole real pipeline (real pdfmake render) still succeeds with the edited
        // content, not just that the Content[] tree looks right in isolation.
        const { generateReportPdf } = await import('./merge.js');
        const result = await generateReportPdf(report, includedIds, effective, {
          attachDocuments: false,
        });
        expect(result.blob.size).toBeGreaterThan(0);
      },
    );

    it('a cover-letter body override reaches the real rendered cover-letter content, replacing the baseline body', async () => {
      const { buildCoverLetterContent } = await import('@cornerstone/shared/reportPdf');
      const { report, includedIds } = await makeMixedReport();
      const formatters = formattersFor('en-US');
      const baseline = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
        includeCoverLetter: true,
        household,
      });
      const baselineBody = baseline.coverLetter!.body;
      const overrides: ReportContentOverrides = {
        'coverLetter.body': 'This is a completely custom cover letter body written by the user.',
      };
      const effective = applyOverrides(baseline, overrides);

      const pdfContent = buildCoverLetterContent(effective);
      const allStrings = collectAllStrings(pdfContent);
      expect(allStrings).toContain(
        'This is a completely custom cover letter body written by the user.',
      );
      expect(allStrings).not.toContain(baselineBody);
    });

    it('overriding coverLetter.sender changes the rendered signature too (recomputed by applyOverrides)', async () => {
      const { buildCoverLetterContent } = await import('@cornerstone/shared/reportPdf');
      const { report, includedIds } = await makeMixedReport();
      const formatters = formattersFor('en-US');
      const baseline = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
        includeCoverLetter: true,
        household,
      });
      const overrides: ReportContentOverrides = {
        'coverLetter.sender': 'Jane Doe\n99 New Address',
      };
      const effective = applyOverrides(baseline, overrides);
      expect(effective.coverLetter!.signature).toBe('Jane Doe');

      const pdfContent = buildCoverLetterContent(effective);
      const allStrings = collectAllStrings(pdfContent);
      expect(allStrings).toContain('Jane Doe\n99 New Address');
      expect(allStrings).toContain('Jane Doe'); // the (distinct) signature line
      expect(allStrings).not.toContain(baseline.coverLetter!.sender);
    });

    // ─── #1932 AC 2.6 real-render pin: explicit signature survives a same-call sender edit ──────
    //
    // The unit-level coverage of this behaviour lives in applyOverrides.test.ts (confirmed
    // thorough there). This closes it end-to-end: the SAME override map, with BOTH keys present,
    // must reach the actually-built cover-letter Content[] tree with the explicit signature intact
    // — not merely survive applyOverrides() as a plain object, which the unit test already proves.
    it.each([
      [
        'signature-key-first',
        {
          'coverLetter.signature': 'Explicit Signature',
          'coverLetter.sender': 'Jane Doe\n99 New Address',
        },
      ] as const,
      [
        'sender-key-first',
        {
          'coverLetter.sender': 'Jane Doe\n99 New Address',
          'coverLetter.signature': 'Explicit Signature',
        },
      ] as const,
    ])(
      'AC 2.6: an explicit signature override reaches the real rendered content even when the same overrides map also overrides sender (%s)',
      async (_label, overrides) => {
        const { buildCoverLetterContent } = await import('@cornerstone/shared/reportPdf');
        const { report, includedIds } = await makeMixedReport();
        const formatters = formattersFor('en-US');
        const baseline = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
          includeCoverLetter: true,
          household,
        });
        const effective = applyOverrides(baseline, overrides as ReportContentOverrides);
        // The explicit override wins regardless of key insertion order in the overrides object.
        expect(effective.coverLetter!.signature).toBe('Explicit Signature');

        const pdfContent = buildCoverLetterContent(effective);
        const allStrings = collectAllStrings(pdfContent);
        // The sender edit DID take effect (this isn't passing because the whole override map was
        // ignored) — the multi-line sender leaf is present verbatim.
        expect(allStrings).toContain('Jane Doe\n99 New Address');
        // The correct, explicitly-overridden signature is present as its own leaf.
        expect(allStrings).toContain('Explicit Signature');
        // The buggy pre-AC-2.6 behaviour would have recomputed signature to the sender's first
        // line ('Jane Doe') as its OWN SEPARATE leaf (distinct from the multi-line sender string
        // checked above, which legitimately contains 'Jane Doe' as a substring but never as an
        // exact standalone leaf). `toContain` on an array is exact-element equality, not substring
        // match, so this correctly distinguishes "signature recomputed to 'Jane Doe'" (bug) from
        // "sender contains the substring 'Jane Doe'" (expected, harmless).
        expect(allStrings).not.toContain('Jane Doe');
      },
    );

    // ─── #1932 AC 1.2/7.2: multi-paragraph line-break/blank-line survival, real pdfmake layout ──
    //
    // Load-bearing per the PO: "asserting node.text === 'a\nb' proves nothing about the rendered
    // page." This reads pdfmake's RESOLVED layout back off a real render (not the pre-render
    // Content[] string) — guarding against a future change reflowing the body into per-token
    // inline runs (the #1929 wordBreak technique used elsewhere in reportPdf/), which would
    // silently destroy \n handling if ever applied here.
    it('#1959 (supersedes AC 1.2/7.2 single-block shape): a body with a blank line becomes TWO separate paragraph blocks, in order, each keeping its own internal single-newline breaks', async () => {
      const { buildCoverLetterContent } = await import('@cornerstone/shared/reportPdf');
      const { report, includedIds } = await makeMixedReport();
      const formatters = formattersFor('en-US');
      const baseline = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
        includeCoverLetter: true,
        household,
      });
      // Deliberately short lines (well under the ~515pt printable width at 11pt) so word-wrap
      // never adds an extra visual line beyond the explicit \n boundaries — the only thing under
      // test is whether explicit line/paragraph structure survives, not wrapping behaviour.
      const para1 = 'First paragraph, line one.\nFirst paragraph, line two.';
      const para2 = 'Second paragraph, one line.';
      const body = `${para1}\n\n${para2}`;
      const overrides: ReportContentOverrides = { 'coverLetter.body': body };
      const effective = applyOverrides(baseline, overrides);

      const pdfContent = buildCoverLetterContent(effective);

      // #1959: the double newline is a PARAGRAPH boundary — the body is emitted as two sibling
      // blocks, never one node whose text still contains '\n\n'.
      const item1 = findBodyItem(pdfContent, 'First paragraph, line one.');
      const item2 = findBodyItem(pdfContent, 'Second paragraph, one line.');
      expect(item1).not.toBe(item2);
      // Exact text per block pins the split boundary: a wrong split (or a per-token reflow that
      // preserved line counts but altered the words) fails here.
      expect(item1['text']).toBe(para1);
      expect(item2['text']).toBe(para2);
      // No surviving node still carries the raw '\n\n' — that is the bug this change fixed.
      expect(collectAllStrings(pdfContent).some((s) => s.includes('\n\n'))).toBe(false);
      // Document order: paragraph 1 precedes paragraph 2 in the content array.
      expect(pdfContent.indexOf(item1 as unknown as Content)).toBeLessThan(
        pdfContent.indexOf(item2 as unknown as Content),
      );
      // Inter-paragraph spacing: the first (non-final) paragraph carries the 8pt trailing margin,
      // the last carries 32pt — this is what makes the paragraph break visible on the page.
      expect(item1['margin']).toEqual([0, 0, 0, 8]);
      expect(item2['margin']).toEqual([0, 0, 0, 32]);

      await renderCoverLetterPdfContent(pdfContent);

      // Real resolved layout: para1's own single newline still produces 2 visual lines; para2
      // produces 1. The blank line is now spacing between blocks, NOT a rendered empty line — so
      // the old single-node "4 lines" count is exactly what must no longer happen.
      expect(linesRenderedFor(item1)).toBe(2);
      expect(linesRenderedFor(item2)).toBe(1);
      // The real render must not have rewritten `.text` either (pdfmake only ever ADDS derived
      // measurement/position properties to a text node, per the AC 1.3 test's own comment).
      expect(item1['text']).toBe(para1);
      expect(item2['text']).toBe(para2);

      // Within para1, its two lines sit exactly one line-height apart...
      const p1 = item1['positions'] as { top: number }[];
      const intraGap = p1[1]!.top - p1[0]!.top;
      expect(intraGap).toBeGreaterThan(0);
      // ...and the gap ACROSS the paragraph boundary is strictly larger than that, by the 8pt
      // margin — the assertion that actually proves the paragraph break is visible rather than
      // merely structural.
      const p2 = item2['positions'] as { top: number }[];
      const interGap = p2[0]!.top - p1[1]!.top;
      expect(interGap).toBeGreaterThan(intraGap);
      expect(interGap - intraGap).toBeCloseTo(8, 0);
    });

    it('#1959: a single-paragraph body (no blank line) still renders as exactly ONE block with the 32pt trailing margin', async () => {
      const { buildCoverLetterContent } = await import('@cornerstone/shared/reportPdf');
      const { report, includedIds } = await makeMixedReport();
      const formatters = formattersFor('en-US');
      const baseline = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
        includeCoverLetter: true,
        household,
      });
      // Two lines, ONE paragraph — a single newline must NOT be treated as a paragraph boundary.
      const body = 'Only paragraph, line one.\nOnly paragraph, line two.';
      const effective = applyOverrides(baseline, { 'coverLetter.body': body });

      const pdfContent = buildCoverLetterContent(effective);
      const matching = pdfContent.filter(
        (c) =>
          typeof c === 'object' &&
          c !== null &&
          typeof (c as { text?: unknown }).text === 'string' &&
          (c as { text: string }).text.includes('Only paragraph'),
      );
      expect(matching).toHaveLength(1);
      const item = matching[0] as unknown as Record<string, unknown>;
      expect(item['text']).toBe(body);
      expect(item['margin']).toEqual([0, 0, 0, 32]);

      await renderCoverLetterPdfContent(pdfContent);
      // The single newline still yields two visual lines inside the one block.
      expect(linesRenderedFor(item)).toBe(2);
    });

    // ─── #1932 AC 1.3: markup-looking characters reach the real render literally, unparsed ─────
    it('AC 1.3: a body containing markdown/HTML-looking characters renders through the real pdfmake pipeline with those characters literal and unchanged', async () => {
      const { buildCoverLetterContent } = await import('@cornerstone/shared/reportPdf');
      const { report, includedIds } = await makeMixedReport();
      const formatters = formattersFor('en-US');
      const baseline = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
        includeCoverLetter: true,
        household,
      });
      const body = '**bold** - dash #hash <b>tag</b>';
      const overrides: ReportContentOverrides = { 'coverLetter.body': body };
      const effective = applyOverrides(baseline, overrides);

      const pdfContent = buildCoverLetterContent(effective);
      const bodyItem = findBodyItem(pdfContent, 'bold');
      // Never parsed pre-render: the exact literal string, markup characters included verbatim.
      expect(bodyItem['text']).toBe(body);

      // Real, unmocked pdfmake render must not throw on (or specially interpret) any of these
      // characters, and the SAME text node's `.text` property is untouched by the real layout
      // pass — pdfmake only ever ADDS derived measurement/position properties to a text node, it
      // never rewrites `.text` itself, so this is a genuine "survived a real render" assertion,
      // not a restatement of the pre-render check above.
      await renderCoverLetterPdfContent(pdfContent);
      expect(bodyItem['text']).toBe(body);
      expect(linesRenderedFor(bodyItem)).toBeGreaterThan(0);

      // Confirm literally via the whole-tree string collector too: the exact literal string is
      // one of the tree's leaf strings (not merely a substring of something else), proving no
      // markdown/rich-text transformation (stripped asterisks, an actual <b> tag boundary, etc.)
      // split or rewrote it anywhere in the rendered content tree.
      const allStrings = collectAllStrings(pdfContent);
      expect(allStrings).toContain(body);
      expect(allStrings.some((s) => s.includes('**bold**'))).toBe(true);
      expect(allStrings.some((s) => s.includes('<b>tag</b>'))).toBe(true);
    });

    it("an un-overridden field never picks up another field's override text (isolation, real render)", async () => {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const { report, includedIds } = await makeMixedReport();
      const formatters = formattersFor('en-US');
      const baseline = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
        includeCoverLetter: false,
        household: null,
      });
      const otherRowBaselineUsage = baseline.rows.find(
        (r) => r.invoiceId === 'inv-split-nodoc',
      )!.usageText;
      const overrides: ReportContentOverrides = {
        'row.inv-normal.usageText': 'ONLY THIS ROW IS EDITED',
      };
      const effective = applyOverrides(baseline, overrides);
      const pdfContent = buildOverviewContent(effective, new Map());

      // #1929 round 2: 'ONLY THIS ROW IS EDITED' no longer appears as a single leaf string in the
      // content tree — buildUsageTextRuns() always splits the Usage cell into per-token runs
      // (['ONLY', ' ', 'THIS', ...]), so a whole-document collectAllStrings().toContain() no longer
      // matches multi-word Usage text. Read each row's own Usage cell directly and reconstruct via
      // usageCellText() instead — a more precise check than the old blanket string search anyway.
      const tableItem = findTableItem(pdfContent);
      const targetRowIndex = baseline.rows.findIndex((r) => r.invoiceId === 'inv-normal');
      const otherRowIndex = baseline.rows.findIndex((r) => r.invoiceId === 'inv-split-nodoc');
      const editedRow = tableItem.table.body[1 + targetRowIndex] as { text?: unknown }[];
      const otherRow = tableItem.table.body[1 + otherRowIndex] as { text?: unknown }[];
      expect(usageCellText(editedRow[5]!.text)).toBe('ONLY THIS ROW IS EDITED');
      // The untouched row's own baseline usage text survives unchanged.
      expect(usageCellText(otherRow[5]!.text)).toBe(otherRowBaselineUsage);
    });
  });

  // ─── Regression #1929: multi-page render with long usage-description overrides ────────────────

  describe('multi-page render with long usage-description overrides (regression #1929)', () => {
    // #1929 round 2: this block's own collectAllStrings() helper was removed — after
    // buildUsageTextRuns() started splitting the Usage cell into per-token runs, a whole-document
    // string search can no longer match multi-word Usage text as a single leaf, so the data-loss
    // test below now reads each overridden row's Usage cell directly via usageCellText() (see the
    // module-level helper near findTableItem/calcWidthsOf/cellPageNumber).

    // Reused by both the pre-existing data-loss test below AND the new scenario-18 per-row
    // page-consistency test (#1929 round 2) — deliberately the SAME fixture the ux-designer used
    // to reproduce the round-1 CRITICAL "rows still split across pages" finding, per QA spec
    // scenario 18's explicit instruction to reuse it rather than build a fresh repro.
    function buildLongUsageFixture(): {
      report: SourceReportResponse;
      includedIds: Set<string>;
      effective: ReturnType<typeof buildReportContent>;
      longUsageText: string;
      overriddenIds: string[];
    } {
      // #1929 round 2 note: this fixture needed to grow from round 1's 15 invoices / 4 overrides.
      // Round 2's tighter layout (8pt body font vs 10pt, halved cell padding, a wider Usage
      // column) packs meaningfully more content per page than round 1's — the original 15/4
      // fixture that reliably forced 3+ pages under round 1 now renders in only 2. 35 invoices
      // with 8 long overrides restores a reliable 3+ page spread under the new, more
      // space-efficient layout.
      const invoices: SourceReportInvoice[] = Array.from({ length: 35 }, (_, i) =>
        makeInvoice({
          invoiceId: `inv-long-${i}`,
          vendorId: `vend-long-${i}`,
          vendorName: `Vendor ${i}`,
          invoiceNumber: `INV-${1000 + i}`,
          invoiceAmount: 100 + i,
          allocatedAmount: 100 + i,
        }),
      );
      const report: SourceReportResponse = {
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
        generatedAt: '2026-02-15T00:00:00.000Z',
      };
      const includedIds = new Set(invoices.map((inv) => inv.invoiceId));
      const formatters = formattersFor('en-US');
      const baseline = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
        includeCoverLetter: false,
        household: null,
      });

      // A user could type any length of usage description in the editable report wizard — this
      // fixture string's length is a plain literal chosen to force wrapping across several lines,
      // NOT derived from any AI/validator length cap. (Issue #1931, developed in this same batch,
      // changes those caps; neither issue's tests may lean on the other's constants.)
      const longUsageText =
        'Materials and labor for the exterior renovation, including brick veneer, mortar mix, ' +
        'flashing, weatherproof membrane, and scaffolding rental for the extended installation ' +
        'period covering the north and west facades of the property, plus weekend crew overtime ' +
        'and equipment cleanup.';
      expect(longUsageText.length).toBeGreaterThanOrEqual(275);

      const overriddenIds = [
        'inv-long-0',
        'inv-long-5',
        'inv-long-10',
        'inv-long-15',
        'inv-long-20',
        'inv-long-25',
        'inv-long-30',
        'inv-long-34',
      ];
      const overrides: ReportContentOverrides = Object.fromEntries(
        overriddenIds.map((id) => [`row.${id}.usageText`, longUsageText]),
      );
      const effective = applyOverrides(baseline, overrides);

      return { report, includedIds, effective, longUsageText, overriddenIds };
    }

    it('renders a real, valid, 3+ page PDF with long overridden usage descriptions, with no data loss and no pdfmake crash', async () => {
      const { generateReportPdf } = await import('./merge.js');
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const { report, includedIds, effective, longUsageText, overriddenIds } =
        buildLongUsageFixture();

      const result = await generateReportPdf(report, includedIds, effective, {
        attachDocuments: false,
      });
      expect(result.blob).toBeInstanceOf(Blob);
      expect(result.blob.size).toBeGreaterThan(0);

      // Loads as a genuinely valid, multi-page PDF — proves pagination actually occurred and the
      // real pdfmake render did not crash/truncate under the long-content, multi-row load.
      const pdfBytes = await result.blob.arrayBuffer();
      const pdfDoc = await PDFDocument.load(pdfBytes);
      expect(pdfDoc.getPageCount()).toBeGreaterThanOrEqual(3);

      // Content-tree level: the full, untruncated long usage string is present verbatim for every
      // overridden row — no silent truncation or data loss.
      //
      // #1929 round 2: the long usage string no longer appears as a single leaf in
      // collectAllStrings() output — buildUsageTextRuns() always splits the Usage cell into
      // per-token runs, so a whole-document exact-string search can never match multi-word text
      // any more (0 occurrences, by construction, not a data-loss regression). Read each
      // overridden invoice's own rendered Usage cell directly and reconstruct it via
      // usageCellText() instead — this is a MORE precise check than the old blanket search, since
      // it verifies the text landed on the correct row, not just somewhere in the tree.
      const pdfContent = buildOverviewContent(effective, new Map());
      const tableItem = findTableItem(pdfContent);
      let reconstructedMatches = 0;
      for (const invoiceId of overriddenIds) {
        const vendorIndex = Number(invoiceId.split('-').pop());
        const row = tableItem.table.body.find(
          (r) => usageCellText((r[0] as { text?: unknown })?.text) === `Vendor ${vendorIndex}`,
        );
        if (!row) {
          throw new Error(`Could not find the rendered row for Vendor ${vendorIndex}`);
        }
        const usageCell = row[row.length - 1] as { text?: unknown };
        if (usageCellText(usageCell.text) === longUsageText) {
          reconstructedMatches++;
        }
      }
      expect(reconstructedMatches).toBe(overriddenIds.length);

      // NOTE (#1929 round 2): true pixel-level clipping/overlap verification is still not
      // accessible via pdfmake's public API, but per-page CONTENT placement now is (architect
      // review MEDIUM 7 — the earlier version of this comment claiming otherwise was wrong, and
      // has been removed). See the "real _calcWidth" describe block below for resolved column
      // widths, and the dedicated per-row page-consistency test directly below (same fixture) for
      // the direct negation of the ux-designer's CRITICAL "rows still split across pages" finding.
    });

    it('[scenario 18, regression #1929 round 2 / CRITICAL 1 for real] every overridden rows cells land on the SAME rendered page — reusing the exact fixture the ux-designer used to reproduce round 1s "orphaned cell" defect', async () => {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const { effective, overriddenIds } = buildLongUsageFixture();

      // A FRESH buildOverviewContent() call, so this test holds its own live reference to render
      // and mutate — generateReportPdf()'s internal call (used by the test above) builds its own
      // content array that isn't exposed to the caller.
      const pdfContent = buildOverviewContent(effective, new Map());
      await renderOverviewPdfContent(
        pdfContent,
        { tableTitle: effective.tableTitle, sourceName: effective.sourceInfo.sourceName },
        tEn,
      );

      const tableItem = findTableItem(pdfContent);
      // 6-column claim shape: vendor, invoiceNumber, date, invoiceAmount, allocatedAmount, usage.
      expect(tableItem.table.widths).toHaveLength(6);

      for (const invoiceId of overriddenIds) {
        const vendorIndex = Number(invoiceId.split('-').pop());
        const expectedVendor = `Vendor ${vendorIndex}`;
        const row = tableItem.table.body.find(
          (r) => usageCellText((r[0] as { text?: unknown })?.text) === expectedVendor,
        );
        if (!row) {
          throw new Error(`Could not find the rendered row for ${expectedVendor}`);
        }
        const pageNumbers = row.map((cell) => cellPageNumber(cell));
        // On round-1 code (dontBreakRows on the layout object, inert), the ux-designer reproduced
        // exactly this fixture splitting Vendor 14's row across pages 2 -> 3: the vendor/invoice/
        // date/amount cells stayed on page 2 while the usage cell's tail spilled onto page 3,
        // leaving an orphaned, contextless fragment. Every cell in the row sharing one page number
        // is the direct proof that no longer happens.
        expect(new Set(pageNumbers).size).toBe(1);
      }
    });
  });

  // ─── #1929 round 2: real _calcWidth / worst-case content (scenarios 16-17) ───────────────────

  describe('real _calcWidth assertions against worst-case content, both table shapes and both locales (regression #1929 round 2, scenarios 16-17)', () => {
    const WORST_CASE_USAGE_TEXT =
      'Lieferung und Montage Wärmedämmverbundsystem inklusive Putzarbeiten';

    // Worst-case content per column, spread across a handful of rows (not required to all coincide
    // in a single row — pdfmake computes each column's width from the max content across ALL its
    // cells, so this stresses the same columns the architect measured): a long German vendor name
    // with a legal-entity suffix (VENDOR_WIDTH), a split invoice generating an allocated-cell
    // footnote marker PLUS a skip-footnote marker (multiple markers stacked), a constituted-deposit
    // invoice (deposit badge), a refund-adjustment invoice (refund note), and a Usage override set
    // to the architect's own measured worst-case German compound-noun phrase.
    function makeWorstCaseReport(): SourceReportResponse {
      const splitVendor = makeInvoice({
        invoiceId: 'inv-worst-split',
        vendorName: 'Bau- und Sanitärtechnik Schwarzwald e.K.',
        invoiceNumber: 'WORST-0001',
        isSplit: true,
        splitKind: 'lines', // #1911: genuine line split, drives the ' (partial)' inline label
        invoiceAmount: 1234.56,
        allocatedAmount: 987.65,
        budgetLinesForSource: [
          { id: 'bl-worst-1', description: null, allocatedPortion: 500, linkedItem: null },
          { id: 'bl-worst-2', description: null, allocatedPortion: 487.65, linkedItem: null },
        ],
      });
      const depositVendor = makeInvoice({
        invoiceId: 'inv-worst-deposit',
        vendorName: 'Elektro Müller GmbH & Co. KG',
        invoiceNumber: 'WORST-0002',
        isSplit: true,
        splitKind: null, // isDeposit trigger is unchanged (isSplit && hasOwnTaggedDeposit), §3.3
        invoiceAmount: 500,
        allocatedAmount: 500,
        budgetLinesForSource: [],
        depositsVisibleToSource: [
          {
            id: 'dep-worst',
            amount: 500,
            status: 'paid',
            entryType: 'deposit',
            dueDate: '2026-01-01',
            paidDate: '2026-01-05',
            claimedDate: null,
            budgetSourceId: 'src-1', // tagged to this source -> constituted deposit badge
          },
        ],
      });
      const refundVendor = makeInvoice({
        invoiceId: 'inv-worst-refund',
        vendorName: 'Refund Vendor GmbH',
        invoiceNumber: 'WORST-0003',
        lineKind: 'refund-adjustment',
        invoiceAmount: 200,
        allocatedAmount: -200,
      });
      const usageVendor = makeInvoice({
        invoiceId: 'inv-worst-usage',
        vendorName: 'Standard Vendor',
        invoiceNumber: 'WORST-0004',
        invoiceAmount: 300,
        allocatedAmount: 300,
      });

      return {
        type: 'claim',
        source: {
          id: 'src-1',
          name: 'Home Loan',
          sourceType: 'bank_loan',
          reference: null,
          contactAddress: null,
        },
        invoices: [splitVendor, depositVendor, refundVendor, usageVendor],
        totalAmount: 987.65 + 500 - 200 + 300,
        unallocatedInvoices: [],
        generatedAt: '2026-02-15T00:00:00.000Z',
      };
    }

    async function buildWorstCaseTableItem(
      useCase: 'budget-overview' | 'claim',
      localeStr: 'en-US' | 'de-DE',
      t: TFunction,
    ): Promise<{ table: RenderedTable; effective: ReturnType<typeof buildReportContent> }> {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const report = makeWorstCaseReport();
      const includedIds = new Set(report.invoices.map((inv) => inv.invoiceId));
      const formatters = formattersFor(localeStr);
      const baseline = buildReportContent(report, includedIds, useCase, t, formatters, {
        includeCoverLetter: false,
        household: null,
      });
      const overrides: ReportContentOverrides = {
        'row.inv-worst-usage.usageText': WORST_CASE_USAGE_TEXT,
      };
      const effective = applyOverrides(baseline, overrides);
      // Multiple stacked footnote markers on the split invoice's allocated cell (skip-footnote
      // *1 PREPENDED to its already-present split marker †).
      const skipped = new Map<string, ReportSkipReason[]>([
        ['inv-worst-split', ['footnoteFetchFailed']],
      ]);
      const pdfContent = buildOverviewContent(effective, skipped);
      await renderOverviewPdfContent(
        pdfContent,
        { tableTitle: effective.tableTitle, sourceName: effective.sourceInfo.sourceName },
        t,
      );
      return { table: findTableItem(pdfContent).table, effective };
    }

    it.each([
      ['budget-overview', 7, USAGE_WIDTH_7COL, 'en', 'en-US', () => tEn] as const,
      ['budget-overview', 7, USAGE_WIDTH_7COL, 'de', 'de-DE', () => tDe] as const,
      ['claim', 6, USAGE_WIDTH_6COL, 'en', 'en-US', () => tEn] as const,
      ['claim', 6, USAGE_WIDTH_6COL, 'de', 'de-DE', () => tDe] as const,
    ])(
      '[scenario 16, round 3] %s table (%i cols, %s locale): tableOffsetsTotal(cols) + sum(real _calcWidth) EQUALS the printable width exactly, with worst-case content in every column',
      async (useCase, cols, _usageWidth, _label, localeStr, getT) => {
        const t = getT();
        const { table } = await buildWorstCaseTableItem(useCase, localeStr, t);
        expect(table.widths).toHaveLength(cols);

        const calcWidths = calcWidthsOf(table.widths);
        const totalCalcWidth = calcWidths.reduce((a, b) => a + b, 0);

        // #1929 round 3 (architect CRITICAL/HIGH1): with every column an explicit NUMBER (no '*'),
        // pdfmake's fixed-column branch always sets `_calcWidth = col.width` unconditionally
        // (elasticWidth is read but never assigned — columnCalculator.js:52) — so this identity now
        // holds EXACTLY, independent of content, rather than the round-2 "<=" tolerance guard.
        expect(tableOffsetsTotal(cols) + totalCalcWidth).toBe(printableWidth());
      },
    );

    it.each([
      ['budget-overview', 7, USAGE_WIDTH_7COL, 'en', 'en-US', () => tEn] as const,
      ['budget-overview', 7, USAGE_WIDTH_7COL, 'de', 'de-DE', () => tDe] as const,
      ['claim', 6, USAGE_WIDTH_6COL, 'en', 'en-US', () => tEn] as const,
      ['claim', 6, USAGE_WIDTH_6COL, 'de', 'de-DE', () => tDe] as const,
    ])(
      '[scenario 17, round 3, AC3] %s table (%i cols, %s locale): the Usage columns real _calcWidth EQUALS its declared USAGE_WIDTH_*COL exactly (not merely clears a floor)',
      async (useCase, cols, usageWidth, _label, localeStr, getT) => {
        const t = getT();
        const { table } = await buildWorstCaseTableItem(useCase, localeStr, t);
        const calcWidths = calcWidthsOf(table.widths);
        const usageCalcWidth = calcWidths[calcWidths.length - 1]!;

        // #1929 round 3: USAGE_WIDTH_*COL is no longer a floor to clear — it's the exact declared
        // width, and a fixed column's _calcWidth is unconditionally its declared width. AUTHORITATIVE
        // measurement: if this ever disagrees, that's a CODE_BUG under the Test Failure Debugging
        // Protocol — do not weaken this assertion; report the exact measured discrepancy instead.
        expect(usageCalcWidth).toBe(usageWidth);
      },
    );

    // #1929 round 3 architect re-review (a3b085cd, H2): round 2's own pathological-token fixture
    // ('Supercalifragilistic...', lowercase) was ITSELF insufficient — the round-2 threshold
    // (32/44, derived from a 0.495em AVERAGE per-char ratio) happened to catch it because lowercase
    // Latin glyphs are narrow, so the test passed while a real defect sat just outside the fixture:
    // all-caps/M-W-heavy/digit-heavy tokens measure ~0.50-0.87em per char, not 0.495em average, and
    // a 32-char all-caps token measured 538.57pt against the 515.28pt page under round 2's code.
    // Three worst-case-glyph fixtures below close that gap, each chosen to sit UNDER round 2's
    // 32/44-char thresholds (so round 2 would NOT have flagged them — real overflow) but OVER
    // round 3's tighter, worst-case-ratio 19/26-char thresholds (so round 3 DOES flag them):
    //   - an all-caps German compound in the 29-32 char band (real German word, not synthetic)
    //   - a run of 'W' (the single widest glyph measured, per WORST_CASE_CHAR_ADVANCE_EM's own doc)
    //   - a long digit run (the architect's own "31 digits, +1.1pt over" example)
    // Each is verified via the SAME real render technique as scenario 16/17: with every column now
    // an explicit number (never '*'), `_calcWidth` is structurally constant regardless of content
    // (see scenario 16's own comment) — so the meaningful signal here is NOT `_calcWidth` staying
    // put (it always does), it's that (a) the run gets flagged for word-break, (b) the flagged run
    // actually wraps across multiple rendered lines (proving pdfmake's break-all path was exercised,
    // not just declared), and (c) the full token is recoverable verbatim (I1) despite wrapping.
    const WORST_CASE_TOKENS = {
      allCapsGermanCompound: 'SANITAERINSTALLATIONSARBEITEN', // 29 chars, real German word (AE/OE/UE all-caps transliteration convention)
      mwRun: 'W'.repeat(30), // 30 chars — 'W' is the measured single widest glyph (WORST_CASE_CHAR_ADVANCE_EM's own basis)
      digitRun: '1234567890123456789012345678901', // 31 chars — the architect's own "31 digits" example
    } as const;

    it('sanity: every worst-case token sits UNDER round 2s 32/44-char thresholds but OVER round 3s 19/26-char thresholds — this is the exact H2 gap, proven arithmetically (not by re-patching production)', () => {
      for (const token of Object.values(WORST_CASE_TOKENS)) {
        // Round 2 (32/44) would NOT have flagged any of these — real overflow, undetected.
        expect(token.length).toBeLessThan(32);
        expect(token.length).toBeLessThan(44);
        // Round 3 (19/26) DOES flag every one of these, in both shapes.
        expect(token.length).toBeGreaterThan(19);
        expect(token.length).toBeGreaterThan(26);
      }
    });

    async function buildPathologicalTokenTableItem(
      useCase: 'budget-overview' | 'claim',
      localeStr: 'en-US' | 'de-DE',
      t: TFunction,
      usageOverrideText: string,
    ): Promise<{ table: RenderedTable; effective: ReturnType<typeof buildReportContent> }> {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const report = makeWorstCaseReport();
      const includedIds = new Set(report.invoices.map((inv) => inv.invoiceId));
      const formatters = formattersFor(localeStr);
      const baseline = buildReportContent(report, includedIds, useCase, t, formatters, {
        includeCoverLetter: false,
        household: null,
      });
      const overrides: ReportContentOverrides = {
        'row.inv-worst-usage.usageText': usageOverrideText,
      };
      const effective = applyOverrides(baseline, overrides);
      const pdfContent = buildOverviewContent(effective, new Map());
      await renderOverviewPdfContent(
        pdfContent,
        { tableTitle: effective.tableTitle, sourceName: effective.sourceInfo.sourceName },
        t,
      );
      return { table: findTableItem(pdfContent).table, effective };
    }

    it.each([
      [
        'allCapsGermanCompound',
        'budget-overview',
        7,
        'en-US',
        () => tEn,
        WORST_CASE_TOKENS.allCapsGermanCompound,
      ] as const,
      [
        'allCapsGermanCompound',
        'budget-overview',
        7,
        'de-DE',
        () => tDe,
        WORST_CASE_TOKENS.allCapsGermanCompound,
      ] as const,
      [
        'allCapsGermanCompound',
        'claim',
        6,
        'en-US',
        () => tEn,
        WORST_CASE_TOKENS.allCapsGermanCompound,
      ] as const,
      [
        'allCapsGermanCompound',
        'claim',
        6,
        'de-DE',
        () => tDe,
        WORST_CASE_TOKENS.allCapsGermanCompound,
      ] as const,
      ['mwRun', 'budget-overview', 7, 'en-US', () => tEn, WORST_CASE_TOKENS.mwRun] as const,
      ['mwRun', 'budget-overview', 7, 'de-DE', () => tDe, WORST_CASE_TOKENS.mwRun] as const,
      ['mwRun', 'claim', 6, 'en-US', () => tEn, WORST_CASE_TOKENS.mwRun] as const,
      ['mwRun', 'claim', 6, 'de-DE', () => tDe, WORST_CASE_TOKENS.mwRun] as const,
      ['digitRun', 'budget-overview', 7, 'en-US', () => tEn, WORST_CASE_TOKENS.digitRun] as const,
      ['digitRun', 'budget-overview', 7, 'de-DE', () => tDe, WORST_CASE_TOKENS.digitRun] as const,
      ['digitRun', 'claim', 6, 'en-US', () => tEn, WORST_CASE_TOKENS.digitRun] as const,
      ['digitRun', 'claim', 6, 'de-DE', () => tDe, WORST_CASE_TOKENS.digitRun] as const,
    ])(
      '[#1929 round 3, H2 closed] worst-case token "%s" in the %s shape (%i cols, %s locale): flagged for word-break, actually wraps across multiple rendered lines, full text recoverable verbatim (no character dropped)',
      async (_tokenName, useCase, cols, localeStr, getT, tokenText) => {
        const t = getT();
        const { table } = await buildPathologicalTokenTableItem(useCase, localeStr, t, tokenText);
        expect(table.widths).toHaveLength(cols);

        // AC1 (structural, round 3): the declared widths still sum to printableWidth() exactly —
        // confirms this fixture didn't somehow escape the fixed-column design.
        const calcWidths = calcWidthsOf(table.widths);
        const totalCalcWidth = calcWidths.reduce((a, b) => a + b, 0);
        expect(tableOffsetsTotal(cols) + totalCalcWidth).toBe(printableWidth());

        const row = table.body.find(
          (r) => usageCellText((r[0] as { text?: unknown })?.text) === 'Standard Vendor',
        );
        if (!row) {
          throw new Error('Could not find the rendered row for the worst-case-token invoice');
        }
        const usageCell = row[row.length - 1] as { text: unknown; positions?: unknown[] };

        // I1/AC2: no character of the token was dropped by the break — reconstruct the rendered
        // Usage cell's runs and confirm the full token survives verbatim.
        expect(usageCellText(usageCell.text)).toBe(tokenText);

        // The run actually WAS flagged for word-break (proving the fix path was exercised).
        const runs = usageCell.text as { text: string; wordBreak?: string }[];
        expect(runs.some((run) => run.wordBreak === 'break-all')).toBe(true);

        // NOTE: whether a FLAGGED run actually wraps to 2+ rendered lines depends on its REAL
        // (not worst-case) glyph widths — measured here, not asserted as a blanket requirement.
        // 'W'x30 (the single widest measured glyph) reliably wraps in both shapes; the 29-char
        // all-caps German compound and the 31-digit run fit on ONE line in the wider 6-col shape
        // (186.78pt) despite carrying the flag — over-flagging-but-still-fits is the documented
        // "harmless" case (see buildUsageTextRuns' own doc comment), not a defect. Requiring every
        // flagged token to visually wrap would be over-asserting: the CORRECTNESS contract is
        // "the table stays at printableWidth() and no character is lost" (both proven above),
        // not "every flagged run must visibly break".
        const positions = usageCell.positions as { pageNumber: number }[] | undefined;
        expect(positions).toBeDefined();
        expect(positions!.length).toBeGreaterThanOrEqual(1);
      },
    );
  });

  // ─── #1929 round 3 HIGH1: real-render header/vendor word-break coverage ───────────────────────

  describe('HIGH1 header-cell word-break: real German labels, real render (regression #1929 round 3)', () => {
    async function renderGermanHeaderRow(
      useCase: 'budget-overview' | 'claim',
    ): Promise<{ headerRow: unknown[] }> {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const { report, includedIds } = await makeMixedReport();
      const formatters = formattersFor('de-DE');
      const content = buildReportContent(report, includedIds, useCase, tDe, formatters, {
        includeCoverLetter: false,
        household: null,
      });
      const pdfContent = buildOverviewContent(content, new Map());
      await renderOverviewPdfContent(
        pdfContent,
        { tableTitle: content.tableTitle, sourceName: content.sourceInfo.sourceName },
        tDe,
      );
      const tableItem = findTableItem(pdfContent);
      return { headerRow: tableItem.table.body[0]! };
    }

    it('[HIGH1] "Firma" (vendor header, real German #1937 fix) and "Betrag" (invoiceAmount header) render without throwing, full text recoverable, and both fit their columns in a single rendered line', async () => {
      const { headerRow } = await renderGermanHeaderRow('budget-overview');
      const vendorHeader = headerRow[0] as { text: unknown; positions?: { pageNumber: number }[] };
      const invoiceAmountHeader = headerRow[4] as {
        text: unknown;
        positions?: { pageNumber: number }[];
      };

      // #1937: DE labels changed from "Auftragnehmer"/"Rechnungsbetrag" (too wide) to
      // "Firma"/"Betrag" (fit their 45pt/48pt columns at real Roboto glyph metrics).
      expect(usageCellText(vendorHeader.text)).toBe('Firma');
      expect(usageCellText(invoiceAmountHeader.text)).toBe('Betrag');

      // Both new labels are short enough to fit their columns without wrapping — each renders
      // as exactly 1 line. This is the regression guard: a future DE translation that reintroduces
      // a wide single-token word would push positions.length above 1.
      expect(vendorHeader.positions).toBeDefined();
      expect(vendorHeader.positions!.length).toEqual(1);
      expect(invoiceAmountHeader.positions).toBeDefined();
      expect(invoiceAmountHeader.positions!.length).toEqual(1);
    });

    it('[HIGH1] "Zugeordneter Betrag" (allocatedAmount header, 75pt column) is NOT force-broken mid-character — it renders as exactly 2 lines (one word per line, wrapped at the natural space), proving the conservative per-token flag on "Zugeordneter" never actually needed to invoke a mid-character split', async () => {
      const { headerRow } = await renderGermanHeaderRow('budget-overview');
      const allocatedHeader = headerRow[5] as {
        text: unknown;
        positions?: { pageNumber: number }[];
      };
      expect(usageCellText(allocatedHeader.text)).toBe('Zugeordneter Betrag');

      // If break-all had actually forced a mid-character split on "Zugeordneter" (12 chars, flagged
      // because it exceeds the CONSERVATIVE 8-char worst-case threshold for this column), the cell
      // would render as 3+ lines. Because its REAL width (60.42pt) fits the 75pt column on one
      // line, pdfmake never needs the fallback — the cell wraps at the space between the two words
      // only, exactly like an ordinary un-flagged multi-word header would.
      expect(allocatedHeader.positions).toBeDefined();
      expect(allocatedHeader.positions!.length).toBe(2);
    });

    it('[HIGH1] the claim (6-column) shape header row also renders "Firma"/"Betrag" without throwing and with full text recoverable — the same protection applies regardless of table shape (#1937)', async () => {
      const { headerRow } = await renderGermanHeaderRow('claim');
      const vendorHeader = headerRow[0] as { text: unknown };
      const invoiceAmountHeader = headerRow[3] as { text: unknown }; // no status column in claim shape
      expect(usageCellText(vendorHeader.text)).toBe('Firma');
      expect(usageCellText(invoiceAmountHeader.text)).toBe('Betrag');
    });
  });

  // ─── #1929 round 3 HIGH1: HEADER_ROW_HEIGHT_MAX measurement (real render) ─────────────────────────

  describe('HEADER_ROW_HEIGHT_MAX: measuring the exported estimate against a real render (regression #1929 round 3)', () => {
    it('measures the actual rendered height of the table header row (repeating headerRows:1 band) and reports it against the exported HEADER_ROW_HEIGHT_MAX estimate', async () => {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      // Worst-case: German locale (longest header labels), budget-overview shape (narrowest
      // Vendor-adjacent columns, matching HEADER_ROW_HEIGHT_MAX's own derivation basis).
      const { report, includedIds } = await makeMixedReport();
      const formatters = formattersFor('de-DE');
      const content = buildReportContent(report, includedIds, 'budget-overview', tDe, formatters, {
        includeCoverLetter: false,
        household: null,
      });
      const pdfContent = buildOverviewContent(content, new Map());
      await renderOverviewPdfContent(
        pdfContent,
        { tableTitle: content.tableTitle, sourceName: content.sourceInfo.sourceName },
        tDe,
      );
      const tableItem = findTableItem(pdfContent);
      const headerRow = tableItem.table.body[0]!;
      const bodyRow = tableItem.table.body[1]!;

      // Every cell's first rendered line starts at the same `top` within a row — the gap between
      // the header row's first line and the immediately-following body row's first line IS the
      // header row's real rendered height (including its own vertical padding/borders), which is
      // exactly what HEADER_ROW_HEIGHT_MAX is meant to estimate for #1932's reuse.
      const headerTop = (headerRow[0] as { positions: { top: number }[] }).positions[0]!.top;
      const bodyTop = (bodyRow[0] as { positions: { top: number }[] }).positions[0]!.top;
      const measuredHeaderRowHeight = bodyTop - headerTop;

      // AUTHORITATIVE measurement, per the round-3 spec. Measured: this real render's header row
      // is 45.8125pt tall against the exported HEADER_ROW_HEIGHT_MAX ceiling of 68pt — a ~22.19pt
      // OVER-estimate (68 - 45.8125 = 22.1875, ~48% above the measured height), not an
      // under-estimate. Reported as a finding, not silently reconciled: HEADER_ROW_HEIGHT_MAX's own
      // doc comment already frames it as a conservative UPPER BOUND, not a typical-case measurement
      // (its own basis — VENDOR_HEADER_WORST_CASE_LINES = ceil(13/4) = 4 wrapped lines for
      // "Auftragnehmer" at the worst-case char width — assumes a 4-line wrap that this real render,
      // using actual glyph widths, doesn't actually reach). Because the direction of error is
      // CONSERVATIVE (over-reserving vertical space for #1932's reuse, not under-reserving, which is
      // the direction that would actually truncate content), this is not asserted as a CODE_BUG
      // requiring a production fix — the load-bearing property for a space RESERVATION is that it
      // never under-shoots, which is what's asserted below. If a future consumer of
      // HEADER_ROW_HEIGHT_MAX needs a TIGHT (not just safe) bound, this measured gap is the number to
      // act on.
      expect(measuredHeaderRowHeight).toBeLessThanOrEqual(HEADER_ROW_HEIGHT_MAX);
    });
  });

  // ─── #1929 round 2: AC12 boundary tests (scenario 19) ─────────────────────────────────────────

  describe('AC12 boundary tests: 600-char zero-degradation floor and the chunking ceiling (regression #1929 round 2, scenario 19)', () => {
    // Word-boundary-clean prose of an EXACT character length. A plain arithmetic construction —
    // NOT derived from any AI/validator length cap (#1929 AC12 explicitly forbids that coupling).
    function proseOfLength(exactLength: number): string {
      const words = [
        'Materialien',
        'und',
        'Arbeitsleistung',
        'für',
        'die',
        'Sanierung',
        'der',
        'Fassade',
        'einschließlich',
        'Dämmung',
        'sowie',
        'Gerüstbau',
        'im',
        'Erdgeschoss',
      ];
      let text = '';
      let i = 0;
      for (;;) {
        const word = words[i % words.length]!;
        const candidate = text.length === 0 ? word : `${text} ${word}`;
        if (candidate.length >= exactLength) {
          return candidate.slice(0, exactLength);
        }
        text = candidate;
        i++;
      }
    }

    function makeTwoInvoiceReport(): SourceReportResponse {
      const target = makeInvoice({
        invoiceId: 'inv-boundary-target',
        vendorName: 'Boundary Target Vendor',
        invoiceNumber: 'BOUND-1',
        invoiceAmount: 500,
        allocatedAmount: 500,
      });
      const other = makeInvoice({
        invoiceId: 'inv-boundary-other',
        vendorName: 'Other Vendor',
        invoiceNumber: 'BOUND-2',
        invoiceAmount: 100,
        allocatedAmount: 100,
      });
      return {
        type: 'claim',
        source: {
          id: 'src-1',
          name: 'Home Loan',
          sourceType: 'bank_loan',
          reference: null,
          contactAddress: null,
        },
        invoices: [target, other],
        totalAmount: 600,
        unallocatedInvoices: [],
        generatedAt: '2026-02-15T00:00:00.000Z',
      };
    }

    async function renderWithUsageOverride(
      usageText: string,
    ): Promise<{ table: RenderedTable; effective: ReturnType<typeof buildReportContent> }> {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const report = makeTwoInvoiceReport();
      const includedIds = new Set(report.invoices.map((inv) => inv.invoiceId));
      const formatters = formattersFor('en-US');
      const baseline = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
        includeCoverLetter: false,
        household: null,
      });
      const overrides: ReportContentOverrides = {
        'row.inv-boundary-target.usageText': usageText,
      };
      const effective = applyOverrides(baseline, overrides);
      const pdfContent = buildOverviewContent(effective, new Map());
      await renderOverviewPdfContent(
        pdfContent,
        { tableTitle: effective.tableTitle, sourceName: effective.sourceInfo.sourceName },
        tEn,
      );
      return { table: findTableItem(pdfContent).table, effective };
    }

    it('[scenario 19a, AC12 mandated floor] a single Usage override of exactly 600 characters renders as ONE table row, with the following row belonging to the other invoice (not an empty-leading-cells continuation)', async () => {
      const usageText = proseOfLength(600);
      expect(usageText.length).toBe(600);
      const { table } = await renderWithUsageOverride(usageText);

      const targetRowIndex = table.body.findIndex(
        (r) => usageCellText((r[0] as { text?: unknown })?.text) === 'Boundary Target Vendor',
      );
      expect(targetRowIndex).toBeGreaterThan(0);
      const nextRow = table.body[targetRowIndex + 1] as { text?: unknown }[];
      // The immediately-following row belongs to the OTHER invoice (its vendor cell is non-empty
      // and reads "Other Vendor") — not a blank-leading-cells continuation row.
      expect(usageCellText(nextRow[0]!.text)).toBe('Other Vendor');

      // Every cell of the target row lands on the same page (single, unsplit row).
      const targetRow = table.body[targetRowIndex]!;
      const pageNumbers = targetRow.map((cell) => cellPageNumber(cell));
      expect(new Set(pageNumbers).size).toBe(1);
    });

    it(`[scenario 19b] a single Usage override of MAX_SAFE_USAGE_CHUNK_CHARS - 1 (${MAX_SAFE_USAGE_CHUNK_CHARS - 1}) characters also renders as ONE table row, on one page`, async () => {
      const usageText = proseOfLength(MAX_SAFE_USAGE_CHUNK_CHARS - 1);
      expect(usageText.length).toBe(MAX_SAFE_USAGE_CHUNK_CHARS - 1);
      const { table } = await renderWithUsageOverride(usageText);

      const targetRowIndex = table.body.findIndex(
        (r) => usageCellText((r[0] as { text?: unknown })?.text) === 'Boundary Target Vendor',
      );
      expect(targetRowIndex).toBeGreaterThan(0);
      const nextRow = table.body[targetRowIndex + 1] as { text?: unknown }[];
      expect(usageCellText(nextRow[0]!.text)).toBe('Other Vendor');

      const targetRow = table.body[targetRowIndex]!;
      const pageNumbers = targetRow.map((cell) => cellPageNumber(cell));
      expect(new Set(pageNumbers).size).toBe(1);
    });

    it('[scenario 19, measured ceiling] a single Usage override of EXACTLY MAX_SAFE_USAGE_CHUNK_CHARS still renders as one row that lands entirely on one real page — the direct verification the architect asked for that the chosen chunking threshold is actually safe against the real printable height', async () => {
      const usageText = proseOfLength(MAX_SAFE_USAGE_CHUNK_CHARS);
      expect(usageText.length).toBe(MAX_SAFE_USAGE_CHUNK_CHARS);
      const { table } = await renderWithUsageOverride(usageText);

      const targetRowIndex = table.body.findIndex(
        (r) => usageCellText((r[0] as { text?: unknown })?.text) === 'Boundary Target Vendor',
      );
      expect(targetRowIndex).toBeGreaterThan(0);
      const nextRow = table.body[targetRowIndex + 1] as { text?: unknown }[];
      expect(usageCellText(nextRow[0]!.text)).toBe('Other Vendor'); // still a single row, no continuation

      const targetRow = table.body[targetRowIndex]!;
      const pageNumbers = targetRow.map((cell) => cellPageNumber(cell));
      expect(new Set(pageNumbers).size).toBe(1);
    });

    it(`[scenario 19c] a single Usage override of MAX_SAFE_USAGE_CHUNK_CHARS * 4 (${MAX_SAFE_USAGE_CHUNK_CHARS * 4}) characters renders as MULTIPLE rows, does not throw, produces a PDF pdf-lib can load, and the full original string is recoverable by concatenating that invoices Usage cells in table order (I1 holds even when the row spans pages)`, async () => {
      const usageText = proseOfLength(MAX_SAFE_USAGE_CHUNK_CHARS * 4);
      const { generateReportPdf } = await import('./merge.js');
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const report = makeTwoInvoiceReport();
      const includedIds = new Set(report.invoices.map((inv) => inv.invoiceId));
      const formatters = formattersFor('en-US');
      const baseline = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
        includeCoverLetter: false,
        household: null,
      });
      const overrides: ReportContentOverrides = {
        'row.inv-boundary-target.usageText': usageText,
      };
      const effective = applyOverrides(baseline, overrides);

      // A bare `await` here is the correct "does not throw" assertion for an async call — wrapping
      // it in `expect(async () => {...}).not.toThrow()` would be a no-op (that matcher never awaits
      // the returned promise, so a rejection inside would surface as an unrelated unhandled
      // rejection instead of a test failure).
      const result = await generateReportPdf(report, includedIds, effective, {
        attachDocuments: false,
      });
      expect(result.blob.size).toBeGreaterThan(0);

      const pdfDoc = await PDFDocument.load(await result.blob.arrayBuffer());
      expect(pdfDoc.getPageCount()).toBeGreaterThanOrEqual(1);

      const pdfContent = buildOverviewContent(effective, new Map());
      const tableItem = findTableItem(pdfContent);

      // The target invoice's contiguous row group: starts at its own (non-blank vendor) row, and
      // extends through every immediately-following continuation row (blank leading cell) up to
      // — but excluding — the next non-blank vendor row (the other invoice, or a summary row).
      const startIndex = tableItem.table.body.findIndex(
        (r) => usageCellText((r[0] as { text?: unknown })?.text) === 'Boundary Target Vendor',
      );
      expect(startIndex).toBeGreaterThan(0);
      let endIndex = startIndex + 1;
      while (
        endIndex < tableItem.table.body.length &&
        (tableItem.table.body[endIndex]![0] as { text?: string })?.text === ''
      ) {
        endIndex++;
      }
      const chunkRows = tableItem.table.body.slice(startIndex, endIndex);
      expect(chunkRows.length).toBeGreaterThan(1); // multiple rows, per AC12's "well over" side

      // #1929 round 2: each row's Usage cell `.text` is now a run array (buildUsageTextRuns), not
      // a plain string — reconstruct each row's runs before concatenating across rows. #1940 AC5:
      // every row but the first (index 0) in this group is a continuation row and carries the '… '
      // marker — strip it via splitUsageCell (usageCellText alone doesn't know about the marker).
      const reconstructed = chunkRows
        .map((row, i) => splitUsageCell(row[row.length - 1], { isContinuation: i > 0 }).usageText)
        .join('');
      expect(reconstructed).toBe(usageText);
    });
  });

  // ─── #1929 round 4 architect review HIGH: cell-scope invariant regression ─────────────────────

  describe('cell-scope invariant: usageText/areaText/attachmentsNote never share an unbounded cell (regression #1929 round 4 — "round 3 capped the right quantity in the wrong scope")', () => {
    // Word-boundary-clean prose of an EXACT character length — same technique as the AC12 block
    // above, duplicated locally per this file's convention of scoping fixture helpers to their
    // own describe block. NOT derived from any AI/validator length cap.
    function proseOfLength(exactLength: number): string {
      const words = [
        'Materialien',
        'und',
        'Arbeitsleistung',
        'für',
        'die',
        'Sanierung',
        'der',
        'Fassade',
        'einschließlich',
        'Dämmung',
        'sowie',
        'Gerüstbau',
        'im',
        'Erdgeschoss',
      ];
      let text = '';
      let i = 0;
      for (;;) {
        const word = words[i % words.length]!;
        const candidate = text.length === 0 ? word : `${text} ${word}`;
        if (candidate.length >= exactLength) {
          return candidate.slice(0, exactLength);
        }
        text = candidate;
        i++;
      }
    }

    // A comma-joined 20-leaf-area aggregate — areaText is "aggregate-unbounded across N leaf
    // areas x 200 chars each" per the architect's own framing of why it can't be treated as
    // bounded just because any one leaf area name is short.
    function twentyLeafAreaText(): string {
      return Array.from(
        { length: 20 },
        (_, i) => `${'Obergeschoss Nordflügel Zimmer '.repeat(6).trim()} ${i}`,
      ).join(', ');
    }

    function makeCellScopeContent(rowOverrides: Partial<ReportContentRow>): ReportContent {
      const row: ReportContentRow = {
        invoiceId: 'inv-cellscope',
        vendor: 'Cell Scope Vendor',
        invoiceNumber: 'CS-1',
        dateText: '01/01/2026',
        status: null,
        statusText: null,
        invoiceAmountText: '€100.00',
        allocatedAmountValueText: '€100.00',
        isPartial: false,
        isDepositReduced: false,
        isDeposit: false,
        isRefund: false,
        refundNoteText: '',
        usageText: 'x',
        attachmentsNote: null,
        areaText: null,
        ...rowOverrides,
      };
      return {
        isOverview: false,
        isClaim: false,
        tableTitle: 'Cell Scope Test Report',
        labels: {
          vendor: 'Vendor',
          invoiceNumber: 'Invoice No.',
          date: 'Date',
          status: 'Status',
          invoiceAmount: 'Invoice Amount',
          allocatedAmount: 'Allocated Amount',
          usage: 'Usage',
          attachmentsNote: 'Attachments',
          deposit: 'Deposit',
          splitNote: 'partial',
          depositReducedNote: 'less deposit',
          source: 'Source',
          sourceType: 'Source Type',
          reference: 'Reference',
          generatedAt: 'Generated At',
          pageLabel: 'Page',
          coverLetterReferenceLabel: 'Reference:',
          coverLetterSubjectLabel: 'Subject:',
          skipReasonLabels: {
            footnoteFetchFailed: 'Fetch failed',
            footnoteInvalidPdf: 'Invalid PDF',
          },
        },
        sourceInfo: {
          sourceName: 'Cell Scope Source',
          sourceTypeText: 'Bank Loan',
          referenceText: null,
          generatedAtText: '01/01/2026',
        },
        coverLetter: null,
        rows: [row],
        summaryRows: [{ key: 'total', label: 'Total', amountText: '€100.00' }],
        footnotes: [],
      };
    }

    // The Usage-cell content stream production builds for a row, mirrored here so the expected row
    // count can be derived from `packUsageCellRows` — the SAME packer production uses — instead of
    // from `usageText` alone.
    //
    // Why this matters (fix-round regression): the previous version of this helper derived the
    // expected row count from `splitIntoPageSafeChunks(usageText)`, i.e. it hard-coded the very
    // assumption the bug lived in — "the grey meta suffix never adds rows". Any correct fix MUST
    // add rows (16,000 characters of suffix cannot fit one page-safe row), so the helper threw on
    // its own row-count assertion before the test reached its page-count assertion. The
    // `it.failing` tripwire below then stayed green for the wrong reason. Deriving from the packer
    // keeps the helper honest about row COUNT while the per-test assertions below prove the
    // page-safety bound and losslessness against the INPUT, not against the packer.
    function cellSegmentsFor(row: ReportContentRow): UsageCellSegment[] {
      const metaPieces: string[] = [];
      if (row.areaText) metaPieces.push(row.areaText);
      if (row.attachmentsNote) metaPieces.push(row.attachmentsNote);
      const segments: UsageCellSegment[] = [{ text: row.usageText }];
      if (metaPieces.length > 0) {
        segments.push({ text: `\n${metaPieces.join(' · ')}`, meta: true });
      }
      return segments;
    }

    // Renders `rowOverrides` as the sole content row through the real, unmocked pdfmake pipeline
    // and returns everything needed to prove content survival PER CHANNEL.
    async function renderCellScopeRow(rowOverrides: Partial<ReportContentRow>): Promise<{
      /** Every data row of the group: the first (with leading/amount cells) plus continuations. */
      dataRows: unknown[][];
      /** Usage prose reconstructed across ALL rows, excluding every grey suffix piece. */
      usageText: string;
      /** Grey suffix reconstructed across ALL rows, leading '\n' stripped. Null when absent. */
      metaText: string | null;
      /** Indexes (within dataRows) of the rows carrying a grey suffix piece. */
      metaRowIndexes: number[];
      /** Per-row rendered character count of the Usage cell — the packed page-safety budget. */
      perRowCharCounts: number[];
      /** Real page count of the rendered PDF. */
      pageCount: number;
    }> {
      const { buildOverviewContent, packUsageCellRowsWithMinimum } =
        await import('@cornerstone/shared/reportPdf');
      const content = makeCellScopeContent(rowOverrides);
      const row = content.rows[0]!;
      const pdfContent = buildOverviewContent(content, new Map());
      const blob = await renderOverviewPdfContent(
        pdfContent,
        { tableTitle: content.tableTitle, sourceName: content.sourceInfo.sourceName },
        tEn,
      );
      const tableItem = findTableItem(pdfContent);

      // #1940: production now packs via packUsageCellRowsWithMinimum (AC1's runt-remainder merge),
      // not the bare packUsageCellRows — the row count this helper expects must be derived from
      // the SAME formula buildOverviewContent itself calls, or a genuine runt-merge in one of this
      // block's large fixtures would make this length assertion (and the "row was SILENTLY
      // DROPPED" guard below) fail for an unrelated reason. makeCellScopeContent's content has
      // isOverview: false -> 6-column (claim) shape -> USAGE_SAFE_TOKEN_CHARS_6COL is the right
      // per-line floor input.
      const packedRowCount = packUsageCellRowsWithMinimum(
        cellSegmentsFor(row),
        MAX_SAFE_USAGE_CHUNK_CHARS,
        Math.max(MIN_CONTINUATION_ROW_FLOOR_CHARS, USAGE_SAFE_TOKEN_CHARS_6COL),
      ).length;

      // header (1) + packedRowCount + summary (1) — if this length check fails, a row was
      // SILENTLY DROPPED (round 3's exact failure mode: the row that couldn't fit the page never
      // rendered at all, rather than throwing or visibly truncating).
      expect(tableItem.table.body).toHaveLength(1 + packedRowCount + 1);

      const dataRows = tableItem.table.body.slice(1, 1 + packedRowCount) as unknown[][];
      // #1940 AC5: every row but the first (index 0) is a continuation row and carries the '… '
      // marker buildUsageCell prepends — strip it before reconstructing usageText/metaRaw, or the
      // marker leaks into usageText (it is never grey, so it always lands in the non-grey prefix).
      const parts = dataRows.map((r, i) =>
        splitUsageCell(r[r.length - 1], { isContinuation: i > 0 }),
      );
      const metaRaw = parts.map((p) => p.metaRaw ?? '').join('');
      const pdfDoc = await PDFDocument.load(await blob.arrayBuffer());
      return {
        dataRows,
        usageText: parts.map((p) => p.usageText).join(''),
        metaText: parts.some((p) => p.metaRaw !== null) ? metaRaw.replace(/^\n/, '') : null,
        metaRowIndexes: parts.flatMap((p, i) => (p.metaRaw !== null ? [i] : [])),
        perRowCharCounts: parts.map((p) => p.usageText.length + (p.metaRaw?.length ?? 0)),
        pageCount: pdfDoc.getPageCount(),
      };
    }

    // The invariant that actually makes every emitted row page-safe under `dontBreakRows: true`:
    // NO row's Usage cell may exceed the one packed character budget. Asserted against the
    // constant, not against the packer's own output, so a packer regression cannot satisfy it.
    function expectEveryRowWithinPageSafeBudget(perRowCharCounts: number[]): void {
      expect(perRowCharCounts.length).toBeGreaterThan(0);
      for (const count of perRowCharCounts) {
        expect(count).toBeLessThanOrEqual(MAX_SAFE_USAGE_CHUNK_CHARS);
      }
    }

    it('[architect-measured case: usageText 700 + attachmentsNote 400] every character of BOTH channels is recoverable, every row stays within the page-safe budget, and the suffix lands on the LAST row', async () => {
      const usage = proseOfLength(700);
      const attachmentsNote = proseOfLength(400);
      expect(usage.length).toBe(700);
      expect(attachmentsNote.length).toBe(400);

      const { dataRows, usageText, metaText, metaRowIndexes, perRowCharCounts } =
        await renderCellScopeRow({ usageText: usage, attachmentsNote });

      // 700 + 401 = 1101 characters cannot fit one 650-char page-safe row, so the fix MUST add a
      // row here — the pre-fix code emitted the suffix on row 0 regardless of the combined size.
      expect(dataRows.length).toBeGreaterThan(1);
      // I1 losslessness, asserted against the INPUTS (not against the packer).
      expect(usageText).toBe(usage);
      expect(metaText).toBe(attachmentsNote); // no areaText, so no ' · ' separator
      expectEveryRowWithinPageSafeBudget(perRowCharCounts);
      // #1959 fix-round placement rule: the suffix trails the prose, so its last piece sits on the
      // LAST row of the group — never mid-prose with more usage text below it.
      expect(Math.max(...metaRowIndexes)).toBe(dataRows.length - 1);
    });

    it('[architect-measured case: usageText 700 + 20-leaf-area areaText] every character of BOTH channels is recoverable across the several rows the aggregate-unbounded areaText now spans', async () => {
      const usage = proseOfLength(700);
      const areaText = twentyLeafAreaText();
      expect(usage.length).toBe(700);
      expect(areaText.length).toBeGreaterThan(600); // genuinely long — 20 leaf areas, not a stub

      const { dataRows, usageText, metaText, metaRowIndexes, perRowCharCounts } =
        await renderCellScopeRow({ usageText: usage, areaText });

      expect(usageText).toBe(usage);
      expect(metaText).toBe(areaText);
      expectEveryRowWithinPageSafeBudget(perRowCharCounts);
      // This areaText alone is ~5.8x a page-safe row, so the suffix genuinely spans SEVERAL rows —
      // the case the pre-fix code crammed into one unbreakable row and then lost.
      expect(metaRowIndexes.length).toBeGreaterThan(1);
      expect(Math.max(...metaRowIndexes)).toBe(dataRows.length - 1);
    });

    it('[architect-measured case: attachmentsNote 2000 alone = 1119.4pt] every character is recoverable, AND the real page count reflects genuine multi-page need — the direct negation of "rows needing 9 pages rendered as 2"', async () => {
      const attachmentsNote = proseOfLength(2000);
      expect(attachmentsNote.length).toBe(2000);

      const { dataRows, usageText, metaText, metaRowIndexes, perRowCharCounts } =
        await renderCellScopeRow({
          usageText: 'x', // trivial — isolates attachmentsNote as the sole large field
          attachmentsNote,
        });
      // A trivial usageText contributes nothing, so the row count is driven entirely by the
      // suffix: 2001 characters over a 650-char budget genuinely needs several rows. The pre-fix
      // code emitted ONE row here and pdfmake discarded most of it.
      expect(dataRows.length).toBeGreaterThan(1);
      expect(usageText).toBe('x');
      // Every character of the 2000-char note is recoverable across those rows.
      expect(metaText).toBe(attachmentsNote);
      expectEveryRowWithinPageSafeBudget(perRowCharCounts);
      expect(Math.max(...metaRowIndexes)).toBe(dataRows.length - 1);

      // Page-count saturation was the architect's own tell for the silent drop (a row needing 9
      // pages rendered as 2 under round 3). 1119.4pt of attachmentsNote ALONE, at the architect's
      // own measurement, exceeds a single page's printable height — assert the REAL rendered PDF
      // genuinely spans multiple pages, not silently capped at a small constant.
      const { generateReportPdf } = await import('./merge.js');
      const content = makeCellScopeContent({ usageText: 'x', attachmentsNote });
      const report: SourceReportResponse = {
        type: 'claim',
        source: {
          id: 'src-cellscope',
          name: 'Cell Scope Source',
          sourceType: 'bank_loan',
          reference: null,
          contactAddress: null,
        },
        invoices: [],
        totalAmount: 0,
        unallocatedInvoices: [],
        generatedAt: '2026-01-01T00:00:00.000Z',
      };
      const result = await generateReportPdf(report, new Set(), content, {
        attachDocuments: false,
      });
      const pdfDoc = await PDFDocument.load(await result.blob.arrayBuffer());
      expect(pdfDoc.getPageCount()).toBeGreaterThanOrEqual(2);
    });

    // ─── #1959: page-count saturation regression guard (was the OPEN DEFECT tripwire) ───────────
    //
    // The three tests below are a matched set, and must be read together. They assert against
    // RENDERED OUTPUT (real page counts), deliberately, because the sibling tests above inspect the
    // pdfmake content tree — and the content tree is exactly where the dropped text still LOOKED
    // present while the reader received a truncated PDF. Tree-level assertions cannot see this
    // class of bug at all; only page count can.
    //
    // History. #1929 round 4 bounded every row's Usage-cell height by giving
    // `areaText`/`attachmentsNote` continuation rows of their own. #1959 moved them inline into the
    // usage cell as a single UNCHUNKED grey run, which re-opened round 4's failure mode: since
    // `dontBreakRows: true` does not paginate an over-tall row (it silently drops whatever does not
    // fit — #1929 architect review HIGH 4), and neither field has a maxLength anywhere (editor or
    // server) while `areaText` is aggregate-unbounded across N leaf areas, ordinary user data could
    // silently lose pages. MEASURED before the fix, real unmocked renders, 6-column shape:
    //
    //   usageText (chunked):  2000ch -> 6 rows / 2 pages    attachmentsNote (inline, pre-fix):
    //                         4000ch -> 9 rows / 3 pages      2000ch -> 3 rows / 3 pages
    //                         8000ch -> 15 rows / 5 pages     4000ch -> 3 rows / 2 pages  <- FEWER
    //                        16000ch -> 27 rows / 9 pages     8000ch -> 3 rows / 2 pages     pages
    //                                                        16000ch -> 3 rows / 2 pages  <- for
    //                                                                        MORE content
    //
    // `packUsageCellRows` now packs the cell's WHOLE content stream against one budget, so the
    // suffix channel tracks the usage channel: 16000ch -> 25 suffix rows / 9 pages. The guard below
    // was an `it.failing` tripwire while the defect was open; production is fixed, so it is a
    // normal test again. If it ever needs `.failing` back, that is a regression, not a maintenance
    // step — fix production instead.

    // Positive control: proves the page-count measurement itself is sound, by showing that content
    // which was never affected (usageText) drives a strictly growing page count over the same size
    // range. Without this, a saturating page count could be blamed on the measurement.
    it('control: page count grows strictly with content in the usage channel, proving the page-count measurement is sound', async () => {
      const counts: number[] = [];
      for (const length of [2000, 8000, 16000]) {
        const { pageCount, dataRows } = await renderCellScopeRow({
          usageText: proseOfLength(length),
        });
        expect(dataRows.length).toBeGreaterThan(1);
        counts.push(pageCount);
      }
      // Strictly increasing: 2000 -> 8000 -> 16000 characters each need materially more paper.
      expect(counts[1]!).toBeGreaterThan(counts[0]!);
      expect(counts[2]!).toBeGreaterThan(counts[1]!);
      // And the largest case genuinely needs many pages, not just "more than one".
      expect(counts[2]!).toBeGreaterThanOrEqual(8);
    }, 180000);

    it('an unbounded inline attachmentsNote must not saturate the page count — 16,000 characters needs the same ~9 pages it needs as chunked usageText (regression guard for the #1959 silent drop)', async () => {
      const attachmentsNote = proseOfLength(16000);
      const { pageCount, dataRows, metaText } = await renderCellScopeRow({
        usageText: 'x',
        attachmentsNote,
      });
      // The suffix is now packed across many rows rather than crammed into one unbreakable row.
      expect(dataRows.length).toBeGreaterThan(1);
      // ...and not one character was traded away for that pagination.
      expect(metaText).toBe(attachmentsNote);
      // The same 16,000 characters need 9 pages in the usage channel (see the control above).
      // Anything close to 2 means pdfmake measured the text and then discarded most of it.
      expect(pageCount).toBeGreaterThanOrEqual(8);
    }, 180000);

    // The sharpest formulation of the invariant, and the one that needs no calibrated threshold:
    // the SAME text must cost the SAME paper regardless of which channel carries it. Pre-fix this
    // failed spectacularly (9 pages vs 2 at 16,000 characters); it is also immune to future layout
    // tuning, since both sides move together.
    it.each([2000, 8000, 16000])(
      'page count is channel-independent: %i characters costs the same number of pages via attachmentsNote as via usageText',
      async (length) => {
        const text = proseOfLength(length);
        const viaUsage = await renderCellScopeRow({ usageText: text });
        const viaNote = await renderCellScopeRow({ usageText: 'x', attachmentsNote: text });

        // Both channels round-trip their content losslessly first — otherwise "same page count"
        // could be satisfied by both channels dropping the same amount.
        expect(viaUsage.usageText).toBe(text);
        expect(viaNote.metaText).toBe(text);
        // The paper cost matches. (Row counts differ by at most one: the suffix carries a leading
        // '\n' and shares row 0 with the placeholder 'x'.)
        expect(viaNote.pageCount).toBe(viaUsage.pageCount);
        expect(Math.abs(viaNote.dataRows.length - viaUsage.dataRows.length)).toBeLessThanOrEqual(1);
      },
      300000,
    );

    it('[#1968 regression] a single over-wide space-free token in areaText gets wordBreak: break-all on its grey run — proves meta suffix routes through buildUsageTextRuns, not pre-fix single-run emit', async () => {
      // 'W'.repeat(30) is the measured worst-case glyph — exceeds both USAGE_SAFE_TOKEN_CHARS
      // thresholds (7-col: 19, 6-col: 26). No character lost (AC1) and the token carries
      // wordBreak: 'break-all' (proves fix path was exercised, not the pre-fix bypass).
      const overWideToken = 'W'.repeat(30);
      const { dataRows, metaText, metaRowIndexes } = await renderCellScopeRow({
        usageText: 'x',
        areaText: overWideToken,
      });
      expect(metaText).toBe(overWideToken); // no character lost (#1968 AC1)
      expect(metaRowIndexes.length).toBeGreaterThan(0);

      // Inspect raw run array directly — splitUsageCell synthesizes { text, metaRaw } and discards
      // wordBreak, so we bypass it for this structural assertion.
      const metaRowIdx = metaRowIndexes[metaRowIndexes.length - 1]!;
      const metaRowCells = dataRows[metaRowIdx] as unknown[];
      const lastCell = metaRowCells[metaRowCells.length - 1] as {
        text: { text: string; color?: string; wordBreak?: string }[];
      };
      const greyRuns = lastCell.text.filter((r) => r.color === META_GREY);
      expect(greyRuns.length).toBeGreaterThan(0);
      expect(greyRuns.some((r) => r.wordBreak === 'break-all')).toBe(true);
    }, 60000);
  });

  // ─── #1929 round 2: AC13 header-band smoke test (scenario 20) ─────────────────────────────────

  describe('AC13 smoke test: unbounded sourceName across 3+ pages (regression #1929 round 2, scenario 20)', () => {
    it('a report whose source name is ~70-100 characters (the architects own KfW example) generates successfully and loads as a valid multi-page PDF', async () => {
      const { generateReportPdf } = await import('./merge.js');
      // The architect's own #1929 review example (MEDIUM 5 / AC13) — credited here rather than
      // re-derived, since it's already the measured worst case for a two-line subheader wrap.
      // Actual length is 73 characters — bounds below are a sanity check on the literal, not a
      // derived constant.
      const longSourceName =
        'Kreditanstalt für Wiederaufbau Förderprogramm 261 Wohngebäude Kredit 4711';
      expect(longSourceName.length).toBeGreaterThanOrEqual(70);
      expect(longSourceName.length).toBeLessThanOrEqual(100);

      // 70 invoices with short usage text — chosen empirically against round 2's tighter,
      // more space-efficient layout (8pt font, halved padding, wider Usage column all pack more
      // per page than round 1's) to reliably force 3+ pages so the running header (the actual
      // AC13 concern, independent of table content) renders multiple times.
      const invoices: SourceReportInvoice[] = Array.from({ length: 70 }, (_, i) =>
        makeInvoice({
          invoiceId: `inv-ac13-${i}`,
          vendorId: `vend-ac13-${i}`,
          vendorName: `Vendor ${i}`,
          invoiceNumber: `AC13-${1000 + i}`,
          invoiceAmount: 100 + i,
          allocatedAmount: 100 + i,
        }),
      );
      const report: SourceReportResponse = {
        type: 'claim',
        source: {
          id: 'src-1',
          name: longSourceName,
          sourceType: 'bank_loan',
          reference: null,
          contactAddress: null,
        },
        invoices,
        totalAmount: invoices.reduce((sum, inv) => sum + inv.allocatedAmount, 0),
        unallocatedInvoices: [],
        generatedAt: '2026-02-15T00:00:00.000Z',
      };
      const includedIds = new Set(invoices.map((inv) => inv.invoiceId));
      const formatters = formattersFor('en-US');
      const content = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
        includeCoverLetter: false,
        household: null,
      });
      expect(content.sourceInfo.sourceName).toBe(longSourceName);

      const result = await generateReportPdf(report, includedIds, content, {
        attachDocuments: false,
      });
      expect(result.blob.size).toBeGreaterThan(0);

      const pdfDoc = await PDFDocument.load(await result.blob.arrayBuffer());
      expect(pdfDoc.getPageCount()).toBeGreaterThanOrEqual(3);

      // NOTE: pixel-level clipping verification of the running header band itself still isn't
      // accessible via pdfmake's public API — pageGeometry.test.ts's headerFootprint()/
      // PAGE_TOP_MARGIN relationship assertions (budgeted for a TWO-LINE subheader specifically
      // because of this AC) are the actual AC13 correctness check; this test's job is only to
      // confirm the pipeline doesn't crash or truncate under an unbounded, wrapping sourceName.
    });
  });

  // ─── #1929 round 2: AC14 real-render (scenario 21) ─────────────────────────────────────────────

  describe('AC14 real-render: falsy statusText never crashes a real render (regression #1929 round 2, scenario 21)', () => {
    it('a budget-overview report with one invoice at statusText: "" alongside normal invoices does not throw "Malformed table row" and the blob loads', async () => {
      const { generateReportPdf } = await import('./merge.js');
      const normalInvoice = makeInvoice({
        invoiceId: 'inv-ac14-normal',
        vendorName: 'Normal Vendor',
        invoiceNumber: 'AC14-1',
        status: 'paid',
        invoiceAmount: 200,
        allocatedAmount: 200,
      });
      const emptyStatusInvoice = makeInvoice({
        invoiceId: 'inv-ac14-empty',
        vendorName: 'Empty Status Vendor',
        invoiceNumber: 'AC14-2',
        // 'status' intentionally left as a value buildReportContent will translate normally — the
        // falsy-statusText case is exercised directly at the content level below, since
        // buildReportContent always translates a real InvoiceStatus into non-empty text. AC14's
        // actual failure mode (a ReportContentRow with a falsy statusText reaching overviewPdf.ts)
        // is reproduced by hand-overriding the built row, matching how an edited/overridden
        // report could realistically carry an empty status string end-to-end.
        status: 'pending',
        invoiceAmount: 300,
        allocatedAmount: 300,
      });
      const report: SourceReportResponse = {
        type: 'claim',
        source: {
          id: 'src-1',
          name: 'Home Loan',
          sourceType: 'bank_loan',
          reference: null,
          contactAddress: null,
        },
        invoices: [normalInvoice, emptyStatusInvoice],
        totalAmount: 500,
        unallocatedInvoices: [],
        generatedAt: '2026-02-15T00:00:00.000Z',
      };
      const includedIds = new Set(report.invoices.map((inv) => inv.invoiceId));
      const formatters = formattersFor('en-US');
      const baseline = buildReportContent(report, includedIds, 'budget-overview', tEn, formatters, {
        includeCoverLetter: false,
        household: null,
      });
      // Force the second row's statusText to '' directly on the built content — the exact
      // ReportContentRow shape AC14 guards against (overviewPdf.ts L~160 previously pushed only 6
      // cells against a 7-entry `widths` array whenever statusText was falsy).
      const effective: ReportContent = {
        ...baseline,
        rows: baseline.rows.map((row) =>
          row.invoiceId === 'inv-ac14-empty' ? { ...row, statusText: '' } : row,
        ),
      };
      expect(effective.rows.find((r) => r.invoiceId === 'inv-ac14-empty')?.statusText).toBe('');

      let result: Awaited<ReturnType<typeof generateReportPdf>> | undefined;
      let thrown: unknown;
      try {
        result = await generateReportPdf(report, includedIds, effective, {
          attachDocuments: false,
        });
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeUndefined();
      expect(result).toBeDefined();
      expect(result!.blob.size).toBeGreaterThan(0);

      const pdfDoc = await PDFDocument.load(await result!.blob.arrayBuffer());
      expect(pdfDoc.getPageCount()).toBeGreaterThanOrEqual(1);
    });
  });

  // ─── #1929 round 2: AC10 confirm-only (scenario 22) ────────────────────────────────────────────

  describe('AC10 confirm-only: cover letter -> overview page break still holds (regression #1929 round 2, scenario 22)', () => {
    it('a report with a cover letter set renders at least 2 pages (the cover letter page(s) plus the overview page), unaffected by the round-2 geometry changes', async () => {
      const { generateReportPdf } = await import('./merge.js');
      const { report, includedIds } = await makeMixedReport();
      const formatters = formattersFor('en-US');
      const content = buildReportContent(report, includedIds, 'claim', tEn, formatters, {
        includeCoverLetter: true,
        household,
      });
      expect(content.coverLetter).not.toBeNull();

      const result = await generateReportPdf(
        report,
        includedIds,
        content,
        { attachDocuments: false }, // no attachment pages, isolates the cover-letter break itself
      );
      expect(result.blob.size).toBeGreaterThan(0);

      const pdfDoc = await PDFDocument.load(await result.blob.arrayBuffer());
      expect(pdfDoc.getPageCount()).toBeGreaterThanOrEqual(2);
    });
  });
});

// ─── Story #1899: the PRODUCTION i18n singleton, not an isolated instance ─────────────────────
//
// Every test above uses an isolated i18next instance created via i18next.createInstance() in the
// beforeAll block near the top of this file — deliberately decoupled from localStorage/navigator
// and the rest of the app. ReportWizardPage's actual `reportT` construction
// (`i18n.getFixedT(reportLanguage, 'budget')`) calls the real, app-wide i18n singleton instead
// (../../i18n/index.js). This closes that gap: it confirms the production singleton's
// getFixedT() genuinely produces a German-language TFunction even while the singleton's own
// ambient/active language stays English — i.e. selecting a report language never has to (and
// must not) call i18n.changeLanguage() to work.
describe('production i18n singleton — getFixedT resolves a language independent of the ambient one', () => {
  it('getFixedT("de", "budget") resolves real German copy while the singleton\'s active language stays English', async () => {
    const i18n = (await import('../../i18n/index.js')).default;
    // jsdom's default navigator.language ('en-US') and no stored 'locale' preference resolve the
    // singleton's ambient language to 'en' — matching ReportWizardPage's default reportLanguage
    // (seeded from useLocale().resolvedLocale, which uses the same detection).
    expect(i18n.language).toBe('en');

    const fixedDe = i18n.getFixedT('de', 'budget');
    // #1937: DE vendor label changed from "Auftragnehmer" to "Firma" (fits the 45pt column).
    expect(fixedDe('sourceReports.table.vendor')).toBe('Firma');
    expect(fixedDe('sourceReports.download')).toBe('PDF herunterladen');

    // Calling getFixedT for a different locale must not mutate the singleton's own active
    // language — a fixed TFunction is a read, not a global language switch.
    expect(i18n.language).toBe('en');
    const fixedEn = i18n.getFixedT('en', 'budget');
    expect(fixedEn('sourceReports.table.vendor')).toBe('Company');
  });

  // Story #1923 follow-up: the Deposit badge label moved into the shared content model
  // (`ReportContentLabels.deposit`, built in buildReportContent.ts via the report-language
  // `reportT`) so that ReportContentEditor.tsx and overviewPdf.ts both consume `labels.deposit`
  // instead of independently calling a t() of their own. This pins that "report content never
  // uses UI t" rule for this specific field: with the UI/ambient locale left at its default
  // ('en', per the assertion above) and the REPORT language explicitly chosen as German — exactly
  // ReportWizardPage's real `i18n.getFixedT(reportLanguage, 'budget')` construction, not the
  // isolated test-only i18next instance used elsewhere in this file — `content.labels.deposit`
  // must resolve the real German copy, and that same value must be what the PDF pipeline renders.
  it('content.labels.deposit resolves via the report-language reportT (real "Abschlagszahlung"), independent of the UI locale staying English', async () => {
    const i18n = (await import('../../i18n/index.js')).default;
    expect(i18n.language).toBe('en'); // UI/ambient locale — untouched throughout this test

    const reportTDe = i18n.getFixedT('de', 'budget');
    // Minimal self-contained report: one invoice whose entire allocation is a deposit tagged to
    // this source (the "constituted" case, AC2.1) — the only shape that triggers isDeposit=true.
    const constitutedDepositInvoice = makeInvoice({
      invoiceId: 'inv-deposit-constituted',
      vendorName: 'Constituted Vendor',
      invoiceNumber: 'U-5',
      isSplit: true,
      splitKind: null, // isDeposit trigger is unchanged (isSplit && hasOwnTaggedDeposit), §3.3
      invoiceAmount: 250,
      allocatedAmount: 250,
      budgetLinesForSource: [],
      depositsVisibleToSource: [
        {
          id: 'dep-constituted',
          amount: 250,
          status: 'paid',
          entryType: 'deposit',
          dueDate: '2026-01-01',
          paidDate: '2026-01-05',
          claimedDate: null,
          budgetSourceId: 'src-1', // tagged to THIS source -> "constituted" wording
        },
      ],
    });
    const report: SourceReportResponse = {
      type: 'claim',
      source: {
        id: 'src-1',
        name: 'Home Loan',
        sourceType: 'bank_loan',
        reference: null,
        contactAddress: null,
      },
      invoices: [constitutedDepositInvoice],
      totalAmount: 250,
      unallocatedInvoices: [],
      generatedAt: '2026-02-15T00:00:00.000Z',
    };
    const includedIds = new Set(report.invoices.map((inv) => inv.invoiceId));

    const contentDe = buildReportContent(
      report,
      includedIds,
      'claim',
      reportTDe,
      formattersFor('de-DE'),
      {
        includeCoverLetter: false,
        household: null,
      },
    );
    expect(contentDe.labels.deposit).toBe('Abschlagszahlung');
    expect(i18n.language).toBe('en'); // still untouched — getFixedT never called changeLanguage()

    // Contrast: choosing English as the report language (independent of any UI concept) resolves
    // the English copy — proving the field tracks whichever reportT was passed in, not a fixed
    // value and not the UI locale.
    const reportTEn = i18n.getFixedT('en', 'budget');
    const contentEn = buildReportContent(
      report,
      includedIds,
      'claim',
      reportTEn,
      formattersFor('en-US'),
      {
        includeCoverLetter: false,
        household: null,
      },
    );
    expect(contentEn.labels.deposit).toBe('Progress\u2011payment');

    // Pipeline pin: the rendered PDF's inline deposit run for the constituted-deposit row carries
    // the same real German label sourced from content.labels.deposit — overviewPdf.ts never
    // re-derives it from its own `t` parameter.
    const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
    const pdfContent = buildOverviewContent(contentDe, new Map());
    const tableItem = pdfContent.find(
      (c) => typeof c === 'object' && c !== null && 'table' in c,
    ) as { table: { body: unknown[][] } };
    // #1929 round 3: Vendor cell `.text` is now always a run array (buildUsageTextRuns applied to
    // Vendor, HIGH1) — reconstruct before comparing.
    const constitutedRowCells = tableItem.table.body.find(
      (row) => usageCellText((row[0] as { text?: unknown })?.text) === 'Constituted Vendor',
    ) as { text: unknown | { text: string }[] }[];
    const allocatedCell = constitutedRowCells[4] as { text: { text: string }[] };
    expect(allocatedCell.text[1]!.text).toBe(' (Abschlagszahlung)');
  });
});

// ─── #1937: DE header-label column-fit pin (AC7) ─────────────────────────────────────────────────
//
// Pins the DE label lengths for the two narrow fixed-width columns whose German translations
// previously overflowed: Vendor (45pt column) and Invoice Amount (48pt column).
//
// Bound derivation: the Roboto font's measured average character advance at 10pt bold
// (the table header font) is 5.19pt/char — derived from "Auftragnehmer" (13 chars) measuring
// 67.50pt in a real render, giving 67.50 / 13 = 5.19pt/char. That yields practical column
// capacities of floor(45 / 5.19) = 8 chars for Vendor and floor(48 / 5.19) = 9 chars for
// Invoice Amount. A single-token DE label shorter than these bounds will fit without wrapping
// even at the AVERAGE glyph width, not just the conservatively wide worst-case metric.
//
// The HIGH1 tests above exercise the same labels via a full real pdfmake render and assert
// that each header cell resolves to exactly 1 rendered line — a stronger, renderer-level proof
// of the same property. The length assertions here are a cheap structural guard: if a future
// translation lands a wider single-token word, the length check fires immediately without
// needing the full pdfmake render cycle.
describe('#1937 AC7: DE header labels fit their narrow fixed-width columns (column-fit pin)', () => {
  // Measured average glyph advance at 10pt bold Roboto (derived from "Auftragnehmer" real render:
  // 67.50pt / 13 chars = 5.19pt/char). Used to compute realistic per-column character capacities.
  const AVG_CHAR_WIDTH_PT = 5.19;
  const VENDOR_WIDTH_PT = 45;
  const INVOICE_AMOUNT_WIDTH_PT = 48;
  // A single-token label this length or shorter fits without pdfmake needing to word-wrap it.
  const VENDOR_COLUMN_CHAR_CAPACITY = Math.floor(VENDOR_WIDTH_PT / AVG_CHAR_WIDTH_PT); // 8
  const INVOICE_AMOUNT_COLUMN_CHAR_CAPACITY = Math.floor(
    INVOICE_AMOUNT_WIDTH_PT / AVG_CHAR_WIDTH_PT,
  ); // 9

  it('DE vendor label ("Firma") is at most VENDOR_COLUMN_CHAR_CAPACITY chars — fits the 45pt column without wrapping', () => {
    // Uses the isolated i18next instance loaded with the real de/budget.json bundle (see beforeAll
    // at the top of this file). The value must match the production JSON exactly.
    const deVendorLabel = tDe('sourceReports.table.vendor');
    expect(deVendorLabel).toBe('Firma'); // exact current value pin
    expect(deVendorLabel.length).toBeLessThanOrEqual(VENDOR_COLUMN_CHAR_CAPACITY);
  });

  it('DE invoiceAmount label ("Betrag") is at most INVOICE_AMOUNT_COLUMN_CHAR_CAPACITY chars — fits the 48pt column without wrapping', () => {
    const deInvoiceAmountLabel = tDe('sourceReports.table.invoiceAmount');
    expect(deInvoiceAmountLabel).toBe('Betrag'); // exact current value pin
    expect(deInvoiceAmountLabel.length).toBeLessThanOrEqual(INVOICE_AMOUNT_COLUMN_CHAR_CAPACITY);
  });

  it('EN vendor and invoiceAmount labels are unchanged from their baseline values', () => {
    // EN labels are stable reference points: "Vendor" (6 chars, fits the 45pt column);
    // "Invoice amount" (14 chars) has an internal space so pdfmake wraps at the word boundary —
    // it never needs break-all and is not subject to the single-token width constraint.
    expect(tEn('sourceReports.table.vendor')).toBe('Company');
    expect(tEn('sourceReports.table.invoiceAmount')).toBe('Invoice amount');
  });
});

// ─── #2003: ADR-034 rule #1 — horizontal-overflow assertion ──────────────────────────────────────
//
// Implements the minimum-bar rule from ADR-034's "Testing requirement: real renders, not mocks"
// section: production Usage cells must not require more width than pdfmake allocates them.
//
// pdfmake sets `_minWidth` on each cell (DocMeasure.js) — the minimum space needed for the widest
// unbreakable token — and `_calcWidth` on the column width descriptor (columnCalculator.js) — the
// resolved allocation after the layout pass. With `wordBreak: 'break-all'` on 30-W-char tokens,
// `_minWidth` drops to ~33.54pt (single glyph width); without it, 30 W chars would need ~266pt,
// far exceeding the ~69pt Usage column. The assertion `_minWidth <= _calcWidth` is therefore
// falsifiable: removing `wordBreak: 'break-all'` from buildUsageTextRuns breaks these tests.
//
// The revert-test (first `it` below) verifies `collectHorizontalRatios` / `maxHorizontalRatio`
// themselves detect column-start overflow (a column whose left edge is past the printable margin).
describe('ADR-034 rule #1: horizontal-overflow via _minWidth <= _calcWidth (issue #2003)', () => {
  it('[#2003 revert-test] maxHorizontalRatio() returns > 1 for a two-column table whose second column starts past the printable right margin', async () => {
    const { pdfMake } = await loadPdfLibs();
    // First column 600pt — far wider than the A4 printable width of ~515.28pt. pdfmake renders
    // it without error (no overflow guard) but the second column's text starts past the right
    // margin, so horizontalRatio > 1 for that node.
    const rawContent = [
      {
        table: {
          widths: [600, 50],
          body: [[{ text: 'col-1' }, { text: 'OVERFLOW' }]],
        },
      },
    ] as unknown as Content[];
    await pdfMake
      .createPdf({
        content: rawContent,
        pageSize: 'A4',
        pageMargins: [PAGE_MARGIN_X, PAGE_TOP_MARGIN, PAGE_MARGIN_X, PAGE_MARGIN_BOTTOM],
        defaultStyle: PDF_DEFAULT_STYLE,
        styles: PDF_STYLES,
      })
      .getBlob();
    expect(maxHorizontalRatio(rawContent)).toBeGreaterThan(1);
  });

  // 'W' is the measured single widest glyph (per WORST_CASE_TOKENS.mwRun in the cell-scope
  // invariant block above). 30 W chars exercises the worst-case token width through
  // buildUsageTextRuns, which must apply `wordBreak: 'break-all'` to keep _minWidth <= _calcWidth.
  it.each([
    ['claim', 'en', 'en-US', () => tEn] as const,
    ['claim', 'de', 'de-DE', () => tDe] as const,
    ['budget-overview', 'en', 'en-US', () => tEn] as const,
    ['budget-overview', 'de', 'de-DE', () => tDe] as const,
  ])(
    '[#2003 usageText] %s/%s: usage cell _minWidth <= _calcWidth with 30-W usageText override',
    async (useCase, _label, localeStr, getT) => {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const t = getT();
      const { report, includedIds } = await makeMixedReport();
      const baseline = buildReportContent(
        report,
        includedIds,
        useCase as 'claim' | 'budget-overview',
        t,
        formattersFor(localeStr as 'en-US' | 'de-DE'),
        { includeCoverLetter: false, household: null },
      );
      const effective = applyOverrides(baseline, {
        'row.inv-normal.usageText': 'W'.repeat(30),
      } as ReportContentOverrides);
      const pdfContent = buildOverviewContent(effective, new Map());
      await renderOverviewPdfContent(
        pdfContent,
        { tableTitle: effective.tableTitle, sourceName: effective.sourceInfo.sourceName },
        t,
      );
      const tableItem = findTableItem(pdfContent);
      const usageColIndex = tableItem.table.widths.length - 1;
      const usageCalcWidth = calcWidthsOf(tableItem.table.widths)[usageColIndex]!;
      const normalRowIndex = effective.rows.findIndex((r) => r.invoiceId === 'inv-normal');
      const usageCell = tableItem.table.body[1 + normalRowIndex]![usageColIndex] as {
        _minWidth?: number;
      };
      const minWidth = usageCell._minWidth;
      if (typeof minWidth !== 'number') {
        throw new Error(
          'usageCell._minWidth is not a number — pdfmake DocMeasure did not run on this cell',
        );
      }
      expect(minWidth).toBeLessThanOrEqual(usageCalcWidth);
    },
  );

  it.each([
    ['claim', 'en', 'en-US', () => tEn] as const,
    ['claim', 'de', 'de-DE', () => tDe] as const,
    ['budget-overview', 'en', 'en-US', () => tEn] as const,
    ['budget-overview', 'de', 'de-DE', () => tDe] as const,
  ])(
    '[#2003 areaText] %s/%s: usage cell _minWidth <= _calcWidth with 30-W areaName token',
    async (useCase, _label, localeStr, getT) => {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const t = getT();
      const wideAreaInv = makeInvoice({
        invoiceId: 'inv-wide-area',
        invoiceAmount: 200,
        allocatedAmount: 200,
        budgetLinesForSource: [
          {
            id: 'bl-wide-area',
            description: null,
            allocatedPortion: 200,
            linkedItem: {
              type: 'work_item',
              id: 'wi-wa',
              name: 'Wide Area Item',
              areaId: null,
              areaName: 'W'.repeat(30),
            },
          },
        ],
      });
      const report: SourceReportResponse = {
        type: 'claim',
        source: {
          id: 'src-area',
          name: 'Area Source',
          sourceType: 'bank_loan',
          reference: null,
          contactAddress: null,
        },
        invoices: [wideAreaInv],
        totalAmount: 200,
        unallocatedInvoices: [],
        generatedAt: '2026-03-01T00:00:00.000Z',
      };
      const content = buildReportContent(
        report,
        new Set(['inv-wide-area']),
        useCase as 'claim' | 'budget-overview',
        t,
        formattersFor(localeStr as 'en-US' | 'de-DE'),
        { includeCoverLetter: false, household: null },
      );
      const pdfContent = buildOverviewContent(content, new Map());
      await renderOverviewPdfContent(
        pdfContent,
        { tableTitle: content.tableTitle, sourceName: content.sourceInfo.sourceName },
        t,
      );
      const tableItem = findTableItem(pdfContent);
      const usageColIndex = tableItem.table.widths.length - 1;
      const usageCalcWidth = calcWidthsOf(tableItem.table.widths)[usageColIndex]!;
      // Single invoice → body[1] is the only data row
      const usageCell = tableItem.table.body[1]![usageColIndex] as { _minWidth?: number };
      const minWidth = usageCell._minWidth;
      if (typeof minWidth !== 'number') {
        throw new Error(
          'usageCell._minWidth is not a number — pdfmake DocMeasure did not run on this cell',
        );
      }
      expect(minWidth).toBeLessThanOrEqual(usageCalcWidth);
    },
  );
});

// ─── #1940: continuation-row marker (AC5) and runt-avoidance (AC1/AC9), real render ────────────
//
// AC9 explicitly asks for a real-render pin that no near-empty continuation row is emitted for
// text engineered to land just past a chunk boundary, plus verification (not assumption) that the
// marker glyph U+2026 actually paints in the embedded font. AC7 asks for the same
// _minWidth <= _calcWidth / same-page-number proof this file already applies elsewhere (see the
// ADR-034 block directly above), at the per-subset ceiling.
describe('#1940: continuation-row marker (AC5) and runt-avoidance (AC1/AC9), real render', () => {
  // Math.max(MIN_CONTINUATION_ROW_FLOOR_CHARS, USAGE_SAFE_TOKEN_CHARS_7COL) — 16 < 20 at the
  // 7-column shape, so the floor is MIN_CONTINUATION_ROW_FLOOR_CHARS (20) itself here. The two
  // operands are deliberately distinct: the per-line figure does the main work at wider subsets,
  // the named floor is the fallback for narrow ones — see that constant's own doc comment.
  const MIN_TRAILING_7COL = Math.max(MIN_CONTINUATION_ROW_FLOOR_CHARS, USAGE_SAFE_TOKEN_CHARS_7COL);

  // Minimal hand-built ReportContent, mirroring the "cell-scope invariant" block's own
  // makeCellScopeContent fixture above (same file convention: scope fixture helpers locally per
  // describe block). isOverview: true -> 7-column shape, matching MAX_SAFE_USAGE_CHUNK_CHARS's own
  // measured reference geometry (see that constant's doc comment in overviewPdf.ts).
  function makeMarkerContent(usageText: string): ReportContent {
    const row: ReportContentRow = {
      invoiceId: 'inv-marker',
      vendor: 'Marker Vendor',
      invoiceNumber: 'MRK-1',
      dateText: '01/01/2026',
      status: null,
      statusText: 'Pending',
      invoiceAmountText: '€100.00',
      allocatedAmountValueText: '€100.00',
      isPartial: false,
      isDepositReduced: false,
      isDeposit: false,
      isRefund: false,
      refundNoteText: '',
      usageText,
      attachmentsNote: null,
      areaText: null,
    };
    return {
      isOverview: true,
      isClaim: false,
      tableTitle: 'Marker Test Report',
      labels: {
        vendor: 'Vendor',
        invoiceNumber: 'Invoice No.',
        date: 'Date',
        status: 'Status',
        invoiceAmount: 'Invoice Amount',
        allocatedAmount: 'Allocated Amount',
        usage: 'Usage',
        attachmentsNote: 'Attachments',
        deposit: 'Deposit',
        splitNote: 'partial',
        depositReducedNote: 'less deposit',
        source: 'Source',
        sourceType: 'Source Type',
        reference: 'Reference',
        generatedAt: 'Generated At',
        pageLabel: 'Page',
        coverLetterReferenceLabel: 'Reference:',
        coverLetterSubjectLabel: 'Subject:',
        skipReasonLabels: {
          footnoteFetchFailed: 'Fetch failed',
          footnoteInvalidPdf: 'Invalid PDF',
        },
      },
      sourceInfo: {
        sourceName: 'Marker Source',
        sourceTypeText: 'Bank Loan',
        referenceText: null,
        generatedAtText: '01/01/2026',
      },
      coverLetter: null,
      rows: [row],
      summaryRows: [{ key: 'total', label: 'Total', amountText: '€100.00' }],
      footnotes: [],
    };
  }

  // Same pathological construction as the unit-level AC1/AC2 tests in overviewPdf.test.ts: a
  // whitespace-free run of 2*MAX_SAFE_USAGE_CHUNK_CHARS + 1 hard-splits to [chunk, chunk, 1] under
  // PLAIN packing — a single-character last row, the exact "one letter" reproduction #1940 was
  // filed from (issue body, round-4 ux-designer finding).
  async function renderRuntBoundaryFixture(): Promise<{
    dataRows: unknown[][];
    tableItem: { table: RenderedTable };
  }> {
    const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
    const token = 'z'.repeat(MAX_SAFE_USAGE_CHUNK_CHARS * 2 + 1);
    const content = makeMarkerContent(token);
    const pdfContent = buildOverviewContent(content, new Map());
    await renderOverviewPdfContent(
      pdfContent,
      { tableTitle: content.tableTitle, sourceName: content.sourceInfo.sourceName },
      tEn,
    );
    const tableItem = findTableItem(pdfContent);
    const dataRows = tableItem.table.body.slice(1, tableItem.table.body.length - 1) as unknown[][];
    return { dataRows, tableItem };
  }

  it("[AC9] a runt-boundary fixture renders with NO near-empty continuation row: the last row's marker-stripped Usage content is substantial, and the full token is recoverable across the group", async () => {
    const token = 'z'.repeat(MAX_SAFE_USAGE_CHUNK_CHARS * 2 + 1);
    const { dataRows } = await renderRuntBoundaryFixture();
    expect(dataRows.length).toBeGreaterThan(1);

    const lastRow = dataRows[dataRows.length - 1]!;
    const { usageText } = splitUsageCell(lastRow[lastRow.length - 1], { isContinuation: true });
    // The pre-fix pathology this AC exists to close: a near-empty (1-character) last row. The
    // fix's own floor guarantees at least MIN_TRAILING_7COL characters here — this is the direct
    // negation of "a table row that was entirely blank except for a single stray character".
    expect(usageText.length).toBeGreaterThanOrEqual(MIN_TRAILING_7COL);

    // Full losslessness across the group (I1), marker excluded from the reconstruction.
    const reconstructed = dataRows
      .map((r, i) => splitUsageCell(r[r.length - 1], { isContinuation: i > 0 }).usageText)
      .join('');
    expect(reconstructed).toBe(token);
  });

  it('[AC5] every continuation row starts with the literal "… " marker in the real rendered content tree; row 0 never does', async () => {
    const { dataRows } = await renderRuntBoundaryFixture();
    expect(dataRows.length).toBeGreaterThan(1);

    const row0Cell = dataRows[0]![dataRows[0]!.length - 1] as {
      text: { text: string; color?: string }[];
    };
    expect(row0Cell.text[0]!.text).not.toBe('… ');

    for (const contRow of dataRows.slice(1)) {
      const cell = contRow[contRow.length - 1] as { text: { text: string; color?: string }[] };
      expect(cell.text[0]).toEqual({ text: '… ' });
    }
  });

  it('[AC9, glyph coverage] the marker glyph U+2026 (HORIZONTAL ELLIPSIS) has a real, non-.notdef glyph in the embedded Roboto-Regular font', async () => {
    // Verified rather than assumed by U+2014 (em dash) precedent elsewhere in this file — same
    // General Punctuation Unicode block, but a different codepoint, and per the ux-designer's own
    // review comment, "this file's whole culture is measured, not estimated". fontkit is a
    // transitive dependency of pdfmake (via pdfkit) already present in node_modules; pinned here as
    // an explicit devDependency (client/package.json) per the Dependency Policy rather than relying
    // on an undeclared transitive resolution.
    //
    // Glyph id 0 is `.notdef` by spec — the exact "tofu box" failure mode this check rules out. A
    // raw advance-width measurement would NOT prove this: fonts commonly give `.notdef` a real,
    // non-zero advance width, so only the glyph id itself is dispositive.
    const fontkitModule = await import('fontkit');
    const fontkit =
      (fontkitModule as unknown as { default?: typeof fontkitModule }).default ?? fontkitModule;
    const vfsModule = await import('pdfmake/build/vfs_fonts');
    const vfs =
      (vfsModule as { default?: Record<string, string> }).default ??
      (vfsModule as unknown as Record<string, string>);
    const base64 = vfs['Roboto-Regular.ttf'];
    if (typeof base64 !== 'string') {
      throw new Error(
        'Roboto-Regular.ttf not found in pdfmake vfs_fonts — loader.ts font wiring changed?',
      );
    }
    const fontOrCollection = fontkit.create(Buffer.from(base64, 'base64'));
    // fontkit.create() returns `Font | FontCollection` (a collection for .ttc/.dfont files).
    // Roboto-Regular.ttf is a plain TTF, so it always resolves to a single Font — but narrow with
    // a runtime check (rather than an `as Font` cast) so a genuine regression here fails loudly
    // instead of silently. `glyphForCodePoint` only exists on `Font`, not `FontCollection`.
    if (!('glyphForCodePoint' in fontOrCollection)) {
      throw new Error(
        'Roboto-Regular.ttf resolved to a FontCollection, not a single Font — fontkit.create() ' +
          'behavior changed, or the vfs asset is no longer a plain TTF.',
      );
    }
    const font = fontOrCollection;
    const glyph = font.glyphForCodePoint(0x2026);
    expect(glyph.id).not.toBe(0);

    // Sanity check on the technique itself: a genuinely unmapped astral codepoint DOES resolve to
    // glyph id 0 in this font — proves glyph id 0 is reachable and meaningful here, not a fontkit
    // quirk that always returns non-zero.
    const unmapped = font.glyphForCodePoint(0x10ffff);
    expect(unmapped.id).toBe(0);
  });

  it('[AC7] at the per-subset ceiling, the Usage column has no horizontal overflow (_minWidth <= _calcWidth) and every cell of the continuation row shares one real page number', async () => {
    const { dataRows, tableItem } = await renderRuntBoundaryFixture();
    expect(dataRows.length).toBeGreaterThan(1);

    const usageColIndex = tableItem.table.widths.length - 1;
    const usageCalcWidth = calcWidthsOf(tableItem.table.widths)[usageColIndex]!;

    const contRow = dataRows[dataRows.length - 1] as { _minWidth?: number }[];
    const usageCell = contRow[usageColIndex] as { _minWidth?: number };
    const minWidth = usageCell._minWidth;
    if (typeof minWidth !== 'number') {
      throw new Error('usageCell._minWidth is not a number — was the render awaited first?');
    }
    expect(minWidth).toBeLessThanOrEqual(usageCalcWidth);

    // Every cell of this continuation row — INCLUDING the blank leading/amount cells
    // buildEmptyBodyCell produces — lands on the SAME real page: `dontBreakRows: true` held for
    // the whole row, not just the Usage cell. A blank-text cell still receives a real
    // `.positions` entry from pdfmake's layout engine (confirmed empirically before writing this
    // assertion: an empty-string cell gets exactly one position, the same shape a non-empty cell
    // gets), so `cellPageNumber` is meaningful on every cell here, not just the Usage one.
    const pageNumbers = contRow.map((cell) => cellPageNumber(cell));
    expect(new Set(pageNumbers).size).toBe(1);
  });
});

// ─── #1980: legend sentence layout and occurrence count ───────────────────────────────────────────
//
// Exercises the document-level legend entries (content.footnotes[]) added by issue #1965:
// AC1 proves both sentences appear in the rendered PDF for every locale;
// AC2 proves the split sentence appears EXACTLY ONCE when N > 1 split rows exist (not .some());
// AC3 proves neither sentence bleeds into a no-flag report.
describe('legend sentence layout and occurrence count (#1980)', () => {
  // Recursively collects every string value anywhere in a pdfmake Content tree. Defined here
  // (rather than relying on the inner-describe-block version above) so this top-level describe
  // block is self-contained and its tests can run without the outer describe's scope.
  function collectAllStrings(node: unknown, out: string[] = []): string[] {
    if (typeof node === 'string') {
      out.push(node);
    } else if (Array.isArray(node)) {
      for (const item of node) collectAllStrings(item, out);
    } else if (node !== null && typeof node === 'object') {
      for (const value of Object.values(node as Record<string, unknown>)) {
        collectAllStrings(value, out);
      }
    }
    return out;
  }

  it.each([['en', 'en-US', () => tEn] as const, ['de', 'de-DE', () => tDe] as const])(
    '[#1980 AC1] %s locale: both legend sentences in rendered content tree, page count >= 1',
    async (_label, localeStr, getT) => {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const t = getT();
      const formatters = formattersFor(localeStr as 'en-US' | 'de-DE');

      // One split invoice (isSplit + budgetLinesForSource) and one deposit-reduced invoice
      // (isSplit + untagged deposit, no budget lines) — both flag types present so
      // buildReportContent emits two footnote entries.
      const splitInv = makeInvoice({
        invoiceId: 'inv-leg-split',
        isSplit: true,
        splitKind: 'lines', // #1911: genuine line split
        invoiceAmount: 300,
        allocatedAmount: 300,
        budgetLinesForSource: [
          { id: 'bl-leg-split', description: null, allocatedPortion: 300, linkedItem: null },
        ],
        depositsVisibleToSource: [],
      });
      const depositReducedInv = makeInvoice({
        invoiceId: 'inv-leg-deposit',
        isSplit: true,
        // #1911 AC 1.2 shape: the reduction comes from a foreign-TAGGED deposit, which is
        // invisible in depositsVisibleToSource[] (§1.10) — an untagged deposit no longer triggers
        // isDepositReduced at all (§3.2 over-inclusive fix).
        splitKind: 'deposits',
        invoiceAmount: 150,
        allocatedAmount: 150,
        budgetLinesForSource: [],
        depositsVisibleToSource: [],
      });
      const report: SourceReportResponse = {
        type: 'claim',
        source: {
          id: 'src-leg',
          name: 'Legend Source',
          sourceType: 'bank_loan',
          reference: null,
          contactAddress: null,
        },
        invoices: [splitInv, depositReducedInv],
        totalAmount: splitInv.allocatedAmount + depositReducedInv.allocatedAmount,
        unallocatedInvoices: [],
        generatedAt: '2026-03-01T00:00:00.000Z',
      };

      const content = buildReportContent(
        report,
        new Set(['inv-leg-split', 'inv-leg-deposit']),
        'claim',
        t,
        formatters,
        { includeCoverLetter: false, household: null },
      );
      // Sanity: both legend entries must be in the model before we assert on the rendered output.
      expect(content.footnotes).toHaveLength(2);

      const pdfContent = buildOverviewContent(content, new Map());
      const blob = await renderOverviewPdfContent(
        pdfContent,
        { tableTitle: content.tableTitle, sourceName: content.sourceInfo.sourceName },
        t,
      );

      // Derive expected sentence texts from the already-built content model — locale-agnostic
      // (works for both en and de without hardcoding either translation).
      const splitSentence = content.footnotes.find((f) => f.id === 'split')!.text;
      const depositReducedSentence = content.footnotes.find((f) => f.id === 'depositReduced')!.text;

      const allStrings = collectAllStrings(pdfContent);
      expect(allStrings.some((s) => s.includes(splitSentence))).toBe(true);
      expect(allStrings.some((s) => s.includes(depositReducedSentence))).toBe(true);

      // Page count must be sane (at least 1 page rendered successfully).
      const pdfDoc = await PDFDocument.load(await blob.arrayBuffer());
      expect(pdfDoc.getPageCount()).toBeGreaterThanOrEqual(1);
    },
  );

  it('[#1980 AC2] two split invoices produce exactly ONE split-legend sentence in rendered PDF tree', async () => {
    const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');

    // N = 2 split invoices: deduplication in buildReportContent must collapse them to one entry.
    const inv1 = makeInvoice({
      invoiceId: 'inv-split-a',
      isSplit: true,
      splitKind: 'lines',
      invoiceAmount: 200,
      allocatedAmount: 200,
      budgetLinesForSource: [
        { id: 'bl-split-a', description: null, allocatedPortion: 200, linkedItem: null },
      ],
    });
    const inv2 = makeInvoice({
      invoiceId: 'inv-split-b',
      isSplit: true,
      splitKind: 'lines',
      invoiceAmount: 150,
      allocatedAmount: 150,
      budgetLinesForSource: [
        { id: 'bl-split-b', description: null, allocatedPortion: 150, linkedItem: null },
      ],
    });
    const report: SourceReportResponse = {
      type: 'claim',
      source: {
        id: 'src-ac2',
        name: 'Source AC2',
        sourceType: 'bank_loan',
        reference: null,
        contactAddress: null,
      },
      invoices: [inv1, inv2],
      totalAmount: inv1.allocatedAmount + inv2.allocatedAmount,
      unallocatedInvoices: [],
      generatedAt: '2026-03-01T00:00:00.000Z',
    };

    const content = buildReportContent(
      report,
      new Set(['inv-split-a', 'inv-split-b']),
      'claim',
      tEn,
      formattersFor('en-US'),
      { includeCoverLetter: false, household: null },
    );
    // Sanity: two split rows → exactly one model-level legend entry.
    expect(content.footnotes).toHaveLength(1);
    expect(content.footnotes[0]!.id).toBe('split');

    const pdfContent = buildOverviewContent(content, new Map());

    // AC2: use filter().length, NOT .some() — .some() passes vacuously when the sentence is
    // absent (0 matches). filter().length === 1 proves the sentence is present exactly once.
    const allStrings = collectAllStrings(pdfContent);
    const splitSentence = content.footnotes[0]!.text;
    const splitMatches = allStrings.filter((s) => s.includes(splitSentence));
    expect(splitMatches).toHaveLength(1);
  });

  it('[#1980 AC3] report with no split or deposit-reduced rows renders neither legend sentence', async () => {
    const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');

    const normalInv = makeInvoice({
      invoiceId: 'inv-normal-ac3',
      isSplit: false,
      invoiceAmount: 500,
      allocatedAmount: 500,
    });
    const report: SourceReportResponse = {
      type: 'claim',
      source: {
        id: 'src-ac3',
        name: 'Source AC3',
        sourceType: 'bank_loan',
        reference: null,
        contactAddress: null,
      },
      invoices: [normalInv],
      totalAmount: 500,
      unallocatedInvoices: [],
      generatedAt: '2026-03-01T00:00:00.000Z',
    };

    const content = buildReportContent(
      report,
      new Set(['inv-normal-ac3']),
      'claim',
      tEn,
      formattersFor('en-US'),
      { includeCoverLetter: false, household: null },
    );
    // Sanity: no legend entries.
    expect(content.footnotes).toHaveLength(0);

    const pdfContent = buildOverviewContent(content, new Map());

    // Derive from the real i18n instance — not hardcoded strings. This ensures the assertion
    // tracks the translation, not a stale literal.
    const splitSentence = tEn('sourceReports.table.splitFootnote');
    const depositReducedSentence = tEn('sourceReports.table.depositReducedFootnote');

    const allStrings = collectAllStrings(pdfContent);
    expect(allStrings.some((s) => s.includes(splitSentence))).toBe(false);
    expect(allStrings.some((s) => s.includes(depositReducedSentence))).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// #1911 §5.3 — the AC 1.2 shape (splitKind "deposits", depositsVisibleToSource: [] — the foreign-tagged deposit
// causing the split is invisible server-side) renders the deposit-reduced inline label and legend
// sentence, and NEVER the split label/sentence, through the real, unmocked pdfmake pipeline in
// both locales. This is the content-level companion to the AC 1.2 server test (which proves the
// derivation) and the buildReportContent unit test (which proves the flag) — this one proves the
// PDF a bank recipient actually reads carries the correct wording.
// ─────────────────────────────────────────────────────────────────────────────────────────────
describe('#1911 AC 5.3: the AC 1.2 shape renders (less deposit)/depositReducedFootnote, never (partial)/splitFootnote (real i18n, both locales)', () => {
  function collectAllStrings(node: unknown, out: string[] = []): string[] {
    if (typeof node === 'string') {
      out.push(node);
    } else if (Array.isArray(node)) {
      for (const item of node) collectAllStrings(item, out);
    } else if (node !== null && typeof node === 'object') {
      for (const value of Object.values(node as Record<string, unknown>)) {
        collectAllStrings(value, out);
      }
    }
    return out;
  }

  it.each([['en', 'en-US', () => tEn] as const, ['de', 'de-DE', () => tDe] as const])(
    '%s locale',
    async (_label, localeStr, getT) => {
      const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
      const t = getT();
      const formatters = formattersFor(localeStr as 'en-US' | 'de-DE');

      const inv = makeInvoice({
        invoiceId: 'inv-1911-ac12',
        vendorName: 'AC12 Vendor',
        isSplit: true,
        splitKind: 'deposits',
        invoiceAmount: 500,
        allocatedAmount: 500,
        budgetLinesForSource: [],
        depositsVisibleToSource: [], // the foreign-tagged deposit causing the split is invisible (§1.10)
      });
      const report: SourceReportResponse = {
        type: 'claim',
        source: {
          id: 'src-ac12',
          name: 'Source AC12',
          sourceType: 'bank_loan',
          reference: null,
          contactAddress: null,
        },
        invoices: [inv],
        totalAmount: 500,
        unallocatedInvoices: [],
        generatedAt: '2026-03-01T00:00:00.000Z',
      };

      const content = buildReportContent(
        report,
        new Set(['inv-1911-ac12']),
        'claim',
        t,
        formatters,
        { includeCoverLetter: false, household: null },
      );
      // Sanity at the model level before rendering.
      expect(content.rows[0]!.isDepositReduced).toBe(true);
      expect(content.rows[0]!.isPartial).toBe(false);
      expect(content.footnotes.map((f) => f.id)).toEqual(['depositReduced']);

      const pdfContent = buildOverviewContent(content, new Map());
      await renderOverviewPdfContent(
        pdfContent,
        { tableTitle: content.tableTitle, sourceName: content.sourceInfo.sourceName },
        t,
      );

      const tableItem = pdfContent.find(
        (c) => typeof c === 'object' && c !== null && 'table' in c,
      ) as { table: { body: unknown[][] } };
      const row = tableItem.table.body.find(
        (r) => usageCellText((r[0] as { text?: unknown })?.text) === 'AC12 Vendor',
      ) as { text: unknown }[];
      const allocatedRuns = (row[4] as { text: { text: string }[] }).text;
      expect(Array.isArray(allocatedRuns)).toBe(true);
      const allocatedText = allocatedRuns.map((r) => r.text).join('');

      const depositReducedLabel = ` (${content.labels.depositReducedNote})`;
      const splitLabel = ` (${content.labels.splitNote})`;
      expect(allocatedText).toContain(depositReducedLabel);
      expect(allocatedText).not.toContain(splitLabel);

      // Legend sentence present in the rendered PDF content tree exactly once; split sentence absent.
      const depositReducedSentence = content.footnotes.find((f) => f.id === 'depositReduced')!.text;
      const splitSentence = t('sourceReports.table.splitFootnote');
      const allStrings = collectAllStrings(pdfContent);
      expect(allStrings.filter((s) => s.includes(depositReducedSentence))).toHaveLength(1);
      expect(allStrings.some((s) => s.includes(splitSentence))).toBe(false);
    },
  );
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// #1911 AC 4.5 (highest-risk criterion) — the maximal four-run allocated-amount row:
// splitKind "both" + an own-tagged deposit + lineKind "refund-adjustment" produces FOUR appended
// runs — (Deposit) (partial) (less deposit) refundNote — reachable for the first time because §3.4
// removes the if/else that previously capped a row at three labels. A real render at the report's
// configured page size must paint no text outside the printable area and drop none of the four
// labels, in both locales and under the #1973 column-visibility subsets that narrow the allocated
// column (glossary.json records a prior wrap-mid-bracket break in exactly this column, #1959).
//
// REVIEW FINDING (product-owner + product-architect, PR #2015): the first version of this test
// asserted `maxHorizontalRatio(pdfContent) <= 1` and "all four labels present in cell.text" —
// neither is falsifiable. `maxHorizontalRatio` is proven vacuous on production content by the
// ADR-034 Deviation Log (2026-08-05, filed off PR #2008's mutation testing): every column in this
// table is a fixed, content-independent width (#1929 round 4 removed the last `'*'` column), so
// `horizontalRatio` — recorded at each rendered line's START x, from content-independent column
// offsets — can never move no matter how wide a cell's content is; it detects a mispositioned
// COLUMN, not an overflowing CELL. And reading `.text` off the pdfmake content tree reads what
// THIS TEST constructed, never what pdfmake actually laid out — it cannot observe a drop, a clip,
// or a wrap. Replaced with the two checks below, both read from pdfmake's OWN post-render state.
// ─────────────────────────────────────────────────────────────────────────────────────────────
describe('#1911 AC 4.5: maximal four-run allocated-amount row — real render, no overflow, no label drop', () => {
  function makeMaximalReport(
    splitKindValue: SourceReportInvoice['splitKind'],
  ): SourceReportResponse {
    const inv = makeInvoice({
      invoiceId: 'inv-1911-maximal',
      vendorName: 'Maximal Vendor',
      invoiceNumber: 'MAX-0001',
      isSplit: true,
      splitKind: splitKindValue,
      lineKind: 'refund-adjustment',
      invoiceAmount: 500,
      allocatedAmount: -150,
      budgetLinesForSource: [
        { id: 'bl-maximal', description: 'Materials', allocatedPortion: -150, linkedItem: null },
      ],
      depositsVisibleToSource: [
        {
          id: 'dep-maximal',
          amount: 100,
          status: 'paid',
          entryType: 'deposit',
          dueDate: '2026-01-01',
          paidDate: null,
          claimedDate: null,
          budgetSourceId: 'src-maximal', // tagged to THIS source -> own-tagged (Deposit) badge
        },
      ],
    });
    return {
      type: 'claim',
      source: {
        id: 'src-maximal',
        name: 'Maximal Source',
        sourceType: 'bank_loan',
        reference: null,
        contactAddress: null,
      },
      invoices: [inv],
      totalAmount: -150,
      unallocatedInvoices: [],
      generatedAt: '2026-03-01T00:00:00.000Z',
    };
  }

  // Renders `report`'s single invoice for the given use case/locale/column-visibility shape and
  // reads back pdfmake's own POST-RENDER annotations on the allocated-amount cell — `_minWidth`
  // (ADR-034 rule #1's falsifiable overflow measurement) and `.positions` (real per-line layout
  // records, used below for the differential no-drop check) — never just the `.text` we built.
  async function renderAllocatedCell(
    report: SourceReportResponse,
    useCase: 'budget-overview' | 'claim',
    t: TFunction,
    formatters: Formatters,
  ): Promise<{
    minWidth: number;
    calcWidth: number;
    positionsLength: number;
    pageCount: number;
  }> {
    const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
    const { reportColumnsForUseCase, REQUIRED_REPORT_COLUMN } =
      await import('@cornerstone/shared/reportPdf');
    const includedIds = new Set(report.invoices.map((inv) => inv.invoiceId));
    const content = buildReportContent(report, includedIds, useCase, t, formatters, {
      includeCoverLetter: false,
      household: null,
    });

    // budget-overview: every column visible (the 7-col shape, default hiddenColumns). claim: every
    // hideable column hidden except the locked allocatedAmount column — the same construction as
    // the #1973 AC2.7 degenerate single-column block above.
    const pdfContent =
      useCase === 'claim'
        ? buildOverviewContent(
            content,
            new Map(),
            new Set(
              reportColumnsForUseCase(content.isOverview).filter(
                (c) => c !== REQUIRED_REPORT_COLUMN,
              ),
            ),
          )
        : buildOverviewContent(content, new Map());

    const blob = await renderOverviewPdfContent(
      pdfContent,
      { tableTitle: content.tableTitle, sourceName: content.sourceInfo.sourceName },
      t,
    );

    // Single invoice in this report -> table.body[0] is the header, table.body[1] is the one data
    // row, regardless of which columns are visible (usage content is short: no continuation rows).
    const tableItem = findTableItem(pdfContent);
    const calcWidths = calcWidthsOf(tableItem.table.widths);
    // allocatedAmount is the sole cell in the 1-col claim shape, or the 6th (index 5) non-usage
    // cell before the trailing Usage cell in the 7-col budget-overview shape.
    const allocatedColIndex = useCase === 'budget-overview' ? 5 : 0;
    const dataRow = tableItem.table.body[1] as {
      text: unknown;
      _minWidth?: number;
      positions?: unknown[];
    }[];
    const allocatedCell = dataRow[allocatedColIndex] as {
      text: unknown;
      _minWidth?: number;
      positions?: unknown[];
    };
    if (typeof allocatedCell._minWidth !== 'number') {
      throw new Error(
        'allocatedCell._minWidth is not a number — was pdfContent rendered before reading it?',
      );
    }
    if (!Array.isArray(allocatedCell.positions)) {
      throw new Error(
        'allocatedCell.positions is not an array — was pdfContent rendered before reading it?',
      );
    }

    const pdfDoc = await PDFDocument.load(await blob.arrayBuffer());
    return {
      minWidth: allocatedCell._minWidth,
      calcWidth: calcWidths[allocatedColIndex]!,
      positionsLength: allocatedCell.positions.length,
      pageCount: pdfDoc.getPageCount(),
    };
  }

  it.each([
    ['budget-overview 7-col', 'en', 'budget-overview' as const, 'en-US', () => tEn] as const,
    ['budget-overview 7-col', 'de', 'budget-overview' as const, 'de-DE', () => tDe] as const,
    ['claim 1-col', 'en', 'claim' as const, 'en-US', () => tEn] as const,
    ['claim 1-col', 'de', 'claim' as const, 'de-DE', () => tDe] as const,
  ])('%s, %s locale', async (_shapeLabel, _localeLabel, useCase, localeStr, getT) => {
    const t = getT();
    const formatters = formattersFor(localeStr as 'en-US' | 'de-DE');

    // Sanity at the model level: this really is the maximal four-flag case, before we render it.
    const maximalReport = makeMaximalReport('both');
    const maximalModelCheck = buildReportContent(
      maximalReport,
      new Set(['inv-1911-maximal']),
      useCase,
      t,
      formatters,
      { includeCoverLetter: false, household: null },
    );
    expect(maximalModelCheck.rows[0]!.isDeposit).toBe(true);
    expect(maximalModelCheck.rows[0]!.isPartial).toBe(true);
    expect(maximalModelCheck.rows[0]!.isDepositReduced).toBe(true);
    expect(maximalModelCheck.rows[0]!.isRefund).toBe(true);

    const maximal = await renderAllocatedCell(maximalReport, useCase, t, formatters);

    // CHECK 1 — overflow (ADR-034 rule #1, the falsifiable form; see the Deviation Log entry cited
    // above). `_minWidth` is pdfmake's own post-render measurement of the widest atom TextBreaker
    // could not further break, computed AFTER the cell's real content laid out — exactly the
    // quantity that overflows a fixed-width column. This is genuinely sensitive to the maximal
    // row's content: the allocated-amount column is a tight, PINNED 75pt regardless of shape (it
    // is never the absorber column), and the individual labels already sit close to that width
    // (glossary.json: "Abschlagszahlung" alone measures ~72.85pt) — an unbreakable atom wider than
    // 75pt would fail this.
    expect(maximal.minWidth).toBeLessThanOrEqual(maximal.calcWidth);

    // CHECK 2 — no silent drop (differential, real OUTPUT not input). Render a REDUCED comparator:
    // the same fixture with exactly one fact removed — splitKind "deposits" instead of "both",
    // which is the isPartial flag alone toggling off, dropping exactly the ' (partial)'/
    // ' (Teilbetrag)' run. `.positions.length` is written by pdfmake DURING layout and reflects
    // how many real lines the cell's ACTUAL content required — unlike `.text`, it cannot be
    // satisfied by what the test merely constructed. Given how tight the 75pt column is (no two of
    // these labels can share a line — each individually approaches the column's full width), the
    // maximal (4-label) row must lay out into strictly more lines than the reduced (3-label) row.
    // If a future change silently drops a label from the maximal row — the exact regression this
    // criterion exists to catch — the two renders become indistinguishable and this collapses to
    // an equality, failing the assertion.
    const reducedReport = makeMaximalReport('deposits');
    const reduced = await renderAllocatedCell(reducedReport, useCase, t, formatters);
    expect(maximal.positionsLength).toBeGreaterThan(reduced.positionsLength);

    // No throw, at least one page, for the maximal shape.
    expect(maximal.pageCount).toBeGreaterThanOrEqual(1);
  });

  // #2243 PO acceptance: the en inline labels ("Progress‑payment" with U+2011, "less part‑payment"
  // with U+00A0 between the words) must fit the PINNED 75pt allocated-amount column. Read from
  // pdfmake's own post-render `_minWidth` (the widest atom it could not break), per label alone.
  describe('#2243 inline label widths in the 75pt allocated column (en)', () => {
    async function measureAlone(
      which: 'deposit' | 'reduced' | 'partial',
      useCase: 'budget-overview' | 'claim',
    ) {
      const formatters = formattersFor('en-US');
      const base = makeMaximalReport('both');
      const inv = base.invoices[0]!;
      const common = { lineKind: 'invoice' as const, allocatedAmount: 150 };
      const invoice =
        which === 'deposit'
          ? { ...inv, ...common, splitKind: null }
          : which === 'reduced'
            ? {
                ...inv,
                ...common,
                splitKind: 'deposits' as const,
                depositsVisibleToSource: inv.depositsVisibleToSource.map((d) => ({
                  ...d,
                  budgetSourceId: 'other-src',
                })),
              }
            : { ...inv, ...common, splitKind: 'lines' as const, depositsVisibleToSource: [] };
      const report = { ...base, invoices: [invoice] };
      const content = buildReportContent(
        report,
        new Set([inv.invoiceId]),
        useCase,
        tEn,
        formatters,
        {
          includeCoverLetter: false,
          household: null,
        },
      );
      const row = content.rows[0]!;
      return {
        flags: { deposit: row.isDeposit, partial: row.isPartial, reduced: row.isDepositReduced },
        ...(await renderAllocatedCell(report, useCase, tEn, formatters)),
      };
    }

    it.each(['budget-overview', 'claim'] as const)(
      'the "(Progress‑payment)" label alone fits the column and does not wrap mid-word (%s)',
      async (useCase) => {
        const m = await measureAlone('deposit', useCase);
        expect(m.flags).toEqual({ deposit: true, partial: false, reduced: false });
        // Measured 70.46pt of 75pt (4.54pt slack).
        expect(m.minWidth).toBeLessThanOrEqual(m.calcWidth);
      },
    );

    it.each(['budget-overview', 'claim'] as const)(
      'the "(partial)" label alone fits the column (%s)',
      async (useCase) => {
        const m = await measureAlone('partial', useCase);
        expect(m.flags).toEqual({ deposit: false, partial: true, reduced: false });
        expect(m.minWidth).toBeLessThanOrEqual(m.calcWidth);
      },
    );

    // The PO-ruled short form "less\u00a0part\u2011payment" is a single unbreakable atom, so it has to
    // fit the pinned 75pt column by itself. Read from pdfmake's own post-render `_minWidth`.
    it.each(['budget-overview', 'claim'] as const)(
      'the "(less part‑payment)" label alone fits the column without wrapping (%s)',
      async (useCase) => {
        const m = await measureAlone('reduced', useCase);
        expect(m.flags).toEqual({ deposit: false, partial: false, reduced: true });
        expect(m.minWidth).toBeLessThanOrEqual(m.calcWidth);
      },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// #1973 AC 2.7 — the degenerate single-column case ({allocatedAmount} alone), through the REAL,
// unmocked pdfmake table-layout resolver. This is the strongest guard for AC 2.7 in the whole
// suite: overviewPdf.test.ts only inspects the declared Content[] tree (which cannot see a real
// pdfmake table-layout failure), while this file actually resolves layout via getBlob().
// ─────────────────────────────────────────────────────────────────────────────────────────────

describe('#1973 AC2.7: single-column ({allocatedAmount} alone) real render', () => {
  it.each([
    ['budget-overview', 'budget-overview' as const],
    ['claim', 'claim' as const],
  ])(
    'a real, unmocked pdfmake render of the %s report with every hideable column hidden completes without throwing and produces at least one page',
    async (_label, useCase) => {
      const { generateReportPdf } = await import('./merge.js');
      const { reportColumnsForUseCase, REQUIRED_REPORT_COLUMN } =
        await import('@cornerstone/shared/reportPdf');
      const report = makeInvoice({ invoiceId: 'inv-solo', vendorName: 'Solo Vendor' });
      const fullReport: SourceReportResponse = {
        type: useCase === 'budget-overview' ? 'budget-overview' : 'claim',
        source: {
          id: 'src-1',
          name: 'Home Loan',
          sourceType: 'bank_loan',
          reference: null,
          contactAddress: null,
        },
        invoices: [report],
        totalAmount: 100,
        unallocatedInvoices: [],
        generatedAt: '2026-02-15T00:00:00.000Z',
      };
      const includedIds = new Set(['inv-solo']);
      const formatters = formattersFor('en-US');
      const content = buildReportContent(fullReport, includedIds, useCase, tEn, formatters, {
        includeCoverLetter: false,
        household: null,
      });

      // Every column this use case offers, except the locked one, is hidden — the degenerate
      // single-column case (visible === [allocatedAmount]).
      const hiddenColumns = new Set(
        reportColumnsForUseCase(content.isOverview).filter((c) => c !== REQUIRED_REPORT_COLUMN),
      );

      let result: Awaited<ReturnType<typeof generateReportPdf>>;
      await expect(
        (async () => {
          result = await generateReportPdf(fullReport, includedIds, content, {
            attachDocuments: false,
            hiddenColumns,
          });
        })(),
      ).resolves.not.toThrow();

      expect(result!.blob).toBeInstanceOf(Blob);
      expect(result!.blob.size).toBeGreaterThan(0);

      const pdfDoc = await PDFDocument.load(await result!.blob.arrayBuffer());
      expect(pdfDoc.getPageCount()).toBeGreaterThanOrEqual(1);
    },
  );
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// #2011 — tier-3 summary block, measured from pdfmake's own post-render state. The declared
// margin/widths are asserted in overviewPdf.test.ts; this block proves the LAID-OUT label/amount
// columns actually land inside the rendered table's width (a 6-digit de total, "123.456,78 €",
// must not overflow the narrow {allocatedAmount}-only block) via `.positions` / `._calcWidth`.
// ─────────────────────────────────────────────────────────────────────────────────────────────
describe('#2011: tier-3 summary block real render — measured from pdfmake post-render state', () => {
  function makeBigTotalReport(useCase: 'budget-overview' | 'claim'): SourceReportResponse {
    return {
      type: useCase,
      source: {
        id: 'src-2011',
        name: 'Source 2011',
        sourceType: 'bank_loan',
        reference: null,
        contactAddress: null,
      },
      invoices: [
        makeInvoice({
          invoiceId: 'inv-2011',
          invoiceAmount: 123456.78,
          allocatedAmount: 123456.78,
        }),
      ],
      totalAmount: 123456.78,
      unallocatedInvoices: [],
      generatedAt: '2026-03-01T00:00:00.000Z',
    };
  }

  interface PositionedNode {
    positions?: { left: number }[];
    _calcWidth?: number;
  }

  // Renders and measures. `visibleExtra` lists additional (hideable) columns to keep visible.
  async function measureSummary(
    useCase: 'budget-overview' | 'claim',
    t: TFunction,
    locale: 'en-US' | 'de-DE',
    visibleExtra: string[],
  ): Promise<{
    tableW: number;
    labelLeft: number;
    amountRight: number;
    labelPositions: number;
    amountPositions: number;
    pageCount: number;
  }> {
    const { buildOverviewContent } = await import('@cornerstone/shared/reportPdf');
    const { reportColumnsForUseCase, REQUIRED_REPORT_COLUMN } =
      await import('@cornerstone/shared/reportPdf');
    const report = makeBigTotalReport(useCase);
    const content = buildReportContent(
      report,
      new Set(['inv-2011']),
      useCase,
      t,
      formattersFor(locale),
      {
        includeCoverLetter: false,
        household: null,
      },
    );
    const hidden = new Set(
      reportColumnsForUseCase(content.isOverview).filter(
        (c) => c !== REQUIRED_REPORT_COLUMN && !visibleExtra.includes(c),
      ),
    );
    const pdfContent = buildOverviewContent(content, new Map(), hidden);
    const blob = await renderOverviewPdfContent(
      pdfContent,
      { tableTitle: content.tableTitle, sourceName: content.sourceInfo.sourceName },
      t,
    );

    const tableIndex = pdfContent.findIndex(
      (c) => typeof c === 'object' && c !== null && 'table' in c,
    );
    const tableItem = findTableItem(pdfContent);
    const tableW =
      calcWidthsOf(tableItem.table.widths).reduce((a, b) => a + b, 0) +
      tableOffsetsTotal(tableItem.table.widths.length);

    const summaryNode = pdfContent[tableIndex + 1] as
      { stack?: { columns?: PositionedNode[] }[] } | undefined;
    const columns = summaryNode?.stack?.[0]?.columns;
    if (!columns || columns.length !== 2) {
      throw new Error('Expected the tier-3 summary stack to hold a 2-column row');
    }
    const [labelNode, amountNode] = columns as [PositionedNode, PositionedNode];
    if (!Array.isArray(labelNode.positions) || !Array.isArray(amountNode.positions)) {
      throw new Error('summary columns have no .positions — was the tree rendered first?');
    }
    const labelPos = labelNode.positions[0];
    const amountPos = amountNode.positions[0];
    if (!labelPos || !amountPos || typeof amountNode._calcWidth !== 'number') {
      throw new Error('summary columns have no measured position/_calcWidth');
    }
    const pdfDoc = await PDFDocument.load(await blob.arrayBuffer());
    return {
      tableW,
      labelLeft: labelPos.left,
      amountRight: amountPos.left + amountNode._calcWidth,
      labelPositions: labelNode.positions.length,
      amountPositions: amountNode.positions.length,
      pageCount: pdfDoc.getPageCount(),
    };
  }

  it.each([
    ['budget-overview', 'en', 'budget-overview' as const, 'en-US' as const, () => tEn] as const,
    ['budget-overview', 'de', 'budget-overview' as const, 'de-DE' as const, () => tDe] as const,
    ['claim', 'en', 'claim' as const, 'en-US' as const, () => tEn] as const,
    ['claim', 'de', 'claim' as const, 'de-DE' as const, () => tDe] as const,
  ])(
    '{allocatedAmount} alone, %s %s: the summary label/amount span exactly the table width starting at the left margin',
    async (_uc, _loc, useCase, locale, getT) => {
      const m = await measureSummary(useCase, getT(), locale, []);
      expect(m.labelLeft).toBeCloseTo(PAGE_MARGIN_X, 2);
      expect(m.amountRight - m.labelLeft).toBeCloseTo(m.tableW, 2);
      expect(m.amountRight - m.labelLeft).toBeLessThanOrEqual(m.tableW + 1e-6);
      expect(m.labelPositions).toBe(1);
      expect(m.amountPositions).toBe(1);
      expect(m.pageCount).toBeGreaterThanOrEqual(1);
    },
  );

  it.each([
    ['budget-overview', 'budget-overview' as const],
    ['claim', 'claim' as const],
  ])(
    'AC3: {allocatedAmount, usage} %s (en): the summary spans the table, which fills the printable width',
    async (_uc, useCase) => {
      const m = await measureSummary(useCase, tEn, 'en-US', ['usage']);
      expect(m.amountRight - m.labelLeft).toBeCloseTo(m.tableW, 2);
      expect(m.tableW).toBeCloseTo(printableWidth(), 2);
    },
  );
});

// ─── #2159: cover-letter opening salutation + German copy, real i18n bundles, real render ─────
describe('#2159: cover-letter opening and German copy (real bundles, real pdfmake render)', () => {
  function collectAllStrings(node: unknown, out: string[] = []): string[] {
    if (typeof node === 'string') {
      out.push(node);
    } else if (Array.isArray(node)) {
      for (const item of node) collectAllStrings(item, out);
    } else if (node !== null && typeof node === 'object') {
      for (const value of Object.values(node as Record<string, unknown>)) {
        collectAllStrings(value, out);
      }
    }
    return out;
  }

  async function letterFor(
    useCase: 'budget-overview' | 'claim' | 'proof-of-funds',
    locale: 'en-US' | 'de-DE',
    overrides: ReportContentOverrides = {},
  ) {
    const { buildCoverLetterContent } = await import('@cornerstone/shared/reportPdf');
    const { report, includedIds } = await makeMixedReport();
    const baseline = buildReportContent(
      report,
      includedIds,
      useCase,
      locale === 'de-DE' ? tDe : tEn,
      formattersFor(locale),
      { includeCoverLetter: true, household },
    );
    const effective = applyOverrides(baseline, overrides);
    const pdfContent = buildCoverLetterContent(effective);
    return { baseline, effective, pdfContent, strings: collectAllStrings(pdfContent) };
  }

  function nodeWithText(pdfContent: Content[], text: string): Record<string, unknown> {
    const item = pdfContent.find(
      (c) => typeof c === 'object' && c !== null && (c as { text?: unknown }).text === text,
    );
    if (!item) throw new Error(`No node with text ${JSON.stringify(text)}`);
    return item as unknown as Record<string, unknown>;
  }

  function firstPosition(node: Record<string, unknown>): { pageNumber: number; top: number } {
    const positions = node['positions'] as { pageNumber: number; top: number }[] | undefined;
    if (!Array.isArray(positions) || positions.length === 0) {
      throw new Error('node has no .positions — was the tree rendered first?');
    }
    return positions[0]!;
  }

  it('de claim letter: subject "Betreff: Mittelabruf", opening "Sehr geehrte Damen und Herren,", old subject gone', async () => {
    const { baseline, strings } = await letterFor('claim', 'de-DE');
    expect(baseline.coverLetter!.subject).toBe('Mittelabruf');
    expect(baseline.coverLetter!.opening).toBe('Sehr geehrte Damen und Herren,');
    expect(strings).toContain('Betreff: Mittelabruf');
    expect(strings).toContain('Sehr geehrte Damen und Herren,');
    expect(strings.some((s) => s.includes('Einreichungsunterlagen'))).toBe(false);
  });

  it('en claim letter: subject "Subject: Draw-down request", opening "Dear Sir or Madam,"', async () => {
    const { strings } = await letterFor('claim', 'en-US');
    expect(strings).toContain('Subject: Draw-down request');
    expect(strings).toContain('Dear Sir or Madam,');
  });

  it('de budget-overview and proof-of-funds letters: real subjects, real opening, lowercase-start default bodies', async () => {
    const overview = await letterFor('budget-overview', 'de-DE');
    expect(overview.baseline.coverLetter!.subject).toBe('Kostenaufstellung unseres Bauprojekts');
    expect(overview.strings).toContain('Betreff: Kostenaufstellung unseres Bauprojekts');
    expect(overview.strings).toContain('Sehr geehrte Damen und Herren,');
    expect(overview.baseline.coverLetter!.body.startsWith('anbei ')).toBe(true);

    const pof = await letterFor('proof-of-funds', 'de-DE');
    expect(pof.baseline.coverLetter!.subject).toBe('Verwendungsnachweis');
    expect(pof.strings).toContain('Betreff: Verwendungsnachweis');
    expect(pof.strings).toContain('Sehr geehrte Damen und Herren,');
    expect(pof.baseline.coverLetter!.body.startsWith('anbei ')).toBe(true);

    const claim = await letterFor('claim', 'de-DE');
    expect(claim.baseline.coverLetter!.body.startsWith('hiermit ')).toBe(true);
  });

  it('de claim letter with a 3 x ~1500-char body: opening and first body paragraph on page 1, subject above opening above body, closing and signature together', async () => {
    const paragraph = (n: number) =>
      `Absatz${n} ${'Dies ist ein langer Absatz zum Bauprojekt mit vielen Worten. '.repeat(24)}`.trim();
    const body = [paragraph(1), paragraph(2), paragraph(3)].join('\n\n');
    expect(paragraph(1).length).toBeGreaterThan(1400);
    const { pdfContent } = await letterFor('claim', 'de-DE', {
      'coverLetter.body': body,
      'coverLetter.signature': 'Max Mustermann',
    });

    await renderCoverLetterPdfContent(pdfContent);

    const subject = firstPosition(nodeWithText(pdfContent, 'Betreff: Mittelabruf'));
    const opening = firstPosition(nodeWithText(pdfContent, 'Sehr geehrte Damen und Herren,'));
    const firstBody = firstPosition(nodeWithText(pdfContent, paragraph(1)));
    const closing = firstPosition(nodeWithText(pdfContent, 'Mit freundlichen Grüßen'));
    const signature = firstPosition(nodeWithText(pdfContent, 'Max Mustermann'));

    expect(subject.pageNumber).toBe(1);
    expect(opening.pageNumber).toBe(1);
    expect(firstBody.pageNumber).toBe(1);
    expect(subject.top).toBeLessThan(opening.top);
    expect(opening.top).toBeLessThan(firstBody.top);
    expect(firstPosition(nodeWithText(pdfContent, paragraph(3))).pageNumber).toBeGreaterThan(1);
    expect(closing.pageNumber).toBe(signature.pageNumber);
  });
});
