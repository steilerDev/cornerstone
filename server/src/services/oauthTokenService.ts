import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNotNull, isNull, ne } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { OAuthScope } from '@cornerstone/shared';
import type * as schemaTypes from '../db/schema.js';
import { oauthClients, oauthGrants, oauthTokens, users } from '../db/schema.js';
import { OAuthProtocolError } from '../errors/OAuthError.js';
import { findClient, touchClientLastUsed } from './oauthClientService.js';
import { resourceMatches } from './oauthRedirectUri.js';
import {
  formatScopes,
  intersectScopes,
  parseScopeParam,
  parseStoredScopes,
} from './oauthScopes.js';

type DbType = BetterSQLite3Database<typeof schemaTypes>;

export const OAUTH_CODE_PREFIX = 'csac_';
export const OAUTH_ACCESS_TOKEN_PREFIX = 'csat_';
export const OAUTH_REFRESH_TOKEN_PREFIX = 'csrt_';

const CODE_PATTERN = /^csac_[0-9a-f]{64}$/;
const ACCESS_PATTERN = /^csat_[0-9a-f]{64}$/;
const REFRESH_PATTERN = /^csrt_[0-9a-f]{64}$/;
const VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

export const CODE_TTL_MS = 120_000;
export const ACCESS_TOKEN_TTL_SECONDS = 3600;
const LAST_USED_RESOLUTION_MS = 5 * 60 * 1000;

export interface OAuthTokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  /** Absent when the client did not register the refresh_token grant. */
  refresh_token?: string;
  scope: string;
}

export interface ValidatedOAuthToken {
  user: typeof users.$inferSelect;
  tokenId: string;
  grantId: string;
  clientId: string;
  scopes: OAuthScope[];
  grantLastUsedAt: string | null;
  clientLastUsedAt: string | null;
}

/** Minimal logger the token endpoints use to report a reused code or refresh token. */
export interface OAuthLogger {
  warn(obj: Record<string, unknown>, msg: string): void;
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

function newSecret(prefix: string): string {
  return prefix + randomBytes(32).toString('hex');
}

function fail(
  error: ConstructorParameters<typeof OAuthProtocolError>[0],
  countsAsFailure = false,
  description?: string,
): OAuthProtocolError {
  return new OAuthProtocolError(error, 400, description ?? defaultDescription(error), {
    countsAsFailure,
  });
}

function defaultDescription(error: string): string {
  switch (error) {
    case 'invalid_grant':
      return 'The grant is invalid, expired or revoked';
    case 'invalid_client':
      return 'Unknown client';
    case 'invalid_target':
      return 'The resource does not match this server';
    case 'invalid_scope':
      return 'The requested scope is invalid';
    default:
      return 'Invalid request';
  }
}

/**
 * A transaction body returns either a value or a protocol error. The error is thrown after the
 * commit, so writes made before it (deleting a grant after a reuse) are kept.
 */
type TxOutcome<T> = { ok: T } | { error: OAuthProtocolError };

function runOutcome<T>(
  db: DbType,
  body: (tx: Parameters<Parameters<DbType['transaction']>[0]>[0]) => TxOutcome<T>,
): T {
  const outcome = db.transaction((tx) => body(tx));
  if ('error' in outcome) throw outcome.error;
  return outcome.ok;
}

/** Inserts an authorization code for a grant (2 minutes, single use). Returns the secret. */
export function issueAuthorizationCode(
  tx: Pick<DbType, 'insert'>,
  grantId: string,
  scope: string,
  now: Date = new Date(),
): string {
  const code = newSecret(OAUTH_CODE_PREFIX);
  tx.insert(oauthTokens)
    .values({
      id: randomUUID(),
      grantId,
      kind: 'code',
      tokenHash: hashSecret(code),
      scope,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + CODE_TTL_MS).toISOString(),
      usedAt: null,
    })
    .run();
  return code;
}

