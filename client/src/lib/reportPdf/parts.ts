/**
 * Multi-PDF report generation (#2161). The planning, rendering and merging live in
 * `@cornerstone/shared/reportPdf` (`renderReportParts`); this wrapper injects the browser engine
 * and converts the parts' bytes to `Blob`s.
 *
 * Invariant: this module is reached only through a dynamic `import()` (from `useReportParts`),
 * never statically. That keeps it out of the module graph of the existing wizard page tests,
 * which mock `reportPdf/index.js` and `paperlessApi.js` with only some of their exports; as a
 * side effect the pipeline code loads only when a size limit is set. It imports no value from
 * `merge.ts`.
 */
import type { SourceReportResponse } from '@cornerstone/shared';
import { renderReportParts } from '@cornerstone/shared/reportPdf';
import type { ReportColumnKey, ReportContent } from '../reportContent/index.js';
import { loadReportPdfEngine } from './engine.js';
import type { AcquireResult, GeneratedReportParts } from './types.js';

export {
  acquireAttachments,
  countUncachedDocuments,
  countIncludedDocuments,
} from './attachments.js';

export interface GenerateReportPartsInput {
  report: SourceReportResponse;
  includedInvoiceIds: ReadonlySet<string>;
  content: ReportContent;
  hiddenColumns?: ReadonlySet<ReportColumnKey>;
  acquired: AcquireResult;
  limitBytes: number;
  signal?: AbortSignal;
}

export async function generateReportParts(
  input: GenerateReportPartsInput,
): Promise<GeneratedReportParts> {
  const rendered = await renderReportParts({ ...input, engine: await loadReportPdfEngine() });
  return {
    ...rendered,
    parts: rendered.parts.map(({ bytes, ...part }) => ({
      ...part,
      blob: new Blob([bytes as BufferSource], { type: 'application/pdf' }),
    })),
  };
}
