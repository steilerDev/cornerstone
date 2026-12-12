import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { CreateApiTokenResponse } from '@cornerstone/shared';
import { ObjectForm } from '../components/ObjectForm/ObjectForm.js';
import { useAuth } from '../contexts/AuthContext.js';
import { useRealLocation } from '../navigation/realLocation.js';
import { useApiTokenFormSchema } from './apiTokenForm.js';
import { ApiTokenCreateContext } from './apiTokenCreateContext.js';
import type { RequestApiTokenCreate } from './apiTokenCreateContext.js';

interface PendingRequest {
  /** Where the card lives; the request is closed once the pathname differs. */
  readonly pathname: string;
  readonly returnFocus: HTMLElement | null;
  settled: boolean;
  readonly settle: (response: CreateApiTokenResponse | null) => void;
}

interface DialogProps {
  readonly returnFocus: HTMLElement | null;
  /** Reads the response saved by `submit` and clears it, then closes the request. */
  readonly onFinish: (response: CreateApiTokenResponse | null) => void;
}

function ApiTokenCreateDialog({ returnFocus, onFinish }: DialogProps) {
  // The secret sits in a ref between `submit` and `onCreated`; it is never put in state.
  const savedRef = useRef<CreateApiTokenResponse | null>(null);
  const schema = useApiTokenFormSchema({
    onSaved: (response) => {
      savedRef.current = response;
    },
  });
  const returnFocusRef = useRef<HTMLElement | null>(returnFocus);
  return (
    <ObjectForm
      schema={schema}
      onCreated={() => {
        const response = savedRef.current;
        savedRef.current = null;
        onFinish(response);
      }}
      onCancel={() => {
        savedRef.current = null;
        onFinish(null);
      }}
      returnFocusRef={returnFocusRef}
      testId="api-token-form"
    />
  );
}

/**
 * Lets the API access card open New API token in place (a dialog over the page) and get the
 * created token with its one-time secret back. Imported only by `App.tsx`, so ObjectForm stays
 * out of page closures; pages use `useApiTokenCreate`. It never navigates.
 */
export function ApiTokenCreateProvider({ children }: { readonly children: ReactNode }) {
  const { user } = useAuth();
  const { pathname } = useRealLocation();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const [pending, setPending] = useState<PendingRequest | null>(null);
  const pendingRef = useRef<PendingRequest | null>(null);

  const finish = useCallback((response: CreateApiTokenResponse | null) => {
    const current = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    current?.settle(response);
  }, []);

  // Leaving the page unmounts the card that asked, so the request is closed with null.
  const departed = pending !== null && pending.pathname !== pathname;
  useEffect(() => {
    if (!departed) return;
    const current = pendingRef.current;
    pendingRef.current = null;
    current?.settle(null);
  }, [departed]);

  const request = useCallback<RequestApiTokenCreate>((returnFocus) => {
    if (pendingRef.current !== null) return Promise.resolve(null);
    return new Promise<CreateApiTokenResponse | null>((resolve) => {
      const next: PendingRequest = {
        pathname: pathnameRef.current,
        returnFocus: returnFocus ?? null,
        settled: false,
        settle: (response) => {
          next.settled = true;
          resolve(response);
        },
      };
      pendingRef.current = next;
      setPending(next);
    });
  }, []);

  const open = pending !== null && !pending.settled && pending.pathname === pathname;

  return (
    <ApiTokenCreateContext value={user ? request : null}>
      {children}
      {user && open && <ApiTokenCreateDialog returnFocus={pending.returnFocus} onFinish={finish} />}
    </ApiTokenCreateContext>
  );
}

export default ApiTokenCreateProvider;
