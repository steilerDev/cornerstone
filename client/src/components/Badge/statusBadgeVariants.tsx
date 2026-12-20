import type { ReactNode } from 'react';
import type {
  AttentionTier,
  BudgetSourceStatus,
  BudgetVerdict,
  CriticalLineLevel,
  DiaryEntryType,
  DiaryInspectionOutcome,
  DiaryIssueResolution,
  DiaryIssueSeverity,
  HouseholdItemStatus,
  MilestoneDisplayStatus,
  InvoiceDepositStatus,
  InvoiceStatus,
  SubsidyApplicationStatus,
  WorkItemStatus,
} from '@cornerstone/shared';
import {
  ATTENTION_TIERS,
  BUDGET_SOURCE_STATUSES,
  BUDGET_VERDICTS,
  CRITICAL_LINE_LEVELS,
  DIARY_ENTRY_TYPES,
  DIARY_INSPECTION_OUTCOMES,
  DIARY_ISSUE_RESOLUTIONS,
  DIARY_ISSUE_SEVERITIES,
  HOUSEHOLD_ITEM_STATUSES,
  INVOICE_DEPOSIT_STATUSES,
  INVOICE_STATUSES,
  MILESTONE_DISPLAY_STATUSES,
  SUBSIDY_APPLICATION_STATUSES,
  WORK_ITEM_STATUSES,
} from '@cornerstone/shared';
import type { CostLineState } from '../CostLineTable/costLineState.js';
import { COST_LINE_STATES } from '../CostLineTable/costLineState.js';
import type {
  BackupOrigin,
  BackupRunOutcome,
  IntegrationStatus,
} from '../../lib/integrationStatus.js';
import {
  BACKUP_ORIGINS,
  BACKUP_RUN_OUTCOMES,
  INTEGRATION_STATUSES,
} from '../../lib/integrationStatus.js';
import type { UserAccountStatus } from '../../lib/userAccountStatus.js';
import { USER_ACCOUNT_STATUSES } from '../../lib/userAccountStatus.js';
import type { ApiTokenStatus } from '../../lib/apiTokenStatus.js';
import { API_TOKEN_STATUSES } from '../../lib/apiTokenStatus.js';
import type { OAuthClientStatus } from '../../lib/oauthClientStatus.js';
import { OAUTH_CLIENT_STATUSES } from '../../lib/oauthClientStatus.js';
import type { ScheduleSignalState, ShownScheduleSignal } from '../../lib/scheduleDates.js';
import { I18N_UNION_KEYS } from '../../i18n/unionKeys.js';
import { diaryEntryTypeLabelKey } from '../../lib/diaryEntryTypeLabel.js';
import type { BadgeVariant } from './Badge.js';
import badgeStyles from './Badge.module.css';

/** Minimal t() shape: works with useTranslation().t and i18n.getFixedT(). */
export type StatusLabelT = (key: string, options: { ns: string; days?: number }) => string;

