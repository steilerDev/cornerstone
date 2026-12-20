import { randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { OAUTH_GRANT_LIMIT } from '@cornerstone/shared';
import type {
  OAuthAuthorizationRequestView,
  OAuthDecisionRequest,
  OAuthDecisionResponse,
  OAuthGrant,
  OAuthScope,
} from '@cornerstone/shared';
import type * as schemaTypes from '../db/schema.js';
import {
  oauthAuthorizationRequests,
  oauthClients,
  oauthGrants,
  oauthTokens,
} from '../db/schema.js';
import {
  NotFoundError,
  OAuthGrantLimitReachedError,
  OAuthRequestNotFoundError,
} from '../errors/AppError.js';
import { touchClientLastUsed } from './oauthClientService.js';
import { buildClientRedirect, classifyRedirectUri, redirectDisplay } from './oauthRedirectUri.js';
import {
  formatScopes,
  intersectScopes,
  normalizeScopes,
  parseStoredScopes,
} from './oauthScopes.js';
import { issueAuthorizationCode } from './oauthTokenService.js';

type DbType = BetterSQLite3Database<typeof schemaTypes>;

const REQUEST_TTL_MS = 15 * 60 * 1000;
const INACTIVE_GRANT_TTL_MS = 15 * 60 * 1000;
const PENDING_CLIENT_TTL_MS = 24 * 60 * 60 * 1000;
const USED_REFRESH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const STALE_CLIENT_MS = 90 * 24 * 60 * 60 * 1000;

export interface CreateAuthorizationRequestInput {
  clientId: string;
  redirectUri: string;
  redirectUriGiven: boolean;
  scopes: OAuthScope[];
  state: string | null;
  codeChallenge: string;
  resource: string;
}

/** Stores a pending authorization request and returns its id (`csq_` + 64 hex). */
export function createAuthorizationRequest(
  db: DbType,
  input: CreateAuthorizationRequestInput,
  now: Date = new Date(),
): string {
  const id = `csq_${randomBytes(32).toString('hex')}`;
  db.insert(oauthAuthorizationRequests)
    .values({
      id,
      clientId: input.clientId,
      userId: null,
      redirectUri: input.redirectUri,
      redirectUriGiven: input.redirectUriGiven,
      scope: formatScopes(normalizeScopes(['project', ...input.scopes])),
      state: input.state,
      codeChallenge: input.codeChallenge,
      resource: input.resource,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + REQUEST_TTL_MS).toISOString(),
    })
    .run();
  return id;
}

type RequestTx = Pick<DbType, 'select' | 'update'>;

/** Binds the request to the first user who opens it, then loads it for that user. */
function bindAndLoad(tx: RequestTx, id: string, userId: string, now: Date) {
  const iso = now.toISOString();
  const bound = tx
    .update(oauthAuthorizationRequests)
    .set({ userId })
    .where(
      and(
        eq(oauthAuthorizationRequests.id, id),
        isNull(oauthAuthorizationRequests.userId),
        gt(oauthAuthorizationRequests.expiresAt, iso),
      ),
    )
    .returning({ clientId: oauthAuthorizationRequests.clientId })
    .get();
  if (bound) touchClientLastUsed(tx, bound.clientId, now);
  const row = tx
    .select({
      id: oauthAuthorizationRequests.id,
      clientId: oauthAuthorizationRequests.clientId,
      redirectUri: oauthAuthorizationRequests.redirectUri,
      redirectUriGiven: oauthAuthorizationRequests.redirectUriGiven,
      scope: oauthAuthorizationRequests.scope,
      state: oauthAuthorizationRequests.state,
      codeChallenge: oauthAuthorizationRequests.codeChallenge,
      resource: oauthAuthorizationRequests.resource,
      expiresAt: oauthAuthorizationRequests.expiresAt,
      clientName: oauthClients.clientName,
      clientCreatedAt: oauthClients.createdAt,
      applicationType: oauthClients.applicationType,
    })
    .from(oauthAuthorizationRequests)
    .innerJoin(oauthClients, eq(oauthAuthorizationRequests.clientId, oauthClients.id))
    .where(
      and(
        eq(oauthAuthorizationRequests.id, id),
        eq(oauthAuthorizationRequests.userId, userId),
        gt(oauthAuthorizationRequests.expiresAt, iso),
      ),
    )
    .get();
  if (!row) throw new OAuthRequestNotFoundError();
  return row;
}

function grantableFor(requested: readonly OAuthScope[], role: string): OAuthScope[] {
  return requested.includes('admin') && role === 'admin' ? ['project', 'admin'] : ['project'];
}

