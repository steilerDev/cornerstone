/**
 * Unit tests for the opt-in `partTexts` closures of buildReportContent (#2161, #2426): an echoing
 * `t` (key + JSON options) pins the exact bare keys and interpolation payloads. The rendering of
 * the closures with the real en/de bundles needs the client's i18n files and lives in
 * client/src/lib/reportContent/buildReportContent.partTexts.test.ts.
 */
import { describe, it, expect } from '@jest/globals';
import type { SourceReportResponse, SourceReportInvoice } from '../types/sourceReport.js';
import type { ReportT, ReportFormatters } from './reportFormatters.js';
import { buildReportContent } from './buildReportContent.js';

const echoT = ((key: string, opts?: Record<string, unknown>) =>
  opts ? `${key}::${JSON.stringify(opts)}` : key) as unknown as ReportT;

const echoFormatters: ReportFormatters = {
  formatCurrency: (n: number) => `€${n.toFixed(2)}`,
  formatDate: (d) => (typeof d === 'string' ? `date(${d})` : '—'),
};

function makeInvoice(overrides: Partial<SourceReportInvoice> = {}): SourceReportInvoice {
  return {
    invoiceId: 'inv-1',
    vendorId: 'vend-1',
    vendorName: 'ACME Builders',
    invoiceNumber: 'INV-001',
    date: '2026-01-10',
    status: 'pending',
    invoiceAmount: 1000,
    allocatedAmount: 1000,
    lineKind: 'invoice',
    isSplit: false,
    splitKind: null,
    documents: [],
    budgetLinesForSource: [],
    depositsVisibleToSource: [],
    ...overrides,
  };
}

const report: SourceReportResponse = {
  type: 'claim',
  source: {
    id: 'src-1',
    name: 'Home Loan',
    sourceType: 'bank_loan',
    reference: null,
    contactAddress: null,
  },
  invoices: [makeInvoice()],
  totalAmount: 1000,
  unallocatedInvoices: [],
  generatedAt: '2026-01-15T00:00:00.000Z',
};
const included = new Set(['inv-1']);

describe('buildReportContent — partTexts is opt-in', () => {
  it('leaves partTexts absent by default', () => {
    const content = buildReportContent(report, included, 'claim', echoT, echoFormatters);
    expect(content.partTexts).toBeUndefined();
    expect('partTexts' in content).toBe(false);
  });

  it('leaves partTexts absent when includePartTexts is false or options omit it', () => {
    const off = buildReportContent(report, included, 'claim', echoT, echoFormatters, {
      includeCoverLetter: false,
      household: null,
      includePartTexts: false,
    });
    const unset = buildReportContent(report, included, 'claim', echoT, echoFormatters, {
      includeCoverLetter: false,
      household: null,
    });
    expect('partTexts' in off).toBe(false);
    expect('partTexts' in unset).toBe(false);
  });

  it('builds partTexts when includePartTexts is true, with or without a cover letter', () => {
    for (const includeCoverLetter of [true, false]) {
      const content = buildReportContent(report, included, 'claim', echoT, echoFormatters, {
        includeCoverLetter,
        household: null,
        includePartTexts: true,
      });
      expect(content.partTexts).toBeDefined();
    }
  });

  it('does not change any other ReportContent field', () => {
    const base = buildReportContent(report, included, 'claim', echoT, echoFormatters, {
      includeCoverLetter: true,
      household: {
        householdName: 'The Smiths',
        householdAddress: '123 Main St',
        entriesLanguage: 'en',
      },
    });
    const withTexts = buildReportContent(report, included, 'claim', echoT, echoFormatters, {
      includeCoverLetter: true,
      household: {
        householdName: 'The Smiths',
        householdAddress: '123 Main St',
        entriesLanguage: 'en',
      },
      includePartTexts: true,
    });
    const { partTexts, ...rest } = withTexts;
    expect(partTexts).toBeDefined();
    expect(rest).toEqual(base);
  });
});

describe('buildReportContent — partTexts keys and interpolation payloads (echo t)', () => {
  const content = buildReportContent(report, included, 'claim', echoT, echoFormatters, {
    includeCoverLetter: true,
    household: null,
    includePartTexts: true,
  });
  const texts = content.partTexts!;

  it('builds the identifier from the table title, source name and generated-at text', () => {
    expect(texts.identifier).toBe(
      `sourceReports.parts.letter.identifier::${JSON.stringify({
        title: content.tableTitle,
        source: 'Home Loan',
        date: content.sourceInfo.generatedAtText,
      })}`,
    );
  });

  it('continuationSubject and continuationBody pass part, total and the identifier', () => {
    expect(texts.continuationSubject(2, 5)).toBe(
      `sourceReports.parts.letter.continuationSubject::${JSON.stringify({
        part: 2,
        total: 5,
        report: texts.identifier,
      })}`,
    );
    expect(texts.continuationBody(3, 5)).toBe(
      `sourceReports.parts.letter.continuationBody::${JSON.stringify({
        part: 3,
        total: 5,
        report: texts.identifier,
      })}`,
    );
  });

  it('continuationInvoicesHeading is the bare key', () => {
    expect(texts.continuationInvoicesHeading).toBe(
      'sourceReports.parts.letter.continuationInvoicesHeading',
    );
  });

  it('continuationInvoiceLine passes vendor, invoiceNumber and date from the row', () => {
    expect(
      texts.continuationInvoiceLine({
        vendor: 'ACME',
        invoiceNumber: 'INV-9',
        dateText: 'date(2026-01-10)',
      }),
    ).toBe(
      `sourceReports.parts.letter.continuationInvoiceLine::${JSON.stringify({
        vendor: 'ACME',
        invoiceNumber: 'INV-9',
        date: 'date(2026-01-10)',
      })}`,
    );
  });

  it('multiPartNotice and multiPartNoticeNoLetter pass count = total - 1 and total', () => {
    expect(texts.multiPartNotice(4)).toBe(
      `sourceReports.parts.letter.multiPartNotice::${JSON.stringify({ count: 3, total: 4 })}`,
    );
    expect(texts.multiPartNoticeNoLetter(2)).toBe(
      `sourceReports.parts.letter.multiPartNoticeNoLetter::${JSON.stringify({ count: 1, total: 2 })}`,
    );
  });

  it('paperlessTitle passes title, part label and total', () => {
    expect(texts.paperlessTitle('Base title', '2', 3)).toBe(
      `sourceReports.parts.letter.paperlessTitle::${JSON.stringify({
        title: 'Base title',
        part: '2',
        total: 3,
      })}`,
    );
  });
});
