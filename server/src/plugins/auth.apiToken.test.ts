import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Writable } from 'node:stream';
import { eq } from 'drizzle-orm';
import * as realFastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions, InjectOptions } from 'fastify';
import type { UserRole } from '@cornerstone/shared';
import { apiTokens, users } from '../db/schema.js';
import * as userService from '../services/userService.js';
import * as sessionService from '../services/sessionService.js';
import * as apiTokenService from '../services/apiTokenService.js';
import * as davTokenService from '../services/davTokenService.js';
import { ALLOWED_ROUTES, SESSION_ONLY_ROUTES } from '../test-helpers/apiTokenRoutes.js';

// buildApp() takes no options. Wrap the fastify factory so a test can route the logger into a
// captured stream (set `logStream` before buildApp()), then import the app afterwards.
let logStream: Writable | null = null;
jest.unstable_mockModule('fastify', () => ({
  ...realFastify,
  default: (opts: FastifyServerOptions) => {
    const logger = logStream
      ? { ...(opts.logger as object), level: 'trace', stream: logStream }
      : opts.logger;
    return realFastify.default({ ...opts, logger } as FastifyServerOptions);
  },
}));
const { buildApp } = await import('../app.js');

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const PASSWORD = 'password123456';

type CallOptions = {
  auth?: string;
  cookie?: string;
  payload?: unknown;
  remoteAddress?: string;
};