export function viewAuthorizationRequest(
  db: DbType,
  id: string,
  user: { id: string; role: string },
  now: Date = new Date(),
): OAuthAuthorizationRequestView {
  // A stored URI that fails the registration rules is not trusted: the request is deleted.
  // The delete is committed by returning null; the error is thrown after the commit.
  const row = db.transaction((tx) => {
    const loaded = bindAndLoad(tx, id, user.id, now);
    if (classifyRedirectUri(loaded.redirectUri) === null) {
      tx.delete(oauthAuthorizationRequests).where(eq(oauthAuthorizationRequests.id, id)).run();
      return null;
    }
    return loaded;
  });
  if (!row) throw new OAuthRequestNotFoundError();
  const requestedScopes = parseStoredScopes(row.scope);
  const redirect = redirectDisplay(row.redirectUri);
  return {
    id: row.id,
    client: {
      id: row.clientId,
      name: row.clientName,
      registeredAt: row.clientCreatedAt,
      applicationType: row.applicationType === 'web' ? 'web' : 'native',
    },
    redirect: { kind: redirect.kind, display: redirect.display },
    requestedScopes,
    grantableScopes: grantableFor(requestedScopes, user.role),
    expiresAt: row.expiresAt,
  };
}

export function decideAuthorizationRequest(
  db: DbType,
  id: string,
  user: { id: string; role: string },
  body: OAuthDecisionRequest,
  issuer: string,
  now: Date = new Date(),
): OAuthDecisionResponse & { grantId?: string; clientId: string } {
  // Same outcome-then-throw pattern as the token service: an untrusted stored redirect URI
  // deletes the request, the commit keeps that, and the error is thrown afterwards.
  const result = db.transaction((tx) => {
    const row = bindAndLoad(tx, id, user.id, now);
    if (classifyRedirectUri(row.redirectUri) === null) {
      tx.delete(oauthAuthorizationRequests).where(eq(oauthAuthorizationRequests.id, id)).run();
      return null;
    }

    if (body.decision === 'deny') {
      tx.delete(oauthAuthorizationRequests).where(eq(oauthAuthorizationRequests.id, id)).run();
      return {
        clientId: row.clientId,
        redirectUrl: buildClientRedirect(row.redirectUri, {
          error: 'access_denied',
          state: row.state ?? undefined,
          iss: issuer,
        }),
      };
    }

    const grantable = grantableFor(parseStoredScopes(row.scope), user.role);
    const granted = intersectScopes(normalizeScopes(body.scopes ?? ['project']), grantable);

    const count = tx
      .select({ count: sql<number>`count(*)` })
      .from(oauthGrants)
      .where(eq(oauthGrants.userId, user.id))
      .get();
    if ((count?.count ?? 0) >= OAUTH_GRANT_LIMIT) {
      throw new OAuthGrantLimitReachedError(OAUTH_GRANT_LIMIT);
    }

    const grantId = randomUUID();
    const scope = formatScopes(granted);
    tx.insert(oauthGrants)
      .values({
        id: grantId,
        userId: user.id,
        clientId: row.clientId,
        scope,
        resource: row.resource,
        redirectUri: row.redirectUri,
        redirectUriGiven: row.redirectUriGiven,
        codeChallenge: row.codeChallenge,
        createdAt: now.toISOString(),
        activatedAt: null,
        lastUsedAt: null,
      })
      .run();
    const code = issueAuthorizationCode(tx, grantId, scope, now);
    tx.delete(oauthAuthorizationRequests).where(eq(oauthAuthorizationRequests.id, id)).run();

    return {
      grantId,
      clientId: row.clientId,
      redirectUrl: buildClientRedirect(row.redirectUri, {
        code,
        state: row.state ?? undefined,
        iss: issuer,
      }),
    };
  });
  if (!result) throw new OAuthRequestNotFoundError();
  return result;
}

/** The user's active grants (connected apps), newest first. */
export function listGrants(db: DbType, userId: string): OAuthGrant[] {
  const rows = db
    .select({
      id: oauthGrants.id,
      clientId: oauthGrants.clientId,
      clientName: oauthClients.clientName,
      redirectUri: oauthGrants.redirectUri,
      scope: oauthGrants.scope,
      createdAt: oauthGrants.createdAt,
      lastUsedAt: oauthGrants.lastUsedAt,
    })
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthGrants.clientId, oauthClients.id))
    .where(and(eq(oauthGrants.userId, userId), sql`${oauthGrants.activatedAt} IS NOT NULL`))
    .orderBy(desc(oauthGrants.createdAt), sql`${oauthGrants}.rowid DESC`)
    .all();
  return rows.map((row) => ({
    id: row.id,
    clientId: row.clientId,
    clientName: row.clientName,
    redirectDisplay: redirectDisplay(row.redirectUri).display,
    scopes: parseStoredScopes(row.scope),
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
  }));
}

