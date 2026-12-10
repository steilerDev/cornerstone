import { useId, type Ref } from 'react';
import { useFormatters } from '../../lib/formatters.js';
import { useUserText } from '../../hooks/useUserText.js';
import styles from './UploadStatus.module.css';

export type UploadPhase = 'uploading' | 'checking';

export interface UploadStatusLabels {
  /** Cancel button, e.g. "Cancel upload". */
  readonly cancel: string;
  /** Text shown while the server checks the file, e.g. "Checking the backup…". */
  readonly checking: string;
}

export interface UploadStatusProps {
  /** The user's file name (rendered as user text). */
  fileName: string;
  /** The formatted size, e.g. "12.0 MB". */
  sizeLabel: string;
  phase: UploadPhase;
  /** Whole percent sent so far; only shown while `uploading`. */
  percent: number;
  onCancel: () => void;
  labels: UploadStatusLabels;
  testIdPrefix?: string;
  /** Lets the host move focus to Cancel (e.g. when the control that started the upload is gone). */
  cancelRef?: Ref<HTMLButtonElement>;
}

/**
 * Inline panel for a running file transfer: name and size, a native `<progress>` (determinate
 * while sending, indeterminate while the server checks) and a Cancel button. It has no live
 * region of its own: the host announces start, checking, success and failure, never each percent.
 */
export function UploadStatus({
  fileName,
  sizeLabel,
  phase,
  percent,
  onCancel,
  labels,
  testIdPrefix = 'upload-status',
  cancelRef,
}: UploadStatusProps) {
  const nameId = useId();
  const userText = useUserText();
  const { formatPercent } = useFormatters();
  const checking = phase === 'checking';

  return (
    <div className={styles.panel} data-testid={testIdPrefix} data-phase={phase}>
      <p id={nameId} className={styles.nameLine}>
        <span {...userText(styles.name)}>{fileName}</span>
        <span className={styles.size}>{sizeLabel}</span>
      </p>
      <div className={styles.barRow}>
        <progress
          className={styles.progress}
          max={100}
          value={checking ? undefined : percent}
          aria-labelledby={nameId}
          data-testid={`${testIdPrefix}-progress`}
        />
        {!checking && (
          <span className={styles.percent} aria-hidden="true">
            {formatPercent(percent, 0)}
          </span>
        )}
      </div>
      <div className={styles.footer}>
        {checking && (
          <p className={styles.checking} data-testid={`${testIdPrefix}-checking`}>
            {labels.checking}
          </p>
        )}
        <button
          type="button"
          ref={cancelRef}
          className={styles.cancel}
          onClick={onCancel}
          data-testid={`${testIdPrefix}-cancel`}
        >
          {labels.cancel}
        </button>
      </div>
    </div>
  );
}
