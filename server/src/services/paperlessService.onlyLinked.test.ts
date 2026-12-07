/**
 * Unit tests for the exact "only linked" document listing (#2393, ADR-015 §8):
 * paperlessService.listLinkedDocuments().
 *
 * Strategy: global.fetch is replaced by a small fake Paperless-ngx that honours the list params
 * the service sends (`query`, `tags__id__all`, `correspondent__id`, `document_type__id`,
 * `id__in`, `page`, `page_size`), so the tests assert both the results and the upstream
 * requests the service makes. All data is synthetic.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import * as paperlessService from './paperlessService.js';
import type { AppError } from '../errors/AppError.js';

const BASE_URL = 'http://paperless:8000';
const TOKEN = 'test-api-token';
const FILTER_TAG_ID = 9;

interface FakeDoc {
  id: number;
  title?: string;
  tags?: number[];
  created?: string | null;
  added?: string | null;
  modified?: string | null;
  asn?: number | null;
  correspondent?: number | null;
  documentType?: number | null;
}

let originalFetch: typeof fetch;
const mockFetch = jest.fn<typeof fetch>();
let requested: string[] = [];
let failChunkContaining: number | null = null;

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    json: () => Promise.resolve(body),
    headers: { get: (_key: string) => null },
    arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
  } as unknown as Response;
}

function rawDoc(doc: FakeDoc) {
  return {
    id: doc.id,
    title: doc.title ?? `Doc ${doc.id}`,
    content: 'truncated',
    tags: doc.tags ?? [3],
    created: doc.created === undefined ? '2026-01-15' : doc.created,
    added: doc.added === undefined ? '2026-01-16T08:30:00Z' : doc.added,
    modified: doc.modified === undefined ? '2026-01-16T08:30:00Z' : doc.modified,
    correspondent: doc.correspondent ?? null,
    document_type: doc.documentType ?? null,
    archive_serial_number: doc.asn === undefined ? null : doc.asn,
    original_file_name: `${doc.id}.pdf`,
    page_count: 1,
  };
}

function installFakePaperless(docs: FakeDoc[]) {
  mockFetch.mockImplementation(async (input) => {
    const url = String(input);
    requested.push(url);
    const parsed = new URL(url);
    if (parsed.pathname === '/api/tags/') {
      return jsonResponse({
        count: 2,
        results: [
          { id: FILTER_TAG_ID, name: 'house', color: '#112233', document_count: docs.length },
          { id: 3, name: 'roof', color: '#445566', document_count: 0 },
        ],
      });
    }
    if (parsed.pathname.startsWith('/api/correspondents/')) {
      return jsonResponse({ id: 1, name: 'Synthetic Supplier' });
    }
    if (parsed.pathname.startsWith('/api/document_types/')) {
      return jsonResponse({ id: 1, name: 'Synthetic Type' });
    }
    if (parsed.pathname === '/api/documents/') {
      const q = parsed.searchParams;
      let matching = docs;
      const tagsAll = q.get('tags__id__all');
      if (tagsAll) {
        const wanted = tagsAll.split(',').map(Number);
        matching = matching.filter((d) => wanted.every((t) => (d.tags ?? [3]).includes(t)));
      }
      const query = q.get('query');
      if (query) matching = matching.filter((d) => (d.title ?? '').includes(query));
      const corr = q.get('correspondent__id');
      if (corr) matching = matching.filter((d) => String(d.correspondent) === corr);
      const type = q.get('document_type__id');
      if (type) matching = matching.filter((d) => String(d.documentType) === type);
      const idIn = q.get('id__in');
      if (idIn) {
        const wanted = new Set(idIn.split(',').map(Number));
        if (failChunkContaining !== null && wanted.has(failChunkContaining)) {
          return jsonResponse({ detail: 'boom' }, 500);
        }
        matching = matching.filter((d) => wanted.has(d.id));
      }
      const page = Number(q.get('page') ?? '1');
      const pageSize = Number(q.get('page_size') ?? '25');
      return jsonResponse({
        count: matching.length,
        results: matching.slice((page - 1) * pageSize, page * pageSize).map(rawDoc),
      });
    }
    return jsonResponse({}, 404);
  });
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

function documentRequests(): URL[] {
  return requested.map((u) => new URL(u)).filter((u) => u.pathname === '/api/documents/');
}

function lookupRequests(): URL[] {
  return requested
    .map((u) => new URL(u))
    .filter(
      (u) =>
        u.pathname.startsWith('/api/correspondents/') ||
        u.pathname.startsWith('/api/document_types/'),
    );
}

async function ids(
  docs: FakeDoc[],
  linked: number[],
  query: Parameters<typeof paperlessService.listLinkedDocuments>[2],
  filterTag: string | null = null,
) {
  installFakePaperless(docs);
  const result = await paperlessService.listLinkedDocuments(
    BASE_URL,
    TOKEN,
    query,
    filterTag,
    linked,
  );
  return { result, ids: result.documents.map((d) => d.id) };
}

beforeEach(() => {
  originalFetch = global.fetch;
  global.fetch = mockFetch as unknown as typeof fetch;
  mockFetch.mockReset();
  requested = [];
  failChunkContaining = null;
  paperlessService._resetFilterTagCache();
});

afterEach(() => {
  global.fetch = originalFetch;
});

describe('listLinkedDocuments()', () => {
  describe('no linked documents', () => {
    it('returns an empty page with totals 0 and sends no documents request', async () => {
      installFakePaperless([{ id: 1 }]);

      const result = await paperlessService.listLinkedDocuments(
        BASE_URL,
        TOKEN,
        { page: 2, pageSize: 10 },
        null,
        [],
      );

      expect(result).toEqual({
        documents: [],
        pagination: { page: 2, pageSize: 10, totalItems: 0, totalPages: 0 },
      });
      expect(documentRequests()).toHaveLength(0);
    });

    it('never falls through to the plain listing', async () => {
      installFakePaperless(range(1, 30).map((id) => ({ id })));

      const result = await paperlessService.listLinkedDocuments(BASE_URL, TOKEN, {}, null, []);

      expect(result.documents).toEqual([]);
      expect(result.pagination.totalItems).toBe(0);
      expect(requested.some((u) => u.includes('/api/documents/'))).toBe(false);
    });

    it('still answers 502 when the configured filter tag cannot be resolved', async () => {
      installFakePaperless([{ id: 1 }]);

      const error = (await paperlessService
        .listLinkedDocuments(BASE_URL, TOKEN, {}, 'no-such-tag', [])
        .catch((e: unknown) => e)) as AppError;

      expect(error.statusCode).toBe(502);
      expect(error.code).toBe('PAPERLESS_ERROR');
      expect(documentRequests()).toHaveLength(0);
    });

    it('clamps page and pageSize like the plain listing', async () => {
      installFakePaperless([]);

      const result = await paperlessService.listLinkedDocuments(
        BASE_URL,
        TOKEN,
        { page: -3, pageSize: 5000 },
        null,
        [],
      );

      expect(result.pagination).toEqual({ page: 1, pageSize: 100, totalItems: 0, totalPages: 0 });
    });
  });

  describe('chunking over more than 100 linked ids', () => {
    it('sends one id__in request per chunk (100/100/50) with the page size, truncation and filters', async () => {
      const docs = range(1, 250).map((id) => ({ id, title: `Roof ${id}`, correspondent: 4 }));
      installFakePaperless(docs);

      const result = await paperlessService.listLinkedDocuments(
        BASE_URL,
        TOKEN,
        { query: 'Roof', correspondent: 4, documentType: 7, tags: '3', pageSize: 100 },
        'house',
        range(1, 250),
      );

      const calls = documentRequests();
      expect(calls).toHaveLength(3);
      expect(calls.map((u) => u.searchParams.get('id__in')!.split(',').length)).toEqual([
        100, 100, 50,
      ]);
      for (const u of calls) {
        expect(u.searchParams.get('page')).toBe('1');
        expect(u.searchParams.get('page_size')).toBe('100');
        expect(u.searchParams.get('truncate_content')).toBe('true');
        expect(u.searchParams.get('query')).toBe('Roof');
        expect(u.searchParams.get('correspondent__id')).toBe('4');
        expect(u.searchParams.get('document_type__id')).toBe('7');
        // the configured filter tag is merged into the client tags on every chunk
        expect(u.searchParams.get('tags__id__all')?.split(',').sort()).toEqual(['3', '9']);
      }
      // type 7 matches nothing in the fake corpus, so the result is empty but well formed
      expect(result.pagination.totalItems).toBe(0);
    });

    it('returns exact totals and pages across chunks', async () => {
      const docs = range(1, 250).map((id) => ({ id }));
      const { result, ids: page1 } = await ids(docs, range(1, 250), { pageSize: 100 });

      expect(result.pagination).toEqual({ page: 1, pageSize: 100, totalItems: 250, totalPages: 3 });
      expect(page1).toHaveLength(100);
    });

    it('adds the filter tag to every chunk and drops documents without it', async () => {
      const docs = range(1, 150).map((id) => ({ id, tags: id % 2 === 0 ? [FILTER_TAG_ID] : [3] }));
      const { result } = await ids(docs, range(1, 150), { pageSize: 100 }, 'house');

      for (const u of documentRequests()) {
        expect(u.searchParams.get('tags__id__all')).toBe(String(FILTER_TAG_ID));
      }
      expect(result.pagination.totalItems).toBe(75);
      expect(result.documents.every((d) => d.id % 2 === 0)).toBe(true);
    });

    it('neither returns nor counts linked ids that were deleted upstream', async () => {
      const docs = [{ id: 1 }, { id: 2 }, { id: 3 }];
      const { result, ids: got } = await ids(docs, [1, 3, 777, 888], { sortOrder: 'asc' });

      expect(got).toEqual([1, 3]);
      expect(result.pagination.totalItems).toBe(2);
    });

    it('fails the whole request when one chunk fails', async () => {
      const docs = range(1, 250).map((id) => ({ id }));
      installFakePaperless(docs);
      failChunkContaining = 150;

      await expect(
        paperlessService.listLinkedDocuments(BASE_URL, TOKEN, {}, null, range(1, 250)),
      ).rejects.toBeDefined();
    });
  });

  describe('request concurrency', () => {
    /** Fake whose document requests stay pending until released; tracks the peak in flight. */
    function deferredFake(docs: FakeDoc[], failAt: number | null = null) {
      let inFlight = 0;
      let peak = 0;
      let started = 0;
      const pending: Array<() => void> = [];
      const startedChunks: number[] = [];
      mockFetch.mockImplementation(async (input) => {
        const parsed = new URL(String(input));
        if (parsed.pathname === '/api/tags/') return jsonResponse({ count: 0, results: [] });
        if (parsed.pathname !== '/api/documents/') return jsonResponse({}, 404);
        const wanted = new Set(parsed.searchParams.get('id__in')!.split(',').map(Number));
        const index = started++;
        startedChunks.push(index);
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise<void>((resolve) => pending.push(resolve));
        inFlight -= 1;
        if (failAt === index) return jsonResponse({ detail: 'boom' }, 500);
        return jsonResponse({
          count: 0,
          results: docs.filter((d) => wanted.has(d.id)).map(rawDoc),
        });
      });
      return {
        peak: () => peak,
        started: () => started,
        startedChunks,
        /** Resolve the oldest pending request. */
        release: async (which: 'oldest' | 'newest' = 'oldest') => {
          (which === 'oldest' ? pending.shift()! : pending.pop()!)();
          await new Promise((r) => setTimeout(r, 0));
        },
        pendingCount: () => pending.length,
      };
    }

    it('has at most 4 chunk requests in flight for more than 400 ids and keeps every row', async () => {
      const docs = range(1, 650).map((id) => ({ id }));
      const fake = deferredFake(docs);
      const run = paperlessService.listLinkedDocuments(
        BASE_URL,
        TOKEN,
        { pageSize: 100 },
        null,
        range(1, 650),
      );

      await new Promise((r) => setTimeout(r, 0));
      expect(fake.started()).toBe(4);
      expect(fake.pendingCount()).toBe(4);
      // finish requests one at a time until the run settles: new ones start as slots free up
      let settled = false;
      void run.then(() => (settled = true));
      while (!settled) {
        if (fake.pendingCount() > 0) await fake.release();
        else await new Promise((r) => setTimeout(r, 0));
      }
      const result = await run;

      expect(fake.started()).toBe(7);
      expect(fake.peak()).toBeLessThanOrEqual(4);
      expect(result.pagination.totalItems).toBe(650);
    });

    it('returns the chunks in input order whatever order the requests finish in', async () => {
      const docs = range(1, 250).map((id) => ({ id, created: '2026-01-01' }));
      const fake = deferredFake(docs);
      const run = paperlessService.listLinkedDocuments(
        BASE_URL,
        TOKEN,
        { pageSize: 100, sortBy: 'created', sortOrder: 'asc' },
        null,
        range(1, 250),
      );
      await new Promise((r) => setTimeout(r, 0));

      // the last started chunk finishes first
      expect(fake.pendingCount()).toBe(3);
      while (fake.pendingCount() > 0) {
        await fake.release('newest');
      }
      const result = await run;

      expect(result.documents.map((d) => d.id)).toEqual(range(1, 100));
    });

    it('fails the call on a failed chunk and starts no further chunk', async () => {
      const docs = range(1, 900).map((id) => ({ id }));
      const fake = deferredFake(docs, 1);
      const run = paperlessService
        .listLinkedDocuments(BASE_URL, TOKEN, {}, null, range(1, 900))
        .catch((e: unknown) => e);
      await new Promise((r) => setTimeout(r, 0));
      expect(fake.started()).toBe(4);

      // chunk 0 succeeds, chunk 1 (second released) fails
      await fake.release();
      await fake.release();
      while (fake.pendingCount() > 0) await fake.release();
      const error = await run;

      expect(error).toBeInstanceOf(Error);
      // 9 chunks exist; the worker freed by chunk 0 started chunk 4 before the failure, no more
      expect(fake.started()).toBeLessThanOrEqual(6);
      expect(fake.started()).toBeLessThan(9);
    });
  });

  describe('sorting', () => {
    const SORTABLE: FakeDoc[] = [
      { id: 1, title: 'beta', created: '2026-01-02', asn: 5, added: '2026-03-01T10:00:00Z' },
      { id: 2, title: 'Alpha', created: '2026-01-01', asn: 3, added: '2026-03-01T09:00:00Z' },
      { id: 3, title: 'gamma', created: '2026-01-02', asn: 3, added: '2026-03-01T11:00:00Z' },
      { id: 4, title: '', created: null, asn: null, added: null, modified: null },
    ];
    const LINKED = [1, 2, 3, 4];

    it('sorts by created: ties by id in the same direction, missing last in both directions', async () => {
      const desc = await ids(SORTABLE, LINKED, { sortBy: 'created', sortOrder: 'desc' });
      const asc = await ids(SORTABLE, LINKED, { sortBy: 'created', sortOrder: 'asc' });

      expect(desc.ids).toEqual([3, 1, 2, 4]);
      expect(asc.ids).toEqual([2, 1, 3, 4]);
    });

    it('defaults to created, newest first', async () => {
      const { ids: got } = await ids(SORTABLE, LINKED, {});

      expect(got).toEqual([3, 1, 2, 4]);
    });

    it('sorts by title ignoring case; an empty title counts as missing and goes last', async () => {
      const asc = await ids(SORTABLE, LINKED, { sortBy: 'title', sortOrder: 'asc' });
      const desc = await ids(SORTABLE, LINKED, { sortBy: 'title', sortOrder: 'desc' });

      expect(asc.ids).toEqual([2, 1, 3, 4]);
      expect(desc.ids).toEqual([3, 1, 2, 4]);
    });

    it('sorts by archive serial number: ties by id, null last in both directions', async () => {
      const asc = await ids(SORTABLE, LINKED, {
        sortBy: 'archive_serial_number',
        sortOrder: 'asc',
      });
      const desc = await ids(SORTABLE, LINKED, {
        sortBy: 'archive_serial_number',
        sortOrder: 'desc',
      });

      expect(asc.ids).toEqual([2, 3, 1, 4]);
      expect(desc.ids).toEqual([1, 3, 2, 4]);
    });

    it('sorts by added, missing last in both directions', async () => {
      const asc = await ids(SORTABLE, LINKED, { sortBy: 'added', sortOrder: 'asc' });
      const desc = await ids(SORTABLE, LINKED, { sortBy: 'added', sortOrder: 'desc' });

      expect(asc.ids).toEqual([2, 1, 3, 4]);
      expect(desc.ids).toEqual([3, 1, 2, 4]);
    });

    it('orders added and modified by instant, not by string, when UTC offsets differ', async () => {
      const docs: FakeDoc[] = [
        // 10:00+02:00 = 08:00Z (earlier), although the string sorts after "09:00Z"
        { id: 1, added: '2026-03-01T10:00:00+02:00', modified: '2026-03-01T10:00:00+02:00' },
        { id: 2, added: '2026-03-01T09:00:00Z', modified: '2026-03-01T09:00:00Z' },
      ];
      const added = await ids(docs, [1, 2], { sortBy: 'added', sortOrder: 'asc' });
      const modified = await ids(docs, [1, 2], { sortBy: 'modified', sortOrder: 'asc' });

      expect(added.ids).toEqual([1, 2]);
      expect(modified.ids).toEqual([1, 2]);
    });

    it('treats an unparseable timestamp as missing', async () => {
      const docs: FakeDoc[] = [
        { id: 1, modified: 'not-a-date' },
        { id: 2, modified: '2026-03-01T09:00:00Z' },
      ];
      const { ids: got } = await ids(docs, [1, 2], { sortBy: 'modified', sortOrder: 'desc' });

      expect(got).toEqual([2, 1]);
    });

    it('compares only the date part of created', async () => {
      const docs: FakeDoc[] = [
        { id: 1, created: '2026-01-02T23:00:00Z' },
        { id: 2, created: '2026-01-02' },
      ];
      const { ids: got } = await ids(docs, [1, 2], { sortBy: 'created', sortOrder: 'asc' });

      // same day: tie, id ascending
      expect(got).toEqual([1, 2]);
    });

    it('breaks ties by id in the sort direction when all keys are missing', async () => {
      const docs: FakeDoc[] = [
        { id: 1, created: null },
        { id: 2, created: null },
      ];
      const desc = await ids(docs, [1, 2], { sortOrder: 'desc' });
      const asc = await ids(docs, [1, 2], { sortOrder: 'asc' });

      expect(desc.ids).toEqual([2, 1]);
      expect(asc.ids).toEqual([1, 2]);
    });
  });

  describe('paging', () => {
    const docs = range(1, 230).map((id) => ({
      id,
      created: `2026-02-${String((id % 20) + 1).padStart(2, '0')}`,
    }));

    it('returns every document exactly once when pages 1..n are concatenated', async () => {
      installFakePaperless(docs);
      const seen: number[] = [];
      for (let page = 1; page <= 3; page += 1) {
        const result = await paperlessService.listLinkedDocuments(
          BASE_URL,
          TOKEN,
          { page, pageSize: 100, sortBy: 'created', sortOrder: 'asc' },
          null,
          range(1, 230),
        );
        seen.push(...result.documents.map((d) => d.id));
        expect(result.pagination.totalItems).toBe(230);
        expect(result.pagination.totalPages).toBe(3);
      }

      expect(seen).toHaveLength(230);
      expect(new Set(seen).size).toBe(230);
    });

    it('returns an empty list with the true total and no lookups past the end', async () => {
      installFakePaperless(docs.map((d) => ({ ...d, correspondent: 1, documentType: 1 })));
      const before = requested.length;

      const result = await paperlessService.listLinkedDocuments(
        BASE_URL,
        TOKEN,
        { page: 9, pageSize: 100 },
        null,
        range(1, 230),
      );

      expect(result.documents).toEqual([]);
      expect(result.pagination).toEqual({ page: 9, pageSize: 100, totalItems: 230, totalPages: 3 });
      expect(lookupRequests()).toHaveLength(0);
      expect(requested.slice(before).some((u) => u.includes('/api/tags/'))).toBe(false);
    });

    it('looks up correspondent and type names for the requested page only', async () => {
      const withNames: FakeDoc[] = [
        { id: 1, created: '2026-01-03', correspondent: 11, documentType: 21 },
        { id: 2, created: '2026-01-02', correspondent: 12, documentType: 22 },
        { id: 3, created: '2026-01-01', correspondent: 13, documentType: 23 },
      ];
      installFakePaperless(withNames);

      const result = await paperlessService.listLinkedDocuments(
        BASE_URL,
        TOKEN,
        { page: 1, pageSize: 1, sortBy: 'created', sortOrder: 'desc' },
        null,
        [1, 2, 3],
      );

      expect(result.documents.map((d) => d.id)).toEqual([1]);
      const lookups = lookupRequests().map((u) => u.pathname);
      expect(lookups.sort()).toEqual(['/api/correspondents/11/', '/api/document_types/21/']);
    });
  });
});
