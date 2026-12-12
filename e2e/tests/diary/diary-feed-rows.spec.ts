/**
 * E2E: the Site diary list as a feed of photo-first rows (#2225, EPIC-21 P2.6).
 *
 * Scenarios:
 *  L1  header: title, count line, one primary "Log today", History link, no Photos card
 *  L2  week groups ("This week" / "Last week") in order, each row in its group
 *  L3  photo-first row: 5 thumbnails + "+2", title link opens the entry and Back keeps the filter,
 *      company + worker plural, area chip with the full path
 *  L4  Unfinished row: drafts leave the feed, Show all lists drafts, Continue, Discard
 *  L7  states (mocked): nothing at all -> "Log today"; filtered empty -> "Clear filters"
 *  L8  infinite scroll appends into the same week group (mocked)
 *  L9  (#2392) the title edge is the same in every row, whatever the number of pictures
 *  L10 (#2392) phone: pictures above the text, every title at the row's content edge
 *  L11 (#2392) a narrow host (480px list) stacks the pictures; the layout returns at full width
 *  L12 (#2392) the same alignment on Home, History, an Area, a task and a company
 *  DE  German: Filters button and "Diese Woche" heading
 *
 * The shared E2E database holds every other test's entries. Each test seeds data under its own
 * unique tag (`uniq`) and isolates its rows with `?q=<uniq>`; no global count is asserted.
 */

import { readFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../../fixtures/auth.js';
import { DiaryPage } from '../../pages/DiaryPage.js';
import { DiaryCapturePage } from '../../pages/DiaryCapturePage.js';
import { ToastRegion } from '../../pages/components/ToastRegion.js';
import { openAsLocaleUser } from '../../fixtures/localeUser.js';
import { seedDiaryFeed, mondayOf, uniqueTag } from '../../fixtures/diaryFeedSeed.js';
import { stubUnfinishedEmpty } from '../../fixtures/diaryMocks.js';
import { todayIso } from '../../fixtures/captureSeed.js';
import {
  createAreaViaApi,
  createDiaryEntryViaApi,
  createDraftDiaryEntryViaApi,
  createVendorViaApi,
  createWorkItemViaApi,
  deleteAreaViaApi,
  deleteDiaryEntryViaApi,
  deleteVendorViaApi,
  deleteWorkItemViaApi,
  uploadDiaryPhotoViaApi,
} from '../../fixtures/apiHelpers.js';
import {
  attentionResponse,
  installHomeMocks,
  mockHomeDiaryEntry,
  newHomeMockState,
} from '../../fixtures/homeMocks.js';
import { AreaPage } from '../../pages/AreaPage.js';
import { HistoryPage } from '../../pages/HistoryPage.js';
import { HomePage } from '../../pages/HomePage.js';
import { VendorDetailPage } from '../../pages/VendorDetailPage.js';
import { WorkItemDetailPage } from '../../pages/WorkItemDetailPage.js';

// ─────────────────────────────────────────────────────────────────────────────
// #2392: the aligned picture column
// ─────────────────────────────────────────────────────────────────────────────

/** Width of the picture column (`--feed-entry-strip-width`, 11rem) and the gap to the text. */
const STRIP_WIDTH = 176;
const STRIP_GAP = 16;
const TILE_PNG = readFileSync(new URL('../../fixtures/test-photo-100x100.png', import.meta.url));

/** Photo counts of the mocked rows, in list order. 120 shows the "99+" tile. */
const PHOTO_COUNTS = [0, 1, 2, 3, 5, 7, 120] as const;

interface MockRow {
  id: string;
  photoCount: number;
}

function mockEntryRows(): MockRow[] {
  return PHOTO_COUNTS.map((photoCount, i) => ({ id: `l9-${i}-${photoCount}`, photoCount }));
}

/** A summary row with `min(photoCount, 5)` thumbnails, like the server sends. */
function summaryRow(row: MockRow, date: string): Record<string, unknown> {
  return {
    id: row.id,
    entryType: 'general_note',
    entryDate: date,
    title: `Row ${row.photoCount} pictures`,
    body: 'Mock row.',
    metadata: null,
    status: 'saved',
    isAutomatic: false,
    isSigned: false,
    photoCount: row.photoCount,
    thumbnails: Array.from({ length: Math.min(row.photoCount, 5) }, (_, n) => ({
      id: `${row.id}-t${n}`,
      thumbnailUrl: `/mock-thumbs/${row.id}-t${n}.png`,
    })),
    photoAreas: [],
    createdBy: { id: 'u1', displayName: 'E2E Admin' },
    createdAt: `${date}T10:00:00.000Z`,
    updatedAt: `${date}T10:00:00.000Z`,
  };
}

/** Thumbnail URLs answer a real PNG: an image that fails to load with an empty alt collapses. */
async function stubThumbnails(page: Page): Promise<void> {
  await page.route('**/mock-thumbs/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'image/png', body: TILE_PNG });
  });
}

