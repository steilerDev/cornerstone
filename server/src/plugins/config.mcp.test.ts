import { describe, it, expect } from '@jest/globals';
import { loadConfig } from './config.js';

describe('MCP_ENABLED config parsing', () => {
  it('is undefined when unset', () => {
    expect(loadConfig({}).mcpEnabled).toBeUndefined();
  });

  it.each([
    ['true', true],
    ['TRUE', true],
    ['True', true],
    ['false', false],
    ['FALSE', false],
    ['False', false],
  ])('parses %s as %s', (raw, expected) => {
    expect(loadConfig({ MCP_ENABLED: raw }).mcpEnabled).toBe(expected);
  });

  // Mutation caught: accepting yes/1 as truthy.
  it.each(['yes', '1', 'on', 'no'])('throws for %s and names the value', (raw) => {
    expect(() => loadConfig({ MCP_ENABLED: raw })).toThrow(
      `MCP_ENABLED must be 'true' or 'false', got: ${raw}`,
    );
  });
});
