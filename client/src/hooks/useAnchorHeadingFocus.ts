import { useEffect } from 'react';
import type { RefObject } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * Deep link: when the URL hash is `#<anchor>`, focus the heading and scroll it into view
 * (smooth unless the user prefers reduced motion).
 */
export function useAnchorHeadingFocus(
  anchor: string,
  headingRef: RefObject<HTMLElement | null>,
): void {
  const { hash } = useLocation();

  useEffect(() => {
    if (hash !== `#${anchor}`) return;
    // After focusPageHeadingWhenReady's first frame, so this focus wins.
    const frame = requestAnimationFrame(() => {
      const heading = headingRef.current;
      if (!heading) return;
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      heading.focus({ preventScroll: true });
      heading.scrollIntoView?.({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
    });
    return () => cancelAnimationFrame(frame);
  }, [hash, anchor, headingRef]);
}
