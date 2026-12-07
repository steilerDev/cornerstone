/**
 * E2E tests for the Companies list on the object-list template (#2246, EPIC-21 P5.2).
 *
 * Scenarios covered:
 * O1  Always grouped by trade (#2393): trades A-Z, "No trade" last, group counts; no chips,
 *     More trades, Group by, Filters or Trade column
 * O2  Sort changes the order inside a group, never the group order
 * O3  A collapsed group opens while searching; clearing the search restores the collapse
 * O4  One primary "New company"; the page ⋯ menu holds Trades (AC5: Escape returns focus to ⋯)
 * O5  Call is present on the row and on the card
 * O6  Legacy URLs: ?page=2&pageSize=10, and the retired tradeId / group params, are dropped
 *
 * All names are synthetic; the database is shared by parallel workers, so every assertion is
 * scoped by the per-worker `testPrefix`.
 */

import type { Page } from '@playwright/test';
import { test, expect } from '../../fixtures/auth.js';
import { API } from '../../fixtures/testData.js';
import { VendorsPage } from '../../pages/VendorsPage.js';

async function createCompany(
  page: Page,
  data: { name: string; tradeId?: string | null; phone?: string },
): Promise<string> {
  const response = await page.request.post(API.vendors, { data });
  expect(response.ok(), `POST company "${data.name}": ${response.status()}`).toBeTruthy();
  return ((await response.json()) as { vendor: { id: string } }).vendor.id;
}

async function createTrade(page: Page, name: string): Promise<string> {
  const response = await page.request.post(API.trades, { data: { name } });
  expect(response.ok(), `POST trade "${name}": ${response.status()}`).toBeTruthy();
  return ((await response.json()) as { trade: { id: string } }).trade.id;
}

