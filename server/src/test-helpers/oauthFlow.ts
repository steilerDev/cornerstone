/**
 * Test helper for the OAuth authorization server (ADR-043): register a client, authorize,
 * view and allow the request as a signed-in user, and exchange the code, all through
 * `app.inject`. Not a test file.
 *
 * The rate-limited endpoints key on the client address, so every helper call uses a fresh
 * `remoteAddress` unless the caller passes one. That keeps a file with many flows below the
 * per-IP limits (register 10 per hour) and apart from the shared failed-credential limiter.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { eq } from 'drizzle-orm';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import type { UserRole } from '@cornerstone/shared';
import { oauthClients, oauthGrants, oauthTokens } from '../db/schema.js';
import configPlugin from '../plugins/config.js';
import mcpEnablementPlugin from '../plugins/mcpEnablement.js';
import errorHandlerPlugin from '../plugins/errorHandler.js';
import dbPlugin from '../plugins/db.js';
import rateLimitPlugin from '../plugins/rateLimitPlugin.js';
import authPlugin from '../plugins/auth.js';
import oauthGrantRoutes from '../routes/oauthGrants.js';
import oauthConsentRoutes from '../routes/oauthConsent.js';
import oauthRoutes from '../routes/oauth.js';
import * as userService from '../services/userService.js';
import * as sessionService from '../services/sessionService.js';

export const OAUTH_TEST_PASSWORD = 'password123456';
export const OAUTH_TEST_ISSUER = 'https://cornerstone.example.com';
export const OAUTH_TEST_REDIRECT_URI = 'http://127.0.0.1:53682/callback';

let ipCounter = 0;

/** A new documentation-range-free address, unique within the test process. */
export function nextIp(): string {
  ipCounter += 1;
  return `10.${Math.floor(ipCounter / 65025) % 255}.${Math.floor(ipCounter / 255) % 255}.${(ipCounter % 254) + 1}`;
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function formBody(values: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.append(key, value);
  }
  return params.toString();
}

export const FORM_HEADERS = { 'content-type': 'application/x-www-form-urlencoded' };

/** A signed-in user: the record and the session cookie header value. */
export async function createUserWithSession(
  app: FastifyInstance,
  email: string,
  role: UserRole = 'member',
): Promise<{ id: string; email: string; cookie: string }> {
  const user = await userService.createLocalUser(
    app.db,
    email,
    `User ${email}`,
    OAUTH_TEST_PASSWORD,
    role,
  );
  const cookie = `cornerstone_session=${sessionService.createSession(app.db, user.id, 3600)}`;
  return { id: user.id, email, cookie };
}

export async function registerOAuthClient(
  app: FastifyInstance,
  body: Record<string, unknown> = {},
  remoteAddress: string = nextIp(),
): Promise<{ clientId: string; redirectUri: string }> {
  const payload = {
    client_name: 'Synthetic Agent',
    redirect_uris: [OAUTH_TEST_REDIRECT_URI],
    ...body,
  };
  const res = await app.inject({ method: 'POST', url: '/oauth/register', payload, remoteAddress });
  if (res.statusCode !== 201) {
    throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  }
  const json = res.json() as { client_id: string; redirect_uris: string[] };
  return { clientId: json.client_id, redirectUri: json.redirect_uris[0] as string };
}

export interface AuthorizeParams {
  clientId: string;
  challenge: string;
  redirectUri?: string;
  scope?: string;
  state?: string;
  resource?: string;
  remoteAddress?: string;
}

/** GET /oauth/authorize; returns the raw response's Location parsed. */
export async function authorize(app: FastifyInstance, p: AuthorizeParams) {
  const query: Record<string, string> = {
    client_id: p.clientId,
    response_type: 'code',
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
  };
  if (p.redirectUri !== undefined) query.redirect_uri = p.redirectUri;
  if (p.scope !== undefined) query.scope = p.scope;
  if (p.state !== undefined) query.state = p.state;
  if (p.resource !== undefined) query.resource = p.resource;
  const res = await app.inject({
    method: 'GET',
    url: '/oauth/authorize',
    query,
    remoteAddress: p.remoteAddress ?? nextIp(),
  });
  const location = res.headers.location as string | undefined;
  return { res, location, url: location ? new URL(location, OAUTH_TEST_ISSUER) : undefined };
}

export async function viewRequest(app: FastifyInstance, cookie: string, requestId: string) {
  return app.inject({
    method: 'GET',
    url: `/api/oauth/authorization-requests/${requestId}`,
    headers: { cookie },
  });
}

export async function decideRequest(
  app: FastifyInstance,
  cookie: string,
  requestId: string,
  body: { decision: 'allow' | 'deny'; scopes?: string[] },
) {
  return app.inject({
    method: 'POST',
    url: `/api/oauth/authorization-requests/${requestId}/decision`,
    headers: { cookie },
    payload: body,
  });
}

