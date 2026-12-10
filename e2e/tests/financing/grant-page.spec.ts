/**
 * E2E: the Grant page (/budget/financing/grants/:id, #2242, EPIC-21 P4.10).
 *
 * Scenarios
 * F9  (AC9/AC13, @responsive) strip Rate · Eligible costs up to · Expected · Deadline · Documents; header
 *                             status chip and the forward-status primary; Work tab: Link tasks / purchases
 *                             with two picks gives two rows (kind word, link, computed amount, no row Edit);
 *                             Remove then Undo restores; the empty state carries the covered-costs sentence
 * F10 (AC11)                  a category-only grant (API-seeded, nothing linked): Expected €0.00 on the card,
 *                             the strip and the money service's overview figure; no banner
 * F9b                         Details edit (explicit Save, validation, persistence), the cap and the
 *                             explanation sentence, the Eligibility text, Delete (blocked before the click
 *                             while tasks are linked, #2395 D3), an unknown id shows the not-found alert
 * F11 (#2395 D1/D2)           the real backend: a cost category picked on the Eligibility card is saved and
 *                             survives a reload; "No category" alone is saved (flag on, no categories) and
 *                             reads "Only costs without a category"; with it a grant covers only the
 *                             uncategorised lines (Expected 20.00 of 1200.00 of lines at 10%)
 * F12 (#2395 D6)              the "does not count" note on the card and the page: Eligible and Applied
 *                             "not yet", Rejected "does not count", none for Approved and Received
 * E5  (#2255 AC4, AC3b)       the Details card carries the New grant dialog's fields, labels and hints
 *                             (no type control, no Status); the Eligibility card reaches Cost categories
 *                             by label; an existing fixed-amount grant shows "Fixed reduction" and
 *                             stays editable; its maximum reads "Pays at most" (#2395 D4)
 *
 * Ported from subsidy-programs / subsidy-max-amount (the old page). Real data through the API.
 */

import type { Page } from '@playwright/test';
import { test, expect } from '../../fixtures/auth.js';
import { routeUrl } from '../../../shared/src/routes/index.js';
import {
  createCostLine,
  createFundingSource,
  createPurchase,
  createTask,
  newCleanup,
  runCleanup,
} from '../../fixtures/costLineSeed.js';
import type { BudgetCategory } from '../../../shared/src/types/budgetCategory.js';
import { createGrant, findOwnFundsId } from '../../fixtures/financingSeed.js';
import { mockPaperlessConfigured } from '../../fixtures/paperlessMocks.js';
import { API } from '../../fixtures/testData.js';
import { FinancingPage } from '../../pages/FinancingPage.js';
import { GrantPage } from '../../pages/GrantPage.js';

const money = (amount: number): string =>
  amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

