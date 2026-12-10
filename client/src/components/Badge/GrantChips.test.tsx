/**
 * @jest-environment jsdom
 */
/**
 * GrantChips (#2242, AC6, FB2): the grant chip of a task / purchase row.
 *
 * Mutations these tests catch: a fixed grant shown as a percentage (or vice versa); the "+n"
 * badge exposed to assistive tech (it must be aria-hidden); the sr-only text missing a grant
 * name; chips rendered for no grants; the first grant not shown.
 */
import { jest, describe, it, expect, beforeAll } from '@jest/globals';
import { render, screen } from '@testing-library/react';
import type { ItemGrantChip } from '@cornerstone/shared';
import type * as ChipsModule from './GrantChips.js';

jest.unstable_mockModule('../../contexts/LocaleContext.js', () => ({
  LocaleProvider: ({ children }: { children: unknown }) => children,
  useLocale: () => ({
    locale: 'en',
    resolvedLocale: 'en',
    currency: 'EUR',
    vatRate: 0.19,
    setLocale: jest.fn(),
    syncWithServer: jest.fn(),
  }),
}));

const pct = (
  id: string,
  name: string,
  rate: number,
  status: ItemGrantChip['status'] = 'approved',
): ItemGrantChip => ({
  id,
  name,
  reductionType: 'percentage',
  rate,
  status,
});

describe('GrantChips', () => {
  let GrantChips: typeof ChipsModule.GrantChips;

  beforeAll(async () => {
    ({ GrantChips } = await import('./GrantChips.js'));
  });

  it.each([undefined, []])('renders nothing for %j', (grants) => {
    const { container } = render(<GrantChips grants={grants} testId="g" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows one grant as "name · rate" with no +n badge', () => {
    render(<GrantChips grants={[pct('sp-1', 'Energy grant', 30)]} testId="g" />);

    expect(screen.getByTestId('g-first')).toHaveTextContent(/^Energy grant · 30\s?%$/);
    expect(screen.getByTestId('g-first')).toHaveAttribute(
      'title',
      expect.stringContaining('Energy grant'),
    );
    expect(screen.queryByTestId('g-more')).toBeNull();
  });

  it('shows a fractional rate with two decimals', () => {
    render(<GrantChips grants={[pct('sp-1', 'Low rate', 2.5)]} testId="g" />);
    expect(screen.getByTestId('g-first')).toHaveTextContent(/2[.,]50\s?%/);
  });

  it('shows a legacy fixed grant as the stored amount, not a percentage', () => {
    render(
      <GrantChips
        grants={[
          { id: 'sp-f', name: 'Fixed aid', reductionType: 'fixed', rate: 1500, status: 'approved' },
        ]}
        testId="g"
      />,
    );
    const text = screen.getByTestId('g-first').textContent ?? '';
    expect(text).toMatch(/Fixed aid · .*1,?500/);
    expect(text).not.toContain('%');
  });

  it('with 2+ grants: first chip, an aria-hidden "+n", and every name in screen-reader text', () => {
    render(
      <GrantChips
        grants={[pct('a', 'Alpha', 10), pct('b', 'Beta', 20), pct('c', 'Gamma', 30)]}
        testId="g"
      />,
    );

    expect(screen.getByTestId('g-first')).toHaveTextContent(/^Alpha/);
    const more = screen.getByTestId('g-more');
    expect(more).toHaveTextContent('+2');
    expect(more.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.getByText('Grants: Alpha, Beta, Gamma')).toBeInTheDocument();
  });

  describe('rejected grants (#2395, D5)', () => {
    it('a lone rejected grant shows its name without a rate, plus a Rejected badge of its own', () => {
      render(<GrantChips grants={[pct('r', 'Old grant', 30, 'rejected')]} testId="g" />);

      const first = screen.getByTestId('g-first');
      expect(first).toHaveTextContent(/^Old grant$/);
      expect(first.textContent).not.toMatch(/30|%/);
      expect(screen.getByTestId('g-rejected')).toHaveTextContent('Rejected');
      expect(screen.queryByTestId('g-more')).toBeNull();
    });

    it('a not-rejected first grant has no Rejected badge, even when a later one is rejected', () => {
      render(
        <GrantChips
          grants={[pct('a', 'Alpha', 10), pct('r', 'Old grant', 30, 'rejected')]}
          testId="g"
        />,
      );

      expect(screen.getByTestId('g-first')).toHaveTextContent(/^Alpha · 10\s?%$/);
      expect(screen.queryByTestId('g-rejected')).toBeNull();
      expect(screen.getByTestId('g-more')).toHaveTextContent('+1');
    });

    it('names a rejected grant with its status in the "+n" title and the screen-reader text', () => {
      render(
        <GrantChips
          grants={[pct('a', 'Alpha', 10), pct('r', 'Old grant', 30, 'rejected')]}
          testId="g"
        />,
      );

      expect(screen.getByTestId('g-more')).toHaveAttribute('title', 'Alpha, Old grant · Rejected');
      expect(screen.getByText('Grants: Alpha, Old grant · Rejected')).toBeInTheDocument();
    });

    it('two rejected grants: the first as a rejected chip, "+1", both named with their status', () => {
      render(
        <GrantChips
          grants={[pct('r1', 'Old one', 10, 'rejected'), pct('r2', 'Old two', 20, 'rejected')]}
          testId="g"
        />,
      );

      expect(screen.getByTestId('g-first')).toHaveTextContent(/^Old one$/);
      expect(screen.getByTestId('g-rejected')).toBeInTheDocument();
      expect(screen.getByTestId('g-more')).toHaveTextContent('+1');
      expect(screen.getByTestId('g-more')).toHaveAttribute(
        'title',
        'Old one · Rejected, Old two · Rejected',
      );
    });

    it('with no rejected grant the "+n" title is the plain name list and no badge shows', () => {
      render(<GrantChips grants={[pct('a', 'Alpha', 10), pct('b', 'Beta', 20)]} testId="g" />);

      expect(screen.getByTestId('g-more')).toHaveAttribute('title', 'Alpha, Beta');
      expect(screen.queryByTestId('g-rejected')).toBeNull();
    });
  });
});
