/**
 * Helpers for the MCP endpoint E2E (#2424, EPIC-22): the official MCP client wired to the
 * MCP-active container, and raw JSON-RPC calls for exact status and header checks.
 *
 * The container is reached through its mapped `baseUrl`, but the server's issuer, resource and
 * metadata URLs name the fake origin `MCP_ISSUER` (the container's `EXTERNAL_URL`). `rewriteFetch`
 * maps that origin to `baseUrl` for every call the client makes, so the client really talks to the
 * address it discovered (`MCP_ADDRESS`) without any DNS for the fake origin.
 *
 * One deliberate adaptation: the SDK refuses a token endpoint that is neither https nor loopback
 * (`InsecureTokenEndpointError`). The fake origin is plain http, so with `loopbackTokenEndpoint`
 * the authorization-server metadata the client reads has its `token_endpoint` and
 * `revocation_endpoint` pointed at the loopback `baseUrl`. Everything else in the metadata (issuer,
 * authorization and registration endpoints) is the server's own answer. This changes only where
 * the client sends the token and refresh requests; the requests themselves are the SDK's.
 */

import { expect } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type {
  FetchLike,
  OAuthClientMetadata,
  OAuthClientProvider,
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from '@modelcontextprotocol/client';
import { LOOPBACK_REDIRECT, MCP_ADDRESS, MCP_ISSUER } from './oauthFlow.js';

/** Replaces the fake issuer origin with the container's mapped base URL in a URL string. */
export function toBaseUrl(url: string, baseUrl: string): string {
  return url.startsWith(MCP_ISSUER) ? `${baseUrl}${url.slice(MCP_ISSUER.length)}` : url;
}

export interface RewriteFetchOptions {
  /** Point `token_endpoint` and `revocation_endpoint` of the AS metadata at `baseUrl` (see above). */
  loopbackTokenEndpoint?: boolean;
}

/** A `fetch` that sends every call for the fake origin to the container's mapped address. */
export function rewriteFetch(baseUrl: string, options: RewriteFetchOptions = {}): FetchLike {
  return async (input, init) => {
    const target =
      typeof input === 'string'
        ? toBaseUrl(input, baseUrl)
        : input instanceof URL
          ? toBaseUrl(input.href, baseUrl)
          : input;
    const response = await fetch(target as Parameters<typeof fetch>[0], init);
    const wanted =
      options.loopbackTokenEndpoint === true &&
      new URL(typeof target === 'string' ? target : (target as Request).url).pathname ===
        '/.well-known/oauth-authorization-server';
    if (!wanted || !response.ok) return response;
    const metadata = (await response.json()) as Record<string, unknown>;
    for (const key of ['token_endpoint', 'revocation_endpoint']) {
      if (typeof metadata[key] === 'string') {
        metadata[key] = toBaseUrl(metadata[key] as string, baseUrl);
      }
    }
    return new Response(JSON.stringify(metadata), {
      status: response.status,
      headers: { 'content-type': 'application/json' },
    });
  };
}

/**
 * An in-memory OAuth client provider for the official client. It never opens a browser itself:
 * `redirectToAuthorization` records the URL, and the test drives the browser (sign-in, consent).
 */
export class PlaywrightOAuthProvider implements OAuthClientProvider {
  authorizationUrl: URL | undefined;
  info: StoredOAuthClientInformation | undefined;
  stored: StoredOAuthTokens | undefined;
  /** Every refresh token the provider has stored, oldest first. */
  readonly refreshTokens: string[] = [];
  private verifier = '';
  private readonly requestedScope: string | undefined;

  constructor(
    readonly clientName: string,
    options: { scope?: string } = {},
  ) {
    this.requestedScope = options.scope;
  }

  get redirectUrl(): string {
    return LOOPBACK_REDIRECT;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: this.clientName,
      redirect_uris: [LOOPBACK_REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(this.requestedScope !== undefined && { scope: this.requestedScope }),
    };
  }

  clientInformation(): StoredOAuthClientInformation | undefined {
    return this.info;
  }

  saveClientInformation(info: StoredOAuthClientInformation): void {
    this.info = info;
  }

  tokens(): StoredOAuthTokens | undefined {
    return this.stored;
  }

  saveTokens(tokens: StoredOAuthTokens): void {
    this.stored = tokens;
    if (tokens.refresh_token !== undefined) this.refreshTokens.push(tokens.refresh_token);
  }

  redirectToAuthorization(url: URL): void {
    this.authorizationUrl = url;
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.verifier = codeVerifier;
  }

  codeVerifier(): string {
    return this.verifier;
  }

  /** Replaces the stored access token (the refresh token stays), as an expired token would be. */
  expireAccessToken(junk: string): void {
    if (this.stored) this.stored = { ...this.stored, access_token: junk };
  }
}

export interface McpSession {
  client: Client;
  transport: StreamableHTTPClientTransport;
}

function newSession(
  auth: OAuthClientProvider | { token: () => Promise<string> },
  fetchFn: FetchLike,
): McpSession {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_ADDRESS), {
    authProvider: auth,
    fetch: fetchFn,
  });
  const client = new Client({ name: 'cornerstone-e2e', version: '1.0.0' });
  return { client, transport };
}

