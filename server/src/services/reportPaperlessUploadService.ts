/**
 * Server-side bank report (#2426, ADR-043 §13): builds the same report PDF as the Bank report
 * wizard (shared builders, injected Node engine) and files it in Paperless-ngx.
 *
 * Synchronous and bounded. Every part is rendered before the first upload, so any failure up to
 * then stores nothing. The call never marks invoices as submitted and writes nothing to the
 * database. Only the configured Paperless-ngx instance is contacted; attachment PDFs are untrusted
 * input (a malformed or encrypted one is skipped, never fatal).
 */
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { FastifyBaseLogger } from 'fastify';
import type * as schemaTypes from '../db/schema.js';
import type {
  FileSourceReportRequest,
  FileSourceReportResponse,
  FileSourceReportWarning,
  SourceReportResponse,
} from '@cornerstone/shared';
import {
  BYTES_PER_MB,
  acquireAttachments,
  applyLineExclusions,
  applyOverrides,
  buildReportContent,
  createReportFormatters,
  overrideKey,
  padPartNumber,
  partFileName,
  renderReportParts,
  renderReportPdf,
  reportBaseName,
} from '@cornerstone/shared/reportPdf';
import type {
  ReportColumnKey,
  ReportContent,
  ReportContentOverrides,
  RenderedReportPart,
  ReportPartWarning,
  SkippedDocument,
} from '@cornerstone/shared/reportPdf';
import {
  AppError,
  EmptySelectionError,
  PayloadTooLargeError,
  ValidationError,
} from '../errors/AppError.js';
import type { AppConfig } from '../plugins/config.js';
import { getHouseholdSettings } from './appSettingsService.js';
import * as paperlessService from './paperlessService.js';
import { getSourceReport } from './sourceReportService.js';
import { getReportPdfEngine } from './reportPdf/reportPdfEngine.js';
import { getReportT } from './reportPdf/reportLocales.js';
import {
  REPORT_DOCUMENT_TIMEOUT_MS,
  REPORT_MAX_DOCUMENT_BYTES,
  createPaperlessDocumentFetcher,
} from './reportPdf/paperlessDocumentFetcher.js';

type DbType = BetterSQLite3Database<typeof schemaTypes>;

export { REPORT_DOCUMENT_TIMEOUT_MS, REPORT_MAX_DOCUMENT_BYTES };
/** Attached documents in total; over it the call answers 413 and stores nothing. */
export const REPORT_MAX_ATTACHMENT_BYTES = 75_000_000;
export const REPORT_METADATA_TIMEOUT_MS = 5_000;
export const REPORT_UPLOAD_TIMEOUT_MS = 20_000;
/** From the start of generation to the last rendered part. */
export const REPORT_PREPARE_BUDGET_MS = 45_000;
export const REPORT_BUSY_RETRY_AFTER_S = 30;

/** Another bank report is being generated. The route adds the `Retry-After` header. */
export class ReportGenerationBusyError extends AppError {
  readonly retryAfterSeconds = REPORT_BUSY_RETRY_AFTER_S;
  constructor() {
    super(
      'RATE_LIMIT_EXCEEDED',
      429,
      `A bank report is being generated. Try again in ${REPORT_BUSY_RETRY_AFTER_S} seconds.`,
    );
    this.name = 'ReportGenerationBusyError';
  }
}

let busy = false;

/** Test hook: clear the one-at-a-time guard. */
export function _resetReportGenerationGuard(): void {
  busy = false;
}

function prepareTimedOut(): AppError {
  return new AppError(
    'PAPERLESS_UNREACHABLE',
    502,
    'Paperless-ngx did not answer in time to prepare the report',
    { stage: 'prepare' },
  );
}

function toOverrideMap(body: FileSourceReportRequest): ReportContentOverrides {
  const overrides: ReportContentOverrides = {};
  for (const [field, value] of Object.entries(body.coverLetter ?? {})) {
    if (typeof value === 'string' && field in overrideKey.coverLetter) {
      overrides[overrideKey.coverLetter[field as keyof typeof overrideKey.coverLetter]] = value;
    }
  }
  for (const [invoiceId, text] of Object.entries(body.usageTexts ?? {})) {
    overrides[overrideKey.row(invoiceId).usageText] = text;
  }
  return overrides;
}

function mapWarning(warning: ReportPartWarning): FileSourceReportWarning {
  switch (warning.kind) {
    case 'oversizedAttachment':
      return {
        kind: warning.kind,
        partIndex: null,
        documentId: warning.documentId,
        sizeBytes: warning.size,
        limitBytes: warning.limitBytes,
      };
    case 'reportExceedsLimit':
      return {
        kind: warning.kind,
        partIndex: null,
        documentId: null,
        sizeBytes: warning.size,
        limitBytes: warning.limitBytes,
      };
    case 'partOverLimit':
      return {
        kind: warning.kind,
        partIndex: warning.partIndex,
        documentId: null,
        sizeBytes: warning.size,
        limitBytes: warning.limitBytes,
      };
  }
}

