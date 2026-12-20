import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { runMigrations } from '../db/migrate.js';
import * as schema from '../db/schema.js';
import { oauthClients } from '../db/schema.js';
import { OAuthProtocolError } from '../errors/OAuthError.js';
import {
  registerClient,
  findClient,
  touchClientLastUsed,
  sanitizeClientName,
  OAUTH_PENDING_CLIENT_LIMIT,
  OAUTH_REDIRECT_URIS_MAX,
  OAUTH_CLIENT_NAME_MAX_LENGTH,
} from './oauthClientService.js';

const NOW = new Date('2026-12-01T10:00:00.000Z');
const URI = 'https://app.example.com/cb';

function thrown(fn: () => unknown): OAuthProtocolError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(OAuthProtocolError);
    return e as OAuthProtocolError;
  }
  throw new Error('expected a throw');
}

describe('sanitizeClientName', () => {
  it('returns a clean name unchanged and trims it', () => {
    expect(sanitizeClientName('My Agent')).toBe('My Agent');
    expect(sanitizeClientName('  My Agent  ')).toBe('My Agent');
  });

  it('keeps non-ASCII letters and emoji', () => {
    expect(sanitizeClientName('Bauüberwachung 🏠')).toBe('Bauüberwachung 🏠');
  });

  // Mutation caught: any character class missing from the strip set (spoofed consent text).
  it.each([
    ['C0 control', '\u0001'],
    ['tab', '\t'],
    ['newline', '\n'],
    ['DEL', '\u007f'],
    ['C1 control (NEL)', '\u0085'],
    ['C1 end', '\u009f'],
    ['LRE', '\u202a'],
    ['RLO', '\u202e'],
    ['LRI', '\u2066'],
    ['PDI', '\u2069'],
    ['zero-width space', '\u200b'],
    ['LRM', '\u200e'],
    ['RLM', '\u200f'],
    ['ALM', '\u061c'],
    ['BOM', '\ufeff'],
  ])('removes %s', (_label, ch) => {
    expect(sanitizeClientName(`Ag${ch}ent`)).toBe('Agent');
  });

  // Mutation caught: > vs >= on the 100 limit; counting UTF-16 units instead of code points.
  it('accepts 100 code points and refuses 101', () => {
    expect(sanitizeClientName('a'.repeat(OAUTH_CLIENT_NAME_MAX_LENGTH))).toBe('a'.repeat(100));
    expect(sanitizeClientName('a'.repeat(101))).toBeNull();
    expect(sanitizeClientName('😀'.repeat(100))).toBe('😀'.repeat(100));
    expect(sanitizeClientName('😀'.repeat(101))).toBeNull();
  });

  it('gives null for blank, control-only and non-string input', () => {
    expect(sanitizeClientName('')).toBeNull();
    expect(sanitizeClientName('   ')).toBeNull();
    expect(sanitizeClientName('\u202e\u200b')).toBeNull();
    expect(sanitizeClientName(undefined)).toBeNull();
    expect(sanitizeClientName(5)).toBeNull();
    expect(sanitizeClientName(null)).toBeNull();
  });
});

