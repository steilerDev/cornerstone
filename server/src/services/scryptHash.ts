/**
 * The format of a stored password hash and the parameters that login accepts.
 *
 * Kept free of imports beyond `node:` so that the backup check, which runs in a small child
 * process, can ask the same question as login: can this account sign in at all?
 */

export interface ScryptParams {
  n: number;
  r: number;
  p: number;
}

// OWASP minimum for scrypt: N=2^17, r=8, p=1 (~128 MiB per hash).
export const PRODUCTION_SCRYPT_PARAMS: ScryptParams = { n: 131072, r: 8, p: 1 };
// Pre-hardening parameters; hashes using them stay verifiable until rehashed on login.
export const LEGACY_SCRYPT_PARAMS: ScryptParams = { n: 16384, r: 8, p: 1 };
export const KEY_LEN = 64;
export const SALT_LEN = 16;

// Parameters used for NEW hashes. Fixed in production; overridable only under NODE_ENV=test.
let currentScryptParams: ScryptParams = PRODUCTION_SCRYPT_PARAMS;

export function getCurrentScryptParams(): ScryptParams {
  return currentScryptParams;
}

/** Test-only (guarded by the caller): the parameters of new hashes; none restores production. */
export function setCurrentScryptParams(params?: ScryptParams): void {
  currentScryptParams = params ?? PRODUCTION_SCRYPT_PARAMS;
}

/**
 * Parameter sets accepted when verifying a stored hash. Anything else is rejected so a
 * tampered row cannot request absurd memory/CPU.
 */
export function isAcceptedScryptParams(n: number, r: number, p: number): boolean {
  return [PRODUCTION_SCRYPT_PARAMS, LEGACY_SCRYPT_PARAMS, currentScryptParams].some(
    (a) => a.n === n && a.r === r && a.p === p,
  );
}

export interface ParsedScryptHash {
  n: number;
  r: number;
  p: number;
  salt: Buffer;
  expected: Buffer;
}

export function parseScryptHash(hash: string): ParsedScryptHash | null {
  const parts = hash.split('$'); // ['', 'scrypt', 'n=...,r=...,p=...', '<salt>', '<hash>']
  if (parts.length !== 5 || parts[1] !== 'scrypt') return null;

  const params = Object.fromEntries(
    parts[2]!.split(',').map((p) => {
      const [key = '', value = ''] = p.split('=');
      return [key, value] as [string, string];
    }),
  );
  const n = Number(params.n);
  const r = Number(params.r);
  const p = Number(params.p);
  if (!isAcceptedScryptParams(n, r, p)) return null;

  const salt = Buffer.from(parts[3]!, 'base64');
  const expected = Buffer.from(parts[4]!, 'base64');
  // Only hashes of exactly the shape we produce; never derive a key of attacker-chosen length.
  if (salt.length !== SALT_LEN || expected.length !== KEY_LEN) return null;
  return { n, r, p, salt, expected };
}

/** True when login could verify a password against this stored hash. */
export function isUsablePasswordHash(hash: unknown): boolean {
  return typeof hash === 'string' && parseScryptHash(hash) !== null;
}
