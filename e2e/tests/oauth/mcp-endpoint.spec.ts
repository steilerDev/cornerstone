/**
 * E2E: the MCP endpoint `POST /mcp` against the real backend (#2424, EPIC-22).
 *
 * Runs in its OWN container with MCP on (`MCP_ENABLED=true`, `EXTERNAL_URL` a fake origin), started
 * in `beforeAll` and stopped in `afterAll` (never in globalSetup). Desktop project only (untagged
 * tests are not run by the `@responsive` tablet and mobile projects), serial, not @smoke.
 *
 * The OFFICIAL MCP client (`@modelcontextprotocol/client`) runs in the Playwright Node process
 * with a `fetch` that maps the fake origin to the container's mapped port (`rewriteFetch`), so it
 * connects to `MCP_ADDRESS` and discovers everything from the server's own 401 challenge:
 * protected-resource metadata, authorization-server metadata, dynamic client registration (public
 * client, loopback redirect), PKCE S256 with `resource`, the code exchange and the refresh. The
 * browser part (sign-in, consent) is the real SPA; the loopback redirect has no listener and is
 * intercepted. Raw `fetch` JSON-RPC covers exact status and header checks and one legacy-era
 * round trip. DCR is limited to 10 per hour per IP: this file registers 3 clients.
 *
 * Scenarios (serial; later ones use the state of earlier ones):
 * - 1 Official client: 401 -> discovery -> DCR -> consent -> token -> tools/list (paged), a read
 *     tool, a write tool attributed to the consenting user, a status change and its undo
 * - 2 Refresh with rotation; replaying the old refresh token is refused and kills the grant
 * - 3 Revoke in Settings (Connected apps) and through `POST /oauth/revoke`: the next call is 401
 * - 4 A member asking for `admin` gets `project` only and sees no admin tool
 * - 5 An admin with a project-only token calling an admin tool gets the 403 step-up challenge
 * - 6 `GET /api/users/me` with a `csat_` token (outside a tool call) is refused (AC 15)
 * - 7 Legacy era round trip (`application/json`, no session id), 405 on GET, foreign Origin 403,
 *     the 401 challenge text and the metadata documents
 * - 8 A personal API token (`cst_`) is refused at `/mcp`
 * - 9 An admin with the `admin` scope: positive admin tool, own account refused (SESSION_REQUIRED)
 * - 10 The report filing tool: listed without a file field; 503 PAPERLESS_NOT_CONFIGURED as JSON text
 */

import { test, expect } from '@playwright/test';
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test';
import { Network } from 'testcontainers';
import type { StartedNetwork, StartedTestContainer } from 'testcontainers';
import { startCornerstoneContainer } from '../../containers/cornerstoneContainer.js';
import { seedAdminUser, loginAsUser } from '../../fixtures/seed.js';
import { API } from '../../fixtures/testData.js';
import {
  LOOPBACK_REDIRECT,
  MCP_ADDRESS,
  MCP_ISSUER,
  authorizeUrl,
  exchangeCode,
  interceptLoopback,
  pkcePair,
  randomState,
  refreshToken,
  registerClient,
  waitForLoopback,
} from '../../fixtures/oauthFlow.js';
import type { RegisteredClient } from '../../fixtures/oauthFlow.js';
import {
  PlaywrightOAuthProvider,
  connectMcpClient,
  connectWithToken,
  legacyInitializeBody,
  legacyRequestBody,
  listAllTools,
  rawMcp,
  rewriteFetch,
  toBaseUrl,
} from '../../fixtures/mcpClient.js';
import type { McpSession } from '../../fixtures/mcpClient.js';
import { LoginPage } from '../../pages/LoginPage.js';
import { OAuthConsentPage } from '../../pages/OAuthConsentPage.js';
import { ProfilePage } from '../../pages/ProfilePage.js';

const ADMIN = {
  email: 'mcp-admin@example.com',
  name: 'MCP Admin',
  password: 'McpAdminPassw0rd!x',
};
const MEMBER = {
  email: 'mcp-member@example.com',
  name: 'MCP Member',
  password: 'McpMemberPassw0rd!x',
};

const RESOURCE_METADATA = `${MCP_ISSUER}/.well-known/oauth-protected-resource/mcp`;
const runId = Date.now().toString(36);
const OFFICIAL_CLIENT_NAME = `E2E Official Client ${runId}`;
const REVOKE_CLIENT_NAME = `E2E Revoke Agent ${runId}`;
const PLAIN_CLIENT_NAME = `E2E Plain Agent ${runId}`;
/** One `tools/list` page holds 50 tools; a full list longer than that proves paging was followed. */
const TOOLS_PAGE_SIZE = 50;
/** Derived from method and path (`toolNames.ts`). */
const REPORT_TOOL = 'post_source_reports_paperless_upload';

