/**
 * E2E tests for the page width (#2391, EPIC-21).
 *
 * `PageLayout` has one width. Pages that gain room use it by placing sections side by side with a
 * container query: Home and History split from a 64rem page, the Settings card pages (Project
 * setup, Account, Integrations) go two-up from a 56rem page, Backups shows its three scheduler
 * facts in one row from 56rem. Below those widths nothing changes (AC 5).
 *
 * Scenarios:
 *  W1  The project's own viewport (tablet and phone): Home, History, Project setup, Account,
 *      Integrations, Backups, Users and the Site diary keep their column
 *  W2  Explicit widths (390, 768, 900, 1440, 1920) for Home, History, the three card pages,
 *      Backups and Users
 *  W3  Home has the same left and right edge as the Tasks list at 1440 and 1920
 *  W4  Settings cards: two-up from 56rem, cards of one row have the same height, House spans both
 *      columns and its fields stay short (Project setup, Account, Integrations)
 *  W5  Integrations: intro stays a reading measure, the last card spans the whole grid
 *  W6  Pulse tiles: one per row in a half column, three per row from 82rem and at 768px
 *  W7  Backups scheduler facts: three in one row at 1440, stacked at 900
 *  W8  History filters stay in view while the feed scrolls (sticky) and stay reachable on a
 *      short window
 *  W9  Sheets and dialogs are not trapped in a page container (900px status sheet, 390px full
 *      screen dialogs)
 *  W10 Site diary list width from 390 to 1920 px (#2399): 900px frame below 1024px, PageLayout's
 *      frame from 1024px
 *  W11 Site diary at 1920 px: search field and Unfinished actions keep a reading width, a long
 *      preview line is wider than 640px and stays inside its row
 *
 * Widths are set explicitly, so every width test runs in the desktop project only; W1 runs in the
 * tablet and phone projects. Home and History data are mocked; the settings pages use the real
 * backend (Integrations and the scheduler status are mocked). Synthetic data only.
 */

import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../../fixtures/auth.js';
import { BackupsPage } from '../../pages/BackupsPage.js';
import { DiaryPage } from '../../pages/DiaryPage.js';
import { HistoryPage } from '../../pages/HistoryPage.js';
import { HomePage } from '../../pages/HomePage.js';
import { INTEGRATION_ANCHORS, IntegrationsPage } from '../../pages/IntegrationsPage.js';
import { ProfilePage } from '../../pages/ProfilePage.js';
import { ProjectSetupPage } from '../../pages/ProjectSetupPage.js';
import { UserManagementPage } from '../../pages/UserManagementPage.js';
import { WorkItemsPage } from '../../pages/WorkItemsPage.js';
import {
  agendaItem,
  attentionResponse,
  dayOffset,
  installHomeMocks,
  lateTaskRow,
  mockHomeDiaryEntry,
  newHomeMockState,
  weekResponse,
} from '../../fixtures/homeMocks.js';
import { mockSystemEvent } from '../../fixtures/systemEventMocks.js';

const TOLERANCE = 1;
const PAGE_GUTTER_PHONE = 32;
const PAGE_GUTTER_TABLET = 128;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function box(locator: Locator): Promise<Box> {
  const b = await locator.boundingBox();
  if (!b) throw new Error('element has no box');
  return b;
}

async function resize(page: Page, width: number, height = 900): Promise<void> {
  await page.setViewportSize({ width, height });
}

/** Poll until `read()` is within the tolerance of `expected` (layout settles after a resize). */
async function expectNear(
  read: () => Promise<number>,
  expected: number | (() => Promise<number>),
  message: string,
): Promise<void> {
  await expect
    .poll(
      async () => {
        const target = typeof expected === 'number' ? expected : await expected();
        return Math.abs((await read()) - target);
      },
      { message },
    )
    .toBeLessThanOrEqual(TOLERANCE);
}

/** The page content width the spec's table gives for a viewport (the "wrapper"). */
function wrapperAt(width: number): number {
  if (width < 768) return width - PAGE_GUTTER_PHONE;
  if (width < 1024) return width - PAGE_GUTTER_TABLET;
  return Math.min(width - 240 - PAGE_GUTTER_TABLET, 1336);
}

