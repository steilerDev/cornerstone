---
name: story-2426-shared-report-builders-tests
description: PR A of #2426 (report builders moved to shared/src/reportPdf) - how tests were moved/split, fake-engine fixtures, mock-path and barrel traps
metadata:
  type: project
---

Library tests moved with `git mv` into `shared/src/reportPdf/`; tests that need real i18n bundles stay in client (`buildReportContent.partTexts` real-bundle layer, `buildReportContent.i18n` = the #2195 status words).

- **Fixtures**: `shared/src/reportPdf/test/fixtures.ts` (fake engine over real pdf-lib, `buildPdf(pages, padBytes)`, page widths encode source `200+pageIndex`). pdf-lib deflates content streams, so pad with deterministic noise, not `'A'.repeat(n)`.
- **Cross-realm**: in jest `DOMException`/typed arrays from pdf-lib are not `instanceof Error`/`Uint8Array` across realms; use a `{ throws }` marker in fakes and compare bytes/`.buffer`.
- **Client tests mocking shared modules**: `jest.unstable_mockModule('../../../../shared/src/reportPdf/pdfLayout.js')` works (same resolved file), but a static import of the `@cornerstone/shared/reportPdf` barrel loads the real modules first - load the barrel dynamically after the mocks, and give mocks of `overviewPdf` every name the barrel re-exports.
- **Barrel gap**: client realRender/merge/parts/ReportContentEditor tests need page-geometry and overview constants (`PAGE_MARGIN_X`, `USAGE_WIDTH_7COL`, ...) which the subpath barrel does not export; client tsc cannot deep-import shared/src (rootDir) or dist (exports map).
- **Equivalence**: `client/src/lib/reportPdf/equivalence.test.ts` reads per-page text from pdfmake `.positions` on the captured definition (spy `pdfMake.createPdf`).
- Dead branches: renderReport `invoice.documents || []`, renderReportParts optional-chain guards, applyOverrides `?? ''`/`if (!row)`.
