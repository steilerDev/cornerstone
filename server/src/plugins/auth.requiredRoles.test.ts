import { describe, it, expect } from '@jest/globals';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { requireRole, requiredRolesOf } from './auth.js';
import { ForbiddenError, UnauthorizedError } from '../errors/AppError.js';

const reply = {} as FastifyReply;
const withUser = (role: string) => ({ user: { id: 'u1', role } }) as unknown as FastifyRequest;
const call = (handler: ReturnType<typeof requireRole>, request: FastifyRequest) =>
  (handler as unknown as (req: FastifyRequest, rep: FastifyReply) => Promise<void>)(request, reply);

describe('requiredRolesOf', () => {
  it('returns the roles of a requireRole() handler, frozen', () => {
    const roles = requiredRolesOf(requireRole('admin'));
    expect(roles).toEqual(['admin']);
    expect(Object.isFrozen(roles)).toBe(true);
  });

  it('returns every role in call order', () => {
    expect(requiredRolesOf(requireRole('admin', 'member'))).toEqual(['admin', 'member']);
  });

  it('is not affected by a later change of the roles array the caller passed', () => {
    const input: ('admin' | 'member')[] = ['admin'];
    const handler = requireRole(...input);
    input.push('member');
    expect(requiredRolesOf(handler)).toEqual(['admin']);
  });

  it('keeps separate handlers separate', () => {
    const a = requireRole('admin');
    const b = requireRole('member');
    expect(requiredRolesOf(a)).toEqual(['admin']);
    expect(requiredRolesOf(b)).toEqual(['member']);
  });

  it.each([
    ['a plain function', () => undefined],
    ['undefined', undefined],
    ['null', null],
    ['an object', {}],
    ['a string', 'admin'],
  ])('returns undefined for %s', (_name, value) => {
    expect(requiredRolesOf(value)).toBeUndefined();
  });

  it('adds no property to the handler', () => {
    const handler = requireRole('admin');
    expect(Object.getOwnPropertyNames(handler).sort()).toEqual(
      Object.getOwnPropertyNames(async function roleCheck() {}).sort(),
    );
  });
});

describe('requireRole behaviour is unchanged', () => {
  it('throws UnauthorizedError without a user', async () => {
    const handler = requireRole('admin');
    await expect(call(handler, { user: null } as unknown as FastifyRequest)).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
    await expect(call(handler, {} as FastifyRequest)).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('throws ForbiddenError for a role that is not listed', async () => {
    await expect(call(requireRole('admin'), withUser('member'))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('passes a listed role', async () => {
    await expect(call(requireRole('admin'), withUser('admin'))).resolves.toBeUndefined();
    await expect(call(requireRole('admin', 'member'), withUser('member'))).resolves.toBeUndefined();
  });
});