/** Settings grid: one 40rem column until a 56rem page, then the whole wrapper. */
function settingsGridAt(width: number): number {
  const wrapper = wrapperAt(width);
  return wrapper >= 896 ? wrapper : Math.min(wrapper, 640);
}

/** History: below 1024px the layout keeps 48rem, from 1024px the whole wrapper. */
function historyLayoutAt(width: number): number {
  const wrapper = wrapperAt(width);
  return width < 1024 ? Math.min(wrapper, 768) : wrapper;
}

/** Site diary list: 900px frame with 24px padding below 1024px, PageLayout's frame from 1024px. */
function diaryListAt(width: number): number {
  if (width < 768) return width - PAGE_GUTTER_PHONE;
  if (width < 1024) return Math.min(width - 112, 852);
  return wrapperAt(width);
}

const LONG_PREVIEW = `${'Preview text of a long first line. '.repeat(9)}`.slice(0, 300);

function diaryEntry(id: string, title: string, body: string, status = 'saved') {
  const date = '2026-03-12';
  return {
    id,
    entryType: 'general_note',
    entryDate: date,
    title,
    body,
    metadata: null,
    status,
    isAutomatic: false,
    isSigned: false,
    photoCount: 0,
    thumbnails: [],
    photoAreas: [],
    createdBy: { id: 'u1', displayName: 'E2E Admin' },
    createdAt: `${date}T10:00:00.000Z`,
    updatedAt: `${date}T10:00:00.000Z`,
  };
}

/** Open the Site diary with a mocked list and mocked drafts (`Unfinished` card when any). */
async function openDiary(
  page: Page,
  options: {
    entries?: Array<Record<string, unknown>>;
    drafts?: Array<Record<string, unknown>>;
  } = {},
): Promise<DiaryPage> {
  const entries = options.entries ?? [diaryEntry('pw-e1', 'Mock entry one', 'Short preview.')];
  const drafts = options.drafts ?? [];
  await page.route(
    (url) => url.pathname === '/api/diary-entries',
    async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      const isDraft = new URL(route.request().url()).searchParams.get('status') === 'draft';
      const items = isDraft ? drafts : entries;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          items,
          pagination: {
            page: 1,
            pageSize: isDraft ? 3 : 25,
            totalItems: items.length,
            totalPages: items.length > 0 ? 1 : 0,
          },
        }),
      });
    },
  );
  const diary = new DiaryPage(page);
  await diary.goto();
  await diary.waitForLoaded();
  await expect(diary.entryCards()).toHaveCount(entries.length);
  if (drafts.length > 0) await expect(diary.unfinished).toBeVisible();
  return diary;
}

const MOCK_DRAFTS = [
  diaryEntry('pw-draft-short', 'Short draft', '', 'draft'),
  diaryEntry(
    'pw-draft-long',
    `Long draft title ${'with many words '.repeat(10)}`.trim(),
    '',
    'draft',
  ),
];

/** The `.content` block of a `PageLayout` page (the last child of its container under `main`). */
function pageContent(page: Page): Locator {
  return page.locator('main > :first-child > :last-child');
}

/** The grid element of a Settings page: the direct parent of its cards. */
function gridOf(card: Locator): Locator {
  return card.locator('..');
}

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  // Polled: right after a resize the document width settles a frame later
  await expect
    .poll(
      () =>
        page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      { message: 'no sideways page scroll' },
    )
    .toBeLessThanOrEqual(0);
}

function isDesktop(testInfo: { project: { name: string } }): boolean {
  return testInfo.project.name === 'desktop';
}

// ─────────────────────────────────────────────────────────────────────────────
// Mock data
// ─────────────────────────────────────────────────────────────────────────────

function lateRows(count: number) {
  return Array.from({ length: count }, (_, i) =>
    lateTaskRow({ id: `pw-${i + 1}`, title: `Mock task ${i + 1}` }),
  );
}

async function openHome(page: Page, lateCount = 2): Promise<HomePage> {
  const state = newHomeMockState({
    attention: attentionResponse({ rows: lateRows(lateCount) }),
    week: weekResponse([
      agendaItem({ id: 'pw-w1', kind: 'starts', date: dayOffset(0) }),
      agendaItem({ id: 'pw-w2', kind: 'ends', date: dayOffset(2) }),
    ]),
    diary: [
      mockHomeDiaryEntry({ id: 'pw-d1', title: 'Mock latest entry one' }),
      mockHomeDiaryEntry({ id: 'pw-d2', title: 'Mock latest entry two' }),
    ],
  });
  await installHomeMocks(page, state);
  const home = new HomePage(page);
  await home.goto();
  await home.waitForSectionsLoaded();
  await expect(home.needsAttention).toBeVisible();
  await expect(home.pulseTiles()).toHaveCount(3);
  return home;
}

