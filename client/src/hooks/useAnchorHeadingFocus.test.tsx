/**
 * @jest-environment jsdom
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { act, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { useAnchorHeadingFocus } from './useAnchorHeadingFocus.js';

function Harness({ withHeading = true }: { withHeading?: boolean }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useAnchorHeadingFocus('account-api-access', ref);
  return withHeading ? (
    <h2 ref={ref} tabIndex={-1} data-testid="heading">
      API access
    </h2>
  ) : null;
}

function renderAt(entry: string, ui = <Harness />) {
  return render(<MemoryRouter initialEntries={[entry]}>{ui}</MemoryRouter>);
}

describe('useAnchorHeadingFocus', () => {
  let scrollIntoView: jest.Mock<(arg?: ScrollIntoViewOptions) => void>;
  let frames: Array<() => void>;
  let reduced: boolean;
  const originalMatchMedia = window.matchMedia;
  const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');

  beforeEach(() => {
    frames = [];
    reduced = false;
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      frames.push(() => cb(0));
      return frames.length;
    });
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation((id: number) => {
      frames[id - 1] = () => undefined;
    });
    scrollIntoView = jest.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    window.matchMedia = ((query: string) => ({
      matches: reduced && query.includes('reduce'),
    })) as unknown as typeof window.matchMedia;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    window.matchMedia = originalMatchMedia;
    if (originalScroll)
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });

  const flush = () => act(() => frames.splice(0).forEach((run) => run()));

  it('focuses the heading and scrolls smoothly when the hash matches', () => {
    renderAt('/settings/profile#account-api-access');
    flush();
    expect(screen.getByTestId('heading')).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
  });

  it('scrolls without animation when the user prefers reduced motion', () => {
    reduced = true;
    renderAt('/settings/profile#account-api-access');
    flush();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'auto' });
  });

  it('waits one animation frame before focusing', () => {
    renderAt('/settings/profile#account-api-access');
    expect(screen.getByTestId('heading')).not.toHaveFocus();
    flush();
    expect(screen.getByTestId('heading')).toHaveFocus();
  });

  it.each(['/settings/profile', '/settings/profile#other-anchor'])(
    'does nothing for %s',
    (entry) => {
      renderAt(entry);
      flush();
      expect(screen.getByTestId('heading')).not.toHaveFocus();
      expect(scrollIntoView).not.toHaveBeenCalled();
    },
  );

  it('does nothing when the heading is not mounted', () => {
    renderAt('/settings/profile#account-api-access', <Harness withHeading={false} />);
    expect(() => flush()).not.toThrow();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('cancels the pending frame on unmount', () => {
    const view = renderAt('/settings/profile#account-api-access');
    view.unmount();
    expect(window.cancelAnimationFrame).toHaveBeenCalled();
    flush();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('works when matchMedia is unavailable', () => {
    window.matchMedia = undefined as unknown as typeof window.matchMedia;
    renderAt('/settings/profile#account-api-access');
    flush();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
  });
});
