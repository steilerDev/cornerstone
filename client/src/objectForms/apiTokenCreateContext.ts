import { createContext } from 'react';
import type { CreateApiTokenResponse } from '@cornerstone/shared';

/**
 * Opens the New API token dialog in place; resolves with the created token and its one-time
 * secret, or null on cancel or when the page is left.
 */
export type RequestApiTokenCreate = (
  returnFocus?: HTMLElement | null,
) => Promise<CreateApiTokenResponse | null>;

export const ApiTokenCreateContext = createContext<RequestApiTokenCreate | null>(null);