/** Deletes one of the user's grants; its tokens go by cascade. */
export function revokeGrant(db: DbType, userId: string, grantId: string): void {
  const result = db
    .delete(oauthGrants)
    .where(and(eq(oauthGrants.id, grantId), eq(oauthGrants.userId, userId)))
    .run();
  if (result.changes === 0) {
    throw new NotFoundError('Connected app not found');
  }
}

/** Removes `admin` from every grant and token of a user (called when the user is demoted). */
export function stripAdminScope(db: Pick<DbType, 'update' | 'select'>, userId: string): void {
  db.update(oauthGrants)
    .set({ scope: 'project' })
    .where(and(eq(oauthGrants.userId, userId), ne(oauthGrants.scope, 'project')))
    .run();
  db.update(oauthTokens)
    .set({ scope: 'project' })
    .where(
      and(
        inArray(
          oauthTokens.grantId,
          db.select({ id: oauthGrants.id }).from(oauthGrants).where(eq(oauthGrants.userId, userId)),
        ),
        ne(oauthTokens.scope, 'project'),
      ),
    )
    .run();
}

export interface OAuthCleanupCounts {
  requests: number;
  codesAndAccess: number;
  usedRefresh: number;
  inactiveGrants: number;
  deadGrants: number;
  pendingClients: number;
  staleClients: number;
}

export function cleanupExpired(db: DbType, now: Date = new Date()): OAuthCleanupCounts {
  const iso = now.toISOString();
  const ago = (ms: number): string => new Date(now.getTime() - ms).toISOString();

  const requests = db
    .delete(oauthAuthorizationRequests)
    .where(lt(oauthAuthorizationRequests.expiresAt, iso))
    .run().changes;
  const codesAndAccess = db
    .delete(oauthTokens)
    .where(and(inArray(oauthTokens.kind, ['code', 'access']), lt(oauthTokens.expiresAt, iso)))
    .run().changes;
  // Used refresh tokens stay 30 days so a replay is still detected
  const usedRefresh = db
    .delete(oauthTokens)
    .where(
      and(eq(oauthTokens.kind, 'refresh'), lt(oauthTokens.usedAt, ago(USED_REFRESH_RETENTION_MS))),
    )
    .run().changes;
  const inactiveGrants = db
    .delete(oauthGrants)
    .where(
      and(isNull(oauthGrants.activatedAt), lt(oauthGrants.createdAt, ago(INACTIVE_GRANT_TTL_MS))),
    )
    .run().changes;
  // An activated grant with no live access token and no unused refresh token can never work
  // again (a client registered without refresh_token). Evaluated against `now`, so it does
  // not depend on the order of the deletes above.
  const deadGrants = db
    .delete(oauthGrants)
    .where(
      and(
        isNotNull(oauthGrants.activatedAt),
        sql`NOT EXISTS (SELECT 1 FROM ${oauthTokens} WHERE ${oauthTokens.grantId} = ${oauthGrants.id} AND ${oauthTokens.kind} = 'access' AND ${oauthTokens.expiresAt} > ${iso})`,
        sql`NOT EXISTS (SELECT 1 FROM ${oauthTokens} WHERE ${oauthTokens.grantId} = ${oauthGrants.id} AND ${oauthTokens.kind} = 'refresh' AND ${oauthTokens.usedAt} IS NULL)`,
      ),
    )
    .run().changes;
  const pendingClients = db
    .delete(oauthClients)
    .where(
      and(isNull(oauthClients.lastUsedAt), lt(oauthClients.createdAt, ago(PENDING_CLIENT_TTL_MS))),
    )
    .run().changes;
  const staleClients = db
    .delete(oauthClients)
    .where(
      and(
        sql`NOT EXISTS (SELECT 1 FROM ${oauthGrants} WHERE ${oauthGrants.clientId} = ${oauthClients.id})`,
        sql`COALESCE(${oauthClients.lastUsedAt}, ${oauthClients.createdAt}) < ${ago(STALE_CLIENT_MS)}`,
      ),
    )
    .run().changes;

  return {
    requests,
    codesAndAccess,
    usedRefresh,
    inactiveGrants,
    deadGrants,
    pendingClients,
    staleClients,
  };
}
