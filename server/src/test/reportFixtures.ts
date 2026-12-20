/**
 * Fixtures for the server-built bank report tests (#2426, test-only, synthetic data):
 * real PDFs built with pdf-lib, a malformed and an encrypted PDF, a seeded funding source with
 * invoices and linked documents, and an in-process fake Paperless-ngx behind `global.fetch` that
 * records every outbound request.
 */
import { randomUUID } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import type { FastifyInstance } from 'fastify';
import type { SourceReportInvoice, SourceReportResponse } from '@cornerstone/shared';
import * as schema from '../db/schema.js';

export const PAPERLESS_BASE = 'http://paperless.test:8000';
export const PAPERLESS_TOKEN = 'tok-synthetic-paperless';
export const FILTER_TAG = 'house';
export const FILTER_TAG_ID = 5;

/** Environment that turns Paperless on for `buildApp()`. */
export const PAPERLESS_ENV = {
  PAPERLESS_URL: PAPERLESS_BASE,
  PAPERLESS_API_TOKEN: PAPERLESS_TOKEN,
  PAPERLESS_FILTER_TAG: FILTER_TAG,
} as const;

/** Deterministic, hard-to-deflate padding so a PDF reaches a target size. */
let noiseState = 12345;
function noise(n: number): string {
  let x = noiseState;
  let out = '';
  for (let i = 0; i < n; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out += String.fromCharCode(33 + ((x >>> 8) % 90));
  }
  noiseState = x;
  return out;
}

/** A readable PDF; page i is `200 + i` points wide so its origin can be identified. */
export async function makePdf(pages: number, padChars = 0): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([200 + i, 300]);
    page.drawText(`Synthetic scan page ${i + 1}`, { x: 10, y: 150, size: 8 });
  }
  if (padChars > 0) {
    const chunk = 900;
    const page = doc.getPage(0);
    for (let n = 0; n < padChars; n += chunk) {
      page.drawText(noise(Math.min(chunk, padChars - n)), { x: 0, y: 0, size: 1 });
    }
  }
  return doc.save({ useObjectStreams: false });
}

export function makeGarbagePdf(): Uint8Array {
  return new TextEncoder().encode('this is definitely not a pdf');
}

/** A PDF whose trailer carries /Encrypt, which pdf-lib refuses to load. */
export async function makeEncryptedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 300]);
  const ref = doc.context.register(doc.context.obj({ Filter: 'Standard' }));
  doc.context.trailerInfo.Encrypt = ref;
  return doc.save({ useObjectStreams: false });
}

export async function pageCountOf(bytes: Uint8Array): Promise<number> {
  return (await PDFDocument.load(bytes)).getPageCount();
}

export async function pageWidthsOf(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => Math.round(p.getWidth()));
}

export function isPdf(bytes: Uint8Array): boolean {
  return Buffer.from(bytes.subarray(0, 5)).toString('latin1') === '%PDF-';
}

// ─── Database seed ──────────────────────────────────────────────────────────────

export interface SeededReport {
  sourceId: string;
  sourceName: string;
  invoiceIds: string[];
}

export interface SeedOptions {
  /** Invoices to create; each lists the Paperless document ids linked to it. */
  invoices?: Array<{ docIds?: number[]; status?: 'paid' | 'pending'; amount?: number }>;
  contactAddress?: string | null;
  reference?: string | null;
  sourceName?: string;
}

