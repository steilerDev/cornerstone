/**
 * Mocks for the consent page and the Connected apps card (#2422), typed with the shared response
 * types so a contract change breaks compilation here. The shared E2E container runs with MCP off
 * (no `EXTERNAL_URL`), so the consent API answers 404 there; the mocks stand in for it on every
 * viewport. Everything is synthetic.
 */

import type { Page } from '@playwright/test';
import type {
  ApiErrorResponse,
  ErrorCode,
  OAuthDecisionRequest,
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

/** A typed API error body (the shape every error response of the API has). */
export function errorBody(code: ErrorCode, message = 'Mocked error'): ApiErrorResponse {
  return { error: { code, message } };
}

/** The real error code a mocked HTTP status stands for. */
function statusCode(status: number): ErrorCode {
  return status === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR';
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
        body: JSON.stringify(errorBody(statusCode(view.status))),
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
  bodies: OAuthDecisionRequest[];
}

/** Mocks `POST …/decision`; records the request bodies. */
export async function mockDecision(
  page: Page,
  reply: {
    status: number;
    body?: OAuthDecisionResponse | ApiErrorResponse;
  },
): Promise<DecisionMock> {
  const mock: DecisionMock = { bodies: [] };
  await page.route(REQUEST_API, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST' || !request.url().endsWith('/decision')) {
      return route.fallback();
    }
    mock.bodies.push(request.postDataJSON() as OAuthDecisionRequest);
    return route.fulfill({
      status: reply.status,
      contentType: 'application/json',
      body: JSON.stringify(
        reply.body ??
          (reply.status >= 400
            ? errorBody(statusCode(reply.status))
            : ({ redirectUrl: MOCK_CALLBACK_URL } satisfies OAuthDecisionResponse)),
      ),
    });
  });
  return mock;
}

/** The error body the server sends for the 20-app limit. */
export const GRANT_LIMIT_ERROR: ApiErrorResponse = errorBody(
  'OAUTH_GRANT_LIMIT_REACHED',
  'Too many connected apps',
);

/** The error body the server sends for an unknown, used or foreign request. */
export const REQUEST_NOT_FOUND_ERROR: ApiErrorResponse = errorBody('OAUTH_REQUEST_NOT_FOUND');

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
        body: JSON.stringify(errorBody(statusCode(response.status))),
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
            body: JSON.stringify(errorBody(statusCode(status))),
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
        body: JSON.stringify(errorBody(statusCode(reply.status))),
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
