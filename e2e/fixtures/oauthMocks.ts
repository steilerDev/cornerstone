/**
 * Mocks for the consent page and the Connected apps card (#2422), typed with the shared response
 * types so a contract change breaks compilation here. The shared E2E container runs with MCP off
 * (no `EXTERNAL_URL`), so the consent API answers 404 there; the mocks stand in for it on every
 * viewport. Everything is synthetic.
 */

import type { Page } from '@playwright/test';
import type {
  OAuthAuthorizationRequestView,
  OAuthDecisionResponse,
  OAuthGrant,
  OAuthGrantListResponse,
} from '@cornerstone/shared';

/** Request id the mocked consent page is opened with (the a11y sweep row uses it too). */
export const A11Y_CONSENT_REQUEST_ID = `csq_${'a'.repeat(64)}`;
/** Where the mocked decision response sends the browser (nothing listens there). */
export const MOCK_CALLBACK_URL = 'http://127.0.0.1:53682/callback?code=csac_mock&state=mock-state';

export function consentView(
  overrides: Partial<OAuthAuthorizationRequestView> = {},
): OAuthAuthorizationRequestView {
  return {
    id: A11Y_CONSENT_REQUEST_ID,
    client: {
      id: 'mock-client-1',
      name: 'Example Agent',
      registeredAt: new Date().toISOString(),
      applicationType: 'native',
    },
    redirect: { kind: 'loopback', display: '127.0.0.1:53682' },
    requestedScopes: ['project'],
    grantableScopes: ['project'],
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    ...overrides,
  };
}

/** A request from an admin who may grant the admin scope. */
export function adminConsentView(
  overrides: Partial<OAuthAuthorizationRequestView> = {},
): OAuthAuthorizationRequestView {
  return consentView({
    requestedScopes: ['project', 'admin'],
    grantableScopes: ['project', 'admin'],
    ...overrides,
  });
}

export function grantFixture(overrides: Partial<OAuthGrant> = {}): OAuthGrant {
  return {
    id: 'grant-1',
    clientId: 'mock-client-1',
    clientName: 'Example Agent',
    redirectDisplay: '127.0.0.1:53682',
    scopes: ['project'],
    createdAt: '2026-11-02T09:00:00.000Z',
    lastUsedAt: null,
    ...overrides,
  };
}

const REQUEST_API = '**/api/oauth/authorization-requests/**';

/** Mocks `GET …/authorization-requests/:id` with a view, or with a status (404, 500). */
export async function mockConsentRequest(
  page: Page,
  view: OAuthAuthorizationRequestView | { status: number },
): Promise<void> {
  await page.route(REQUEST_API, async (route) => {
    const request = route.request();
    if (request.method() !== 'GET' || request.url().endsWith('/decision')) return route.fallback();
    if ('status' in view) {
      return route.fulfill({
        status: view.status,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'ERROR', message: 'mock', details: {} } }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(view),
    });
  });
}

export interface DecisionMock {
  /** The JSON bodies the page posted, in order. */
  bodies: Array<{ decision: string; scopes?: string[] }>;
}

/** Mocks `POST …/decision`; records the request bodies. */
export async function mockDecision(
  page: Page,
  reply: {
    status: number;
    body?: OAuthDecisionResponse | { error: { code: string; message: string; details: object } };
  },
): Promise<DecisionMock> {
  const mock: DecisionMock = { bodies: [] };
  await page.route(REQUEST_API, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST' || !request.url().endsWith('/decision')) {
      return route.fallback();
    }
    mock.bodies.push(request.postDataJSON() as { decision: string; scopes?: string[] });
    return route.fulfill({
      status: reply.status,
      contentType: 'application/json',
      body: JSON.stringify(reply.body ?? { redirectUrl: MOCK_CALLBACK_URL }),
    });
  });
  return mock;
}

/** The error body the server sends for the 20-app limit. */
export const GRANT_LIMIT_ERROR = {
  error: {
    code: 'OAUTH_GRANT_LIMIT_REACHED',
    message: 'Too many connected apps',
    details: {},
  },
};

/** Mocks `GET /api/users/me/oauth-grants`. */
export async function mockGrants(
  page: Page,
  response: OAuthGrantListResponse | { status: number },
): Promise<void> {
  await page.route('**/api/users/me/oauth-grants', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    if ('status' in response) {
      return route.fulfill({
        status: response.status,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'ERROR', message: 'mock', details: {} } }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(response),
    });
  });
}

/** Mocks `DELETE /api/users/me/oauth-grants/:id` (204 by default). */
export async function mockRevoke(page: Page, status = 204): Promise<string[]> {
  const deleted: string[] = [];
  await page.route('**/api/users/me/oauth-grants/*', async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    deleted.push(route.request().url().split('/').pop() ?? '');
    return route.fulfill(
      status === 204
        ? { status }
        : {
            status,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'ERROR', message: 'mock', details: {} } }),
          },
    );
  });
  return deleted;
}

/**
 * Mocks `GET …/authorization-requests/:id` with one reply per call, in order (the last repeats):
 * a view, or a status. Returns the number of calls so far through `calls()`.
 */
export async function mockConsentRequestSequence(
  page: Page,
  replies: ReadonlyArray<OAuthAuthorizationRequestView | { status: number }>,
): Promise<{ calls: () => number }> {
  let calls = 0;
  await page.route(REQUEST_API, async (route) => {
    const request = route.request();
    if (request.method() !== 'GET' || request.url().endsWith('/decision')) return route.fallback();
    const reply = replies[Math.min(calls, replies.length - 1)] as
      OAuthAuthorizationRequestView | { status: number };
    calls += 1;
    if ('status' in reply) {
      return route.fulfill({
        status: reply.status,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'ERROR', message: 'mock', details: {} } }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(reply),
    });
  });
  return { calls: () => calls };
}
