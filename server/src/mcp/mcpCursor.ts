import { createHash } from 'node:crypto';

export const TOOLS_PAGE_SIZE = 50;

/** Short hash of the visible tool names, in order: a cursor is valid only for the list it came from. */
export function visibleSetHash(names: readonly string[]): string {
  return createHash('sha256').update(names.join('\n')).digest('base64url').slice(0, 16);
}

export function encodeToolCursor(offset: number, hash: string): string {
  return Buffer.from(JSON.stringify({ o: offset, h: hash })).toString('base64url');
}

/** The offset, or null for any malformed, foreign or stale cursor. */
export function decodeToolCursor(cursor: string, hash: string, total: number): number | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const keys = Object.keys(parsed);
  if (keys.length !== 2 || !keys.includes('o') || !keys.includes('h')) return null;
  const { o, h } = parsed as { o: unknown; h: unknown };
  if (h !== hash || typeof o !== 'number' || !Number.isInteger(o)) return null;
  if (o <= 0 || o >= total || o % TOOLS_PAGE_SIZE !== 0) return null;
  return o;
}