async function deleteAll(page: Page, companyIds: string[], tradeIds: string[]): Promise<void> {
  for (const id of companyIds) await page.request.delete(`${API.vendors}/${id}`);
  for (const id of tradeIds) await page.request.delete(`${API.trades}/${id}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// O1 / O2 / O3 - always grouped by trade
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Companies list - grouping by trade', { tag: '@responsive' }, () => {
  test.describe.configure({ timeout: 90_000 });

  test('O1: companies are grouped by trade A-Z with "No trade" last; no chips, Group by or Filters', async ({
    page,
    testPrefix,
  }) => {
    const list = new VendorsPage(page);
    const tradeNames = [`${testPrefix} Trade Aaa`, `${testPrefix} Trade Bbb`];
    const tradeIds: string[] = [];
    const companyIds: string[] = [];
    try {
      for (const name of tradeNames) tradeIds.push(await createTrade(page, name));
      companyIds.push(
        await createCompany(page, { name: `${testPrefix} Group One`, tradeId: tradeIds[0] }),
        await createCompany(page, { name: `${testPrefix} Group Two`, tradeId: tradeIds[1] }),
        await createCompany(page, { name: `${testPrefix} Group Three` }),
        await createCompany(page, { name: `${testPrefix} Group Four`, tradeId: tradeIds[1] }),
      );

      // Grouped on load, no Group by choice needed
      await list.open({ q: `${testPrefix} Group` });

      await expect(list.groupToggle(tradeIds[0]!)).toContainText(tradeNames[0]!);
      await expect(list.groupToggle(tradeIds[0]!)).toContainText('(1)');
      await expect(list.groupToggle(tradeIds[1]!)).toContainText(tradeNames[1]!);
      await expect(list.groupToggle(tradeIds[1]!)).toContainText('(2)');
      await expect(list.groupToggle('__none__')).toContainText('No trade');
      await expect(list.groupToggle('__none__')).toContainText('(1)');
      // Our own groups appear in this order: Aaa, Bbb, then No trade as the very last group
      const keys = await list.groupKeys();
      expect(keys.filter((key) => key === tradeIds[0] || key === tradeIds[1])).toEqual(tradeIds);
      expect(keys.at(-1)).toBe('__none__');

      // The controls of the old design are gone; the toolbar keeps search and Sort
      await expect(list.olist.groupMenuButton).toHaveCount(0);
      await expect(list.olist.filtersButton).toHaveCount(0);
      await expect(list.olist.sortMenuButton).toBeVisible();
      await expect(list.searchInput).toBeVisible();
      await expect(page.locator('[data-testid^="companies-chip-"]')).toHaveCount(0);
      await expect(page.getByRole('group', { name: 'Trade', exact: true })).toHaveCount(0);
      if (await list.isTableSurface()) {
        await expect(list.columnHeader('Trade')).toHaveCount(0);
      }
      // No group param is ever written
      await expect(page).toHaveURL((url) => !url.searchParams.has('group'));
    } finally {
      await deleteAll(page, companyIds, tradeIds);
    }
  });

  test('O2: Sort reorders the rows inside a group, not the groups', async ({
    page,
    testPrefix,
  }) => {
    const list = new VendorsPage(page);
    const tradeNames = [`${testPrefix} Sort Trade Aaa`, `${testPrefix} Sort Trade Bbb`];
    const tradeIds: string[] = [];
    const companyIds: string[] = [];
    const inGroupA = [`${testPrefix} Sort Alpha`, `${testPrefix} Sort Bravo`];
    try {
      for (const name of tradeNames) tradeIds.push(await createTrade(page, name));
      companyIds.push(
        await createCompany(page, { name: inGroupA[0]!, tradeId: tradeIds[0] }),
        await createCompany(page, { name: inGroupA[1]!, tradeId: tradeIds[0] }),
        await createCompany(page, { name: `${testPrefix} Sort Charlie`, tradeId: tradeIds[1] }),
      );

      await list.open({ q: `${testPrefix} Sort` });
      const ownGroups = async (): Promise<string[]> =>
        (await list.groupKeys()).filter((key) => tradeIds.includes(key));
      await expect.poll(ownGroups).toEqual(tradeIds);
      await expect
        .poll(() => list.getVendorNames())
        .toEqual([inGroupA[0], inGroupA[1], `${testPrefix} Sort Charlie`]);

      await list.setSort('name', 'desc');
      await expect
        .poll(() => list.getVendorNames())
        .toEqual([inGroupA[1], inGroupA[0], `${testPrefix} Sort Charlie`]);
      expect(await ownGroups()).toEqual(tradeIds);
    } finally {
      await deleteAll(page, companyIds, tradeIds);
    }
  });

  test('O3: a collapsed group opens while searching; clearing the search restores it', async ({
    page,
    testPrefix,
  }) => {
    const list = new VendorsPage(page);
    const tradeName = `${testPrefix} Collapse Trade`;
    const companyName = `${testPrefix} Collapse Co`;
    let tradeId = '';
    let companyId = '';
    try {
      tradeId = await createTrade(page, tradeName);
      companyId = await createCompany(page, { name: companyName, tradeId });

      // The whole list (every group loads at once), then collapse our group
      await list.open();
      const toggle = list.groupToggle(tradeId);
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(list.row(companyName)).toHaveCount(0);

      // Searching opens every group
      await list.search(companyName);
      await expect(list.groupToggle(tradeId)).toHaveAttribute('aria-expanded', 'true');
      await expect(list.row(companyName)).toBeVisible();

      // Clearing the search brings the stored collapse back
      await list.clearSearch();
      await expect(list.groupToggle(tradeId)).toHaveAttribute('aria-expanded', 'false');
      await expect(list.row(companyName)).toHaveCount(0);
    } finally {
      await deleteAll(page, companyId ? [companyId] : [], tradeId ? [tradeId] : []);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// O4 - header and ⋯ menu
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Companies list - header', { tag: '@responsive' }, () => {
  test('O4: one primary "New company"; ⋯ › Trades opens ?trades=1 and Escape returns focus to ⋯', async ({
    page,
  }) => {
    const list = new VendorsPage(page);

    await list.open();

    // Exactly one "New company" button, and no "Trades" button beside it
    await expect(page.getByRole('button', { name: 'New company' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Trades', exact: true })).toHaveCount(0);

    await list.pageMenuButton.click();
    await expect(list.tradesMenuItem).toBeVisible();
    await list.tradesMenuItem.click();

    await list.tradesSheet.waitForOpen();
    await expect(page).toHaveURL((url) => url.searchParams.get('trades') === '1');

    await page.keyboard.press('Escape');
    await list.tradesSheet.waitForClosed();
    await expect(list.pageMenuButton).toBeFocused();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// O5 - Call on row and card
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Companies list - Call', { tag: '@responsive' }, () => {
  test('O5: a company with a phone has a Call button on its row and on its card', async ({
    page,
    testPrefix,
  }) => {
    const list = new VendorsPage(page);
    const name = `${testPrefix} Call Co`;
    const id = await createCompany(page, { name, phone: '555-0188' });
    try {
      await list.open({ q: name });

      // Same test id family on both surfaces (the card id carries `mobile`)
      await expect(list.callButton(id)).toBeVisible();
      await expect(list.callButton(id)).toHaveAttribute('href', 'tel:5550188');
      await expect(list.callLink(name)).toHaveCount(1);
    } finally {
      await deleteAll(page, [id], []);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// O6 - legacy URL
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Companies list - legacy URL', { tag: '@responsive' }, () => {
  test('O6: ?page=2&pageSize=10 is ignored: the parameters go and the list renders', async ({
    page,
  }) => {
    const list = new VendorsPage(page);

    await list.open({ page: 2, pageSize: 10 });

    await page.waitForURL(
      (url) => !url.searchParams.has('page') && !url.searchParams.has('pageSize'),
    );
    await expect(list.heading).toBeVisible();
    await expect(list.olist.retryButton).toHaveCount(0);
  });

  test('O6b: the retired tradeId and group params are dropped, q and the sheet stay (#2393)', async ({
    page,
    testPrefix,
  }) => {
    const list = new VendorsPage(page);
    await list.goto({ tradeId: 'trade-tiling', group: 'trade', q: testPrefix, trades: 1 });

    await page.waitForURL(
      (url) =>
        !url.searchParams.has('tradeId') &&
        !url.searchParams.has('group') &&
        url.searchParams.get('q') === testPrefix &&
        url.searchParams.get('trades') === '1',
    );
    await list.tradesSheet.waitForOpen();
    await list.tradesSheet.doneButton.click();
    await list.tradesSheet.waitForClosed();
    await list.olist.waitForLoaded();
    await expect(page.locator('[data-testid^="companies-chip-"]')).toHaveCount(0);
  });
});