export interface ExchangeParams {
  code: string;
  clientId: string;
  verifier: string;
  redirectUri?: string;
  resource?: string;
  remoteAddress?: string;
}

export async function exchangeCode(app: FastifyInstance, p: ExchangeParams) {
  return app.inject({
    method: 'POST',
    url: '/oauth/token',
    headers: FORM_HEADERS,
    payload: formBody({
      grant_type: 'authorization_code',
      code: p.code,
      client_id: p.clientId,
      code_verifier: p.verifier,
      redirect_uri: p.redirectUri,
      resource: p.resource,
    }),
    remoteAddress: p.remoteAddress ?? nextIp(),
  });
}

export async function refreshTokens(
  app: FastifyInstance,
  p: {
    refreshToken: string;
    clientId: string;
    scope?: string;
    resource?: string;
    remoteAddress?: string;
  },
) {
  return app.inject({
    method: 'POST',
    url: '/oauth/token',
    headers: FORM_HEADERS,
    payload: formBody({
      grant_type: 'refresh_token',
      refresh_token: p.refreshToken,
      client_id: p.clientId,
      scope: p.scope,
      resource: p.resource,
    }),
    remoteAddress: p.remoteAddress ?? nextIp(),
  });
}

export interface OAuthFlowOptions {
  /** Session cookie of the consenting user. */
  cookie: string;
  scope?: string;
  /** Scopes sent in the decision body; omitted keeps the server default. */
  decisionScopes?: string[];
  state?: string;
  clientName?: string;
  /** grant_types sent at registration; omitted keeps the server default. */
  grantTypes?: string[];
  /** Send redirect_uri at authorize and exchange (default true). */
  sendRedirectUri?: boolean;
}

export interface OAuthFlowResult {
  clientId: string;
  grantId: string;
  redirectUri: string;
  verifier: string;
  code: string;
  accessToken: string;
  refreshToken: string;
  scope: string;
}

export interface ObtainedCode {
  clientId: string;
  redirectUri: string;
  verifier: string;
  code: string;
  sentRedirectUri: boolean;
}

/** register, authorize, view and allow; stops before the code exchange. */
export async function obtainAuthorizationCode(
  app: FastifyInstance,
  opts: OAuthFlowOptions,
): Promise<ObtainedCode> {
  const sendRedirectUri = opts.sendRedirectUri ?? true;
  const { clientId, redirectUri } = await registerOAuthClient(app, {
    ...(opts.clientName ? { client_name: opts.clientName } : {}),
    ...(opts.grantTypes ? { grant_types: opts.grantTypes } : {}),
  });
  const { verifier, challenge } = pkcePair();
  const auth = await authorize(app, {
    clientId,
    challenge,
    redirectUri: sendRedirectUri ? redirectUri : undefined,
    scope: opts.scope,
    state: opts.state,
  });
  const requestId = auth.url?.searchParams.get('request');
  if (!requestId) throw new Error(`authorize did not create a request: ${auth.location}`);

  const view = await viewRequest(app, opts.cookie, requestId);
  if (view.statusCode !== 200) throw new Error(`view failed: ${view.statusCode} ${view.body}`);

  const decision = await decideRequest(app, opts.cookie, requestId, {
    decision: 'allow',
    ...(opts.decisionScopes ? { scopes: opts.decisionScopes } : {}),
  });
  if (decision.statusCode !== 200) {
    throw new Error(`decision failed: ${decision.statusCode} ${decision.body}`);
  }
  const redirect = new URL((decision.json() as { redirectUrl: string }).redirectUrl);
  const code = redirect.searchParams.get('code');
  if (!code) throw new Error(`decision returned no code: ${redirect.toString()}`);
  return { clientId, redirectUri, verifier, code, sentRedirectUri: sendRedirectUri };
}

/** register, authorize, view, allow and exchange. Throws on any unexpected status. */
export async function runOAuthFlow(
  app: FastifyInstance,
  opts: OAuthFlowOptions,
): Promise<OAuthFlowResult> {
  const obtained = await obtainAuthorizationCode(app, opts);
  const token = await exchangeCode(app, {
    code: obtained.code,
    clientId: obtained.clientId,
    verifier: obtained.verifier,
    redirectUri: obtained.sentRedirectUri ? obtained.redirectUri : undefined,
  });
  if (token.statusCode !== 200)
    throw new Error(`exchange failed: ${token.statusCode} ${token.body}`);
  const tokens = token.json() as {
    access_token: string;
    refresh_token: string;
    scope: string;
  };
  const grant = app.db
    .select()
    .from(oauthGrants)
    .where(eq(oauthGrants.clientId, obtained.clientId))
    .get();
  if (!grant) throw new Error('no grant row after exchange');
  return {
    clientId: obtained.clientId,
    grantId: grant.id,
    redirectUri: obtained.redirectUri,
    verifier: obtained.verifier,
    code: obtained.code,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    scope: tokens.scope,
  };
}

