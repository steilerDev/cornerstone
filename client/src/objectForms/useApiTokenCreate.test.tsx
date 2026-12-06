/**
 * @jest-environment jsdom
 */
import { describe, it, expect, jest } from '@jest/globals';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { CreateApiTokenResponse } from '@cornerstone/shared';
import { ApiTokenCreateContext } from './apiTokenCreateContext.js';
import type { RequestApiTokenCreate } from './apiTokenCreateContext.js';
import { useApiTokenCreate } from './useApiTokenCreate.js';

const RESPONSE: CreateApiTokenResponse = {
  token: {
    id: 'tok-1',
    name: 'Backup script',
    hint: 'ab12',
    createdAt: '2026-03-01T10:00:00.000Z',
    expiresAt: null,
    lastUsedAt: null,
    isExpired: false,
  },
  secret: `cst_${'d'.repeat(64)}`,
};

function withRequest(request: RequestApiTokenCreate | null) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <ApiTokenCreateContext value={request}>{children}</ApiTokenCreateContext>;
  };
}

describe('useApiTokenCreate', () => {
  it('has no request function and is not creating outside an ApiTokenCreateProvider', () => {
    const { result } = renderHook(() => useApiTokenCreate());

    expect(result.current.request).toBeUndefined();
    expect(result.current.isCreating).toBe(false);
  });

  it('has no request function while the provider context is null (signed out)', () => {
    const { result } = renderHook(() => useApiTokenCreate(), { wrapper: withRequest(null) });

    expect(result.current.request).toBeUndefined();
  });

  it('passes the opener to the provider and resolves the created token with its secret', async () => {
    const provided = jest.fn<RequestApiTokenCreate>().mockResolvedValue(RESPONSE);
    const { result } = renderHook(() => useApiTokenCreate(), { wrapper: withRequest(provided) });
    const opener = document.createElement('button');

    let resolved: CreateApiTokenResponse | null = null;
    await act(async () => {
      resolved = await result.current.request!(opener);
    });

    expect(provided.mock.calls[0]?.[0] === opener).toBe(true);
    expect(resolved).toBe(RESPONSE);
  });

  it('resolves null when the provider cancels', async () => {
    const provided = jest.fn<RequestApiTokenCreate>().mockResolvedValue(null);
    const { result } = renderHook(() => useApiTokenCreate(), { wrapper: withRequest(provided) });

    let resolved: CreateApiTokenResponse | null = RESPONSE;
    await act(async () => {
      resolved = await result.current.request!();
    });

    expect(provided).toHaveBeenCalledWith(undefined);
    expect(resolved).toBeNull();
  });

  it('isCreating is true while the dialog is open and false once it closes', async () => {
    let finish!: (response: CreateApiTokenResponse | null) => void;
    const provided = jest.fn<RequestApiTokenCreate>(
      () => new Promise<CreateApiTokenResponse | null>((resolve) => (finish = resolve)),
    );
    const { result } = renderHook(() => useApiTokenCreate(), { wrapper: withRequest(provided) });

    let pending!: Promise<CreateApiTokenResponse | null>;
    act(() => {
      pending = result.current.request!();
    });
    expect(result.current.isCreating).toBe(true);

    await act(async () => {
      finish(null);
      await pending;
    });
    expect(result.current.isCreating).toBe(false);
  });

  it('isCreating returns to false when the provider rejects', async () => {
    const provided = jest.fn<RequestApiTokenCreate>().mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useApiTokenCreate(), { wrapper: withRequest(provided) });

    await act(async () => {
      await result.current.request!().catch(() => undefined);
    });

    expect(result.current.isCreating).toBe(false);
  });

  it('keeps a stable request function across renders', () => {
    const provided = jest.fn<RequestApiTokenCreate>();
    const { result, rerender } = renderHook(() => useApiTokenCreate(), {
      wrapper: withRequest(provided),
    });
    const first = result.current.request;

    rerender();

    expect(result.current.request).toBe(first);
  });

  it('resolves null when the provider disappears after the request function was handed out', async () => {
    let current: RequestApiTokenCreate | null = jest.fn<RequestApiTokenCreate>();
    const Wrapper = ({ children }: { children: ReactNode }) => (
      <ApiTokenCreateContext value={current}>{children}</ApiTokenCreateContext>
    );
    const { result, rerender } = renderHook(() => useApiTokenCreate(), { wrapper: Wrapper });
    const request = result.current.request!;
    current = null;
    rerender();

    await expect(request()).resolves.toBeNull();
    expect(result.current.request).toBeUndefined();
  });
});