function mapSkipped(skipped: SkippedDocument[]): FileSourceReportResponse['skippedDocuments'] {
  return skipped.map((s) => ({
    invoiceId: s.invoiceId,
    documentId: Number(s.documentId),
    reason: s.reason,
  }));
}

interface PreparedPart {
  fileName: string;
  title: string;
  bytes: Uint8Array;
}

/**
 * Create the bank report and file it in Paperless-ngx.
 * @throws AppError for every refusal; see the API contract (check order) for codes
 */
export async function fileReportInPaperless(
  db: DbType,
  config: AppConfig,
  user: { displayName: string },
  body: FileSourceReportRequest,
  log: FastifyBaseLogger,
): Promise<FileSourceReportResponse> {
  // 3. Paperless configured: before any DB read.
  if (!config.paperlessEnabled) {
    throw new AppError(
      'PAPERLESS_NOT_CONFIGURED',
      503,
      'Paperless-ngx integration is not configured',
    );
  }
  const baseUrl = config.paperlessUrl!;
  const token = config.paperlessApiToken!;

  // 4. One generation at a time. The prepare budget starts here.
  if (busy) throw new ReportGenerationBusyError();
  busy = true;
  const startedAt = Date.now();
  const prepareBudget = AbortSignal.timeout(REPORT_PREPARE_BUDGET_MS);
  const stop = new AbortController();
  const preparing = AbortSignal.any([prepareBudget, stop.signal]);

  try {
    const prepared = await prepareParts(
      db,
      config,
      user,
      body,
      { baseUrl, token },
      {
        prepareBudget,
        stop,
        preparing,
      },
    );

    // 9. Upload in part order. The prepare budget does not apply to uploads.
    const taskIds: string[] = [];
    for (let i = 0; i < prepared.parts.length; i++) {
      const part = prepared.parts[i]!;
      try {
        const { taskId } = await paperlessService.uploadDocument(baseUrl, token, {
          buffer: Buffer.from(part.bytes),
          filename: part.fileName,
          title: part.title,
          filterTagName: config.paperlessFilterTag,
          tagIds: body.tags,
          correspondentId: body.correspondent,
          documentTypeId: body.documentType,
          signal: AbortSignal.timeout(REPORT_UPLOAD_TIMEOUT_MS),
        });
        taskIds.push(taskId);
      } catch (err) {
        if (err instanceof AppError) {
          throw new AppError(err.code, err.statusCode, err.message, {
            uploadedTaskIds: taskIds,
            failedPart: i + 1,
          });
        }
        throw new AppError(
          'PAPERLESS_UNREACHABLE',
          502,
          'Cannot connect to Paperless-ngx: upload failed',
          { uploadedTaskIds: taskIds, failedPart: i + 1 },
        );
      }
    }

    const totalBytes = prepared.parts.reduce((sum, p) => sum + p.bytes.byteLength, 0);
    log.info(
      {
        parts: prepared.parts.length,
        totalBytes,
        skipped: prepared.skippedDocuments.length,
        durationMs: Date.now() - startedAt,
      },
      'bank report filed in Paperless',
    );

    return {
      taskIds,
      parts: prepared.parts.map((p) => ({ fileName: p.fileName, sizeBytes: p.bytes.byteLength })),
      invoiceCount: prepared.invoiceCount,
      skippedDocuments: mapSkipped(prepared.skippedDocuments),
      warnings: prepared.warnings,
    };
  } finally {
    busy = false;
  }
}

interface Prepared {
  parts: PreparedPart[];
  invoiceCount: number;
  skippedDocuments: SkippedDocument[];
  warnings: FileSourceReportWarning[];
}

