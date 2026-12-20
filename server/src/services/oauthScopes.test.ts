import { describe, it, expect } from '@jest/globals';
import {
  parseScopeParam,
  normalizeScopes,
  formatScopes,
  parseStoredScopes,
  intersectScopes,
} from './oauthScopes.js';

describe('parseScopeParam', () => {
  it('gives [] for undefined, empty and blank', () => {
    expect(parseScopeParam(undefined)).toEqual([]);
    expect(parseScopeParam('')).toEqual([]);
    expect(parseScopeParam('   ')).toEqual([]);
  });

  it('parses and normalizes into canonical order, deduped', () => {
    expect(parseScopeParam('admin project')).toEqual(['project', 'admin']);
    expect(parseScopeParam('project project')).toEqual(['project']);
    expect(parseScopeParam('  project   admin ')).toEqual(['project', 'admin']);
  });

  // Mutation caught: silently dropping unknown scopes instead of rejecting.
  it("gives 'invalid' for any unknown value", () => {
    expect(parseScopeParam('project root')).toBe('invalid');
    expect(parseScopeParam('PROJECT')).toBe('invalid');
  });
});

describe('normalizeScopes / formatScopes', () => {
  it('orders and dedupes', () => {
    expect(normalizeScopes(['admin', 'project', 'admin'])).toEqual(['project', 'admin']);
    expect(normalizeScopes([])).toEqual([]);
  });

  it('formats with single spaces', () => {
    expect(formatScopes(['project', 'admin'])).toBe('project admin');
    expect(formatScopes([])).toBe('');
  });
});

describe('parseStoredScopes', () => {
  it('drops unknown values and blanks', () => {
    expect(parseStoredScopes('admin bogus project')).toEqual(['project', 'admin']);
    expect(parseStoredScopes('')).toEqual([]);
  });
});

describe('intersectScopes', () => {
  it('keeps only scopes in both, canonical order', () => {
    expect(intersectScopes(['project', 'admin'], ['admin'])).toEqual(['admin']);
    expect(intersectScopes(['admin', 'project'], ['project', 'admin'])).toEqual([
      'project',
      'admin',
    ]);
    expect(intersectScopes(['project'], ['admin'])).toEqual([]);
    expect(intersectScopes([], ['admin'])).toEqual([]);
  });
});
