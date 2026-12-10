/**
 * @jest-environment jsdom
 */
import { jest, describe, it, expect } from '@jest/globals';
import { render, screen, fireEvent } from '@testing-library/react';
import type { UploadStatusProps } from './UploadStatus.js';

// Real useFormatters needs a LocaleProvider; the panel only calls formatPercent.
jest.unstable_mockModule('../../lib/formatters.js', () => ({
  useFormatters: () => ({
    formatPercent: (value: number, digits = 2) => `${value.toFixed(digits)} %`,
  }),
}));

const { UploadStatus } = await import('./UploadStatus.js');

function props(overrides: Partial<UploadStatusProps> = {}): UploadStatusProps {
  return {
    fileName: 'house-backup-final.tar.gz',
    sizeLabel: '12.0 MB',
    phase: 'uploading',
    percent: 42,
    onCancel: jest.fn(),
    labels: { cancel: 'Cancel upload', checking: 'Checking the backup…' },
    ...overrides,
  };
}

function renderPanel(overrides: Partial<UploadStatusProps> = {}) {
  const p = props(overrides);
  const view = render(<UploadStatus {...p} />);
  return { ...view, p };
}

describe('UploadStatus', () => {
  describe('while uploading', () => {
    it('shows the file name and the formatted size', () => {
      renderPanel();
      expect(screen.getByText('house-backup-final.tar.gz')).toBeInTheDocument();
      expect(screen.getByText('12.0 MB')).toBeInTheDocument();
    });

    it('renders a determinate native progress element at the given percent', () => {
      renderPanel({ percent: 42 });
      const bar = screen.getByTestId('upload-status-progress') as HTMLProgressElement;
      expect(bar.tagName).toBe('PROGRESS');
      expect(bar.max).toBe(100);
      expect(bar.value).toBe(42);
      expect(bar).toHaveAttribute('value', '42');
    });

    it('names the progress bar by the name line (file name and size)', () => {
      renderPanel();
      const bar = screen.getByRole('progressbar', {
        name: 'house-backup-final.tar.gz 12.0 MB',
      });
      expect(bar).toBe(screen.getByTestId('upload-status-progress'));
    });

    it('shows the percent as aria-hidden text, so a screen reader is not told every step', () => {
      renderPanel({ percent: 42 });
      const text = screen.getByText('42 %');
      expect(text).toHaveAttribute('aria-hidden', 'true');
    });

    it('shows the percent at 0 and at 100', () => {
      const { rerender, p } = renderPanel({ percent: 0 });
      expect(screen.getByText('0 %')).toBeInTheDocument();
      rerender(<UploadStatus {...p} percent={100} />);
      expect(screen.getByText('100 %')).toBeInTheDocument();
    });

    it('shows no checking line', () => {
      renderPanel();
      expect(screen.queryByTestId('upload-status-checking')).not.toBeInTheDocument();
      expect(screen.queryByText('Checking the backup…')).not.toBeInTheDocument();
    });

    it('marks the phase on the panel', () => {
      renderPanel();
      expect(screen.getByTestId('upload-status')).toHaveAttribute('data-phase', 'uploading');
    });
  });

  describe('while the server checks the file', () => {
    it('renders an indeterminate progress element (no value attribute)', () => {
      renderPanel({ phase: 'checking', percent: 100 });
      const bar = screen.getByTestId('upload-status-progress');
      expect(bar).not.toHaveAttribute('value');
      expect(screen.getByRole('progressbar')).toBeInTheDocument();
    });

    it('shows the checking text and hides the percent', () => {
      renderPanel({ phase: 'checking', percent: 100 });
      expect(screen.getByTestId('upload-status-checking')).toHaveTextContent(
        'Checking the backup…',
      );
      expect(screen.queryByText('100 %')).not.toBeInTheDocument();
    });

    it('keeps Cancel available', () => {
      const { p } = renderPanel({ phase: 'checking' });
      const cancel = screen.getByRole('button', { name: 'Cancel upload' });
      expect(cancel).not.toBeDisabled();
      expect(cancel).not.toHaveAttribute('aria-disabled');
      fireEvent.click(cancel);
      expect(p.onCancel).toHaveBeenCalledTimes(1);
    });

    it('marks the phase on the panel', () => {
      renderPanel({ phase: 'checking' });
      expect(screen.getByTestId('upload-status')).toHaveAttribute('data-phase', 'checking');
    });
  });

  describe('Cancel', () => {
    it('calls onCancel once per click while uploading', () => {
      const { p } = renderPanel();
      fireEvent.click(screen.getByTestId('upload-status-cancel'));
      expect(p.onCancel).toHaveBeenCalledTimes(1);
    });

    it('is a plain button that does not submit a form', () => {
      renderPanel();
      expect(screen.getByRole('button', { name: 'Cancel upload' })).toHaveAttribute(
        'type',
        'button',
      );
    });
  });

  describe('live regions', () => {
    it('has no live region or alert of its own, in either phase', () => {
      const { rerender, p, container } = renderPanel();
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      rerender(<UploadStatus {...p} phase="checking" />);
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(container.querySelector('[aria-live]')).toBeNull();
    });
  });

  describe('test ids', () => {
    it('derives every test id from the default prefix', () => {
      renderPanel();
      expect(screen.getByTestId('upload-status')).toBeInTheDocument();
      expect(screen.getByTestId('upload-status-progress')).toBeInTheDocument();
      expect(screen.getByTestId('upload-status-cancel')).toBeInTheDocument();
    });

    it('derives every test id from a custom prefix', () => {
      renderPanel({ testIdPrefix: 'backup-upload-status', phase: 'checking' });
      expect(screen.getByTestId('backup-upload-status')).toBeInTheDocument();
      expect(screen.getByTestId('backup-upload-status-progress')).toBeInTheDocument();
      expect(screen.getByTestId('backup-upload-status-checking')).toBeInTheDocument();
      expect(screen.getByTestId('backup-upload-status-cancel')).toBeInTheDocument();
    });
  });

  describe('user text', () => {
    it('renders the file name as user text (wraps, never single-line ellipsised)', () => {
      renderPanel({ fileName: 'a-very-long-name-'.repeat(8) + '.tar.gz' });
      const name = screen.getByText(/a-very-long-name-/);
      expect(name.className).toContain('userText');
    });

    it('renders markup in a file name as text, not HTML', () => {
      renderPanel({ fileName: '<img src=x onerror=alert(1)>.tar.gz' });
      expect(screen.getByText('<img src=x onerror=alert(1)>.tar.gz')).toBeInTheDocument();
      expect(document.querySelector('img')).toBeNull();
    });
  });

  describe('two panels on one page', () => {
    it('gives each progress bar its own label id', () => {
      render(
        <>
          <UploadStatus {...props({ testIdPrefix: 'a' })} />
          <UploadStatus {...props({ testIdPrefix: 'b', fileName: 'other.tar.gz' })} />
        </>,
      );
      const a = screen.getByTestId('a-progress').getAttribute('aria-labelledby');
      const b = screen.getByTestId('b-progress').getAttribute('aria-labelledby');
      expect(a).toBeTruthy();
      expect(b).toBeTruthy();
      expect(a).not.toBe(b);
    });
  });
});
