/**
 * Delete-impact types (EPIC-21 story 1.3, contract 19).
 *
 * `GET /api/delete-impact/:entityType/:id` reports what a successful DELETE would also change.
 */

export const DELETE_IMPACT_ENTITY_TYPES = [
  'area',
  'orientation',
  'vendor',
  'invoice',
  'subsidy_program',
  'budget_source',
  'milestone',
  'work_item',
  'household_item',
  'diary_entry',
] as const;

export type DeleteImpactEntityType = (typeof DELETE_IMPACT_ENTITY_TYPES)[number];

export const DELETE_IMPACT_KINDS = [
  'childAreas',
  'photosLoseArea',
  'photosLoseOrientation',
  'contacts',
  'tasksUnassigned',
  'purchasesUnassigned',
  'costLinesUnassigned',
  'progressPayments',
  'costLinesUnlinked',
  'documentLinks',
  'purchasesUnlinked',
  'progressPaymentsUnassigned',
  'tasksUnlinked',
  'dependencies',
  'purchaseDependencies',
  'costLines',
  'invoiceLinks',
  'subtasks',
  'notes',
  'taskDependencies',
  'milestoneLinks',
  'milestoneWaits',
  'grantLinks',
  'photos',
] as const;

export type DeleteImpactKind = (typeof DELETE_IMPACT_KINDS)[number];

export interface DeleteImpactEffect {
  kind: DeleteImpactKind;
  count: number;
}

/** What makes a DELETE fail with 409. Never an effect. */
export const DELETE_BLOCKER_KINDS = ['grantTasks'] as const;

export type DeleteBlockerKind = (typeof DELETE_BLOCKER_KINDS)[number];

export interface DeleteBlocker {
  kind: DeleteBlockerKind;
  count: number;
}

export interface DeleteImpactResponse {
  entityType: DeleteImpactEntityType;
  id: string;
  effects: DeleteImpactEffect[];
  /** Only for a subsidy_program with linked tasks. Absent does not promise a delete will succeed. */
  blockers?: DeleteBlocker[];
}
