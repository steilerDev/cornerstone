import { describe, it, expect } from '@jest/globals';
import {
  ATTACHMENT_TYPES,
  DOCUMENT_LINK_ENTITY_TYPES,
  TASK_TIME_WINDOWS,
  SEARCH_MATCHED_FIELDS,
  SEARCH_RESULT_TYPES,
  DEFECT_STATUS_ACTIONS,
  DELETE_IMPACT_KINDS,
  FUNDING_SOURCE_STATUS_ACTIONS,
  GRANT_STATUS_ACTIONS,
  INVOICE_STATUS_ACTIONS,
  MILESTONE_STATUS_ACTIONS,
  PROGRESS_PAYMENT_STATUS_ACTIONS,
  PURCHASE_STATUS_ACTIONS,
  TASK_STATUS_ACTIONS,
  BUDGET_SOURCE_STATUSES,
  BUDGET_SOURCE_TYPES,
  BUDGET_VERDICTS,
  AUTOMATIC_DIARY_ENTRY_TYPES,
  DIARY_ISSUE_RESOLUTIONS,
  GRANT_ITEM_TYPES,
  HOUSEHOLD_ITEM_STATUSES,
  INVOICE_DEPOSIT_STATUSES,
  INVOICE_STATUSES,
  MANUAL_DIARY_ENTRY_TYPES,
  MILESTONE_DISPLAY_STATUSES,
  SCHEDULE_SIGNALS,
  SOURCE_REPORT_TYPES,
  SUBSIDY_APPLICATION_STATUSES,
  WORK_ITEM_STATUSES,
} from '@cornerstone/shared';
import { ANNOTATION_COLOR_NAMES } from '../components/photos/PhotoAnnotator/annotationConstants.js';
import { TERM_HINT_TERMS } from '../lib/termHints.js';
import { ENTITY_CREATE_KINDS, WHO_KINDS } from '../components/EntityPicker/entityPickerKinds.js';
import { INVOICE_FORM_KINDS } from '../objectForms/invoiceCreateContext.js';
import { CREATE_MENU_ENTRY_IDS } from '../navigation/createEntries.js';
import enBudget from './en/budget.json';
import enDocuments from './en/documents.json';
import enDiary from './en/diary.json';
import enHouseholdItems from './en/householdItems.json';
import enAuth from './en/auth.json';
import enCommon from './en/common.json';
import enHistory from './en/history.json';
import enHome from './en/home.json';
import enCostLines from './en/costLines.json';
import enWorkItems from './en/workItems.json';
import enSchedule from './en/schedule.json';
import enPhotoAnnotator from './en/photoAnnotator.json';
import deBudget from './de/budget.json';
import deDocuments from './de/documents.json';
import deDiary from './de/diary.json';
import deHouseholdItems from './de/householdItems.json';
import deAuth from './de/auth.json';
import deCommon from './de/common.json';
import deHistory from './de/history.json';
import deHome from './de/home.json';
import deCostLines from './de/costLines.json';
import deWorkItems from './de/workItems.json';
import deSchedule from './de/schedule.json';
import dePhotoAnnotator from './de/photoAnnotator.json';
import { I18N_UNION_KEYS } from './unionKeys.js';
import type { UnionKeyNamespace, UnionKeySet } from './unionKeys.js';

// Adding a namespace to UnionKeyNamespace without extending this table fails tsc.
const LOCALE_JSON: Record<UnionKeyNamespace, Record<'en' | 'de', Record<string, unknown>>> = {
  budget: { en: enBudget, de: deBudget },
  documents: { en: enDocuments, de: deDocuments },
  diary: { en: enDiary, de: deDiary },
  householdItems: { en: enHouseholdItems, de: deHouseholdItems },
  auth: { en: enAuth, de: deAuth },
  common: { en: enCommon, de: deCommon },
  history: { en: enHistory, de: deHistory },
  home: { en: enHome, de: deHome },
  workItems: { en: enWorkItems, de: deWorkItems },
  costLines: { en: enCostLines, de: deCostLines },
  schedule: { en: enSchedule, de: deSchedule },
  photoAnnotator: { en: enPhotoAnnotator, de: dePhotoAnnotator },
};

