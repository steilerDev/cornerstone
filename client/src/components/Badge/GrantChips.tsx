import { useTranslation } from 'react-i18next';
import type { ItemGrantChip } from '@cornerstone/shared';
import sharedStyles from '../../styles/shared.module.css';
import { useFormatters } from '../../lib/formatters.js';
import { useStatusBadgeVariants } from '../../hooks/useStatusBadgeVariants.js';
import { formatRate } from '../../lib/formatRate.js';
import { Badge } from './Badge.js';
import badgeStyles from './Badge.module.css';
import styles from './GrantChips.module.css';

export interface GrantChipsProps {
  /** The grants covering the item (rejected ones come last). Renders nothing for none. */
  readonly grants?: readonly ItemGrantChip[];
  readonly testId: string;
}

/**
 * The grant chip of a task or purchase row: "‹name› · ‹rate›" for the first grant and a "+n"
 * badge when more grants cover the item (its accessible name lists all of them). Chips are
 * plain labels, not links. Rejected grants come last: in the list of names they read
 * '‹name› · Rejected'; when all are rejected, the first chip has no rate and a Rejected badge
 * follows it.
 */
export function GrantChips({ grants, testId }: GrantChipsProps) {
  const { t } = useTranslation('budget');
  const { formatCurrency, formatPercent } = useFormatters();
  const variants = useStatusBadgeVariants();
  if (!grants || grants.length === 0) return null;

  const [first, ...others] = grants;
  const rateText = (grant: ItemGrantChip) =>
    grant.reductionType === 'fixed'
      ? formatCurrency(grant.rate)
      : formatRate(grant.rate, formatPercent);
  const firstRejected = first!.status === 'rejected';
  const firstText = firstRejected ? first!.name : `${first!.name} · ${rateText(first!)}`;
  const rejectedWord = variants.grant.rejected.label;
  const names = grants
    .map((grant) => (grant.status === 'rejected' ? `${grant.name} · ${rejectedWord}` : grant.name))
    .join(', ');

  return (
    <span className={styles.chips} data-testid={testId}>
      <Badge
        variants={{
          grant: { label: firstText, className: `${badgeStyles.neutral} ${styles.chip}` },
        }}
        value="grant"
        title={firstText}
        testId={`${testId}-first`}
      />
      {firstRejected && (
        <Badge variants={variants.grant} value="rejected" testId={`${testId}-rejected`} />
      )}
      {others.length > 0 && (
        <>
          <span aria-hidden="true">
            <Badge
              variants={{ more: { label: `+${others.length}`, className: badgeStyles.neutral } }}
              value="more"
              title={names}
              testId={`${testId}-more`}
            />
          </span>
          <span className={sharedStyles.srOnly}>
            {t('financing.grantChips.more', {
              names,
            })}
          </span>
        </>
      )}
    </span>
  );
}

export default GrantChips;
