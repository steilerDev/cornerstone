/**
 * Real-translation pin for buildReportContent (#2195). Moved out of
 * shared/src/reportPdf/buildReportContent.test.ts unchanged because it needs the client's real
 * i18n bundles (the shared package has no i18n library).
 */
import { describe, it, expect } from '@jest/globals';
import type { TFunction } from 'i18next';
import type { SourceReportResponse, SourceReportInvoice } from '@cornerstone/shared';
import type { Formatters } from '../formatters.js';
import { buildReportContent } from '@cornerstone/shared/reportPdf';
import i18n from '../../i18n/index.js';

const formatters: Formatters = {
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

function makeReport(invoices: SourceReportInvoice[]): SourceReportResponse {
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

describe('buildReportContent — bank PDF status column uses the canonical invoice words (#2195)', () => {
  const cases = [
    ['pending', 'To pay', 'Zu zahlen'],
    ['paid', 'Paid', 'Bezahlt'],
    ['claimed', 'Submitted', 'Eingereicht'],
    ['quotation', 'Offer', 'Angebot'],
  ] as const;

  it.each(cases)('status %s reads %s (en) and %s (de)', (status, en, de) => {
    const report = makeReport([makeInvoice({ status })]);
    for (const [lang, expected] of [
      ['en', en],
      ['de', de],
    ] as const) {
      const reportT = i18n.getFixedT(lang, 'budget') as unknown as TFunction;
      const content = buildReportContent(
        report,
        new Set(['inv-1']),
        'budget-overview',
        reportT,
        formatters,
      );
      expect(content.rows[0]!.statusText).toBe(expected);
    }
  });
});
