/**
 * @jest-environment jsdom
 */
/**
 * GrantEligibilitySection with the REAL EntityMultiPicker and EntityPicker (#2395, D1, AC 1.x).
 * Only the API modules are mocked. The sibling test stubs the picker, which is what hid the
 * defect that the grant form listed purchase categories instead of cost categories.
 *
 * Mutations these tests catch: the picker listing purchase categories (or calling that API);
 * a "New category" row for unknown text; "No category" alone not saved as the flag with an
 * empty id list; stored categories not shown as named chips.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SubsidyProgram, UpdateSubsidyProgramRequest } from '@cornerstone/shared';
import type * as BudgetCategoriesApiTypes from '../../lib/budgetCategoriesApi.js';
import type * as HouseholdCategoriesApiTypes from '../../lib/householdItemCategoriesApi.js';
import type * as SectionModule from './GrantEligibilitySection.js';

const mockUpdate = jest.fn<(id: string, body: UpdateSubsidyProgramRequest) => Promise<unknown>>();
const mockFetchBudgetCategories = jest.fn<typeof BudgetCategoriesApiTypes.fetchBudgetCategories>();
const mockFetchPurchaseCategories =
  jest.fn<typeof HouseholdCategoriesApiTypes.fetchHouseholdItemCategories>();

jest.unstable_mockModule('../../lib/subsidyProgramsApi.js', () => ({
  updateSubsidyProgram: mockUpdate,
  createSubsidyProgram: jest.fn(),
  fetchSubsidyPrograms: jest.fn(),
}));
jest.unstable_mockModule('../../lib/budgetCategoriesApi.js', () => ({
  fetchBudgetCategories: mockFetchBudgetCategories,
}));
jest.unstable_mockModule('../../lib/householdItemCategoriesApi.js', () => ({
  fetchHouseholdItemCategories: mockFetchPurchaseCategories,
}));
jest.unstable_mockModule('../../contexts/LocaleContext.js', () => {
  const localeValue = {
    locale: 'en',
    resolvedLocale: 'en',
    currency: 'EUR',
    vatRate: 0.19,
    setLocale: jest.fn(),
    syncWithServer: jest.fn(),
  };
  return {
    LocaleProvider: ({ children }: { children: unknown }) => children,
    useLocale: () => localeValue,
  };
});

const grant = (over: Partial<SubsidyProgram> = {}): SubsidyProgram =>
  ({
    id: 'sp-1',
    name: 'Energy grant',
    eligibility: null,
    includesNoCategoryItems: false,
    applicableCategories: [],
    ...over,
  }) as unknown as SubsidyProgram;

describe('GrantEligibilitySection with the real category picker', () => {
  let Section: typeof SectionModule.GrantEligibilitySection;
  const onSaved = jest.fn<() => Promise<unknown>>();

  beforeEach(async () => {
    mockUpdate.mockReset().mockResolvedValue({});
    onSaved.mockReset().mockResolvedValue(undefined);
    mockFetchBudgetCategories.mockReset().mockResolvedValue({
      categories: [
        { id: 'bc-1', name: 'Windows', translationKey: null },
        { id: 'bc-2', name: 'Insulation', translationKey: null },
      ],
    } as never);
    // Purchase categories: must never show up in a grant's cost-category picker
    mockFetchPurchaseCategories.mockReset().mockResolvedValue({
      categories: [{ id: 'hic-1', name: 'Furniture', translationKey: null }],
    } as never);
    if (!Section)
      ({ GrantEligibilitySection: Section } = await import('./GrantEligibilitySection.js'));
  });

  const startEdit = async (user: ReturnType<typeof userEvent.setup>) =>
    user.click(await screen.findByTestId('grant-eligibility-edit'));
  const picker = () => screen.getByLabelText('Cost categories');
  const optionNames = async () =>
    (await screen.findAllByRole('option')).map((option) => option.textContent);

  it('offers "No category" plus the cost categories, and never the purchase categories', async () => {
    const user = userEvent.setup();
    render(<Section grant={grant()} onSaved={onSaved} />);
    await startEdit(user);

    await user.click(picker());

    expect(await optionNames()).toEqual(['No category', 'Windows', 'Insulation']);
    expect(mockFetchBudgetCategories).toHaveBeenCalled();
    expect(mockFetchPurchaseCategories).not.toHaveBeenCalled();
  });

  it('offers no "New category" row for text that matches nothing', async () => {
    const user = userEvent.setup();
    render(<Section grant={grant()} onSaved={onSaved} />);
    await startEdit(user);

    await user.type(picker(), 'Brand new cost');
    await waitFor(() => expect(mockFetchBudgetCategories).toHaveBeenCalled());
    // Only the special "No category" row is left: no create row follows the typed text
    await waitFor(async () => expect(await optionNames()).toEqual(['No category']));

    expect(screen.queryByRole('option', { name: /New category|Brand new cost/ })).toBeNull();
  });

  it('"No category" alone saves the flag with an empty category list, and the card reads it back', async () => {
    const user = userEvent.setup();
    render(<Section grant={grant()} onSaved={onSaved} />);
    await startEdit(user);

    await user.click(picker());
    await user.click(await screen.findByRole('option', { name: 'No category' }));
    await user.click(screen.getByTestId('grant-eligibility-save'));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate).toHaveBeenCalledWith('sp-1', {
      categoryIds: [],
      includesNoCategoryItems: true,
      eligibility: null,
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it('shows the stored categories as named chips and sends them back with the flag when "No category" is added', async () => {
    const user = userEvent.setup();
    render(
      <Section
        grant={grant({
          applicableCategories: [{ id: 'bc-1', name: 'Windows', translationKey: null }] as never,
        })}
        onSaved={onSaved}
      />,
    );
    await startEdit(user);

    const chips = screen.getByTestId('grant-field-categories');
    expect(within(chips).getByText('Windows')).toBeInTheDocument();

    await user.click(picker());
    await user.click(await screen.findByRole('option', { name: 'No category' }));
    await user.click(screen.getByTestId('grant-eligibility-save'));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    expect(mockUpdate.mock.calls[0]![1]).toMatchObject({
      categoryIds: ['bc-1'],
      includesNoCategoryItems: true,
    });
  });

  it('reopens a flag-only grant with one "No category" chip and no named chip', async () => {
    const user = userEvent.setup();
    render(<Section grant={grant({ includesNoCategoryItems: true })} onSaved={onSaved} />);
    await startEdit(user);

    const chips = screen.getByTestId('grant-field-categories');
    expect(within(chips).getByText('No category')).toBeInTheDocument();
    expect(within(chips).queryByText('Windows')).toBeNull();
  });
});