/**
 * Connects the official client to `MCP_ADDRESS` with an OAuth provider. Returns the session when
 * connected, or `{ pending }` when the server answered 401 and the client started the
 * authorization (the provider then holds the authorization URL; call `finishAuth` on the
 * returned transport after the browser step and connect a fresh session).
 */
export async function connectMcpClient(
  provider: OAuthClientProvider,
  fetchFn: FetchLike,
): Promise<{ session: McpSession } | { pending: McpSession }> {
  const session = newSession(provider, fetchFn);
  const hadUrl = (provider as PlaywrightOAuthProvider).authorizationUrl;
  try {
    await session.client.connect(session.transport);
    return { session };
  } catch (error) {
    const url = (provider as PlaywrightOAuthProvider).authorizationUrl;
    if (url !== undefined && url !== hadUrl) return { pending: session };
    throw error;
  }
}

/** Connects the official client with a fixed bearer token (no OAuth handling). */
export async function connectWithToken(token: string, fetchFn: FetchLike): Promise<McpSession> {
  const session = newSession({ token: async () => token }, fetchFn);
  await session.client.connect(session.transport);
  return session;
}

export interface RawMcpResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
  /** Parsed body when it is JSON, else null. */
  json: Record<string, unknown> | null;
}

export interface RawMcpOptions {
  token?: string;
  /** JSON-RPC body (serialised). Omit for a body-less probe. */
  body?: unknown;
  headers?: Record<string, string>;
  method?: 'POST' | 'GET' | 'DELETE' | 'PUT' | 'PATCH' | 'OPTIONS';
}

/** One raw request to `/mcp` of the container (cookies of `api`, if any, are never read there). */
export async function rawMcp(
  api: APIRequestContext,
  baseUrl: string,
  options: RawMcpOptions = {},
): Promise<RawMcpResponse> {
  const method = options.method ?? 'POST';
  const response = await api.fetch(`${baseUrl}/mcp`, {
    method,
    headers: {
      ...(method === 'POST' && {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      }),
      ...(options.token !== undefined && { authorization: `Bearer ${options.token}` }),
      ...options.headers,
    },
    ...(options.body !== undefined && { data: JSON.stringify(options.body) }),
    failOnStatusCode: false,
    maxRedirects: 0,
  });
  const text = await response.text();
  let json: Record<string, unknown> | null;
  try {
    const parsed: unknown = JSON.parse(text);
    json =
      typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    json = null;
  }
  return { status: response.status(), headers: response.headers(), text, json };
}

/** A legacy-era (2025-06-18) `initialize` request body. */
export function legacyInitializeBody(id = 1): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'cornerstone-e2e-raw', version: '1.0.0' },
    },
  };
}

/** A legacy-era JSON-RPC request body for an arbitrary method. */
export function legacyRequestBody(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
): Record<string, unknown> {
  return { jsonrpc: '2.0', id, method, params };
}

/** Names of every tool the client can list (it walks every `nextCursor` page itself). */
export async function listAllTools(client: Client): Promise<string[]> {
  const result = await client.listTools();
  expect(result.nextCursor, 'the client aggregated every page').toBeUndefined();
  return result.tools.map((tool) => tool.name);
}