/** Steps 5-8: everything up to the last rendered part. Stores nothing. */
async function prepareParts(
  db: DbType,
  config: AppConfig,
  user: { displayName: string },
  body: FileSourceReportRequest,
  paperless: { baseUrl: string; token: string },
  budget: { prepareBudget: AbortSignal; stop: AbortController; preparing: AbortSignal },
): Promise<Prepared> {
  const { prepareBudget, stop, preparing } = budget;
  const { baseUrl, token } = paperless;
  let attachmentBytes = 0;
  let overTotal = false;

  try {
    // 5. The funding source report.
    const report: SourceReportResponse = await getSourceReport(
      db,
      body.type,
      body.sourceId,
      {
        paperlessEnabled: config.paperlessEnabled,
        paperlessUrl: config.paperlessUrl,
        paperlessApiToken: config.paperlessApiToken,
        paperlessFilterTag: config.paperlessFilterTag,
      },
      { signal: preparing },
    );
    if (prepareBudget.aborted) throw prepareTimedOut();
    const effective = applyLineExclusions(report, new Set(body.excludedLineIds ?? []));

    // 6. Selection and cover-letter rules.
    const reportIds = effective.invoices.map((inv) => inv.invoiceId);
    const requested = body.includedInvoiceIds ? new Set(body.includedInvoiceIds) : null;
    const included = new Set(reportIds.filter((id) => requested === null || requested.has(id)));
    if (included.size === 0) throw new EmptySelectionError('Select at least one invoice.');

    const hasLetterData = !!(report.source.contactAddress || report.source.reference);
    const includeCoverLetter = body.includeCoverLetter ?? hasLetterData;
    if (includeCoverLetter && !hasLetterData) {
      throw new ValidationError(
        'A cover letter needs a contact address or a reference on the funding source',
      );
    }
    if (body.coverLetter && !includeCoverLetter) {
      throw new ValidationError('Cover letter texts were given while the cover letter is off');
    }

    // 7. Paperless ids and the filter tag, before anything is generated.
    await paperlessService.assertPaperlessMetadataIds(
      baseUrl,
      token,
      {
        tagIds: body.tags,
        correspondentId: body.correspondent,
        documentTypeId: body.documentType,
      },
      { signal: preparing, timeoutMs: REPORT_METADATA_TIMEOUT_MS },
    );
    await paperlessService.requireFilterTagId(baseUrl, token, config.paperlessFilterTag, {
      signal: AbortSignal.any([preparing, AbortSignal.timeout(REPORT_METADATA_TIMEOUT_MS)]),
    });

    // 8. Build the content and render every part.
    const today = new Date().toISOString().split('T')[0] ?? '';
    const engine = getReportPdfEngine();
    const baseContent = buildReportContent(
      effective,
      included,
      body.type,
      getReportT(body.language),
      createReportFormatters(body.language, config.currency),
      {
        includeCoverLetter,
        household: getHouseholdSettings(db),
        user: { displayName: user.displayName },
        includePartTexts: true,
        today,
      },
    );
    const content: ReportContent = applyOverrides(baseContent, toOverrideMap(body));
    const attachDocuments = body.attachDocuments ?? true;
    const hiddenColumns = new Set<ReportColumnKey>(body.hiddenColumns ?? []);
    const limitBytes =
      attachDocuments && body.maxFileSizeMb !== undefined
        ? Math.round(body.maxFileSizeMb * BYTES_PER_MB)
        : null;

    const rawFetch = createPaperlessDocumentFetcher(
      { baseUrl, token, filterTag: config.paperlessFilterTag },
      { abortSignal: preparing },
    );
    const fetchDocument: typeof rawFetch = async (documentId, signal) => {
      const bytes = await rawFetch(documentId, signal);
      if (bytes) {
        attachmentBytes += bytes.byteLength;
        if (attachmentBytes > REPORT_MAX_ATTACHMENT_BYTES) {
          overTotal = true;
          stop.abort();
          throw new DOMException('Aborted', 'AbortError');
        }
      }
      return bytes;
    };

    const base = reportBaseName(body.type, report.source.name, today);
    let rendered: RenderedReportPart[];
    let skippedDocuments: SkippedDocument[];
    let warnings: FileSourceReportWarning[] = [];

    if (limitBytes === null) {
      const single = await renderReportPdf({
        report: effective,
        includedInvoiceIds: included,
        content,
        options: { attachDocuments, hiddenColumns },
        engine,
        fetchDocument,
      });
      rendered = [
        {
          index: 0,
          bytes: single.bytes,
          size: single.bytes.byteLength,
          attachmentKeys: [],
          invoiceIds: [],
          overLimit: false,
        },
      ];
      skippedDocuments = single.skippedDocuments;
    } else {
      const acquired = await acquireAttachments(effective, included, new Map(), {
        engine,
        fetchDocument,
      });
      if (prepareBudget.aborted) throw prepareTimedOut();
      const multi = await renderReportParts({
        report: effective,
        includedInvoiceIds: included,
        content,
        hiddenColumns,
        acquired,
        limitBytes,
        engine,
        signal: preparing,
      });
      rendered = multi.parts;
      skippedDocuments = multi.skippedDocuments;
      warnings = multi.warnings.map(mapWarning);
    }

    if (prepareBudget.aborted) throw prepareTimedOut();

    const total = rendered.length;
    const parts: PreparedPart[] = rendered.map((part, i) => ({
      bytes: part.bytes,
      fileName: total === 1 ? `${base}.pdf` : partFileName(base, i + 1, total),
      title:
        total === 1
          ? body.title
          : (content.partTexts?.paperlessTitle(body.title, padPartNumber(i + 1, total), total) ??
            body.title),
    }));

    return { parts, invoiceCount: included.size, skippedDocuments, warnings };
  } catch (err) {
    if (overTotal) {
      throw new PayloadTooLargeError(
        'Attached documents exceed 75 MB; leave out documents or invoices',
      );
    }
    if (prepareBudget.aborted) throw prepareTimedOut();
    throw err;
  }
}
