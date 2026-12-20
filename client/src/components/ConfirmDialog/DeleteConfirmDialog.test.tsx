/**
 * @jest-environment jsdom
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type * as DeleteImpactApiTypes from '../../lib/deleteImpactApi.js';
import type * as DeleteConfirmDialogTypes from './DeleteConfirmDialog.js';

const mockFetch = jest.fn<typeof DeleteImpactApiTypes.fetchDeleteImpact>();
jest.unstable_mockModule('../../lib/deleteImpactApi.js', () => ({ fetchDeleteImpact: mockFetch }));

let DeleteConfirmDialog: typeof DeleteConfirmDialogTypes.DeleteConfirmDialog;
type Props = Parameters<typeof DeleteConfirmDialogTypes.DeleteConfirmDialog>[0];

beforeEach(async () => {
  mockFetch.mockReset();
  mockFetch.mockResolvedValue({
    entityType: 'area',
    id: '7',
    effects: [
      { kind: 'childAreas', count: 2 },
      { kind: 'photosLoseArea', count: 0 },
    ],
  });
  if (!DeleteConfirmDialog) ({ DeleteConfirmDialog } = await import('./DeleteConfirmDialog.js'));
});

afterEach(() => {
  delete document.documentElement.dataset.scrollLocked;
});

function props(overrides: Partial<Props> = {}): Props {
  return {
    entityType: 'area',
    id: 7,
    name: 'Sample Roof',
    busy: false,
    onConfirm: jest.fn(),
    onCancel: jest.fn(),
    testIdPrefix: 'sample-delete',
    ...overrides,
  };
}

describe('DeleteConfirmDialog', () => {
  it('is an alertdialog titled "Delete <name>?"', async () => {
    render(<DeleteConfirmDialog {...props()} />);
    expect(screen.getByRole('alertdialog', { name: 'Delete Sample Roof?' })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId('sample-delete-consequences')).toBeInTheDocument(),
    );
  });

  it('asks the server for the dry-run counts of the record and lists non-zero ones only', async () => {
    render(<DeleteConfirmDialog {...props()} />);
    const list = await screen.findByTestId('sample-delete-consequences');
    expect(mockFetch).toHaveBeenCalledWith('area', 7);
    expect(list.querySelectorAll('li')).toHaveLength(1);
    expect(list.querySelector('li')).toHaveTextContent('2');
  });

  it('shows a loading skeleton before the counts arrive', () => {
    mockFetch.mockReturnValue(new Promise(() => {}));
    render(<DeleteConfirmDialog {...props()} />);
    expect(screen.queryByTestId('sample-delete-consequences')).toBeNull();
    expect(screen.getByTestId('sample-delete-confirm')).toHaveAttribute('aria-disabled', 'true');
  });

  it('says the delete cannot be undone by default', async () => {
    render(<DeleteConfirmDialog {...props()} />);
    expect(screen.getByText("This can't be undone.")).toBeInTheDocument();
    await screen.findByTestId('sample-delete-consequences');
  });

  it('omits the irreversible note when irreversible is false', async () => {
    render(<DeleteConfirmDialog {...props({ irreversible: false })} />);
    await screen.findByTestId('sample-delete-consequences');
    expect(screen.queryByText("This can't be undone.")).toBeNull();
  });

  it('shows an error with Retry when the counts fail, and Retry refetches', async () => {
    mockFetch.mockRejectedValueOnce(new Error('boom'));
    render(<DeleteConfirmDialog {...props()} />);
    const retry = await screen.findByTestId('sample-delete-retry');
    fireEvent.click(retry);
    await screen.findByTestId('sample-delete-consequences');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('hides the Delete action once the delete was blocked', async () => {
    render(<DeleteConfirmDialog {...props({ blocked: true })} />);
    expect(screen.queryByTestId('sample-delete-confirm')).toBeNull();
    expect(screen.getByTestId('sample-delete-cancel')).toBeInTheDocument();
    await screen.findByTestId('sample-delete-consequences');
  });

  it('shows "Deleting…" and ignores clicks while busy', async () => {
    const onConfirm = jest.fn();
    render(<DeleteConfirmDialog {...props({ busy: true, onConfirm })} />);
    const confirm = screen.getByTestId('sample-delete-confirm');
    expect(confirm).toHaveTextContent('Deleting…');
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();
    await screen.findByTestId('sample-delete-consequences');
  });

  it('renders the error message passed by the host', async () => {
    render(<DeleteConfirmDialog {...props({ error: 'Could not delete.' })} />);
    expect(screen.getByText('Could not delete.')).toBeInTheDocument();
    await screen.findByTestId('sample-delete-consequences');
  });

  it('confirms once the counts have loaded', async () => {
    const onConfirm = jest.fn();
    render(<DeleteConfirmDialog {...props({ onConfirm })} />);
    await screen.findByTestId('sample-delete-consequences');
    fireEvent.click(screen.getByTestId('sample-delete-confirm'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('cancels from the Cancel button and from Escape', async () => {
    const onCancel = jest.fn();
    render(<DeleteConfirmDialog {...props({ onCancel })} />);
    await screen.findByTestId('sample-delete-consequences');
    fireEvent.click(screen.getByTestId('sample-delete-cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('focuses Cancel first', async () => {
    render(<DeleteConfirmDialog {...props()} />);
    expect(screen.getByTestId('sample-delete-cancel')).toHaveFocus();
    await screen.findByTestId('sample-delete-consequences');
  });

  describe('blockers (#2395, D3)', () => {
    const withBlockers = (count: number) =>
      mockFetch.mockResolvedValue({
        entityType: 'subsidy_program',
        id: 'sp-1',
        effects: [{ kind: 'purchasesUnlinked', count: 2 }],
        blockers: [{ kind: 'grantTasks', count }],
      });
    const blockedProps = (over: Partial<Props> = {}) =>
      props({ entityType: 'subsidy_program', id: 'sp-1', name: 'Sample grant', ...over });
    const PLURAL = 'This grant covers 3 tasks. Remove them on the Work tab first.';
    const SINGULAR = 'This grant covers 1 task. Remove it on the Work tab first.';

    it('names the plural count as the lead and as the hidden reason of the action', async () => {
      withBlockers(3);
      render(<DeleteConfirmDialog {...blockedProps()} />);
      const confirm = screen.getByTestId('sample-delete-confirm');
      await waitFor(() => expect(confirm).toHaveAttribute('aria-describedby'));

      const dialog = screen.getByRole('alertdialog');
      // The text appears twice: the visible lead and the visually hidden reason
      expect(within(dialog).getAllByText(PLURAL)).toHaveLength(2);
      expect(document.getElementById(confirm.getAttribute('aria-describedby')!)).toHaveTextContent(
        PLURAL,
      );
      expect(confirm).toHaveAttribute('aria-disabled', 'true');
    });

    it('uses the singular for one task', async () => {
      withBlockers(1);
      render(<DeleteConfirmDialog {...blockedProps()} />);
      await waitFor(() => expect(screen.getAllByText(SINGULAR)).toHaveLength(2));
    });

    it('does not confirm on a click, keeps the purchase count in the list, drops the irreversible line', async () => {
      withBlockers(3);
      const onConfirm = jest.fn();
      render(<DeleteConfirmDialog {...blockedProps({ onConfirm })} />);
      const list = await screen.findByTestId('sample-delete-consequences');

      fireEvent.click(screen.getByTestId('sample-delete-confirm'));

      expect(onConfirm).not.toHaveBeenCalled();
      expect(list.querySelectorAll('li')).toHaveLength(1);
      expect(list).toHaveTextContent('2');
      expect(screen.queryByText("This can't be undone.")).toBeNull();
    });

    it('stays blocked even when the host passes irreversible explicitly', async () => {
      withBlockers(3);
      render(<DeleteConfirmDialog {...blockedProps({ irreversible: true })} />);
      await screen.findByTestId('sample-delete-consequences');
      expect(screen.queryByText("This can't be undone.")).toBeNull();
    });

    it('shows no blocker text and an enabled action for a response without blockers', async () => {
      mockFetch.mockResolvedValue({ entityType: 'subsidy_program', id: 'sp-1', effects: [] });
      const onConfirm = jest.fn();
      render(<DeleteConfirmDialog {...blockedProps({ onConfirm })} />);
      const confirm = screen.getByTestId('sample-delete-confirm');
      await waitFor(() => expect(confirm).not.toHaveAttribute('aria-disabled'));

      expect(screen.queryByText(/Work tab first/)).toBeNull();
      expect(confirm).not.toHaveAttribute('aria-describedby');
      expect(screen.getByText("This can't be undone.")).toBeInTheDocument();
      fireEvent.click(confirm);
      expect(onConfirm).toHaveBeenCalledTimes(1);
    });
  });
});