/** Decorative check mark for the Submitted chip (aria-hidden; the label is the accessible name). */
export function CheckIcon(): ReactNode {
  return (
    <svg
      className={badgeStyles.icon}
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
      data-testid="badge-check-icon"
    >
      <path
        d="M2.5 6.5 5 9l4.5-5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const INVOICE_STATUS_CLASS: Record<InvoiceStatus, string> = {
  pending: badgeStyles.pending!,
  paid: badgeStyles.paid!,
  claimed: badgeStyles.claimed!,
  quotation: badgeStyles.offer!,
};

/** Cost line state chips reuse the invoice chip colours, so an Offered line looks like its offer. */
const COST_LINE_STATE_CLASS: Record<CostLineState, string> = {
  estimate: badgeStyles.notStarted!,
  offered: badgeStyles.offer!,
  invoiced: badgeStyles.pending!,
  paid: badgeStyles.paid!,
  submitted: badgeStyles.claimed!,
};

const INTEGRATION_STATUS_CLASS: Record<IntegrationStatus, string> = {
  connected: badgeStyles.success!,
  on: badgeStyles.success!,
  unreachable: badgeStyles.warning!,
  off: badgeStyles.info!,
  notSetUp: badgeStyles.info!,
};

const BACKUP_RUN_CLASS: Record<BackupRunOutcome, string> = {
  succeeded: badgeStyles.success!,
  failed: badgeStyles.error!,
};

const BACKUP_ORIGIN_CLASS: Record<BackupOrigin, string> = {
  uploaded: badgeStyles.info!,
};

const USER_ACCOUNT_STATUS_CLASS: Record<UserAccountStatus, string> = {
  active: badgeStyles.userActive!,
  locked: badgeStyles.warning!,
  deactivated: badgeStyles.userDeactivated!,
};

const TASK_STATUS_CLASS: Record<WorkItemStatus, string> = {
  not_started: badgeStyles.notStarted!,
  in_progress: badgeStyles.inProgress!,
  completed: badgeStyles.completed!,
};

const PURCHASE_STATUS_CLASS: Record<HouseholdItemStatus, string> = {
  planned: badgeStyles.planned!,
  purchased: badgeStyles.purchased!,
  scheduled: badgeStyles.scheduled!,
  arrived: badgeStyles.arrived!,
};

const MILESTONE_STATUS_CLASS: Record<MilestoneDisplayStatus, string> = {
  upcoming: badgeStyles.milestoneUpcoming!,
  late: badgeStyles.milestoneLate!,
  early: badgeStyles.milestoneEarly!,
  reached: badgeStyles.milestoneReached!,
};

const GRANT_STATUS_CLASS: Record<SubsidyApplicationStatus, string> = {
  eligible: badgeStyles.grantEligible!,
  applied: badgeStyles.grantApplied!,
  approved: badgeStyles.grantApproved!,
  received: badgeStyles.grantReceived!,
  rejected: badgeStyles.grantRejected!,
};

const FUNDING_SOURCE_STATUS_CLASS: Record<BudgetSourceStatus, string> = {
  active: badgeStyles.fundingActive!,
  exhausted: badgeStyles.fundingExhausted!,
  closed: badgeStyles.fundingClosed!,
};

const DEFECT_STATUS_CLASS: Record<DiaryIssueResolution, string> = {
  open: badgeStyles.defectOpen!,
  in_progress: badgeStyles.defectInProgress!,
  resolved: badgeStyles.defectFixed!,
};

const DIARY_TYPE_CLASS: Record<DiaryEntryType, string> = {
  daily_log: badgeStyles.diaryDailyLog!,
  site_visit: badgeStyles.diarySiteVisit!,
  delivery: badgeStyles.diaryDelivery!,
  issue: badgeStyles.diaryIssue!,
  general_note: badgeStyles.diaryGeneralNote!,
  work_item_status: badgeStyles.diaryAutomatic!,
  invoice_status: badgeStyles.diaryAutomatic!,
  invoice_created: badgeStyles.diaryAutomatic!,
  milestone_delay: badgeStyles.diaryAutomatic!,
  budget_breach: badgeStyles.diaryAutomatic!,
  auto_reschedule: badgeStyles.diaryAutomatic!,
  subsidy_status: badgeStyles.diaryAutomatic!,
};

const DIARY_OUTCOME_CLASS: Record<DiaryInspectionOutcome, string> = {
  pass: badgeStyles.pass!,
  fail: badgeStyles.fail!,
  conditional: badgeStyles.conditional!,
};

const DIARY_SEVERITY_CLASS: Record<DiaryIssueSeverity, string> = {
  low: badgeStyles.low!,
  medium: badgeStyles.medium!,
  high: badgeStyles.high!,
  critical: badgeStyles.critical!,
};

const termSet = I18N_UNION_KEYS.termHintDefinition;

export function buildInvoiceStatusVariants(t: StatusLabelT): Record<InvoiceStatus, BadgeVariant> {
  const set = I18N_UNION_KEYS.statusVocabularyInvoice;
  const result = {} as Record<InvoiceStatus, BadgeVariant>;
  for (const status of INVOICE_STATUSES) {
    const variant: BadgeVariant = {
      label: t(set.key(status), { ns: set.ns }),
      className: INVOICE_STATUS_CLASS[status],
    };
    if (status === 'claimed') {
      variant.icon = <CheckIcon />;
      variant.title = t(termSet.key('submitted'), { ns: termSet.ns });
    }
    result[status] = variant;
  }
  return result;
}

export function buildCostLineStateVariants(t: StatusLabelT): Record<CostLineState, BadgeVariant> {
  const set = I18N_UNION_KEYS.statusVocabularyCostLine;
  const result = {} as Record<CostLineState, BadgeVariant>;
  for (const state of COST_LINE_STATES) {
    const variant: BadgeVariant = {
      label: t(set.key(state), { ns: set.ns }),
      className: COST_LINE_STATE_CLASS[state],
    };
    if (state === 'submitted') {
      variant.icon = <CheckIcon />;
      variant.title = t(termSet.key('submitted'), { ns: termSet.ns });
    }
    result[state] = variant;
  }
  return result;
}

export function buildProgressPaymentStatusVariants(
  t: StatusLabelT,
): Record<InvoiceDepositStatus, BadgeVariant> {
  const set = I18N_UNION_KEYS.statusVocabularyProgressPayment;
  const result = {} as Record<InvoiceDepositStatus, BadgeVariant>;
  for (const status of INVOICE_DEPOSIT_STATUSES) {
    const variant: BadgeVariant = {
      label: t(set.key(status), { ns: set.ns }),
      className: INVOICE_STATUS_CLASS[status],
    };
    if (status === 'claimed') {
      variant.icon = <CheckIcon />;
      variant.title = t(termSet.key('submitted'), { ns: termSet.ns });
    }
    result[status] = variant;
  }
  return result;
}

export function buildIntegrationStatusVariants(
  t: StatusLabelT,
): Record<IntegrationStatus, BadgeVariant> {
  const set = I18N_UNION_KEYS.integrationStatus;
  const result = {} as Record<IntegrationStatus, BadgeVariant>;
  for (const status of INTEGRATION_STATUSES) {
    result[status] = {
      label: t(set.key(status), { ns: set.ns }),
      className: INTEGRATION_STATUS_CLASS[status],
    };
  }
  return result;
}

export function buildBackupRunVariants(t: StatusLabelT): Record<BackupRunOutcome, BadgeVariant> {
  const set = I18N_UNION_KEYS.backupRun;
  const result = {} as Record<BackupRunOutcome, BadgeVariant>;
  for (const outcome of BACKUP_RUN_OUTCOMES) {
    result[outcome] = {
      label: t(set.key(outcome), { ns: set.ns }),
      className: BACKUP_RUN_CLASS[outcome],
    };
  }
  return result;
}

export function buildBackupOriginVariants(t: StatusLabelT): Record<BackupOrigin, BadgeVariant> {
  const set = I18N_UNION_KEYS.backupOrigin;
  const result = {} as Record<BackupOrigin, BadgeVariant>;
  for (const origin of BACKUP_ORIGINS) {
    result[origin] = {
      label: t(set.key(origin), { ns: set.ns }),
      className: BACKUP_ORIGIN_CLASS[origin],
    };
  }
  return result;
}

export function buildUserAccountStatusVariants(
  t: StatusLabelT,
): Record<UserAccountStatus, BadgeVariant> {
  const set = I18N_UNION_KEYS.userAccountStatus;
  const result = {} as Record<UserAccountStatus, BadgeVariant>;
  for (const status of USER_ACCOUNT_STATUSES) {
    result[status] = {
      label: t(set.key(status), { ns: set.ns }),
      className: USER_ACCOUNT_STATUS_CLASS[status],
    };
  }
  return result;
}

const API_TOKEN_STATUS_CLASS: Record<ApiTokenStatus, string> = {
  expired: badgeStyles.warning!,
};

export function buildApiTokenStatusVariants(t: StatusLabelT): Record<ApiTokenStatus, BadgeVariant> {
  const set = I18N_UNION_KEYS.apiTokenStatus;
  const result = {} as Record<ApiTokenStatus, BadgeVariant>;
  for (const status of API_TOKEN_STATUSES) {
    result[status] = {
      label: t(set.key(status), { ns: set.ns }),
      className: API_TOKEN_STATUS_CLASS[status],
    };
  }
  return result;
}

const OAUTH_CLIENT_STATUS_CLASS: Record<OAuthClientStatus, string> = {
  unverified: badgeStyles.warning!,
};

export function buildOAuthClientStatusVariants(
  t: StatusLabelT,
): Record<OAuthClientStatus, BadgeVariant> {
  const set = I18N_UNION_KEYS.oauthClientStatus;
  const result = {} as Record<OAuthClientStatus, BadgeVariant>;
  for (const status of OAUTH_CLIENT_STATUSES) {
    result[status] = {
      label: t(set.key(status), { ns: set.ns }),
      className: OAUTH_CLIENT_STATUS_CLASS[status],
    };
  }
  return result;
}

export function buildTaskStatusVariants(t: StatusLabelT): Record<WorkItemStatus, BadgeVariant> {
  const set = I18N_UNION_KEYS.statusVocabularyTask;
  const result = {} as Record<WorkItemStatus, BadgeVariant>;
  for (const status of WORK_ITEM_STATUSES) {
    result[status] = {
      label: t(set.key(status), { ns: set.ns }),
      className: TASK_STATUS_CLASS[status],
    };
  }
  return result;
}

export function buildPurchaseStatusVariants(
  t: StatusLabelT,
): Record<HouseholdItemStatus, BadgeVariant> {
  const set = I18N_UNION_KEYS.statusVocabularyPurchase;
  const result = {} as Record<HouseholdItemStatus, BadgeVariant>;
  for (const status of HOUSEHOLD_ITEM_STATUSES) {
    result[status] = {
      label: t(set.key(status), { ns: set.ns }),
      className: PURCHASE_STATUS_CLASS[status],
    };
  }
  return result;
}

/**
 * Milestone display-status chips. The label is the bare word; late/early words carry a day
 * count, so callers with a milestone should take the label from milestoneStatusLabel().
 */
export function buildMilestoneStatusVariants(
  t: StatusLabelT,
): Record<MilestoneDisplayStatus, BadgeVariant> {
  const set = I18N_UNION_KEYS.statusVocabularyMilestone;
  const result = {} as Record<MilestoneDisplayStatus, BadgeVariant>;
  for (const status of MILESTONE_DISPLAY_STATUSES) {
    result[status] = {
      label: t(set.key(status), { ns: set.ns, days: 0 }),
      className: MILESTONE_STATUS_CLASS[status],
      ...(status === 'late' ? { title: t(termSet.key('late'), { ns: termSet.ns }) } : {}),
    };
  }
  return result;
}

/** Schedule-signal chips: Late (with day count) and Held up. 'critical' is out of scope here. */
export function buildScheduleSignalVariants(
  t: StatusLabelT,
  lateDays: number,
): Record<ShownScheduleSignal, BadgeVariant> {
  const set = I18N_UNION_KEYS.statusVocabularyScheduleSignal;
  return {
    late: {
      label: t(set.key('late'), { ns: set.ns, days: lateDays }),
      className: badgeStyles.scheduleAtRisk!,
      title: t(termSet.key('late'), { ns: termSet.ns }),
    },
    held_up: {
      label: t(set.key('held_up'), { ns: set.ns }),
      className: badgeStyles.scheduleWarning!,
      title: t(termSet.key('heldUp'), { ns: termSet.ns }),
    },
  };
}

/** Props that make every surface render the same signal chip. */
export function scheduleSignalBadgeProps(
  state: ScheduleSignalState,
  variantsFor: (days: number) => Record<ShownScheduleSignal, BadgeVariant>,
): { variants: Record<ShownScheduleSignal, BadgeVariant>; value: ShownScheduleSignal } {
  return {
    variants: variantsFor(state.signal === 'late' ? state.days : 0),
    value: state.signal,
  };
}

export function buildRefundVariants(t: StatusLabelT): { refund: BadgeVariant } {
  const set = I18N_UNION_KEYS.depositEntryType;
  return {
    refund: { label: t(set.key('refund'), { ns: set.ns }), className: badgeStyles.refund! },
  };
}

export function buildGrantStatusVariants(
  t: StatusLabelT,
): Record<SubsidyApplicationStatus, BadgeVariant> {
  const set = I18N_UNION_KEYS.statusVocabularyGrant;
  const result = {} as Record<SubsidyApplicationStatus, BadgeVariant>;
  for (const status of SUBSIDY_APPLICATION_STATUSES) {
    result[status] = {
      label: t(set.key(status), { ns: set.ns }),
      className: GRANT_STATUS_CLASS[status],
    };
  }
  return result;
}

export function buildFundingSourceStatusVariants(
  t: StatusLabelT,
): Record<BudgetSourceStatus, BadgeVariant> {
  const set = I18N_UNION_KEYS.statusVocabularyFundingSource;
  const result = {} as Record<BudgetSourceStatus, BadgeVariant>;
  for (const status of BUDGET_SOURCE_STATUSES) {
    result[status] = {
      label: t(set.key(status), { ns: set.ns }),
      className: FUNDING_SOURCE_STATUS_CLASS[status],
    };
  }
  return result;
}

export function buildDefectStatusVariants(
  t: StatusLabelT,
): Record<DiaryIssueResolution, BadgeVariant> {
  const set = I18N_UNION_KEYS.statusVocabularyDefect;
  const result = {} as Record<DiaryIssueResolution, BadgeVariant>;
  for (const status of DIARY_ISSUE_RESOLUTIONS) {
    result[status] = {
      label: t(set.key(status), { ns: set.ns }),
      className: DEFECT_STATUS_CLASS[status],
    };
  }
  return result;
}

/** Diary entry type chips: manual types use the canonical words, automatic ones the diary words. */
export function buildDiaryTypeVariants(t: StatusLabelT): Record<DiaryEntryType, BadgeVariant> {
  const result = {} as Record<DiaryEntryType, BadgeVariant>;
  for (const type of DIARY_ENTRY_TYPES) {
    const { ns, key } = diaryEntryTypeLabelKey(type);
    result[type] = { label: t(key, { ns }), className: DIARY_TYPE_CLASS[type] };
  }
  return result;
}

/** Diary entry status chips: a draft is the only one shown on a row. */
export function buildDiaryStatusVariants(t: StatusLabelT): { draft: BadgeVariant } {
  return {
    draft: { label: t('draft.badgeLabel', { ns: 'diary' }), className: badgeStyles.draft! },
  };
}

export function buildDiaryOutcomeVariants(
  t: StatusLabelT,
): Record<DiaryInspectionOutcome, BadgeVariant> {
  const set = I18N_UNION_KEYS.diaryOutcome;
  const result = {} as Record<DiaryInspectionOutcome, BadgeVariant>;
  for (const outcome of DIARY_INSPECTION_OUTCOMES) {
    result[outcome] = {
      label: t(set.key(outcome), { ns: set.ns }),
      className: DIARY_OUTCOME_CLASS[outcome],
    };
  }
  return result;
}

export function buildDiarySeverityVariants(
  t: StatusLabelT,
): Record<DiaryIssueSeverity, BadgeVariant> {
  const set = I18N_UNION_KEYS.diarySeverity;
  const result = {} as Record<DiaryIssueSeverity, BadgeVariant>;
  for (const severity of DIARY_ISSUE_SEVERITIES) {
    result[severity] = {
      label: t(set.key(severity), { ns: set.ns }),
      className: DIARY_SEVERITY_CLASS[severity],
    };
  }
  return result;
}

// ── Attention tiers, critical-line levels, budget verdict, critical signal (#2230) ──────────

/** Decorative 14 px glyph (aria-hidden, currentColor); the label is the accessible name. */
function GlyphIcon({ children }: { children: ReactNode }): ReactNode {
  return (
    <svg
      className={badgeStyles.icon}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** Clock with an exclamation mark. */
function ClockAlertIcon(): ReactNode {
  return (
    <GlyphIcon>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.5v4" />
      <path d="M8 11v.01" />
    </GlyphIcon>
  );
}

/** Exclamation mark in a circle. */
function AlertCircleIcon(): ReactNode {
  return (
    <GlyphIcon>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 4.75v3.75" />
      <path d="M8 10.9v.01" />
    </GlyphIcon>
  );
}

/** Plain clock. */
function ClockIcon(): ReactNode {
  return (
    <GlyphIcon>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 4.5V8l2.25 1.5" />
    </GlyphIcon>
  );
}

/** Arrow up out of a tray. */
function TrayUpIcon(): ReactNode {
  return (
    <GlyphIcon>
      <path d="M2.5 10v2.5h11V10" />
      <path d="M8 10V3" />
      <path d="M5.25 5.5 8 2.75l2.75 2.75" />
    </GlyphIcon>
  );
}

/** Flag. */
function FlagIcon(): ReactNode {
  return (
    <GlyphIcon>
      <path d="M3.5 14V2.5" />
      <path d="M3.5 3h8l-1.75 2.75L11.5 8.5h-8" />
    </GlyphIcon>
  );
}

/** Three dots. */
function DotsIcon(): ReactNode {
  return (
    <GlyphIcon>
      <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2.5" />
    </GlyphIcon>
  );
}

const ATTENTION_TIER_CLASS: Record<AttentionTier, string> = {
  late: badgeStyles.attentionRed!,
  overdue: badgeStyles.attentionRed!,
  due: badgeStyles.attentionAmber!,
  ready: badgeStyles.attentionAmber!,
  follow_up: badgeStyles.attentionAmber!,
  tidy: badgeStyles.attentionTidy!,
};

const ATTENTION_TIER_ICON: Record<AttentionTier, () => ReactNode> = {
  late: ClockAlertIcon,
  overdue: AlertCircleIcon,
  due: ClockIcon,
  ready: TrayUpIcon,
  follow_up: FlagIcon,
  tidy: DotsIcon,
};

export function buildAttentionTierVariants(t: StatusLabelT): Record<AttentionTier, BadgeVariant> {
  const set = I18N_UNION_KEYS.attentionTier;
  const result = {} as Record<AttentionTier, BadgeVariant>;
  for (const tier of ATTENTION_TIERS) {
    const Icon = ATTENTION_TIER_ICON[tier];
    result[tier] = {
      label: t(set.key(tier), { ns: set.ns }),
      className: ATTENTION_TIER_CLASS[tier],
      icon: <Icon />,
    };
  }
  return result;
}

const CRITICAL_LINE_CLASS: Record<CriticalLineLevel, string> = {
  on_track: badgeStyles.criticalOnTrack!,
  warning: badgeStyles.attentionAmber!,
  critical: badgeStyles.attentionRed!,
  overdue: badgeStyles.attentionRed!,
};

const CRITICAL_LINE_ICON: Record<CriticalLineLevel, () => ReactNode> = {
  on_track: CheckIcon,
  warning: ClockIcon,
  critical: ClockAlertIcon,
  overdue: AlertCircleIcon,
};

export function buildCriticalLineVariants(
  t: StatusLabelT,
): Record<CriticalLineLevel, BadgeVariant> {
  const set = I18N_UNION_KEYS.criticalLineLevel;
  const result = {} as Record<CriticalLineLevel, BadgeVariant>;
  for (const level of CRITICAL_LINE_LEVELS) {
    const Icon = CRITICAL_LINE_ICON[level];
    result[level] = {
      label: t(set.key(level), { ns: set.ns }),
      className: CRITICAL_LINE_CLASS[level],
      icon: <Icon />,
    };
  }
  return result;
}

const BUDGET_VERDICT_CLASS: Record<BudgetVerdict, string> = {
  on_budget: badgeStyles.verdictOnBudget!,
  over_budget: badgeStyles.verdictOverBudget!,
};

/** Left to spend verdict chips. "Tight" does not exist: only On budget and Over budget. */
export function buildBudgetVerdictVariants(t: StatusLabelT): Record<BudgetVerdict, BadgeVariant> {
  const set = I18N_UNION_KEYS.statusVocabularyBudgetVerdict;
  const result = {} as Record<BudgetVerdict, BadgeVariant>;
  for (const verdict of BUDGET_VERDICTS) {
    result[verdict] = {
      label: t(set.key(verdict), { ns: set.ns }),
      className: BUDGET_VERDICT_CLASS[verdict],
    };
  }
  return result;
}

/** The "Critical" schedule-signal chip (the one signal `buildScheduleSignalVariants` leaves out). */
export function buildCriticalSignalVariant(t: StatusLabelT): { critical: BadgeVariant } {
  const set = I18N_UNION_KEYS.statusVocabularyScheduleSignal;
  return {
    critical: {
      label: t(set.key('critical'), { ns: set.ns }),
      className: badgeStyles.scheduleCritical!,
      title: t(termSet.key('critical'), { ns: termSet.ns }),
    },
  };
}