test.describe('Grant page: overview and header', { tag: '@responsive' }, () => {
  test('F9: the strip shows five facts and the header the status chip and the forward primary', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const name = `${testPrefix} F9 Grant`;
      const grantId = await createGrant(page, cleanup, {
        name,
        reductionValue: 30,
        maximumAmount: 5000,
        applicationStatus: 'eligible',
        applicationDeadline: '2031-06-30',
      });
      await mockPaperlessConfigured(page);
      await grant.goto(grantId);

      await expect(grant.heading).toHaveText(name);
      await expect(grant.statusBadge).toHaveText('Eligible');
      await expect
        .poll(() => grant.summary.factIds())
        .toEqual(['rate', 'cap', 'expected', 'deadline', 'documents']);
      await expect(grant.summary.fact('rate')).toHaveText('30%');
      await expect(grant.summary.fact('cap')).toContainText(/5,000\.00/);

      await expect(grant.tabs.tab('overview')).toHaveText('Overview');
      await expect(grant.tabs.tab('work')).toBeVisible();
      await expect(grant.tabs.tab('history')).toHaveText('History');

      // The one primary is the next status; it applies at once and the chip follows
      await expect(grant.statusPrimary).toBeVisible();
      await expect(grant.logPrimary).toHaveCount(0);
      await grant.statusPrimary.click();
      await expect(grant.statusBadge).toHaveText('Applied');
      await grant.toasts.dismissUndoToasts();
    } finally {
      await runCleanup(cleanup);
    }
  });

  test('F9: a rejected grant has no forward status, so Log is the primary', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const grantId = await createGrant(page, cleanup, {
        name: `${testPrefix} F9 Rejected`,
        reductionValue: 10,
        applicationStatus: 'rejected',
      });
      await grant.goto(grantId);
      await expect(grant.statusBadge).toHaveText('Rejected');
      await expect(grant.statusPrimary).toHaveCount(0);
      await expect(grant.logPrimary).toBeVisible();
    } finally {
      await runCleanup(cleanup);
    }
  });

  test('F10: a category-only grant counts EUR 0.00 everywhere and shows no banner', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const financing = new FinancingPage(page);
      const categories = await page.request.get(API.budgetCategories);
      expect(categories.ok()).toBeTruthy();
      const categoryId = ((await categories.json()) as { categories: Array<{ id: string }> })
        .categories[0]!.id;
      const grantId = await createGrant(page, cleanup, {
        name: `${testPrefix} F10 Category Only`,
        reductionValue: 25,
        applicationStatus: 'approved',
        categoryIds: [categoryId],
      });

      // The card
      await financing.goto();
      await expect(financing.grantExpected(grantId)).toContainText(/0\.00/);
      await expect(financing.grantCovered(grantId)).toHaveText('0 tasks and purchases');

      // The strip: Expected is zero and nothing is flagged
      await grant.goto(grantId);
      await expect(grant.summary.fact('expected')).toContainText(/0\.00/);
      await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);

      // The money service's overview figure for the grant
      const overview = await page.request.get(API.budgetOverview);
      const figures = (
        (await overview.json()) as {
          money: { grants: Array<{ id: string; expected: { expected: number } }> };
        }
      ).money.grants.find((entry) => entry.id === grantId);
      expect(figures?.expected.expected ?? 0).toBe(0);

      // The Work tab: nothing is covered; the sentence names what Expected counts
      await grant.openWorkTab();
      await expect(grant.coveredItems.emptyMessage('No covered items yet.')).toBeVisible();
      await expect(grant.coveredItems.root).toContainText('Expected counts');
    } finally {
      await runCleanup(cleanup);
    }
  });
});

test.describe('Grant page: Work tab', { tag: '@responsive' }, () => {
  test('F9: Link tasks / purchases with two picks shows both rows; Remove then Undo restores', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const taskTitle = `${testPrefix} F9 Work Task`;
      const purchaseName = `${testPrefix} F9 Work Purchase`;
      const ownFunds = await findOwnFundsId(page);
      const taskId = await createTask(page, cleanup, taskTitle);
      const purchaseId = await createPurchase(page, cleanup, purchaseName);
      await createCostLine(page, {
        kind: 'work_item',
        hostId: taskId,
        budgetSourceId: ownFunds,
        description: 'F9 task line',
        plannedAmount: 1000,
      });
      const grantId = await createGrant(page, cleanup, {
        name: `${testPrefix} F9 Work Grant`,
        reductionValue: 10,
        applicationStatus: 'eligible',
      });

      await grant.goto(grantId, { tab: 'work' });
      await expect(grant.coveredItems.emptyMessage('No covered items yet.')).toBeVisible();

      await grant.linkItems([taskTitle, purchaseName]);
      await expect(
        page.getByTestId('toast-success').filter({ hasText: 'Linked 2 tasks and purchases.' }),
      ).toBeVisible();

      const taskRow = GrantPage.rowId('work_item', taskId);
      const purchaseRow = GrantPage.rowId('household_item', purchaseId);
      await expect(grant.coveredItems.rows).toHaveCount(2);
      await expect(grant.coveredItems.row(taskRow)).toContainText('Task');
      await expect(grant.coveredItems.row(purchaseRow)).toContainText('Purchase');
      await expect(grant.coveredItems.link(taskRow)).toHaveText(taskTitle);
      await expect(grant.coveredItems.link(taskRow)).toHaveAttribute(
        'href',
        routeUrl('workItem', { id: taskId }),
      );
      await expect(grant.coveredItems.link(purchaseRow)).toHaveAttribute(
        'href',
        routeUrl('householdItem', { id: purchaseId }),
      );
      // The amount is computed by the server (no stored amount, so no row Edit)
      const items = await page.request.get(`${API.subsidyPrograms}/${grantId}/items`);
      const covered = (
        (await items.json()) as { items: Array<{ id: string; covered: number }> }
      ).items.find((item) => item.id === taskId)!.covered;
      expect(covered).toBeGreaterThan(0);
      await expect(grant.coveredItems.row(taskRow)).toContainText(money(covered));
      await expect(grant.coveredItems.editButton(taskRow)).toHaveCount(0);

      // Remove acts at once with an Undo toast; Undo brings the row back
      await grant.coveredItems.remove(taskRow);
      await expect(grant.coveredItems.row(taskRow)).toHaveCount(0);
      await expect(grant.coveredItems.rows).toHaveCount(1);
      await grant.toasts.undoViaButton();
      await expect(grant.coveredItems.row(taskRow)).toBeVisible();
      await expect(grant.coveredItems.rows).toHaveCount(2);
    } finally {
      await runCleanup(cleanup);
    }
  });

  test('F9: already covered items are not offered again in the Link picker', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const taskTitle = `${testPrefix} F9 Excl Task`;
      const taskId = await createTask(page, cleanup, taskTitle);
      const grantId = await createGrant(page, cleanup, {
        name: `${testPrefix} F9 Excl Grant`,
        reductionValue: 10,
        items: [{ type: 'work_item', id: taskId }],
      });
      await grant.goto(grantId, { tab: 'work' });
      await expect(grant.coveredItems.rows).toHaveCount(1);

      await grant.openLinkPicker();
      await grant.linkPicker.waitFor({ state: 'visible' });
      await grant.linkPickerInput.fill(taskTitle);
      // Nothing to offer: the only match is already covered
      await expect(page.locator('[data-search-picker-dropdown]').getByRole('option')).toHaveCount(
        0,
      );
      await expect(grant.linkSubmit).toHaveAttribute('aria-disabled', 'true');
    } finally {
      await runCleanup(cleanup);
    }
  });
});

