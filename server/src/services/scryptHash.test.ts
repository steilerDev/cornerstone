/**
 * Tests for scryptHash.ts (#2405): the stored password hash format that login accepts, and
 * `isUsablePasswordHash`, the question the uploaded-database check asks about an admin.
 */

import { describe, it, expect, afterEach } from '@jest/globals';
import {
  KEY_LEN,
  LEGACY_SCRYPT_PARAMS,
  PRODUCTION_SCRYPT_PARAMS,
  SALT_LEN,
  getCurrentScryptParams,
  isAcceptedScryptParams,
  isUsablePasswordHash,
  parseScryptHash,
  setCurrentScryptParams,
} from './scryptHash.js';
import { hashPassword } from './userService.js';

const make = (
  params = 'n=131072,r=8,p=1',
  saltLen = SALT_LEN,
  keyLen = KEY_LEN,
  salt = Buffer.alloc(saltLen, 1).toString('base64'),
  key = Buffer.alloc(keyLen, 2).toString('base64'),
): string => `$scrypt$${params}$${salt}$${key}`;

afterEach(() => setCurrentScryptParams());

describe('isUsablePasswordHash', () => {
  it('accepts a hash that our own code wrote', async () => {
    setCurrentScryptParams({ n: 1024, r: 8, p: 1 });
    const own = await hashPassword('a password of our own');
    expect(isUsablePasswordHash(own)).toBe(true);
    // The test parameters are accepted only while they are the current ones: back to production,
    // the same hash is not one login would verify
    setCurrentScryptParams();
    expect(isUsablePasswordHash(own)).toBe(false);
  });

  it.each([
    ["today's parameters", make('n=131072,r=8,p=1')],
    ['the older parameters of stored hashes', make('n=16384,r=8,p=1')],
  ])('accepts a well-formed hash with %s', (_label, hash) => {
    expect(isUsablePasswordHash(hash)).toBe(true);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 12345],
    ['an object', { hash: make() }],
    ['an empty string', ''],
    ['garbage', 'not a hash'],
    ['garbage that looks like four parts', 'a$b$c$d'],
    ['another algorithm', '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$aGFzaA'],
    ['bcrypt', '$2b$12$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ0123456'],
    ['too few parts', '$scrypt$n=131072,r=8,p=1$AAAA'],
    ['too many parts', `${make()}$extra`],
    ['the prefix in capitals', make().replace('scrypt', 'SCRYPT')],
    ['memory bomb parameters', make('n=1073741824,r=8,p=1')],
    ['cost bomb parameters', make('n=131072,r=1024,p=1024')],
    ['parameters of no known set', make('n=1024,r=8,p=1')],
    ['parameters with a changed r', make('n=131072,r=9,p=1')],
    ['parameters with a changed p', make('n=131072,r=8,p=2')],
    ['parameters without values', make('n=,r=,p=')],
    ['parameters that are not numbers', make('n=abc,r=8,p=1')],
    ['a salt that is too short', make('n=131072,r=8,p=1', SALT_LEN - 1)],
    ['a salt that is too long', make('n=131072,r=8,p=1', SALT_LEN + 1)],
    ['an empty salt', make('n=131072,r=8,p=1', 0)],
    ['a key that is too short', make('n=131072,r=8,p=1', SALT_LEN, KEY_LEN - 1)],
    [
      "a key that is too long (a key length of the attacker's choosing)",
      make('n=131072,r=8,p=1', SALT_LEN, 1 << 20),
    ],
    ['an empty key', make('n=131072,r=8,p=1', SALT_LEN, 0)],
  ])('refuses %s', (_label, value) => {
    expect(isUsablePasswordHash(value)).toBe(false);
  });

  it('reads numerically equal parameters as the same, exactly as login does', () => {
    // Number('1.31072e5') is 131072: login derives the key with those numbers, so it can verify
    expect(isUsablePasswordHash(make('n=1.31072e5,r=8,p=1'))).toBe(true);
    expect(parseScryptHash(make('n=1.31072e5,r=8,p=1'))).toMatchObject({ n: 131072 });
  });

  it('never throws, whatever it is given', () => {
    for (const value of [Symbol('x'), () => 1, [], new Date(), -1, NaN, 'x'.repeat(100_000)]) {
      expect(() => isUsablePasswordHash(value)).not.toThrow();
      expect(isUsablePasswordHash(value)).toBe(false);
    }
  });
});

describe('parseScryptHash', () => {
  it('returns the parameters, the salt and the key of a well-formed hash', () => {
    const parsed = parseScryptHash(make('n=16384,r=8,p=1'));
    expect(parsed).toMatchObject({ n: 16384, r: 8, p: 1 });
    expect(parsed!.salt).toHaveLength(SALT_LEN);
    expect(parsed!.expected).toHaveLength(KEY_LEN);
    expect(parsed!.salt.equals(Buffer.alloc(SALT_LEN, 1))).toBe(true);
    expect(parsed!.expected.equals(Buffer.alloc(KEY_LEN, 2))).toBe(true);
  });

  it('returns null for what login would not verify', () => {
    expect(parseScryptHash('garbage')).toBeNull();
    expect(parseScryptHash(make('n=1,r=1,p=1'))).toBeNull();
  });
});

describe('the accepted parameter sets', () => {
  it("are today's, the older ones and the current ones for new hashes", () => {
    expect(isAcceptedScryptParams(PRODUCTION_SCRYPT_PARAMS.n, 8, 1)).toBe(true);
    expect(isAcceptedScryptParams(LEGACY_SCRYPT_PARAMS.n, 8, 1)).toBe(true);
    expect(isAcceptedScryptParams(2, 8, 1)).toBe(false);
    setCurrentScryptParams({ n: 2, r: 8, p: 1 });
    expect(isAcceptedScryptParams(2, 8, 1)).toBe(true);
    expect(getCurrentScryptParams()).toEqual({ n: 2, r: 8, p: 1 });
    setCurrentScryptParams();
    expect(getCurrentScryptParams()).toEqual(PRODUCTION_SCRYPT_PARAMS);
    expect(isAcceptedScryptParams(2, 8, 1)).toBe(false);
  });

  it('are the OWASP minimum and the pre-hardening values', () => {
    expect(PRODUCTION_SCRYPT_PARAMS).toEqual({ n: 131072, r: 8, p: 1 });
    expect(LEGACY_SCRYPT_PARAMS).toEqual({ n: 16384, r: 8, p: 1 });
    expect(SALT_LEN).toBe(16);
    expect(KEY_LEN).toBe(64);
  });
});
