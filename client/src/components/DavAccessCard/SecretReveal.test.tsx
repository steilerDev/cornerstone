/**
 * @jest-environment jsdom
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import type { ComponentProps } from 'react';
import type * as SecretRevealTypes from './SecretReveal.js';

jest.unstable_mockModule('../../contexts/HouseNameContext.js', () => ({
  useEntriesLanguage: () => 'de',
}));

const SECRET = 'cst_0123456789abcdef';

let SecretReveal: typeof SecretRevealTypes.SecretReveal;
let onHide: jest.Mock<() => void>;
let onCopiedChange: jest.Mock<(copied: boolean) => void>;

function setup(props: Partial<ComponentProps<typeof SecretRevealTypes.SecretReveal>> = {}) {
  return render(
    <SecretReveal
      secret={SECRET}
      warning="Copy this token now."
      copyLabel="Copy"
      copiedLabel="Copied"
      hideLabel="Done"
      copyFailedMessage="Could not copy."
      onHide={onHide}
      onCopiedChange={onCopiedChange}
      testIdPrefix="t"
      {...props}
    />,
  );
}

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalExec = Object.getOwnPropertyDescriptor(document, 'execCommand');

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}

function stubExec(exec: (command: string) => boolean) {
  Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
}

beforeEach(async () => {
  onHide = jest.fn();
  onCopiedChange = jest.fn();
  stubClipboard(() => Promise.resolve());
  if (!SecretReveal) ({ SecretReveal } = await import('./SecretReveal.js'));
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (originalExec) Object.defineProperty(document, 'execCommand', originalExec);
  else Reflect.deleteProperty(document, 'execCommand');
});

describe('SecretReveal', () => {
  it('shows the warning in the live region and the secret outside it', () => {
    setup();
    const region = screen.getByTestId('t-token-panel').querySelector('[role="status"]');
    expect(region).toHaveAttribute('aria-atomic', 'true');
    expect(region).toHaveTextContent('Copy this token now.');
    expect(screen.getByTestId('t-token')).toHaveTextContent(SECRET);
    expect(region).not.toContainElement(screen.getByTestId('t-token'));
    expect(screen.getByTestId('t-token').closest('[role="status"], [aria-live]')).toBeNull();
    expect(region).not.toContainElement(screen.getByTestId('t-copy'));
    expect(region).not.toContainElement(screen.getByTestId('t-hide'));
  });

  it('does not put the secret in the accessible name or text of the status region', () => {
    setup({ heading: 'Backup script' });
    const region = screen.getByRole('status');
    expect(region).toHaveTextContent('Backup script');
    expect(region.textContent).not.toContain(SECRET);
  });

  it('shows the heading as user text with the entries language, and none when absent', () => {
    const { unmount } = setup({ heading: 'Backup script' });
    const heading = screen.getByText('Backup script');
    expect(heading).toHaveAttribute('lang', 'de');
    unmount();
    setup();
    expect(screen.queryByText('Backup script')).toBeNull();
  });

  it('calls onHide when Done is pressed', () => {
    setup();
    fireEvent.click(screen.getByTestId('t-hide'));
    expect(onHide).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('t-hide')).toHaveTextContent('Done');
  });

  it('copies through the async clipboard, shows Copied for 2 seconds and reports both changes', async () => {
    jest.useFakeTimers();
    const writeText = jest.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    stubClipboard(writeText);
    setup();

    await act(async () => {
      fireEvent.click(screen.getByTestId('t-copy'));
    });

    expect(writeText).toHaveBeenCalledWith(SECRET);
    expect(screen.getByTestId('t-copy')).toHaveTextContent('Copied');
    expect(onCopiedChange).toHaveBeenLastCalledWith(true);

    act(() => {
      jest.advanceTimersByTime(1999);
    });
    expect(screen.getByTestId('t-copy')).toHaveTextContent('Copied');
    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('t-copy')).toHaveTextContent('Copy');
    expect(screen.getByTestId('t-copy')).not.toHaveTextContent('Copied');
    expect(onCopiedChange).toHaveBeenLastCalledWith(false);
  });

  it('restarts the 2 second window when Copy is pressed again', async () => {
    jest.useFakeTimers();
    setup();
    await act(async () => {
      fireEvent.click(screen.getByTestId('t-copy'));
    });
    act(() => {
      jest.advanceTimersByTime(1500);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('t-copy'));
    });
    act(() => {
      jest.advanceTimersByTime(1500);
    });
    expect(screen.getByTestId('t-copy')).toHaveTextContent('Copied');
    act(() => {
      jest.advanceTimersByTime(500);
    });
    expect(screen.getByTestId('t-copy')).not.toHaveTextContent('Copied');
  });

  it('falls back to a textarea, removes it and returns focus to Copy', async () => {
    stubClipboard(() => Promise.reject(new Error('denied')));
    const exec = jest.fn<(command: string) => boolean>().mockReturnValue(true);
    stubExec(exec);
    let selectedValue = '';
    const select = jest.spyOn(HTMLTextAreaElement.prototype, 'select').mockImplementation(function (
      this: HTMLTextAreaElement,
    ) {
      selectedValue = this.value;
    });
    setup();
    screen.getByTestId('t-hide').focus();

    fireEvent.click(screen.getByTestId('t-copy'));

    await waitFor(() => expect(screen.getByTestId('t-copy')).toHaveTextContent('Copied'));
    expect(select).toHaveBeenCalled();
    expect(selectedValue).toBe(SECRET);
    expect(exec).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
    expect(screen.getByTestId('t-copy')).toHaveFocus();
    expect(screen.queryByText('Could not copy.')).toBeNull();
    expect(onCopiedChange).toHaveBeenCalledWith(true);
  });

  it('uses the textarea fallback when there is no async clipboard at all', async () => {
    Reflect.deleteProperty(navigator, 'clipboard');
    const exec = jest.fn<() => boolean>().mockReturnValue(true);
    stubExec(exec);
    setup();

    fireEvent.click(screen.getByTestId('t-copy'));

    await waitFor(() => expect(screen.getByTestId('t-copy')).toHaveTextContent('Copied'));
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('shows the error and no Copied when the fallback returns false', async () => {
    stubClipboard(() => Promise.reject(new Error('denied')));
    stubExec(() => false);
    setup();
    screen.getByTestId('t-hide').focus();

    fireEvent.click(screen.getByTestId('t-copy'));

    expect(await screen.findByText('Could not copy.')).toBeInTheDocument();
    expect(screen.getByTestId('t-copy')).toHaveTextContent('Copy');
    expect(screen.getByTestId('t-copy')).not.toHaveTextContent('Copied');
    expect(document.querySelector('textarea')).toBeNull();
    expect(screen.getByTestId('t-copy')).toHaveFocus();
    expect(onCopiedChange).not.toHaveBeenCalledWith(true);
  });

  it('shows the error and no Copied when the fallback throws, and removes the textarea', async () => {
    stubClipboard(() => Promise.reject(new Error('denied')));
    stubExec(() => {
      throw new Error('not allowed');
    });
    setup();

    fireEvent.click(screen.getByTestId('t-copy'));

    expect(await screen.findByText('Could not copy.')).toBeInTheDocument();
    expect(screen.getByTestId('t-copy')).not.toHaveTextContent('Copied');
    expect(document.querySelector('textarea')).toBeNull();
    expect(onCopiedChange).not.toHaveBeenCalled();
  });

  it('clears the error after a later copy succeeds', async () => {
    stubClipboard(() => Promise.reject(new Error('denied')));
    stubExec(() => false);
    setup();
    fireEvent.click(screen.getByTestId('t-copy'));
    await screen.findByText('Could not copy.');

    stubClipboard(() => Promise.resolve());
    fireEvent.click(screen.getByTestId('t-copy'));

    await waitFor(() => expect(screen.getByTestId('t-copy')).toHaveTextContent('Copied'));
    expect(screen.queryByText('Could not copy.')).toBeNull();
  });

  it('reports copied = false on unmount while Copied is showing, and its timer never fires', async () => {
    jest.useFakeTimers();
    const view = setup();
    await act(async () => {
      fireEvent.click(screen.getByTestId('t-copy'));
    });
    expect(onCopiedChange).toHaveBeenLastCalledWith(true);
    onCopiedChange.mockClear();

    view.unmount();

    expect(onCopiedChange).toHaveBeenCalledTimes(1);
    expect(onCopiedChange).toHaveBeenCalledWith(false);
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(onCopiedChange).toHaveBeenCalledTimes(1);
  });

  it('unmounts cleanly without an onCopiedChange handler', async () => {
    jest.useFakeTimers();
    const view = setup({ onCopiedChange: undefined });
    await act(async () => {
      fireEvent.click(screen.getByTestId('t-copy'));
    });
    expect(() => view.unmount()).not.toThrow();
  });

  it('removes the secret from the DOM once the host stops rendering it', () => {
    const view = setup();
    expect(screen.getByTestId('t-token')).toBeInTheDocument();
    view.unmount();
    expect(screen.queryByTestId('t-token')).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it('focuses the host-owned copy ref target (the Copy button)', () => {
    const copyRef = createRef<HTMLButtonElement>();
    setup({ copyRef });
    expect(copyRef.current).toBe(screen.getByTestId('t-copy'));
  });
});