/** Keys whose dot-path does not resolve to a NON-EMPTY STRING leaf (object node or '' = missing). */
function missingKeys(set: UnionKeySet<string>, json: Record<string, unknown>): string[] {
  return set.members
    .map((member) => set.key(member))
    .filter((fullKey) => {
      let node: unknown = json;
      for (const segment of fullKey.split('.')) {
        if (typeof node !== 'object' || node === null) return true;
        node = (node as Record<string, unknown>)[segment];
      }
      return typeof node !== 'string' || node === '';
    });
}

// No `as` cast: compiling proves the method-shorthand typing lets the registry be iterated.
const SETS: UnionKeySet<string>[] = Object.values(I18N_UNION_KEYS);

describe('I18N_UNION_KEYS locale parity (#2029 AC5)', () => {
  const cases = Object.entries(I18N_UNION_KEYS).flatMap(([name, set]) =>
    (['en', 'de'] as const).map((locale) => [name, locale, set] as const),
  );

  it.each(cases)('%s has a non-empty translation for every member in %s', (_name, locale, set) => {
    expect(missingKeys(set, LOCALE_JSON[set.ns][locale])).toEqual([]);
  });

  it('iterates all 91 registered sets', () => {
    expect(SETS).toHaveLength(91);
  });
});

describe('missingKeys guard can fail', () => {
  it('reports a member with no translation key', () => {
    const fake: UnionKeySet<string> = {
      ns: 'budget',
      prefix: 'sourceReports.table.title',
      members: ['claim', 'bogus-member'],
      key: (m) => `sourceReports.table.title.${m}`,
    };
    expect(missingKeys(fake, enBudget)).toEqual(['sourceReports.table.title.bogus-member']);
  });

  it('reports a path that resolves to an object node rather than a string', () => {
    const fake: UnionKeySet<string> = {
      ns: 'budget',
      prefix: 'sourceReports',
      members: ['table'],
      key: (m) => `sourceReports.${m}`,
    };
    expect(missingKeys(fake, enBudget)).toEqual(['sourceReports.table']);
  });

  it('reports an empty-string leaf', () => {
    const fake: UnionKeySet<string> = {
      ns: 'budget',
      prefix: 'a',
      members: ['b'],
      key: (m) => `a.${m}`,
    };
    expect(missingKeys(fake, { a: { b: '' } })).toEqual(['a.b']);
  });

  it('reports a path that runs through a string before the leaf', () => {
    const fake: UnionKeySet<string> = {
      ns: 'budget',
      prefix: 'a',
      members: ['b.c'],
      key: (m) => `a.${m}`,
    };
    expect(missingKeys(fake, { a: { b: 'text' } })).toEqual(['a.b.c']);
  });
});