function pkceMatches(verifier: string, challenge: string): boolean {
  if (!VERIFIER_PATTERN.test(verifier)) return false;
  const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

function insertAccessAndRefresh(
  tx: Pick<DbType, 'insert'>,
  grantId: string,
  accessScope: string,
  refreshScope: string,
  now: Date,
  withRefresh = true,
): { access: string; refresh?: string } {
  const access = newSecret(OAUTH_ACCESS_TOKEN_PREFIX);
  const createdAt = now.toISOString();
  tx.insert(oauthTokens)
    .values({
      id: randomUUID(),
      grantId,
      kind: 'access',
      tokenHash: hashSecret(access),
      scope: accessScope,
      createdAt,
      expiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString(),
      usedAt: null,
    })
    .run();
  if (!withRefresh) {
    return { access };
  }
  const refresh = newSecret(OAUTH_REFRESH_TOKEN_PREFIX);
  tx.insert(oauthTokens)
    .values({
      id: randomUUID(),
      grantId,
      kind: 'refresh',
      tokenHash: hashSecret(refresh),
      scope: refreshScope,
      createdAt,
      expiresAt: null,
      usedAt: null,
    })
    .run();
  return { access, refresh };
}

export function exchangeAuthorizationCode(
  db: DbType,
  p: {
    code: string;
    clientId: string;
    codeVerifier: string;
    redirectUri?: string;
    resource?: string;
    log?: OAuthLogger;
  },
  now: Date = new Date(),
): OAuthTokenResponse {
  const client = findClient(db, p.clientId);
  if (!client) {
    throw fail('invalid_client');
  }
  const withRefresh = client.grantTypes.includes('refresh_token');
  return runOutcome<OAuthTokenResponse>(db, (tx) => {
    if (!CODE_PATTERN.test(p.code)) {
      return { error: fail('invalid_grant', true) };
    }
    const row = tx
      .select({
        tokenId: oauthTokens.id,
        usedAt: oauthTokens.usedAt,
        expiresAt: oauthTokens.expiresAt,
        grantId: oauthGrants.id,
        grantClientId: oauthGrants.clientId,
        grantUserId: oauthGrants.userId,
        scope: oauthGrants.scope,
        resource: oauthGrants.resource,
        redirectUri: oauthGrants.redirectUri,
        redirectUriGiven: oauthGrants.redirectUriGiven,
        codeChallenge: oauthGrants.codeChallenge,
        deactivatedAt: users.deactivatedAt,
      })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthTokens.grantId, oauthGrants.id))
      .innerJoin(users, eq(oauthGrants.userId, users.id))
      .where(and(eq(oauthTokens.tokenHash, hashSecret(p.code)), eq(oauthTokens.kind, 'code')))
      .get();

    if (!row || row.expiresAt === null || row.expiresAt <= now.toISOString()) {
      return { error: fail('invalid_grant', true) };
    }
    if (row.usedAt !== null) {
      tx.delete(oauthGrants).where(eq(oauthGrants.id, row.grantId)).run();
      p.log?.warn(
        { grantId: row.grantId, clientId: row.grantClientId },
        'OAuth authorization code reused; grant deleted',
      );
      return { error: fail('invalid_grant', true) };
    }

    // All checks run before the code is consumed
    if (row.grantClientId !== p.clientId || row.deactivatedAt !== null) {
      return { error: fail('invalid_grant') };
    }
    if (!pkceMatches(p.codeVerifier, row.codeChallenge)) {
      return { error: fail('invalid_grant', true) };
    }
    if (row.redirectUriGiven && p.redirectUri === undefined) {
      return { error: fail('invalid_request') };
    }
    if (p.redirectUri !== undefined && p.redirectUri !== row.redirectUri) {
      return { error: fail('invalid_grant') };
    }
    if (p.resource !== undefined && !resourceMatches(p.resource, row.resource)) {
      return { error: fail('invalid_target') };
    }

    const consumed = tx
      .update(oauthTokens)
      .set({ usedAt: now.toISOString() })
      .where(and(eq(oauthTokens.id, row.tokenId), isNull(oauthTokens.usedAt)))
      .run();
    if (consumed.changes === 0) {
      tx.delete(oauthGrants).where(eq(oauthGrants.id, row.grantId)).run();
      p.log?.warn(
        { grantId: row.grantId, clientId: row.grantClientId },
        'OAuth authorization code reused; grant deleted',
      );
      return { error: fail('invalid_grant', true) };
    }

    const iso = now.toISOString();
    tx.update(oauthGrants)
      .set({ activatedAt: iso, lastUsedAt: iso })
      .where(eq(oauthGrants.id, row.grantId))
      .run();
    tx.delete(oauthGrants)
      .where(
        and(
          eq(oauthGrants.userId, row.grantUserId),
          eq(oauthGrants.clientId, row.grantClientId),
          ne(oauthGrants.id, row.grantId),
        ),
      )
      .run();
    const { access, refresh } = insertAccessAndRefresh(
      tx,
      row.grantId,
      row.scope,
      row.scope,
      now,
      withRefresh,
    );
    touchClientLastUsed(tx, row.grantClientId, now);

    return {
      ok: {
        access_token: access,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        ...(refresh !== undefined && { refresh_token: refresh }),
        scope: row.scope,
      },
    };
  });
}

