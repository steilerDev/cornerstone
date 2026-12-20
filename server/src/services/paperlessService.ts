/**
 * Paperless-ngx HTTP client service.
 *
 * EPIC-08: Paperless-ngx Document Integration
 *
 * This service proxies all requests to a Paperless-ngx instance, transforming
 * raw API responses into Cornerstone's own response shapes. The Paperless-ngx
 * API token is kept server-side and never exposed to the browser.
 *
 * JSON requests send `Accept: application/json; version=10` (ADR-015). Binary
 * passthroughs (`fetchBinary`) send no Accept header.
 */

import type {
  PaperlessDocument,
  PaperlessTag,
  PaperlessDocumentSearchResult,
  PaperlessDocumentListResponse,
  PaperlessDocumentListQuery,
  PaperlessTagListResponse,
  PaperlessCorrespondentListResponse,
  PaperlessDocumentTypeListResponse,
  PaperlessStatusResponse,
  PaperlessUploadResponse,
} from '@cornerstone/shared';
import { AppError } from '../errors/AppError.js';

const PAPERLESS_API_VERSION = 10;

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

// ─── Filter tag cache ────────────────────────────────────────────────────────

let resolvedFilterTagId: number | null = null;
let resolvedFilterTagName: string | null = null;

export function _resetFilterTagCache(): void {
  resolvedFilterTagId = null;
  resolvedFilterTagName = null;
}

// ─── Raw Paperless-ngx API shapes ────────────────────────────────────────────

interface RawPaperlessTag {
  id: number;
  name: string;
  color?: string | null;
  document_count: number;
}

interface RawSearchHit {
  score: string | number;
  highlights: string;
  rank: number;
}

interface RawPaperlessDocument {
  id: number;
  title: string;
  content: string;
  tags: number[];
  /** Date string (YYYY-MM-DD) in Paperless API v9+. */
  created: string | null;
  added: string | null;
  modified: string | null;
  correspondent: number | null;
  document_type: number | null;
  archive_serial_number: number | null;
  original_file_name: string | null;
  page_count: number | null;
  __search_hit__?: RawSearchHit;
}

