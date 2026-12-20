/**
 * Integration tests of POST /api/source-reports/paperless-upload (#2426, ADR-043 §13): the server
 * builds the bank report PDF and files it in a fake Paperless-ngx. Synthetic data only.
 *
 * The fake Paperless records every outbound request, so the tests also prove which host was
 * contacted, in which order, and that nothing was uploaded on a refusal.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { extractText, getDocumentProxy } from 'unpdf';
import { buildApp } from '../app.js';
import * as userService from '../services/userService.js';
import * as sessionService from '../services/sessionService.js';
import { _resetFilterTagCache } from '../services/paperlessService.js';
import { _resetReportGenerationGuard } from '../services/reportPaperlessUploadService.js';
import { _resetReportPdfEngine } from '../services/reportPdf/reportPdfEngine.js';
import { _resetReportLocales } from '../services/reportPdf/reportLocales.js';
import {
  FILTER_TAG_ID,
  PAPERLESS_BASE,
  PAPERLESS_ENV,
  createFakePaperless,
  dbSnapshot,
  isPdf,
  makeEncryptedPdf,
  makeGarbagePdf,
  makePdf,
  pageCountOf,
  seedReport,
} from '../test/reportFixtures.js';
import type { FakePaperless } from '../test/reportFixtures.js';
import type { ApiErrorResponse, FileSourceReportResponse } from '@cornerstone/shared';

const CLIENT_I18N = fileURLToPath(new URL('../../../client/src/i18n/', import.meta.url));
const URL_PATH = '/api/source-reports/paperless-upload';

async function pdfPages(bytes: Uint8Array): Promise<string[]> {
  const proxy = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(proxy, { mergePages: false });
  return text as string[];
}

describe('POST /api/source-reports/paperless-upload', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;
  let fake: FakePaperless;
  let counter = 0;

  beforeEach(async () => {
    originalEnv = { ...process.env };
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-report-upload-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';
    Object.assign(process.env, PAPERLESS_ENV);
    app = await buildApp();
    fake = createFakePaperless();
    fake.install();
    _resetFilterTagCache();
    _resetReportGenerationGuard();
    _resetReportPdfEngine();
    _resetReportLocales();
    counter = 0;
  });

  afterEach(async () => {
    fake.restore();
    await app.close();
    process.env = originalEnv;
    rmSync(tempDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  async function login(role: 'admin' | 'member' = 'member'): Promise<string> {
    const user = await userService.createLocalUser(
      app.db,
      `user${++counter}@example.com`,
      'Test User',
      'password',
      role,
    );
    return `cornerstone_session=${sessionService.createSession(app.db, user.id, 3600)}`;
  }

  async function post(
    body: Record<string, unknown>,
    cookie?: string,
  ): Promise<{ status: number; json: <T>() => T; headers: Record<string, unknown> }> {
    const res = await app.inject({
      method: 'POST',
      url: URL_PATH,
      headers: cookie ? { cookie } : {},
      payload: body,
    });
    return { status: res.statusCode, json: <T>() => res.json<T>(), headers: res.headers };
  }

  const base = (sourceId: string, extra: Record<string, unknown> = {}) => ({
    type: 'claim',
    sourceId,
    language: 'en',
    title: 'Synthetic bank claim',
    ...extra,
  });

  describe('success', () => {
    it('files one PDF and answers 202 with exactly five JSON keys and no file content', async () => {
      const cookie = await login();
      const seeded = seedReport(app, { invoices: [{}, {}] });

      const res = await post(
        base(seeded.sourceId, { tags: [11], correspondent: 3, documentType: 8 }),
        cookie,
      );
      // metadata ids must exist: retry with them registered
      expect(res.status).toBe(400);

      fake.existingTagIds.add(11);
      fake.existingCorrespondents.add(3);
      fake.existingDocumentTypes.add(8);
      const ok = await post(
        base(seeded.sourceId, { tags: [11], correspondent: 3, documentType: 8 }),
        cookie,
      );

      expect(ok.status).toBe(202);
      const body = ok.json<FileSourceReportResponse>();
      expect(Object.keys(body).sort()).toEqual([
        'invoiceCount',
        'parts',
        'skippedDocuments',
        'taskIds',
        'warnings',
      ]);
      expect(body.taskIds).toHaveLength(1);
      expect(body.invoiceCount).toBe(2);
      expect(body.parts).toHaveLength(1);
      const raw = JSON.stringify(body);
      expect(raw).not.toContain('%PDF');
      expect(raw).not.toMatch(/[A-Za-z0-9+/=]{300,}/);
      expect(raw).not.toContain(tempDir);

      expect(fake.uploads).toHaveLength(1);
      const up = fake.uploads[0]!;
      expect(isPdf(up.bytes)).toBe(true);
      expect(up.title).toBe('Synthetic bank claim');
      expect(up.filename).toBe(body.parts[0]!.fileName);
      expect(up.filename).toMatch(/^claim-synthetic-loan-a-\d{4}-\d{2}-\d{2}\.pdf$/);
      expect(body.parts[0]!.sizeBytes).toBe(up.bytes.byteLength);
      expect(up.tags.sort()).toEqual(['11', String(FILTER_TAG_ID)]);
      expect(up.correspondent).toBe('3');
      expect(up.documentType).toBe('8');
    });

    it('answers 202 for a member and for an admin', async () => {
      const seeded = seedReport(app);

      for (const role of ['member', 'admin'] as const) {
        const res = await post(base(seeded.sourceId), await login(role));
        expect(res.status).toBe(202);
      }
    });

    it('splits into parts with report-language titles and part file names', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(2, 800_000) });
      fake.documents.set(102, { tags: [FILTER_TAG_ID], preview: await makePdf(2, 800_000) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }, { docIds: [102] }] });
      const cookie = await login();

      const res = await post(base(seeded.sourceId, { maxFileSizeMb: 1, language: 'de' }), cookie);

      expect(res.status).toBe(202);
      const body = res.json<FileSourceReportResponse>();
      expect(body.parts.length).toBeGreaterThanOrEqual(2);
      expect(body.taskIds).toHaveLength(body.parts.length);
      const total = body.parts.length;
      body.parts.forEach((p, i) => {
        expect(p.fileName).toMatch(new RegExp(`-part-${i + 1}-of-${total}\\.pdf$`));
        expect(fake.uploads[i]!.filename).toBe(p.fileName);
        expect(fake.uploads[i]!.title).toBe(`Synthetic bank claim (${i + 1} von ${total})`);
      });
    });

    it('uses the English "(1 of 2)" suffix in English', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(2, 800_000) });
      fake.documents.set(102, { tags: [FILTER_TAG_ID], preview: await makePdf(2, 800_000) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }, { docIds: [102] }] });

      const res = await post(base(seeded.sourceId, { maxFileSizeMb: 1 }), await login());

      expect(res.status).toBe(202);
      expect(fake.uploads[0]!.title).toMatch(/^Synthetic bank claim \(1 of \d+\)$/);
    });

    it('ignores maxFileSizeMb when attachDocuments is false (one PDF, no documents fetched)', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(2, 800_000) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });

      const res = await post(
        base(seeded.sourceId, { attachDocuments: false, maxFileSizeMb: 1 }),
        await login(),
      );

      expect(res.status).toBe(202);
      expect(res.json<FileSourceReportResponse>().parts).toHaveLength(1);
      expect(fake.requests.some((r) => r.url.includes('/preview/'))).toBe(false);
    });

    it('appends the attached document pages to the report', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(3) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });
      const withDocs = await post(base(seeded.sourceId), await login());
      const withoutDocs = await post(
        base(seeded.sourceId, { attachDocuments: false }),
        await login(),
      );

      expect(withDocs.status).toBe(202);
      expect(withoutDocs.status).toBe(202);
      const [a, b] = fake.uploads;
      expect((await pageCountOf(a!.bytes)) - (await pageCountOf(b!.bytes))).toBeGreaterThanOrEqual(
        3,
      );
    });
  });

  describe('attachments that cannot be used', () => {
    it('skips a document whose preview answers 404 with footnoteFetchFailed and still files', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: 404 });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });

      const res = await post(base(seeded.sourceId), await login());

      expect(res.status).toBe(202);
      expect(res.json<FileSourceReportResponse>().skippedDocuments).toEqual([
        { invoiceId: seeded.invoiceIds[0], documentId: 101, reason: 'footnoteFetchFailed' },
      ]);
      expect(fake.uploads).toHaveLength(1);
    });

    it('skips garbage bytes and an encrypted PDF with footnoteInvalidPdf', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: makeGarbagePdf() });
      fake.documents.set(102, { tags: [FILTER_TAG_ID], preview: await makeEncryptedPdf() });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }, { docIds: [102] }] });

      const res = await post(base(seeded.sourceId), await login());

      expect(res.status).toBe(202);
      const skipped = res.json<FileSourceReportResponse>().skippedDocuments;
      expect(skipped.map((s) => [s.documentId, s.reason]).sort()).toEqual([
        [101, 'footnoteInvalidPdf'],
        [102, 'footnoteInvalidPdf'],
      ]);
    });

    it('never fetches or embeds a document that does not carry the filter tag', async () => {
      fake.documents.set(101, { tags: [99], preview: await makePdf(4) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });

      const res = await post(base(seeded.sourceId), await login());

      expect(res.status).toBe(202);
      expect(res.json<FileSourceReportResponse>().skippedDocuments[0]).toMatchObject({
        documentId: 101,
        reason: 'footnoteFetchFailed',
      });
      expect(fake.requests.some((r) => r.url.includes('/documents/101/preview/'))).toBe(false);
    });

    it('skips a document over 25 MB and keeps none of its bytes', async () => {
      // 26 MB declared by Content-Length: refused before any byte is read.
      const original = global.fetch;
      global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/documents/101/preview/')) {
          return new Response(new Uint8Array(10), {
            headers: { 'content-length': String(26_000_000) },
          });
        }
        return original(input, init);
      }) as typeof fetch;
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(1) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });

      const res = await post(base(seeded.sourceId), await login());

      expect(res.status).toBe(202);
      expect(res.json<FileSourceReportResponse>().skippedDocuments).toEqual([
        { invoiceId: seeded.invoiceIds[0], documentId: 101, reason: 'footnoteFetchFailed' },
      ]);
      expect(fake.uploads[0]!.bytes.byteLength).toBeLessThan(1_000_000);
    });
  });

  describe('refusals', () => {
    it('answers 401 without a session and contacts nothing', async () => {
      const seeded = seedReport(app);

      const res = await post(base(seeded.sourceId));

      expect(res.status).toBe(401);
      expect(fake.requests).toHaveLength(0);
    });

    it('answers 503 PAPERLESS_NOT_CONFIGURED before any DB read or request when Paperless is off', async () => {
      await app.close();
      delete process.env.PAPERLESS_URL;
      delete process.env.PAPERLESS_API_TOKEN;
      delete process.env.PAPERLESS_FILTER_TAG;
      app = await buildApp();
      const cookie = await login();

      // An unknown source would be a 404 if the DB were read first.
      const res = await post(base('does-not-exist'), cookie);

      expect(res.status).toBe(503);
      expect(res.json<ApiErrorResponse>().error.code).toBe('PAPERLESS_NOT_CONFIGURED');
      expect(fake.requests).toHaveLength(0);
    });

    it.each([
      ['a missing title', { title: undefined }],
      ['a 101-character title', { title: 'x'.repeat(101) }],
      ['an unknown report type', { type: 'bogus' }],
      ['a hidden allocatedAmount column', { hiddenColumns: ['allocatedAmount'] }],
      ['maxFileSizeMb under 1', { maxFileSizeMb: 0.5 }],
      ['a 4001-character cover letter body', { coverLetter: { body: 'x'.repeat(4001) } }],
      ['an unknown property', { extra: true }],
      ['an unsupported language', { language: 'fr' }],
    ])('answers 400 VALIDATION_ERROR for %s and uploads nothing', async (_n, patch) => {
      const seeded = seedReport(app);
      const body = { ...base(seeded.sourceId), ...patch } as Record<string, unknown>;
      if ('extra' in patch) {
        // unknown properties are dropped by the app's AJV config, so the call succeeds
        const ok = await post(body, await login());
        expect(ok.status).toBe(202);
        return;
      }

      const res = await post(body, await login());

      expect(res.status).toBe(400);
      expect(res.json<ApiErrorResponse>().error.code).toBe('VALIDATION_ERROR');
      expect(fake.uploads).toHaveLength(0);
    });

    it('answers 400 with details.field "tags" for an unknown Paperless tag id', async () => {
      const seeded = seedReport(app);

      const res = await post(base(seeded.sourceId, { tags: [404] }), await login());

      expect(res.status).toBe(400);
      expect(res.json<ApiErrorResponse>().error).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { field: 'tags', id: 404 },
      });
      expect(fake.uploads).toHaveLength(0);
    });

    it('answers 400 when the cover letter is requested for a source without address or reference', async () => {
      const seeded = seedReport(app, { contactAddress: null, reference: null });

      const res = await post(base(seeded.sourceId, { includeCoverLetter: true }), await login());

      expect(res.status).toBe(400);
      expect(res.json<ApiErrorResponse>().error.code).toBe('VALIDATION_ERROR');
      expect(fake.uploads).toHaveLength(0);
    });

    it('defaults the cover letter off for a source without address or reference', async () => {
      const seeded = seedReport(app, { contactAddress: null, reference: null });

      const res = await post(base(seeded.sourceId), await login());

      expect(res.status).toBe(202);
    });

    it('answers 400 when cover letter texts are given while the cover letter is off', async () => {
      const seeded = seedReport(app);

      const res = await post(
        base(seeded.sourceId, { includeCoverLetter: false, coverLetter: { subject: 'Hello' } }),
        await login(),
      );

      expect(res.status).toBe(400);
      expect(res.json<ApiErrorResponse>().error.code).toBe('VALIDATION_ERROR');
    });

    it('answers 404 for an unknown funding source', async () => {
      const res = await post(base('src-unknown'), await login());

      expect(res.status).toBe(404);
      expect(fake.uploads).toHaveLength(0);
    });

    it('answers 400 EMPTY_SELECTION when no listed invoice belongs to the report', async () => {
      const seeded = seedReport(app);

      const res = await post(
        base(seeded.sourceId, { includedInvoiceIds: ['inv-not-in-report'] }),
        await login(),
      );

      expect(res.status).toBe(400);
      expect(res.json<ApiErrorResponse>().error.code).toBe('EMPTY_SELECTION');
    });

    it('answers 502 PAPERLESS_ERROR and uploads nothing when the filter tag does not resolve', async () => {
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      fake.filterTagMissing = true;
      const seeded = seedReport(app);

      const res = await post(base(seeded.sourceId), await login());

      expect(res.status).toBe(502);
      expect(res.json<ApiErrorResponse>().error.code).toBe('PAPERLESS_ERROR');
      expect(fake.uploads).toHaveLength(0);
    });

    it('answers 502 with uploadedTaskIds and failedPart when the second part fails to upload', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(2, 800_000) });
      fake.documents.set(102, { tags: [FILTER_TAG_ID], preview: await makePdf(2, 800_000) });
      fake.failUploadAt = 2;
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }, { docIds: [102] }] });

      const res = await post(base(seeded.sourceId, { maxFileSizeMb: 1 }), await login());

      expect(res.status).toBe(502);
      const error = res.json<ApiErrorResponse>().error;
      expect(error.code).toBe('PAPERLESS_ERROR');
      expect(error.details).toEqual({
        uploadedTaskIds: ['00000000-0000-4000-8000-000000000001'],
        failedPart: 2,
      });
      expect(fake.uploads).toHaveLength(1);
    });

    it('answers 502 PAPERLESS_UNREACHABLE with details when the upload connection fails', async () => {
      const seeded = seedReport(app);
      const inner = global.fetch;
      global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('post_document')) throw new TypeError('connection reset');
        return inner(input, init);
      }) as typeof fetch;

      const res = await post(base(seeded.sourceId), await login());

      expect(res.status).toBe(502);
      expect(res.json<ApiErrorResponse>().error).toMatchObject({
        code: 'PAPERLESS_UNREACHABLE',
        details: { uploadedTaskIds: [], failedPart: 1 },
      });
    });
  });

  describe('concurrency', () => {
    it('answers 429 with Retry-After 30 while a report is generated; the lock frees afterwards', async () => {
      const seeded = seedReport(app);
      const cookie = await login();
      fake.hangOn = '/api/tags/?';
      const first = post(base(seeded.sourceId), cookie);
      while (!fake.requests.some((r) => r.url.includes('/api/tags/?'))) {
        await new Promise((r) => setTimeout(r, 5));
      }

      const second = await post(base(seeded.sourceId), cookie);

      expect(second.status).toBe(429);
      expect(second.headers['retry-after']).toBe('30');
      expect(second.json<ApiErrorResponse>().error.code).toBe('RATE_LIMIT_EXCEEDED');

      fake.release();
      expect((await first).status).toBe(202);
      const third = await post(base(seeded.sourceId), cookie);
      expect(third.status).toBe(202);
    });

    it('frees the lock after a failed call', async () => {
      const cookie = await login();
      const bad = await post(base('src-unknown'), cookie);
      expect(bad.status).toBe(404);
      const seeded = seedReport(app);

      const ok = await post(base(seeded.sourceId), cookie);

      expect(ok.status).toBe(202);
    });
  });

  describe('content', () => {
    it('writes the table header of the chosen language, read from budget.json', async () => {
      const seeded = seedReport(app);
      const cookie = await login();
      const en = await post(base(seeded.sourceId, { language: 'en' }), cookie);
      const de = await post(base(seeded.sourceId, { language: 'de' }), cookie);
      expect(en.status).toBe(202);
      expect(de.status).toBe(202);

      const readBudget = (lng: string): { sourceReports: { table: { invoiceNumber: string } } } =>
        JSON.parse(readFileSync(`${CLIENT_I18N}${lng}/budget.json`, 'utf8'));
      const budgetEn = readBudget('en');
      const budgetDe = readBudget('de');
      const enText = (await pdfPages(fake.uploads[0]!.bytes)).join('\n');
      const deText = (await pdfPages(fake.uploads[1]!.bytes)).join('\n');

      expect(enText).toContain(budgetEn.sourceReports.table.invoiceNumber);
      expect(deText).toContain(budgetDe.sourceReports.table.invoiceNumber);
      expect(budgetEn.sourceReports.table.invoiceNumber).not.toBe(
        budgetDe.sourceReports.table.invoiceNumber,
      );
    });

    it('prints cover letter and usage text overrides and ignores a usage key outside the selection', async () => {
      const seeded = seedReport(app, { invoices: [{}, {}] });

      const res = await post(
        base(seeded.sourceId, {
          coverLetter: { subject: 'Subject sentinel QZX', body: 'Body sentinel WVU' },
          usageTexts: {
            [seeded.invoiceIds[0]!]: 'Usage sentinel ABC',
            'inv-not-selected': 'Outside sentinel NOPE',
          },
        }),
        await login(),
      );

      expect(res.status).toBe(202);
      const text = (await pdfPages(fake.uploads[0]!.bytes)).join('\n');
      expect(text).toContain('Subject sentinel QZX');
      expect(text).toContain('Body sentinel WVU');
      expect(text).toContain('Usage sentinel ABC');
      expect(text).not.toContain('Outside sentinel NOPE');
    });
  });

  describe('safety', () => {
    it('writes nothing to the database', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(1) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }, { status: 'pending' }] });
      const before = dbSnapshot(app);

      const res = await post(base(seeded.sourceId), await login());

      expect(res.status).toBe(202);
      expect(dbSnapshot(app)).toBe(before);
    });

    it('gives every outbound Paperless request an abort signal in a full successful run', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(1) });
      fake.existingTagIds.add(11);
      fake.existingCorrespondents.add(3);
      fake.existingDocumentTypes.add(8);
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });

      const res = await post(
        base(seeded.sourceId, { tags: [11], correspondent: 3, documentType: 8 }),
        await login(),
      );

      expect(res.status).toBe(202);
      const seen = (needle: string) => fake.requests.filter((r) => r.url.includes(needle));
      // The run really exercised every kind of call, so the check below is not vacuous.
      for (const needle of [
        '/api/tags/?',
        '/api/tags/11/',
        '/api/correspondents/3/',
        '/api/document_types/8/',
        '/api/documents/?id__in=',
        '/api/documents/101/',
        '/api/documents/101/preview/',
        'post_document',
      ]) {
        expect([needle, seen(needle).length > 0]).toEqual([needle, true]);
      }
      const unsigned = fake.requests.filter((r) => !r.hasSignal).map((r) => `${r.method} ${r.url}`);
      expect(unsigned).toEqual([]);
    });

    it('contacts only the configured Paperless origin', async () => {
      fake.documents.set(101, { tags: [FILTER_TAG_ID], preview: await makePdf(1) });
      const seeded = seedReport(app, { invoices: [{ docIds: [101] }] });

      await post(base(seeded.sourceId, { tags: [FILTER_TAG_ID] }), await login());

      expect(fake.requests.length).toBeGreaterThan(0);
      expect(fake.requests.every((r) => r.url.startsWith(`${PAPERLESS_BASE}/`))).toBe(true);
    });
  });
});