async function openMockedList(page: Page): Promise<{ diary: DiaryPage; rows: MockRow[] }> {
  const rows = mockEntryRows();
  const today = todayIso();
  await page.route('**/api/diary-entries*', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: rows.map((row) => summaryRow(row, today)),
        pagination: { page: 1, pageSize: 25, totalItems: rows.length, totalPages: 1 },
      }),
    });
  });
  await stubThumbnails(page);
  await stubUnfinishedEmpty(page);
  const diary = new DiaryPage(page);
  await diary.goto();
  await diary.waitForLoaded();
  await expect(diary.entryCards()).toHaveCount(rows.length);
  return { diary, rows };
}

/** The x where an entry row's content starts: its border plus padding (row `li` box + insets). */
async function contentEdge(row: Locator): Promise<number> {
  return row.evaluate((el) => {
    const style = getComputedStyle(el);
    return (
      el.getBoundingClientRect().left +
      parseFloat(style.borderLeftWidth) +
      parseFloat(style.paddingLeft)
    );
  });
}

async function box(locator: Locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error('element has no box');
  return b;
}

async function leftOf(locator: Locator): Promise<number> {
  const b = await locator.boundingBox();
  if (!b) throw new Error('element has no box');
  return b.x;
}

/** Poll until `read()` is within 1px of `expected`: layout settles after a resize. */
async function expectWithin(read: () => Promise<number>, expected: number, message: string) {
  await expect
    .poll(async () => Math.abs((await read()) - expected), { message })
    .toBeLessThanOrEqual(1);
}

/** Every title in `ids` starts at the same x (1px). */
async function expectSameTitleEdge(page: Page, ids: string[], where: string): Promise<void> {
  const edges = await Promise.all(
    ids.map((id) => leftOf(page.getByTestId(`diary-entry-${id}-link`))),
  );
  const first = edges[0] ?? 0;
  for (const [i, edge] of edges.entries()) {
    expect(
      Math.abs(edge - first),
      `${where}: title ${ids[i]} at ${edge}, first at ${first}`,
    ).toBeLessThanOrEqual(1);
  }
}