export function refreshAccessToken(
  db: DbType,
  p: {
    refreshToken: string;
    clientId: string;
    scope?: string;
    resource?: string;
    log?: OAuthLogger;
  },
  now: Date = new Date(),
): OAuthTokenResponse {
  const client = findClient(db, p.clientId);
  if (!client) {
    throw fail('invalid_client');
  }
  if (!client.grantTypes.includes('refresh_token')) {
    throw fail('unauthorized_client', false, 'The client may not use this grant type');
  }
  return runOutcome<OAuthTokenResponse>(db, (tx) => {
    if (!REFRESH_PATTERN.test(p.refreshToken)) {
      return { error: fail('invalid_grant', true) };
    }
    const row = tx
      .select({
        tokenId: oauthTokens.id,
        usedAt: oauthTokens.usedAt,
        grantId: oauthGrants.id,
        grantClientId: oauthGrants.clientId,
        activatedAt: oauthGrants.activatedAt,
        scope: oauthGrants.scope,
        resource: oauthGrants.resource,
        deactivatedAt: users.deactivatedAt,
      })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthTokens.grantId, oauthGrants.id))
      .innerJoin(users, eq(oauthGrants.userId, users.id))
      .where(
        and(eq(oauthTokens.tokenHash, hashSecret(p.refreshToken)), eq(oauthTokens.kind, 'refresh')),
      )
      .get();
    if (!row) {
      return { error: fail('invalid_grant', true) };
    }
    if (row.usedAt !== null) {
      tx.delete(oauthGrants).where(eq(oauthGrants.id, row.grantId)).run();
      p.log?.warn(
        { grantId: row.grantId, clientId: row.grantClientId },
        'OAuth refresh token reused; grant deleted',
      );
      return { error: fail('invalid_grant', true) };
    }
    if (
      row.grantClientId !== p.clientId ||
      row.activatedAt === null ||
      row.deactivatedAt !== null
    ) {
      return { error: fail('invalid_grant') };
    }

    const grantScopes = parseStoredScopes(row.scope);
    let accessScopes = grantScopes;
    if (p.scope !== undefined) {
      const requested = parseScopeParam(p.scope);
      if (requested === 'invalid' || requested.some((s) => !grantScopes.includes(s))) {
        return { error: fail('invalid_scope') };
      }
      if (requested.length > 0) accessScopes = requested;
    }
    if (p.resource !== undefined && !resourceMatches(p.resource, row.resource)) {
      return { error: fail('invalid_target') };
    }

    const consumed = tx
      .update(oauthTokens)
      .set({ usedAt: now.toISOString() })
      .where(and(eq(oauthTokens.id, row.tokenId), isNull(oauthTokens.usedAt)))
      .run();
    if (consumed.changes === 0) {
      tx.delete(oauthGrants).where(eq(oauthGrants.id, row.grantId)).run();
      p.log?.warn(
        { grantId: row.grantId, clientId: row.grantClientId },
        'OAuth refresh token reused; grant deleted',
      );
      return { error: fail('invalid_grant', true) };
    }

    const accessScope = formatScopes(accessScopes);
    const { access, refresh } = insertAccessAndRefresh(
      tx,
      row.grantId,
      accessScope,
      row.scope,
      now,
    );
    tx.update(oauthGrants)
      .set({ lastUsedAt: now.toISOString() })
      .where(eq(oauthGrants.id, row.grantId))
      .run();
    touchClientLastUsed(tx, row.grantClientId, now);

    return {
      ok: {
        access_token: access,
        token_type: 'Bearer',
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: refresh,
        scope: accessScope,
      },
    };
  });
}

