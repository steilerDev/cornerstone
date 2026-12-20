import { describe, it, expect } from '@jest/globals';
import { TOOL_CATALOG } from './toolCatalog.js';
import { defaultAnnotations } from './toolRegistry.js';
import type { ToolHints, ToolMethod } from './types.js';

const entries = Object.entries(TOOL_CATALOG);
const METHOD_ORDER = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

// Hand-written on purpose: a catalog change must fail a test, not silently move a route.
const ADMIN_KEYS = [
  'POST /api/users',
  'PATCH /api/users/:id',
  'DELETE /api/users/:id',
  'POST /api/users/:id/unlock',
  'POST /api/backups',
  'DELETE /api/backups/:filename',
  'POST /api/backups/:filename/restore',
];
const DESTRUCTIVE = [
  'POST /api/backups/:filename/restore',
  'POST /api/trades/:id/merge',
  'POST /api/undo/:token',
  'POST /api/source-reports/batches/:batchId/revert',
  'POST /api/invoices/:invoiceId/auto-itemize',
];
const READ_ONLY_POSTS = [
  'POST /api/schedule',
  'POST /api/invoices/auto-itemize/preview',
  'POST /api/invoices/auto-itemize/merge-lines',
  'POST /api/source-reports/generate-content',
];
const OPEN_WORLD = [
  // Paperless-ngx
  'GET /api/paperless/correspondents',
  'GET /api/paperless/document-types',
  'GET /api/paperless/documents',
  'GET /api/paperless/documents/:id',
  'GET /api/paperless/status',
  'GET /api/paperless/tags',
  // LLM
  'POST /api/invoices/:invoiceId/auto-itemize',
  'POST /api/invoices/auto-itemize/preview',
  'POST /api/invoices/auto-itemize/merge-lines',
  'POST /api/source-reports/generate-content',
  // files the report in Paperless-ngx (#2426)
  'POST /api/source-reports/paperless-upload',
  // search and links that call Paperless-ngx
  'GET /api/search',
  'GET /api/document-links',
  // source report listing (corrected against the spec appendix: the code is right)
  'GET /api/source-reports',
];

const keysWith = (pick: (hints: ToolHints) => boolean): string[] =>
  entries.filter(([, e]) => e.hints && pick(e.hints)).map(([key]) => key);

