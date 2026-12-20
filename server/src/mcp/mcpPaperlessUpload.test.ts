/**
 * The bank report upload through the MCP endpoint and the API token (#2426, ADR-043 §13):
 * `tools/call post_source_reports_paperless_upload` with an OAuth access token (scope `project`)
 * answers a tool error when Paperless-ngx is off and `structuredContent` JSON (never file bytes)
 * when it is on; a personal `cst_` token reaches the REST route directly. Synthetic data only.
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import type { FastifyInstance } from 'fastify';
import * as apiTokenService from '../services/apiTokenService.js';
import { _resetFilterTagCache } from '../services/paperlessService.js';
import { _resetReportGenerationGuard } from '../services/reportPaperlessUploadService.js';
import {
  createUserWithSession,
  mcpPost,
  seedAccessToken,
  startOAuthApp,
} from '../test-helpers/oauthFlow.js';
import type { OAuthTestApp } from '../test-helpers/oauthFlow.js';
import {
  PAPERLESS_ENV,
  createFakePaperless,
  dbSnapshot,
  seedReport,
} from '../test/reportFixtures.js';
import type { FakePaperless } from '../test/reportFixtures.js';

const TOOL = 'post_source_reports_paperless_upload';

function callTool(app: FastifyInstance, token: string, args: Record<string, unknown>) {
  return mcpPost(app, {
    token,
    body: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: TOOL, arguments: args },
    },
  });
}

const args = (sourceId: string) => ({
  type: 'claim',
  sourceId,
  language: 'en',
  title: 'Synthetic MCP report',
});

describe('paperless-upload with Paperless-ngx off', () => {
  let t: OAuthTestApp;

  beforeEach(async () => {
    t = await startOAuthApp({
      PAPERLESS_URL: undefined,
      PAPERLESS_API_TOKEN: undefined,
      PAPERLESS_FILTER_TAG: undefined,
    });
    _resetReportGenerationGuard();
  });
  afterEach(async () => {
    await t.close();
  });

  it('returns a tool error carrying PAPERLESS_NOT_CONFIGURED for an OAuth token (csat_, project)', async () => {
    const user = await createUserWithSession(t.app, 'mcp-off@example.com', 'member');
    const { secret } = seedAccessToken(t.app, user.id, { scope: 'project' });

    const res = await callTool(t.app, secret, args('src-any'));

    expect(res.statusCode).toBe(200);
    const result = JSON.parse(res.body).result;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('PAPERLESS_NOT_CONFIGURED');
  });

  it('lets a personal cst_ token reach the REST route: 503 proves auth passed', async () => {
    const user = await createUserWithSession(t.app, 'rest-off@example.com', 'member');
    const { secret } = apiTokenService.createToken(t.app.db, user.id, {
      name: 'synthetic',
      expiresInDays: null,
    });
    expect(secret.startsWith('cst_')).toBe(true);

    const res = await t.app.inject({
      method: 'POST',
      url: '/api/source-reports/paperless-upload',
      headers: { authorization: `Bearer ${secret}` },
      payload: args('src-any'),
    });

    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('PAPERLESS_NOT_CONFIGURED');
  });

  it('refuses the REST route without any credential', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/source-reports/paperless-upload',
      payload: args('src-any'),
    });

    expect(res.statusCode).toBe(401);
  });
});

describe('paperless-upload with Paperless-ngx on', () => {
  let t: OAuthTestApp;
  let fake: FakePaperless;

  beforeEach(async () => {
    t = await startOAuthApp({ ...PAPERLESS_ENV });
    fake = createFakePaperless();
    fake.install();
    _resetFilterTagCache();
    _resetReportGenerationGuard();
  });
  afterEach(async () => {
    fake.restore();
    await t.close();
  });

  it('files the report and answers JSON only as structuredContent', async () => {
    const user = await createUserWithSession(t.app, 'mcp-on@example.com', 'member');
    const { secret } = seedAccessToken(t.app, user.id, { scope: 'project' });
    const seeded = seedReport(t.app, { invoices: [{}, {}] });
    const before = dbSnapshot(t.app);

    const res = await callTool(t.app, secret, args(seeded.sourceId));

    expect(res.statusCode).toBe(200);
    const result = JSON.parse(res.body).result;
    expect(result.isError).toBeUndefined();
    expect(Object.keys(result.structuredContent).sort()).toEqual([
      'invoiceCount',
      'parts',
      'skippedDocuments',
      'taskIds',
      'warnings',
    ]);
    expect(result.structuredContent.invoiceCount).toBe(2);
    expect(result.structuredContent.taskIds).toHaveLength(1);
    const wire = res.body;
    expect(wire).not.toContain('%PDF');
    expect(wire).not.toMatch(/[A-Za-z0-9+/=]{300,}/);
    expect(fake.uploads).toHaveLength(1);
    expect(dbSnapshot(t.app)).toBe(before);
  });

  it('returns the validation failure as a tool error without uploading', async () => {
    const user = await createUserWithSession(t.app, 'mcp-bad@example.com', 'member');
    const { secret } = seedAccessToken(t.app, user.id, { scope: 'project' });

    const res = await callTool(t.app, secret, { type: 'claim', sourceId: 'x', language: 'en' });

    const result = JSON.parse(res.body).result;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('VALIDATION_ERROR');
    expect(fake.uploads).toHaveLength(0);
  });

  it('returns a busy tool error while another report is generated', async () => {
    const user = await createUserWithSession(t.app, 'mcp-busy@example.com', 'member');
    const { secret } = seedAccessToken(t.app, user.id, { scope: 'project' });
    const seeded = seedReport(t.app);
    fake.hangOn = '/api/tags/?';
    const first = callTool(t.app, secret, args(seeded.sourceId));
    while (!fake.requests.some((r) => r.url.includes('/api/tags/?'))) {
      await new Promise((r) => setTimeout(r, 5));
    }

    const second = await callTool(t.app, secret, args(seeded.sourceId));

    const result = JSON.parse(second.body).result;
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('RATE_LIMIT_EXCEEDED');
    fake.release();
    expect(JSON.parse((await first).body).result.isError).toBeUndefined();
  });
});
