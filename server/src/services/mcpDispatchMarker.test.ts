import { describe, it, expect } from '@jest/globals';
import { createDispatchMarker, MCP_DISPATCH_HEADER } from './mcpDispatchMarker.js';

describe('createDispatchMarker', () => {
  it('uses the dispatch header name and a 64-char hex value', () => {
    const marker = createDispatchMarker();
    expect(marker.header).toBe(MCP_DISPATCH_HEADER);
    expect(marker.header).toBe('x-cornerstone-mcp-dispatch');
    expect(marker.value).toMatch(/^[0-9a-f]{64}$/);
  });

  // Mutation caught: a constant (per-process static) value.
  it('differs per instance', () => {
    expect(createDispatchMarker().value).not.toBe(createDispatchMarker().value);
  });

  it('matches its own value', () => {
    const marker = createDispatchMarker();
    expect(marker.matches(marker.value)).toBe(true);
  });

  it('matches only its own value, not another instance', () => {
    const a = createDispatchMarker();
    const b = createDispatchMarker();
    expect(a.matches(b.value)).toBe(false);
  });

  // Mutation caught: dropping the typeof / length guards (would throw or accept).
  it('refuses undefined, arrays, other lengths and a wrong same-length value', () => {
    const marker = createDispatchMarker();
    expect(marker.matches(undefined)).toBe(false);
    expect(marker.matches([marker.value])).toBe(false);
    expect(marker.matches('')).toBe(false);
    expect(marker.matches(marker.value.slice(1))).toBe(false);
    expect(marker.matches(marker.value + 'a')).toBe(false);
    const wrong = (marker.value[0] === 'a' ? 'b' : 'a') + marker.value.slice(1);
    expect(marker.matches(wrong)).toBe(false);
  });
});
