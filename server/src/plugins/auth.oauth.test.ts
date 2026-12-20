import { describe, it, expect, beforeAll, afterAll, afterEach, jest } from '@jest/globals';
import { randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { oauthAuthorizationRequests, oauthGrants, oauthClients, users } from '../db/schema.js';
import * as apiTokenService from '../services/apiTokenService.js';
import {
  createUserWithSession,
  mcpHeaders,
  nextIp,
  runOAuthFlow,
  seedAccessToken,
  startProbeApp,
} from '../test-helpers/oauthFlow.js';
import type { AuthProbe, ProbeApp } from '../test-helpers/oauthFlow.js';

describe('OAuth access tokens in the authentication hook', () => {
  let t: ProbeApp;
  let seq = 0;
  beforeAll(async () => {
    t = await startProbeApp();
  });
  afterAll(async () => {
    await t.close();
  });

  const newUser = (role: 'member' | 'admin' = 'member') =>
    createUserWithSession(t.app, `probe${(seq += 1)}@example.com`, role);

  const me = (headers: Record<string, string>, remoteAddress: string = nextIp()) =>
    t.app.inject({ method: 'GET', url: '/api/users/me', headers, remoteAddress });

  describe('a valid token with the dispatch marker', () => {
    it('authenticates as the consenting user and reports the oauth method and grant (AC 33)', async () => {
      const user = await newUser();
      const { secret, grantId, clientId } = seedAccessToken(t.app, user.id);
      const res = await me(mcpHeaders(t.app, secret));
      expect(res.statusCode).toBe(200);
      const body = res.json() as AuthProbe;
      expect(body).toEqual({
        authMethod: 'oauth',
        oauth: { grantId, clientId, scopes: ['project'] },
        userId: user.id,
      });
    });

    it('works through a full consent flow and ignores the session cookie of another user', async () => {
      // Mutation caught: the cookie being read on the oauth branch (a confused-deputy session).
      const owner = await newUser();
      const bystander = await newUser();
      const flow = await runOAuthFlow(t.app, { cookie: owner.cookie });
      const res = await me({ ...mcpHeaders(t.app, flow.accessToken), cookie: bystander.cookie });
      expect(res.statusCode).toBe(200);
      expect((res.json() as AuthProbe).userId).toBe(owner.id);
      expect((res.json() as AuthProbe).authMethod).toBe('oauth');
    });

    it('accepts the Bearer scheme in any letter case', async () => {
      const user = await newUser();
      const { secret } = seedAccessToken(t.app, user.id);
      for (const scheme of ['bearer', 'BEARER']) {
        const res = await me({
          ...mcpHeaders(t.app, secret),
          authorization: `${scheme} ${secret}`,
        });
        expect([scheme, res.statusCode]).toEqual([scheme, 200]);
      }
    });

    it('carries the intersection of token and grant scope', async () => {
      const admin = await newUser('admin');
      const both = seedAccessToken(t.app, admin.id, { scope: 'project admin' });
      expect(
        ((await me(mcpHeaders(t.app, both.secret))).json() as AuthProbe).oauth?.scopes,
      ).toEqual(['project', 'admin']);
    });
  });

  describe('refusals answer 401 and never fall back to the cookie (AC 33)', () => {
    it("refuses a valid token without the marker, even with the owner's valid session cookie", async () => {
      // Mutation caught: a dropped marker check (a leaked csat_ token usable outside MCP calls).
      const user = await newUser();
      const { secret } = seedAccessToken(t.app, user.id);
      const res = await me({ authorization: `Bearer ${secret}`, cookie: user.cookie });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('UNAUTHORIZED');
    });

    it('refuses a wrong, truncated or extended marker', async () => {
      const user = await newUser();
      const { secret } = seedAccessToken(t.app, user.id);
      const header = t.app.mcpDispatchMarker.header;
      const value = t.app.mcpDispatchMarker.value;
      const wrong = [
        randomBytes(32).toString('hex'),
        value.slice(0, -1),
        `${value}0`,
        '',
        `${value.slice(0, -1)}${value.endsWith('0') ? '1' : '0'}`, // one character off
      ];
      for (const marker of wrong) {
        const res = await me({ authorization: `Bearer ${secret}`, [header]: marker });
        expect([marker.slice(0, 6), res.statusCode]).toEqual([marker.slice(0, 6), 401]);
      }
    });

    it('refuses an expired token, an unknown token and a token of an inactive grant', async () => {
      const user = await newUser();
      const expired = seedAccessToken(t.app, user.id, {
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      });
      const inactive = seedAccessToken(t.app, user.id, { activated: false });
      for (const secret of [
        expired.secret,
        inactive.secret,
        `csat_${'0'.repeat(64)}`,
        'csat_short',
      ]) {
        const res = await me(mcpHeaders(t.app, secret));
        expect([secret.slice(0, 10), res.statusCode]).toEqual([secret.slice(0, 10), 401]);
      }
    });

    it('refuses the token of a deactivated user (AC 37)', async () => {
      // Mutation caught: a dropped deactivation join in validateAccessToken.
      const user = await newUser();
      const { secret } = seedAccessToken(t.app, user.id);
      expect((await me(mcpHeaders(t.app, secret))).statusCode).toBe(200);
      t.app.db
        .update(users)
        .set({ deactivatedAt: new Date().toISOString() })
        .where(eq(users.id, user.id))
        .run();
      expect((await me(mcpHeaders(t.app, secret))).statusCode).toBe(401);
    });

    it('refuses a token once its grant is deleted', async () => {
      const user = await newUser();
      const { secret, grantId } = seedAccessToken(t.app, user.id);
      t.app.db.delete(oauthGrants).where(eq(oauthGrants.id, grantId)).run();
      expect((await me(mcpHeaders(t.app, secret))).statusCode).toBe(401);
    });
  });

  describe('public routes', () => {
    it('ignores a csat_ token on a public route and counts no failure', async () => {
      const ip = '203.0.113.200';
      for (let i = 0; i < 25; i++) {
        const res = await t.app.inject({
          method: 'GET',
          url: '/api/health',
          headers: { authorization: `Bearer csat_${'1'.repeat(64)}` },
          remoteAddress: ip,
        });
        expect([i, res.statusCode]).toEqual([i, 200]);
      }
      const first = await me({ authorization: `Bearer csat_${'1'.repeat(64)}` }, ip);
      expect(first.statusCode).toBe(401);
    });
  });

  describe('last_used_at', () => {
    it('is written on first use for the grant and the client, and not rewritten within 5 minutes', async () => {
      const user = await newUser();
      const { secret, grantId, clientId } = seedAccessToken(t.app, user.id);
      t.app.db
        .update(oauthClients)
        .set({ lastUsedAt: null })
        .where(eq(oauthClients.id, clientId))
        .run();
      const grant = () =>
        t.app.db.select().from(oauthGrants).where(eq(oauthGrants.id, grantId)).get();
      expect(grant()?.lastUsedAt).toBeNull();

      await me(mcpHeaders(t.app, secret));
      const first = grant()?.lastUsedAt;
      expect(first).not.toBeNull();
      expect(Math.abs(Date.now() - Date.parse(first!))).toBeLessThan(60_000);
      expect(
        t.app.db.select().from(oauthClients).where(eq(oauthClients.id, clientId)).get()?.lastUsedAt,
      ).not.toBeNull();

      const recent = new Date(Date.now() - 60_000).toISOString();
      t.app.db
        .update(oauthGrants)
        .set({ lastUsedAt: recent })
        .where(eq(oauthGrants.id, grantId))
        .run();
      await me(mcpHeaders(t.app, secret));
      expect(grant()?.lastUsedAt).toBe(recent);

      const old = new Date(Date.now() - 6 * 60_000).toISOString();
      t.app.db
        .update(oauthGrants)
        .set({ lastUsedAt: old })
        .where(eq(oauthGrants.id, grantId))
        .run();
      await me(mcpHeaders(t.app, secret));
      expect(grant()?.lastUsedAt).not.toBe(old);
    });

    it('does not fail the request when recording the use fails, and logs it', async () => {
      const user = await newUser();
      const { secret, grantId } = seedAccessToken(t.app, user.id);
      t.app.db
        .update(oauthGrants)
        .set({ lastUsedAt: null })
        .where(eq(oauthGrants.id, grantId))
        .run();
      t.app.db.$client.exec(
        `CREATE TRIGGER block_grant_touch BEFORE UPDATE OF last_used_at ON oauth_grants
         BEGIN SELECT RAISE(ABORT, 'blocked'); END`,
      );
      try {
        const res = await me(mcpHeaders(t.app, secret));
        expect(res.statusCode).toBe(200);
        const entry = t.logs().find((l) => l.msg === 'Failed to record OAuth token use');
        expect(entry).toBeDefined();
        expect(entry?.grantId).toBe(grantId);
      } finally {
        t.app.db.$client.exec('DROP TRIGGER block_grant_touch');
      }
    });
  });

  describe('personal API tokens are unchanged next to OAuth tokens', () => {
    it('still authenticates a cst_ token as api_token without a marker', async () => {
      const user = await newUser();
      const { secret } = apiTokenService.createToken(t.app.db, user.id, {
        name: 'test',
        expiresInDays: 30,
      });
      const res = await me({ authorization: `Bearer ${secret}` });
      expect(res.statusCode).toBe(200);
      expect((res.json() as AuthProbe).authMethod).toBe('api_token');
      expect((res.json() as AuthProbe).oauth).toBeNull();
    });

    it('ignores an Authorization value that is neither cst_ nor csat_ and uses the session cookie', async () => {
      const user = await newUser();
      for (const authorization of ['Bearer some-other-token', 'Basic dXNlcjpwYXNz', 'Bearer ']) {
        const res = await me({ authorization, cookie: user.cookie });
        expect([authorization, res.statusCode]).toEqual([authorization, 200]);
        expect((res.json() as AuthProbe).authMethod).toBe('session');
        expect((res.json() as AuthProbe).oauth).toBeNull();
      }
    });

    it('does not accept a csat_ token as a cookie-less session either', async () => {
      const user = await newUser();
      const { secret } = seedAccessToken(t.app, user.id);
      const res = await me({ cookie: `cornerstone_session=${secret}` });
      expect(res.statusCode).toBe(401);
    });
  });

  describe('hourly cleanup', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it('removes expired OAuth records on the hourly tick and logs the counts', async () => {
      jest.useFakeTimers({
        doNotFake: [
          'Date',
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setTimeout',
          'clearTimeout',
        ],
      });
      const probe = await startProbeApp();
      try {
        const user = await createUserWithSession(probe.app, 'cleanup@example.com');
        const { clientId } = seedAccessToken(probe.app, user.id);
        const id = `csq_${randomBytes(32).toString('hex')}`;
        probe.app.db
          .insert(oauthAuthorizationRequests)
          .values({
            id,
            clientId,
            userId: null,
            redirectUri: 'http://127.0.0.1:53682/callback',
            redirectUriGiven: true,
            scope: 'project',
            state: null,
            codeChallenge: 'a'.repeat(43),
            resource: 'https://cornerstone.example.com/mcp',
            createdAt: new Date(Date.now() - 3600_000).toISOString(),
            expiresAt: new Date(Date.now() - 1000).toISOString(),
          })
          .run();
        jest.advanceTimersByTime(60 * 60 * 1000);
        expect(
          probe.app.db
            .select()
            .from(oauthAuthorizationRequests)
            .where(eq(oauthAuthorizationRequests.id, id))
            .all(),
        ).toEqual([]);
        const lines = probe.logs().filter((l) => l.msg === 'Cleaned up OAuth records');
        expect(lines).toHaveLength(1);
        expect(lines[0]?.level).toBe(30);
        const entry = lines[0];
        expect(entry).toMatchObject({ requests: 1 });
      } finally {
        await probe.close();
      }
    });

    it('counts dead grants in the one cleanup info line', async () => {
      // Mutation caught: deadGrants missing from the total, so the line is never logged for them.
      jest.useFakeTimers({
        doNotFake: [
          'Date',
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setTimeout',
          'clearTimeout',
        ],
      });
      const probe = await startProbeApp();
      try {
        const user = await createUserWithSession(probe.app, 'dead@example.com');
        // Activated grant whose only access token has expired and that has no refresh token.
        const { grantId } = seedAccessToken(probe.app, user.id, {
          expiresAt: new Date(Date.now() - 1000).toISOString(),
        });
        jest.advanceTimersByTime(60 * 60 * 1000);
        const lines = probe.logs().filter((l) => l.msg === 'Cleaned up OAuth records');
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({ deadGrants: 1, codesAndAccess: 1 });
        expect(
          probe.app.db.select().from(oauthGrants).where(eq(oauthGrants.id, grantId)).all(),
        ).toEqual([]);
      } finally {
        await probe.close();
      }
    });

    it('logs nothing about OAuth records when the hourly tick finds nothing to remove', async () => {
      jest.useFakeTimers({
        doNotFake: [
          'Date',
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setTimeout',
          'clearTimeout',
        ],
      });
      const probe = await startProbeApp();
      try {
        jest.advanceTimersByTime(60 * 60 * 1000);
        expect(probe.logs().some((l) => l.msg === 'Cleaned up OAuth records')).toBe(false);
        expect(probe.logs().some((l) => l.msg === 'Failed to clean up OAuth records')).toBe(false);
      } finally {
        await probe.close();
      }
    });

    it('keeps the session cleanup running and logs when the OAuth cleanup throws', async () => {
      jest.useFakeTimers({
        doNotFake: [
          'Date',
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setTimeout',
          'clearTimeout',
        ],
      });
      const probe = await startProbeApp();
      try {
        probe.app.db.$client.exec('DROP TABLE oauth_authorization_requests');
        jest.advanceTimersByTime(60 * 60 * 1000);
        expect(probe.logs().some((l) => l.msg === 'Failed to clean up OAuth records')).toBe(true);
        expect(probe.logs().some((l) => l.msg === 'Failed to clean up expired sessions')).toBe(
          false,
        );
      } finally {
        await probe.close();
      }
    });
  });
});

