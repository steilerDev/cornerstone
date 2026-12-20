/**
 * The 75 MB total attachment cap of the server-built bank report (#2426). The document fetcher is
 * replaced by a fake that hands out large zero-filled buffers (lazily allocated, never real
 * PDFs), so the cap is reached without creating 75 MB of fixture data on disk.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import {
  PAPERLESS_ENV,
  createFakePaperless,
  dbSnapshot,
  seedReport,
} from '../test/reportFixtures.js';
import type { FakePaperless } from '../test/reportFixtures.js';

const fetched: number[] = [];
let sizePerDocument = 0;

jest.unstable_mockModule('./reportPdf/paperlessDocumentFetcher.js', () => ({
  REPORT_DOCUMENT_TIMEOUT_MS: 15_000,
  REPORT_MAX_DOCUMENT_BYTES: 25_000_000,
  createPaperlessDocumentFetcher: () => async (documentId: number) => {
    fetched.push(documentId);
    return new Uint8Array(sizePerDocument);
  },
}));

const { buildApp } = await import('../app.js');
const service = await import('./reportPaperlessUploadService.js');
const { _resetFilterTagCache } = await import('./paperlessService.js');
const { _resetReportPdfEngine } = await import('./reportPdf/reportPdfEngine.js');
const { _resetReportLocales } = await import('./reportPdf/reportLocales.js');

const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
  trace: () => undefined,
  fatal: () => undefined,
  child() {
    return this;
  },
} as unknown as FastifyBaseLogger;

describe('75 MB total attachment cap', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;
  let fake: FakePaperless;

  beforeEach(async () => {
    originalEnv = { ...process.env };
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-report-cap-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';
    Object.assign(process.env, PAPERLESS_ENV);
    app = await buildApp();
    fake = createFakePaperless();
    fake.install();
    fetched.length = 0;
    _resetFilterTagCache();
    service._resetReportGenerationGuard();
    _resetReportPdfEngine();
    _resetReportLocales();
  });

  afterEach(async () => {
    fake.restore();
    service._resetReportGenerationGuard();
    await app.close();
    process.env = originalEnv;
    rmSync(tempDir, { recursive: true, force: true });
  });

  const run = (sourceId: string, extra: Record<string, unknown> = {}) =>
    service.fileReportInPaperless(
      app.db,
      app.config,
      { displayName: 'Synthetic User' },
      { type: 'claim', language: 'en', title: 'Synthetic', sourceId, ...extra },
      logger,
    );

  it('answers 413 PAYLOAD_TOO_LARGE, stops fetching and uploads nothing when attachments pass 75 MB', async () => {
    sizePerDocument = 24_000_000;
    const seeded = seedReport(app, {
      invoices: [
        { docIds: [1] },
        { docIds: [2] },
        { docIds: [3] },
        { docIds: [4] },
        { docIds: [5] },
      ],
    });
    const before = dbSnapshot(app);

    const err = await run(seeded.sourceId).catch((e: unknown) => e);

    expect(err).toMatchObject({ code: 'PAYLOAD_TOO_LARGE', statusCode: 413 });
    // 24 MB x 4 = 96 MB > 75 MB: the fourth document trips the cap; the fifth is never requested.
    expect(fetched).toEqual([1, 2, 3, 4]);
    expect(fake.uploads).toHaveLength(0);
    expect(fake.requests.some((r) => r.method === 'POST')).toBe(false);
    expect(dbSnapshot(app)).toBe(before);
  });

  it('answers 413 in the split path (maxFileSizeMb) too', async () => {
    sizePerDocument = 24_000_000;
    const seeded = seedReport(app, {
      invoices: [{ docIds: [1] }, { docIds: [2] }, { docIds: [3] }, { docIds: [4] }],
    });

    await expect(run(seeded.sourceId, { maxFileSizeMb: 5 })).rejects.toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
      statusCode: 413,
    });
    expect(fake.uploads).toHaveLength(0);
  });

  it('accepts attachments of exactly 75 MB in total (the cap is exclusive)', async () => {
    sizePerDocument = 37_500_000;
    const seeded = seedReport(app, { invoices: [{ docIds: [1] }, { docIds: [2] }] });

    const result = await run(seeded.sourceId);

    expect(result.taskIds).toHaveLength(1);
    // The fake bytes are not PDFs: both are skipped as invalid, not refused as too large.
    expect(result.skippedDocuments.map((s) => s.reason)).toEqual([
      'footnoteInvalidPdf',
      'footnoteInvalidPdf',
    ]);
  });

  it('releases the lock after a 413', async () => {
    sizePerDocument = 40_000_000;
    const seeded = seedReport(app, { invoices: [{ docIds: [1] }, { docIds: [2] }] });
    await run(seeded.sourceId).catch(() => undefined);
    sizePerDocument = 10;

    const next = await run(seeded.sourceId);

    expect(next.taskIds).toHaveLength(1);
  });
});