function mockHistoryEvents(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, n) =>
    mockSystemEvent({
      id: `pw-event-${n}`,
      createdAt: `2026-03-14T${String(23 - Math.floor(n / 4)).padStart(2, '0')}:${String(
        59 - (n % 4) * 10,
      ).padStart(2, '0')}:00.000Z`,
      metadata: {
        v: 1,
        event: 'status_changed',
        from: 'not_started',
        to: 'in_progress',
        subjectLabel: `Mock task ${n}`,
      },
    }),
  );
}

async function openHistory(page: Page, count = 12): Promise<HistoryPage> {
  await page.route('**/api/history*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: mockHistoryEvents(count),
        pagination: { page: 1, pageSize: 50, totalItems: count, totalPages: 1 },
        hiddenCount: 0,
        object: null,
      }),
    });
  });
  const history = new HistoryPage(page);
  await history.goto();
  await expect(history.eventRows().first()).toBeVisible();
  return history;
}

async function openIntegrations(page: Page): Promise<IntegrationsPage> {
  const integrations = new IntegrationsPage(page);
  await integrations.mockStatus();
  await integrations.mockProbe({ reachable: true });
  await integrations.goto();
  await expect(integrations.heading).toBeVisible();
  await expect(integrations.chip('paperless')).toBeVisible();
  return integrations;
}

async function openBackups(page: Page, enabled: boolean): Promise<BackupsPage> {
  const backups = new BackupsPage(page);
  await backups.mockSchedulerStatus(
    200,
    enabled
      ? {
          enabled: true,
          lastRun: null,
          nextRuns: ['2030-01-02T02:00:00.000Z', '2030-01-03T02:00:00.000Z'],
        }
      : { enabled: false, lastRun: null, nextRuns: [] },
  );
  await backups.goto();
  await expect(backups.heading).toBeVisible();
  await expect(backups.schedulerSection).toBeVisible();
  return backups;
}

// ─────────────────────────────────────────────────────────────────────────────
// W1: the project's own viewport
// ─────────────────────────────────────────────────────────────────────────────

