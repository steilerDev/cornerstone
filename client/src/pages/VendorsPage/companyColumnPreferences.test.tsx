/**
 * @jest-environment jsdom
 */
/**
 * A stored column preference of the old Companies list (with the Trade column) still loads (#2393):
 * the real COMPANY_LEGACY_COLUMN_KEYS applied by the real useColumnPreferences.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { renderHook } from '@testing-library/react';
import type * as UseColumnPreferencesModule from '../../hooks/useColumnPreferences.js';
import type * as CompaniesListUrlModule from './companiesListUrl.js';

const mockUsePreferences = jest.fn();
jest.unstable_mockModule('../../hooks/usePreferences.js', () => ({
  usePreferences: mockUsePreferences,
}));
jest.unstable_mockModule('../../components/Toast/ToastContext.js', () => ({
  useToast: () => ({ showToast: jest.fn(), dismissToast: jest.fn(), toasts: [] }),
}));

let useColumnPreferences: (typeof UseColumnPreferencesModule)['useColumnPreferences'];
let COMPANY_LEGACY_COLUMN_KEYS: (typeof CompaniesListUrlModule)['COMPANY_LEGACY_COLUMN_KEYS'];

const COLUMNS = [
  { key: 'phone', label: 'Phone', defaultVisible: true, render: () => '' },
  { key: 'stillToPay', label: 'Still to pay', defaultVisible: true, render: () => '' },
  { key: 'email', label: 'E-mail', defaultVisible: false, render: () => '' },
];

const stored = (value: unknown) => ({
  preferences: [
    {
      key: 'table.companies.columns',
      value: JSON.stringify(value),
      updatedAt: '2026-01-01T00:00:00Z',
    },
  ],
  isLoading: false,
  error: null,
  upsert: jest.fn(),
  remove: jest.fn(),
  refresh: jest.fn(),
});

const load = () =>
  renderHook(() =>
    useColumnPreferences('companies', COLUMNS, { legacyKeys: COMPANY_LEGACY_COLUMN_KEYS }),
  ).result;

beforeEach(async () => {
  ({ useColumnPreferences } = await import('../../hooks/useColumnPreferences.js'));
  ({ COMPANY_LEGACY_COLUMN_KEYS } = await import('./companiesListUrl.js'));
  mockUsePreferences.mockReset();
});

describe('stored Companies column preferences with the retired Name and Trade keys', () => {
  it('loads the plain visible-array format and drops name and trade', () => {
    mockUsePreferences.mockReturnValue(stored(['name', 'trade', 'phone', 'email']));

    const result = load();

    expect([...result.current.visibleColumns]).toEqual(['phone', 'email']);
    expect(result.current.columnOrder).toEqual(['phone', 'stillToPay', 'email']);
  });

  it('loads the { visible, order } format and drops trade from both lists', () => {
    mockUsePreferences.mockReturnValue(
      stored({
        visible: ['trade', 'stillToPay', 'phone'],
        order: ['trade', 'stillToPay', 'phone', 'email'],
      }),
    );

    const result = load();

    expect([...result.current.visibleColumns].sort()).toEqual(['phone', 'stillToPay']);
    expect(result.current.columnOrder).toEqual(['stillToPay', 'phone', 'email']);
    expect(result.current.visibleColumns.has('trade')).toBe(false);
  });
});
