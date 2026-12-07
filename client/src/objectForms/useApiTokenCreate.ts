import { use, useCallback, useRef, useState } from 'react';
import { ApiTokenCreateContext } from './apiTokenCreateContext.js';
import type { RequestApiTokenCreate } from './apiTokenCreateContext.js';

export interface ApiTokenCreate {
  /** undefined outside an ApiTokenCreateProvider (unit tests): callers then hide the button. */
  readonly request: RequestApiTokenCreate | undefined;
  /** True while the dialog is open. */
  readonly isCreating: boolean;
}

/**
 * Opens the New API token form through `ApiTokenCreateProvider`; this module never imports
 * ObjectForm.
 */
export function useApiTokenCreate(): ApiTokenCreate {
  const provided = use(ApiTokenCreateContext);
  const [isCreating, setIsCreating] = useState(false);
  const providedRef = useRef(provided);
  providedRef.current = provided;

  const request = useCallback<RequestApiTokenCreate>(async (returnFocus) => {
    const open = providedRef.current;
    if (open === null) return null;
    setIsCreating(true);
    try {
      return await open(returnFocus);
    } finally {
      setIsCreating(false);
    }
  }, []);

  return { request: provided === null ? undefined : request, isCreating };
}
