/**
 * `reportExclusions.ts` is a re-export since #2426: the line-exclusion math lives in
 * `@cornerstone/shared/reportPdf` (tested in shared/src/reportPdf/lineExclusions.test.ts). This
 * pins that the wizard's import still resolves to that one implementation and behaves.
 */
import { describe, it, expect } from '@jest/globals';
import type { SourceReportResponse } from '@cornerstone/shared';
import { applyLineExclusions as shared } from '@cornerstone/shared/reportPdf';
import { applyLineExclusions } from './reportExclusions.js';

describe('reportExclusions re-export', () => {
  it('is the shared implementation', () => {
    expect(applyLineExclusions).toBe(shared);
  });

  it('returns the very same report object when nothing is excluded', () => {
    const report = { invoices: [] } as unknown as SourceReportResponse;

    expect(applyLineExclusions(report, new Set())).toBe(report);
  });
});