test.describe.configure({ mode: 'serial', timeout: 240_000 });

interface ToolOutcome {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
}

test.describe('MCP endpoint (real container, MCP on)', () => {
  let network: StartedNetwork | undefined;
  let container: StartedTestContainer;
  let baseUrl: string;
  let setupContext: BrowserContext;
  let api: APIRequestContext;
  let adminId = '';
  let revokeClient: RegisteredClient;
  let plainClient: RegisteredClient;

  /** The official client's provider and tools, filled by scenario 1 and read by later ones. */
  let official: PlaywrightOAuthProvider;
  let officialSession: McpSession;
  let adminProjectTools: string[] = [];
  /** An admin's project-only token (scenario 5), reused by the checks that need a valid csat_. */
  let adminProjectToken = '';

  test.beforeAll(async ({ browser }) => {
    if (test.info().project.name !== 'desktop') return;
    network = await new Network().start();
    const started = await startCornerstoneContainer({
      network,
      environment: { MCP_ENABLED: 'true', EXTERNAL_URL: MCP_ISSUER },
    });
    container = started.container;
    baseUrl = started.baseUrl;
    setupContext = await browser.newContext({ baseURL: baseUrl });
    api = setupContext.request;

    await seedAdminUser(api, baseUrl, ADMIN.email, ADMIN.name, ADMIN.password);
    await loginAsUser(api, baseUrl, ADMIN.email, ADMIN.password);
    const me = await api.get(`${baseUrl}${API.profile}`);
    adminId = ((await me.json()) as { id: string }).id;
    const created = await api.post(`${baseUrl}${API.users}`, {
      data: {
        email: MEMBER.email,
        displayName: MEMBER.name,
        password: MEMBER.password,
        role: 'member',
      },
    });
    expect(created.status(), 'POST member').toBe(201);

    // Registration is limited to 10 per hour per IP: register once, reuse in every scenario.
    // (The official client registers its own client through DCR: 3 registrations in this file.)
    revokeClient = await registerClient(api, baseUrl, { name: REVOKE_CLIENT_NAME });
    plainClient = await registerClient(api, baseUrl, { name: PLAIN_CLIENT_NAME });
  });

  test.afterAll(async () => {
    await officialSession?.client.close().catch(() => undefined);
    await setupContext?.close().catch(() => undefined);
    await container?.stop().catch(() => undefined);
    await network?.stop().catch(() => undefined);
  });

  /** A browser context signed in through the API (cookies set), plus a page. */
  async function signedInPage(
    browser: Browser,
    user: { email: string; password: string },
  ): Promise<{ context: BrowserContext; page: Page }> {
    const context = await browser.newContext({ baseURL: baseUrl });
    await loginAsUser(context.request, baseUrl, user.email, user.password);
    return { context, page: await context.newPage() };
  }

  /** A signed-in user authorizes a registered client through the browser; returns its tokens. */
  async function grantViaBrowser(
    browser: Browser,
    user: { email: string; password: string },
    client: RegisteredClient,
    options: { scope?: string; tickAdmin?: boolean } = {},
  ) {
    const { context, page } = await signedInPage(browser, user);
    try {
      const consent = new OAuthConsentPage(page);
      const { verifier, challenge } = pkcePair();
      await page.goto(
        authorizeUrl({
          clientId: client.clientId,
          challenge,
          state: randomState(),
          scope: options.scope,
        }),
      );
      await consent.waitForForm();
      if (options.tickAdmin) await consent.adminCheckbox.check();
      await interceptLoopback(page);
      await consent.allow();
      const redirect = await waitForLoopback(page);
      const code = redirect.searchParams.get('code');
      expect(code, 'code on the loopback redirect').toMatch(/^csac_/);
      return await exchangeCode(api, baseUrl, {
        clientId: client.clientId,
        code: code as string,
        verifier,
      });
    } finally {
      await context.close();
    }
  }

  function toolCall(id: number, name: string, args: Record<string, unknown> = {}) {
    return legacyRequestBody(id, 'tools/call', { name, arguments: args });
  }

  async function callTool(
    session: McpSession,
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolOutcome> {
    return (await session.client.callTool({ name, arguments: args })) as ToolOutcome;
  }

  test('1: the official client discovers, registers, signs in through the browser and uses tools', async ({
    browser,
  }) => {
    const fetchFn = rewriteFetch(baseUrl, { loopbackTokenEndpoint: true });
    official = new PlaywrightOAuthProvider(OFFICIAL_CLIENT_NAME);

    // When: the client connects without a token (401 challenge, discovery, DCR, authorization URL)
    const attempt = await connectMcpClient(official, fetchFn);
    expect('pending' in attempt, 'the first connect needs authorization').toBe(true);
    if (!('pending' in attempt)) return;

    // Then: the authorization request is what an MCP client must send
    const authUrl = official.authorizationUrl as URL;
    expect(authUrl.origin).toBe(MCP_ISSUER);
    expect(authUrl.pathname).toBe('/oauth/authorize');
    expect(authUrl.searchParams.get('response_type')).toBe('code');
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('code_challenge')).toBeTruthy();
    expect(authUrl.searchParams.get('resource')).toBe(MCP_ADDRESS);
    expect(authUrl.searchParams.get('redirect_uri')).toBe(LOOPBACK_REDIRECT);
    expect(authUrl.searchParams.get('client_id')).toBe(official.info?.client_id);
    expect(authUrl.searchParams.get('scope')).toContain('project');

    // When: a signed-out browser follows it, signs in and allows (Administration stays off)
    const context = await browser.newContext({
      baseURL: baseUrl,
      storageState: { cookies: [], origins: [] },
    });
    const page = await context.newPage();
    let redirect: URL;
    try {
      const login = new LoginPage(page);
      const consent = new OAuthConsentPage(page);
      await page.goto(toBaseUrl(authUrl.href, baseUrl));
      await expect(login.heading).toBeVisible();
      await login.login(ADMIN.email, ADMIN.password);
      await consent.waitForForm();
      await expect(consent.clientName).toHaveText(OFFICIAL_CLIENT_NAME);
      await interceptLoopback(page);
      await consent.allow();
      redirect = await waitForLoopback(page);
    } finally {
      await context.close();
    }
    expect(redirect.searchParams.get('iss')).toBe(MCP_ISSUER);

    // And: the client exchanges the code (it checks `iss`) and connects
    await attempt.pending.transport.finishAuth(redirect.searchParams);
    expect(official.stored?.access_token).toMatch(/^csat_/);
    expect(official.stored?.refresh_token).toMatch(/^csrt_/);
    const connected = await connectMcpClient(official, fetchFn);
    expect('session' in connected, 'connected with the stored token').toBe(true);
    if (!('session' in connected)) return;
    officialSession = connected.session;

    // Then: tools/list (the client walked every 50-tool page), shows project tools and no admin tool
    adminProjectTools = await listAllTools(officialSession.client);
    expect(adminProjectTools.length).toBeGreaterThan(TOOLS_PAGE_SIZE);
    expect(new Set(adminProjectTools).size, 'tool names are unique').toBe(adminProjectTools.length);
    expect(adminProjectTools).toContain('get_work_items');
    expect(adminProjectTools).toContain('post_work_items');
    for (const adminTool of ['post_users', 'patch_users_by_id', 'delete_users_by_id']) {
      expect(adminProjectTools, `${adminTool} needs the admin scope`).not.toContain(adminTool);
    }

    // And: a read tool answers with structured content
    const config = await callTool(officialSession, 'get_config');
    expect(config.isError).not.toBe(true);
    expect(config.structuredContent).toMatchObject({ currency: expect.any(String) });

    // And: a write tool creates a task for the consenting user
    const title = `Example task ${runId}`;
    const createdTask = await callTool(officialSession, 'post_work_items', { title });
    expect(createdTask.isError).not.toBe(true);
    const taskId = (createdTask.structuredContent as { id: string }).id;
    expect(taskId).toBeTruthy();
    const taskResponse = await api.get(`${baseUrl}${API.workItems}/${taskId}`);
    expect(taskResponse.status()).toBe(200);
    const task = (await taskResponse.json()) as {
      title: string;
      status: string;
      createdBy: { id: string } | null;
    };
    expect(task.title).toBe(title);
    expect(task.createdBy?.id, 'created by the consenting user').toBe(adminId);

    // And: a status change returns an undo token, and the undo tool restores the status
    const changed = await callTool(officialSession, 'patch_work_items_by_id', {
      id: taskId,
      status: 'in_progress',
    });
    expect(changed.isError).not.toBe(true);
    const undo = (changed.structuredContent as { undo?: { token: string } }).undo;
    expect(undo?.token, 'undo token of the status change').toBeTruthy();
    const undone = await callTool(officialSession, 'post_undo_by_id', { token: undo!.token });
    expect(undone.isError).not.toBe(true);
    const restored = await callTool(officialSession, 'get_work_items_by_id', { id: taskId });
    expect(restored.structuredContent).toMatchObject({ id: taskId, status: 'not_started' });
  });

  test('2: the client refreshes an expired token with rotation; a replayed refresh token kills the grant', async () => {
    const original = official.stored!;
    expect(official.refreshTokens).toHaveLength(1);

    // Given: the stored access token is no longer valid, the refresh token still is
    official.expireAccessToken('csat_expired-token-for-the-e2e');

    // When: the next tool call is made
    const config = await callTool(officialSession, 'get_config');

    // Then: it succeeded because the client refreshed, and the refresh token rotated
    expect(config.isError).not.toBe(true);
    expect(official.refreshTokens).toHaveLength(2);
    expect(official.refreshTokens[1]).not.toBe(official.refreshTokens[0]);
    expect(official.stored?.access_token).toMatch(/^csat_/);
    expect(official.stored?.access_token).not.toBe(original.access_token);
    const latestAccess = official.stored!.access_token;
    expect(
      (await rawMcp(api, baseUrl, { token: latestAccess, body: toolCall(1, 'get_config') })).status,
    ).toBe(200);

    // When: the OLD refresh token is replayed
    const replay = await refreshToken(api, baseUrl, {
      clientId: official.info!.client_id,
      refreshToken: official.refreshTokens[0]!,
    });

    // Then: it is refused and the grant is gone, so the latest access token stops working too
    expect(replay.status()).toBe(400);
    expect(((await replay.json()) as { error: string }).error).toBe('invalid_grant');
    const after = await rawMcp(api, baseUrl, {
      token: latestAccess,
      body: toolCall(2, 'get_config'),
    });
    expect(after.status).toBe(401);
    expect(after.headers['www-authenticate']).toContain('error="invalid_token"');
  });

  test('3: revoking a grant in Connected apps and through /oauth/revoke ends access at once', async ({
    browser,
  }) => {
    // Given: a grant used with a tool call
    const first = await grantViaBrowser(browser, ADMIN, revokeClient);
    const probe = (token: string) =>
      rawMcp(api, baseUrl, { token, body: toolCall(1, 'get_config') });
    expect((await probe(first.access_token)).status).toBe(200);

    // When: the user revokes it in Settings > Account > Connected apps
    const { context, page } = await signedInPage(browser, ADMIN);
    try {
      const profile = new ProfilePage(page);
      await profile.goto();
      const row = profile.grantRow(REVOKE_CLIENT_NAME);
      await expect(row).toBeVisible();
      await profile.revokeGrant(row);
      await expect(profile.grantRow(REVOKE_CLIENT_NAME)).toHaveCount(0);
    } finally {
      await context.close();
    }

    // Then: the next /mcp call answers 401 with the invalid_token challenge
    const refused = await probe(first.access_token);
    expect(refused.status).toBe(401);
    expect(refused.headers['www-authenticate']).toBe(
      `Bearer error="invalid_token", resource_metadata="${RESOURCE_METADATA}", scope="project"`,
    );

    // When: another grant is revoked the way a client does (RFC 7009, refresh token + client_id)
    const second = await grantViaBrowser(browser, ADMIN, revokeClient);
    expect((await probe(second.access_token)).status).toBe(200);
    const revoked = await api.post(`${baseUrl}/oauth/revoke`, {
      form: { token: second.refresh_token, client_id: revokeClient.clientId },
    });
    expect(revoked.status()).toBe(200);

    // Then: its access token is refused too and Connected apps no longer lists the grant
    const refusedAgain = await probe(second.access_token);
    expect(refusedAgain.status).toBe(401);
    expect(refusedAgain.headers['www-authenticate']).toContain('error="invalid_token"');
    expect(refusedAgain.headers['www-authenticate']).toContain(
      `resource_metadata="${RESOURCE_METADATA}"`,
    );
    const list = await api.get(`${baseUrl}/api/users/me/oauth-grants`);
    const grants = ((await list.json()) as { grants: { clientName: string | null }[] }).grants;
    expect(grants.map((grant) => grant.clientName)).not.toContain(REVOKE_CLIENT_NAME);
  });

  test('4: a member who asks for admin gets project only and sees no admin tool', async ({
    browser,
  }) => {
    const tokens = await grantViaBrowser(browser, MEMBER, plainClient, { scope: 'project admin' });
    expect(tokens.scope.split(' ').sort()).toEqual(['project']);

    const session = await connectWithToken(tokens.access_token, rewriteFetch(baseUrl));
    try {
      const names = await listAllTools(session.client);
      expect(names).toContain('get_work_items');
      expect(names).not.toContain('post_users');
      expect(names).not.toContain('post_backups');
      // A member sees the project tools minus whatever is limited to the admin role
      const adminOnly = adminProjectTools.filter((name) => !names.includes(name));
      expect(names.every((name) => adminProjectTools.includes(name))).toBe(true);
      expect(names.length + adminOnly.length).toBe(adminProjectTools.length);
      // And an admin-scope tool answers like an unknown tool for a member
      const refused = await rawMcp(api, baseUrl, {
        token: tokens.access_token,
        body: toolCall(1, 'post_users', {}),
      });
      expect(refused.status).toBe(200);
      expect(JSON.stringify(refused.json)).toContain('Unknown tool');
    } finally {
      await session.client.close().catch(() => undefined);
    }
  });

  test('5: an admin with a project-only token calling an admin tool gets the step-up challenge', async ({
    browser,
  }) => {
    const tokens = await grantViaBrowser(browser, ADMIN, plainClient, { scope: 'project admin' });
    expect(tokens.scope.split(' ').sort()).toEqual(['project']);
    adminProjectToken = tokens.access_token;

    const response = await rawMcp(api, baseUrl, {
      token: adminProjectToken,
      body: toolCall(1, 'post_users', {
        email: 'mcp-stepup@example.com',
        displayName: 'MCP Stepup',
        password: 'McpStepupPassw0rd!x',
        role: 'member',
      }),
    });

    expect(response.status).toBe(403);
    expect(response.headers['www-authenticate']).toBe(
      `Bearer error="insufficient_scope", scope="project admin", resource_metadata="${RESOURCE_METADATA}"`,
    );
    // Nothing was created
    const users = await api.get(`${baseUrl}${API.users}`);
    expect(JSON.stringify(await users.json())).not.toContain('mcp-stepup@example.com');
  });

  test('6: a csat_ token outside a tool call is refused on /api (AC 15)', async () => {
    const response = await api.get(`${baseUrl}${API.profile}`, {
      headers: { authorization: `Bearer ${adminProjectToken}` },
    });
    expect(response.status()).toBe(401);
  });

  test('7: both protocol eras, the 405, the foreign Origin and the 401 challenge text', async () => {
    // Unauthenticated: exact challenge, no body parsed
    const anonymous = await rawMcp(api, baseUrl, { body: legacyInitializeBody() });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers['www-authenticate']).toBe(
      `Bearer resource_metadata="${RESOURCE_METADATA}", scope="project"`,
    );
    expect(anonymous.headers['cache-control']).toBe('no-store');

    // The documents the challenge points to
    const resource = await api.get(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
    expect(resource.status()).toBe(200);
    expect(await resource.json()).toMatchObject({
      resource: MCP_ADDRESS,
      authorization_servers: [MCP_ISSUER],
    });

    // Legacy era: initialize answers application/json and opens no session
    const init = await rawMcp(api, baseUrl, {
      token: adminProjectToken,
      body: legacyInitializeBody(),
    });
    expect(init.status).toBe(200);
    expect(init.headers['content-type']).toContain('application/json');
    expect(init.headers['mcp-session-id']).toBeUndefined();
    expect(init.json).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: { serverInfo: { name: 'cornerstone' } },
    });

    // ... and tools/list works in the same era, as JSON
    const list = await rawMcp(api, baseUrl, {
      token: adminProjectToken,
      headers: { 'mcp-protocol-version': '2025-06-18' },
      body: legacyRequestBody(2, 'tools/list'),
    });
    expect(list.status).toBe(200);
    expect(list.headers['content-type']).toContain('application/json');
    const tools = (list.json as { result: { tools: { name: string }[]; nextCursor?: string } })
      .result;
    expect(tools.tools).toHaveLength(TOOLS_PAGE_SIZE);
    expect(tools.nextCursor).toBeTruthy();

    // GET is not allowed
    const get = await rawMcp(api, baseUrl, { method: 'GET', token: adminProjectToken });
    expect(get.status).toBe(405);
    expect(get.headers['allow']).toBe('POST');

    // A browser origin other than EXTERNAL_URL is refused before authentication
    const foreign = await rawMcp(api, baseUrl, {
      headers: { origin: 'https://evil.example' },
      body: legacyInitializeBody(),
    });
    expect(foreign.status).toBe(403);
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('8: a personal API token (cst_) is refused at /mcp', async () => {
    const created = await api.post(`${baseUrl}/api/users/me/api-tokens`, {
      data: { name: `E2E MCP refused ${runId}`, expiresInDays: 30 },
    });
    expect(created.status()).toBe(201);
    const { secret } = (await created.json()) as { secret: string };
    expect(secret).toMatch(/^cst_/);

    const response = await rawMcp(api, baseUrl, { token: secret, body: legacyInitializeBody() });

    expect(response.status).toBe(401);
    expect(response.headers['www-authenticate']).toContain('error="invalid_token"');
  });

  test('9: an admin with the admin scope sees admin tools and can create a user, but not edit the own account', async ({
    browser,
  }) => {
    const tokens = await grantViaBrowser(browser, ADMIN, plainClient, {
      scope: 'project admin',
      tickAdmin: true,
    });
    expect(tokens.scope.split(' ').sort()).toEqual(['admin', 'project']);

    const session = await connectWithToken(tokens.access_token, rewriteFetch(baseUrl));
    try {
      const names = await listAllTools(session.client);
      expect(names).toContain('post_users');
      expect(names).toContain('patch_users_by_id');
      expect(names.length).toBeGreaterThan(adminProjectTools.length);
      for (const name of adminProjectTools) expect(names).toContain(name);

      // Positive control: an admin tool works with the admin scope
      const memberEmail = `mcp-created-${runId}@example.com`;
      const created = await callTool(session, 'post_users', {
        email: memberEmail,
        displayName: 'MCP Created',
        password: 'McpCreatedPassw0rd!x',
        role: 'member',
      });
      expect(created.isError).not.toBe(true);
      const users = await api.get(`${baseUrl}${API.users}`);
      expect(JSON.stringify(await users.json())).toContain(memberEmail);

      // The own account stays session-only
      const own = await callTool(session, 'patch_users_by_id', { id: adminId, displayName: 'x' });
      expect(own.isError).toBe(true);
      expect(own.structuredContent).toMatchObject({
        status: 403,
        error: { code: 'SESSION_REQUIRED' },
      });
    } finally {
      await session.client.close().catch(() => undefined);
    }
  });

  test('10: the report filing tool is listed without any file field and answers 503 while Paperless is off', async ({
    browser,
  }) => {
    const tokens = await grantViaBrowser(browser, MEMBER, plainClient);
    const session = await connectWithToken(tokens.access_token, rewriteFetch(baseUrl));
    try {
      // Then: the tool is listed with its hints and an input schema that carries no file bytes
      const { tools } = await session.client.listTools();
      const tool = tools.find((entry) => entry.name === REPORT_TOOL);
      expect(tool, `${REPORT_TOOL} is listed`).toBeDefined();
      expect(tool?.annotations).toMatchObject({
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      });
      const properties = (tool?.inputSchema as { properties: Record<string, unknown> }).properties;
      for (const field of ['title', 'type', 'sourceId', 'language']) {
        expect(Object.keys(properties), `input field ${field}`).toContain(field);
      }
      // No field that could carry file bytes (`maxFileSizeMb` is a size limit, not a file)
      for (const name of Object.keys(properties)) {
        expect(name, 'input field name').not.toMatch(
          /base64|binary|bytes|blob|^(file|data|content)$/i,
        );
      }
      expect(JSON.stringify(tool?.inputSchema)).not.toMatch(/contentEncoding|"format":"binary"/);

      // When: the tool is called and no Paperless-ngx is configured
      const outcome = await callTool(session, REPORT_TOOL, {
        type: 'claim',
        sourceId: 'src-syn-e2e',
        language: 'en',
        title: 'Synthetic report',
      });

      // Then: a tool error carries the route's status and code, as JSON text only
      expect(outcome.isError).toBe(true);
      expect(outcome.structuredContent).toMatchObject({
        status: 503,
        error: { code: 'PAPERLESS_NOT_CONFIGURED' },
      });
      const content = (outcome as { content?: { type: string }[] }).content ?? [];
      expect(content.length).toBeGreaterThan(0);
      expect(content.every((block) => block.type === 'text')).toBe(true);
    } finally {
      await session.client.close().catch(() => undefined);
    }
  });
});
