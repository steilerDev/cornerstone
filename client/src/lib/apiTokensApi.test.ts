import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import type { ApiTokenListResponse, CreateApiTokenResponse } from '@cornerstone/shared';
import { createApiToken, listApiTokens, revokeApiToken } from './apiTokensApi.js';

const TOKEN = {
  id: 'tok-1',
  name: 'Backup script',
  hint: 'ab12',
  createdAt: '2026-03-01T10:00:00.000Z',
  expiresAt: null,
  lastUsedAt: null,
  isExpired: false,
};

describe('apiTokensApi', () => {
  let mockFetch: jest.MockedFunction<typeof globalThis.fetch>;

  beforeEach(() => {
    mockFetch = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = mockFetch;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('listApiTokens', () => {
    it('sends GET /api/users/me/api-tokens and returns the tokens and the limit', async () => {
      const body: ApiTokenListResponse = { tokens: [TOKEN], limit: 20 };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => body,
      } as Response);

      const result = await listApiTokens();

      expect(mockFetch).toHaveBeenCalledWith('/api/users/me/api-tokens', expect.any(Object));
      expect(result).toEqual(body);
    });

    it('rejects when the server answers 500', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        json: async () => ({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }),
      } as Response);

      await expect(listApiTokens()).rejects.toThrow();
    });
  });

  describe('createApiToken', () => {
    it('sends POST with the name and the expiry as a JSON body and returns the secret once', async () => {
      const body: CreateApiTokenResponse = { token: TOKEN, secret: `cst_${'a'.repeat(64)}` };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => body,
      } as Response);

      const result = await createApiToken({ name: 'Backup script', expiresInDays: 30 });

      const [url, init] = mockFetch.mock.calls[0]!;
      expect(url).toBe('/api/users/me/api-tokens');
      expect(init).toMatchObject({ method: 'POST' });
      expect(JSON.parse(String((init as RequestInit).body))).toEqual({
        name: 'Backup script',
        expiresInDays: 30,
      });
      expect(result.secret).toBe(body.secret);
    });

    it('sends null for a token without expiry', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ token: TOKEN, secret: `cst_${'b'.repeat(64)}` }),
      } as Response);

      await createApiToken({ name: 'x', expiresInDays: null });

      const init = mockFetch.mock.calls[0]![1] as RequestInit;
      expect(JSON.parse(String(init.body))).toEqual({ name: 'x', expiresInDays: null });
    });

    it('rejects with the error code when the limit is reached (409)', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        statusText: 'Conflict',
        json: async () => ({
          error: { code: 'API_TOKEN_LIMIT_REACHED', message: 'limit', details: { limit: 20 } },
        }),
      } as Response);

      await expect(createApiToken({ name: 'x', expiresInDays: 90 })).rejects.toMatchObject({
        statusCode: 409,
        error: { code: 'API_TOKEN_LIMIT_REACHED' },
      });
    });
  });

  describe('revokeApiToken', () => {
    it('sends DELETE to the token URL and resolves without a body on 204', async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, status: 204 } as Response);

      await expect(revokeApiToken('tok-1')).resolves.toBeUndefined();

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/users/me/api-tokens/tok-1',
        expect.objectContaining({ method: 'DELETE' }),
      );
    });

    it('encodes the id into the path', async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, status: 204 } as Response);

      await revokeApiToken('a/b c');

      expect(mockFetch.mock.calls[0]![0]).toBe('/api/users/me/api-tokens/a%2Fb%20c');
    });

    it('rejects with status 404 when the token is gone', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: async () => ({ error: { code: 'NOT_FOUND', message: 'gone' } }),
      } as Response);

      await expect(revokeApiToken('tok-1')).rejects.toMatchObject({ statusCode: 404 });
    });
  });
});