/**
 * RFC 7009 revocation. Unknown tokens succeed silently. A refresh token deletes its grant,
 * an access token only itself, a code nothing.
 */
export function revokeToken(db: DbType, p: { token: string; clientId: string }): void {
  const kind = CODE_PATTERN.test(p.token)
    ? 'code'
    : ACCESS_PATTERN.test(p.token)
      ? 'access'
      : REFRESH_PATTERN.test(p.token)
        ? 'refresh'
        : null;
  if (kind === null) return;

  const row = db
    .select({
      tokenId: oauthTokens.id,
      grantId: oauthGrants.id,
      grantClientId: oauthGrants.clientId,
    })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthTokens.grantId, oauthGrants.id))
    .where(and(eq(oauthTokens.tokenHash, hashSecret(p.token)), eq(oauthTokens.kind, kind)))
    .get();
  if (!row) return;
  if (row.grantClientId !== p.clientId) {
    throw new OAuthProtocolError('invalid_client', 400, 'Unknown client');
  }
  if (kind === 'refresh') {
    db.delete(oauthGrants).where(eq(oauthGrants.id, row.grantId)).run();
  } else if (kind === 'access') {
    db.delete(oauthTokens).where(eq(oauthTokens.id, row.tokenId)).run();
  }
}

/**
 * Resolves an access token to its user. Null for a malformed, unknown, expired or revoked
 * token, an inactive grant, or a deactivated user. The lookup is an indexed match on the
 * SHA-256 of the secret (ADR-041 §1).
 */
export function validateAccessToken(
  db: DbType,
  secret: string,
  now: Date = new Date(),
): ValidatedOAuthToken | null {
  if (!ACCESS_PATTERN.test(secret)) {
    return null;
  }
  const result = db
    .select({
      tokenId: oauthTokens.id,
      tokenScope: oauthTokens.scope,
      grantId: oauthGrants.id,
      grantScope: oauthGrants.scope,
      grantLastUsedAt: oauthGrants.lastUsedAt,
      clientId: oauthClients.id,
      clientLastUsedAt: oauthClients.lastUsedAt,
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
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthTokens.grantId, oauthGrants.id))
    .innerJoin(oauthClients, eq(oauthGrants.clientId, oauthClients.id))
    .innerJoin(users, eq(oauthGrants.userId, users.id))
    .where(
      and(
        eq(oauthTokens.tokenHash, hashSecret(secret)),
        eq(oauthTokens.kind, 'access'),
        gt(oauthTokens.expiresAt, now.toISOString()),
        isNotNull(oauthGrants.activatedAt),
        isNull(users.deactivatedAt),
      ),
    )
    .get();
  if (!result) {
    return null;
  }
  const {
    tokenId,
    tokenScope,
    grantId,
    grantScope,
    grantLastUsedAt,
    clientId,
    clientLastUsedAt,
    ...user
  } = result;
  return {
    user,
    tokenId,
    grantId,
    clientId,
    scopes: intersectScopes(parseStoredScopes(tokenScope), parseStoredScopes(grantScope)),
    grantLastUsedAt,
    clientLastUsedAt,
  };
}

function isStale(lastUsedAt: string | null, now: Date): boolean {
  return (
    lastUsedAt === null || now.getTime() - new Date(lastUsedAt).getTime() >= LAST_USED_RESOLUTION_MS
  );
}

/** Records a use. Writes only when never used or the last write is 5 minutes old or more. */
export function touchOAuthUse(
  db: DbType,
  v: Pick<ValidatedOAuthToken, 'grantId' | 'clientId' | 'grantLastUsedAt' | 'clientLastUsedAt'>,
  now: Date = new Date(),
): void {
  const iso = now.toISOString();
  if (isStale(v.grantLastUsedAt, now)) {
    db.update(oauthGrants).set({ lastUsedAt: iso }).where(eq(oauthGrants.id, v.grantId)).run();
  }
  if (isStale(v.clientLastUsedAt, now)) {
    db.update(oauthClients).set({ lastUsedAt: iso }).where(eq(oauthClients.id, v.clientId)).run();
  }
}