/** Headers of an OAuth access token inside an MCP tool call: bearer plus the dispatch marker. */
export function mcpHeaders(app: FastifyInstance, accessToken: string): Record<string, string> {
  return {
    authorization: `Bearer ${accessToken}`,
    [app.mcpDispatchMarker.header]: app.mcpDispatchMarker.value,
  };
}

export interface OAuthTestApp {
  app: FastifyInstance;
  close(): Promise<void>;
}

/**
 * Builds the app with a temp database. MCP is active by default (EXTERNAL_URL is the issuer,
 * SECURE_COOKIES=false); `env` overrides, and an `undefined` value unsets a variable.
 * `close()` stops the app, restores process.env and removes the temp directories.
 */
export async function startOAuthApp(
  env: Record<string, string | undefined> = {},
): Promise<OAuthTestApp> {
  const originalEnv = { ...process.env };
  const tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-oauth-test-'));
  const backupDir = mkdtempSync(join(tmpdir(), 'cornerstone-oauth-backups-'));
  const merged: Record<string, string | undefined> = {
    DATABASE_URL: join(tempDir, 'test.db'),
    BACKUP_DIR: backupDir,
    SECURE_COOKIES: 'false',
    EXTERNAL_URL: OAUTH_TEST_ISSUER,
    MCP_ENABLED: undefined,
    LOG_LEVEL: 'fatal',
    ...env,
  };
  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const { buildApp } = await import('../app.js');
  const app = await buildApp();
  await app.ready();
  return {
    app,
    async close() {
      await app.close();
      process.env = originalEnv;
      rmSync(tempDir, { recursive: true, force: true });
      rmSync(backupDir, { recursive: true, force: true });
    },
  };
}

export interface SeededAccessToken {
  secret: string;
  grantId: string;
  clientId: string;
}

/**
 * Inserts a client, an activated grant and an access token directly, bypassing the flow, so
 * auth tests can set scope, expiry and state exactly. The secret is returned.
 */
export function seedAccessToken(
  app: FastifyInstance,
  userId: string,
  opts: { scope?: string; expiresAt?: string; activated?: boolean } = {},
): SeededAccessToken {
  const clientId = `csc_${randomBytes(16).toString('hex')}`;
  const grantId = randomUUID();
  const secret = `csat_${randomBytes(32).toString('hex')}`;
  const now = new Date();
  const scope = opts.scope ?? 'project';
  app.db
    .insert(oauthClients)
    .values({
      id: clientId,
      clientName: 'Seeded Agent',
      redirectUris: JSON.stringify([OAUTH_TEST_REDIRECT_URI]),
      grantTypes: JSON.stringify(['authorization_code', 'refresh_token']),
      applicationType: 'native',
      createdAt: now.toISOString(),
      lastUsedAt: now.toISOString(),
    })
    .run();
  app.db
    .insert(oauthGrants)
    .values({
      id: grantId,
      userId,
      clientId,
      scope,
      resource: `${OAUTH_TEST_ISSUER}/mcp`,
      redirectUri: OAUTH_TEST_REDIRECT_URI,
      redirectUriGiven: true,
      codeChallenge: pkcePair().challenge,
      createdAt: now.toISOString(),
      activatedAt: opts.activated === false ? null : now.toISOString(),
      lastUsedAt: null,
    })
    .run();
  app.db
    .insert(oauthTokens)
    .values({
      id: randomUUID(),
      grantId,
      kind: 'access',
      tokenHash: createHash('sha256').update(secret).digest('hex'),
      scope,
      createdAt: now.toISOString(),
      expiresAt: opts.expiresAt ?? new Date(now.getTime() + 3600_000).toISOString(),
      usedAt: null,
    })
    .run();
  return { secret, grantId, clientId };
}

export interface AuthProbe {
  authMethod: string | null;
  oauth: { grantId: string; clientId: string; scopes: string[] } | null;
  userId: string | null;
}

export interface ProbeApp extends OAuthTestApp {
  /** Parsed JSON log lines written so far. */
  logs(): Array<Record<string, unknown>>;
}

/**
 * A small app with only the config, enablement, error handler, cookie, db, rate-limit and auth
 * plugins, the OAuth routes, and probe routes that report what the auth hook decided:
 * `GET /api/users/me` (an allowed route for a project token) and the public `GET /api/health`.
 * Fake timers can be installed before calling it, because no other scheduler is started.
 */