describe('I18N_UNION_KEYS registry', () => {
  it('iterates the shared runtime tuples by reference', () => {
    expect(I18N_UNION_KEYS.reportTitle.members).toBe(SOURCE_REPORT_TYPES);
    expect(I18N_UNION_KEYS.reportCoverLetterSubject.members).toBe(SOURCE_REPORT_TYPES);
    expect(I18N_UNION_KEYS.reportCoverLetterBody.members).toBe(SOURCE_REPORT_TYPES);
    expect(I18N_UNION_KEYS.reportSourceType.members).toBe(BUDGET_SOURCE_TYPES);
    expect(I18N_UNION_KEYS.reportAttachmentType.members).toBe(ATTACHMENT_TYPES);
    expect(I18N_UNION_KEYS.documentAttachmentType.members).toBe(ATTACHMENT_TYPES);
    expect(I18N_UNION_KEYS.diaryAutomaticEntryType.members).toBe(AUTOMATIC_DIARY_ENTRY_TYPES);
    expect(I18N_UNION_KEYS.documentLinkKind.members).toBe(DOCUMENT_LINK_ENTITY_TYPES);
  });

  it('pins namespaces and literal key shapes', () => {
    expect(I18N_UNION_KEYS.reportTitle.ns).toBe('budget');
    expect(I18N_UNION_KEYS.documentAttachmentType.ns).toBe('documents');
    expect(I18N_UNION_KEYS.diaryAutomaticEntryType.ns).toBe('diary');
    expect(I18N_UNION_KEYS.diaryAutomaticEntryType.key('work_item_status')).toBe(
      'entryTypes.work_item_status',
    );
    expect(I18N_UNION_KEYS.statusVocabularyInvoice.key('claimed')).toBe(
      'statusVocabulary.invoice.claimed',
    );
    expect(I18N_UNION_KEYS.reportCoverLetterBody.key('proof-of-funds')).toBe(
      'sourceReports.coverLetter.body.proof-of-funds',
    );
    expect(I18N_UNION_KEYS.documentAttachmentType.key('deposit')).toBe(
      'documentCard.attachmentType.deposit',
    );
    expect(I18N_UNION_KEYS.documentLinkKind.ns).toBe('documents');
    expect(I18N_UNION_KEYS.documentLinkKind.key('subsidy_program')).toBe(
      'sheet.kind.subsidy_program',
    );
  });

  it('pins the term-hint sets (#2258)', () => {
    expect(I18N_UNION_KEYS.termHintTerm.ns).toBe('common');
    expect(I18N_UNION_KEYS.termHintTerm.members).toBe(TERM_HINT_TERMS);
    expect(I18N_UNION_KEYS.termHintDefinition.members).toBe(TERM_HINT_TERMS);
    expect(I18N_UNION_KEYS.termHintTerm.key('late')).toBe('termHint.term.late');
    expect(I18N_UNION_KEYS.termHintDefinition.key('heldUp')).toBe('termHint.definition.heldUp');
  });

  it('registers the sets in declaration order', () => {
    expect(Object.keys(I18N_UNION_KEYS)).toEqual([
      'termHintTerm',
      'termHintDefinition',
      'reportTitle',
      'reportCoverLetterSubject',
      'reportCoverLetterBody',
      'reportSourceType',
      'reportAttachmentType',
      'documentAttachmentType',
      'documentLinkKind',
      'reportUseCase',
      'reportUseCaseHelper',
      'depositEntryType',
      'confidenceLevel',
      'reportSkipReason',
      'diarySourceType',
      'diaryWeather',
      'diaryOutcome',
      'diarySeverity',
      'historyEventType',
      'historyObjectType',
      'oidcLoginError',
      'statusVocabularyInvoice',
      'statusVocabularyCostLine',
      'costLineBasis',
      'breakdownView',
      'breakdownPayment',
      'breakdownEstimate',
      'costLineEmptyBodyDocument',
      'costLineRemoveFromDocument',
      'costLineSplitLabel',
      'statusVocabularyProgressPayment',
      'statusVocabularyTask',
      'statusVocabularyScheduleSignal',
      'statusVocabularyPurchase',
      'statusVocabularyMilestone',
      'statusVocabularyGrant',
      'statusVocabularyFundingSource',
      'statusVocabularyDefect',
      'statusVocabularyBudgetVerdict',
      'statusVocabularyDiaryType',
      'statusActionTask',
      'statusActionPurchase',
      'statusActionMilestone',
      'statusActionInvoice',
      'statusActionProgressPayment',
      'statusActionGrant',
      'statusActionFundingSource',
      'statusActionDefect',
      'deleteImpactKind',
      'diaryAutomaticEntryType',
      'searchResultGroup',
      'searchMatchedField',
      'integrationStatus',
      'backupRun',
      'backupOrigin',
      'userAccountStatus',
      'apiTokenStatus',
      'oauthClientStatus',
      'oauthScope',
      'oauthScopeDescription',
      'oauthConsentErrorTitle',
      'oauthConsentErrorText',
      'apiTokenExpiry',
      'createMenuEntry',
      'quickLogMode',
      'whoGroup',
      'whoKind',
      'invoiceFormTitle',
      'invoiceFormAdded',
      'fundingSourceType',
      'grantItemType',
      'entityPickerNew',
      'objectTab',
      'documentLinkEntity',
      'documentLinkEmptyBody',
      'attentionTier',
      'taskTimeWindow',
      'criticalLineLevel',
      'attentionAction',
      'attentionKind',
      'homeSection',
      'homeSetupStep',
      'homeSetupHint',
      'homeAgendaKind',
      'scheduleShowItem',
      'scheduleGroup',
      'schedulePhoneView',
      'scheduleOpenSubject',
      'scheduleWaitsForRelation',
      'scheduleHoldsUpRelation',
      'annotationColor',
    ]);
  });

  it('builds the #2260 annotation colour keys from the colour name tuple', () => {
    const set = I18N_UNION_KEYS.annotationColor;
    expect(set.members).toBe(ANNOTATION_COLOR_NAMES);
    expect(set.ns).toBe('photoAnnotator');
    expect(set.key('red')).toBe('color.red');
  });

  it('builds the #2235 cost line keys from their tuples', () => {
    const sets = I18N_UNION_KEYS;
    expect(sets.statusVocabularyCostLine.ns).toBe('common');
    expect(sets.statusVocabularyCostLine.members).toEqual([
      'estimate',
      'offered',
      'invoiced',
      'paid',
      'submitted',
    ]);
    expect(sets.statusVocabularyCostLine.key('offered')).toBe('statusVocabulary.costLine.offered');
    expect(sets.costLineBasis.ns).toBe('costLines');
    expect(sets.costLineBasis.members).toEqual([
      'own_estimate',
      'professional_estimate',
      'quote',
      'invoice',
    ]);
    expect(sets.costLineBasis.key('quote')).toBe('basis.quote');
    for (const set of [
      sets.costLineEmptyBodyDocument,
      sets.costLineRemoveFromDocument,
      sets.costLineSplitLabel,
    ]) {
      expect(set.ns).toBe('costLines');
      expect(set.members).toEqual(['offer', 'invoice']);
    }
    expect(sets.costLineEmptyBodyDocument.key('offer')).toBe('section.emptyBodyDocument.offer');
    expect(sets.costLineSplitLabel.key('invoice')).toBe('table.splitLabel.invoice');
    // The confirm-dialog lead was retired with the Undo toast (#2236).
    expect(Object.keys(sets)).not.toContain('costLineRemoveLeadNoTarget');
  });

  it('builds the #2236 entity picker keys from their tuples', () => {
    const sets = I18N_UNION_KEYS;
    expect(sets.whoGroup.ns).toBe('common');
    expect(sets.whoGroup.members).toBe(WHO_KINDS);
    expect(sets.whoGroup.members).toEqual(['company', 'member']);
    expect(sets.whoGroup.key('company')).toBe('entityPicker.who.group.company');
    expect(sets.whoGroup.key('member')).toBe('entityPicker.who.group.member');
    expect(sets.whoKind.ns).toBe('common');
    expect(sets.whoKind.members).toBe(WHO_KINDS);
    expect(sets.whoKind.key('member')).toBe('entityPicker.who.kind.member');
    expect(sets.entityPickerNew.ns).toBe('common');
    expect(sets.entityPickerNew.members).toBe(ENTITY_CREATE_KINDS);
    expect(sets.entityPickerNew.members).toEqual(['area', 'orientation', 'trade', 'category']);
    expect(sets.entityPickerNew.key('trade')).toBe('entityPicker.new.trade');
    expect(sets.entityPickerNew.key('category')).toBe('entityPicker.new.category');
  });

  it('builds the #2241 invoice form keys from the invoice kinds tuple', () => {
    const sets = I18N_UNION_KEYS;
    expect(sets.invoiceFormTitle.ns).toBe('budget');
    expect(sets.invoiceFormTitle.members).toBe(INVOICE_FORM_KINDS);
    expect(sets.invoiceFormTitle.members).toEqual(['invoice', 'offer']);
    expect(sets.invoiceFormTitle.key('offer')).toBe('invoiceForm.title.offer');
    expect(sets.invoiceFormAdded.ns).toBe('budget');
    expect(sets.invoiceFormAdded.members).toBe(INVOICE_FORM_KINDS);
    expect(sets.invoiceFormAdded.key('invoice')).toBe('invoiceForm.added.invoice');
  });

  it('builds the #2242 funding source type and covered-item keys from their tuples', () => {
    const sets = I18N_UNION_KEYS;
    expect(sets.fundingSourceType.ns).toBe('budget');
    expect(sets.fundingSourceType.members).toBe(BUDGET_SOURCE_TYPES);
    expect(sets.fundingSourceType.key('discretionary')).toBe('financing.sourceType.discretionary');
    expect(sets.grantItemType.ns).toBe('budget');
    expect(sets.grantItemType.members).toBe(GRANT_ITEM_TYPES);
    expect(sets.grantItemType.key('household_item')).toBe('financing.itemKind.household_item');
  });

  it('builds the #2245 Tasks list time-window keys from their tuple', () => {
    expect(I18N_UNION_KEYS.taskTimeWindow.ns).toBe('workItems');
    expect(I18N_UNION_KEYS.taskTimeWindow.key('next_two_weeks')).toBe('list.window.next_two_weeks');
    expect(I18N_UNION_KEYS.taskTimeWindow.members).toBe(TASK_TIME_WINDOWS);
  });

  it('builds the #2230 Home and attention keys from their tuples', () => {
    expect(I18N_UNION_KEYS.attentionTier.key('follow_up')).toBe('attention.tier.follow_up');
    expect(I18N_UNION_KEYS.criticalLineLevel.key('on_track')).toBe(
      'attention.criticalLevel.on_track',
    );
    expect(I18N_UNION_KEYS.attentionAction.key('mark_paid')).toBe('attention.action.mark_paid');
    expect(I18N_UNION_KEYS.attentionKind.key('progressPayment')).toBe(
      'attention.kind.progressPayment',
    );
    expect(I18N_UNION_KEYS.attentionKind.ns).toBe('common');
    expect(I18N_UNION_KEYS.homeSection.ns).toBe('home');
    expect(I18N_UNION_KEYS.homeSection.members).toEqual([
      'needs-attention',
      'tidy-up',
      'this-week',
      'pulse',
      'latest-from-site',
    ]);
    expect(I18N_UNION_KEYS.homeSection.key('tidy-up')).toBe('sections.tidy-up');
    expect(I18N_UNION_KEYS.homeSetupStep.key('firstLog')).toBe('setup.step.firstLog');
    expect(I18N_UNION_KEYS.homeSetupHint.key('house')).toBe('setup.hint.house');
    expect(I18N_UNION_KEYS.homeAgendaKind.key('payment')).toBe('week.kind.payment');
    expect(I18N_UNION_KEYS.homeAgendaKind.ns).toBe('home');
  });

  it('builds the #2209 action and delete-impact keys from the shared tuples', () => {
    expect(I18N_UNION_KEYS.statusActionTask.members).toBe(TASK_STATUS_ACTIONS);
    expect(I18N_UNION_KEYS.statusActionPurchase.members).toBe(PURCHASE_STATUS_ACTIONS);
    expect(I18N_UNION_KEYS.statusActionMilestone.members).toBe(MILESTONE_STATUS_ACTIONS);
    expect(I18N_UNION_KEYS.statusActionInvoice.members).toBe(INVOICE_STATUS_ACTIONS);
    expect(I18N_UNION_KEYS.statusActionProgressPayment.members).toBe(
      PROGRESS_PAYMENT_STATUS_ACTIONS,
    );
    expect(I18N_UNION_KEYS.statusActionGrant.members).toBe(GRANT_STATUS_ACTIONS);
    expect(I18N_UNION_KEYS.statusActionFundingSource.members).toBe(FUNDING_SOURCE_STATUS_ACTIONS);
    expect(I18N_UNION_KEYS.statusActionDefect.members).toBe(DEFECT_STATUS_ACTIONS);
    expect(I18N_UNION_KEYS.statusActionGrant.key('markApproved')).toBe(
      'statusAction.grant.markApproved',
    );
    expect(I18N_UNION_KEYS.statusActionFundingSource.key('markUsedUp')).toBe(
      'statusAction.fundingSource.markUsedUp',
    );
    expect(I18N_UNION_KEYS.statusActionDefect.key('markFixed')).toBe(
      'statusAction.defect.markFixed',
    );
    expect(I18N_UNION_KEYS.deleteImpactKind.members).toBe(DELETE_IMPACT_KINDS);
    expect(I18N_UNION_KEYS.statusActionTask.key('markDone')).toBe('statusAction.task.markDone');
    expect(I18N_UNION_KEYS.statusActionProgressPayment.key('markSubmitted')).toBe(
      'statusAction.progressPayment.markSubmitted',
    );
    expect(I18N_UNION_KEYS.deleteImpactKind.key('childAreas')).toBe(
      'confirmDialog.impact.childAreas',
    );
    for (const set of [
      I18N_UNION_KEYS.statusActionTask,
      I18N_UNION_KEYS.statusActionPurchase,
      I18N_UNION_KEYS.statusActionMilestone,
      I18N_UNION_KEYS.statusActionInvoice,
      I18N_UNION_KEYS.statusActionProgressPayment,
      I18N_UNION_KEYS.statusActionGrant,
      I18N_UNION_KEYS.statusActionFundingSource,
      I18N_UNION_KEYS.statusActionDefect,
      I18N_UNION_KEYS.deleteImpactKind,
    ]) {
      expect(set.ns).toBe('common');
    }
  });

  it('builds the #2212 New menu keys from the entry ids, in the common namespace', () => {
    expect(I18N_UNION_KEYS.createMenuEntry.members).toBe(CREATE_MENU_ENTRY_IDS);
    expect(I18N_UNION_KEYS.createMenuEntry.ns).toBe('common');
    expect(I18N_UNION_KEYS.createMenuEntry.key('fundingSource')).toBe(
      'createMenu.entry.fundingSource',
    );
  });

  it('builds the #2222 Log now tile keys from the quick log modes, in the common namespace', () => {
    expect(I18N_UNION_KEYS.quickLogMode.members).toEqual(['photo', 'note', 'delivery']);
    expect(I18N_UNION_KEYS.quickLogMode.ns).toBe('common');
    expect(I18N_UNION_KEYS.quickLogMode.key('note')).toBe('createSheet.quickLog.note');
  });

  it('builds the #2211 command search keys from the shared tuples, in the common namespace', () => {
    expect(I18N_UNION_KEYS.searchResultGroup.members).toBe(SEARCH_RESULT_TYPES);
    expect(I18N_UNION_KEYS.searchMatchedField.members).toBe(SEARCH_MATCHED_FIELDS);
    expect(I18N_UNION_KEYS.searchResultGroup.ns).toBe('common');
    expect(I18N_UNION_KEYS.searchMatchedField.ns).toBe('common');
    expect(I18N_UNION_KEYS.searchResultGroup.key('budget_line')).toBe(
      'commandSearch.groups.budget_line',
    );
    expect(I18N_UNION_KEYS.searchMatchedField.key('invoiceNumber')).toBe(
      'commandSearch.fields.invoiceNumber',
    );
  });

  it('no longer registers the legacy status duplicates removed by #2195', () => {
    for (const legacy of [
      'invoiceStatus',
      'invoicesStatusLabel',
      'invoiceDetailStatusLabel',
      'diaryEntryType',
      'diaryEntryTypeChip',
      'householdItemStatus',
      'subsidyApplicationStatus',
    ]) {
      expect(Object.keys(I18N_UNION_KEYS)).not.toContain(legacy);
    }
  });

  it.each(Object.entries(I18N_UNION_KEYS))('freezes key set %s', (_name, set) => {
    expect(Object.isFrozen(set)).toBe(true);
  });
});