test.describe('Site diary feed (#2225)', { tag: '@responsive' }, () => {
  test('L1: header shows the title, the count, one Log today and the History link', async ({
    page,
    testPrefix,
  }) => {
    const diary = new DiaryPage(page);
    const seed = await seedDiaryFeed(page, testPrefix, { photoCount: 0 });
    try {
      await diary.goto();
      await diary.waitForLoaded();

      await expect(diary.heading).toHaveText('Site diary');
      await expect(diary.subtitle).toContainText(/\d+ entr(y|ies)/);
      // One primary create action, everywhere
      await expect(page.getByRole('link', { name: 'Log today', exact: true })).toHaveCount(1);
      await expect(diary.logTodayLink).toBeVisible();
      // The old Photos card is gone
      await expect(page.getByRole('heading', { name: /^Photos$/ })).toHaveCount(0);

      await diary.historyLink.click();
      await expect(page).toHaveURL((url) => url.pathname === '/history');
    } finally {
      await seed.cleanup();
    }
  });

  test('L2: entries are grouped by week, newest week first', async ({ page, testPrefix }) => {
    const diary = new DiaryPage(page);
    const seed = await seedDiaryFeed(page, testPrefix, { photoCount: 0 });
    try {
      await page.goto(`/diary?q=${encodeURIComponent(seed.uniq)}`);
      await diary.heading.waitFor({ state: 'visible' });
      await diary.waitForLoaded();

      const thisWeek = diary.weekGroup(mondayOf(todayIso()));
      const lastWeek = diary.weekGroup(mondayOf(todayIso(-7)));
      await expect(diary.weekGroups()).toHaveCount(2);
      // Order: this week above last week
      await expect(diary.weekGroups().first()).toHaveAttribute(
        'data-testid',
        `diary-week-${mondayOf(todayIso())}`,
      );
      await expect(thisWeek.getByRole('heading', { level: 2 })).toContainText('This week');
      await expect(lastWeek.getByRole('heading', { level: 2 })).toContainText('Last week');
      // The muted detail is the date range
      await expect(thisWeek.getByRole('heading', { level: 2 })).toContainText(/\d{4}/);

      for (const id of [seed.dailyLogId, seed.singleWorkerLogId, seed.deliveryId]) {
        await expect(thisWeek.getByTestId(`diary-entry-${id}`)).toBeVisible();
      }
      await expect(lastWeek.getByTestId(`diary-entry-${seed.photoNoteId}`)).toBeVisible();
      await expect(lastWeek.locator('li[data-testid^="diary-entry-"]')).toHaveCount(1);
    } finally {
      await seed.cleanup();
    }
  });

  test('L3: a row is photo-first with company, workers and the area path', async ({
    page,
    testPrefix,
  }) => {
    const diary = new DiaryPage(page);
    const seed = await seedDiaryFeed(page, testPrefix);
    try {
      await page.goto(`/diary?q=${encodeURIComponent(seed.uniq)}`);
      await diary.heading.waitFor({ state: 'visible' });
      await diary.waitForLoaded();

      // 7 photos: 5 thumbnails and a "+2" tile
      await expect(diary.thumbImages(seed.photoNoteId)).toHaveCount(5);
      await expect(diary.thumbs(seed.photoNoteId)).toContainText('+2');
      // The first line of the text only
      const photoRow = diary.entryCard(seed.photoNoteId);
      await expect(photoRow).toContainText('Progress photos from the room.');
      await expect(photoRow).not.toContainText('Second line');
      // The area chip shows the full path (parent, then area)
      await expect(diary.areaChips(seed.photoNoteId)).toContainText(seed.parentAreaName);
      await expect(diary.areaChips(seed.photoNoteId)).toContainText(seed.areaName);
      // The photo-less rows have no strip
      await expect(diary.thumbs(seed.dailyLogId)).toHaveCount(0);

      // Company and the worker plural
      const twoWorkers = diary.entryCard(seed.dailyLogId);
      await expect(twoWorkers).toContainText(seed.companyName);
      await expect(twoWorkers).toContainText('2 workers');
      const oneWorker = diary.entryCard(seed.singleWorkerLogId);
      await expect(oneWorker).toContainText('1 worker');
      await expect(oneWorker).not.toContainText('1 workers');
      // A delivery shows its free-text company
      await expect(diary.entryCard(seed.deliveryId)).toContainText(seed.companyName, {
        ignoreCase: true,
      });
      // The type badge is text, not an emoji-only glyph
      await expect(diary.typeBadge(seed.dailyLogId)).toHaveText('Daily log');

      // The title link opens the entry; Back returns to the list with the filter intact
      await diary.entryLink(seed.photoNoteId).click();
      await expect(page).toHaveURL((url) => url.pathname === `/diary/${seed.photoNoteId}`);
      await page.goBack();
      await expect(page).toHaveURL(/[?&]q=/);
      await expect(diary.searchInput).toHaveValue(seed.uniq);
      await expect(diary.entryCard(seed.photoNoteId)).toBeVisible();
    } finally {
      await seed.cleanup();
    }
  });

  test('L4: drafts leave the feed and live in the Unfinished row', async ({ page, testPrefix }) => {
    const diary = new DiaryPage(page);
    const toast = new ToastRegion(page);
    const uniq = uniqueTag(testPrefix);
    // Far-future dates keep these among the three newest drafts the row shows
    const keepId = await createDraftDiaryEntryViaApi(page, {
      entryType: 'general_note',
      entryDate: '2099-12-30',
      body: `${uniq} draft to continue`,
    });
    const discardId = await createDraftDiaryEntryViaApi(page, {
      entryType: 'general_note',
      entryDate: '2099-12-31',
      body: `${uniq} draft to discard`,
    });
    const created = [keepId, discardId];
    try {
      // Not in the saved feed
      await page.goto(`/diary?q=${encodeURIComponent(uniq)}`);
      await diary.heading.waitFor({ state: 'visible' });
      await diary.waitForLoaded();
      await expect(diary.entryCards()).toHaveCount(0);
      // ...but in the Unfinished row (which ignores the search)
      await expect(diary.unfinished).toBeVisible();
      await expect(diary.unfinishedRow(keepId)).toBeVisible();
      await expect(diary.unfinishedRow(discardId)).toBeVisible();

      // "Show all" target: drafts only, Draft badges, rows open the capture screen
      await page.goto(`/diary?status=draft&q=${encodeURIComponent(uniq)}`);
      await diary.heading.waitFor({ state: 'visible' });
      await expect(diary.entryCards()).toHaveCount(2);
      await expect(diary.getDraftBadge(keepId)).toBeVisible();
      await expect(diary.getDraftBadge(discardId)).toBeVisible();
      await expect(diary.unfinished).toHaveCount(0);
      await expect(diary.activeChipRemove('drafts')).toBeVisible();
      await expect(diary.entryLink(keepId)).toHaveAttribute('href', `/diary/${keepId}/edit`);

      // Continue opens the capture screen
      await diary.goto();
      await diary.continueLink(keepId).click();
      await expect(page).toHaveURL((url) => url.pathname === `/diary/${keepId}/edit`);
      // Let the capture screen settle before leaving it (WebKit interrupts a navigation made
      // while the screen is still loading)
      await new DiaryCapturePage(page).waitForForm();

      // Discard: dialog, confirm, toast, gone
      await diary.goto();
      await diary.discardButton(discardId).click();
      await expect(diary.discardDialog).toBeVisible();
      await diary.discardConfirm.click();
      await expect(toast.successToast.filter({ hasText: 'Draft discarded' })).toBeVisible();
      await expect(diary.unfinishedRow(discardId)).toHaveCount(0);
      const gone = await page.request.get(`/api/diary-entries/${discardId}`);
      expect(gone.status()).toBe(404);
      await expect(diary.unfinishedRow(keepId)).toBeVisible();
    } finally {
      for (const id of created) await deleteDiaryEntryViaApi(page, id);
    }
  });

  test('L7a: nothing at all shows the empty state with Log today (mocked)', async ({ page }) => {
    const diary = new DiaryPage(page);
    await page.route('**/api/diary-entries*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items: [],
          pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 0 },
        }),
      });
    });
    await diary.goto();
    await expect(diary.nothingAtAllState).toBeVisible();
    await expect(diary.nothingAtAllState).toContainText('No diary entries yet.');
    await expect(diary.nothingAtAllState.getByRole('link', { name: 'Log today' })).toBeVisible();
    await expect(diary.filteredEmptyState).toHaveCount(0);
  });

  test('L7b: a search with no match offers Clear filters', async ({ page, testPrefix }) => {
    const diary = new DiaryPage(page);
    const nothing = `${uniqueTag(testPrefix)}-nomatch`;
    await page.goto(`/diary?q=${encodeURIComponent(nothing)}`);
    await diary.heading.waitFor({ state: 'visible' });
    await expect(diary.filteredEmptyState).toBeVisible();
    await expect(diary.filteredEmptyState).toContainText('No entries match these filters');

    await diary.filteredEmptyClear.click();
    await expect(page).not.toHaveURL(/[?&]q=/);
    await expect(diary.searchInput).toHaveValue('');
    await expect(diary.filtersButton).toBeFocused();
  });

  test('L8: the next batch appends into the same week group (mocked)', async ({ page }) => {
    const diary = new DiaryPage(page);
    const makeRows = (prefix: string, date: string) =>
      Array.from({ length: 25 }, (_, i) => ({
        id: `${prefix}-${i}`,
        entryType: 'general_note',
        entryDate: date,
        title: `Row ${prefix} ${i}`,
        body: 'Mock row.',
        metadata: null,
        status: 'saved',
        isAutomatic: false,
        isSigned: false,
        photoCount: 0,
        thumbnails: [],
        photoAreas: [],
        createdBy: { id: 'u1', displayName: 'E2E Admin' },
        createdAt: `${date}T10:00:00.000Z`,
        updatedAt: `${date}T10:00:00.000Z`,
      }));
    await page.route('**/api/diary-entries*', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue();
        return;
      }
      const requested = new URL(route.request().url()).searchParams.get('page');
      const second = requested === '2';
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items: second ? makeRows('b', '2026-03-10') : makeRows('a', '2026-03-12'),
          pagination: { page: second ? 2 : 1, pageSize: 25, totalItems: 50, totalPages: 2 },
        }),
      });
    });
    await stubUnfinishedEmpty(page);

    await diary.goto();
    await diary.waitForLoaded();
    await expect(diary.entryCards()).toHaveCount(25);
    await diary.scrollToLoadMore();
    await expect(diary.entryCards()).toHaveCount(50);

    // Both pages fall in the week of Monday 2026-03-09: still one heading
    await expect(diary.weekGroups()).toHaveCount(1);
    await expect(
      diary.weekGroup('2026-03-09').locator('li[data-testid^="diary-entry-"]'),
    ).toHaveCount(50);
  });

  test('L9: every title starts at the same x, 192px right of the row content edge (mocked)', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'widths are set explicitly; run once');
    await page.setViewportSize({ width: 1440, height: 900 });
    const { diary, rows } = await openMockedList(page);

    for (const width of [1920, 1440, 1023, 768]) {
      await page.setViewportSize({ width, height: 900 });
      const first = rows[0]!;
      await expectSameTitleEdge(
        page,
        rows.map((r) => r.id),
        `${width}px`,
      );
      // 176 picture column + 16 gap from the row's content edge (3px border + 12px padding)
      await expectWithin(
        async () =>
          (await leftOf(diary.entryLink(first.id))) -
          (await contentEdge(diary.entryCard(first.id))),
        STRIP_WIDTH + STRIP_GAP,
        `${width}px: title offset from the content edge`,
      );

      for (const row of rows) {
        if (row.photoCount === 0) {
          // No placeholder element, but the column stays reserved
          await expect(diary.thumbs(row.id)).toHaveCount(0);
          continue;
        }
        const strip = await diary.thumbs(row.id).boundingBox();
        expect(
          Math.abs((strip?.width ?? 0) - STRIP_WIDTH),
          `${row.id} strip width`,
        ).toBeLessThanOrEqual(1);
      }
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    // 7 photos: 5 tiles and "+2" last, in two tile rows; 120 photos: "99+"
    const seven = rows.find((r) => r.photoCount === 7)!;
    await expect(diary.thumbs(seven.id).locator('img')).toHaveCount(5);
    const more = page.getByTestId(`diary-entry-${seven.id}-thumbs-more`);
    await expect(more).toHaveText('+2');
    const firstTile = await diary.thumbs(seven.id).locator('img').first().boundingBox();
    const moreBox = await more.boundingBox();
    expect(moreBox!.y, '"+2" sits in the second tile row').toBeGreaterThan(firstTile!.y + 20);
    const lastTile = await diary.thumbs(seven.id).locator('img').last().boundingBox();
    expect(moreBox!.x, '"+2" comes after the fifth tile').toBeGreaterThan(lastTile!.x);
    const many = rows.find((r) => r.photoCount === 120)!;
    await expect(page.getByTestId(`diary-entry-${many.id}-thumbs-more`)).toHaveText('99+');
    const five = rows.find((r) => r.photoCount === 5)!;
    await expect(page.getByTestId(`diary-entry-${five.id}-thumbs-more`)).toHaveCount(0);
  });

  test('L10: on a phone the pictures sit above the text and titles share the content edge (mocked)', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'widths are set explicitly; run once');
    await page.setViewportSize({ width: 390, height: 844 });
    const { diary, rows } = await openMockedList(page);

    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      for (const row of rows) {
        const card = diary.entryCard(row.id);
        await expectWithin(
          async () => (await leftOf(diary.entryLink(row.id))) - (await contentEdge(card)),
          0,
          `${width}px: title ${row.id} at the content edge`,
        );
        if (row.photoCount > 0) {
          const strip = await box(diary.thumbs(row.id));
          const link = await box(diary.entryLink(row.id));
          expect(strip.y + strip.height, `${row.id}: strip above the title`).toBeLessThanOrEqual(
            link.y + 1,
          );
        }
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `no sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    }
  });

  test('L11: a narrow host stacks the pictures above the text; full width brings the columns back', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'widths are set explicitly; run once');
    await page.setViewportSize({ width: 1440, height: 900 });
    const { diary, rows } = await openMockedList(page);
    const list = diary.weekGroup(mondayOf(todayIso())).locator('ul').first();
    const three = rows.find((r) => r.photoCount === 3)!;

    const stripBelowLink = async () => {
      const strip = await box(diary.thumbs(three.id));
      const link = await box(diary.entryLink(three.id));
      return strip.y + strip.height <= link.y + 1;
    };

    await expect.poll(stripBelowLink, { message: 'beside the text at full width' }).toBe(false);
    await list.evaluate((el) => {
      (el as HTMLElement).style.width = '480px';
    });
    await expect.poll(stripBelowLink, { message: 'above the text at 480px' }).toBe(true);
    await list.evaluate((el) => {
      (el as HTMLElement).style.width = '';
    });
    await expect.poll(stripBelowLink, { message: 'beside the text again' }).toBe(false);
    const strip = await box(diary.thumbs(three.id));
    const link = await box(diary.entryLink(three.id));
    expect(link.x).toBeGreaterThan(strip.x + strip.width - 1);
  });

  test('L12 (Home, mocked): Latest from the site aligns rows with and without pictures', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'widths are set explicitly; run once');
    const withThree = {
      ...mockHomeDiaryEntry({ id: 'l12-home-3', title: 'Home row three pictures', photoCount: 3 }),
      thumbnails: [0, 1, 2].map((n) => ({
        id: `l12-home-3-t${n}`,
        thumbnailUrl: `/mock-thumbs/l12-home-3-t${n}.png`,
      })),
    };
    const without = mockHomeDiaryEntry({ id: 'l12-home-0', title: 'Home row no pictures' });
    const state = newHomeMockState({
      attention: attentionResponse(),
      diary: [withThree, without],
    });
    await installHomeMocks(page, state);
    await stubThumbnails(page);

    for (const width of [1440, 900]) {
      await page.setViewportSize({ width, height: 900 });
      const home = new HomePage(page);
      await home.goto();
      await home.waitForSectionsLoaded();
      await expect(home.latestRows()).toHaveCount(2);
      await expectSameTitleEdge(page, ['l12-home-3', 'l12-home-0'], `Home at ${width}px`);
      for (const id of ['l12-home-3', 'l12-home-0']) {
        await expect(page.getByTestId(`diary-entry-${id}-type`)).toBeVisible();
        await expect(page.getByTestId(`diary-entry-${id}-link`)).toBeVisible();
      }
    }
  });

  test('L12 (History, Area, task and company): rows with and without pictures share the title edge', async ({
    page,
    testPrefix,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'widths are set explicitly; run once');
    test.slow();
    const uniq = uniqueTag(testPrefix);
    const today = todayIso();
    const areaId = await createAreaViaApi(page, { name: `L12 Area ${uniq}` });
    const companyName = `L12 Company ${uniq}`;
    const companyId = await createVendorViaApi(page, { name: companyName });
    const taskId = await createWorkItemViaApi(page, {
      title: `L12 Task ${uniq}`,
      areaId,
      assignedVendorId: companyId,
      startDate: todayIso(-1),
      endDate: todayIso(1),
    });
    const entryIds: string[] = [];
    const makeEntry = async (label: string, photos: number): Promise<string> => {
      const id = await createDiaryEntryViaApi(page, {
        entryType: 'daily_log',
        entryDate: today,
        title: `${uniq} ${label}`,
        body: `Entry with ${photos} pictures.`,
        metadata: { vendorId: companyId, workersOnSite: 2 },
      });
      entryIds.push(id);
      for (let i = 0; i < photos; i++) await uploadDiaryPhotoViaApi(page, id, { areaId });
      return id;
    };
    try {
      const three = await makeEntry('three pictures', 3);
      const one = await makeEntry('one picture', 1);
      const none = await makeEntry('no pictures', 0);

      for (const width of [1440, 900]) {
        await page.setViewportSize({ width, height: 900 });

        // History with site diary entries
        const history = new HistoryPage(page);
        await history.goto({ q: uniq, include: 'diary' });
        await expect(history.diaryCards()).toHaveCount(3);
        await expectSameTitleEdge(page, [three, one, none], `History at ${width}px`);

        // The Area page: only entries with a picture tagged here
        const area = new AreaPage(page);
        await area.goto(areaId);
        await expect(page.getByTestId(`diary-entry-${three}`)).toBeVisible();
        await expect(page.getByTestId(`diary-entry-${one}`)).toBeVisible();
        await expectSameTitleEdge(page, [three, one], `Area at ${width}px`);
        await expect(page.getByTestId(`diary-entry-${three}-type`)).toBeVisible();

        // A task's Site diary tab: the company block holds all three
        const task = new WorkItemDetailPage(page);
        await task.goto(taskId, { tab: 'diary' });
        await expect(task.diaryCompanyBlock).toBeVisible();
        await expect(task.diaryCompanyBlock.locator('li[data-testid^="diary-entry-"]')).toHaveCount(
          3,
        );
        await expectSameTitleEdge(page, [three, one, none], `Task at ${width}px`);

        // The company's Site diary tab
        const company = new VendorDetailPage(page);
        await company.goto(companyId, 'diary');
        await expect(company.diary).toBeVisible();
        await expect(company.diary.locator('li[data-testid^="diary-entry-"]')).toHaveCount(3);
        await expectSameTitleEdge(page, [three, one, none], `Company at ${width}px`);

        // Badge, title and facts are visible in every row of the last host
        for (const id of [three, one, none]) {
          const row = page.getByTestId(`diary-entry-${id}`);
          await expect(page.getByTestId(`diary-entry-${id}-type`)).toBeVisible();
          await expect(page.getByTestId(`diary-entry-${id}-link`)).toBeVisible();
          await expect(row).toContainText('2 workers');
        }
      }
    } finally {
      for (const id of entryIds) await deleteDiaryEntryViaApi(page, id).catch(() => undefined);
      await deleteWorkItemViaApi(page, taskId).catch(() => undefined);
      await deleteVendorViaApi(page, companyId).catch(() => undefined);
      await deleteAreaViaApi(page, areaId).catch(() => undefined);
    }
  });

  test('DE: the German page has the Filter button and the "Diese Woche" heading', async ({
    browser,
    page,
    testPrefix,
  }) => {
    const seed = await seedDiaryFeed(page, testPrefix, { photoCount: 0 });
    const session = await openAsLocaleUser(
      browser,
      page,
      testPrefix,
      `/diary?q=${encodeURIComponent(seed.uniq)}`,
      'de',
    );
    try {
      const diary = new DiaryPage(session.page);
      await expect(diary.filtersButton).toHaveText('Filter');
      await expect(
        diary.weekGroup(mondayOf(todayIso())).getByRole('heading', { level: 2 }),
      ).toContainText('Diese Woche');
      await expect(diary.logTodayLink).toHaveText('Heute erfassen');
    } finally {
      await session.dispose();
      await seed.cleanup();
    }
  });
});