describe('OAuth access tokens while MCP is inactive or the failure limiter is tight', () => {
  it('refuses a csat_ token with a correct marker while MCP is inactive (AC 33)', async () => {
    // Mutation caught: a dropped `mcpActivation.active` condition on the oauth branch.
    const probe = await startProbeApp({ MCP_ENABLED: 'false' });
    try {
      const user = await createUserWithSession(probe.app, 'inactive@example.com');
      const { secret } = seedAccessToken(probe.app, user.id);
      const res = await probe.app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers: mcpHeaders(probe.app, secret),
      });
      expect(res.statusCode).toBe(401);
    } finally {
      await probe.close();
    }
  });

  it('counts refusals on the same limiter as cst_ failures and answers 429 after AUTH_RATE_LIMIT_MAX (AC 38)', async () => {
    // Mutation caught: the csat_ branch using its own counter (or none) instead of the shared one.
    const probe = await startProbeApp({ AUTH_RATE_LIMIT_MAX: '3' });
    try {
      const user = await createUserWithSession(probe.app, 'limit@example.com');
      const { secret } = seedAccessToken(probe.app, user.id);
      const ip = '203.0.113.210';
      const call = (headers: Record<string, string>, remoteAddress = ip) =>
        probe.app.inject({ method: 'GET', url: '/api/users/me', headers, remoteAddress });

      // 1: csat_ without marker, 2: cst_ unknown, 3: csat_ unknown with marker -> all 401
      expect((await call({ authorization: `Bearer ${secret}` })).statusCode).toBe(401);
      expect((await call({ authorization: `Bearer cst_${'0'.repeat(64)}` })).statusCode).toBe(401);
      expect((await call({ ...mcpHeaders(probe.app, `csat_${'0'.repeat(64)}`) })).statusCode).toBe(
        401,
      );

      const blocked = await call({ authorization: `Bearer ${secret}` });
      expect(blocked.statusCode).toBe(429);
      expect(blocked.json().error.code).toBe('RATE_LIMIT_EXCEEDED');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

      // Another address is unaffected, and a valid call counts nothing.
      expect((await call(mcpHeaders(probe.app, secret), '203.0.113.211')).statusCode).toBe(200);
    } finally {
      await probe.close();
    }
  });

  it('shares nothing between two apps: each boot has its own marker', async () => {
    // Mutation caught: a constant or env-derived marker.
    const a = await startProbeApp();
    const b = await startProbeApp();
    try {
      expect(a.app.mcpDispatchMarker.value).toMatch(/^[0-9a-f]{64}$/);
      expect(a.app.mcpDispatchMarker.value).not.toBe(b.app.mcpDispatchMarker.value);
      const user = await createUserWithSession(a.app, `u-${randomUUID()}@example.com`);
      const { secret } = seedAccessToken(a.app, user.id);
      const res = await a.app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers: {
          authorization: `Bearer ${secret}`,
          [a.app.mcpDispatchMarker.header]: b.app.mcpDispatchMarker.value,
        },
      });
      expect(res.statusCode).toBe(401);
    } finally {
      await a.close();
      await b.close();
    }
  });
});