interface RawPaperlessListResponse {
  count: number;
  /** Ids of the whole filtered result (Paperless-ngx `all`). Omitted by API version 10. */
  all?: number[];
  results: RawPaperlessDocument[];
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Build the standard Paperless-ngx JSON API request headers.
 */
function makeHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Token ${token}`,
    Accept: `application/json; version=${PAPERLESS_API_VERSION}`,
  };
}

/**
 * Build the error message for a non-OK upstream Paperless-ngx response.
 */
function upstreamErrorMessage(response: Response): string {
  if (response.status === 406) {
    return `Paperless-ngx returned 406: ${response.statusText} — the server does not support API version ${PAPERLESS_API_VERSION} (Cornerstone requires a Paperless-ngx release that accepts API version ${PAPERLESS_API_VERSION})`;
  }
  return `Paperless-ngx returned ${response.status}: ${response.statusText}`;
}

/**
 * Perform an authenticated JSON request to Paperless-ngx.
 * Throws AppError with appropriate codes on failure.
 */
async function fetchPaperless<T>(
  baseUrl: string,
  token: string,
  path: string,
  init?: { signal?: AbortSignal },
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      headers: makeHeaders(token),
      signal: init?.signal,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new AppError('PAPERLESS_UNREACHABLE', 502, `Cannot connect to Paperless-ngx: ${message}`);
  }

  if (response.status === 404) {
    throw new AppError('NOT_FOUND', 404, 'Document not found in Paperless-ngx');
  }

  if (!response.ok) {
    throw new AppError('PAPERLESS_ERROR', 502, upstreamErrorMessage(response));
  }

  return response.json() as Promise<T>;
}

/**
 * Fetch binary content from Paperless-ngx (thumbnails, previews).
 * Returns the raw Response so the caller can stream it to the client.
 */
export async function fetchBinary(baseUrl: string, token: string, path: string): Promise<Response> {
  let response: Response;
  try {
    // Deliberately no Accept header: image/PDF endpoints; DRF falls back to DEFAULT_VERSION.
    response = await fetch(`${baseUrl}${path}`, {
      headers: { Authorization: `Token ${token}` },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new AppError('PAPERLESS_UNREACHABLE', 502, `Cannot connect to Paperless-ngx: ${message}`);
  }

  if (response.status === 404) {
    throw new AppError('NOT_FOUND', 404, 'Document not found in Paperless-ngx');
  }

  if (!response.ok) {
    // Plain message: no version is negotiated here, so a 406 is not an API-version mismatch.
    throw new AppError(
      'PAPERLESS_ERROR',
      502,
      `Paperless-ngx returned ${response.status}: ${response.statusText}`,
    );
  }

  return response;
}

/**
 * Map a raw Paperless-ngx tag to Cornerstone's PaperlessTag shape.
 */
function mapTag(raw: RawPaperlessTag): PaperlessTag {
  return {
    id: raw.id,
    name: raw.name,
    color: typeof raw.color === 'string' && HEX_COLOR_RE.test(raw.color) ? raw.color : null,
    documentCount: raw.document_count,
  };
}

/**
 * Fetch all tags from Paperless-ngx and return them as a lookup map.
 * Uses a large page_size to avoid pagination (instances typically have <100 tags).
 */
async function fetchTagsMap(
  baseUrl: string,
  token: string,
  init?: { signal?: AbortSignal },
): Promise<Map<number, PaperlessTag>> {
  const data = await fetchPaperless<{ count: number; results: RawPaperlessTag[] }>(
    baseUrl,
    token,
    '/api/tags/?page_size=1000',
    init,
  );
  const map = new Map<number, PaperlessTag>();
  for (const raw of data.results) {
    map.set(raw.id, mapTag(raw));
  }
  return map;
}

/**
 * Resolve a Paperless-ngx correspondent ID to its display name.
 * Returns null if the ID is null or the correspondent cannot be fetched.
 */
async function resolveCorrespondentName(
  baseUrl: string,
  token: string,
  id: number | null,
  init?: { signal?: AbortSignal },
): Promise<string | null> {
  if (id === null) return null;
  try {
    const data = await fetchPaperless<{ id: number; name: string }>(
      baseUrl,
      token,
      `/api/correspondents/${id}/`,
      init,
    );
    return data.name;
  } catch {
    return null;
  }
}

/**
 * Resolve a Paperless-ngx document type ID to its display name.
 * Returns null if the ID is null or the document type cannot be fetched.
 */
async function resolveDocumentTypeName(
  baseUrl: string,
  token: string,
  id: number | null,
  init?: { signal?: AbortSignal },
): Promise<string | null> {
  if (id === null) return null;
  try {
    const data = await fetchPaperless<{ id: number; name: string }>(
      baseUrl,
      token,
      `/api/document_types/${id}/`,
      init,
    );
    return data.name;
  } catch {
    return null;
  }
}

/**
 * Map a raw Paperless-ngx document to Cornerstone's PaperlessDocument shape.
 * Tag resolution uses the pre-fetched tagsMap. Content is included only for detail views.
 */
function mapDocument(
  raw: RawPaperlessDocument,
  tagsMap: Map<number, PaperlessTag>,
  correspondentName: string | null,
  documentTypeName: string | null,
  includeContent: boolean,
): PaperlessDocument {
  const tags: PaperlessTag[] = raw.tags
    .map((tagId) => tagsMap.get(tagId))
    .filter((t): t is PaperlessTag => t !== undefined);

  // Paperless API v9+ returns `created` as a date (YYYY-MM-DD); slice(0,10) is kept defensively in case a datetime is ever returned.
  const created = raw.created ? raw.created.slice(0, 10) : null;

  return {
    id: raw.id,
    title: raw.title,
    content: includeContent ? raw.content : null,
    tags,
    created,
    added: raw.added,
    modified: raw.modified,
    correspondent: correspondentName,
    documentType: documentTypeName,
    archiveSerialNumber: raw.archive_serial_number,
    originalFileName: raw.original_file_name,
    pageCount: raw.page_count,
  };
}

// ─── Exported service functions ───────────────────────────────────────────────

/**
 * Sanitize an error message for use in status responses.
 * Strips IP addresses and hostnames to avoid information disclosure.
 * Preserves general error type information (e.g., "Connection failed", "HTTP 502").
 */
function sanitizeErrorMessage(message: string): string {
  // Replace IPv4 addresses (e.g., 10.0.0.5:8000)
  let sanitized = message.replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '<host>');
  // Replace hostnames with port (e.g., paperless:8000, my-host.local:8080)
  sanitized = sanitized.replace(
    /\b[a-zA-Z0-9](?:[a-zA-Z0-9\-._]*[a-zA-Z0-9])?:\d{1,5}\b/g,
    '<host>',
  );
  return sanitized;
}

/**
 * Resolve a Paperless-ngx filter tag name to its ID.
 * Results are cached module-level to avoid repeated lookups.
 * Returns null if the tag is not found or if an error occurs.
 */
export async function resolveFilterTagId(
  baseUrl: string,
  token: string,
  tagName: string,
  init?: { signal?: AbortSignal },
): Promise<number | null> {
  if (resolvedFilterTagName === tagName && resolvedFilterTagId !== null) {
    return resolvedFilterTagId;
  }
  try {
    const data = await fetchPaperless<{ count: number; results: RawPaperlessTag[] }>(
      baseUrl,
      token,
      '/api/tags/?page_size=1000',
      init,
    );
    const match = data.results.find((t) => t.name.toLowerCase() === tagName.toLowerCase());
    if (!match) {
      console.warn(
        `[paperlessService] PAPERLESS_FILTER_TAG="${tagName}" not found in Paperless-ngx. Document listing, search and reads will fail until the tag exists.`,
      );
      resolvedFilterTagId = null;
      resolvedFilterTagName = tagName;
      return null;
    }
    resolvedFilterTagId = match.id;
    resolvedFilterTagName = tagName;
    return match.id;
  } catch {
    return null;
  }
}

/**
 * Resolve the configured filter tag, failing closed: when a filter tag is configured but cannot
 * be resolved (not found, lookup error, timeout), throw instead of exposing untagged documents.
 * Returns null only when no filter tag is configured.
 * @throws AppError('PAPERLESS_ERROR', 502)
 */
export async function requireFilterTagId(
  baseUrl: string,
  token: string,
  filterTagName: string | null | undefined,
  init?: { signal?: AbortSignal },
): Promise<number | null> {
  if (!filterTagName) return null;
  const id = await resolveFilterTagId(baseUrl, token, filterTagName, init);
  if (id == null) {
    throw new AppError('PAPERLESS_ERROR', 502, 'Paperless-ngx filter tag could not be resolved');
  }
  return id;
}

/**
 * Enforce the filter tag on a by-id read: a document that does not carry the configured tag is
 * reported exactly like a missing one, so existence is not leaked.
 */
function assertCarriesFilterTag(tagIds: number[], filterTagId: number | null): void {
  if (filterTagId !== null && !tagIds.includes(filterTagId)) {
    throw new AppError('NOT_FOUND', 404, 'Document not found in Paperless-ngx');
  }
}

/**
 * Check, via one metadata request, that a document is readable under the configured filter tag
 * before its binary (thumbnail, preview) is streamed. No-op when no filter tag is configured.
 * @throws AppError('NOT_FOUND') for a missing document or one without the tag
 * @throws AppError('PAPERLESS_ERROR') when the filter tag cannot be resolved
 */
export async function assertDocumentReadable(
  baseUrl: string,
  token: string,
  id: number,
  filterTagName: string | null | undefined,
  init?: { signal?: AbortSignal },
): Promise<void> {
  const filterTagId = await requireFilterTagId(baseUrl, token, filterTagName, init);
  if (filterTagId === null) return;
  const rawDoc = await fetchPaperless<{ tags: number[] }>(
    baseUrl,
    token,
    `/api/documents/${id}/`,
    init,
  );
  assertCarriesFilterTag(rawDoc.tags ?? [], filterTagId);
}

/**
 * Full-text search over Paperless-ngx documents for the global search.
 * One request, no per-document enrichment (no tag/correspondent/type lookups), results in
 * Paperless rank order. The caller owns the timeout via `signal`. Errors thrown here carry
 * neither the token nor the query.
 */
export async function searchPaperlessDocuments(
  baseUrl: string,
  token: string,
  query: string,
  limit: number,
  filterTagName: string | null | undefined,
  signal: AbortSignal,
): Promise<{
  total: number;
  documents: { id: number; title: string | null; created: string | null }[];
}> {
  const params = new URLSearchParams();
  params.set('query', query);
  params.set('page', '1');
  params.set('page_size', String(limit));

  // Fail closed: never return documents outside the configured filter tag.
  const filterTagId = await requireFilterTagId(baseUrl, token, filterTagName, { signal });
  if (filterTagId !== null) {
    params.set('tags__id__all', String(filterTagId));
  }

  const raw = await fetchPaperless<RawPaperlessListResponse>(
    baseUrl,
    token,
    `/api/documents/?${params.toString()}`,
    { signal },
  );

  return {
    total: raw.count,
    documents: raw.results.map((doc) => ({
      id: doc.id,
      title: doc.title ?? null,
      created: doc.created ?? null,
    })),
  };
}

/** Shared time limit (ms) for the status probe and the filter-tag lookup. */
export const PAPERLESS_STATUS_TIMEOUT_MS = 5000;

/**
 * Check the connectivity status of the Paperless-ngx integration.
 * Performs a lightweight probe request to verify reachability.
 */
export async function getStatus(
  baseUrl: string,
  token: string,
  filterTagName?: string,
  timeoutMs: number = PAPERLESS_STATUS_TIMEOUT_MS,
): Promise<PaperlessStatusResponse> {
  // One signal covers the probe and the filter-tag lookup.
  const signal = AbortSignal.timeout(timeoutMs);
  const timedOut = (): PaperlessStatusResponse => ({
    configured: true,
    reachable: false,
    error: `Timed out after ${timeoutMs / 1000} s`,
    paperlessUrl: null,
    filterTag: null,
  });
  try {
    await fetchPaperless<{ count: number }>(baseUrl, token, '/api/documents/?page_size=1', {
      signal,
    });
    // paperlessUrl is always overridden by the route handler
    let filterTag: string | null = null;
    if (filterTagName) {
      const tagId = await resolveFilterTagId(baseUrl, token, filterTagName, { signal });
      // resolveFilterTagId swallows errors, so check the signal explicitly.
      if (signal.aborted) return timedOut();
      filterTag = tagId !== null ? filterTagName : null;
    }
    return { configured: true, reachable: true, error: null, paperlessUrl: null, filterTag };
  } catch (err) {
    if (signal.aborted) return timedOut();
    const rawMessage = err instanceof Error ? err.message : String(err);
    const message = sanitizeErrorMessage(rawMessage);
    return {
      configured: true,
      reachable: false,
      error: message,
      paperlessUrl: null,
      filterTag: null,
    };
  }
}

/**
 * Build the Paperless-ngx filter and ordering params of a listing (without paging), including the
 * configured filter tag merged into `tags__id__all`.
 * @throws AppError('PAPERLESS_ERROR', 502) when the configured filter tag cannot be resolved
 */
async function buildListParams(
  baseUrl: string,
  token: string,
  query: PaperlessDocumentListQuery,
  filterTagName: string | null | undefined,
  params: URLSearchParams = new URLSearchParams(),
): Promise<URLSearchParams> {
  if (query.query) {
    params.set('query', query.query);
  }

  // Handle tag filtering: merge filter tag with client-specified tags
  if (filterTagName) {
    // Fail closed: throws when the configured tag cannot be resolved.
    const filterTagId = await requireFilterTagId(baseUrl, token, filterTagName);
    const clientTagIds = query.tags ? query.tags.split(',').map((s) => s.trim()) : [];
    const allTagIds = Array.from(new Set([...clientTagIds, String(filterTagId)]));
    params.set('tags__id__all', allTagIds.join(','));
  } else if (query.tags) {
    params.set('tags__id__all', query.tags);
  }
  if (query.correspondent !== undefined) {
    params.set('correspondent__id', String(query.correspondent));
  }
  if (query.documentType !== undefined) {
    params.set('document_type__id', String(query.documentType));
  }

  // Build ordering param
  const sortFieldMap: Record<string, string> = {
    created: 'created',
    added: 'added',
    modified: 'modified',
    title: 'title',
    archive_serial_number: 'archive_serial_number',
  };
  const paperlessSortField = sortFieldMap[query.sortBy ?? ''] ?? 'created';
  const direction = query.sortOrder === 'asc' ? '' : '-';
  // Unique tiebreaker: `created` is date-only since API v9, so ties are common and
  // LIMIT/OFFSET paging over a non-unique key duplicates/skips documents across pages (#2101).
  // Full-text queries (Whoosh) accept only a single sort field, so no tiebreaker there.
  const ordering = query.query
    ? `${direction}${paperlessSortField}`
    : `${direction}${paperlessSortField},${direction}id`;
  params.set('ordering', ordering);

  return params;
}

/**
 * Map raw list rows to search results: tag map fetched once, unique correspondent and document
 * type names resolved in parallel. List rows never carry content.
 */
async function enrichRawDocuments(
  baseUrl: string,
  token: string,
  raw: RawPaperlessDocument[],
): Promise<PaperlessDocumentSearchResult[]> {
  // Fetch tags once for the whole result set
  const tagsMap = await fetchTagsMap(baseUrl, token);

  // Collect unique correspondent and document type IDs to avoid N+1 calls
  const correspondentIds = new Set<number>();
  const documentTypeIds = new Set<number>();
  for (const doc of raw) {
    if (doc.correspondent !== null) correspondentIds.add(doc.correspondent);
    if (doc.document_type !== null) documentTypeIds.add(doc.document_type);
  }

  // Resolve all unique correspondents and document types in parallel
  const [correspondentNames, documentTypeNames] = await Promise.all([
    Promise.all(
      [...correspondentIds].map(async (id) => {
        const name = await resolveCorrespondentName(baseUrl, token, id);
        return [id, name] as [number, string | null];
      }),
    ),
    Promise.all(
      [...documentTypeIds].map(async (id) => {
        const name = await resolveDocumentTypeName(baseUrl, token, id);
        return [id, name] as [number, string | null];
      }),
    ),
  ]);

  const correspondentMap = new Map<number, string | null>(correspondentNames);
  const documentTypeMap = new Map<number, string | null>(documentTypeNames);

  return raw.map((rawDoc) => {
    const correspondentName =
      rawDoc.correspondent !== null ? (correspondentMap.get(rawDoc.correspondent) ?? null) : null;
    const documentTypeName =
      rawDoc.document_type !== null ? (documentTypeMap.get(rawDoc.document_type) ?? null) : null;

    const doc = mapDocument(rawDoc, tagsMap, correspondentName, documentTypeName, false);

    const searchHit = rawDoc.__search_hit__
      ? {
          score:
            typeof rawDoc.__search_hit__.score === 'number'
              ? rawDoc.__search_hit__.score
              : parseFloat(rawDoc.__search_hit__.score),
          highlights: rawDoc.__search_hit__.highlights,
          rank: rawDoc.__search_hit__.rank,
        }
      : null;

    return { ...doc, searchHit };
  });
}

/** Max ids per `id__in` request (counting excluded documents, fetching linked documents). */
const ID_IN_CHUNK_SIZE = 100;

/** Max simultaneous upstream requests of one per-chunk fan-out. */
const CHUNK_REQUEST_CONCURRENCY = 4;

/**
 * Map `items` through `fn` with at most `limit` calls in flight. The result keeps the input order.
 * The first rejection rejects the call and no further item is started.
 */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index] as T);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Split ids into `id__in` request chunks. */
function chunkIds(ids: readonly number[]): number[][] {
  const chunks: number[][] = [];
  for (let i = 0; i < ids.length; i += ID_IN_CHUNK_SIZE) {
    chunks.push(ids.slice(i, i + ID_IN_CHUNK_SIZE));
  }
  return chunks;
}

const TITLE_COLLATOR = new Intl.Collator('en', { sensitivity: 'base' });

/** Comparable value of a raw document for a sort field, or null when missing. */
function sortValue(doc: RawPaperlessDocument, field: string): string | number | null {
  switch (field) {
    case 'added':
    case 'modified': {
      const t = Date.parse(doc[field] ?? '');
      return Number.isNaN(t) ? null : t;
    }
    case 'archive_serial_number':
      return doc.archive_serial_number ?? null;
    case 'title':
      return doc.title ? doc.title : null;
    default:
      return doc.created ? doc.created.slice(0, 10) : null;
  }
}

function compareSortValues(field: string, a: string | number, b: string | number): number {
  if (field === 'title') return TITLE_COLLATOR.compare(String(a), String(b));
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Only the documents whose id is in `linkedIds`, with exact paging (#2393, ADR-015 §8).
 * Every chunk of ids is fetched, sorted here (key, then id) and sliced to the requested page.
 */
export async function listLinkedDocuments(
  baseUrl: string,
  token: string,
  query: PaperlessDocumentListQuery,
  filterTagName: string | null | undefined,
  linkedIds: readonly number[],
): Promise<PaperlessDocumentListResponse> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 25));
  // Resolved first, so an unresolvable filter tag is a 502 even with no linked ids.
  const filterParams = await buildListParams(baseUrl, token, query, filterTagName);

  if (linkedIds.length === 0) {
    return { documents: [], pagination: { page, pageSize, totalItems: 0, totalPages: 0 } };
  }

  const chunks = await mapWithConcurrency(
    chunkIds(linkedIds),
    CHUNK_REQUEST_CONCURRENCY,
    async (chunk) => {
      const p = new URLSearchParams(filterParams);
      p.set('id__in', chunk.join(','));
      p.set('page', '1');
      p.set('page_size', String(ID_IN_CHUNK_SIZE));
      p.set('truncate_content', 'true');
      const res = await fetchPaperless<RawPaperlessListResponse>(
        baseUrl,
        token,
        `/api/documents/?${p.toString()}`,
      );
      return res.results;
    },
  );
  const rows = chunks.flat();

  const field = query.sortBy ?? 'created';
  const dir = query.sortOrder === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    const va = sortValue(a, field);
    const vb = sortValue(b, field);
    if (va !== null && vb !== null) {
      const c = compareSortValues(field, va, vb);
      if (c !== 0) return c * dir;
    } else if (va !== vb) {
      return va === null ? 1 : -1; // missing last in both directions
    }
    return (a.id - b.id) * dir;
  });

  const totalItems = rows.length;
  const pagination = { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) };
  const slice = rows.slice((page - 1) * pageSize, page * pageSize);
  if (slice.length === 0) return { documents: [], pagination };
  return { documents: await enrichRawDocuments(baseUrl, token, slice), pagination };
}

/**
 * List or search documents in Paperless-ngx with pagination, filtering, and sorting.
 * Tag, correspondent, and document type names are resolved server-side.
 *
 * With a non-empty `excludeIds` (the ids linked to any record, #2252, ADR-015 §7) the listing
 * hides those documents with exact paging: every page but the last is full and `totalItems`
 * counts only the remaining documents. Mechanism: one probe (`count` + `all`), the total from
 * `all` or from `id__in` counts, then one page call (an `id__in` fetch of the page's ids when
 * there is no full-text query and `all` is usable, else a single bounded over-fetch window).
 */
export async function listDocuments(
  baseUrl: string,
  token: string,
  query: PaperlessDocumentListQuery,
  filterTagName?: string | null,
  excludeIds: readonly number[] = [],
): Promise<PaperlessDocumentListResponse> {
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 25));

  if (excludeIds.length > 0) {
    const filterParams = await buildListParams(baseUrl, token, query, filterTagName);
    return listDocumentsExcluding(
      baseUrl,
      token,
      filterParams,
      page,
      pageSize,
      excludeIds,
      !!query.query,
    );
  }

  const params = new URLSearchParams();
  params.set('page', String(page));
  params.set('page_size', String(pageSize));
  await buildListParams(baseUrl, token, query, filterTagName, params);

  const path = `/api/documents/?${params.toString()}`;
  const raw = await fetchPaperless<RawPaperlessListResponse>(baseUrl, token, path);

  const documents = await enrichRawDocuments(baseUrl, token, raw.results);

  return {
    documents,
    pagination: {
      page,
      pageSize,
      totalItems: raw.count,
      totalPages: Math.ceil(raw.count / pageSize),
    },
  };
}

/**
 * The exact "hide linked" listing (see listDocuments). `params` carries the filters, the filter tag
 * and the ordering, but no paging.
 */
async function listDocumentsExcluding(
  baseUrl: string,
  token: string,
  params: URLSearchParams,
  page: number,
  pageSize: number,
  excludeIds: readonly number[],
  hasQuery: boolean,
): Promise<PaperlessDocumentListResponse> {
  const excluded = new Set(excludeIds);
  const offset = (page - 1) * pageSize;
  const withParams = (extra: Record<string, string>): string => {
    const p = new URLSearchParams(params);
    for (const [key, value] of Object.entries(extra)) p.set(key, value);
    return `/api/documents/?${p.toString()}`;
  };

  // 1. Probe: count and, when Paperless sends `all` (omitted by API version 10), the ids of the whole filtered result.
  const probe = await fetchPaperless<RawPaperlessListResponse>(
    baseUrl,
    token,
    withParams({ page: '1', page_size: '1' }),
  );
  const count = probe.count;
  const all = Array.isArray(probe.all) && probe.all.length === count ? probe.all : null;

  // 2. Exact total of unlinked documents in the result.
  let totalItems: number;
  if (all) {
    totalItems = all.filter((id) => !excluded.has(id)).length;
  } else {
    const chunks = chunkIds(excludeIds);
    const linkedCounts = await mapWithConcurrency(
      chunks,
      CHUNK_REQUEST_CONCURRENCY,
      async (chunk) => {
        const res = await fetchPaperless<RawPaperlessListResponse>(
          baseUrl,
          token,
          withParams({ id__in: chunk.join(','), page: '1', page_size: '1' }),
        );
        return res.count;
      },
    );
    totalItems = count - linkedCounts.reduce((sum, n) => sum + n, 0);
  }
  const linkedInResult = count - totalItems;
  const pagination = { page, pageSize, totalItems, totalPages: Math.ceil(totalItems / pageSize) };

  // 3. Past the end: nothing to fetch.
  if (offset >= totalItems) {
    return { documents: [], pagination };
  }

  // 4./5. The page itself.
  let rawPage: RawPaperlessDocument[];
  if (!hasQuery && all) {
    // `all` is in list order: slice the unlinked ids and fetch exactly those documents
    // (the filter tag is part of `params`, so it is enforced on this call too).
    const ids = all.filter((id) => !excluded.has(id)).slice(offset, offset + pageSize);
    const res = await fetchPaperless<RawPaperlessListResponse>(
      baseUrl,
      token,
      withParams({ id__in: ids.join(','), page: '1', page_size: String(ids.length) }),
    );
    rawPage = res.results;
  } else {
    // At most `linkedInResult` of the first `windowSize` results are linked, so the window
    // contains the requested page of unlinked documents.
    const windowSize = Math.min(count, offset + pageSize + linkedInResult);
    const res = await fetchPaperless<RawPaperlessListResponse>(
      baseUrl,
      token,
      withParams({ page: '1', page_size: String(windowSize), truncate_content: 'true' }),
    );
    rawPage = res.results.filter((d) => !excluded.has(d.id)).slice(offset, offset + pageSize);
  }

  const documents = await enrichRawDocuments(baseUrl, token, rawPage);
  return { documents, pagination };
}

/**
 * Fetch metadata for a single Paperless-ngx document (includes full text content).
 * When a filter tag is configured, a document without it is reported as NOT_FOUND.
 * @throws AppError('NOT_FOUND') if the document does not exist in Paperless-ngx
 */
export async function getDocument(
  baseUrl: string,
  token: string,
  id: number,
  filterTagName?: string | null,
): Promise<PaperlessDocument> {
  const filterTagId = await requireFilterTagId(baseUrl, token, filterTagName);
  const rawDoc = await fetchPaperless<RawPaperlessDocument>(
    baseUrl,
    token,
    `/api/documents/${id}/`,
  );
  assertCarriesFilterTag(rawDoc.tags ?? [], filterTagId);

  const tagsMap = await fetchTagsMap(baseUrl, token);
  const [correspondentName, documentTypeName] = await Promise.all([
    resolveCorrespondentName(baseUrl, token, rawDoc.correspondent),
    resolveDocumentTypeName(baseUrl, token, rawDoc.document_type),
  ]);

  return mapDocument(rawDoc, tagsMap, correspondentName, documentTypeName, true);
}

/**
 * Fetch metadata for multiple Paperless-ngx documents in two API calls.
 *
 * Uses the `id__in` filter (supported by Paperless-ngx's DocumentFilterSet — see
 * src/documents/filters.py: `"id": ["in", "exact"]`) to fetch all documents in one
 * request, combined with a single tag-list fetch. Unique correspondents and document
 * types are resolved once per batch.
 *
 * Documents that no longer exist in Paperless-ngx, or that lack the configured filter tag, are
 * simply absent from the returned map.
 *
 * @returns A map of paperless document ID → PaperlessDocument (content is null — list view)
 */
export async function getDocuments(
  baseUrl: string,
  token: string,
  ids: number[],
  filterTagName?: string | null,
  init?: { signal?: AbortSignal },
): Promise<Map<number, PaperlessDocument>> {
  if (ids.length === 0) return new Map();

  // Fail closed without failing the caller: when the configured tag cannot be resolved, return
  // no metadata at all (every document is treated as missing) so enrichment still degrades to null.
  let filterTagId: number | null = null;
  if (filterTagName) {
    filterTagId = await resolveFilterTagId(baseUrl, token, filterTagName, init);
    if (filterTagId === null) return new Map();
  }

  const params = new URLSearchParams();
  params.set('id__in', ids.join(','));
  params.set('page_size', String(ids.length));

  // Fetch tags and all documents in parallel — just 2 API calls regardless of N
  const [tagsMap, raw] = await Promise.all([
    fetchTagsMap(baseUrl, token, init),
    fetchPaperless<RawPaperlessListResponse>(
      baseUrl,
      token,
      `/api/documents/?${params.toString()}`,
      init,
    ),
  ]);

  // Documents without the configured tag are treated like missing ones (absent from the map).
  const presentDocs =
    filterTagId === null ? raw.results : raw.results.filter((d) => d.tags?.includes(filterTagId));

  // Resolve unique correspondents and document types in one pass
  const correspondentIds = new Set<number>();
  const documentTypeIds = new Set<number>();
  for (const doc of presentDocs) {
    if (doc.correspondent !== null) correspondentIds.add(doc.correspondent);
    if (doc.document_type !== null) documentTypeIds.add(doc.document_type);
  }

  const [correspondentEntries, documentTypeEntries] = await Promise.all([
    Promise.all(
      [...correspondentIds].map(async (id) => {
        const name = await resolveCorrespondentName(baseUrl, token, id, init);
        return [id, name] as [number, string | null];
      }),
    ),
    Promise.all(
      [...documentTypeIds].map(async (id) => {
        const name = await resolveDocumentTypeName(baseUrl, token, id, init);
        return [id, name] as [number, string | null];
      }),
    ),
  ]);

  const correspondentMap = new Map<number, string | null>(correspondentEntries);
  const documentTypeMap = new Map<number, string | null>(documentTypeEntries);

  const result = new Map<number, PaperlessDocument>();
  for (const rawDoc of presentDocs) {
    const correspondentName =
      rawDoc.correspondent !== null ? (correspondentMap.get(rawDoc.correspondent) ?? null) : null;
    const documentTypeName =
      rawDoc.document_type !== null ? (documentTypeMap.get(rawDoc.document_type) ?? null) : null;
    const doc = mapDocument(rawDoc, tagsMap, correspondentName, documentTypeName, false);
    result.set(doc.id, doc);
  }

  return result;
}

export interface UploadDocumentInput {
  buffer: Buffer;
  filename: string;
  title: string;
  filterTagName?: string;
  /** Extra Paperless tag ids (the filter tag is added to them, once). */
  tagIds?: number[];
  correspondentId?: number;
  documentTypeId?: number;
  signal?: AbortSignal;
}

/**
 * Upload a PDF to Paperless-ngx's consumption pipeline.
 * Returns the consumption task UUID (post_document does NOT return a document ID —
 * uploads process asynchronously; no document_link is created — Paperless is the archive of record).
 */
export async function uploadDocument(
  baseUrl: string,
  token: string,
  input: UploadDocumentInput,
): Promise<PaperlessUploadResponse> {
  // Fail closed: an untagged upload would be invisible in Cornerstone, so nothing is sent
  // to Paperless-ngx when the configured tag cannot be resolved.
  const tagId = await requireFilterTagId(baseUrl, token, input.filterTagName, {
    signal: input.signal,
  });

  const form = new FormData();
  form.append(
    'document',
    new Blob([new Uint8Array(input.buffer)], { type: 'application/pdf' }),
    input.filename,
  );
  form.append('title', input.title);
  const tagIds = new Set<number>(input.tagIds ?? []);
  if (tagId !== null) tagIds.add(tagId);
  for (const id of tagIds) {
    form.append('tags', String(id));
  }
  if (input.correspondentId !== undefined) {
    form.append('correspondent', String(input.correspondentId));
  }
  if (input.documentTypeId !== undefined) {
    form.append('document_type', String(input.documentTypeId));
  }

  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/documents/post_document/`, {
      method: 'POST',
      headers: makeHeaders(token),
      body: form,
      signal: input.signal,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new AppError('PAPERLESS_UNREACHABLE', 502, `Cannot connect to Paperless-ngx: ${message}`);
  }