export async function startProbeApp(
  env: Record<string, string | undefined> = {},
): Promise<ProbeApp> {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(...chunk.toString().split('\n').filter(Boolean));
      cb();
    },
  });
  const originalEnv = { ...process.env };
  const tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-oauth-probe-'));
  const merged: Record<string, string | undefined> = {
    DATABASE_URL: join(tempDir, 'test.db'),
    SECURE_COOKIES: 'false',
    EXTERNAL_URL: OAUTH_TEST_ISSUER,
    MCP_ENABLED: undefined,
    LOG_LEVEL: 'info',
    ...env,
  };
  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const app = Fastify({ logger: { level: 'info', stream } });
  await app.register(configPlugin);
  await app.register(mcpEnablementPlugin);
  await app.register(errorHandlerPlugin);
  await app.register(fastifyCookie);
  await app.register(dbPlugin);
  await app.register(rateLimitPlugin);
  await app.register(authPlugin);
  await app.register(oauthGrantRoutes, { prefix: '/api/users/me/oauth-grants' });
  await app.register(oauthConsentRoutes, { prefix: '/api/oauth/authorization-requests' });
  await app.register(oauthRoutes);
  app.get('/api/users/me', async (request) => ({
    authMethod: request.authMethod,
    oauth: request.oauth,
    userId: request.user?.id ?? null,
  }));
  app.get('/api/health', async () => ({ status: 'ok' }));
  await app.ready();
  return {
    app,
    logs: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>),
    async close() {
      await app.close();
      process.env = originalEnv;
      rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

/**
 * A bare app with the consent and grants routes behind a stub auth hook, to reach the
 * defensive checks the real auth hook makes unreachable. The header `x-stub-auth` picks the
 * credential: `none` (no user), `api_token` or `oauth` (a user with that auth method), or
 * `session`. The database is never touched by these checks.
 */
export async function startStubAuthApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, _req, reply) => {
    return reply
      .code(err.statusCode ?? 500)
      .send({ error: { code: err.code ?? 'INTERNAL_ERROR', message: err.message } });
  });
  app.decorate('mcpActivation', {
    active: true as const,
    issuer: OAUTH_TEST_ISSUER,
    resource: `${OAUTH_TEST_ISSUER}/mcp`,
    insecure: false,
  });
  app.decorateRequest('user', null);
  app.decorateRequest('authMethod', null);
  app.addHook('onRequest', async (request) => {
    const mode = request.headers['x-stub-auth'];
    if (mode === 'none' || mode === undefined) return;
    request.user = { id: 'stub-user', role: 'member' } as never;
    request.authMethod = mode as 'session' | 'api_token' | 'oauth';
  });
  await app.register(oauthGrantRoutes, { prefix: '/api/users/me/oauth-grants' });
  await app.register(oauthConsentRoutes, { prefix: '/api/oauth/authorization-requests' });
  await app.ready();
  return app;
}

export const MCP_LEGACY_VERSION = '2025-06-18';
export const MCP_MODERN_VERSION = '2026-07-28';

/** The `_meta` envelope every 2026-07-28 request carries. */
export function modernMeta(): Record<string, unknown> {
  return {
    'io.modelcontextprotocol/protocolVersion': MCP_MODERN_VERSION,
    'io.modelcontextprotocol/clientInfo': { name: 'test-agent', version: '1.0.0' },
    'io.modelcontextprotocol/clientCapabilities': {},
  };
}

/** A JSON-RPC request of the 2026-07-28 era: version, method and name headers plus `_meta`. */
export function modernRequest(
  id: number,
  method: string,
  params: Record<string, unknown> = {},
): { body: Record<string, unknown>; headers: Record<string, string> } {
  const headers: Record<string, string> = {
    'mcp-protocol-version': MCP_MODERN_VERSION,
    'mcp-method': method,
  };
  if (typeof params.name === 'string') headers['mcp-name'] = params.name;
  return {
    body: { jsonrpc: '2.0', id, method, params: { ...params, _meta: modernMeta() } },
    headers,
  };
}

/**
 * POST /mcp through `app.inject`. Defaults to a 2025-06-18 request (JSON content type, the accept
 * header the Streamable HTTP transport requires) from a fresh address; `token` adds the Bearer
 * header. `body` may be an object, a batch, or a raw string; `headers` override the defaults.
 */
export function mcpPost(
  app: FastifyInstance,
  opts: {
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
    remoteAddress?: string;
  },
) {
  return app.inject({
    method: 'POST',
    url: '/mcp',
    remoteAddress: opts.remoteAddress ?? nextIp(),
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': MCP_LEGACY_VERSION,
      ...(opts.token !== undefined && { authorization: `Bearer ${opts.token}` }),
      ...opts.headers,
    },
    ...(opts.body !== undefined && {
      payload: typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
    }),
  });
}