test.describe('Page width on tablet and phone (W1)', { tag: '@responsive' }, () => {
  test('W1: every page keeps its column at the project viewport', async ({ page }, testInfo) => {
    test.skip(isDesktop(testInfo), 'desktop widths are covered by W2');
    test.slow();
    const width = page.viewportSize()?.width ?? 0;
    expect(width, 'tablet or phone viewport').toBeLessThan(1024);
    const wrapper = wrapperAt(width);
    const card = Math.min(wrapper, 640);

    const home = await openHome(page);
    await expectNear(async () => (await box(home.needsAttention)).width, wrapper, 'Home section');
    await expectNear(async () => (await box(home.latest)).width, wrapper, 'Home latest');
    await expectNear(
      async () => (await box(home.needsAttention)).x,
      async () => (await box(home.pulse)).x,
      'Home sections share the left edge',
    );

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const history = await openHistory(page);
    await expectNear(
      async () => (await box(history.page.getByTestId('history-feed'))).width,
      Math.min(wrapper, 768),
      'History feed',
    );

    const setup = new ProjectSetupPage(page);
    await setup.goto();
    await expect(setup.house).toBeVisible();
    await expectNear(async () => (await box(setup.house)).width, card, 'Project setup card');

    const profile = new ProfilePage(page);
    await profile.goto();
    await expect(profile.profileSection).toBeVisible();
    await expectNear(async () => (await box(profile.profileSection)).width, card, 'Account card');

    const integrations = await openIntegrations(page);
    await expectNear(
      async () => (await box(integrations.card('paperless'))).width,
      card,
      'Integrations card',
    );

    const backups = await openBackups(page, true);
    await expectNear(
      async () => (await box(backups.schedulerSection)).width,
      wrapper,
      'Backups scheduler card',
    );

    const users = new UserManagementPage(page);
    await users.goto();
    await expect(users.heading).toBeVisible();
    await expectNear(async () => (await box(pageContent(page))).width, wrapper, 'Users content');

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const diary = await openDiary(page);
    await expectNear(
      async () => (await box(diary.timeline)).width,
      diaryListAt(width),
      'Site diary',
    );
    await expectNoSidewaysScroll(page);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// W2: explicit widths
// ─────────────────────────────────────────────────────────────────────────────

const WIDTHS = [390, 768, 900, 1440, 1920] as const;

test.describe('Page width at explicit widths (W2)', { tag: '@responsive' }, () => {
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern to declare no fixtures
  test.beforeEach(async ({}, testInfo) => {
    test.skip(!isDesktop(testInfo), 'explicit widths run once, in the desktop project');
  });

  test('W2: Project setup grid is 358 / 640 / 640 / 1072 / 1336 wide', async ({ page }) => {
    await resize(page, 1440);
    const setup = new ProjectSetupPage(page);
    await setup.goto();
    await expect(setup.house).toBeVisible();
    for (const width of WIDTHS) {
      await resize(page, width);
      await expectNear(
        async () => (await box(gridOf(setup.house))).width,
        settingsGridAt(width),
        `Project setup grid at ${width}px`,
      );
    }
  });

  test('W2: Account grid is 358 / 640 / 640 / 1072 / 1336 wide', async ({ page }) => {
    await resize(page, 1440);
    const profile = new ProfilePage(page);
    await profile.goto();
    await expect(profile.profileSection).toBeVisible();
    for (const width of WIDTHS) {
      await resize(page, width);
      await expectNear(
        async () => (await box(gridOf(profile.profileSection))).width,
        settingsGridAt(width),
        `Account grid at ${width}px`,
      );
    }
  });

  test('W2: Integrations grid is 358 / 640 / 640 / 1072 / 1336 wide', async ({ page }) => {
    await resize(page, 1440);
    const integrations = await openIntegrations(page);
    for (const width of WIDTHS) {
      await resize(page, width);
      await expectNear(
        async () => (await box(gridOf(integrations.card('paperless')))).width,
        settingsGridAt(width),
        `Integrations grid at ${width}px`,
      );
    }
    await expectNoSidewaysScroll(page);
  });

  test('W2: History layout is 358 / 640 / 768 / 1072 / 1336 wide, the feed 760 / 1024 from 1440', async ({
    page,
  }) => {
    await resize(page, 1440);
    const history = await openHistory(page);
    const feed = page.getByTestId('history-feed');
    const layoutWidth = async () => {
      const filters = await box(history.filters);
      const results = await box(feed);
      return (
        Math.max(filters.x + filters.width, results.x + results.width) -
        Math.min(filters.x, results.x)
      );
    };
    for (const width of WIDTHS) {
      await resize(page, width);
      await expectNear(layoutWidth, historyLayoutAt(width), `History layout at ${width}px`);
    }
    await resize(page, 1440);
    await expectNear(async () => (await box(feed)).width, 760, 'History feed at 1440px');
    await resize(page, 1920);
    await expectNear(async () => (await box(feed)).width, 1024, 'History feed at 1920px');
    await expectNoSidewaysScroll(page);
  });

  test('W2: Home sections span 358 / 640 / 772 / 1072 / 1336', async ({ page }) => {
    await resize(page, 1440);
    const home = await openHome(page);
    for (const width of WIDTHS) {
      await resize(page, width);
      await expectNear(
        async () => (await box(home.latest)).width,
        wrapperAt(width),
        `Home layout at ${width}px`,
      );
    }
    // Split: the two stacks sit side by side from 1392px (a 64rem page) and not at 1391px
    await resize(page, 1392);
    await expect
      .poll(async () => (await box(home.thisWeek)).x > (await box(home.needsAttention)).x)
      .toBe(true);
    await resize(page, 1391);
    await expect
      .poll(async () => Math.abs((await box(home.thisWeek)).x - (await box(home.needsAttention)).x))
      .toBeLessThanOrEqual(TOLERANCE);
  });

  test('W2: Backups and Users fill 358 / 640 / 772 / 1072 / 1336', async ({ page }) => {
    await resize(page, 1440);
    const backups = await openBackups(page, true);
    for (const width of WIDTHS) {
      await resize(page, width);
      await expectNear(
        async () => (await box(backups.schedulerSection)).width,
        wrapperAt(width),
        `Backups card at ${width}px`,
      );
    }
    const users = new UserManagementPage(page);
    await users.goto();
    await expect(users.heading).toBeVisible();
    for (const width of WIDTHS) {
      await resize(page, width);
      await expectNear(
        async () => (await box(pageContent(page))).width,
        wrapperAt(width),
        `Users content at ${width}px`,
      );
    }
  });

  // ── W3 ────────────────────────────────────────────────────────────────────

  test('W3: Home has the same left and right edges as the Tasks list', async ({
    page,
    context,
  }) => {
    test.slow();
    for (const width of [1440, 1920]) {
      await resize(page, width);
      const home = await openHome(page);
      const homeBox = await box(home.latest);

      const tasksPage = await context.newPage();
      try {
        await tasksPage.setViewportSize({ width, height: 900 });
        const tasks = new WorkItemsPage(tasksPage);
        await tasks.goto();
        await expect(tasks.list).toBeVisible();
        const listBox = await box(tasks.list);
        expect(Math.abs(homeBox.x - listBox.x), `left edge at ${width}px`).toBeLessThanOrEqual(
          TOLERANCE,
        );
        expect(
          Math.abs(homeBox.x + homeBox.width - (listBox.x + listBox.width)),
          `right edge at ${width}px`,
        ).toBeLessThanOrEqual(TOLERANCE);
      } finally {
        await tasksPage.close();
      }
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  test('W3: the Site diary list, heading and Unfinished card start at the Tasks list edge', async ({
    page,
    context,
  }) => {
    test.slow();
    for (const width of [1440, 1920]) {
      await resize(page, width);
      const diary = await openDiary(page, { drafts: MOCK_DRAFTS });
      const tasksPage = await context.newPage();
      try {
        await tasksPage.setViewportSize({ width, height: 900 });
        const tasks = new WorkItemsPage(tasksPage);
        await tasks.goto();
        await expect(tasks.list).toBeVisible();
        const listBox = await box(tasks.list);
        const timeline = await box(diary.timeline);
        expect(Math.abs(timeline.x - listBox.x), `list left at ${width}px`).toBeLessThanOrEqual(
          TOLERANCE,
        );
        expect(
          Math.abs(timeline.x + timeline.width - (listBox.x + listBox.width)),
          `list right at ${width}px`,
        ).toBeLessThanOrEqual(TOLERANCE);
        expect(
          Math.abs((await box(diary.heading)).x - listBox.x),
          `heading left at ${width}px`,
        ).toBeLessThanOrEqual(TOLERANCE);
        expect(
          Math.abs((await box(diary.unfinished)).x - listBox.x),
          `Unfinished card left at ${width}px`,
        ).toBeLessThanOrEqual(TOLERANCE);
      } finally {
        await tasksPage.close();
      }
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  });

  // ── W10 ───────────────────────────────────────────────────────────────────

  test('W10: the Site diary list is 358 / 656 / 788 / 852 / 656 / 1072 / 1336 wide', async ({
    page,
  }) => {
    await resize(page, 1440);
    const diary = await openDiary(page);
    for (const width of [390, 768, 900, 1023, 1024, 1440, 1920]) {
      await resize(page, width);
      await expectNear(
        async () => (await box(diary.timeline)).width,
        diaryListAt(width),
        `Site diary list at ${width}px`,
      );
      await expectNoSidewaysScroll(page);
    }
    await resize(page, 320);
    await expectNoSidewaysScroll(page);
  });

  // ── W11 ───────────────────────────────────────────────────────────────────

  test('W11: at 1920px the search field and Unfinished actions keep a reading width, the preview fills its row', async ({
    page,
  }) => {
    await resize(page, 1920, 900);
    const diary = await openDiary(page, {
      entries: [diaryEntry('pw-long', 'Mock long entry', LONG_PREVIEW)],
      drafts: MOCK_DRAFTS,
    });

    const preview = diary.entryCard('pw-long').locator('p', { hasText: 'Preview text' });
    // The preview line has no reading measure of its own: it uses the row's text column
    const previewBox = await box(preview);
    const rowBox = await box(diary.entryCard('pw-long'));
    expect(previewBox.width, 'preview line is wider than 640px').toBeGreaterThan(640);
    expect(previewBox.x + previewBox.width, 'preview stays inside its row').toBeLessThanOrEqual(
      rowBox.x + rowBox.width + TOLERANCE,
    );
    const search = await box(diary.searchInput);
    expect(search.width, 'search field').toBeLessThanOrEqual(640 + TOLERANCE);
    // Filters follows the search field after one 12px gap
    await expectNear(
      async () => (await box(diary.filtersButton)).x - (search.x + search.width),
      12,
      'gap between search field and Filters',
    );

    // Both Continue links share a left edge, close to the text column
    const shortRow = diary.unfinishedRow('pw-draft-short').locator(':scope > :first-child');
    const shortContinue = await box(diary.continueLink('pw-draft-short'));
    const longContinue = await box(diary.continueLink('pw-draft-long'));
    const titleLeft = (await box(shortRow)).x;
    expect(Math.abs(shortContinue.x - longContinue.x), 'Continue left edges').toBeLessThanOrEqual(
      TOLERANCE,
    );
    expect(
      shortContinue.x - titleLeft,
      'Continue within 640px + 12px of the text',
    ).toBeLessThanOrEqual(640 + 12 + TOLERANCE);

    // The Filters panel opens inside the viewport
    await diary.openFilters();
    const panel = await box(diary.filtersPanel);
    expect(panel.x, 'panel left').toBeGreaterThanOrEqual(0);
    expect(panel.y, 'panel top').toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width, 'panel right').toBeLessThanOrEqual(1920);
    expect(panel.y + panel.height, 'panel bottom').toBeLessThanOrEqual(900);
  });

  // ── W4 ────────────────────────────────────────────────────────────────────

  test('W4: Project setup is two-up at 1440, one column at 900; rows have equal heights', async ({
    page,
  }) => {
    const setup = new ProjectSetupPage(page);
    const cost = setup.costCategories.section;
    const purchase = setup.purchaseCategories.section;
    const orientations = setup.orientations.section;

    await resize(page, 900);
    await setup.goto();
    await expect(setup.house).toBeVisible();
    await expectNear(
      async () => (await box(cost)).x,
      async () => (await box(purchase)).x,
      'one column at 900',
    );
    expect((await box(purchase)).y).toBeGreaterThan((await box(cost)).y);

    await resize(page, 1440);
    await expect
      .poll(async () => (await box(purchase)).x - (await box(cost)).x, { message: 'two columns' })
      .toBeGreaterThan(100);
    await expectNear(
      async () => (await box(cost)).y,
      async () => (await box(purchase)).y,
      'Cost and Purchase top',
    );
    await expectNear(
      async () => (await box(cost)).height,
      async () => (await box(purchase)).height,
      'Cost and Purchase have the same height',
    );
    await expectNear(
      async () => (await box(orientations)).y,
      async () => (await box(setup.pointers)).y,
      'Orientations and pointers top',
    );
    await expectNear(
      async () => (await box(orientations)).height,
      async () => (await box(setup.pointers)).height,
      'Orientations and pointers have the same height',
    );

    // House spans both columns; its name field stays short at 1920 (AC 4)
    await resize(page, 1920);
    await expectNear(
      async () => (await box(setup.house)).width,
      async () => (await box(gridOf(setup.house))).width,
      'House spans the grid',
    );
    expect(
      (await box(setup.houseName)).width,
      'house name field is at most 45rem',
    ).toBeLessThanOrEqual(720 + TOLERANCE);
  });

  test('W4: Account is two-up at 1440, one column at 900; rows have equal heights', async ({
    page,
  }) => {
    const profile = new ProfilePage(page);
    await resize(page, 900);
    await profile.goto();
    await expect(profile.profileSection).toBeVisible();
    await expectNear(
      async () => (await box(profile.profileSection)).x,
      async () => (await box(profile.syncSection)).x,
      'one column at 900',
    );

    await resize(page, 1440);
    await expect
      .poll(async () => (await box(profile.syncSection)).x - (await box(profile.profileSection)).x)
      .toBeGreaterThan(100);
    await expectNear(
      async () => (await box(profile.profileSection)).y,
      async () => (await box(profile.syncSection)).y,
      'Your details and sync top',
    );
    await expectNear(
      async () => (await box(profile.profileSection)).height,
      async () => (await box(profile.syncSection)).height,
      'Your details and sync have the same height',
    );
    await expectNear(
      async () => (await box(profile.preferencesSection)).height,
      async () => (await box(profile.passwordSection)).height,
      'Preferences and Password have the same height',
    );
  });

  test('W4: Integrations cards of a row have the same height and top at 1440', async ({ page }) => {
    await resize(page, 1440);
    const integrations = await openIntegrations(page);
    const pairs = [
      ['paperless', 'ai'],
      ['single-sign-on', 'calendar-contacts'],
      ['automatic-backups', 'history'],
      ['currency-vat', 'photos'],
    ] as const;
    for (const [left, right] of pairs) {
      const l = integrations.card(left);
      const r = integrations.card(right);
      await expect
        .poll(async () => (await box(r)).x - (await box(l)).x, { message: `${left} | ${right}` })
        .toBeGreaterThan(100);
      await expectNear(async () => (await box(l)).y, (await box(r)).y, `${left} | ${right} top`);
      await expectNear(
        async () => (await box(l)).height,
        async () => (await box(r)).height,
        `${left} | ${right} height`,
      );
    }
  });

  // ── W5 ────────────────────────────────────────────────────────────────────

  test('W5: the intro keeps a reading measure and the last card spans the grid', async ({
    page,
  }) => {
    await resize(page, 1920);
    const integrations = await openIntegrations(page);
    expect((await box(integrations.intro)).width, 'intro at 1920').toBeLessThanOrEqual(
      640 + TOLERANCE,
    );

    const last = integrations.card(INTEGRATION_ANCHORS[INTEGRATION_ANCHORS.length - 1]!);
    const grid = gridOf(integrations.card('paperless'));
    for (const width of [1920, 1440, 900]) {
      await resize(page, width);
      await expectNear(
        async () => (await box(last)).x,
        async () => (await box(grid)).x,
        `last card left edge at ${width}px`,
      );
      await expectNear(
        async () => (await box(last)).width,
        async () => (await box(grid)).width,
        `last card spans the grid at ${width}px`,
      );
    }
    // In two-up it is a row of its own, below the pair above it
    await resize(page, 1440);
    const photos = await box(integrations.card('photos'));
    expect((await box(last)).y).toBeGreaterThanOrEqual(photos.y + photos.height - TOLERANCE);
  });

  // ── W6 ────────────────────────────────────────────────────────────────────

  test('W6: Pulse tiles are one per row at 1440, three per row at 1920 and 768', async ({
    page,
  }) => {
    await resize(page, 1440);
    const home = await openHome(page);
    const tiles = [0, 1, 2].map((i) => home.pulseTiles().nth(i));

    await expect
      .poll(async () => {
        const [a, b, c] = await Promise.all(tiles.map((t) => box(t)));
        return [Math.abs(a!.x - b!.x) <= TOLERANCE, b!.y > a!.y, c!.y > b!.y];
      })
      .toEqual([true, true, true]);

    for (const width of [1920, 768]) {
      await resize(page, width);
      await expect
        .poll(
          async () => {
            const [a, b, c] = await Promise.all(tiles.map((t) => box(t)));
            return [
              Math.abs(a!.y - b!.y) <= TOLERANCE,
              Math.abs(b!.y - c!.y) <= TOLERANCE,
              b!.x > a!.x,
              c!.x > b!.x,
            ];
          },
          { message: `three tiles in one row at ${width}px` },
        )
        .toEqual([true, true, true, true]);
    }
  });

  // ── W7 ────────────────────────────────────────────────────────────────────

  test('W7: the three scheduler facts share a row at 1440 and stack at 900', async ({ page }) => {
    await resize(page, 1440);
    const backups = await openBackups(page, true);
    const facts = backups.schedulerSection.locator('dl > div');
    await expect(facts).toHaveCount(3);

    await expect
      .poll(async () => {
        const boxes = await Promise.all([0, 1, 2].map((i) => box(facts.nth(i))));
        return [
          Math.abs(boxes[0]!.y - boxes[1]!.y) <= TOLERANCE,
          Math.abs(boxes[1]!.y - boxes[2]!.y) <= TOLERANCE,
          boxes[1]!.x > boxes[0]!.x,
          boxes[2]!.x > boxes[1]!.x,
        ];
      })
      .toEqual([true, true, true, true]);

    await resize(page, 900);
    await expect
      .poll(async () => {
        const boxes = await Promise.all([0, 1, 2].map((i) => box(facts.nth(i))));
        return [
          boxes[1]!.y > boxes[0]!.y,
          boxes[2]!.y > boxes[1]!.y,
          Math.abs(boxes[0]!.x - boxes[1]!.x) <= TOLERANCE,
          Math.abs(boxes[1]!.x - boxes[2]!.x) <= TOLERANCE,
        ];
      })
      .toEqual([true, true, true, true]);
  });

  // ── W8 ────────────────────────────────────────────────────────────────────

  test('W8: the History filters stay in view while the feed scrolls', async ({ page }) => {
    await resize(page, 1440, 900);
    const history = await openHistory(page, 40);
    const column = page.locator('[data-sticky-column]');
    await expect(column).toBeVisible();

    await page.evaluate(() => window.scrollTo(0, 1500));
    await expect
      .poll(() => page.evaluate(() => window.scrollY), { message: 'page scrolled' })
      .toBeGreaterThan(500);
    // Top bar 56px + 16px offset; the focus ring padding allows a few pixels
    await expect
      .poll(async () => Math.abs((await box(column)).y - (56 + 16)), {
        message: 'filters stay under the top bar',
      })
      .toBeLessThanOrEqual(4);
    await expect(history.searchInput).toBeInViewport();
    await history.searchInput.fill('Mock');
    await expect(history.searchInput).toHaveValue('Mock');
    await expectNoSidewaysScroll(page);
  });

  test('W8: on a short window the last filter control can be reached and focused', async ({
    page,
  }) => {
    await resize(page, 1440, 500);
    const history = await openHistory(page, 40);
    await expect(page.locator('[data-sticky-column]')).toBeVisible();

    await page.evaluate(() => window.scrollTo(0, 1500));
    await history.includeDiaryCheckbox.scrollIntoViewIfNeeded();
    await history.includeDiaryCheckbox.focus();
    await expect(history.includeDiaryCheckbox).toBeFocused();
    await expect(history.includeDiaryCheckbox).toBeInViewport();
    await expectNoSidewaysScroll(page);
  });

  // ── W9 ────────────────────────────────────────────────────────────────────

  test('W9: a status sheet opened from Needs attention spans the viewport bottom at 900px', async ({
    page,
  }) => {
    await resize(page, 900, 900);
    const home = await openHome(page, 2);
    const row = lateRows(2)[0]!;
    const status = home.rowStatus(row.key, 'mark_done');
    await status.open();

    const panel = await box(status.panel);
    expect(
      Math.abs(panel.y + panel.height - 900),
      'sheet bottom at the viewport bottom',
    ).toBeLessThanOrEqual(TOLERANCE);
    // Centred on the viewport (not on the page column) and not wider than the viewport
    expect(
      Math.abs(panel.x + panel.width / 2 - 450),
      'sheet is centred on the viewport',
    ).toBeLessThanOrEqual(TOLERANCE);
    expect(panel.width, 'sheet fits the viewport').toBeLessThanOrEqual(900);
  });

  test('W9: New in Cost categories and the catch-up dialog fill the viewport at 390px', async ({
    page,
  }) => {
    await resize(page, 390, 844);
    const setup = new ProjectSetupPage(page);
    await setup.goto();
    await expect(setup.house).toBeVisible();
    await setup.costCategories.newButton.click();
    await expect(setup.costCategories.dialog).toBeVisible();
    await expect
      .poll(async () => {
        const b = await box(setup.costCategories.dialogPanel());
        return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)];
      })
      .toEqual([0, 0, 390, 844]);
    await page.keyboard.press('Escape');
    await expect(setup.costCategories.dialog).toBeHidden();

    const home = await openHome(page, 4);
    await home.reviewAllButton.click();
    await expect(home.catchUpDialog).toBeVisible();
    await expect
      .poll(async () => {
        const b = await box(home.catchUpDialog);
        return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)];
      })
      .toEqual([0, 0, 390, 844]);
  });
});
