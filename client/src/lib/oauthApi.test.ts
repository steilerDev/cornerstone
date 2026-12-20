import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import type { OAuthGrantListResponse } from '@cornerstone/shared';
import {
  decideAuthorizationRequest,
  getAuthorizationRequest,
  listOAuthGrants,
  revokeOAuthGrant,
} from './oauthApi.js';

const ID = `csq_${'a'.repeat(64)}`;

describe('oauthApi', () => {
  let mockFetch: jest.MockedFunction<typeof globalThis.fetch>;

  beforeEach(() => {
    mockFetch = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = mockFetch;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const ok = (body?: unknown, status = 200) =>
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status,
      json: async () => body,
    } as Response);

  const call = () => {
    const [url, init] = mockFetch.mock.calls[0]!;
    return { url, init: init as RequestInit };
  };

  it('getAuthorizationRequest sends GET with the id URL-encoded', async () => {
    ok({ id: ID });
    await expect(getAuthorizationRequest(ID)).resolves.toEqual({ id: ID });
    expect(call().url).toBe(`/api/oauth/authorization-requests/${ID}`);
    expect(call().init.method ?? 'GET').toBe('GET');
  });

  it('encodes a request id so it cannot change the path', async () => {
    ok({});
    await getAuthorizationRequest('a/b?c#d');
    expect(call().url).toBe('/api/oauth/authorization-requests/a%2Fb%3Fc%23d');
  });

  it('decideAuthorizationRequest POSTs the decision body as JSON to the decision path', async () => {
    ok({ redirectUrl: 'http://127.0.0.1:53682/cb?code=x' });
    const result = await decideAuthorizationRequest(ID, { decision: 'allow', scopes: ['project'] });
    expect(result).toEqual({ redirectUrl: 'http://127.0.0.1:53682/cb?code=x' });
    expect(call().url).toBe(`/api/oauth/authorization-requests/${ID}/decision`);
    expect(call().init.method).toBe('POST');
    expect(JSON.parse(call().init.body as string)).toEqual({
      decision: 'allow',
      scopes: ['project'],
    });
  });

  it('decideAuthorizationRequest sends a deny without a scopes key', async () => {
    ok({ redirectUrl: 'x' });
    await decideAuthorizationRequest(ID, { decision: 'deny' });
    expect(JSON.parse(call().init.body as string)).toEqual({ decision: 'deny' });
  });

  it('encodes the id in the decision path', async () => {
    ok({ redirectUrl: 'x' });
    await decideAuthorizationRequest('x/y', { decision: 'deny' });
    expect(call().url).toBe('/api/oauth/authorization-requests/x%2Fy/decision');
  });

  it('listOAuthGrants sends GET /api/users/me/oauth-grants', async () => {
    const body: OAuthGrantListResponse = { grants: [], limit: 20, mcpUrl: null };
    ok(body);
    await expect(listOAuthGrants()).resolves.toEqual(body);
    expect(call().url).toBe('/api/users/me/oauth-grants');
  });

  it('revokeOAuthGrant sends DELETE with the encoded id and resolves on 204', async () => {
    ok(undefined, 204);
    await expect(revokeOAuthGrant('g/1')).resolves.toBeUndefined();
    expect(call().url).toBe('/api/users/me/oauth-grants/g%2F1');
    expect(call().init.method).toBe('DELETE');
  });

  it('rejects when the server answers an error', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      json: async () => ({ error: { code: 'OAUTH_REQUEST_NOT_FOUND', message: 'gone' } }),
    } as Response);
    await expect(getAuthorizationRequest(ID)).rejects.toMatchObject({ statusCode: 404 });
  });
});
