/**
 * Mapping of the render warnings to the response (#2426). `renderReportParts` is replaced so the
 * three warning kinds can be produced without a 1 MB text-only report.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { PAPERLESS_ENV, createFakePaperless, makePdf, seedReport } from '../test/reportFixtures.js';
import type { FakePaperless } from '../test/reportFixtures.js';

const actual = await import('@cornerstone/shared/reportPdf');

jest.unstable_mockModule('@cornerstone/shared/reportPdf', () => ({
  ...actual,
  renderReportParts: async () => ({
    parts: [
      {
        index: 0,
        bytes: await makePdf(1),
        size: 900,
        attachmentKeys: [],
        invoiceIds: [],
        overLimit: true,
      },
    ],
    skippedDocuments: [],
    limitBytes: 500,
    warnings: [
      {
        kind: 'oversizedAttachment',
        invoiceId: 'i',
        vendorName: 'secret vendor',
        invoiceNumber: 'secret number',
        documentId: 7,
        documentTitle: 'secret title',
        size: 800,
        limitBytes: 500,
      },
      { kind: 'reportExceedsLimit', size: 900, limitBytes: 500, hasAttachments: true },
      { kind: 'partOverLimit', partIndex: 2, size: 700, limitBytes: 500 },
    ],
  }),
}));

const { buildApp } = await import('../app.js');
const service = await import('./reportPaperlessUploadService.js');
const { _resetFilterTagCache } = await import('./paperlessService.js');

const logger = {
  info: () => undefined,
  child() {
    return this;
  },
} as unknown as FastifyBaseLogger;

describe('warning mapping', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;
  let fake: FakePaperless;

  beforeEach(async () => {
    originalEnv = { ...process.env };
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-report-warn-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';
    Object.assign(process.env, PAPERLESS_ENV);
    app = await buildApp();
    fake = createFakePaperless();
    fake.install();
    _resetFilterTagCache();
    service._resetReportGenerationGuard();
  });

  afterEach(async () => {
    fake.restore();
    service._resetReportGenerationGuard();
    await app.close();
    process.env = originalEnv;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('maps each kind to ids and sizes only, never names or titles', async () => {
    const seeded = seedReport(app);

    const result = await service.fileReportInPaperless(
      app.db,
      app.config,
      { displayName: 'x' },
      {
        type: 'claim',
        language: 'en',
        title: 't',
        sourceId: seeded.sourceId,
        maxFileSizeMb: 1,
      },
      logger,
    );

    expect(result.warnings).toEqual([
      {
        kind: 'oversizedAttachment',
        partIndex: null,
        documentId: 7,
        sizeBytes: 800,
        limitBytes: 500,
      },
      {
        kind: 'reportExceedsLimit',
        partIndex: null,
        documentId: null,
        sizeBytes: 900,
        limitBytes: 500,
      },
      { kind: 'partOverLimit', partIndex: 2, documentId: null, sizeBytes: 700, limitBytes: 500 },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/secret/);
  });
});
