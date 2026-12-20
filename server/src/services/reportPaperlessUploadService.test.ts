/**
 * Service tests of the server-built bank report (#2426): the prepare budget, the one-at-a-time
 * lock on every exit path, request timeouts, log content, and that nothing is written to the
 * database. The service is called directly with the app's real database and a fake Paperless-ngx.
 * Synthetic data only.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { AppError } from '../errors/AppError.js';
import { _resetFilterTagCache } from './paperlessService.js';
import {
  REPORT_BUSY_RETRY_AFTER_S,
  REPORT_MAX_ATTACHMENT_BYTES,
  REPORT_METADATA_TIMEOUT_MS,
  REPORT_PREPARE_BUDGET_MS,
  REPORT_UPLOAD_TIMEOUT_MS,
  ReportGenerationBusyError,
  _resetReportGenerationGuard,
  fileReportInPaperless,
} from './reportPaperlessUploadService.js';
import { _resetReportPdfEngine, getReportPdfEngine } from './reportPdf/reportPdfEngine.js';
import { _resetReportLocales } from './reportPdf/reportLocales.js';
import {
  FILTER_TAG_ID,
  PAPERLESS_ENV,
  createFakePaperless,
  dbSnapshot,
  makePdf,
  seedReport,
} from '../test/reportFixtures.js';
import type { FakePaperless } from '../test/reportFixtures.js';
import type { FileSourceReportRequest } from '@cornerstone/shared';

interface CapturedLog {
  level: string;
  args: unknown[];
}

function makeLogger(sink: CapturedLog[]): FastifyBaseLogger {
  const logger: Record<string, unknown> = {};
  for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) {
    logger[level] = (...args: unknown[]) => sink.push({ level, args });
  }
  logger.child = () => logger;
  logger.level = 'info';
  logger.silent = () => undefined;
  return logger as unknown as FastifyBaseLogger;
}

describe('fileReportInPaperless', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;
  let fake: FakePaperless;
  let logs: CapturedLog[];

  beforeEach(async () => {
    originalEnv = { ...process.env };
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-report-service-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';
    Object.assign(process.env, PAPERLESS_ENV);
    app = await buildApp();
    fake = createFakePaperless();
    fake.install();
    logs = [];
    _resetFilterTagCache();
    _resetReportGenerationGuard();
    _resetReportPdfEngine();
    _resetReportLocales();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    fake.restore();
    _resetReportGenerationGuard();
    await app.close();
    process.env = originalEnv;
    rmSync(tempDir, { recursive: true, force: true });
  });

  const run = (body: Partial<FileSourceReportRequest> & { sourceId: string }) =>
    fileReportInPaperless(
      app.db,
      app.config,
      { displayName: 'Synthetic User' },
      { type: 'claim', language: 'en', title: 'Synthetic title', ...body },
      makeLogger(logs),
    );

  /** Replace the 45 s budget signal with one the test aborts; every other timeout stays real. */
  function controlBudget(): { abort: () => void; calls: number[] } {
    const ctrl = new AbortController();
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    const calls: number[] = [];
    jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
      calls.push(ms);
      return ms === REPORT_PREPARE_BUDGET_MS ? ctrl.signal : realTimeout(ms);
    });
    return { abort: () => ctrl.abort(new DOMException('budget', 'TimeoutError')), calls };
  }

  it('exports the contract constants', () => {
    expect(REPORT_MAX_ATTACHMENT_BYTES).toBe(75_000_000);
    expect(REPORT_PREPARE_BUDGET_MS).toBe(45_000);
    expect(REPORT_METADATA_TIMEOUT_MS).toBe(5_000);
    expect(REPORT_UPLOAD_TIMEOUT_MS).toBe(20_000);
    expect(REPORT_BUSY_RETRY_AFTER_S).toBe(30);
  });

  describe('prepare budget (45 s)', () => {
    it('answers 502 PAPERLESS_UNREACHABLE with stage "prepare" and uploads nothing when Paperless hangs on metadata', async () => {
      const seeded = seedReport(app);
      const budget = controlBudget();
      fake.hangOn = '/api/tags/?';
      fake.onRequest = (url) => {
        if (url.includes('/api/tags/?')) setTimeout(budget.abort, 0);
      };

      const err = await run({ sourceId: seeded.sourceId }).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(AppError);
      expect(err).toMatchObject({
        code: 'PAPERLESS_UNREACHABLE',
        statusCode: 502,
        details: { stage: 'prepare' },
      });
      expect(fake.requests.some((r) => r.method === 'POST')).toBe(false);
      expect(fake.uploads).toHaveLength(0);
    });

    it('answers the same while an attached document is being fetched', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(1) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });
      const budget = controlBudget();
      fake.hangOn = '/documents/101/preview/';
      fake.onRequest = (url) => {
        if (url.includes('/documents/101/preview/')) setTimeout(budget.abort, 0);
      };

      await expect(run({ sourceId: seeded.sourceId })).rejects.toMatchObject({
        code: 'PAPERLESS_UNREACHABLE',
        details: { stage: 'prepare' },
      });
      expect(fake.uploads).toHaveLength(0);
    });

    it('answers the same in the split path (maxFileSizeMb) and uploads nothing', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(1) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });
      const budget = controlBudget();
      fake.hangOn = '/documents/101/preview/';
      fake.onRequest = (url) => {
        if (url.includes('/documents/101/preview/')) setTimeout(budget.abort, 0);
      };

      await expect(run({ sourceId: seeded.sourceId, maxFileSizeMb: 1 })).rejects.toMatchObject({
        code: 'PAPERLESS_UNREACHABLE',
        details: { stage: 'prepare' },
      });
      expect(fake.uploads).toHaveLength(0);
    });

    it('renders nothing after the budget aborts during an attachment fetch (single PDF)', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(1) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });
      const budget = controlBudget();
      const engine = getReportPdfEngine();
      const render = jest.spyOn(engine, 'renderDocument');
      let rendersAtAbort = -1;
      fake.hangOn = '/documents/101/preview/';
      fake.onRequest = (url) => {
        if (!url.includes('/documents/101/preview/')) return;
        rendersAtAbort = render.mock.calls.length;
        setTimeout(budget.abort, 0);
      };

      await expect(run({ sourceId: seeded.sourceId })).rejects.toMatchObject({
        code: 'PAPERLESS_UNREACHABLE',
        statusCode: 502,
        details: { stage: 'prepare' },
      });

      expect(rendersAtAbort).toBeGreaterThanOrEqual(0);
      expect(render.mock.calls.length).toBe(rendersAtAbort);
      expect(fake.uploads).toHaveLength(0);
      expect(fake.requests.some((r) => r.method === 'POST')).toBe(false);
    });

    it.each([
      ['single PDF', {}],
      ['split by size', { maxFileSizeMb: 1 }],
    ])(
      'answers 502 prepare when the budget expires during a render and no fetch throws (%s)',
      async (_label, extra) => {
        const seeded = seedReport(app);
        const budget = controlBudget();
        const engine = getReportPdfEngine();
        const original = engine.renderDocument.bind(engine);
        jest.spyOn(engine, 'renderDocument').mockImplementation(async (def) => {
          budget.abort();
          return original(def);
        });

        await expect(run({ sourceId: seeded.sourceId, ...extra })).rejects.toMatchObject({
          code: 'PAPERLESS_UNREACHABLE',
          statusCode: 502,
          details: { stage: 'prepare' },
        });
        expect(fake.uploads).toHaveLength(0);
        expect(fake.requests.some((r) => r.method === 'POST')).toBe(false);
      },
    );

    it('answers 502 prepare when the budget expires while the report is read', async () => {
      const seeded = seedReport(app);
      const budget = controlBudget();

      const pending = run({ sourceId: seeded.sourceId });
      budget.abort();

      await expect(pending).rejects.toMatchObject({
        code: 'PAPERLESS_UNREACHABLE',
        details: { stage: 'prepare' },
      });
      expect(fake.requests).toHaveLength(0);
    });

    it('answers 502 prepare when the budget expires after the last fetch returned (split path)', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(1) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });
      const budget = controlBudget();
      fake.onRequest = (url) => {
        if (url.includes('/documents/101/preview/')) budget.abort();
      };

      await expect(run({ sourceId: seeded.sourceId, maxFileSizeMb: 1 })).rejects.toMatchObject({
        code: 'PAPERLESS_UNREACHABLE',
        details: { stage: 'prepare' },
      });
      expect(fake.uploads).toHaveLength(0);
    });

    it('answers 502 prepare when the budget expires during the document title lookup, uploads nothing and frees the lock', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(1) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });
      const budget = controlBudget();
      fake.hangOn = '/api/documents/?id__in=';
      fake.onRequest = (url) => {
        if (url.includes('/api/documents/?id__in=')) setTimeout(budget.abort, 0);
      };

      await expect(run({ sourceId: seeded.sourceId })).rejects.toMatchObject({
        code: 'PAPERLESS_UNREACHABLE',
        statusCode: 502,
        details: { stage: 'prepare' },
      });
      expect(fake.requests.some((r) => r.url.includes('post_document'))).toBe(false);

      jest.restoreAllMocks();
      fake.hangOn = null;
      fake.onRequest = null;
      const next = await run({ sourceId: seeded.sourceId });
      expect(next.taskIds).toHaveLength(1);
    });

    it('does not apply the budget to uploads: an aborted budget after rendering still uploads', async () => {
      const seeded = seedReport(app);
      const budget = controlBudget();
      fake.onRequest = (url) => {
        if (url.includes('post_document')) budget.abort();
      };

      const result = await run({ sourceId: seeded.sourceId });

      expect(result.taskIds).toHaveLength(1);
      expect(fake.uploads).toHaveLength(1);
    });
  });

  describe('timeouts', () => {
    it('gives every request its own deadline: 45 s budget, 5 s metadata, 20 s upload', async () => {
      fake.existingTagIds.add(11);
      const seeded = seedReport(app);
      const budget = controlBudget();

      await run({ sourceId: seeded.sourceId, tags: [11] });

      expect(budget.calls).toContain(REPORT_PREPARE_BUDGET_MS);
      expect(budget.calls).toContain(REPORT_METADATA_TIMEOUT_MS);
      expect(budget.calls).toContain(REPORT_UPLOAD_TIMEOUT_MS);
    });

    it('stops a hanging upload through its signal and reports the failed part', async () => {
      const seeded = seedReport(app);
      const realTimeout = AbortSignal.timeout.bind(AbortSignal);
      const uploadCtrl = new AbortController();
      jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
        return ms === REPORT_UPLOAD_TIMEOUT_MS ? uploadCtrl.signal : realTimeout(ms);
      });
      fake.hangOn = 'post_document';
      fake.onRequest = (url) => {
        if (url.includes('post_document')) setTimeout(() => uploadCtrl.abort(), 0);
      };

      await expect(run({ sourceId: seeded.sourceId })).rejects.toMatchObject({
        code: 'PAPERLESS_UNREACHABLE',
        statusCode: 502,
        details: { uploadedTaskIds: [], failedPart: 1 },
      });
    });
  });

  describe('the one-at-a-time lock', () => {
    it('rejects a second call with ReportGenerationBusyError (429, retry 30 s) while one runs', async () => {
      const seeded = seedReport(app);
      fake.hangOn = '/api/tags/?';
      const first = run({ sourceId: seeded.sourceId });
      while (!fake.requests.some((r) => r.url.includes('/api/tags/?'))) {
        await new Promise((r) => setTimeout(r, 2));
      }

      const second = await run({ sourceId: seeded.sourceId }).catch((e: unknown) => e);

      expect(second).toBeInstanceOf(ReportGenerationBusyError);
      expect(second).toMatchObject({
        code: 'RATE_LIMIT_EXCEEDED',
        statusCode: 429,
        retryAfterSeconds: 30,
      });
      fake.release();
      await first;
    });

    it('checks Paperless configuration before the lock', async () => {
      const seeded = seedReport(app);
      fake.hangOn = '/api/tags/?';
      const first = run({ sourceId: seeded.sourceId });
      while (!fake.requests.some((r) => r.url.includes('/api/tags/?'))) {
        await new Promise((r) => setTimeout(r, 2));
      }

      const err = await fileReportInPaperless(
        app.db,
        { ...app.config, paperlessEnabled: false },
        { displayName: 'x' },
        { type: 'claim', language: 'en', title: 't', sourceId: seeded.sourceId },
        makeLogger(logs),
      ).catch((e: unknown) => e);

      expect(err).toMatchObject({ code: 'PAPERLESS_NOT_CONFIGURED', statusCode: 503 });
      fake.release();
      await first;
    });

    const paths: Array<[string, () => Promise<unknown>]> = [
      ['unknown source (404)', async () => run({ sourceId: 'src-missing' })],
      [
        'empty selection',
        async () => run({ sourceId: seedReport(app).sourceId, includedInvoiceIds: ['nope'] }),
      ],
      [
        'unknown Paperless tag id',
        async () => run({ sourceId: seedReport(app).sourceId, tags: [404] }),
      ],
      [
        'upload failure',
        async () => {
          fake.failUploadAt = 1;
          return run({ sourceId: seedReport(app).sourceId });
        },
      ],
      [
        'prepare budget',
        async () => {
          const budget = controlBudget();
          fake.hangOn = '/api/tags/?';
          fake.onRequest = (url) => {
            if (url.includes('/api/tags/?')) setTimeout(budget.abort, 0);
          };
          return run({ sourceId: seedReport(app).sourceId });
        },
      ],
      ['success', async () => run({ sourceId: seedReport(app).sourceId })],
    ];

    it.each(paths)('releases the lock after: %s', async (_name, scenario) => {
      await scenario().catch(() => undefined);
      fake.hangOn = null;
      fake.onRequest = null;
      fake.failUploadAt = null;
      jest.restoreAllMocks();

      const next = await run({ sourceId: seedReport(app).sourceId });

      expect(next.taskIds).toHaveLength(1);
    });
  });

  describe('logging and storage', () => {
    it('logs exactly one info line with counts and no title, name, address or text', async () => {
      const seeded = seedReport(app, {
        sourceName: 'Source sentinel SRC-ZZ',
        contactAddress: 'Address sentinel ADR-ZZ',
      });

      await run({
        sourceId: seeded.sourceId,
        title: 'Title sentinel TTL-ZZ',
        coverLetter: { body: 'Letter sentinel LTR-ZZ', subject: 'Subject sentinel SUB-ZZ' },
        usageTexts: { [seeded.invoiceIds[0]!]: 'Usage sentinel USE-ZZ' },
      });

      expect(logs).toHaveLength(1);
      expect(logs[0]!.level).toBe('info');
      const fields = logs[0]!.args[0] as Record<string, unknown>;
      expect(Object.keys(fields).sort()).toEqual(['durationMs', 'parts', 'skipped', 'totalBytes']);
      expect(fields.parts).toBe(1);
      expect(fields.skipped).toBe(0);
      expect(fields.totalBytes).toBeGreaterThan(1000);
      expect(typeof fields.durationMs).toBe('number');
      expect(JSON.stringify(logs)).not.toMatch(/sentinel|Synthetic User/);
    });

    it('writes no sentinel text to the console on any path, including a refusal', async () => {
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
        jest.spyOn(console, m).mockImplementation(() => undefined),
      );
      const seeded = seedReport(app, { sourceName: 'Source sentinel SRC-ZZ' });

      await run({ sourceId: seeded.sourceId, title: 'Title sentinel TTL-ZZ' });
      await run({ sourceId: 'src-missing', title: 'Title sentinel TTL-ZZ' }).catch(() => undefined);

      const written = JSON.stringify(spies.flatMap((s) => s.mock.calls));
      expect(written).not.toMatch(/sentinel/);
    });

    it('leaves the database untouched on success and on a failed upload', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(1) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101], status: 'paid' }, {}] });
      const before = dbSnapshot(app);

      await run({ sourceId: seeded.sourceId });
      expect(dbSnapshot(app)).toBe(before);

      fake.failUploadAt = 2; // the second upload overall (one per call)
      await run({ sourceId: seeded.sourceId }).catch(() => undefined);
      await run({ sourceId: seeded.sourceId }).catch(() => undefined);
      expect(dbSnapshot(app)).toBe(before);
    });

    it('maps a non-AppError thrown while preparing to itself (no masking as a budget error)', async () => {
      const seeded = seedReport(app);
      // A rejected fetch for the filter-tag lookup maps to a PAPERLESS_ERROR, not a budget error.
      fake.onRequest = (url) => {
        if (url.includes('/api/tags/?')) throw new TypeError('socket closed');
      };

      const err = await run({ sourceId: seeded.sourceId }).catch((e: unknown) => e);

      expect(err).toMatchObject({ code: 'PAPERLESS_ERROR' });
      expect((err as AppError).details).toBeUndefined();
    });
  });

  describe('request options', () => {
    it('honours excluded lines, hidden columns and ignores unknown or non-string cover letter fields', async () => {
      const seeded = seedReport(app, { invoices: [{}, {}] });

      const result = await run({
        sourceId: seeded.sourceId,
        excludedLineIds: ['no-such-line'],
        hiddenColumns: ['date'],
        coverLetter: {
          subject: 'Subject sentinel',
          unknownField: 'x',
          body: 42,
        } as never,
      });

      expect(result.taskIds).toHaveLength(1);
      expect(result.invoiceCount).toBe(2);
    });
  });

  describe('upload failures that are not Paperless errors', () => {
    it('reports an unreadable upload answer as 502 PAPERLESS_UNREACHABLE for that part', async () => {
      const seeded = seedReport(app);
      const inner = global.fetch;
      global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('post_document')) {
          return new Response('<html>not json</html>', { status: 200 });
        }
        return inner(input, init);
      }) as typeof fetch;

      await expect(run({ sourceId: seeded.sourceId })).rejects.toMatchObject({
        code: 'PAPERLESS_UNREACHABLE',
        statusCode: 502,
        details: { uploadedTaskIds: [], failedPart: 1 },
      });
    });
  });

  describe('warnings', () => {
    it('reports partOverLimit for a single document larger than the limit', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(1, 1_600_000) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });

      const result = await run({ sourceId: seeded.sourceId, maxFileSizeMb: 1 });

      expect(result.warnings).toEqual([
        {
          kind: 'oversizedAttachment',
          partIndex: null,
          documentId: 101,
          sizeBytes: expect.any(Number),
          limitBytes: 1_000_000,
        },
      ]);
      expect(result.warnings[0]!.sizeBytes).toBeGreaterThan(1_000_000);
      for (const w of result.warnings) {
        expect(['oversizedAttachment', 'reportExceedsLimit', 'partOverLimit']).toContain(w.kind);
        expect(Object.keys(w).sort()).toEqual([
          'documentId',
          'kind',
          'limitBytes',
          'partIndex',
          'sizeBytes',
        ]);
        expect(w.limitBytes).toBe(1_000_000);
      }
      expect(fake.uploads.length).toBe(result.parts.length);
    });
  });
});