describe('personal API tokens in the authentication hook', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let backupDir: string;
  let originalEnv: NodeJS.ProcessEnv;

  async function start(env: Record<string, string> = {}) {
    Object.assign(process.env, env);
    app = await buildApp();
    await app.ready();
  }

  beforeEach(() => {
    originalEnv = { ...process.env };
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-api-token-auth-test-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';
    backupDir = mkdtempSync(join(tmpdir(), 'cornerstone-api-token-backups-'));
    process.env.BACKUP_DIR = backupDir;
    process.env.LOG_LEVEL = 'fatal';
  });

  afterEach(async () => {
    jest.useRealTimers();
    logStream = null;
    if (app) await app.close();
    process.env = originalEnv;
    try {
      rmSync(tempDir, { recursive: true, force: true });
      rmSync(backupDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  const call = (method: string, url: string, opts: CallOptions = {}) => {
    const headers: Record<string, string> = {};
    if (opts.auth !== undefined) headers.authorization = opts.auth;
    if (opts.cookie !== undefined) headers.cookie = opts.cookie;
    return app.inject({
      method: method as 'GET',
      url,
      headers,
      ...(opts.payload !== undefined ? { payload: opts.payload as InjectOptions['payload'] } : {}),
      ...(opts.remoteAddress ? { remoteAddress: opts.remoteAddress } : {}),
    });
  };

  async function makeUser(email: string, role: UserRole = 'member') {
    return userService.createLocalUser(app.db, email, `User ${email}`, PASSWORD, role);
  }

  function cookieFor(userId: string): string {
    return `cornerstone_session=${sessionService.createSession(app.db, userId, 3600)}`;
  }

  function makeToken(userId: string, expiresInDays: 30 | 90 | 365 | null = 90) {
    return apiTokenService.createToken(app.db, userId, { name: 'test token', expiresInDays });
  }

  const bearer = (secret: string) => `Bearer ${secret}`;
  const tokenRow = (id: string) =>
    app.db.select().from(apiTokens).where(eq(apiTokens.id, id)).get() as
      typeof apiTokens.$inferSelect | undefined;

  describe('a valid token', () => {
    it('authenticates GET /api/users/me without a cookie', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      const res = await call('GET', '/api/users/me', { auth: bearer(secret) });
      expect(res.statusCode).toBe(200);
      expect(res.json().id).toBe(user.id);
    });

    it('authenticates a list route', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      const res = await call('GET', '/api/work-items', { auth: bearer(secret) });
      expect(res.statusCode).toBe(200);
    });

    it('accepts the scheme in any letter case', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      for (const scheme of ['bearer', 'BEARER', 'BeArEr']) {
        const res = await call('GET', '/api/users/me', { auth: `${scheme} ${secret}` });
        expect([scheme, res.statusCode]).toEqual([scheme, 200]);
      }
    });

    it('accepts a token without expiry', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id, null);
      expect((await call('GET', '/api/users/me', { auth: bearer(secret) })).statusCode).toBe(200);
    });

    it('answers 403 FORBIDDEN for a member on an admin route and 200 for an admin', async () => {
      await start();
      const member = await makeUser('member@example.com');
      const admin = await makeUser('admin@example.com', 'admin');
      const memberToken = makeToken(member.id).secret;
      const adminToken = makeToken(admin.id).secret;
      const asMember = await call('GET', '/api/settings/integrations', {
        auth: bearer(memberToken),
      });
      expect(asMember.statusCode).toBe(403);
      expect(asMember.json().error.code).toBe('FORBIDDEN');
      const asAdmin = await call('GET', '/api/settings/integrations', { auth: bearer(adminToken) });
      expect(asAdmin.statusCode).toBe(200);
    });

    it('follows a role change in the database', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      const url = '/api/settings/integrations';
      expect((await call('GET', url, { auth: bearer(secret) })).statusCode).toBe(403);
      app.db.update(users).set({ role: 'admin' }).where(eq(users.id, user.id)).run();
      expect((await call('GET', url, { auth: bearer(secret) })).statusCode).toBe(200);
      app.db.update(users).set({ role: 'member' }).where(eq(users.id, user.id)).run();
      expect((await call('GET', url, { auth: bearer(secret) })).statusCode).toBe(403);
    });

    it('records the token owner as createdBy, like a session does', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      const viaToken = await call('POST', '/api/work-items', {
        auth: bearer(secret),
        payload: { title: 'Made with a token' },
      });
      const viaSession = await call('POST', '/api/work-items', {
        cookie: cookieFor(user.id),
        payload: { title: 'Made with a session' },
      });
      expect(viaToken.statusCode).toBe(201);
      expect(viaSession.statusCode).toBe(201);
      expect(viaToken.json().createdBy.id).toBe(user.id);
      expect(viaToken.json().createdBy).toEqual(viaSession.json().createdBy);
    });

    it('lets the token reach the other allowed preferences route', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      const res = await call('GET', '/api/users/me/preferences', { auth: bearer(secret) });
      expect(res.statusCode).toBe(200);
    });
  });

  describe('an invalid token', () => {
    async function invalidAttempts() {
      const user = await makeUser('member@example.com');
      const revoked = makeToken(user.id);
      apiTokenService.revokeToken(app.db, user.id, revoked.token.id);
      const expired = makeToken(user.id);
      app.db
        .update(apiTokens)
        .set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
        .where(eq(apiTokens.id, expired.token.id))
        .run();
      const other = await makeUser('gone@example.com');
      const deactivated = makeToken(other.id);
      userService.deactivateUser(app.db, other.id);
      const valid = makeToken(user.id);
      return {
        'a missing header': undefined,
        'the bare prefix': 'Bearer cst_',
        'a short value': 'Bearer cst_xyz',
        'upper-case hex': `Bearer cst_${valid.secret.slice(4).toUpperCase()}`,
        'an unknown well-formed secret': `Bearer cst_${'a'.repeat(64)}`,
        'a revoked token': bearer(revoked.secret),
        'an expired token': bearer(expired.secret),
        'a deactivated user': bearer(deactivated.secret),
      } as Record<string, string | undefined>;
    }

    it('answers 401 with one identical body for every kind of failure', async () => {
      await start();
      const attempts = await invalidAttempts();
      const bodies: unknown[] = [];
      for (const [label, auth] of Object.entries(attempts)) {
        const res = await call('GET', '/api/users/me', auth === undefined ? {} : { auth });
        expect([label, res.statusCode]).toEqual([label, 401]);
        expect(res.headers['retry-after']).toBeUndefined();
        bodies.push(res.json());
      }
      for (const body of bodies) {
        expect(body).toEqual(bodies[0]);
      }
      expect((bodies[0] as { error: { code: string } }).error.code).toBe('UNAUTHORIZED');
    });

    it('answers 401 on a session-only route too, not 403 (a token must be valid first)', async () => {
      await start();
      const attempts = await invalidAttempts();
      for (const [label, auth] of Object.entries(attempts)) {
        const res = await call(
          'GET',
          '/api/users/me/api-tokens',
          auth === undefined ? {} : { auth },
        );
        expect([label, res.statusCode]).toEqual([label, 401]);
      }
    });

    it('does not leak the reason for a deactivated user: same status as unknown', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      userService.deactivateUser(app.db, user.id);
      const deactivated = await call('GET', '/api/users/me', { auth: bearer(secret) });
      const unknown = await call('GET', '/api/users/me', { auth: bearer(`cst_${'b'.repeat(64)}`) });
      expect(deactivated.statusCode).toBe(401);
      expect(deactivated.body).toBe(unknown.body);
    });

    it('works again once deactivated_at is cleared in the database', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      userService.deactivateUser(app.db, user.id);
      expect((await call('GET', '/api/users/me', { auth: bearer(secret) })).statusCode).toBe(401);
      app.db.update(users).set({ deactivatedAt: null }).where(eq(users.id, user.id)).run();
      expect((await call('GET', '/api/users/me', { auth: bearer(secret) })).statusCode).toBe(200);
    });

    it('stops working at once when the token is revoked', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { token, secret } = makeToken(user.id);
      expect((await call('GET', '/api/users/me', { auth: bearer(secret) })).statusCode).toBe(200);
      apiTokenService.revokeToken(app.db, user.id, token.id);
      expect((await call('GET', '/api/users/me', { auth: bearer(secret) })).statusCode).toBe(401);
    });
  });

  describe('token and cookie together', () => {
    it('lets a valid token beat a cookie of another user', async () => {
      await start();
      const owner = await makeUser('owner@example.com');
      const other = await makeUser('other@example.com', 'admin');
      const { secret } = makeToken(owner.id);
      const res = await call('GET', '/api/users/me', {
        auth: bearer(secret),
        cookie: cookieFor(other.id),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().id).toBe(owner.id);
    });

    it('applies the token role, not the cookie role', async () => {
      await start();
      const member = await makeUser('member@example.com');
      const admin = await makeUser('admin@example.com', 'admin');
      const { secret } = makeToken(member.id);
      const res = await call('GET', '/api/settings/integrations', {
        auth: bearer(secret),
        cookie: cookieFor(admin.id),
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('FORBIDDEN');
    });

    it('applies the token route policy even with an admin session cookie', async () => {
      await start();
      const admin = await makeUser('admin@example.com', 'admin');
      const { secret } = makeToken(admin.id);
      const res = await call('GET', '/api/users/me/api-tokens', {
        auth: bearer(secret),
        cookie: cookieFor(admin.id),
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('SESSION_REQUIRED');
    });

    it('answers 401 for an invalid cst_ token even with a valid cookie', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const cookie = cookieFor(user.id);
      for (const auth of ['Bearer cst_', 'Bearer cst_xyz', `Bearer cst_${'c'.repeat(64)}`]) {
        const res = await call('GET', '/api/users/me', { auth, cookie });
        expect([auth, res.statusCode]).toEqual([auth, 401]);
      }
    });

    it('answers 401 for a malformed cst_ value with a valid cookie; it does not fall back', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const cookie = cookieFor(user.id);
      for (const auth of [
        'Bearer cst_ab cd',
        'Bearer cst_ab\tcd',
        'Bearer cst_ab, Bearer other',
        'Bearer  cst_ab cd  ',
      ]) {
        const res = await call('GET', '/api/users/me', { auth, cookie });
        expect([auth, res.statusCode]).toEqual([auth, 401]);
      }
    });

    it('answers 401 for a revoked token with a valid cookie', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { token, secret } = makeToken(user.id);
      apiTokenService.revokeToken(app.db, user.id, token.id);
      const res = await call('GET', '/api/users/me', {
        auth: bearer(secret),
        cookie: cookieFor(user.id),
      });
      expect(res.statusCode).toBe(401);
    });

    it('ignores a Basic header and uses the cookie', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const basic = `Basic ${Buffer.from('user:pass').toString('base64')}`;
      const res = await call('GET', '/api/users/me', { auth: basic, cookie: cookieFor(user.id) });
      expect(res.statusCode).toBe(200);
      expect(res.json().id).toBe(user.id);
    });

    it('ignores a Basic header that carries a token secret', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      const basic = `Basic ${Buffer.from(`x:${secret}`).toString('base64')}`;
      expect((await call('GET', '/api/users/me', { auth: basic })).statusCode).toBe(401);
    });

    it('ignores a foreign Bearer value and uses the cookie', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const cookie = cookieFor(user.id);
      for (const auth of [
        'Bearer eyJhbGciOiJIUzI1NiJ9.e30.abc',
        'Bearer abc',
        'Bearer',
        'Token cst_abc',
        'Bearer CST_abc',
      ]) {
        const res = await call('GET', '/api/users/me', { auth, cookie });
        expect([auth, res.statusCode]).toEqual([auth, 200]);
      }
    });

    it('answers 401 for a foreign Bearer value without a cookie', async () => {
      await start();
      const res = await call('GET', '/api/users/me', {
        auth: 'Bearer eyJhbGciOiJIUzI1NiJ9.e30.abc',
      });
      expect(res.statusCode).toBe(401);
    });

    it('does not read a token from the query string or a cookie', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      expect((await call('GET', `/api/users/me?token=${secret}`)).statusCode).toBe(401);
      expect(
        (await call('GET', '/api/users/me', { cookie: `cornerstone_session=${secret}` }))
          .statusCode,
      ).toBe(401);
    });
  });

  describe('public routes', () => {
    it('does not evaluate a valid token: /api/auth/me reports no user', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      const res = await call('GET', '/api/auth/me', { auth: bearer(secret) });
      expect(res.statusCode).toBe(200);
      expect(res.json().user).toBeNull();
    });

    it('answers 200 for an invalid token and counts no failure', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '3' });
      for (let i = 0; i < 6; i++) {
        const res = await call('GET', '/api/auth/me', { auth: 'Bearer cst_xyz' });
        expect(res.statusCode).toBe(200);
      }
      const first = await call('GET', '/api/users/me', { auth: 'Bearer cst_xyz' });
      expect(first.statusCode).toBe(401);
    });

    it('does not touch last_used_at', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { token, secret } = makeToken(user.id);
      await call('GET', '/api/health', { auth: bearer(secret) });
      await call('GET', '/api/auth/me', { auth: bearer(secret) });
      expect(tokenRow(token.id)!.lastUsedAt).toBeNull();
    });
  });

  describe('session-only routes with a valid admin token', () => {
    const REAL_FILENAME = 'cornerstone-backup-2026-01-01.tar.gz';

    // Payloads that look valid for the route, so the 403 cannot come from a handler.
    const VALID_PAYLOADS: Record<string, unknown> = {
      'POST /api/users/me/api-tokens': { name: 'via token', expiresInDays: 30 },
      'POST /api/users/me/password': {
        currentPassword: PASSWORD,
        newPassword: 'another-password-1',
      },
      'PATCH /api/users/me': { displayName: 'Changed' },
      'POST /api/users/me/dav/token': {},
      'POST /api/users': {
        email: 'created@example.com',
        displayName: 'Created',
        role: 'member',
        password: 'password123456',
      },
      'PATCH /api/users/:id': { displayName: 'Changed' },
    };
    const INVALID_PAYLOAD = { unknown: true, name: 5, expiresInDays: '', role: 'nope', email: 3 };

    async function snapshot() {
      const rows = app.db.select().from(users).all();
      const tokens = app.db
        .select({
          id: apiTokens.id,
          userId: apiTokens.userId,
          name: apiTokens.name,
          tokenHash: apiTokens.tokenHash,
          expiresAt: apiTokens.expiresAt,
        })
        .from(apiTokens)
        .all();
      const backups = existsSync(process.env.BACKUP_DIR!)
        ? readdirSync(process.env.BACKUP_DIR!)
        : [];
      return JSON.stringify({ rows, tokens, backups });
    }

    it('answers 403 SESSION_REQUIRED on every session-only route and changes nothing', async () => {
      await start();
      const admin = await makeUser('admin@example.com', 'admin');
      const victim = await makeUser('victim@example.com');
      const { secret } = makeToken(admin.id);
      const second = makeToken(admin.id);
      const concrete = (pattern: string) =>
        pattern
          .replace('/api/users/me/api-tokens/:id', `/api/users/me/api-tokens/${second.token.id}`)
          .replace('/api/users/:id', `/api/users/${victim.id}`)
          .replace(':filename', REAL_FILENAME);

      const before = await snapshot();
      const wrong: string[] = [];
      for (const entry of SESSION_ONLY_ROUTES) {
        const [method, pattern] = entry.split(' ') as [string, string];
        const hasBody = ['POST', 'PATCH', 'PUT'].includes(method);
        const attempts: CallOptions[] = hasBody
          ? [
              { auth: bearer(secret), payload: VALID_PAYLOADS[entry] ?? {} },
              { auth: bearer(secret), payload: INVALID_PAYLOAD },
            ]
          : [{ auth: bearer(secret) }];
        for (const attempt of attempts) {
          const res = await call(method, concrete(pattern), attempt);
          const code = res.statusCode === 403 ? res.json().error?.code : '';
          if (res.statusCode !== 403 || code !== 'SESSION_REQUIRED') {
            wrong.push(`${entry} -> ${res.statusCode} ${code}`);
          }
        }
      }
      expect(wrong).toEqual([]);
      expect(await snapshot()).toBe(before);
    });

    it('answers 403 SESSION_REQUIRED for a member token as well, before any role check', async () => {
      await start();
      const member = await makeUser('member@example.com');
      const { secret } = makeToken(member.id);
      const res = await call('POST', '/api/backups', { auth: bearer(secret) });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe('SESSION_REQUIRED');
    });

    it('lets the same admin do the same things with a session cookie', async () => {
      await start();
      const admin = await makeUser('admin@example.com', 'admin');
      const res = await call('POST', '/api/users/me/api-tokens', {
        cookie: cookieFor(admin.id),
        payload: VALID_PAYLOADS['POST /api/users/me/api-tokens'],
      });
      expect(res.statusCode).toBe(201);
    });

    it('does not let a token create another token', async () => {
      await start();
      const admin = await makeUser('admin@example.com', 'admin');
      const { secret } = makeToken(admin.id);
      await call('POST', '/api/users/me/api-tokens', {
        auth: bearer(secret),
        payload: { name: 'second', expiresInDays: null },
      });
      expect(apiTokenService.listTokens(app.db, admin.id)).toHaveLength(1);
    });

    it('does not let a token set a DAV token or change the password', async () => {
      await start();
      const admin = await makeUser('admin@example.com', 'admin');
      const { secret } = makeToken(admin.id);
      const hashBefore = app.db.select().from(users).where(eq(users.id, admin.id)).get()!;
      await call('POST', '/api/users/me/dav/token', { auth: bearer(secret), payload: {} });
      await call('POST', '/api/users/me/password', {
        auth: bearer(secret),
        payload: { currentPassword: PASSWORD, newPassword: 'another-password-1' },
      });
      const after = app.db.select().from(users).where(eq(users.id, admin.id)).get()!;
      expect(after.davToken).toBeNull();
      expect(after.passwordHash).toBe(hashBefore.passwordHash);
    });

    it('answers 403 SESSION_REQUIRED for HEAD on a session-only GET route', async () => {
      await start();
      const admin = await makeUser('admin@example.com', 'admin');
      const { secret } = makeToken(admin.id);
      const res = await call('HEAD', '/api/users/me/api-tokens', { auth: bearer(secret) });
      expect(res.statusCode).toBe(403);
    });
  });

  describe('allowed routes with a valid token', () => {
    it('does not answer 401 or 403 SESSION_REQUIRED on any listed allowed route', async () => {
      await start();
      const admin = await makeUser('admin@example.com', 'admin');
      const { secret } = makeToken(admin.id);
      const wrong: string[] = [];
      for (const entry of ALLOWED_ROUTES) {
        const [method, pattern] = entry.split(' ') as [string, string];
        const hasBody = ['POST', 'PATCH', 'PUT'].includes(method);
        const res = await call(method, pattern.replace(/:[A-Za-z0-9_]+/g, 'x'), {
          auth: bearer(secret),
          ...(hasBody ? { payload: {} } : {}),
        });
        const code = res.statusCode >= 400 ? res.json().error?.code : '';
        if (res.statusCode === 401 || code === 'SESSION_REQUIRED') {
          wrong.push(`${entry} -> ${res.statusCode} ${code}`);
        }
      }
      expect(wrong).toEqual([]);
    });
  });

  describe('percent-encoded paths', () => {
    const encode = (path: string) => path.replace(/^\/api\//, '/%61pi/');
    const concrete = (pattern: string) => pattern.replace(/:[A-Za-z0-9_]+/g, '1');

    it('answers 401 without a credential on every allowed and session-only route', async () => {
      await start();
      const wrong: string[] = [];
      for (const entry of [...ALLOWED_ROUTES, ...SESSION_ONLY_ROUTES]) {
        const [method, pattern] = entry.split(' ') as [string, string];
        const res = await call(method, encode(concrete(pattern)), {
          ...(['POST', 'PATCH', 'PUT'].includes(method) ? { payload: {} } : {}),
        });
        if (res.statusCode !== 401) wrong.push(`${entry} -> ${res.statusCode}`);
      }
      expect(wrong).toEqual([]);
    });

    it('answers 401 for an invalid token on the encoded spelling', async () => {
      await start();
      const res = await call('GET', '/%61pi/users/me', { auth: 'Bearer cst_xyz' });
      expect(res.statusCode).toBe(401);
    });

    it('applies the token policy on the encoded spelling: 200 on allowed, 403 on session-only', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      const allowed = await call('GET', '/%61pi/users/me', { auth: bearer(secret) });
      expect(allowed.statusCode).toBe(200);
      const sessionOnly = await call('GET', '/%61pi/users/me/api-tokens', { auth: bearer(secret) });
      expect(sessionOnly.statusCode).toBe(403);
      expect(sessionOnly.json().error.code).toBe('SESSION_REQUIRED');
      const segment = await call('GET', '/api/%75sers/me/api-tokens', { auth: bearer(secret) });
      expect(segment.statusCode).toBe(403);
    });

    it('counts failures of the encoded spelling on the same limiter', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '2' });
      await call('GET', '/%61pi/users/me', { auth: 'Bearer cst_a' });
      await call('GET', '/api/users/me', { auth: 'Bearer cst_b' });
      const third = await call('GET', '/%61pi/users/me', { auth: 'Bearer cst_c' });
      expect(third.statusCode).toBe(429);
    });
  });

  describe('last_used_at', () => {
    it('is set on first use', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { token, secret } = makeToken(user.id);
      expect(tokenRow(token.id)!.lastUsedAt).toBeNull();
      await call('GET', '/api/users/me', { auth: bearer(secret) });
      const written = tokenRow(token.id)!.lastUsedAt;
      expect(written).not.toBeNull();
      expect(Math.abs(Date.now() - Date.parse(written!))).toBeLessThan(60_000);
    });

    it('is not rewritten within 5 minutes', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { token, secret } = makeToken(user.id);
      const recent = new Date(Date.now() - 60_000).toISOString();
      app.db.update(apiTokens).set({ lastUsedAt: recent }).where(eq(apiTokens.id, token.id)).run();
      await call('GET', '/api/users/me', { auth: bearer(secret) });
      expect(tokenRow(token.id)!.lastUsedAt).toBe(recent);
    });

    it('is rewritten after 5 minutes', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { token, secret } = makeToken(user.id);
      const old = new Date(Date.now() - 6 * 60_000).toISOString();
      app.db.update(apiTokens).set({ lastUsedAt: old }).where(eq(apiTokens.id, token.id)).run();
      await call('GET', '/api/users/me', { auth: bearer(secret) });
      expect(tokenRow(token.id)!.lastUsedAt).not.toBe(old);
      expect(Date.parse(tokenRow(token.id)!.lastUsedAt!)).toBeGreaterThan(Date.parse(old));
    });

    it('is also written when the valid token gets 403 SESSION_REQUIRED', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { token, secret } = makeToken(user.id);
      const res = await call('GET', '/api/users/me/api-tokens', { auth: bearer(secret) });
      expect(res.statusCode).toBe(403);
      expect(tokenRow(token.id)!.lastUsedAt).not.toBeNull();
    });

    it('is not written for an invalid token of another row', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { token } = makeToken(user.id);
      await call('GET', '/api/users/me', { auth: `Bearer cst_${'d'.repeat(64)}` });
      expect(tokenRow(token.id)!.lastUsedAt).toBeNull();
    });

    it('is not written when the cookie is used', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { token } = makeToken(user.id);
      await call('GET', '/api/users/me', { cookie: cookieFor(user.id) });
      expect(tokenRow(token.id)!.lastUsedAt).toBeNull();
    });

    it('does not fail the request when the write fails, and logs only the token id', async () => {
      const lines: string[] = [];
      logStream = new Writable({
        write(chunk, _enc, cb) {
          lines.push(String(chunk));
          cb();
        },
      });
      await start({ LOG_LEVEL: 'trace' });
      const user = await makeUser('member@example.com');
      const { token, secret } = makeToken(user.id);
      app.db.$client.exec(
        `CREATE TRIGGER block_touch BEFORE UPDATE ON api_tokens
         BEGIN SELECT RAISE(ABORT, 'write blocked'); END;`,
      );
      const res = await call('GET', '/api/users/me', { auth: bearer(secret) });
      expect(res.statusCode).toBe(200);
      const log = lines.join('');
      expect(log).toContain('Failed to record API token use');
      expect(log).toContain(token.id);
      expect(log).not.toContain(secret);
      expect(log).not.toContain(sha256(secret));
    });
  });

  describe('DAV', () => {
    const dav = (headers: Record<string, string>) =>
      app.inject({ method: 'PROPFIND' as 'GET', url: '/dav/', headers });

    it('refuses an API token as a Bearer credential', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      const res = await dav({ authorization: bearer(secret) });
      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toContain('Basic');
    });

    it('refuses an API token as the Basic password', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      const basic = `Basic ${Buffer.from(`user:${secret}`).toString('base64')}`;
      expect((await dav({ authorization: basic })).statusCode).toBe(401);
    });

    it('refuses the DAV token of a deactivated user and accepts it again once cleared', async () => {
      await start();
      const user = await makeUser('member@example.com');
      const davToken = davTokenService.generateToken(app.db, user.id);
      const basic = `Basic ${Buffer.from(`user:${davToken}`).toString('base64')}`;
      const before = await dav({ authorization: basic });
      expect(before.statusCode).not.toBe(401);
      userService.deactivateUser(app.db, user.id);
      expect((await dav({ authorization: basic })).statusCode).toBe(401);
      app.db.update(users).set({ deactivatedAt: null }).where(eq(users.id, user.id)).run();
      expect((await dav({ authorization: basic })).statusCode).not.toBe(401);
    });
  });

  describe('rate limit on failed token attempts (AUTH_RATE_LIMIT_MAX=3)', () => {
    const fail = (n = 1, opts: CallOptions = {}) =>
      Promise.all(
        Array.from({ length: n }, (_v, i) =>
          call('GET', '/api/users/me', {
            auth: `Bearer cst_${String(i).padStart(64, '0')}`,
            ...opts,
          }),
        ),
      );

    async function failSequentially(n: number, opts: CallOptions = {}) {
      const codes: number[] = [];
      for (let i = 0; i < n; i++) {
        const res = await call('GET', '/api/users/me', {
          auth: `Bearer cst_${String(i).padStart(64, '0')}`,
          ...opts,
        });
        codes.push(res.statusCode);
      }
      return codes;
    }

    it('answers 401 three times, then 429 RATE_LIMIT_EXCEEDED with Retry-After', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '3' });
      expect(await failSequentially(3)).toEqual([401, 401, 401]);
      const res = await call('GET', '/api/users/me', { auth: `Bearer cst_${'e'.repeat(64)}` });
      expect(res.statusCode).toBe(429);
      expect(res.json().error.code).toBe('RATE_LIMIT_EXCEEDED');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(900);
    });

    it('keeps answering 429 for further failures in the window', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '3' });
      expect(await failSequentially(6)).toEqual([401, 401, 401, 429, 429, 429]);
    });

    it('still answers 200 to a valid token from the same address after the limit is hit', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '3' });
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      await failSequentially(5);
      const res = await call('GET', '/api/users/me', { auth: bearer(secret) });
      expect(res.statusCode).toBe(200);
    });

    it('counts a valid token request as nothing: 10 valid requests leave the limit intact', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '3' });
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      for (let i = 0; i < 10; i++) {
        expect((await call('GET', '/api/users/me', { auth: bearer(secret) })).statusCode).toBe(200);
      }
      expect(await failSequentially(4)).toEqual([401, 401, 401, 429]);
    });

    it('counts a valid token that gets 403 SESSION_REQUIRED as nothing', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '3' });
      const user = await makeUser('member@example.com');
      const { secret } = makeToken(user.id);
      for (let i = 0; i < 10; i++) {
        const res = await call('GET', '/api/users/me/api-tokens', { auth: bearer(secret) });
        expect(res.statusCode).toBe(403);
      }
      expect(await failSequentially(4)).toEqual([401, 401, 401, 429]);
    });

    it('does not count requests without a token, with a cookie, or with a foreign Authorization', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '3' });
      const user = await makeUser('member@example.com');
      for (let i = 0; i < 8; i++) {
        expect((await call('GET', '/api/users/me')).statusCode).toBe(401);
        expect(
          (await call('GET', '/api/users/me', { cookie: 'cornerstone_session=bad' })).statusCode,
        ).toBe(401);
        expect((await call('GET', '/api/users/me', { auth: 'Bearer abc' })).statusCode).toBe(401);
        expect((await call('GET', '/api/users/me', { auth: 'Basic eDp5' })).statusCode).toBe(401);
        expect(
          (await call('GET', '/api/users/me', { cookie: cookieFor(user.id) })).statusCode,
        ).toBe(200);
      }
      expect(await failSequentially(4)).toEqual([401, 401, 401, 429]);
    });

    it('counts a failure on a session-only route and on a not-found-looking route the same way', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '3' });
      await call('GET', '/api/users/me/api-tokens', { auth: 'Bearer cst_a' });
      await call('POST', '/api/users', { auth: 'Bearer cst_b', payload: {} });
      await call('GET', '/api/work-items', { auth: 'Bearer cst_c' });
      const fourth = await call('GET', '/api/users/me', { auth: 'Bearer cst_d' });
      expect(fourth.statusCode).toBe(429);
    });

    it('does not count an unknown /api path (404 has no route pattern)', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '3' });
      for (let i = 0; i < 6; i++) {
        const res = await call('GET', '/api/no-such-route', { auth: 'Bearer cst_a' });
        expect(res.statusCode).toBe(404);
      }
      expect(await failSequentially(4)).toEqual([401, 401, 401, 429]);
    });

    it('counts failures per address', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '3' });
      expect(await failSequentially(4, { remoteAddress: '10.0.0.1' })).toEqual([
        401, 401, 401, 429,
      ]);
      expect(await failSequentially(3, { remoteAddress: '10.0.0.2' })).toEqual([401, 401, 401]);
    });

    it('counts parallel failures exactly: three 401 and the rest 429', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '3' });
      const results = await fail(8);
      const codes = results.map((r) => r.statusCode).sort();
      expect(codes.filter((c) => c === 401)).toHaveLength(3);
      expect(codes.filter((c) => c === 429)).toHaveLength(5);
    });

    it('does not use up the login limit, and the login limit does not use up the token limit', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '3' });
      await makeUser('member@example.com');
      const login = () =>
        call('POST', '/api/auth/login', {
          payload: { email: 'member@example.com', password: 'wrong-password' },
        });

      expect(await failSequentially(4)).toEqual([401, 401, 401, 429]);
      expect([
        (await login()).statusCode,
        (await login()).statusCode,
        (await login()).statusCode,
        (await login()).statusCode,
      ]).toEqual([401, 401, 401, 429]);

      // Both limits are now spent. A fresh address shows the reverse direction.
      const other = '10.0.0.9';
      const loginOther = () =>
        call('POST', '/api/auth/login', {
          remoteAddress: other,
          payload: { email: 'member@example.com', password: 'wrong-password' },
        });
      for (let i = 0; i < 4; i++) await loginOther();
      expect(await failSequentially(4, { remoteAddress: other })).toEqual([401, 401, 401, 429]);
    });

    it('lets the retry-after header carry the configured window', async () => {
      await start({ AUTH_RATE_LIMIT_MAX: '1', AUTH_RATE_LIMIT_WINDOW: '30 seconds' });
      await failSequentially(1);
      const res = await call('GET', '/api/users/me', { auth: `Bearer cst_${'f'.repeat(64)}` });
      expect(res.statusCode).toBe(429);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(30);
    });
  });

  describe('logs and error bodies', () => {
    it('never contain the secret, its hash or the Authorization value', async () => {
      const lines: string[] = [];
      logStream = new Writable({
        write(chunk, _enc, cb) {
          lines.push(String(chunk));
          cb();
        },
      });
      await start({ LOG_LEVEL: 'trace', AUTH_RATE_LIMIT_MAX: '2' });
      const admin = await makeUser('admin@example.com', 'admin');
      const cookie = cookieFor(admin.id);

      const bodies: string[] = [];
      const secrets: string[] = [];

      // create (through a session) and valid use
      const created = await call('POST', '/api/users/me/api-tokens', {
        cookie,
        payload: { name: 'logged', expiresInDays: 30 },
      });
      bodies.push(created.body);
      const secret = created.json().secret as string;
      secrets.push(secret);
      bodies.push((await call('GET', '/api/users/me', { auth: bearer(secret) })).body);

      // session-only 403
      const forbidden = await call('GET', '/api/users/me/api-tokens', { auth: bearer(secret) });
      expect(forbidden.statusCode).toBe(403);
      bodies.push(forbidden.body);

      // invalid use, then 429
      const bad = `cst_${'9'.repeat(64)}`;
      secrets.push(bad);
      bodies.push((await call('GET', '/api/users/me', { auth: bearer(bad) })).body);
      bodies.push((await call('GET', '/api/users/me', { auth: bearer(bad) })).body);
      const limited = await call('GET', '/api/users/me', { auth: bearer(bad) });
      expect(limited.statusCode).toBe(429);
      bodies.push(limited.body);

      // revoke
      const id = created.json().token.id as string;
      bodies.push((await call('DELETE', `/api/users/me/api-tokens/${id}`, { cookie })).body);

      // 500 from a closed database (on a different address, so the limiter is not involved)
      const live = makeToken(admin.id);
      secrets.push(live.secret);
      app.db.$client.close();
      const crashed = await call('GET', '/api/users/me', {
        auth: bearer(live.secret),
        remoteAddress: '10.0.0.7',
      });
      expect(crashed.statusCode).toBe(500);
      bodies.push(crashed.body);

      const log = lines.join('');
      expect(log.length).toBeGreaterThan(0);
      expect(log).toContain('incoming request'); // request logging really captured
      for (const s of secrets) {
        expect(log).not.toContain(s);
        expect(log).not.toContain(sha256(s));
        for (const body of bodies.slice(created.statusCode === 201 ? 1 : 0)) {
          expect(body).not.toContain(sha256(s));
        }
      }
      expect(log.toLowerCase()).not.toContain('bearer');
      expect(log).not.toContain('cst_');
      for (const body of bodies.slice(1)) {
        expect(body).not.toContain(secret);
        expect(body.toLowerCase()).not.toContain('bearer');
      }
    });
  });
});
