import { randomBytes } from 'node:crypto';
import { eq, isNull, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { OAUTH_APPLICATION_TYPES } from '@cornerstone/shared';
import type { OAuthApplicationType } from '@cornerstone/shared';
import type * as schemaTypes from '../db/schema.js';
import { oauthClients } from '../db/schema.js';
import { OAuthProtocolError } from '../errors/OAuthError.js';
import { classifyRedirectUri } from './oauthRedirectUri.js';

type DbType = BetterSQLite3Database<typeof schemaTypes>;

export const OAUTH_PENDING_CLIENT_LIMIT = 50;
export const OAUTH_REDIRECT_URIS_MAX = 10;
export const OAUTH_CLIENT_NAME_MAX_LENGTH = 100;

const CLIENT_ID_PATTERN = /^csc_[0-9a-f]{32}$/;
const SUPPORTED_GRANT_TYPES = ['authorization_code', 'refresh_token'] as const;
type GrantType = (typeof SUPPORTED_GRANT_TYPES)[number];

export interface OAuthClientRecord {
  id: string;
  clientName: string | null;
  redirectUris: string[];
  grantTypes: string[];
  applicationType: OAuthApplicationType;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface OAuthClientRegistrationResponse {
  client_id: string;
  client_id_issued_at: number;
  client_name?: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: ['code'];
  token_endpoint_auth_method: 'none';
  application_type: OAuthApplicationType;
}

// Control, C1 control, bidi control, zero-width and BOM characters.
/* eslint-disable no-control-regex */
const NAME_STRIP =
  /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200b-\u200f\u061c\ufeff]/g;
/* eslint-enable no-control-regex */

/** Cleans a client-supplied name. Returns null when nothing usable is left. */
export function sanitizeClientName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(NAME_STRIP, '').trim();
  const length = [...cleaned].length;
  if (length < 1 || length > OAUTH_CLIENT_NAME_MAX_LENGTH) return null;
  return cleaned;
}

function metadataError(): OAuthProtocolError {
  return new OAuthProtocolError('invalid_client_metadata', 400, 'Invalid client metadata');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseGrantTypes(raw: unknown): GrantType[] {
  if (raw === undefined) return [...SUPPORTED_GRANT_TYPES];
  if (!Array.isArray(raw)) throw metadataError();
  const seen = new Set<string>();
  for (const value of raw) {
    if (
      typeof value !== 'string' ||
      !(SUPPORTED_GRANT_TYPES as readonly string[]).includes(value)
    ) {
      throw metadataError();
    }
    if (seen.has(value)) throw metadataError();
    seen.add(value);
  }
  if (!seen.has('authorization_code')) throw metadataError();
  return SUPPORTED_GRANT_TYPES.filter((g) => seen.has(g));
}

/** Registers a public client (RFC 7591). Unknown metadata is dropped. */
export function registerClient(
  db: DbType,
  body: unknown,
  now: Date = new Date(),
): OAuthClientRegistrationResponse {
  if (!isPlainObject(body) || !Array.isArray(body.redirect_uris)) {
    throw metadataError();
  }
  const redirectUris = body.redirect_uris as unknown[];
  if (
    redirectUris.length < 1 ||
    redirectUris.length > OAUTH_REDIRECT_URIS_MAX ||
    redirectUris.some((uri) => classifyRedirectUri(uri) === null)
  ) {
    throw new OAuthProtocolError('invalid_redirect_uri', 400, 'Invalid redirect URI');
  }
  const grantTypes = parseGrantTypes(body.grant_types);

  if (body.response_types !== undefined) {
    const rt = body.response_types;
    if (!Array.isArray(rt) || rt.length !== 1 || rt[0] !== 'code') throw metadataError();
  }
  if (body.token_endpoint_auth_method !== undefined && body.token_endpoint_auth_method !== 'none') {
    throw metadataError();
  }
  let applicationType: OAuthApplicationType = 'native';
  if (body.application_type !== undefined) {
    const t = body.application_type;
    if (typeof t !== 'string' || !(OAUTH_APPLICATION_TYPES as readonly string[]).includes(t)) {
      throw metadataError();
    }
    applicationType = t as OAuthApplicationType;
  }
  const clientName = sanitizeClientName(body.client_name);
  const uris = redirectUris as string[];
  const id = `csc_${randomBytes(16).toString('hex')}`;

  db.transaction((tx) => {
    const pending = tx
      .select({ count: sql<number>`count(*)` })
      .from(oauthClients)
      .where(isNull(oauthClients.lastUsedAt))
      .get();
    if ((pending?.count ?? 0) >= OAUTH_PENDING_CLIENT_LIMIT) {
      throw new OAuthProtocolError('temporarily_unavailable', 429, 'Too many pending clients', {
        retryAfterSeconds: 3600,
      });
    }
    tx.insert(oauthClients)
      .values({
        id,
        clientName,
        redirectUris: JSON.stringify(uris),
        grantTypes: JSON.stringify(grantTypes),
        applicationType,
        createdAt: now.toISOString(),
        lastUsedAt: null,
      })
      .run();
  });

  return {
    client_id: id,
    client_id_issued_at: Math.floor(now.getTime() / 1000),
    ...(clientName !== null ? { client_name: clientName } : {}),
    redirect_uris: uris,
    grant_types: grantTypes,
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    application_type: applicationType,
  };
}

function parseJsonArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function findClient(db: DbType, id: string): OAuthClientRecord | undefined {
  if (!CLIENT_ID_PATTERN.test(id)) return undefined;
  const row = db.select().from(oauthClients).where(eq(oauthClients.id, id)).get();
  if (!row) return undefined;
  return {
    id: row.id,
    clientName: row.clientName,
    redirectUris: parseJsonArray(row.redirectUris),
    grantTypes: parseJsonArray(row.grantTypes),
    applicationType: row.applicationType === 'web' ? 'web' : 'native',
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
  };
}

export function touchClientLastUsed(db: Pick<DbType, 'update'>, clientId: string, now: Date): void {
  db.update(oauthClients)
    .set({ lastUsedAt: now.toISOString() })
    .where(eq(oauthClients.id, clientId))
    .run();
}
