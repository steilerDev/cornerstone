/** Unit tests of the tools/list cursor (#2424, ADR-043 §11): one valid form, every invalid one. */
import { describe, it, expect } from '@jest/globals';
import {
  decodeToolCursor,
  encodeToolCursor,
  TOOLS_PAGE_SIZE,
  visibleSetHash,
} from './mcpCursor.js';

const NAMES = ['a_tool', 'b_tool', 'c_tool'];
const HASH = visibleSetHash(NAMES);
const TOTAL = 207;
const raw = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('visibleSetHash', () => {
  it('is a stable 16-character base64url string', () => {
    expect(HASH).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(visibleSetHash([...NAMES])).toBe(HASH);
  });

  it('changes with the names and with their order', () => {
    expect(visibleSetHash(NAMES.slice(0, 2))).not.toBe(HASH);
    expect(visibleSetHash([...NAMES].reverse())).not.toBe(HASH);
  });
});

describe('tool cursors', () => {
  it('has a page size of 50', () => {
    expect(TOOLS_PAGE_SIZE).toBe(50);
  });

  it('round-trips an offset on a page boundary', () => {
    expect(decodeToolCursor(encodeToolCursor(50, HASH), HASH, TOTAL)).toBe(50);
    expect(decodeToolCursor(encodeToolCursor(200, HASH), HASH, TOTAL)).toBe(200);
  });

  it('encodes as base64url JSON with only the offset and the hash', () => {
    expect(JSON.parse(Buffer.from(encodeToolCursor(50, HASH), 'base64url').toString())).toEqual({
      o: 50,
      h: HASH,
    });
  });

  it.each([
    ['not base64 or JSON', '!!!not a cursor!!!'],
    ['an empty string', ''],
    ['base64 of non-JSON text', Buffer.from('hello').toString('base64url')],
    ['a JSON string', raw('50')],
    ['a JSON number', raw(50)],
    ['JSON null', raw(null)],
    ['a JSON array', raw([50, HASH])],
    ['an extra key', raw({ o: 50, h: HASH, x: 1 })],
    ['a missing offset', raw({ h: HASH })],
    ['a missing hash', raw({ o: 50 })],
    ['two keys with other names', raw({ a: 50, b: HASH })],
    ['a string offset', raw({ o: '50', h: HASH })],
    ['a fractional offset', raw({ o: 50.5, h: HASH })],
    ['a hash of another list', raw({ o: 50, h: visibleSetHash(['other']) })],
    ['a non-string hash', raw({ o: 50, h: 5 })],
    ['offset zero', raw({ o: 0, h: HASH })],
    ['a negative offset', raw({ o: -50, h: HASH })],
    ['an offset not on a page boundary', raw({ o: 51, h: HASH })],
    ['an offset at the end of the list', raw({ o: 200, h: HASH })],
    ['an offset beyond the end', raw({ o: 250, h: HASH })],
  ])('rejects %s', (_name, cursor) => {
    const total = cursor === raw({ o: 200, h: HASH }) ? 200 : TOTAL;
    expect(decodeToolCursor(cursor, HASH, total)).toBeNull();
  });
});
