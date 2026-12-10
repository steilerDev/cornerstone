import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { API_TOKEN_LIMIT } from '@cornerstone/shared';
import { buildApp } from '../app.js';
import { apiTokens, users } from '../db/schema.js';
import * as userService from './userService.js';
import * as apiTokenService from './apiTokenService.js';
import { ApiTokenLimitReachedError, NotFoundError } from '../errors/AppError.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe('apiTokenService', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    originalEnv = { ...process.env };
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-api-token-service-test-'));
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

  async function createUser(email = 'user@example.com') {
    return userService.createLocalUser(app.db, email, 'Test User', 'password123456', 'member');
  }

  const rowOf = (id: string) =>
    app.db.select().from(apiTokens).where(eq(apiTokens.id, id)).get() as
      typeof apiTokens.$inferSelect | undefined;

  describe('createToken', () => {
    it('returns a secret with the cst_ prefix and 64 lower-case hex characters', async () => {
      const user = await createUser();
      const { secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'CI',
        expiresInDays: 30,
      });
      expect(secret).toMatch(/^cst_[0-9a-f]{64}$/);
    });

    it('stores the SHA-256 of the whole secret and the last four characters, never the secret', async () => {
      const user = await createUser();
      const { token, secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'CI',
        expiresInDays: 90,
      });
      const row = rowOf(token.id)!;
      expect(row.tokenHash).toBe(sha256(secret));
      expect(row.tokenHint).toBe(secret.slice(-4));
      expect(token.hint).toBe(secret.slice(-4));
      expect(JSON.stringify(row)).not.toContain(secret);
    });

    it('never puts the secret or hash into the returned token', async () => {
      const user = await createUser();
      const { token, secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'CI',
        expiresInDays: 90,
      });
      expect(Object.keys(token).sort()).toEqual(
        ['createdAt', 'expiresAt', 'hint', 'id', 'isExpired', 'lastUsedAt', 'name'].sort(),
      );
      expect(JSON.stringify(token)).not.toContain(secret);
      expect(JSON.stringify(token)).not.toContain(sha256(secret));
    });

    it('gives two tokens different secrets', async () => {
      const user = await createUser();
      const a = apiTokenService.createToken(app.db, user.id, { name: 'A', expiresInDays: 30 });
      const b = apiTokenService.createToken(app.db, user.id, { name: 'B', expiresInDays: 30 });
      expect(a.secret).not.toBe(b.secret);
    });

    it.each([30, 90, 365] as const)(
      'sets the expiry %i days (24 h each) after creation',
      async (days) => {
        const user = await createUser();
        jest.useFakeTimers({ now: new Date('2026-03-01T10:00:00.000Z') });
        const { token } = apiTokenService.createToken(app.db, user.id, {
          name: 'T',
          expiresInDays: days,
        });
        expect(token.createdAt).toBe('2026-03-01T10:00:00.000Z');
        expect(token.expiresAt).toBe(
          new Date(Date.parse(token.createdAt) + days * DAY_MS).toISOString(),
        );
        expect(rowOf(token.id)!.expiresAt).toBe(token.expiresAt);
        expect(token.isExpired).toBe(false);
      },
    );

    it('stores no expiry for null', async () => {
      const user = await createUser();
      const { token } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      expect(token.expiresAt).toBeNull();
      expect(rowOf(token.id)!.expiresAt).toBeNull();
    });

    it('creates the token unused', async () => {
      const user = await createUser();
      const { token } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      expect(token.lastUsedAt).toBeNull();
    });

    it('refuses the 21st token with the limit in the error details', async () => {
      const user = await createUser();
      for (let i = 0; i < API_TOKEN_LIMIT; i++) {
        apiTokenService.createToken(app.db, user.id, { name: `T${i}`, expiresInDays: 30 });
      }
      let caught: unknown;
      try {
        apiTokenService.createToken(app.db, user.id, { name: 'one too many', expiresInDays: 30 });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ApiTokenLimitReachedError);
      expect((caught as ApiTokenLimitReachedError).statusCode).toBe(409);
      expect((caught as ApiTokenLimitReachedError).code).toBe('API_TOKEN_LIMIT_REACHED');
      expect((caught as ApiTokenLimitReachedError).details).toEqual({ limit: 20 });
      expect(apiTokenService.listTokens(app.db, user.id)).toHaveLength(20);
    });

    it('counts expired tokens against the limit', async () => {
      const user = await createUser();
      for (let i = 0; i < API_TOKEN_LIMIT; i++) {
        apiTokenService.createToken(app.db, user.id, { name: `T${i}`, expiresInDays: 30 });
      }
      app.db
        .update(apiTokens)
        .set({ expiresAt: new Date(Date.now() - DAY_MS).toISOString() })
        .where(eq(apiTokens.userId, user.id))
        .run();
      expect(() =>
        apiTokenService.createToken(app.db, user.id, { name: 'x', expiresInDays: 30 }),
      ).toThrow(ApiTokenLimitReachedError);
    });

    it('allows a new token after one is revoked', async () => {
      const user = await createUser();
      const first = apiTokenService.createToken(app.db, user.id, { name: 'T', expiresInDays: 30 });
      for (let i = 1; i < API_TOKEN_LIMIT; i++) {
        apiTokenService.createToken(app.db, user.id, { name: `T${i}`, expiresInDays: 30 });
      }
      apiTokenService.revokeToken(app.db, user.id, first.token.id);
      expect(() =>
        apiTokenService.createToken(app.db, user.id, { name: 'again', expiresInDays: 30 }),
      ).not.toThrow();
    });

    it('counts the limit per user', async () => {
      const a = await createUser('a@example.com');
      const b = await createUser('b@example.com');
      for (let i = 0; i < API_TOKEN_LIMIT; i++) {
        apiTokenService.createToken(app.db, a.id, { name: `T${i}`, expiresInDays: 30 });
      }
      expect(() =>
        apiTokenService.createToken(app.db, b.id, { name: 'mine', expiresInDays: 30 }),
      ).not.toThrow();
    });

    it('does not insert a row when the limit refuses (transaction)', async () => {
      const user = await createUser();
      for (let i = 0; i < API_TOKEN_LIMIT; i++) {
        apiTokenService.createToken(app.db, user.id, { name: `T${i}`, expiresInDays: 30 });
      }
      try {
        apiTokenService.createToken(app.db, user.id, { name: 'x', expiresInDays: 30 });
      } catch {
        // expected
      }
      expect(app.db.select().from(apiTokens).all()).toHaveLength(20);
    });
  });

  describe('listTokens', () => {
    it('lists only the user own tokens', async () => {
      const a = await createUser('a@example.com');
      const b = await createUser('b@example.com');
      apiTokenService.createToken(app.db, a.id, { name: 'A', expiresInDays: 30 });
      apiTokenService.createToken(app.db, b.id, { name: 'B', expiresInDays: 30 });
      expect(apiTokenService.listTokens(app.db, a.id).map((t) => t.name)).toEqual(['A']);
      expect(apiTokenService.listTokens(app.db, b.id).map((t) => t.name)).toEqual(['B']);
    });

    it('returns an empty list for a user without tokens', async () => {
      const user = await createUser();
      expect(apiTokenService.listTokens(app.db, user.id)).toEqual([]);
    });

    it('lists newest first, and by insertion order when created_at is equal', async () => {
      const user = await createUser();
      jest.useFakeTimers({ now: new Date('2026-03-01T10:00:00.000Z') });
      apiTokenService.createToken(app.db, user.id, { name: 'first', expiresInDays: 30 });
      apiTokenService.createToken(app.db, user.id, { name: 'second', expiresInDays: 30 });
      jest.setSystemTime(new Date('2026-03-01T10:00:01.000Z'));
      apiTokenService.createToken(app.db, user.id, { name: 'third', expiresInDays: 30 });
      apiTokenService.createToken(app.db, user.id, { name: 'fourth', expiresInDays: 30 });
      expect(apiTokenService.listTokens(app.db, user.id).map((t) => t.name)).toEqual([
        'fourth',
        'third',
        'second',
        'first',
      ]);
    });

    it('includes expired tokens and flags them', async () => {
      const user = await createUser();
      const { token } = apiTokenService.createToken(app.db, user.id, {
        name: 'old',
        expiresInDays: 30,
      });
      apiTokenService.createToken(app.db, user.id, { name: 'forever', expiresInDays: null });
      app.db
        .update(apiTokens)
        .set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
        .where(eq(apiTokens.id, token.id))
        .run();
      const list = apiTokenService.listTokens(app.db, user.id);
      expect(list.find((t) => t.name === 'old')!.isExpired).toBe(true);
      expect(list.find((t) => t.name === 'forever')!.isExpired).toBe(false);
    });

    it('exposes neither hash nor secret on any row', async () => {
      const user = await createUser();
      const { secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      const json = JSON.stringify(apiTokenService.listTokens(app.db, user.id));
      expect(json).not.toContain(secret);
      expect(json).not.toContain(sha256(secret));
      expect(json).not.toContain('tokenHash');
      expect(json).not.toContain('token_hash');
    });
  });

  describe('revokeToken', () => {
    it('deletes the token', async () => {
      const user = await createUser();
      const { token } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: 30,
      });
      apiTokenService.revokeToken(app.db, user.id, token.id);
      expect(rowOf(token.id)).toBeUndefined();
    });

    it('throws NotFoundError for an unknown id', async () => {
      const user = await createUser();
      expect(() => apiTokenService.revokeToken(app.db, user.id, 'nope')).toThrow(NotFoundError);
    });

    it('throws NotFoundError for another user token and leaves it in place', async () => {
      const a = await createUser('a@example.com');
      const b = await createUser('b@example.com');
      const { token } = apiTokenService.createToken(app.db, a.id, { name: 'T', expiresInDays: 30 });
      expect(() => apiTokenService.revokeToken(app.db, b.id, token.id)).toThrow(NotFoundError);
      expect(rowOf(token.id)).toBeDefined();
    });
  });

  describe('validateToken', () => {
    it('returns the full user row, the token id and last use for a valid secret', async () => {
      const user = await createUser();
      const { token, secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: 30,
      });
      const result = apiTokenService.validateToken(app.db, secret);
      expect(result).not.toBeNull();
      expect(result!.tokenId).toBe(token.id);
      expect(result!.lastUsedAt).toBeNull();
      const dbUser = app.db.select().from(users).where(eq(users.id, user.id)).get();
      expect(result!.user).toEqual(dbUser);
      expect(result!.user).not.toHaveProperty('tokenId');
    });

    it('accepts a token without expiry', async () => {
      const user = await createUser();
      const { secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      expect(apiTokenService.validateToken(app.db, secret)).not.toBeNull();
    });

    it('returns the stored last use', async () => {
      const user = await createUser();
      const { token, secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      app.db
        .update(apiTokens)
        .set({ lastUsedAt: '2026-01-01T00:00:00.000Z' })
        .where(eq(apiTokens.id, token.id))
        .run();
      expect(apiTokenService.validateToken(app.db, secret)!.lastUsedAt).toBe(
        '2026-01-01T00:00:00.000Z',
      );
    });

    it.each([
      ['an empty string', ''],
      ['the bare prefix', 'cst_'],
      ['a short value', 'cst_xyz'],
      ['no prefix', 'a'.repeat(64)],
      ['upper-case hex', `cst_${'A'.repeat(64)}`],
      ['non-hex characters', `cst_${'g'.repeat(64)}`],
      ['63 characters', `cst_${'a'.repeat(63)}`],
      ['65 characters', `cst_${'a'.repeat(65)}`],
      ['unknown well-formed secret', `cst_${'a'.repeat(64)}`],
    ])('returns null for %s', (_label, secret) => {
      expect(apiTokenService.validateToken(app.db, secret)).toBeNull();
    });

    it('returns null for upper-cased real secret', async () => {
      const user = await createUser();
      const { secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      expect(
        apiTokenService.validateToken(app.db, `cst_${secret.slice(4).toUpperCase()}`),
      ).toBeNull();
    });

    it('returns null for a secret with trailing characters', async () => {
      const user = await createUser();
      const { secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      expect(apiTokenService.validateToken(app.db, `${secret}\n`)).toBeNull();
      expect(apiTokenService.validateToken(app.db, ` ${secret}`)).toBeNull();
    });

    it('returns null for the stored hash used as the secret', async () => {
      const user = await createUser();
      const { token } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      const hash = rowOf(token.id)!.tokenHash;
      expect(apiTokenService.validateToken(app.db, hash)).toBeNull();
      expect(apiTokenService.validateToken(app.db, `cst_${hash}`)).toBeNull();
    });

    it('returns null for a revoked token', async () => {
      const user = await createUser();
      const { token, secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      apiTokenService.revokeToken(app.db, user.id, token.id);
      expect(apiTokenService.validateToken(app.db, secret)).toBeNull();
    });

    it('returns null for an expired token, also one that expired a second ago', async () => {
      const user = await createUser();
      const { token, secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: 30,
      });
      app.db
        .update(apiTokens)
        .set({ expiresAt: new Date(Date.now() - 1000).toISOString() })
        .where(eq(apiTokens.id, token.id))
        .run();
      expect(apiTokenService.validateToken(app.db, secret)).toBeNull();
    });

    it('returns null at the exact expiry instant and accepts the instant before', async () => {
      const user = await createUser();
      jest.useFakeTimers({ now: new Date('2026-03-01T10:00:00.000Z') });
      const { token, secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: 30,
      });
      jest.setSystemTime(Date.parse(token.expiresAt!) - 1);
      expect(apiTokenService.validateToken(app.db, secret)).not.toBeNull();
      jest.setSystemTime(Date.parse(token.expiresAt!));
      expect(apiTokenService.validateToken(app.db, secret)).toBeNull();
    });

    it('returns null for a deactivated user and works again once the column is cleared', async () => {
      const user = await createUser();
      const { secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      userService.deactivateUser(app.db, user.id);
      expect(apiTokenService.validateToken(app.db, secret)).toBeNull();
      app.db.update(users).set({ deactivatedAt: null }).where(eq(users.id, user.id)).run();
      expect(apiTokenService.validateToken(app.db, secret)).not.toBeNull();
    });

    it('returns null after the user is deleted (cascade)', async () => {
      const user = await createUser();
      const { secret } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      app.db.delete(users).where(eq(users.id, user.id)).run();
      expect(apiTokenService.validateToken(app.db, secret)).toBeNull();
    });

    it('resolves the owner when several users hold tokens', async () => {
      const a = await createUser('a@example.com');
      const b = await createUser('b@example.com');
      apiTokenService.createToken(app.db, a.id, { name: 'A', expiresInDays: null });
      const second = apiTokenService.createToken(app.db, b.id, { name: 'B', expiresInDays: null });
      expect(apiTokenService.validateToken(app.db, second.secret)!.user.id).toBe(b.id);
    });
  });

  describe('touchLastUsed', () => {
    async function tokenWithLastUsed(lastUsedAt: string | null) {
      const user = await createUser();
      const { token } = apiTokenService.createToken(app.db, user.id, {
        name: 'T',
        expiresInDays: null,
      });
      app.db.update(apiTokens).set({ lastUsedAt }).where(eq(apiTokens.id, token.id)).run();
      return token.id;
    }

    it('writes the time when the token was never used', async () => {
      const id = await tokenWithLastUsed(null);
      jest.useFakeTimers({ now: new Date('2026-03-01T10:00:00.000Z') });
      apiTokenService.touchLastUsed(app.db, id, null);
      expect(rowOf(id)!.lastUsedAt).toBe('2026-03-01T10:00:00.000Z');
    });

    it('does not write when the last use is under 5 minutes old', async () => {
      const last = '2026-03-01T09:55:01.000Z';
      const id = await tokenWithLastUsed(last);
      jest.useFakeTimers({ now: new Date('2026-03-01T10:00:00.000Z') });
      apiTokenService.touchLastUsed(app.db, id, last);
      expect(rowOf(id)!.lastUsedAt).toBe(last);
    });

    it('writes when the last use is exactly 5 minutes old', async () => {
      const last = '2026-03-01T09:55:00.000Z';
      const id = await tokenWithLastUsed(last);
      jest.useFakeTimers({ now: new Date('2026-03-01T10:00:00.000Z') });
      apiTokenService.touchLastUsed(app.db, id, last);
      expect(rowOf(id)!.lastUsedAt).toBe('2026-03-01T10:00:00.000Z');
    });

    it('writes when the last use is older than 5 minutes', async () => {
      const last = '2026-03-01T08:00:00.000Z';
      const id = await tokenWithLastUsed(last);
      jest.useFakeTimers({ now: new Date('2026-03-01T10:00:00.000Z') });
      apiTokenService.touchLastUsed(app.db, id, last);
      expect(rowOf(id)!.lastUsedAt).toBe('2026-03-01T10:00:00.000Z');
    });
  });
});
