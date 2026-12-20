/**
 * Helpers for the real OAuth consent flow (#2422): client registration, PKCE, the authorize URL,
 * the loopback redirect capture and the setup-only code exchange.
 *
 * The OAuth endpoints are server routes, not app routes, so their paths are written here (not in
 * `e2e/pages` or `testData.ts`, which the route-source scan covers). Everything is synthetic.
 */

import { createHash, randomBytes } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect } from '@playwright/test';

/** A loopback redirect URI nothing listens on; the E2E intercepts the browser request to it. */
export const LOOPBACK_ORIGIN = 'http://127.0.0.1:53682';
export const LOOPBACK_REDIRECT = `${LOOPBACK_ORIGIN}/callback`;
/** The issuer of the MCP-active container (`iss` on every redirect to the client). */
export const MCP_ISSUER = 'http://cornerstone.example.test';
export const MCP_ADDRESS = `${MCP_ISSUER}/mcp`;

export interface PkcePair {
  verifier: string;
  challenge: string;
}

function base64url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A PKCE verifier (43+ characters) and its S256 challenge. */
export function pkcePair(): PkcePair {
  const verifier = base64url(randomBytes(48));
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function randomState(): string {
  return `st-${base64url(randomBytes(9))}`;
}

export interface RegisteredClient {
  clientId: string;
  name: string;
}

/** Registers a public client with the loopback redirect URI (`POST /oauth/register`). */
export async function registerClient(
  api: APIRequestContext,
  baseUrl: string,
  options: { name: string; redirectUris?: string[] },
): Promise<RegisteredClient> {
  const response = await api.post(`${baseUrl}/oauth/register`, {
    data: {
      client_name: options.name,
      redirect_uris: options.redirectUris ?? [LOOPBACK_REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
  });
  expect(response.status(), 'POST /oauth/register').toBe(201);
  const body = (await response.json()) as { client_id: string };
  return { clientId: body.client_id, name: options.name };
}

export interface AuthorizeOptions {
  clientId: string;
  challenge: string;
  state: string;
  scope?: string;
  redirectUri?: string;
}

/** The `/oauth/authorize` URL (relative to the app origin) for a code + PKCE request. */
export function authorizeUrl(options: AuthorizeOptions): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: options.clientId,
    redirect_uri: options.redirectUri ?? LOOPBACK_REDIRECT,
    code_challenge: options.challenge,
    code_challenge_method: 'S256',
    state: options.state,
    scope: options.scope ?? 'project',
  });
  return `/oauth/authorize?${query.toString()}`;
}

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  scope: string;
}

/** Setup step (D2): exchanges an authorization code at `POST /oauth/token`. */
export async function exchangeCode(
  api: APIRequestContext,
  baseUrl: string,
  options: { clientId: string; code: string; verifier: string; redirectUri?: string },
): Promise<TokenResponse> {
  const response = await api.post(`${baseUrl}/oauth/token`, {
    form: {
      grant_type: 'authorization_code',
      code: options.code,
      client_id: options.clientId,
      code_verifier: options.verifier,
      redirect_uri: options.redirectUri ?? LOOPBACK_REDIRECT,
    },
  });
  expect(response.status(), 'POST /oauth/token (authorization_code)').toBe(200);
  return (await response.json()) as TokenResponse;
}

/** Calls the refresh grant; returns the raw response so a test can assert a refusal. */
export async function refreshToken(
  api: APIRequestContext,
  baseUrl: string,
  options: { clientId: string; refreshToken: string },
) {
  return api.post(`${baseUrl}/oauth/token`, {
    form: {
      grant_type: 'refresh_token',
      refresh_token: options.refreshToken,
      client_id: options.clientId,
    },
  });
}

/**
 * Answers every browser request to the loopback origin with a tiny page, so the redirect after
 * Allow or Deny completes without a listener. Returns the URLs it saw.
 *
 * In a test that also runs on WebKit (the `@responsive` tablet and mobile projects), landing here
 * must be the last navigation: on WebKit, navigating away from a page fulfilled on another origin
 * fails inside Playwright. The desktop-only `consent-flow.spec.ts` may navigate on.
 */
export async function interceptLoopback(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await page.route(`${LOOPBACK_ORIGIN}/**`, async (route) => {
    seen.push(route.request().url());
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>callback</title><p>callback</p>',
    });
  });
  return seen;
}

/** Waits for the browser to land on the loopback origin and returns the URL. */
export async function waitForLoopback(page: Page): Promise<URL> {
  await page.waitForURL((url) => url.origin === LOOPBACK_ORIGIN);
  return new URL(page.url());
}

/** The request id (`csq_…`) in a `/connect?request=…` URL, or null. */
export function requestIdOf(url: string): string | null {
  return new URL(url).searchParams.get('request');
}
