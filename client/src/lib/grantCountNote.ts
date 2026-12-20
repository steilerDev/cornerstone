import type { SubsidyApplicationStatus } from '@cornerstone/shared';

const NOTE_KEYS: Record<SubsidyApplicationStatus, string | null> = {
  eligible: 'financing.grant.countNote.notYet',
  applied: 'financing.grant.countNote.notYet',
  approved: null,
  received: null,
  rejected: 'financing.grant.countNote.rejected',
};

/** budget key of the "does this grant count" note; null when it counts. */
export function grantCountNoteKey(status: SubsidyApplicationStatus): string | null {
  return NOTE_KEYS[status];
}