test.describe('Grant page: quick-create schema parity (#2255)', { tag: '@responsive' }, () => {
  test('E5: Details edit carries the dialog labels and hints; no type control, no Status', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const grantId = await createGrant(page, cleanup, {
        name: `${testPrefix} E5 Parity`,
        reductionValue: 20,
        maximumAmount: 900,
        applicationStatus: 'applied',
        applicationDeadline: '2031-07-01',
      });
      await grant.goto(grantId);
      await grant.detailsEdit.click();

      // The New grant dialog's labels, in the card
      await expect(grant.detailsCard.getByLabel(/^Name/)).toBeVisible();
      await expect(grant.detailsCard.getByLabel(/^Rate \(%\)/)).toBeVisible();
      await expect(grant.detailsCard.getByLabel('Eligible costs up to')).toBeVisible();
      await expect(grant.detailsCard.getByLabel('Deadline')).toBeVisible();
      await expect(grant.detailsCard.getByLabel('Description')).toBeVisible();
      await expect(grant.detailsCard.getByLabel('Notes')).toBeVisible();

      // The hints of the dialog
      await expect(grant.rateHint).toBeVisible();
      await expect(grant.capHint).toBeVisible();

      // The header StatusMenu owns Status; the type is not editable
      await expect(grant.detailsCard.getByLabel('Status')).toHaveCount(0);
      await expect(grant.typeControls).toHaveCount(0);
      await expect(grant.detailsCard.getByLabel('Fixed reduction')).toHaveCount(0);

      // Cost categories sit in the Eligibility card and are reached by label
      await grant.detailsCancel.click();
      await grant.eligibilityEdit.click();
      await expect(grant.categoriesInput).toBeVisible();
      await expect(grant.eligibilityCard.getByLabel(/^Eligibility/)).toBeVisible();
    } finally {
      await runCleanup(cleanup);
    }
  });

  test('E5b: an existing fixed-amount grant shows "Fixed reduction", no type control, and stays editable', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const grantId = await createGrant(page, cleanup, {
        name: `${testPrefix} E5b Fixed`,
        reductionType: 'fixed',
        reductionValue: 750,
        maximumAmount: 400,
      });
      await grant.goto(grantId);

      // The maximum of a fixed grant limits the payout: "Pays at most", never "Eligible costs up to"
      await expect(grant.summary.label('cap')).toHaveText('Pays at most');
      await expect(grant.detailsCard).toContainText('Pays at most');
      await expect(grant.detailsCard).not.toContainText('Eligible costs up to');
      const financing = new FinancingPage(page);
      await financing.goto();
      await expect(financing.grantCard(grantId)).toContainText('Pays at most');
      await expect(financing.grantCard(grantId)).not.toContainText('Eligible costs up to');
      await grant.goto(grantId);

      await grant.detailsEdit.click();
      await expect(grant.detailsCard.getByLabel('Pays at most')).toHaveValue('400');
      await expect(grant.payoutCapHint).toBeVisible();
      await expect(grant.capHint).toHaveCount(0);
      await expect(grant.detailsCard.getByLabel('Eligible costs up to')).toHaveCount(0);

      const fixedField = grant.detailsCard.getByLabel('Fixed reduction');
      await expect(fixedField).toBeVisible();
      await expect(fixedField).toHaveValue('750');
      await expect(grant.detailsCard.getByLabel(/^Rate/)).toHaveCount(0);
      await expect(grant.rateHint).toHaveCount(0);
      await expect(grant.typeControls).toHaveCount(0);

      // The amount must stay above 0, but has no 100 ceiling
      await fixedField.fill('0');
      await grant.detailsSave.click();
      await expect(grant.detailsCard.getByText('Enter an amount greater than 0.')).toBeVisible();

      await fixedField.fill('1500');
      await grant.detailsSave.click();
      await expect(grant.detailsEdit).toBeVisible();
      const stored = await page.request.get(`${API.subsidyPrograms}/${grantId}`);
      const record = (
        (await stored.json()) as {
          subsidyProgram: { reductionType: string; reductionValue: number };
        }
      ).subsidyProgram;
      expect(record).toMatchObject({ reductionType: 'fixed', reductionValue: 1500 });
    } finally {
      await runCleanup(cleanup);
    }
  });
});

