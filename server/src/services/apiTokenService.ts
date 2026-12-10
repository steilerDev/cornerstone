import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { ApiToken, ApiTokenExpiryDays, CreateApiTokenResponse } from '@cornerstone/shared';
import { API_TOKEN_LIMIT } from '@cornerstone/shared';
import type * as schemaTypes from '../db/schema.js';
import { apiTokens, users } from '../db/schema.js';
import { ApiTokenLimitReachedError, NotFoundError } from '../errors/AppError.js';

type DbType = BetterSQLite3Database<typeof schemaTypes>;

export const API_TOKEN_PREFIX = 'cst_';
const API_TOKEN_PATTERN = /^cst_[0-9a-f]{64}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000;

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

type TokenRow = {
  id: string;
  name: string;
  tokenHint: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
};

function toApiToken(row: TokenRow, now: string): ApiToken {
  return {
    id: row.id,
    name: row.name,
    hint: row.tokenHint,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    isExpired: row.expiresAt !== null && row.expiresAt <= now,
  };
}

/** Lists the user's tokens, newest first, expired ones included. */
export function listTokens(db: DbType, userId: string): ApiToken[] {
  const now = new Date().toISOString();
  const rows = db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      tokenHint: apiTokens.tokenHint,
      createdAt: apiTokens.createdAt,
      expiresAt: apiTokens.expiresAt,
      lastUsedAt: apiTokens.lastUsedAt,
    })
    .from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(desc(apiTokens.createdAt), sql`${apiTokens}.rowid DESC`)
    .all();
  return rows.map((row) => toApiToken(row, now));
}

/** Creates a token. The secret is returned once; only its hash is stored. */
export function createToken(
  db: DbType,
  userId: string,
  input: { name: string; expiresInDays: ApiTokenExpiryDays | null },
): CreateApiTokenResponse {
  const secret = API_TOKEN_PREFIX + randomBytes(32).toString('hex');
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const expiresAt =
    input.expiresInDays === null
      ? null
      : new Date(nowDate.getTime() + input.expiresInDays * DAY_MS).toISOString();
  const row: TokenRow = {
    id: randomUUID(),
    name: input.name,
    tokenHint: secret.slice(-4),
    createdAt: now,
    expiresAt,
    lastUsedAt: null,
  };

  db.transaction((tx) => {
    const count = tx
      .select({ count: sql<number>`count(*)` })
      .from(apiTokens)
      .where(eq(apiTokens.userId, userId))
      .get();
    if ((count?.count ?? 0) >= API_TOKEN_LIMIT) {
      throw new ApiTokenLimitReachedError(API_TOKEN_LIMIT);
    }
    tx.insert(apiTokens)
      .values({
        id: row.id,
        userId,
        name: row.name,
        tokenHash: hashSecret(secret),
        tokenHint: row.tokenHint,
        createdAt: now,
        expiresAt,
        lastUsedAt: null,
      })
      .run();
  });

  return { token: toApiToken(row, now), secret };
}

/** Deletes one of the user's tokens. Unknown or foreign ids are NotFound. */
export function revokeToken(db: DbType, userId: string, id: string): void {
  const result = db
    .delete(apiTokens)
    .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId)))
    .run();
  if (result.changes === 0) {
    throw new NotFoundError('API token not found');
  }
}

/**
 * Resolves a secret to its user. Returns null for a malformed, unknown, revoked or expired
 * token, or a deactivated user. No timingSafeEqual: the lookup is an indexed match on the
 * SHA-256 of the secret (ADR-041 §1).
 */
export function validateToken(
  db: DbType,
  secret: string,
): { user: typeof users.$inferSelect; tokenId: string; lastUsedAt: string | null } | null {
  if (!API_TOKEN_PATTERN.test(secret)) {
    return null;
  }
  const now = new Date().toISOString();
  const result = db
    .select({
      tokenId: apiTokens.id,
      lastUsedAt: apiTokens.lastUsedAt,
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      authProvider: users.authProvider,
      passwordHash: users.passwordHash,
      oidcSubject: users.oidcSubject,
      davToken: users.davToken,
      deactivatedAt: users.deactivatedAt,
      failedLoginAttempts: users.failedLoginAttempts,
      lockedUntil: users.lockedUntil,
      createdAt: users.createdAt,
      updatedAt: users.updatedAt,
    })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(
      and(
        eq(apiTokens.tokenHash, hashSecret(secret)),
        or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, now)),
        isNull(users.deactivatedAt),
      ),
    )
    .get();

  if (!result) {
    return null;
  }
  const { tokenId, lastUsedAt, ...user } = result;
  return { user, tokenId, lastUsedAt };
}

/** Records a use. Writes only when never used or the last write is 5 minutes old or more. */
export function touchLastUsed(db: DbType, tokenId: string, lastUsedAt: string | null): void {
  const nowMs = Date.now();
  if (lastUsedAt !== null && nowMs - new Date(lastUsedAt).getTime() < LAST_USED_RESOLUTION_MS) {
    return;
  }
  db.update(apiTokens)
    .set({ lastUsedAt: new Date(nowMs).toISOString() })
    .where(eq(apiTokens.id, tokenId))
    .run();
}