describe('TOOL_CATALOG', () => {
  it('has 208 entries and is frozen', () => {
    expect(entries).toHaveLength(208);
    expect(Object.isFrozen(TOOL_CATALOG)).toBe(true);
  });

  describe('summaries', () => {
    it.each(entries)('%s has a valid summary', (key, entry) => {
      const s = entry.summary;
      expect(typeof s).toBe('string');
      expect([key, /[\r\n]/.test(s)]).toEqual([key, false]);
      expect([key, /^[A-Z]/.test(s)]).toEqual([key, true]);
      expect([key, s.length >= 8 && s.length <= 100]).toEqual([key, true]);
      expect([key, s.endsWith('.')]).toEqual([key, false]);
      expect([key, s.includes('TODO')]).toEqual([key, false]);
    });
  });

  describe('keys', () => {
    it('are METHOD /api/path without a trailing slash', () => {
      for (const [key] of entries) {
        expect([key, /^(GET|POST|PUT|PATCH|DELETE) \/api\/\S+$/.test(key)]).toEqual([key, true]);
        expect([key, key.endsWith('/')]).toEqual([key, false]);
      }
    });

    it('are ordered by pattern, then by method (GET, POST, PUT, PATCH, DELETE)', () => {
      const parsed = entries.map(([key]) => {
        const [method, pattern] = key.split(' ') as [string, string];
        return { key, method, pattern };
      });
      const sorted = [...parsed].sort((a, b) =>
        a.pattern < b.pattern
          ? -1
          : a.pattern > b.pattern
            ? 1
            : METHOD_ORDER.indexOf(a.method) - METHOD_ORDER.indexOf(b.method),
      );
      expect(parsed.map((p) => p.key)).toEqual(sorted.map((p) => p.key));
    });
  });

  it('carries the admin scope on exactly the 7 admin routes', () => {
    const scoped = entries.filter(([, e]) => e.scope !== undefined).map(([key]) => key);
    expect(scoped.sort()).toEqual([...ADMIN_KEYS].sort());
    for (const [key, entry] of entries) {
      if (entry.scope !== undefined) expect([key, entry.scope]).toEqual([key, 'admin']);
    }
  });

  describe('hints', () => {
    // Mutation caught: a redundant hint hides which routes really differ from the default.
    it('never repeat the method default', () => {
      const redundant: string[] = [];
      for (const [key, entry] of entries) {
        const method = key.split(' ')[0] as ToolMethod;
        const defaults = defaultAnnotations(method) as unknown as Record<string, boolean>;
        for (const [hint, value] of Object.entries(entry.hints ?? {})) {
          if (defaults[hint] === value) redundant.push(`${key} ${hint}`);
        }
      }
      expect(redundant).toEqual([]);
    });

    it('never set readOnlyHint false on a GET', () => {
      const wrong = entries.filter(
        ([key, e]) => key.startsWith('GET ') && e.hints?.readOnlyHint === false,
      );
      expect(wrong).toEqual([]);
    });

    it('never combine read-only with destructive', () => {
      expect(keysWith((h) => h.readOnlyHint === true && h.destructiveHint === true)).toEqual([]);
    });

    it('mark the 5 destructive POSTs', () => {
      expect(keysWith((h) => h.destructiveHint === true).sort()).toEqual([...DESTRUCTIVE].sort());
    });

    it('mark the 4 read-only POSTs', () => {
      expect(
        keysWith((h) => h.readOnlyHint === true)
          .filter((key) => key.startsWith('POST '))
          .sort(),
      ).toEqual([...READ_ONLY_POSTS].sort());
    });

    it('mark the open-world routes', () => {
      expect(keysWith((h) => h.openWorldHint === true).sort()).toEqual([...OPEN_WORLD].sort());
    });

    it('mark POST /api/subsidy-programs/:id/items as idempotent', () => {
      expect(keysWith((h) => h.idempotentHint === true)).toEqual([
        'POST /api/subsidy-programs/:id/items',
      ]);
    });

    it('only use the four MCP hint names with boolean values', () => {
      const allowed = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'];
      for (const [key, entry] of entries) {
        for (const [hint, value] of Object.entries(entry.hints ?? {})) {
          expect([key, hint, allowed.includes(hint)]).toEqual([key, hint, true]);
          expect(typeof value).toBe('boolean');
        }
      }
    });
  });

  describe('POST /api/source-reports/paperless-upload (#2426)', () => {
    const entry = TOOL_CATALOG['POST /api/source-reports/paperless-upload'];

    it('is described as filing a new PDF on every call without marking invoices submitted', () => {
      expect(entry?.summary).toBe(
        'File a bank report as new PDFs in Paperless-ngx on every call; does not mark invoices submitted',
      );
    });

    it('is open-world only: not read-only, not destructive, not idempotent', () => {
      expect(entry?.hints).toEqual({ openWorldHint: true });
    });
  });

  describe('input', () => {
    it('is "none" or an object schema with properties', () => {
      for (const [key, entry] of entries) {
        if (entry.input === undefined || entry.input === 'none') continue;
        expect([key, entry.input.type]).toEqual([key, 'object']);
        expect([key, typeof entry.input.properties]).toEqual([key, 'object']);
      }
    });

    it('is "none" on 109 routes (the schema-less ones) and no hand-written schema today', () => {
      expect(entries.filter(([, e]) => e.input === 'none')).toHaveLength(109);
      expect(entries.filter(([, e]) => typeof e.input === 'object')).toHaveLength(0);
    });
  });
});