describe('canonical status vocabulary sets (glossary v1, #2192)', () => {
  const VOCABULARIES = [
    ['statusVocabularyInvoice', INVOICE_STATUSES],
    ['statusVocabularyProgressPayment', INVOICE_DEPOSIT_STATUSES],
    ['statusVocabularyTask', WORK_ITEM_STATUSES],
    ['statusVocabularyScheduleSignal', SCHEDULE_SIGNALS],
    ['statusVocabularyPurchase', HOUSEHOLD_ITEM_STATUSES],
    ['statusVocabularyMilestone', MILESTONE_DISPLAY_STATUSES],
    ['statusVocabularyGrant', SUBSIDY_APPLICATION_STATUSES],
    ['statusVocabularyFundingSource', BUDGET_SOURCE_STATUSES],
    ['statusVocabularyDefect', DIARY_ISSUE_RESOLUTIONS],
    ['statusVocabularyBudgetVerdict', BUDGET_VERDICTS],
    ['statusVocabularyDiaryType', MANUAL_DIARY_ENTRY_TYPES],
  ] as const;

  it.each(VOCABULARIES)('%s iterates its shared tuple by reference', (name, tuple) => {
    expect(I18N_UNION_KEYS[name].members).toBe(tuple);
  });

  it.each(VOCABULARIES)(
    'exactly one canonical statusVocabulary set exists for the %s tuple',
    (_name, tuple) => {
      const canonical = Object.values(I18N_UNION_KEYS).filter(
        (set) =>
          (set.members as readonly string[]) === tuple &&
          set.ns === 'common' &&
          set.prefix.startsWith('statusVocabulary.'),
      );
      expect(canonical).toHaveLength(1);
    },
  );

  it('pins the members of the six new tuples (no "tight" budget verdict)', () => {
    expect(INVOICE_DEPOSIT_STATUSES).toEqual(['pending', 'paid', 'claimed']);
    expect(BUDGET_SOURCE_STATUSES).toEqual(['active', 'exhausted', 'closed']);
    expect(DIARY_ISSUE_RESOLUTIONS).toEqual(['open', 'in_progress', 'resolved']);
    expect(SCHEDULE_SIGNALS).toEqual(['late', 'held_up', 'critical']);
    expect(MILESTONE_DISPLAY_STATUSES).toEqual(['upcoming', 'late', 'early', 'reached']);
    expect(BUDGET_VERDICTS).toEqual(['on_budget', 'over_budget']);
    expect(BUDGET_VERDICTS).not.toContain('tight');
  });

  it('puts every set in the common namespace under statusVocabulary.<vocabulary>', () => {
    for (const [name] of VOCABULARIES) {
      expect(I18N_UNION_KEYS[name].ns).toBe('common');
      expect(I18N_UNION_KEYS[name].prefix).toMatch(/^statusVocabulary\.[a-zA-Z]+$/);
    }
  });

  it('derives the key shapes', () => {
    expect(I18N_UNION_KEYS.statusVocabularyScheduleSignal.key('held_up')).toBe(
      'statusVocabulary.scheduleSignal.held_up',
    );
    expect(I18N_UNION_KEYS.statusVocabularyDiaryType.key('issue')).toBe(
      'statusVocabulary.diaryType.issue',
    );
  });

  it('fails when a member has no key in the common namespace', () => {
    const fake: UnionKeySet<string> = {
      ns: 'common',
      prefix: 'statusVocabulary.task',
      members: ['bogus'],
      key: (m) => `statusVocabulary.task.${m}`,
    };
    expect(missingKeys(fake, enCommon)).toEqual(['statusVocabulary.task.bogus']);
    expect(missingKeys(fake, deCommon)).toEqual(['statusVocabulary.task.bogus']);
  });
});
