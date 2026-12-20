/**
 * Unit tests for shared/src/lib/reportKeys.ts (#2426). The key strings are written out literally
 * (they are the i18n paths the client bundles and the server translator resolve); locale
 * coverage of every member is asserted by client/src/i18n/unionKeys.test.ts, which iterates these
 * same objects through I18N_UNION_KEYS.
 */
import { describe, it, expect } from '@jest/globals';
import { REPORT_KEY_SETS, REPORT_SKIP_REASONS } from './reportKeys.js';
import { SOURCE_REPORT_TYPES } from '../types/sourceReport.js';
import { BUDGET_SOURCE_TYPES } from '../types/budgetSource.js';
import { ATTACHMENT_TYPES } from '../types/document.js';
import { INVOICE_STATUSES } from '../types/invoice.js';

describe('REPORT_SKIP_REASONS', () => {
  it('lists the skip reasons in declaration order', () => {
    expect([...REPORT_SKIP_REASONS]).toEqual(['footnoteFetchFailed', 'footnoteInvalidPdf']);
  });
});

describe('REPORT_KEY_SETS', () => {
  it('registers exactly the seven report key sets', () => {
    expect(Object.keys(REPORT_KEY_SETS).sort()).toEqual([
      'invoiceStatus',
      'reportAttachmentType',
      'reportCoverLetterBody',
      'reportCoverLetterSubject',
      'reportSkipReason',
      'reportSourceType',
      'reportTitle',
    ]);
  });

  it('pins namespace, prefix and the runtime tuple of every set', () => {
    const expected = [
      ['reportTitle', 'budget', 'sourceReports.table.title', SOURCE_REPORT_TYPES],
      [
        'reportCoverLetterSubject',
        'budget',
        'sourceReports.coverLetter.subject',
        SOURCE_REPORT_TYPES,
      ],
      ['reportCoverLetterBody', 'budget', 'sourceReports.coverLetter.body', SOURCE_REPORT_TYPES],
      ['reportSourceType', 'budget', 'sourceReports.sourceType', BUDGET_SOURCE_TYPES],
      ['reportAttachmentType', 'budget', 'sourceReports.table.attachmentType', ATTACHMENT_TYPES],
      ['invoiceStatus', 'common', 'statusVocabulary.invoice', INVOICE_STATUSES],
      ['reportSkipReason', 'budget', 'sourceReports.table', REPORT_SKIP_REASONS],
    ] as const;

    for (const [name, ns, prefix, members] of expected) {
      const set = REPORT_KEY_SETS[name];
      expect(set.ns).toBe(ns);
      expect(set.prefix).toBe(prefix);
      // the tuple itself, not a copy: a new union member reaches the key set automatically
      expect(set.members).toBe(members);
    }
  });

  it('builds the literal key for a member of each set', () => {
    expect(REPORT_KEY_SETS.reportTitle.key('proof-of-funds')).toBe(
      'sourceReports.table.title.proof-of-funds',
    );
    expect(REPORT_KEY_SETS.reportCoverLetterSubject.key('claim')).toBe(
      'sourceReports.coverLetter.subject.claim',
    );
    expect(REPORT_KEY_SETS.reportCoverLetterBody.key('budget-overview')).toBe(
      'sourceReports.coverLetter.body.budget-overview',
    );
    expect(REPORT_KEY_SETS.reportSourceType.key('bank_loan')).toBe(
      'sourceReports.sourceType.bank_loan',
    );
    expect(REPORT_KEY_SETS.reportAttachmentType.key('quotation')).toBe(
      'sourceReports.table.attachmentType.quotation',
    );
    expect(REPORT_KEY_SETS.invoiceStatus.key('claimed')).toBe('statusVocabulary.invoice.claimed');
    expect(REPORT_KEY_SETS.reportSkipReason.key('footnoteInvalidPdf')).toBe(
      'sourceReports.table.footnoteInvalidPdf',
    );
  });

  it('gives every member of every set a distinct, non-empty key under its prefix', () => {
    for (const set of Object.values(REPORT_KEY_SETS)) {
      const keys = (set.members as readonly string[]).map((m) =>
        (set.key as (x: string) => string)(m),
      );
      expect(keys.length).toBeGreaterThan(0);
      expect(new Set(keys).size).toBe(keys.length);
      for (const key of keys) {
        expect(key.startsWith(`${set.prefix}.`)).toBe(true);
        expect(key.length).toBeGreaterThan(set.prefix.length + 1);
      }
    }
  });

  it('is frozen, as is each key set', () => {
    expect(Object.isFrozen(REPORT_KEY_SETS)).toBe(true);
    for (const set of Object.values(REPORT_KEY_SETS)) {
      expect(Object.isFrozen(set)).toBe(true);
    }
  });
});
