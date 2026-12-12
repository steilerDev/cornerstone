/**
 * @jest-environment jsdom
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { TradeListItem, VendorListItem } from '@cornerstone/shared';
import type * as VendorsApiTypes from '../../lib/vendorsApi.js';
import type * as ListModule from './useCompaniesList.js';

const mockFetchVendors = jest.fn<typeof VendorsApiTypes.fetchVendors>();
jest.unstable_mockModule('../../lib/vendorsApi.js', () => ({ fetchVendors: mockFetchVendors }));

let useCompaniesList: typeof ListModule.useCompaniesList;

const trade = (id: string, name: string, vendorCount: number): TradeListItem =>
  ({ id, name, translationKey: null, vendorCount }) as TradeListItem;
const TRADES = [
  trade('t-roof', 'Roofing', 5),
  trade('t-tile', 'Tiling', 4),
  trade('t-elec', 'Electrical', 3),
  trade('t-plum', 'Plumbing', 2),
  trade('t-wall', 'Walls', 1),
  trade('t-none', 'Unused', 0),
];
const displayName: ListModule.TradeDisplayName = (t) => t.name;

const company = (over: Partial<VendorListItem> = {}): VendorListItem =>
  ({
    id: 'c1',
    name: 'Sample Roofing Co',
    trade: null,
    phone: null,
    email: null,
    address: null,
    notes: null,
    createdBy: null,
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-03T00:00:00.000Z',
    ...over,
  }) as VendorListItem;

function response(vendors: VendorListItem[], scopeTotal = vendors.length) {
  return {
    vendors,
    pagination: { page: 1, pageSize: 100, totalItems: vendors.length, totalPages: 1 },
    scopeTotal,
  };
}

function setup(url = '/companies', options: Partial<ListModule.UseCompaniesListOptions> = {}) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[url]}>{children}</MemoryRouter>
  );
  return renderHook(() => useCompaniesList({ trades: TRADES, displayName, ...options }), {
    wrapper,
  });
}

async function loaded(result: { current: ListModule.UseCompaniesListResult }) {
  await waitFor(() => expect(result.current.list.totalItems).not.toBeNull());
}

beforeEach(async () => {
  if (!useCompaniesList) ({ useCompaniesList } = await import('./useCompaniesList.js'));
  mockFetchVendors.mockReset();
  mockFetchVendors.mockResolvedValue(response([company()], 12));
});

describe('fetchPage mapping', () => {
  it('requests the companies with the default sort, page and pageSize, and maps the response', async () => {
    const { result } = setup();
    await loaded(result);

    expect(mockFetchVendors.mock.calls[0]![0]).toEqual({
      sortBy: 'name',
      sortOrder: 'asc',
      page: 1,
      pageSize: 100,
    });
    expect(result.current.list.items.map((r) => r.id)).toEqual(['c1']);
    expect(result.current.list.totalItems).toBe(1);
    expect(result.current.list.meta).toEqual({ scopeTotal: 12 });
    expect(result.current.scopeTotal).toBe(12);
  });

  it('has no scope total before the first batch', () => {
    mockFetchVendors.mockReturnValue(new Promise(() => undefined));
    const { result } = setup();

    expect(result.current.scopeTotal).toBeNull();
  });

  it('sends the search and the trades whose name matches the search', async () => {
    const { result } = setup('/companies?q=ti&sortBy=still_to_pay&sortOrder=desc');
    await loaded(result);

    expect(mockFetchVendors.mock.calls[0]![0]).toMatchObject({
      q: 'ti',
      tradeIds: 't-tile',
      sortBy: 'still_to_pay',
      sortOrder: 'desc',
    });
  });

  it('drops the former tradeId param and sends no trade filter for it', async () => {
    const { result } = setup('/companies?tradeId=t-roof&group=trade');
    await loaded(result);

    expect(mockFetchVendors.mock.calls[0]![0]).not.toHaveProperty('tradeId');
    expect(result.current.list.group).toBe('trade');
  });

  it('loads every batch of more than 100 companies before the list renders', async () => {
    const many = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => company({ id: `c${from + i}`, name: `Co ${from + i}` }));
    mockFetchVendors.mockImplementation(async (params) => {
      const page = params?.page ?? 1;
      const all = 230;
      return {
        vendors: many((page - 1) * 100, Math.min(100, all - (page - 1) * 100)),
        pagination: { page, pageSize: 100, totalItems: all, totalPages: 3 },
        scopeTotal: all,
      };
    });
    const { result } = setup();
    await waitFor(() => expect(result.current.list.items).toHaveLength(230));

    expect(mockFetchVendors).toHaveBeenCalledTimes(3);
    expect(result.current.list.hasMore).toBe(false);
    expect(result.current.list.totalItems).toBe(230);
  });

  it('absorbs an old ?page=3&pageSize=10 URL without an error', async () => {
    const { result } = setup('/companies?page=3&pageSize=10');
    await loaded(result);

    expect(mockFetchVendors.mock.calls[0]![0]).toMatchObject({ page: 1, pageSize: 100 });
  });
});

describe('config', () => {
  it('has no chips, Group by, filters or Trade sort, and is always grouped by trade', async () => {
    const { result } = setup();
    await loaded(result);
    const { config } = result.current;

    expect(config.listKey).toBe('companies');
    expect(config.testIdPrefix).toBe('companies');
    expect(config.chips).toBeUndefined();
    expect(config.groupBy).toBeUndefined();
    expect(config.filters).toBeUndefined();
    expect(config.fixedGroup!.value).toBe('trade');
    expect(config.retiredParams).toEqual(['tradeId']);
    expect(config.sort.options.map((o) => o.value)).toEqual([
      'name',
      'still_to_pay',
      'last_on_site',
      'created_at',
      'updated_at',
    ]);
    expect(config.sort.defaultValue).toBe('name');
    expect(config.legacyColumnKeys).toEqual({ name: null, trade: null });
  });

  it('does not change the config when the trades change, so the list does not reload', async () => {
    const view = setup();
    await loaded(view.result);
    const before = view.result.current.config;

    view.rerender();

    expect(view.result.current.config).toBe(before);
  });

  it('groups by trade name with No trade last for a company without a trade', async () => {
    const { result } = setup();
    await loaded(result);
    const fixed = result.current.config.fixedGroup!;

    expect(fixed.last).toEqual(['__none__']);
    expect(fixed.groupOf(company({ trade: { id: 't-roof', name: 'Roofing' } as never }))).toEqual({
      key: 't-roof',
      label: 'Roofing',
    });
    expect(fixed.groupOf(company())).toEqual({ key: '__none__', label: 'No trade' });
  });

  it('labels the list', async () => {
    const { result } = setup();
    await loaded(result);
    const { labels } = result.current;

    expect(labels.title).toBe('Companies');
    expect(labels.search).toEqual(expect.any(String));
    expect(labels.resultCount(2)).toEqual(expect.stringContaining('2'));
    expect(labels.empty).toEqual(expect.any(String));
    expect(labels.noMatch).toEqual(expect.any(String));
    expect(labels.loadFailed).toEqual(expect.any(String));
  });

  it('keys rows by id, so one row can be updated in place', async () => {
    const { result } = setup();
    await loaded(result);

    act(() => result.current.list.updateItem('c1', (row) => ({ ...row, name: 'Renamed' })));

    expect(result.current.list.items[0]!.name).toBe('Renamed');
  });

  it('does not reload when only the trades change', async () => {
    const view = setup();
    await loaded(view.result);
    mockFetchVendors.mockClear();

    view.rerender();

    expect(mockFetchVendors).not.toHaveBeenCalled();
  });
});