test.describe('Grant page: details and delete', () => {
  test('F9b: Details edits with an explicit Save; the cap shows in the strip and the explanation', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const grantId = await createGrant(page, cleanup, {
        name: `${testPrefix} F9b Edit`,
        reductionValue: 10,
      });
      await grant.goto(grantId);
      await expect(grant.summary.fact('cap')).toHaveText('No cap');
      await expect(grant.explanationText).not.toContainText('up to');

      await grant.detailsEdit.click();
      const renamed = `${testPrefix} F9b Renamed`;
      await grant.nameInput.fill(renamed);
      await grant.rateInput.fill('15');
      await grant.capInput.fill('800');
      await grant.detailsSave.click();

      await expect(grant.heading).toHaveText(renamed);
      await expect(grant.summary.fact('rate')).toHaveText('15%');
      await expect(grant.summary.fact('cap')).toContainText(/800\.00/);
      await expect(grant.explanationText).toContainText('up to');

      // Clearing the cap again shows "No cap"
      await grant.detailsEdit.click();
      await grant.capInput.fill('');
      await grant.detailsSave.click();
      await expect(grant.summary.fact('cap')).toHaveText('No cap');

      await page.reload();
      await expect(grant.heading).toHaveText(renamed);
    } finally {
      await runCleanup(cleanup);
    }
  });

  test('F9b: Details validates the name and the rate before saving', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const grantId = await createGrant(page, cleanup, {
        name: `${testPrefix} F9b Validate`,
        reductionValue: 10,
      });
      await grant.goto(grantId);
      await grant.detailsEdit.click();
      await grant.nameInput.fill('  ');
      await grant.rateInput.fill('0');
      await grant.detailsSave.click();

      await expect(grant.detailsCard.getByText('Enter a name.')).toBeVisible();
      await expect(
        grant.detailsCard.getByText('Enter a rate above 0 and up to 100.'),
      ).toBeVisible();
      await grant.detailsCancel.click();
    } finally {
      await runCleanup(cleanup);
    }
  });

  test('F9b: the Eligibility text saves and persists', async ({ page, testPrefix }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const grantId = await createGrant(page, cleanup, {
        name: `${testPrefix} F9b Eligibility`,
        reductionValue: 10,
      });
      await grant.goto(grantId);
      await grant.eligibilityEdit.click();
      await grant.eligibilityInput.fill('Owner-occupied homes only');
      await grant.eligibilitySave.click();
      await expect(page.getByTestId('grant-detail-eligibility')).toHaveText(
        'Owner-occupied homes only',
      );
      await page.reload();
      await expect(page.getByTestId('grant-detail-eligibility')).toHaveText(
        'Owner-occupied homes only',
      );
    } finally {
      await runCleanup(cleanup);
    }
  });

  test('F9b: Delete is blocked before the click while tasks are linked and works once they are removed', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    const grant = new GrantPage(page);
    const taskId = await createTask(page, cleanup, `${testPrefix} F9b Blocked Task`);
    const grantId = await createGrant(page, cleanup, {
      name: `${testPrefix} F9b Delete`,
      reductionValue: 10,
      items: [{ type: 'work_item', id: taskId }],
    });
    try {
      await grant.goto(grantId);
      await grant.openDelete();

      // Before any click the dialog names the task and the Work tab; Delete is aria-disabled
      // and described by the same sentence
      const reason = 'This grant covers 1 task. Remove it on the Work tab first.';
      await expect(grant.deleteDialog.dialog).toContainText(reason);
      await expect(grant.deleteDialog.confirmButton).toHaveAttribute('aria-disabled', 'true');
      await expect(grant.deleteDialog.confirmButton).toHaveAccessibleDescription(reason);
      await expect(grant.deleteDialog.dialog).not.toContainText("can't be undone");

      // A forced click sends nothing
      const deletes: string[] = [];
      page.on('request', (request) => {
        if (request.method() === 'DELETE') deletes.push(request.url());
      });
      await grant.deleteDialog.confirmButton.click({ force: true });
      await expect(grant.deleteDialog.dialog).toBeVisible();
      await expect(grant.deleteDialog.dialog.getByRole('alert')).toHaveCount(0);
      expect(deletes).toEqual([]);
      await expect(page).toHaveURL((url) => url.pathname === routeUrl('grant', { id: grantId }));
      await grant.deleteDialog.cancel();

      // Unlink the task, then the delete goes through
      await grant.openWorkTab();
      await grant.coveredItems.remove(GrantPage.rowId('work_item', taskId));
      await expect(grant.coveredItems.rows).toHaveCount(0);
      await grant.toasts.dismissUndoToasts();

      await grant.openDelete();
      await expect(grant.deleteDialog.confirmButton).not.toHaveAttribute('aria-disabled', 'true');
      await grant.deleteDialog.confirmAndWaitClosed();
      await expect(page).toHaveURL((url) => url.pathname === routeUrl('financing'));
      const gone = await page.request.get(`${API.subsidyPrograms}/${grantId}`);
      expect(gone.status()).toBe(404);
    } finally {
      await runCleanup(cleanup);
    }
  });

  test('F9b: a grant covering only purchases is not blocked and deletes', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    const grant = new GrantPage(page);
    const purchaseId = await createPurchase(page, cleanup, `${testPrefix} F9b Purchase Only`);
    const grantId = await createGrant(page, cleanup, {
      name: `${testPrefix} F9b Purchase Grant`,
      reductionValue: 10,
      items: [{ type: 'household_item', id: purchaseId }],
    });
    try {
      await grant.goto(grantId);
      await grant.openDelete();
      await expect(grant.deleteDialog.dialog).not.toContainText('Remove it on the Work tab');
      await expect(grant.deleteDialog.dialog).not.toContainText('Remove them on the Work tab');
      await expect(grant.deleteDialog.confirmButton).not.toHaveAttribute('aria-disabled', 'true');
      await grant.deleteDialog.confirmAndWaitClosed();
      await expect(page).toHaveURL((url) => url.pathname === routeUrl('financing'));
      const gone = await page.request.get(`${API.subsidyPrograms}/${grantId}`);
      expect(gone.status()).toBe(404);
    } finally {
      await runCleanup(cleanup);
    }
  });

  test('F9b: an unknown grant shows a not-found alert and a way back', async ({ page }) => {
    await page.goto(routeUrl('grant', { id: 'does-not-exist-f9b' }));
    const grant = new GrantPage(page);
    await expect(grant.errorCard).toContainText('This grant could not be found.');
    await page.getByRole('button', { name: /^Back to/ }).click();
    await expect(page).toHaveURL((url) => url.pathname === routeUrl('financing'));
  });
});

