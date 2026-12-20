import { describe, it, expect } from '@jest/globals';
import { deriveToolName, TOOL_NAME_PATTERN } from './toolNames.js';

describe('deriveToolName', () => {
  // Pinned names: a changed algorithm renames every tool an agent already knows.
  it.each([
    ['GET', '/api/work-items', 'get_work_items'],
    ['GET', '/api/work-items/:id', 'get_work_items_by_id'],
    [
      'DELETE',
      '/api/vendors/:vendorId/invoices/:invoiceId/deposits/:id',
      'delete_vendors_invoices_deposits_by_id',
    ],
    ['POST', '/api/undo/:token', 'post_undo_by_id'],
    ['GET', '/api/diary-entries/filter-options', 'get_diary_entries_filter_options'],
  ])('derives %s %s as %s', (method, pattern, expected) => {
    expect(deriveToolName(method, pattern)).toBe(expected);
  });

  it('converts a camelCase literal segment to snake_case', () => {
    expect(deriveToolName('GET', '/api/fooBar')).toBe('get_foo_bar');
    expect(deriveToolName('GET', '/api/fooBar2Baz')).toBe('get_foo_bar2_baz');
  });

  it('lower-cases the method', () => {
    expect(deriveToolName('PATCH', '/api/areas/:id')).toBe('patch_areas_by_id');
  });

  it('ignores a trailing slash', () => {
    expect(deriveToolName('GET', '/api/work-items/')).toBe('get_work_items');
    expect(deriveToolName('GET', '/api/work-items/:id/')).toBe('get_work_items_by_id');
  });

  it('adds no _by_id when the pattern ends in a literal after a parameter', () => {
    expect(deriveToolName('GET', '/api/x/:id/y')).toBe('get_x_y');
  });

  it('drops every parameter segment and adds one _by_id for the last', () => {
    expect(deriveToolName('GET', '/api/a/:one/b/:two')).toBe('get_a_b_by_id');
    expect(deriveToolName('GET', '/api/a/:one/:two/b')).toBe('get_a_b');
  });

  it('derives a name from a pattern without segments after /api', () => {
    expect(deriveToolName('GET', '/api')).toBe('get');
  });

  it('does not validate: an over-long name is returned as is', () => {
    const name = deriveToolName('DELETE', `/api/${'segment-'.repeat(8)}end`);
    expect(name.length).toBeGreaterThan(48);
    expect(TOOL_NAME_PATTERN.test(name)).toBe(false);
  });
});

describe('TOOL_NAME_PATTERN', () => {
  it('accepts 1 to 48 lower-case letters, digits and underscores', () => {
    expect(TOOL_NAME_PATTERN.test('get_work_items_by_id')).toBe(true);
    expect(TOOL_NAME_PATTERN.test('a'.repeat(48))).toBe(true);
  });

  it.each(['', 'a'.repeat(49), 'Get_x', 'get-x', 'get x'])('rejects %j', (name) => {
    expect(TOOL_NAME_PATTERN.test(name)).toBe(false);
  });
});