describe('oauthClientService', () => {
  let sqlite: Database.Database;
  let db: BetterSQLite3Database<typeof schema>;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    runMigrations(sqlite);
    db = drizzle(sqlite, { schema });
  });

  afterEach(() => {
    sqlite.close();
  });

  const rowOf = (id: string) => db.select().from(oauthClients).where(eq(oauthClients.id, id)).get();

  describe('registerClient', () => {
    it('returns the RFC 7591 response with defaults', () => {
      const res = registerClient(db, { redirect_uris: [URI], client_name: 'My Agent' }, NOW);
      expect(res.client_id).toMatch(/^csc_[0-9a-f]{32}$/);
      expect(res).toEqual({
        client_id: res.client_id,
        client_id_issued_at: Math.floor(NOW.getTime() / 1000),
        client_name: 'My Agent',
        redirect_uris: [URI],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        application_type: 'native',
      });
    });

    // Mutation caught: defaulting to authorization_code only (clients could not refresh).
    it('defaults a missing grant_types to authorization_code and refresh_token, stored too', () => {
      const res = registerClient(db, { redirect_uris: [URI] }, NOW);
      expect(res.grant_types).toEqual(['authorization_code', 'refresh_token']);
      expect(rowOf(res.client_id)?.grantTypes).toBe(
        JSON.stringify(['authorization_code', 'refresh_token']),
      );
      expect(findClient(db, res.client_id)?.grantTypes).toEqual([
        'authorization_code',
        'refresh_token',
      ]);
    });

    it('omits client_name when none is usable and stores null', () => {
      const res = registerClient(db, { redirect_uris: [URI], client_name: '\u202e' }, NOW);
      expect('client_name' in res).toBe(false);
      expect(rowOf(res.client_id)?.clientName).toBeNull();
    });

    it('generates a different client_id per registration', () => {
      const a = registerClient(db, { redirect_uris: [URI] }, NOW);
      const b = registerClient(db, { redirect_uris: [URI] }, NOW);
      expect(a.client_id).not.toBe(b.client_id);
    });

    it('works without the optional now argument', () => {
      const res = registerClient(db, { redirect_uris: [URI] });
      expect(res.client_id_issued_at).toBeGreaterThan(1_700_000_000);
    });

    it('stores the client unused, with cleaned name, JSON arrays and created_at', () => {
      const res = registerClient(
        db,
        {
          redirect_uris: [URI, 'http://127.0.0.1/cb'],
          client_name: ' Cool\u200bApp ',
          grant_types: ['refresh_token', 'authorization_code'],
          application_type: 'web',
        },
        NOW,
      );
      expect(rowOf(res.client_id)).toEqual({
        id: res.client_id,
        clientName: 'CoolApp',
        redirectUris: JSON.stringify([URI, 'http://127.0.0.1/cb']),
        grantTypes: JSON.stringify(['authorization_code', 'refresh_token']),
        applicationType: 'web',
        registrationType: 'dynamic',
        createdAt: NOW.toISOString(),
        lastUsedAt: null,
      });
    });

    // Mutation caught: persisting arbitrary client metadata (stored-data injection).
    it('does not store or echo unknown fields', () => {
      const res = registerClient(
        db,
        {
          redirect_uris: [URI],
          logo_uri: 'https://evil.example.com/x.png',
          client_uri: 'https://evil.example.com',
          scope: 'admin',
          contacts: ['a@example.com'],
          client_secret: 'x',
        },
        NOW,
      );
      expect(Object.keys(res).sort()).toEqual(
        [
          'application_type',
          'client_id',
          'client_id_issued_at',
          'grant_types',
          'redirect_uris',
          'response_types',
          'token_endpoint_auth_method',
        ].sort(),
      );
      const row = rowOf(res.client_id);
      expect(JSON.stringify(row)).not.toContain('evil.example.com');
      expect(JSON.stringify(row)).not.toContain('a@example.com');
    });

    it('accepts explicit valid optional metadata', () => {
      const res = registerClient(
        db,
        {
          redirect_uris: [URI],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
          application_type: 'native',
        },
        NOW,
      );
      expect(res.grant_types).toEqual(['authorization_code', 'refresh_token']);
    });

    describe('invalid_client_metadata (C2)', () => {
      it.each([
        ['a null body', null],
        ['an array body', []],
        ['a string body', 'x'],
        ['missing redirect_uris', {}],
        ['redirect_uris that is a string', { redirect_uris: URI }],
        ['redirect_uris that is an object', { redirect_uris: {} }],
        [
          'grant_types that is not an array',
          { redirect_uris: [URI], grant_types: 'authorization_code' },
        ],
        [
          'an unknown grant type',
          { redirect_uris: [URI], grant_types: ['authorization_code', 'implicit'] },
        ],
        ['a non-string grant type', { redirect_uris: [URI], grant_types: [1] }],
        [
          'a duplicate grant type',
          { redirect_uris: [URI], grant_types: ['authorization_code', 'authorization_code'] },
        ],
        [
          'grant types without authorization_code',
          { redirect_uris: [URI], grant_types: ['refresh_token'] },
        ],
        ['an empty grant type list', { redirect_uris: [URI], grant_types: [] }],
        ['response_types token', { redirect_uris: [URI], response_types: ['token'] }],
        ['response_types as a string', { redirect_uris: [URI], response_types: 'code' }],
        ['two response types', { redirect_uris: [URI], response_types: ['code', 'code'] }],
        ['an empty response_types', { redirect_uris: [URI], response_types: [] }],
        [
          'a client secret auth method',
          { redirect_uris: [URI], token_endpoint_auth_method: 'client_secret_basic' },
        ],
        ['an unknown application_type', { redirect_uris: [URI], application_type: 'desktop' }],
        ['a non-string application_type', { redirect_uris: [URI], application_type: 1 }],
      ])('refuses %s', (_label, body) => {
        const err = thrown(() => registerClient(db, body, NOW));
        expect(err.error).toBe('invalid_client_metadata');
        expect(err.statusCode).toBe(400);
        expect(err.description).toBe('Invalid client metadata');
      });

      it('stores nothing after a refusal', () => {
        thrown(() => registerClient(db, { redirect_uris: [URI], application_type: 'x' }, NOW));
        expect(db.select().from(oauthClients).all()).toHaveLength(0);
      });
    });

    describe('invalid_redirect_uri (C2)', () => {
      it('refuses an empty array', () => {
        const err = thrown(() => registerClient(db, { redirect_uris: [] }, NOW));
        expect([err.error, err.statusCode]).toEqual(['invalid_redirect_uri', 400]);
      });

      it('refuses a bad entry among good ones, and a non-string entry', () => {
        expect(
          thrown(() => registerClient(db, { redirect_uris: [URI, 'javascript:/x'] }, NOW)).error,
        ).toBe('invalid_redirect_uri');
        expect(thrown(() => registerClient(db, { redirect_uris: [URI, 5] }, NOW)).error).toBe(
          'invalid_redirect_uri',
        );
      });

      // Mutation caught: > vs >= on the 10-entry limit.
      it('accepts 10 URIs and refuses 11', () => {
        const mk = (n: number) =>
          Array.from({ length: n }, (_, i) => `https://app.example.com/cb${i}`);
        expect(
          registerClient(db, { redirect_uris: mk(OAUTH_REDIRECT_URIS_MAX) }, NOW).redirect_uris,
        ).toHaveLength(10);
        expect(thrown(() => registerClient(db, { redirect_uris: mk(11) }, NOW)).error).toBe(
          'invalid_redirect_uri',
        );
      });
    });

    describe('pending client cap', () => {
      // Mutation caught: > vs >= on 50, counting used clients, a missing Retry-After.
      it('accepts the 50th pending client and refuses the 51st with Retry-After 3600', () => {
        for (let i = 0; i < OAUTH_PENDING_CLIENT_LIMIT - 1; i++) {
          registerClient(db, { redirect_uris: [URI] }, NOW);
        }
        registerClient(db, { redirect_uris: [URI] }, NOW);
        expect(db.select().from(oauthClients).all()).toHaveLength(50);
        const err = thrown(() => registerClient(db, { redirect_uris: [URI] }, NOW));
        expect(err.error).toBe('temporarily_unavailable');
        expect(err.statusCode).toBe(429);
        expect(err.options.retryAfterSeconds).toBe(3600);
        expect(db.select().from(oauthClients).all()).toHaveLength(50);
      });

      it('does not count clients that have been used', () => {
        const ids: string[] = [];
        for (let i = 0; i < OAUTH_PENDING_CLIENT_LIMIT; i++) {
          ids.push(registerClient(db, { redirect_uris: [URI] }, NOW).client_id);
        }
        touchClientLastUsed(db, ids[0]!, NOW);
        expect(() => registerClient(db, { redirect_uris: [URI] }, NOW)).not.toThrow();
      });
    });
  });

  describe('findClient', () => {
    it('returns the stored client', () => {
      const res = registerClient(
        db,
        {
          redirect_uris: [URI],
          client_name: 'My Agent',
          application_type: 'web',
          grant_types: ['authorization_code', 'refresh_token'],
        },
        NOW,
      );
      expect(findClient(db, res.client_id)).toEqual({
        id: res.client_id,
        clientName: 'My Agent',
        redirectUris: [URI],
        grantTypes: ['authorization_code', 'refresh_token'],
        applicationType: 'web',
        createdAt: NOW.toISOString(),
        lastUsedAt: null,
      });
    });

    it('returns undefined for malformed ids without querying a match', () => {
      expect(findClient(db, '')).toBeUndefined();
      expect(findClient(db, 'csc_xyz')).toBeUndefined();
      expect(findClient(db, `CSC_${'a'.repeat(32)}`)).toBeUndefined();
      expect(findClient(db, `csc_${'A'.repeat(32)}`)).toBeUndefined();
      expect(findClient(db, `csc_${'a'.repeat(33)}`)).toBeUndefined();
    });

    it('returns undefined for a well-formed unknown id', () => {
      expect(findClient(db, `csc_${'a'.repeat(32)}`)).toBeUndefined();
    });

    it('survives corrupt JSON and an unknown application type', () => {
      const id = `csc_${'b'.repeat(32)}`;
      sqlite
        .prepare(
          `INSERT INTO oauth_clients (id, redirect_uris, grant_types, application_type, created_at) VALUES (?, 'not json', '{"a":1}', 'native', ?)`,
        )
        .run(id, NOW.toISOString());
      const c = findClient(db, id);
      expect(c?.redirectUris).toEqual([]);
      expect(c?.grantTypes).toEqual([]);
      expect(c?.applicationType).toBe('native');
    });

    it('drops non-string entries from stored arrays', () => {
      const id = `csc_${'c'.repeat(32)}`;
      sqlite
        .prepare(
          `INSERT INTO oauth_clients (id, redirect_uris, grant_types, created_at) VALUES (?, ?, '[]', ?)`,
        )
        .run(id, JSON.stringify([URI, 5, null]), NOW.toISOString());
      expect(findClient(db, id)?.redirectUris).toEqual([URI]);
    });
  });

  describe('touchClientLastUsed', () => {
    it('sets last_used_at on that client only', () => {
      const a = registerClient(db, { redirect_uris: [URI] }, NOW).client_id;
      const b = registerClient(db, { redirect_uris: [URI] }, NOW).client_id;
      const later = new Date(NOW.getTime() + 60_000);
      touchClientLastUsed(db, a, later);
      expect(rowOf(a)?.lastUsedAt).toBe(later.toISOString());
      expect(rowOf(b)?.lastUsedAt).toBeNull();
    });
  });
});
