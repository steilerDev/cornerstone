/** Navigates the whole window to `url`; a module of its own so tests can mock it (jsdom cannot). */
export function assignLocation(url: string): void {
  window.location.assign(url);
}