/** The "No category" row stays in the Cost categories list while a search narrows the rest. */
const NO_CATEGORY_ROW = /^No category/;

test.describe('Grant page: cost categories and the count note (#2395)', () => {
  const firstCategory = async (page: Page): Promise<BudgetCategory> => {
    const listed = await page.request.get(API.budgetCategories);
    expect(listed.ok()).toBeTruthy();
    const categories = ((await listed.json()) as { categories: BudgetCategory[] }).categories;
    const names = categories.map((category) => category.name);
    // One whose name no other name contains, so the picker finds exactly one row
    return categories.find(
      (category) => names.filter((name) => name.includes(category.name)).length === 1,
    )!;
  };

  const readGrant = async (page: Page, id: string) => {
    const stored = await page.request.get(`${API.subsidyPrograms}/${id}`);
    expect(stored.ok()).toBeTruthy();
    return (
      (await stored.json()) as {
        subsidyProgram: {
          includesNoCategoryItems: boolean;
          applicableCategories: Array<{ id: string }>;
        };
      }
    ).subsidyProgram;
  };

  test('F11: a cost category picked on the Eligibility card is saved and survives a reload; then "No category" alone', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const category = await firstCategory(page);
      const grantId = await createGrant(page, cleanup, {
        name: `${testPrefix} F11 Categories`,
        reductionValue: 10,
        applicationStatus: 'approved',
      });
      await grant.goto(grantId);

      // A cost category: save, reload, still there (real backend)
      await grant.eligibilityEdit.click();
      await grant.categoriesPicker.pick(category.name, category.name, NO_CATEGORY_ROW);
      await expect(grant.categoryChips.getByRole('listitem')).toHaveCount(1);
      await grant.eligibilitySave.click();
      await expect(grant.eligibilityEdit).toBeVisible();
      await expect(grant.detailCategories).toContainText(category.name);
      await expect(grant.detailNoCategory).toHaveCount(0);
      let record = await readGrant(page, grantId);
      expect(record.applicableCategories.map((entry) => entry.id)).toEqual([category.id]);
      expect(record.includesNoCategoryItems).toBe(false);
      await page.reload();
      await expect(grant.detailCategories).toContainText(category.name);

      // Remove it again, then "No category" alone
      await grant.eligibilityEdit.click();
      await grant.categoryChips.getByRole('button', { name: /^Remove / }).click();
      await expect(grant.categoryChips.getByRole('listitem')).toHaveCount(0);
      await grant.categoriesPicker.pick('No category');
      await expect(grant.categoryChips.getByRole('listitem')).toHaveCount(1);
      await grant.eligibilitySave.click();
      await expect(grant.eligibilityEdit).toBeVisible();
      await expect(grant.detailNoCategory).toHaveText('Only costs without a category');
      record = await readGrant(page, grantId);
      expect(record.includesNoCategoryItems).toBe(true);
      expect(record.applicableCategories).toEqual([]);
      await page.reload();
      await expect(grant.detailNoCategory).toHaveText('Only costs without a category');
      await expect(grant.detailCategories).not.toContainText('–');

      // Reopened: the one chip is "No category"; adding a category keeps both
      await grant.eligibilityEdit.click();
      await expect(grant.categoryChips.getByRole('listitem')).toHaveCount(1);
      await expect(grant.categoryChips).toContainText('No category');
      await grant.categoriesPicker.pick(category.name, category.name, NO_CATEGORY_ROW);
      await expect(grant.categoryChips.getByRole('listitem')).toHaveCount(2);
      await grant.eligibilitySave.click();
      await expect(grant.eligibilityEdit).toBeVisible();
      await expect(grant.detailCategories).toContainText(category.name);
      await expect(grant.detailNoCategory).toContainText('Includes costs without a category');
      record = await readGrant(page, grantId);
      expect(record.includesNoCategoryItems).toBe(true);
      expect(record.applicableCategories.map((entry) => entry.id)).toEqual([category.id]);
    } finally {
      await runCleanup(cleanup);
    }
  });

  test('F11: "No category" alone covers only the uncategorised lines (Expected 20.00 at 10%)', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const category = await firstCategory(page);
      const sourceId = await createFundingSource(page, cleanup, `${testPrefix} F11 Source`);
      const taskId = await createTask(page, cleanup, `${testPrefix} F11 Task`);
      await createCostLine(page, {
        kind: 'work_item',
        hostId: taskId,
        budgetSourceId: sourceId,
        description: `${testPrefix} categorised`,
        plannedAmount: 1000,
        budgetCategoryId: category.id,
      });
      await createCostLine(page, {
        kind: 'work_item',
        hostId: taskId,
        budgetSourceId: sourceId,
        description: `${testPrefix} uncategorised`,
        plannedAmount: 200,
        budgetCategoryId: null,
      });
      const grantId = await createGrant(page, cleanup, {
        name: `${testPrefix} F11 Only Uncategorised`,
        reductionValue: 10,
        applicationStatus: 'approved',
        includesNoCategoryItems: true,
        categoryIds: [],
        items: [{ type: 'work_item', id: taskId }],
      });
      await grant.goto(grantId);
      // 10% of the uncategorised 200.00 only (project totals are not asserted: shared database)
      await expect(grant.summary.fact('expected')).toContainText(/(?<![\d.,])20\.00/);
    } finally {
      await runCleanup(cleanup);
    }
  });

  test('F12: the "does not count" note shows on the card and the page for Eligible and Applied, goes when Approved', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const financing = new FinancingPage(page);
      const notYet =
        'This grant does not count towards Left to spend yet. Only Approved and Received grants count.';
      const eligibleId = await createGrant(page, cleanup, {
        name: `${testPrefix} F12 Eligible`,
        reductionValue: 10,
        applicationStatus: 'eligible',
      });
      const appliedId = await createGrant(page, cleanup, {
        name: `${testPrefix} F12 Applied`,
        reductionValue: 10,
        applicationStatus: 'applied',
      });

      await financing.goto();
      await expect(financing.grantNote(eligibleId)).toHaveText(notYet);
      await expect(financing.grantNote(appliedId)).toHaveText(notYet);
      await grant.goto(eligibleId);
      await expect(grant.countNote).toHaveText(notYet);

      // The note sits under the strip, so it shows on every tab
      await grant.goto(appliedId);
      await expect(grant.countNote).toHaveText(notYet);
      await grant.openWorkTab();
      await expect(grant.countNote).toHaveText(notYet);
      await grant.tabs.select('overview');

      // Approved: the grant counts, the note is gone (page and card)
      await grant.statusPrimary.click();
      await expect(grant.statusBadge).toHaveText('Approved');
      await expect(grant.countNote).toHaveCount(0);
      await grant.toasts.dismissUndoToasts();
      await financing.goto();
      await expect(financing.grantNote(appliedId)).toHaveCount(0);
      await expect(financing.grantNote(eligibleId)).toHaveText(notYet);
    } finally {
      await runCleanup(cleanup);
    }
  });

  test('F12: a Rejected grant says it does not count; a Received grant shows no note', async ({
    page,
    testPrefix,
  }) => {
    const cleanup = newCleanup();
    try {
      const grant = new GrantPage(page);
      const financing = new FinancingPage(page);
      const rejectedId = await createGrant(page, cleanup, {
        name: `${testPrefix} F12 Rejected`,
        reductionValue: 10,
        applicationStatus: 'rejected',
      });
      const receivedId = await createGrant(page, cleanup, {
        name: `${testPrefix} F12 Received`,
        reductionValue: 10,
        applicationStatus: 'received',
      });
      const rejectedNote = 'This grant was rejected. It does not count towards Left to spend.';

      await financing.goto();
      await expect(financing.grantNote(rejectedId)).toHaveText(rejectedNote);
      await expect(financing.grantNote(receivedId)).toHaveCount(0);
      await grant.goto(rejectedId);
      await expect(grant.countNote).toHaveText(rejectedNote);
      await grant.goto(receivedId);
      await expect(grant.countNote).toHaveCount(0);
    } finally {
      await runCleanup(cleanup);
    }
  });
});