/** A funding source with invoices, each with one budget line and its linked documents. */
export function seedReport(app: FastifyInstance, opts: SeedOptions = {}): SeededReport {
  const db = app.db;
  const now = new Date().toISOString();
  const sourceId = `src-${randomUUID()}`;
  const sourceName = opts.sourceName ?? 'Synthetic Loan A';
  db.insert(schema.budgetSources)
    .values({
      id: sourceId,
      name: sourceName,
      sourceType: 'bank_loan',
      totalAmount: 100000,
      reference: opts.reference === undefined ? 'LN-0001' : opts.reference,
      contactAddress:
        opts.contactAddress === undefined
          ? 'Synthetic Bank\n1 Example Street'
          : opts.contactAddress,
      status: 'active',
      isDiscretionary: false,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const vendorId = `vendor-${randomUUID()}`;
  db.insert(schema.vendors)
    .values({ id: vendorId, name: 'Synthetic Builder GmbH', createdAt: now, updatedAt: now })
    .run();

  const invoiceIds: string[] = [];
  const invoices = opts.invoices ?? [{ docIds: [] }];
  invoices.forEach((inv, i) => {
    const wiId = `wi-${randomUUID()}`;
    const budgetId = `wib-${randomUUID()}`;
    db.insert(schema.workItems)
      .values({
        id: wiId,
        title: `Synthetic task ${i + 1}`,
        status: 'not_started',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    db.insert(schema.workItemBudgets)
      .values({
        id: budgetId,
        workItemId: wiId,
        budgetSourceId: sourceId,
        plannedAmount: 0,
        confidence: 'own_estimate',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    const invoiceId = `inv-${String(i + 1).padStart(2, '0')}-${randomUUID()}`;
    const amount = inv.amount ?? 1000 + i;
    db.insert(schema.invoices)
      .values({
        id: invoiceId,
        vendorId,
        amount,
        date: `2026-01-${String(10 + (i % 18)).padStart(2, '0')}`,
        status: inv.status ?? 'paid',
        invoiceNumber: `SYN-${i + 1}`,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    db.insert(schema.invoiceBudgetLines)
      .values({
        id: randomUUID(),
        invoiceId,
        workItemBudgetId: budgetId,
        itemizedAmount: amount,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    for (const docId of inv.docIds ?? []) {
      db.insert(schema.documentLinks)
        .values({
          id: randomUUID(),
          entityType: 'invoice',
          entityId: invoiceId,
          paperlessDocumentId: docId,
          attachmentType: null,
          createdAt: now,
        })
        .run();
    }
    invoiceIds.push(invoiceId);
  });
  return { sourceId, sourceName, invoiceIds };
}

/** Every row of every table a report call must leave alone (invoices incl. claim state, history). */
export function dbSnapshot(app: FastifyInstance): string {
  const db = app.db;
  return JSON.stringify({
    invoices: db.select().from(schema.invoices).all(),
    invoiceBudgetLines: db.select().from(schema.invoiceBudgetLines).all(),
    invoiceDeposits: db.select().from(schema.invoiceDeposits).all(),
    documentLinks: db.select().from(schema.documentLinks).all(),
    budgetSources: db.select().from(schema.budgetSources).all(),
    diaryEntries: db.select().from(schema.diaryEntries).all(),
    appSettings: db.select().from(schema.appSettings).all(),
  });
}

// ─── Fake Paperless-ngx ─────────────────────────────────────────────────────────

export interface FakeDocument {
  tags: number[];
  /** Preview bytes; a number is an HTTP status to answer instead. */
  preview: Uint8Array | number;
}

export interface UploadRecord {
  title: string;
  filename: string;
  tags: string[];
  correspondent: string | null;
  documentType: string | null;
  bytes: Uint8Array;
}

export interface FakePaperless {
  readonly requests: Array<{ method: string; url: string; hasSignal: boolean }>;
  readonly uploads: UploadRecord[];
  documents: Map<number, FakeDocument>;
  existingTagIds: Set<number>;
  existingCorrespondents: Set<number>;
  existingDocumentTypes: Set<number>;
  /** 1-based upload number that answers 500. */
  failUploadAt: number | null;
  /** The tag list answers no match (the filter tag does not resolve). */
  filterTagMissing: boolean;
  /** Hang (until the request signal aborts) on a URL containing this text. */
  hangOn: string | null;
  /** Let every request that is hanging on `hangOn` continue normally. */
  release(): void;
  /** Called on each request, before it is answered (e.g. to abort a budget). */
  onRequest: ((url: string) => void) | null;
  install(): void;
  restore(): void;
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function createFakePaperless(): FakePaperless {
  let original: typeof fetch | undefined;
  let uploadCount = 0;
  const releasers = new Set<() => void>();
  const fake: FakePaperless = {
    requests: [],
    uploads: [],
    documents: new Map(),
    existingTagIds: new Set([FILTER_TAG_ID]),
    existingCorrespondents: new Set(),
    existingDocumentTypes: new Set(),
    failUploadAt: null,
    filterTagMissing: false,
    hangOn: null,
    onRequest: null,
    release() {
      fake.hangOn = null;
      for (const r of [...releasers]) r();
      releasers.clear();
    },
    install() {
      original = global.fetch;
      uploadCount = 0;
      global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        fake.requests.push({ method, url, hasSignal: !!init?.signal });
        if (!url.startsWith(PAPERLESS_BASE)) {
          throw new Error(`unexpected outbound request to ${url}`);
        }
        fake.onRequest?.(url);
        if (fake.hangOn && url.includes(fake.hangOn)) {
          await new Promise<void>((resolve, rej) => {
            releasers.add(resolve);
            init?.signal?.addEventListener('abort', () =>
              rej(init.signal?.reason ?? new DOMException('Aborted', 'AbortError')),
            );
            if (init?.signal?.aborted) rej(init.signal.reason);
          });
        }
        const path = url.slice(PAPERLESS_BASE.length);
        if (path.startsWith('/api/tags/?')) {
          return jsonRes({
            count: 1,
            results: fake.filterTagMissing
              ? []
              : [{ id: FILTER_TAG_ID, name: FILTER_TAG, color: '#112233', document_count: 1 }],
          });
        }
        let m = path.match(/^\/api\/tags\/(\d+)\/$/);
        if (m) return fake.existingTagIds.has(Number(m[1])) ? jsonRes({ id: 1 }) : jsonRes({}, 404);
        m = path.match(/^\/api\/correspondents\/(\d+)\/$/);
        if (m) {
          return fake.existingCorrespondents.has(Number(m[1]))
            ? jsonRes({ id: 1 })
            : jsonRes({}, 404);
        }
        m = path.match(/^\/api\/document_types\/(\d+)\/$/);
        if (m) {
          return fake.existingDocumentTypes.has(Number(m[1]))
            ? jsonRes({ id: 1 })
            : jsonRes({}, 404);
        }
        if (path.startsWith('/api/documents/?')) {
          const ids = (new URL(url).searchParams.get('id__in') ?? '')
            .split(',')
            .map(Number)
            .filter((id) => fake.documents.has(id));
          return jsonRes({
            count: ids.length,
            results: ids.map((id) => ({
              id,
              title: `Synthetic scan ${id}`,
              content: null,
              tags: fake.documents.get(id)!.tags,
              created: '2026-01-15',
              added: '2026-01-16T08:30:00Z',
              modified: '2026-01-16T08:30:00Z',
              correspondent: 3,
              document_type: 8,
              archive_serial_number: id,
              original_file_name: `scan-${id}.pdf`,
              page_count: 1,
            })),
          });
        }
        m = path.match(/^\/api\/documents\/(\d+)\/preview\/$/);
        if (m) {
          const doc = fake.documents.get(Number(m[1]));
          if (!doc) return new Response('', { status: 404 });
          if (typeof doc.preview === 'number') return new Response('', { status: doc.preview });
          return new Response(doc.preview.slice().buffer as ArrayBuffer);
        }
        m = path.match(/^\/api\/documents\/(\d+)\/$/);
        if (m) {
          const doc = fake.documents.get(Number(m[1]));
          return doc ? jsonRes({ id: Number(m[1]), tags: doc.tags }) : jsonRes({}, 404);
        }
        if (path === '/api/documents/post_document/' && method === 'POST') {
          uploadCount++;
          if (fake.failUploadAt === uploadCount) return jsonRes({ detail: 'boom' }, 500);
          const form = init?.body as FormData;
          const file = form.get('document') as File;
          fake.uploads.push({
            title: String(form.get('title')),
            filename: file.name,
            tags: form.getAll('tags').map(String),
            correspondent: (form.get('correspondent') as string | null) ?? null,
            documentType: (form.get('document_type') as string | null) ?? null,
            bytes: new Uint8Array(await file.arrayBuffer()),
          });
          return jsonRes(`00000000-0000-4000-8000-${String(uploadCount).padStart(12, '0')}`);
        }
        return jsonRes({}, 404);
      }) as typeof fetch;
    },
    restore() {
      if (original) global.fetch = original;
    },
  };
  return fake;
}

// ─── In-memory report (no database) for pure pipeline / parity tests ───────────

export function makeSourceReport(
  count: number,
  opts: {
    type?: SourceReportResponse['type'];
    /** Paperless document ids per invoice index (0-based). */
    docs?: Record<number, number[]>;
    withLetterData?: boolean;
  } = {},
): SourceReportResponse {
  const invoices: SourceReportInvoice[] = [];
  for (let i = 0; i < count; i++) {
    const amount = 1250 + i * 137.5;
    invoices.push({
      invoiceId: `inv-parity-${i + 1}`,
      vendorId: `vend-${i + 1}`,
      vendorName: i % 2 === 0 ? 'Müller Bau GmbH' : 'Synthetic Roofing & Söhne',
      invoiceNumber: `RE-2026-${String(i + 1).padStart(3, '0')}`,
      date: `2026-02-${String(1 + i).padStart(2, '0')}`,
      status: i % 3 === 0 ? 'paid' : i % 3 === 1 ? 'pending' : 'claimed',
      invoiceAmount: amount,
      allocatedAmount: amount,
      lineKind: 'invoice',
      isSplit: false,
      splitKind: null,
      documents: (opts.docs?.[i] ?? []).map((documentId) => ({
        documentId,
        archiveSerialNumber: null,
        title: `Scan ${documentId}`,
        attachmentType: null,
      })),
      budgetLinesForSource: [],
      depositsVisibleToSource: [],
    });
  }
  return {
    type: opts.type ?? 'claim',
    source: {
      id: 'src-parity',
      name: 'Synthetic Loan A',
      sourceType: 'bank_loan',
      reference: opts.withLetterData === false ? null : 'LN-0001',
      contactAddress: opts.withLetterData === false ? null : 'Synthetic Bank\n1 Example Street',
    },
    invoices,
    totalAmount: invoices.reduce((sum, inv) => sum + inv.allocatedAmount, 0),
    unallocatedInvoices: [],
    generatedAt: '2026-12-01T00:00:00.000Z',
  };
}
