import { VENDOR_SORT_FIELDS } from '@cornerstone/shared';
import type { VendorListQuery, VendorSortField } from '@cornerstone/shared';
import type { ObjectListQuery } from '../../components/ObjectList/types.js';

/** The server sorts of the Companies list: the grouping by trade replaces the Trade sort. */
export const COMPANY_SORTS = VENDOR_SORT_FIELDS.filter((field) => field !== 'trade');

export const COMPANY_DEFAULT_SORT: VendorSortField = 'name';

/** The group key of companies without a trade. */
export const NONE_KEY = '__none__';

/**
 * Stored column keys of the DataTable this list replaced → the new key (null drops it). The name
 * is the always-shown title now and the trade is the grouping; every other key is unchanged.
 */
export const COMPANY_LEGACY_COLUMN_KEYS: Readonly<Record<string, string | null>> = {
  name: null,
  trade: null,
};

function isCompanySort(value: string): value is VendorSortField {
  return (COMPANY_SORTS as readonly string[]).includes(value);
}

/**
 * The list query as API params: search, the trades whose name matched the search, and
 * the sort. Never includes page or pageSize.
 */
export function companiesListApiParams(
  query: ObjectListQuery,
  tradeIds: readonly string[],
): VendorListQuery {
  const params: VendorListQuery = {};
  if (query.q) params.q = query.q;
  if (tradeIds.length > 0) params.tradeIds = tradeIds.join(',');
  if (isCompanySort(query.sortBy)) {
    params.sortBy = query.sortBy;
    params.sortOrder = query.sortOrder;
  }
  return params;
}
