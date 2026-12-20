/**
 * The client `reportPdf` barrel (#2426): the wizard imports `generateReportPdf`, the sinks, the
 * lazy library loader and the layout builders from here; the builders are the shared ones.
 */
import { describe, it, expect } from '@jest/globals';
import * as shared from '@cornerstone/shared/reportPdf';
import * as barrel from './index.js';
import { generateReportPdf } from './merge.js';
import { loadPdfLibs } from './loader.js';
import { downloadPdf, createPreviewUrl, uploadToPaperless } from './sinks.js';

describe('lib/reportPdf barrel', () => {
  it('exports exactly the names the wizard and the other pages import', () => {
    expect(Object.keys(barrel).sort()).toEqual([
      'TABLE_LAYOUT',
      'buildCoverLetterContent',
      'buildOverviewContent',
      'buildPageFooter',
      'buildPageHeader',
      'createPreviewUrl',
      'downloadPdf',
      'generateReportPdf',
      'loadPdfLibs',
      'uploadToPaperless',
    ]);
  });

  it('wires the client-side pieces', () => {
    expect(barrel.generateReportPdf).toBe(generateReportPdf);
    expect(barrel.loadPdfLibs).toBe(loadPdfLibs);
    expect(barrel.downloadPdf).toBe(downloadPdf);
    expect(barrel.createPreviewUrl).toBe(createPreviewUrl);
    expect(barrel.uploadToPaperless).toBe(uploadToPaperless);
  });

  it('re-exports the shared layout builders, not copies', () => {
    expect(barrel.buildPageHeader).toBe(shared.buildPageHeader);
    expect(barrel.buildPageFooter).toBe(shared.buildPageFooter);
    expect(barrel.TABLE_LAYOUT).toBe(shared.TABLE_LAYOUT);
    expect(barrel.buildCoverLetterContent).toBe(shared.buildCoverLetterContent);
    expect(barrel.buildOverviewContent).toBe(shared.buildOverviewContent);
  });
});
