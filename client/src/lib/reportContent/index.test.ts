/**
 * The client `reportContent` barrel (#2426): everything the wizard imports from it now comes from
 * `@cornerstone/shared/reportPdf`, plus the client-only `applyAiContent`.
 */
import { describe, it, expect } from '@jest/globals';
import * as shared from '@cornerstone/shared/reportPdf';
import * as barrel from './index.js';
import { applyAiContent } from './applyAiContent.js';

describe('lib/reportContent barrel', () => {
  it('exports exactly the report content helpers', () => {
    expect(Object.keys(barrel).sort()).toEqual([
      'REQUIRED_REPORT_COLUMN',
      'applyAiContent',
      'applyOverrides',
      'buildReportContent',
      'isColumnLocked',
      'overrideKey',
      'reportColumnsForUseCase',
      'visibleReportColumns',
    ]);
  });

  it('re-exports the shared implementations, not copies', () => {
    expect(barrel.buildReportContent).toBe(shared.buildReportContent);
    expect(barrel.applyOverrides).toBe(shared.applyOverrides);
    expect(barrel.overrideKey).toBe(shared.overrideKey);
    expect(barrel.reportColumnsForUseCase).toBe(shared.reportColumnsForUseCase);
    expect(barrel.visibleReportColumns).toBe(shared.visibleReportColumns);
    expect(barrel.isColumnLocked).toBe(shared.isColumnLocked);
    expect(barrel.REQUIRED_REPORT_COLUMN).toBe(shared.REQUIRED_REPORT_COLUMN);
  });

  it('keeps applyAiContent client-side', () => {
    expect(barrel.applyAiContent).toBe(applyAiContent);
    expect(Object.keys(shared)).not.toContain('applyAiContent');
  });
});
