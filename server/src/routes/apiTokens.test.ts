import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type {
  ApiErrorResponse,
  ApiToken,
  ApiTokenListResponse,
  CreateApiTokenResponse,
  UserRole,
} from '@cornerstone/shared';
import { buildApp } from '../app.js';
import { apiTokens } from '../db/schema.js';
import * as userService from '../services/userService.js';
import * as sessionService from '../services/sessionService.js';
import * as apiTokenService from '../services/apiTokenService.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const URL = '/api/users/me/api-tokens';

describe('Personal API token routes', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    originalEnv = { ...process.env };
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-api-token-routes-test-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';
    app = await buildApp();
  });

  afterEach(async () => {
    jest.useRealTimers();
    if (app) await app.close();
    process.env = originalEnv;
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  async function login(email = 'member@example.com', role: UserRole = 'member') {
    const user = await userService.createLocalUser(
      app.db,
      email,
      'Test User',
      'password123456',
      role,
    );
    const cookie = `cornerstone_session=${sessionService.createSession(app.db, user.id, 3600)}`;
    return { user, cookie };
  }

  const create = (cookie: string, payload: unknown) =>
    app.inject({ method: 'POST', url: URL, headers: { cookie }, payload: payload as object });

  const rowCount = () => app.db.select().from(apiTokens).all().length;

  describe('authentication', () => {
    it('answers 401 on all three routes without a credential', async () => {
      expect((await app.inject({ method: 'GET', url: URL })).statusCode).toBe(401);
      expect(
        (await app.inject({ method: 'POST', url: URL, payload: { name: 'x', expiresInDays: 30 } }))
          .statusCode,
      ).toBe(401);
      expect((await app.inject({ method: 'DELETE', url: `${URL}/abc` })).statusCode).toBe(401);
    });

    it('answers 403 SESSION_REQUIRED to a valid API token on all three routes', async () => {
      const { user } = await login();
      const { secret, token } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      const headers = { authorization: `Bearer ${secret}` };
      const responses = [
        await app.inject({ method: 'GET', url: URL, headers }),
        await app.inject({
          method: 'POST',
          url: URL,
          headers,
          payload: { name: 'n', expiresInDays: 30 },
        }),
        await app.inject({ method: 'DELETE', url: `${URL}/${token.id}`, headers }),
      ];
      for (const res of responses) {
        expect(res.statusCode).toBe(403);
        expect((res.json() as ApiErrorResponse).error.code).toBe('SESSION_REQUIRED');
      }
      expect(rowCount()).toBe(1);
    });
  });

  describe('POST /api/users/me/api-tokens', () => {
    it.each([30, 90, 365] as const)('creates a token that expires in %i days', async (days) => {
      const { cookie } = await login();
      const before = Date.now();
      const res = await create(cookie, { name: 'CI', expiresInDays: days });
      const after = Date.now();
      expect(res.statusCode).toBe(201);
      const body = res.json() as CreateApiTokenResponse;
      const expires = Date.parse(body.token.expiresAt!);
      expect(expires).toBeGreaterThanOrEqual(before + days * DAY_MS);
      expect(expires).toBeLessThanOrEqual(after + days * DAY_MS);
      expect(body.token.isExpired).toBe(false);
      expect(body.token.name).toBe('CI');
    });

    it('creates a token without expiry for null', async () => {
      const { cookie } = await login();
      const res = await create(cookie, { name: 'forever', expiresInDays: null });
      expect(res.statusCode).toBe(201);
      expect((res.json() as CreateApiTokenResponse).token.expiresAt).toBeNull();
    });

    it('answers 201 with Cache-Control no-store and a well-formed secret', async () => {
      const { cookie } = await login();
      const res = await create(cookie, { name: 'CI', expiresInDays: 90 });
      expect(res.statusCode).toBe(201);
      expect(res.headers['cache-control']).toBe('no-store');
      const body = res.json() as CreateApiTokenResponse;
      expect(body.secret).toMatch(/^cst_[0-9a-f]{64}$/);
      expect(body.token.hint).toBe(body.secret.slice(-4));
      expect(Object.keys(body).sort()).toEqual(['secret', 'token']);
    });

    it('returns a secret that authenticates, and only until it is revoked', async () => {
      const { cookie, user } = await login();
      const body = (
        await create(cookie, { name: 'CI', expiresInDays: 90 })
      ).json() as CreateApiTokenResponse;
      const use = () =>
        app.inject({
          method: 'GET',
          url: '/api/users/me',
          headers: { authorization: `Bearer ${body.secret}` },
        });
      const ok = await use();
      expect(ok.statusCode).toBe(200);
      expect(ok.json().id).toBe(user.id);
      await app.inject({ method: 'DELETE', url: `${URL}/${body.token.id}`, headers: { cookie } });
      expect((await use()).statusCode).toBe(401);
    });

    it('stores the hash and the hint, never the secret', async () => {
      const { cookie } = await login();
      const body = (
        await create(cookie, { name: 'CI', expiresInDays: 90 })
      ).json() as CreateApiTokenResponse;
      const row = app.db.select().from(apiTokens).where(eq(apiTokens.id, body.token.id)).get()!;
      expect(row.tokenHash).toBe(sha256(body.secret));
      expect(row.tokenHint).toBe(body.secret.slice(-4));
      expect(JSON.stringify(row)).not.toContain(body.secret);
    });

    it('puts neither the secret nor the hash in any later response', async () => {
      const { cookie } = await login();
      const body = (
        await create(cookie, { name: 'CI', expiresInDays: 90 })
      ).json() as CreateApiTokenResponse;
      const list = await app.inject({ method: 'GET', url: URL, headers: { cookie } });
      const me = await app.inject({ method: 'GET', url: '/api/users/me', headers: { cookie } });
      const del = await app.inject({
        method: 'DELETE',
        url: `${URL}/nope`,
        headers: { cookie },
      });
      for (const res of [list, me, del]) {
        expect(res.body).not.toContain(body.secret);
        expect(res.body).not.toContain(sha256(body.secret));
      }
    });

    it('trims the name', async () => {
      const { cookie } = await login();
      const res = await create(cookie, { name: '  spaced  ', expiresInDays: 30 });
      expect(res.statusCode).toBe(201);
      expect((res.json() as CreateApiTokenResponse).token.name).toBe('spaced');
    });

    it('accepts a name of 100 characters after trimming', async () => {
      const { cookie } = await login();
      const res = await create(cookie, { name: `  ${'a'.repeat(100)}  `, expiresInDays: 30 });
      expect(res.statusCode).toBe(201);
      expect((res.json() as CreateApiTokenResponse).token.name).toHaveLength(100);
    });

    it('accepts a one-character name', async () => {
      const { cookie } = await login();
      expect((await create(cookie, { name: 'x', expiresInDays: 30 })).statusCode).toBe(201);
    });

    it.each([
      ['an empty string', ''],
      ['blank', '   \t '],
      ['null', null],
      ['101 characters', 'a'.repeat(101)],
      ['101 characters after trimming', ` ${'a'.repeat(101)} `],
    ])('refuses a name that is %s with a field error on /name', async (_label, name) => {
      const { cookie } = await login();
      const res = await create(cookie, { name, expiresInDays: 30 });
      expect(res.statusCode).toBe(400);
      const error = (res.json() as ApiErrorResponse).error;
      expect(error.code).toBe('VALIDATION_ERROR');
      const fields = (error.details as { fields: { path: string; message: string }[] }).fields;
      expect(fields[0]!.path).toBe('/name');
      expect(fields[0]!.message.length).toBeGreaterThan(0);
      expect(rowCount()).toBe(0);
    });

    it.each([
      ['a NUL', 'CI\u0000job'],
      ['a newline', 'CI\njob'],
      ['a carriage return', 'CI\rjob'],
      ['a tab', 'CI\tjob'],
      ['a DEL', 'CI\u007fjob'],
    ])('refuses a name with %s inside, with a field error on /name', async (_label, name) => {
      const { cookie } = await login();
      const res = await create(cookie, { name, expiresInDays: 30 });
      expect(res.statusCode).toBe(400);
      const error = (res.json() as ApiErrorResponse).error;
      expect(error.code).toBe('VALIDATION_ERROR');
      const fields = (error.details as { fields: { path: string; message: string }[] }).fields;
      expect(fields[0]!.path).toBe('/name');
      expect(fields[0]!.message).toContain('without control characters');
      expect(rowCount()).toBe(0);
    });

    it.each([
      ['a leading newline', '\nCI job'],
      ['a trailing newline', 'CI job\n'],
      ['surrounding newlines and tabs', '\n\tCI job\r\n'],
    ])('trims %s and accepts the name', async (_label, name) => {
      const { cookie } = await login();
      const res = await create(cookie, { name, expiresInDays: 30 });
      expect(res.statusCode).toBe(201);
      expect((res.json() as CreateApiTokenResponse).token.name).toBe('CI job');
      expect(rowCount()).toBe(1);
    });

    it('names the 1 to 100 character range and the control-character rule in the message', async () => {
      const { cookie } = await login();
      const res = await create(cookie, { name: '', expiresInDays: 30 });
      const error = (res.json() as ApiErrorResponse).error;
      const fields = (error.details as { fields: { path: string; message: string }[] }).fields;
      expect(fields[0]!.message).toBe(
        'name must be between 1 and 100 characters without control characters',
      );
    });

    it('refuses a missing name', async () => {
      const { cookie } = await login();
      const res = await create(cookie, { expiresInDays: 30 });
      expect(res.statusCode).toBe(400);
      expect(rowCount()).toBe(0);
    });

    it.each([
      ['an empty string', ''],
      ['a numeric string', '30'],
      ['zero', 0],
      ['false', false],
      ['a number not on the list', 31],
      ['a negative number', -30],
      ['a float', 30.5],
      ['a string "null"', 'null'],
      ['an array', [30]],
      ['an object', {}],
    ])('refuses expiresInDays that is %s, and creates no row', async (_label, expiresInDays) => {
      const { cookie } = await login();
      const res = await create(cookie, { name: 'CI', expiresInDays });
      expect(res.statusCode).toBe(400);
      expect((res.json() as ApiErrorResponse).error.code).toBe('VALIDATION_ERROR');
      expect(rowCount()).toBe(0);
    });

    it('refuses a missing expiresInDays (a token never expires only on an explicit null)', async () => {
      const { cookie } = await login();
      const res = await create(cookie, { name: 'CI' });
      expect(res.statusCode).toBe(400);
      expect(rowCount()).toBe(0);
    });

    it('refuses an empty body and a body that is not an object', async () => {
      const { cookie } = await login();
      expect((await create(cookie, {})).statusCode).toBe(400);
      const res = await app.inject({
        method: 'POST',
        url: URL,
        headers: { cookie, 'content-type': 'application/json' },
        payload: '[]',
      });
      expect(res.statusCode).toBe(400);
      expect(rowCount()).toBe(0);
    });

    it('refuses the 21st token with 409 API_TOKEN_LIMIT_REACHED and details.limit 20', async () => {
      const { cookie } = await login();
      for (let i = 0; i < 20; i++) {
        expect((await create(cookie, { name: `T${i}`, expiresInDays: 30 })).statusCode).toBe(201);
      }
      const res = await create(cookie, { name: 'one too many', expiresInDays: 30 });
      expect(res.statusCode).toBe(409);
      const error = (res.json() as ApiErrorResponse).error;
      expect(error.code).toBe('API_TOKEN_LIMIT_REACHED');
      expect(error.details).toEqual({ limit: 20 });
      expect(rowCount()).toBe(20);
    });

    it('counts expired tokens against the limit', async () => {
      const { cookie, user } = await login();
      for (let i = 0; i < 20; i++) {
        await create(cookie, { name: `T${i}`, expiresInDays: 30 });
      }
      app.db
        .update(apiTokens)
        .set({ expiresAt: new Date(Date.now() - DAY_MS).toISOString() })
        .where(eq(apiTokens.userId, user.id))
        .run();
      const res = await create(cookie, { name: 'x', expiresInDays: 30 });
      expect(res.statusCode).toBe(409);
    });

    it('allows creation again after one revoke', async () => {
      const { cookie } = await login();
      const first = (
        await create(cookie, { name: 'first', expiresInDays: 30 })
      ).json() as CreateApiTokenResponse;
      for (let i = 1; i < 20; i++) await create(cookie, { name: `T${i}`, expiresInDays: 30 });
      expect((await create(cookie, { name: 'x', expiresInDays: 30 })).statusCode).toBe(409);
      await app.inject({ method: 'DELETE', url: `${URL}/${first.token.id}`, headers: { cookie } });
      expect((await create(cookie, { name: 'x', expiresInDays: 30 })).statusCode).toBe(201);
      expect(rowCount()).toBe(20);
    });

    it('keeps the limit when 30 creates arrive at once: exactly 20 succeed and 10 get 409', async () => {
      const { cookie } = await login();
      const results = await Promise.all(
        Array.from({ length: 30 }, (_v, i) => create(cookie, { name: `P${i}`, expiresInDays: 30 })),
      );
      const codes = results.map((r) => r.statusCode);
      expect(codes.filter((c) => c === 201)).toHaveLength(20);
      expect(codes.filter((c) => c === 409)).toHaveLength(10);
      expect(rowCount()).toBe(20);
    });

    it('keeps the limit when creates start from 19 existing tokens', async () => {
      const { cookie, user } = await login();
      for (let i = 0; i < 19; i++) {
        apiTokenService.createToken(app.db, user.id, { name: `T${i}`, expiresInDays: 30 });
      }
      const results = await Promise.all(
        Array.from({ length: 5 }, (_v, i) => create(cookie, { name: `P${i}`, expiresInDays: 30 })),
      );
      expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
      expect(rowCount()).toBe(20);
    });

    it('counts the limit per user', async () => {
      const a = await login('a@example.com');
      const b = await login('b@example.com');
      for (let i = 0; i < 20; i++) await create(a.cookie, { name: `T${i}`, expiresInDays: 30 });
      expect((await create(a.cookie, { name: 'x', expiresInDays: 30 })).statusCode).toBe(409);
      expect((await create(b.cookie, { name: 'x', expiresInDays: 30 })).statusCode).toBe(201);
    });

    it('lets an admin create tokens too, for themselves', async () => {
      const { cookie, user } = await login('admin@example.com', 'admin');
      expect((await create(cookie, { name: 'x', expiresInDays: 30 })).statusCode).toBe(201);
      expect(apiTokenService.listTokens(app.db, user.id)).toHaveLength(1);
    });
  });

  describe('GET /api/users/me/api-tokens', () => {
    it('returns an empty list and the limit for a new user', async () => {
      const { cookie } = await login();
      const res = await app.inject({ method: 'GET', url: URL, headers: { cookie } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ tokens: [], limit: 20 });
    });

    it('lists only the own tokens, also for an admin', async () => {
      const member = await login('member@example.com');
      const admin = await login('admin@example.com', 'admin');
      await create(member.cookie, { name: 'member token', expiresInDays: 30 });
      await create(admin.cookie, { name: 'admin token', expiresInDays: 30 });
      const asAdmin = (
        await app.inject({ method: 'GET', url: URL, headers: { cookie: admin.cookie } })
      ).json() as ApiTokenListResponse;
      const asMember = (
        await app.inject({ method: 'GET', url: URL, headers: { cookie: member.cookie } })
      ).json() as ApiTokenListResponse;
      expect(asAdmin.tokens.map((t) => t.name)).toEqual(['admin token']);
      expect(asMember.tokens.map((t) => t.name)).toEqual(['member token']);
    });

    it('lists newest first, also when the timestamps are equal', async () => {
      const { cookie, user } = await login();
      for (const name of ['first', 'second', 'third']) {
        await create(cookie, { name, expiresInDays: 30 });
      }
      app.db
        .update(apiTokens)
        .set({ createdAt: '2026-03-01T10:00:00.000Z' })
        .where(eq(apiTokens.userId, user.id))
        .run();
      const body = (
        await app.inject({ method: 'GET', url: URL, headers: { cookie } })
      ).json() as ApiTokenListResponse;
      expect(body.tokens.map((t) => t.name)).toEqual(['third', 'second', 'first']);
    });

    it('includes expired tokens with isExpired true', async () => {
      const { cookie } = await login();
      await create(cookie, { name: 'old', expiresInDays: 30 });
      await create(cookie, { name: 'fresh', expiresInDays: 30 });
      app.db
        .update(apiTokens)
        .set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
        .where(eq(apiTokens.name, 'old'))
        .run();
      const body = (
        await app.inject({ method: 'GET', url: URL, headers: { cookie } })
      ).json() as ApiTokenListResponse;
      expect(body.tokens.find((t: ApiToken) => t.name === 'old')!.isExpired).toBe(true);
      expect(body.tokens.find((t: ApiToken) => t.name === 'fresh')!.isExpired).toBe(false);
      expect(body.tokens).toHaveLength(2);
    });

    it('lists rows with exactly the public fields', async () => {
      const { cookie } = await login();
      await create(cookie, { name: 'x', expiresInDays: null });
      const body = (
        await app.inject({ method: 'GET', url: URL, headers: { cookie } })
      ).json() as ApiTokenListResponse;
      expect(Object.keys(body.tokens[0]!).sort()).toEqual(
        ['createdAt', 'expiresAt', 'hint', 'id', 'isExpired', 'lastUsedAt', 'name'].sort(),
      );
    });

    it('shows last use after the token was used', async () => {
      const { cookie } = await login();
      const created = (
        await create(cookie, { name: 'x', expiresInDays: null })
      ).json() as CreateApiTokenResponse;
      await app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers: { authorization: `Bearer ${created.secret}` },
      });
      const body = (
        await app.inject({ method: 'GET', url: URL, headers: { cookie } })
      ).json() as ApiTokenListResponse;
      expect(body.tokens[0]!.lastUsedAt).not.toBeNull();
    });
  });

  describe('DELETE /api/users/me/api-tokens/:id', () => {
    it('answers 204 with an empty body and removes the token', async () => {
      const { cookie } = await login();
      const created = (
        await create(cookie, { name: 'x', expiresInDays: 30 })
      ).json() as CreateApiTokenResponse;
      const res = await app.inject({
        method: 'DELETE',
        url: `${URL}/${created.token.id}`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe('');
      expect(rowCount()).toBe(0);
    });

    it('answers 404 NOT_FOUND for an unknown id', async () => {
      const { cookie } = await login();
      const res = await app.inject({
        method: 'DELETE',
        url: `${URL}/does-not-exist`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(404);
      expect((res.json() as ApiErrorResponse).error.code).toBe('NOT_FOUND');
    });

    it('answers 404 for a token already revoked', async () => {
      const { cookie } = await login();
      const created = (
        await create(cookie, { name: 'x', expiresInDays: 30 })
      ).json() as CreateApiTokenResponse;
      const del = () =>
        app.inject({ method: 'DELETE', url: `${URL}/${created.token.id}`, headers: { cookie } });
      expect((await del()).statusCode).toBe(204);
      expect((await del()).statusCode).toBe(404);
    });

    it('answers 404 for another user token, also for an admin, and the token keeps working', async () => {
      const owner = await login('owner@example.com');
      const admin = await login('admin@example.com', 'admin');
      const other = await login('other@example.com');
      const created = (
        await create(owner.cookie, { name: 'x', expiresInDays: 30 })
      ).json() as CreateApiTokenResponse;
      for (const { cookie } of [admin, other]) {
        const res = await app.inject({
          method: 'DELETE',
          url: `${URL}/${created.token.id}`,
          headers: { cookie },
        });
        expect(res.statusCode).toBe(404);
      }
      const use = await app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers: { authorization: `Bearer ${created.secret}` },
      });
      expect(use.statusCode).toBe(200);
      expect(rowCount()).toBe(1);
    });
  });

  describe('when the user is deleted', () => {
    it('removes the tokens of a deleted user', async () => {
      const { cookie, user } = await login();
      await create(cookie, { name: 'x', expiresInDays: 30 });
      app.db.$client.pragma('foreign_keys = ON');
      app.db.$client.prepare('DELETE FROM users WHERE id = ?').run(user.id);
      expect(rowCount()).toBe(0);
    });
  });
});
