import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useUserText } from '../../hooks/useUserText.js';
import { FormError } from '../FormError/FormError.js';
import styles from './SecretReveal.module.css';

export interface SecretRevealProps {
  /** The one-time secret. It is never stored or logged by this component. */
  readonly secret: string;
  /** User text shown above the warning (e.g. the token's name). */
  readonly heading?: string;
  readonly warning: string;
  readonly copyLabel: string;
  readonly copiedLabel: string;
  readonly hideLabel: string;
  readonly copyFailedMessage: string;
  readonly onHide: () => void;
  /** Tells the host when "Copied" starts and ends, so it can announce it. */
  readonly onCopiedChange?: (copied: boolean) => void;
  readonly copyRef?: RefObject<HTMLButtonElement | null>;
  /** Test ids: `${prefix}-token-panel`, `-token`, `-copy`, `-hide`. */
  readonly testIdPrefix: string;
}

const COPIED_MS = 2000;

/**
 * The one panel that shows a secret exactly once (a DAV or API token): warning, the secret
 * selectable in a code box, Copy and Hide. The secret sits outside the status region, so a screen
 * reader never reads it aloud.
 */
export function SecretReveal({
  secret,
  heading,
  warning,
  copyLabel,
  copiedLabel,
  hideLabel,
  copyFailedMessage,
  onHide,
  onCopiedChange,
  copyRef,
  testIdPrefix,
}: SecretRevealProps) {
  const userText = useUserText();
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const fallbackCopyRef = useRef<HTMLButtonElement>(null);
  const buttonRef = copyRef ?? fallbackCopyRef;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCopiedChangeRef = useRef(onCopiedChange);
  onCopiedChangeRef.current = onCopiedChange;

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      onCopiedChangeRef.current?.(false);
    },
    [],
  );

  const markCopied = () => {
    setCopyFailed(false);
    setCopied(true);
    onCopiedChange?.(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setCopied(false);
      onCopiedChangeRef.current?.(false);
    }, COPIED_MS);
  };

  const copyWithTextarea = (): boolean => {
    const textarea = document.createElement('textarea');
    textarea.value = secret;
    textarea.setAttribute('readonly', '');
    document.body.appendChild(textarea);
    try {
      textarea.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      document.body.removeChild(textarea);
      buttonRef.current?.focus();
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      markCopied();
      return;
    } catch {
      // Fall back for browsers without the async clipboard (or a denied permission).
    }
    if (copyWithTextarea()) {
      markCopied();
    } else {
      setCopied(false);
      setCopyFailed(true);
    }
  };

  return (
    <div className={styles.panel} data-testid={`${testIdPrefix}-token-panel`}>
      <div role="status" aria-atomic="true" className={styles.message}>
        {heading ? <p {...userText(styles.heading)}>{heading}</p> : null}
        <p className={styles.warning}>{warning}</p>
      </div>
      <code className={styles.value} data-testid={`${testIdPrefix}-token`}>
        {secret}
      </code>
      {copyFailed ? <FormError message={copyFailedMessage} /> : null}
      <div className={styles.actions}>
        <button
          ref={buttonRef}
          type="button"
          className={styles.compactButton}
          data-testid={`${testIdPrefix}-copy`}
          onClick={() => void handleCopy()}
        >
          {copied ? copiedLabel : copyLabel}
        </button>
        <button
          type="button"
          className={styles.compactButton}
          data-testid={`${testIdPrefix}-hide`}
          onClick={onHide}
        >
          {hideLabel}
        </button>
      </div>
    </div>
  );
}
