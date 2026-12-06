import { describe, it, expect } from '@jest/globals';
import type { ObjectListQuery } from '../../components/ObjectList/types.js';
import {
  COMPANY_DEFAULT_SORT,
  COMPANY_LEGACY_COLUMN_KEYS,
  COMPANY_SORTS,
  NONE_KEY,
  companiesListApiParams,
} from './companiesListUrl.js';

function query(overrides: Partial<ObjectListQuery> = {}): ObjectListQuery {
  return {
    q: '',
    chip: 'all',
    searchingAll: false,
    serverGroup: null,
    sortBy: 'name',
    sortOrder: 'asc',
    isDefaultSort: true,
    filters: {},
    ...overrides,
  };
}

describe('companiesListApiParams', () => {
  it('sends the default sort for a bare list, never page or pageSize', () => {
    const params = companiesListApiParams(query(), []);

    expect(params).toEqual({ sortBy: 'name', sortOrder: 'asc' });
    expect(params).not.toHaveProperty('page');
    expect(params).not.toHaveProperty('pageSize');
  });

  it('sends the search and the trades whose name matched', () => {
    expect(companiesListApiParams(query({ q: 'tile' }), ['t-2', 't-3'])).toEqual({
      q: 'tile',
      tradeIds: 't-2,t-3',
      sortBy: 'name',
      sortOrder: 'asc',
    });
  });

  it('never sends a tradeId, whatever the chip says', () => {
    expect(companiesListApiParams(query({ chip: 't-1' }), [])).not.toHaveProperty('tradeId');
  });

  it('sends no tradeIds without a match', () => {
    expect(companiesListApiParams(query(), [])).not.toHaveProperty('tradeIds');
  });

  it('offers no Trade sort and never sends sortBy=trade', () => {
    expect(COMPANY_SORTS).not.toContain('trade');
    const params = companiesListApiParams(query({ sortBy: 'trade', sortOrder: 'desc' }), []);

    expect(params).not.toHaveProperty('sortBy');
    expect(params).not.toHaveProperty('sortOrder');
  });

  it.each(COMPANY_SORTS)('passes the %s sort through with its direction', (sortBy) => {
    expect(companiesListApiParams(query({ sortBy, sortOrder: 'desc' }), [])).toMatchObject({
      sortBy,
      sortOrder: 'desc',
    });
  });

  it('sends no sort for a sort the server does not know', () => {
    const params = companiesListApiParams(query({ sortBy: 'phone', sortOrder: 'desc' }), []);

    expect(params).not.toHaveProperty('sortBy');
    expect(params).not.toHaveProperty('sortOrder');
  });
});

describe('constants', () => {
  it('sorts by name by default and groups companies without a trade under one key', () => {
    expect(COMPANY_DEFAULT_SORT).toBe('name');
    expect(NONE_KEY).toBe('__none__');
  });

  it('drops the old Name and Trade column keys', () => {
    expect(COMPANY_LEGACY_COLUMN_KEYS).toEqual({ name: null, trade: null });
  });
});