  if (!response.ok) {
    throw new AppError('PAPERLESS_ERROR', 502, upstreamErrorMessage(response));
  }

  const taskId = await response.json();
  if (typeof taskId !== 'string') {
    throw new AppError(
      'PAPERLESS_ERROR',
      502,
      'Unexpected response from Paperless-ngx: taskId is not a string',
    );
  }
  return { taskId };
}

/**
 * Fetch a document's preview PDF as bytes for a server-built report (#2426). `redirect: 'error'`
 * keeps the request on the configured Paperless-ngx host; the body is read with a byte counter and
 * aborted as soon as it passes `maxBytes` (not only by `Content-Length`).
 * @throws AppError('NOT_FOUND') for a missing document
 * @throws AppError('PAYLOAD_TOO_LARGE') over `maxBytes`
 * @throws AppError('PAPERLESS_UNREACHABLE' | 'PAPERLESS_ERROR') otherwise
 */
export async function fetchDocumentPreviewBytes(
  baseUrl: string,
  token: string,
  id: number,
  options: { signal?: AbortSignal; maxBytes: number },
): Promise<Uint8Array> {
  const { signal, maxBytes } = options;
  let response: Response;
  try {
    // Deliberately no Accept header, as fetchBinary: the preview endpoint serves a PDF.
    response = await fetch(`${baseUrl}/api/documents/${id}/preview/`, {
      headers: { Authorization: `Token ${token}` },
      redirect: 'error',
      signal,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new AppError('PAPERLESS_UNREACHABLE', 502, `Cannot connect to Paperless-ngx: ${message}`);
  }

  if (response.status === 404) {
    throw new AppError('NOT_FOUND', 404, 'Document not found in Paperless-ngx');
  }
  if (!response.ok) {
    throw new AppError(
      'PAPERLESS_ERROR',
      502,
      `Paperless-ngx returned ${response.status}: ${response.statusText}`,
    );
  }

  const tooLarge = (): AppError =>
    new AppError('PAYLOAD_TOO_LARGE', 413, 'Document is larger than the report limit');
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    void response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }

  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new AppError('PAPERLESS_UNREACHABLE', 502, `Cannot connect to Paperless-ngx: ${message}`);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Check that the Paperless-ngx tag, correspondent and document-type ids of a report upload exist,
 * before anything is generated (#2426). One request per id, each limited to `timeoutMs`;
 * `signal` bounds the whole check.
 * @throws AppError('VALIDATION_ERROR', 400, …, { field, id }) for an id Paperless-ngx does not have
 * @throws AppError('PAPERLESS_UNREACHABLE' | 'PAPERLESS_ERROR') when Paperless-ngx cannot answer
 */
export async function assertPaperlessMetadataIds(
  baseUrl: string,
  token: string,
  ids: { tagIds?: number[]; correspondentId?: number; documentTypeId?: number },
  options: { signal?: AbortSignal; timeoutMs: number },
): Promise<void> {
  const checks: Array<{
    field: 'tags' | 'correspondent' | 'documentType';
    id: number;
    path: string;
  }> = [];
  for (const id of ids.tagIds ?? []) checks.push({ field: 'tags', id, path: `/api/tags/${id}/` });
  if (ids.correspondentId !== undefined) {
    checks.push({
      field: 'correspondent',
      id: ids.correspondentId,
      path: `/api/correspondents/${ids.correspondentId}/`,
    });
  }
  if (ids.documentTypeId !== undefined) {
    checks.push({
      field: 'documentType',
      id: ids.documentTypeId,
      path: `/api/document_types/${ids.documentTypeId}/`,
    });
  }

  for (const check of checks) {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${check.path}`, {
        headers: makeHeaders(token),
        redirect: 'error',
        signal: options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)])
          : AbortSignal.timeout(options.timeoutMs),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new AppError(
        'PAPERLESS_UNREACHABLE',
        502,
        `Cannot connect to Paperless-ngx: ${message}`,
      );
    }
    void response.body?.cancel().catch(() => undefined);
    if (response.status === 404) {
      throw new AppError(
        'VALIDATION_ERROR',
        400,
        `${check.field} ${check.id} does not exist in Paperless-ngx`,
        { field: check.field, id: check.id },
      );
    }
    if (!response.ok) {
      throw new AppError('PAPERLESS_ERROR', 502, upstreamErrorMessage(response));
    }
  }
}

/**
 * List all tags available in Paperless-ngx, sorted by ID ascending.
 */
export async function listTags(baseUrl: string, token: string): Promise<PaperlessTagListResponse> {
  const tagsMap = await fetchTagsMap(baseUrl, token);
  const tags = [...tagsMap.values()].sort((a, b) => a.id - b.id);
  return { tags };
}

/**
 * List all correspondents available in Paperless-ngx, sorted by ID ascending.
 * EPIC-18 Story #1679: Added for Paperless-first invoice creation workflow.
 */
export async function listCorrespondents(
  baseUrl: string,
  token: string,
): Promise<PaperlessCorrespondentListResponse> {
  interface RawPaperlessCorrespondent {
    id: number;
    name: string;
  }

  const data = await fetchPaperless<{ count: number; results: RawPaperlessCorrespondent[] }>(
    baseUrl,
    token,
    '/api/correspondents/?page_size=1000',
  );
  const correspondents = data.results
    .map((r) => ({ id: r.id, name: r.name }))
    .sort((a, b) => a.id - b.id);
  return { correspondents };
}

/**
 * List all document types available in Paperless-ngx, sorted by ID ascending (#2252).
 */
export async function listDocumentTypes(
  baseUrl: string,
  token: string,
): Promise<PaperlessDocumentTypeListResponse> {
  interface RawPaperlessDocumentType {
    id: number;
    name: string;
  }

  const data = await fetchPaperless<{ count: number; results: RawPaperlessDocumentType[] }>(
    baseUrl,
    token,
    '/api/document_types/?page_size=1000',
  );
  const documentTypes = data.results
    .map((r) => ({ id: r.id, name: r.name }))
    .sort((a, b) => a.id - b.id);
  return { documentTypes };
}
