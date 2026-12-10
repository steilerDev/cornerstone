import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { DeleteBlockerKind, DeleteImpactEntityType } from '@cornerstone/shared';
import { useDeleteImpact } from '../../hooks/useDeleteImpact.js';
import { ConfirmDialog } from './ConfirmDialog.js';

/** Plural keys, so a literal map (not `I18N_UNION_KEYS`). */
const BLOCKER_KEYS: Record<DeleteBlockerKind, string> = {
  grantTasks: 'confirmDialog.blocker.grantTasks',
};

export interface DeleteConfirmDialogProps {
  readonly entityType: DeleteImpactEntityType;
  readonly id: string | number;
  /** The record's display name: the same expression on the list and on the page. */
  readonly name: string;
  readonly busy: boolean;
  readonly error?: string | null;
  /** Set after a 409 from the DELETE. */
  readonly blocked?: boolean;
  /** Default true. False only when the DELETE answers with an Undo token (areas). */
  readonly irreversible?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly returnFocusRef?: RefObject<HTMLElement | null>;
  readonly testIdPrefix: string;
}

/**
 * The one delete confirmation for a record others reference: "Delete ‹name›?", the server's
 * delete-impact counts, "This can't be undone." Mount it only while open (the counts load on mount).
 */
export function DeleteConfirmDialog({
  entityType,
  id,
  name,
  busy,
  error = null,
  blocked = false,
  irreversible = true,
  onConfirm,
  onCancel,
  returnFocusRef,
  testIdPrefix,
}: DeleteConfirmDialogProps) {
  const { t } = useTranslation('common');
  const consequences = useDeleteImpact(entityType, id);
  const blocker = consequences.status === 'ready' ? consequences.blockers?.[0] : undefined;
  const blockedText =
    blocker === undefined ? undefined : t(BLOCKER_KEYS[blocker.kind], { count: blocker.count });
  return (
    <ConfirmDialog
      title={t('confirmDialog.deleteTitle', { name })}
      lead={blockedText}
      actionDisabledReason={blockedText}
      consequences={consequences}
      irreversible={irreversible && blockedText === undefined}
      tone="danger"
      confirmLabel={t('button.delete')}
      busyLabel={t('confirmDialog.deleting')}
      busy={busy}
      error={error}
      blocked={blocked}
      onConfirm={onConfirm}
      onCancel={onCancel}
      returnFocusRef={returnFocusRef}
      testIdPrefix={testIdPrefix}
    />
  );
}
