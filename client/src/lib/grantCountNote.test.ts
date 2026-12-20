/**
 * grantCountNoteKey (#2395, D6): which "does this grant count" note a grant status gets.
 * Mutations caught: a counted status getting a note; a not-yet or rejected status without one;
 * Eligible and Applied sharing the wrong key with Rejected.
 */

import { describe, it, expect } from '@jest/globals';
import { SUBSIDY_APPLICATION_STATUSES } from '@cornerstone/shared';
import en from '../i18n/en/budget.json';
import { grantCountNoteKey } from './grantCountNote.js';

describe('grantCountNoteKey', () => {
  it.each([
    ['eligible', 'financing.grant.countNote.notYet'],
    ['applied', 'financing.grant.countNote.notYet'],
    ['rejected', 'financing.grant.countNote.rejected'],
  ] as const)('%s grants get the %s note', (status, key) => {
    expect(grantCountNoteKey(status)).toBe(key);
  });

  it.each(['approved', 'received'] as const)('%s grants count, so they get no note', (status) => {
    expect(grantCountNoteKey(status)).toBeNull();
  });

  it('gives a note to exactly the statuses that do not count towards Left to spend', () => {
    const withNote = SUBSIDY_APPLICATION_STATUSES.filter((s) => grantCountNoteKey(s) !== null);
    expect(withNote).toEqual(['eligible', 'applied', 'rejected']);
  });

  it('every note key resolves to an English string', () => {
    for (const status of SUBSIDY_APPLICATION_STATUSES) {
      const key = grantCountNoteKey(status);
      if (key === null) continue;
      const resolved = key.split('.').reduce<unknown>((node, part) => {
        return (node as Record<string, unknown> | undefined)?.[part];
      }, en);
      expect(typeof resolved).toBe('string');
    }
  });
});
