/** True for the `AbortError` a fetcher throws when the caller aborts (not for other failures). */
export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}
