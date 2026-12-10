/**
 * Documentation screenshot capture script.
 *
 * Captures screenshots of key application pages in light and dark mode
 * and saves them to docs/static/img/screenshots/ for use in the docs site.
 *
 * Run with: npm run docs:screenshots
 * (configured to run only on the desktop project at 1920x1080)
 *
 * Uses the existing testcontainer infrastructure and pre-authenticated
 * admin session for consistent, populated screenshots.
 *
 * The release workflow runs this in the `docs-screenshots` job and `docs-deploy` needs that job,
 * so a failing spec would block the docs deployment. Every shot therefore goes through `shot()`:
 * a page that does not render as expected is logged (console + test annotation) and skipped, so
 * the run still passes. No screenshots are committed (docs/static/img/screenshots is filled by
 * this run), so a skipped shot is a missing image on the published docs: read the annotations
 * and the `[docs-screenshots]` warnings after a release. All data is invented.
 */

import { readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { test, expect } from '@playwright/test';
import type { Page, APIRequestContext } from '@playwright/test';
import { ROUTES, API } from '../../fixtures/testData.js';
import { routeUrl } from '../../../shared/src/routes/index.js';
import { createHouseholdItemViaApi } from '../../fixtures/apiHelpers.js';
import { DocumentsLibraryPage } from '../../pages/DocumentsLibraryPage.js';
import { mockPaperlessLibrary } from '../../fixtures/paperlessLibraryMock.js';
import type { LibraryMock } from '../../fixtures/paperlessLibraryMock.js';
import {
  agendaItem,
  attentionResponse,
  criticalLine,
  dayOffset,
  installHomeMocks,
  lateTaskRow,
  milestoneRow,
  mockHomeDiaryEntry,
  newHomeMockState,
  overdueInvoiceRow,
  weekResponse,
} from '../../fixtures/homeMocks.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// DOCS_SCREENSHOTS_DIR lets a local run write somewhere else than the docs workspace
const SCREENSHOTS_DIR =
  process.env.DOCS_SCREENSHOTS_DIR ??
  path.resolve(__dirname, '../../../docs/static/img/screenshots');

// Helpers

/** YYYY-MM-DD, `days` from today: dates that stay current whenever the screenshots are taken. */
function isoOffset(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

/** A neutral document-page thumbnail (40x56 PNG) for the mocked Paperless library. */
const DOCUMENT_THUMBNAIL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAACgAAAA4CAIAAAAASi2hAAAAXElEQVR4nO3TsQ3AIAwEQPafgR3SUGewVGEEQoFjuJddnyz5Sw1K6fssD/hU+Gr33IC/wgsCDoann2v87352MRi8H6zHYHB+WI/B4PywHoPB+WE9BoPzwwf0OCQvG1IgpM53MSUAAAAASUVORK5CYII=',
  'base64',
);

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.evaluate((t) => {
    localStorage.setItem('color-theme', t);
    document.documentElement.setAttribute('data-theme', t);
  }, theme);
}

async function saveScreenshot(page: Page, name: string, theme: 'light' | 'dark') {
  const filename = `${name}-${theme}.png`;
  await page.screenshot({
    path: path.join(SCREENSHOTS_DIR, filename),
    fullPage: false,
  });
}

async function saveBothThemes(page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await page.waitForTimeout(300);
    await saveScreenshot(page, name, theme);
  }
}

/** Longest a single shot may take, so a hung page never runs into the test timeout. */
const SHOT_DEADLINE_MS = 30_000;

/**
 * A documentation shot that must not fail the release: any error (a page that did not render, a
 * missing element, a deadline) is logged and recorded as a test annotation, and the test passes.
 * A shot that skips itself with `test.skip` keeps its skipped status.
 */
function shot(
  title: string,
  body: (fixtures: { page: Page; request: APIRequestContext }) => Promise<void>,
) {
  test(title, async ({ page, request }) => {
    test.setTimeout(SHOT_DEADLINE_MS + 10_000);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        body({ page, request }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`no result within ${SHOT_DEADLINE_MS / 1000}s`)),
            SHOT_DEADLINE_MS,
          );
        }),
      ]);
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error))
        .split('\n')
        .slice(0, 6)
        .join(' | ');
      // test.skip() inside a shot throws; the skip must stay a skip
      if (message.startsWith('Test is skipped')) throw error;
      test
        .info()
        .annotations.push({ type: 'screenshot-not-captured', description: `${title}: ${message}` });
      console.warn(`[docs-screenshots] "${title}" not captured: ${message}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  });
}

// Seed data via API to make pages look populated

async function seedWorkItems(request: APIRequestContext, baseUrl: string): Promise<string[]> {
  // Note: tags were removed in EPIC-18 (tagging system removed)
  const workItems = [
    {
      title: 'Install kitchen cabinets',
      description: 'Upper and lower cabinets in main kitchen area.',
      status: 'in_progress',
      startDate: '2026-03-01',
      endDate: '2026-03-15',
    },
    {
      title: 'Rough electrical wiring',
      description: 'First fix electrical work throughout the house.',
      status: 'completed',
      startDate: '2026-02-01',
      endDate: '2026-02-20',
    },
    {
      title: 'Plumbing rough-in',
      description: 'Water supply and drain lines for all bathrooms.',
      status: 'completed',
      startDate: '2026-02-05',
      endDate: '2026-02-25',
    },
    {
      title: 'Pour concrete foundation',
      description: 'Main structural foundation.',
      status: 'completed',
      startDate: '2026-01-10',
      endDate: '2026-01-25',
    },
    {
      title: 'Install exterior windows',
      description: 'All exterior window frames and glazing.',
      status: 'not_started',
      startDate: '2026-04-01',
      endDate: '2026-04-15',
    },
    {
      title: 'Drywall installation',
      description: 'Hanging, taping, and finishing drywall on all interior walls.',
      status: 'not_started',
      startDate: '2026-04-20',
      endDate: '2026-05-10',
    },
    {
      title: 'Paint interior rooms',
      description: 'Prime and paint all interior rooms.',
      status: 'not_started',
      startDate: '2026-05-15',
      endDate: '2026-06-01',
    },
    {
      title: 'Schedule building inspection',
      description: 'Arrange final inspection with the local building authority.',
      status: 'not_started',
      startDate: '2026-06-15',
      endDate: '2026-06-15',
    },
  ];

  const createdIds: string[] = [];
  for (const item of workItems) {
    const res = await request.post(`${baseUrl}/api/work-items`, { data: item });
    if (res.ok()) {
      const body = (await res.json()) as { id: string };
      createdIds.push(body.id);
    }
  }
  return createdIds;
}

async function seedBudgetData(request: APIRequestContext, baseUrl: string, workItemIds: string[]) {
  // Create budget categories
  const categories = [
    { name: 'Electrical', description: 'All electrical work and materials' },
    { name: 'Plumbing', description: 'Water supply, drainage, and fixtures' },
    { name: 'Windows & Doors', description: 'Exterior and interior openings' },
    { name: 'Structural', description: 'Foundation, framing, and load-bearing elements' },
  ];
  // POST answers { budgetCategory: { id } }, ids are UUID strings
  const categoryIds: string[] = [];
  for (const cat of categories) {
    const res = await request.post(`${baseUrl}${API.budgetCategories}`, { data: cat });
    if (res.ok()) {
      const body = (await res.json()) as { budgetCategory: { id: string } };
      categoryIds.push(body.budgetCategory.id);
    }
  }

  // Create financing sources
  const sources = [
    { name: 'Construction Loan', totalAmount: 250000 },
    { name: 'Savings', totalAmount: 50000 },
  ];
  const sourceIds: string[] = [];
  for (const src of sources) {
    const res = await request.post(`${baseUrl}${API.budgetSources}`, {
      data: { sourceType: 'savings', ...src },
    });
    if (res.ok()) {
      const body = (await res.json()) as { budgetSource: { id: string } };
      sourceIds.push(body.budgetSource.id);
    }
  }

  // Create a grant (POST answers { subsidyProgram }): 15% off the electrical and plumbing tasks
  await request.post(`${baseUrl}${API.subsidyPrograms}`, {
    data: {
      name: 'Energy Efficiency Rebate',
      reductionType: 'percentage',
      reductionValue: 15,
      applicationStatus: 'approved',
      description: 'Regional rebate for efficient building services.',
      categoryIds: categoryIds.slice(0, 2),
      items: [1, 2]
        .map((index) => workItemIds[index])
        .filter((id): id is string => id !== undefined)
        .map((id) => ({ type: 'work_item' as const, id })),
    },
  });

  // Create vendors
  const tradeIds: Record<string, string> = {};
  for (const name of ['Electrician', 'Plumber', 'Window fitter', 'Cabinet maker']) {
    const res = await request.post(`${baseUrl}/api/trades`, { data: { name } });
    if (res.ok()) tradeIds[name] = ((await res.json()) as { trade: { id: string } }).trade.id;
  }
  const vendors = [
    {
      name: 'Sparky Electric Co.',
      tradeId: tradeIds['Electrician'],
      phone: '555-0142',
      email: 'office@sparky.example',
    },
    {
      name: 'ProPlumb Solutions',
      tradeId: tradeIds['Plumber'],
      phone: '555-0143',
      email: 'hello@proplumb.example',
    },
    {
      name: 'ClearView Windows',
      tradeId: tradeIds['Window fitter'],
      phone: '555-0144',
      email: 'sales@clearview.example',
    },
  ];
  // POST /api/vendors answers { vendor: { id } } (ids are UUID strings)
  const vendorIds: string[] = [];
  for (const v of vendors) {
    const res = await request.post(`${baseUrl}${API.vendors}`, { data: v });
    if (res.ok()) {
      const body = (await res.json()) as { vendor: { id: string } };
      vendorIds.push(body.vendor.id);
    }
  }

  // Add budget lines to work items
  const budgetLineIds: string[] = [];
  if (workItemIds.length >= 5 && categoryIds.length >= 4 && sourceIds.length >= 2) {
    const budgetLines = [
      {
        workItemId: workItemIds[1],
        categoryId: categoryIds[0],
        sourceId: sourceIds[0],
        amount: 18500,
        description: 'First fix wiring',
        confidence: 'professional_estimate',
      },
      {
        workItemId: workItemIds[2],
        categoryId: categoryIds[1],
        sourceId: sourceIds[0],
        amount: 12000,
        description: 'Water supply and drains',
        confidence: 'quote',
      },
      {
        workItemId: workItemIds[4],
        categoryId: categoryIds[2],
        sourceId: sourceIds[1],
        amount: 22000,
        description: 'Windows and glazing',
        confidence: 'own_estimate',
      },
      {
        workItemId: workItemIds[3],
        categoryId: categoryIds[3],
        sourceId: sourceIds[0],
        amount: 35000,
        description: 'Foundation concrete',
        confidence: 'invoice',
      },
    ];
    for (const line of budgetLines) {
      const res = await request.post(`${baseUrl}/api/work-items/${line.workItemId}/budgets`, {
        data: {
          budgetCategoryId: line.categoryId,
          budgetSourceId: line.sourceId,
          plannedAmount: line.amount,
          description: line.description,
          confidence: line.confidence,
        },
      });
      if (res.ok())
        budgetLineIds.push(((await res.json()) as { budget: { id: string } }).budget.id);
    }
  }

  // Create invoices on vendors
  const invoiceIds: string[] = [];
  if (vendorIds.length >= 2) {
    const invoices = [
      {
        vendorId: vendorIds[0],
        invoiceNumber: 'INV-2026-001',
        date: '2026-02-15',
        status: 'paid',
        lineItems: [{ description: 'First fix wiring labor', amount: 9500 }],
      },
      {
        vendorId: vendorIds[0],
        invoiceNumber: 'INV-2026-002',
        date: '2026-02-28',
        status: 'pending',
        lineItems: [{ description: 'Electrical materials', amount: 4200 }],
      },
      {
        vendorId: vendorIds[1],
        invoiceNumber: 'PP-4401',
        date: '2026-02-20',
        status: 'paid',
        lineItems: [
          { description: 'Pipe fittings and connectors', amount: 3100 },
          { description: 'Plumbing labor - bathrooms', amount: 6800 },
        ],
      },
    ];
    for (const inv of invoices) {
      const res = await request.post(`${baseUrl}${API.vendors}/${inv.vendorId}/invoices`, {
        data: {
          invoiceNumber: inv.invoiceNumber,
          date: inv.date,
          status: inv.status,
          amount: inv.lineItems.reduce((sum, line) => sum + line.amount, 0),
        },
      });
      if (res.ok()) {
        const body = (await res.json()) as { invoice: { id: string } };
        invoiceIds.push(body.invoice.id);
      }
    }
  }

  // Split the first invoice onto a cost line, so its page shows how it is itemized
  if (invoiceIds[0] && budgetLineIds[0]) {
    await request.post(`${baseUrl}/api/invoices/${invoiceIds[0]}/budget-lines`, {
      data: {
        invoiceId: invoiceIds[0],
        workItemBudgetId: budgetLineIds[0],
        itemizedAmount: 9500,
      },
    });
  }

  return { vendorIds, invoiceIds };
}

async function seedTimelineData(
  request: APIRequestContext,
  baseUrl: string,
  workItemIds: string[],
) {
  // Create dependencies between work items
  if (workItemIds.length >= 7) {
    // Foundation -> Plumbing rough-in (FS)
    await request.post(`${baseUrl}/api/work-items/${workItemIds[2]}/dependencies`, {
      data: { predecessorId: workItemIds[3], type: 'finish_to_start' },
    });
    // Foundation -> Electrical rough-in (FS)
    await request.post(`${baseUrl}/api/work-items/${workItemIds[1]}/dependencies`, {
      data: { predecessorId: workItemIds[3], type: 'finish_to_start' },
    });
    // Electrical -> Drywall (FS)
    await request.post(`${baseUrl}/api/work-items/${workItemIds[5]}/dependencies`, {
      data: { predecessorId: workItemIds[1], type: 'finish_to_start' },
    });
    // Drywall -> Paint (FS)
    await request.post(`${baseUrl}/api/work-items/${workItemIds[6]}/dependencies`, {
      data: { predecessorId: workItemIds[5], type: 'finish_to_start' },
    });
  }

  // Create milestones, each counting the tasks that finish it; Drywall waits for the rough-ins
  const milestones = [
    { title: 'Foundation Complete', targetDate: isoOffset(-21), tasks: [3] },
    { title: 'Rough-ins Complete', targetDate: isoOffset(35), tasks: [1, 2] },
    { title: 'Final Inspection', targetDate: isoOffset(120), tasks: [7] },
  ];
  const milestoneIds: number[] = [];
  for (const ms of milestones) {
    const res = await request.post(`${baseUrl}${API.milestones}`, {
      data: {
        title: ms.title,
        targetDate: ms.targetDate,
        workItemIds: ms.tasks.map((i) => workItemIds[i]).filter((id) => id !== undefined),
      },
    });
    if (res.ok()) milestoneIds.push(((await res.json()) as { id: number }).id);
  }
  if (milestoneIds[0] !== undefined) {
    await request.patch(`${baseUrl}${API.milestones}/${milestoneIds[0]}`, {
      data: { isCompleted: true, completedAt: isoOffset(-24) },
    });
  }
  if (milestoneIds[1] !== undefined && workItemIds[5] !== undefined) {
    await request.post(
      `${baseUrl}${API.milestones}/${milestoneIds[1]}/dependents/${workItemIds[5]}`,
    );
  }

  // Trigger auto-schedule
  await request.post(`${baseUrl}${API.schedule}/auto`);
  return { milestoneIds };
}

async function seedHouseholdItems(request: APIRequestContext, baseUrl: string): Promise<string[]> {
  // Note: room field removed in EPIC-18 (replaced by AreaPicker; areas are not seeded here)
  const items = [
    {
      name: 'Kitchen island pendant lights',
      category: 'hic-fixtures',
      status: 'purchased',
      quantity: 3,
      description: 'Brass pendant lights for above the kitchen island.',
    },
    {
      name: 'Dishwasher',
      category: 'hic-appliances',
      status: 'scheduled',
      quantity: 1,
      description: 'Energy Star rated built-in dishwasher.',
    },
    {
      name: 'Living room sofa',
      category: 'hic-furniture',
      status: 'planned',
      quantity: 1,
      description: 'L-shaped sectional sofa in charcoal grey.',
    },
    {
      name: 'Smart thermostat',
      category: 'hic-electronics',
      status: 'arrived',
      quantity: 1,
      description: 'Wi-Fi connected programmable thermostat.',
    },
    {
      name: 'Bathroom vanity mirror',
      category: 'hic-fixtures',
      status: 'planned',
      quantity: 2,
      description: 'LED backlit vanity mirrors with anti-fog.',
    },
  ];

  const householdItemIds: string[] = [];
  for (const item of items) {
    const res = await request.post(`${baseUrl}${API.householdItems}`, { data: item });
    if (res.ok()) {
      const body = (await res.json()) as { householdItem: { id: string } };
      householdItemIds.push(body.householdItem.id);
    }
  }
  return householdItemIds;
}

async function seedDiaryEntries(request: APIRequestContext, baseUrl: string) {
  const entries = [
    {
      type: 'daily_log',
      date: '2026-03-10',
      title: 'Foundation inspection passed',
      body: 'Building inspector confirmed the foundation meets all code requirements. Ready to proceed with framing.',
      weather: { temperature: 18, conditions: 'sunny' },
    },
    {
      type: 'site_visit',
      date: '2026-03-08',
      title: 'Pre-pour walkthrough with contractor',
      body: 'Met with general contractor to review rebar placement and form alignment before the concrete pour.',
      weather: { temperature: 14, conditions: 'cloudy' },
    },
    {
      type: 'delivery',
      date: '2026-03-06',
      title: 'Lumber delivery for framing',
      items: '2x4 studs (200), 2x6 joists (80), 4x4 posts (12), plywood sheathing (40 sheets)',
      weather: { temperature: 10, conditions: 'cloudy' },
    },
  ];

  for (const entry of entries) {
    await request.post(`${baseUrl}${API.diaryEntries}`, { data: entry });
  }
}

/** A small synthetic PNG used for the diary pictures. */
const PHOTO_PNG = readFileSync(path.resolve(__dirname, '../../fixtures/test-photo-100x100.png'));

/**
 * Areas with content for the Areas index and the Area page: Ground floor > Kitchen with two tasks,
 * a purchase, a company, cost lines and two diary entries with pictures tagged to the Kitchen.
 */
async function seedKitchenArea(request: APIRequestContext, baseUrl: string): Promise<string> {
  const post = async <T>(url: string, data: unknown): Promise<T | null> => {
    const res = await request.post(`${baseUrl}${url}`, { data });
    return res.ok() ? ((await res.json()) as T) : null;
  };

  // POST /api/areas answers 409 for a name that exists at that level: find that area instead
  const findOrCreateArea = async (name: string, parentId: string | null): Promise<string> => {
    const created = await post<{ area: { id: string } }>(API.areas, { name, parentId });
    if (created) return created.area.id;
    const res = await request.get(`${baseUrl}${API.areas}`);
    const body = (await res.json()) as {
      areas: Array<{ id: string; name: string; parentId: string | null }>;
    };
    return body.areas.find((a) => a.name === name && (a.parentId ?? null) === parentId)?.id ?? '';
  };
  const groundId = await findOrCreateArea('Ground floor', null);
  const kitchen = { area: { id: await findOrCreateArea('Kitchen', groundId || null) } };
  await findOrCreateArea('Living room', groundId || null);
  await findOrCreateArea('Upper floor', null);
  await findOrCreateArea('Garden', null);
  const areaId = kitchen.area.id;
  if (!areaId) return '';

  const trade = await post<{ trade: { id: string } }>('/api/trades', { name: 'Kitchen fitter' });
  const company = await post<{ vendor: { id: string } }>(API.vendors, {
    name: 'Birch & Co Cabinetry',
    tradeId: trade?.trade.id ?? null,
    phone: '555-0145',
  });
  const source = await post<{ budgetSource: { id: string } }>(API.budgetSources, {
    name: 'Kitchen fund',
    sourceType: 'savings',
    totalAmount: 60000,
  });
  const tasks = [
    {
      title: 'Fit kitchen cabinets',
      status: 'in_progress',
      start: isoOffset(-3),
      end: isoOffset(8),
    },
    {
      title: 'Tile the splashback',
      status: 'not_started',
      start: isoOffset(11),
      end: isoOffset(15),
    },
  ];
  for (const [index, task] of tasks.entries()) {
    const created = await post<{ id: string }>(API.workItems, {
      title: task.title,
      status: task.status,
      startDate: task.start,
      endDate: task.end,
      areaId,
      assignedVendorId: company?.vendor.id ?? null,
    });
    if (created && source) {
      await post(`${API.workItems}/${created.id}/budgets`, {
        confidence: 'own_estimate',
        plannedAmount: index === 0 ? 14500 : 2800,
        budgetSourceId: source.budgetSource.id,
        description: index === 0 ? 'Cabinets and fitting' : 'Tiles and labour',
      });
    }
  }
  await post(API.householdItems, {
    name: 'Built-in dishwasher',
    category: 'hic-appliances',
    status: 'planned',
    areaId,
    quantity: 1,
  });

  const entries = [
    {
      title: 'Cabinets delivered',
      body: 'The base units arrived and are stacked in the hall.',
      photos: 3,
    },
    {
      title: 'Plumber marked the sink position',
      body: 'Water and waste pipes are ready.',
      photos: 1,
    },
  ];
  for (const [index, entry] of entries.entries()) {
    const created = await post<{ id: string }>(API.diaryEntries, {
      entryType: 'general_note',
      entryDate: isoOffset(-1 - index),
      title: entry.title,
      body: entry.body,
    });
    if (!created) continue;
    for (let n = 0; n < entry.photos; n++) {
      await request.post(`${baseUrl}/api/photos`, {
        multipart: {
          entityType: 'diary_entry',
          entityId: created.id,
          areaId,
          file: { name: 'kitchen.png', mimeType: 'image/png', buffer: PHOTO_PNG },
        },
      });
    }
  }
  return areaId;
}

test.describe('Documentation screenshots', () => {
  const baseUrl = process.env.APP_BASE_URL || 'http://localhost:3000';

  // One worker runs the shots in order: beforeAll seeds once, so no record is created twice
  test.describe.configure({ mode: 'serial' });

  let workItemIds: string[] = [];
  let milestoneIds: number[] = [];
  let kitchenAreaId = '';
  let vendorIds: string[] = [];
  let invoiceIds: string[] = [];
  let householdItemIds: string[] = [];

  test.beforeAll(async ({ request }) => {
    // Seeding makes dozens of requests: a hook timeout would fail the release job
    test.setTimeout(180_000);
    // A seed that fails is logged and skipped: the shots that need it skip themselves
    const attempt = async <T>(label: string, run: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await run();
      } catch (error) {
        console.warn(`[docs-screenshots] seed "${label}" failed: ${String(error).split('\n')[0]}`);
        return fallback;
      }
    };
    workItemIds = await attempt('work items', () => seedWorkItems(request, baseUrl), []);
    const budgetResult = await attempt(
      'budget',
      () => seedBudgetData(request, baseUrl, workItemIds),
      { vendorIds: [] as string[], invoiceIds: [] as string[] },
    );
    vendorIds = budgetResult.vendorIds;
    invoiceIds = budgetResult.invoiceIds;
    milestoneIds = await attempt(
      'timeline',
      async () => (await seedTimelineData(request, baseUrl, workItemIds)).milestoneIds,
      [],
    );
    householdItemIds = await attempt('purchases', () => seedHouseholdItems(request, baseUrl), []);
    await attempt('diary', () => seedDiaryEntries(request, baseUrl), undefined);
    kitchenAreaId = await attempt('kitchen area', () => seedKitchenArea(request, baseUrl), '');
  });

  shot('Home', async ({ page }) => {
    // Home reads aggregates of the whole database: a mocked Home with invented data keeps the
    // documentation screenshot stable and free of real records.
    await installHomeMocks(
      page,
      newHomeMockState({
        houseName: 'Maple Street House',
        attention: attentionResponse({
          rows: [
            lateTaskRow({ id: 'shot-1', title: 'Install roof trusses', daysLate: 3 }),
            overdueInvoiceRow({ id: 'shot-2', title: 'INV-2041', companyName: 'Harbor Plumbing' }),
            milestoneRow({ id: 'shot-3', title: 'Shell complete' }),
          ],
          criticalLine: criticalLine(),
        }),
        week: weekResponse([
          agendaItem({ id: 'shot-w1', kind: 'starts', date: dayOffset(0) }),
          agendaItem({ id: 'shot-w2', kind: 'delivery', date: dayOffset(2) }),
        ]),
        diary: [mockHomeDiaryEntry({ id: 'shot-d1', title: 'Concrete poured' })],
      }),
    );
    await page.goto(`${baseUrl}${ROUTES.home}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { level: 1, name: 'Home', exact: true })).toBeVisible();
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'home', theme);
    }
  });

  shot('Work items list', async ({ page }) => {
    await page.goto(`${baseUrl}${ROUTES.workItems}`);
    await page.waitForLoadState('networkidle');

    // Ensure list is populated before screenshotting.
    // Use level: 1 to target only the page h1, not the sidebar nav link which
    // also matches /work items/i and would cause a strict-mode violation.
    await expect(page.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'work-items-list', theme);
    }
  });

  shot('Work item detail', async ({ page, request }) => {
    // Get first work item
    const res = await request.get(`${baseUrl}/api/work-items?limit=1`);
    expect(res.ok()).toBeTruthy();
    const body = (await res.json()) as { items: Array<{ id: number }> };
    const firstId = body.items[0]?.id;
    if (!firstId) {
      test.skip(true, 'No work items available');
      return;
    }

    // Add a note for a richer detail view
    await request.post(`${baseUrl}/api/work-items/${firstId}/notes`, {
      data: { content: 'Cabinets arrived from supplier. Starting installation Monday.' },
    });

    // Add subtasks
    await request.post(`${baseUrl}/api/work-items/${firstId}/subtasks`, {
      data: { title: 'Order cabinet hardware', position: 0 },
    });
    await request.post(`${baseUrl}/api/work-items/${firstId}/subtasks`, {
      data: { title: 'Verify measurements', position: 1 },
    });
    await request.post(`${baseUrl}/api/work-items/${firstId}/subtasks`, {
      data: { title: 'Schedule installer', position: 2 },
    });

    await page.goto(`${baseUrl}${ROUTES.workItems}/${firstId}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    // The strip and the Overview cards (#2248) are the page's content
    await expect(page.getByTestId('task-summary')).toBeVisible();
    await expect(page.getByTestId('section-task-details')).toBeVisible();
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'work-item-detail', theme);
    }
  });

  shot('Manage page', async ({ page }) => {
    // Note: renamed from 'Tags page' in EPIC-18 (tagging system removed; page now shows Areas)
    await page.goto(`${baseUrl}/settings/manage`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('project-setup-house')).toBeVisible();
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'manage', theme);
    }
  });

  shot('User profile page', async ({ page }) => {
    await page.goto(`${baseUrl}${ROUTES.profile}`);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'profile', theme);
    }
  });

  shot('Admin user management page', async ({ page }) => {
    await page.goto(`${baseUrl}${ROUTES.userManagement}`);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'admin-users', theme);
    }
  });

  // Budget screenshots

  shot('Budget overview', async ({ page }) => {
    await page.goto(`${baseUrl}${ROUTES.budget}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { level: 1, name: 'Money', exact: true })).toBeVisible();
    // The headline, the facts and the breakdown tree (synthetic seed) are all on screen (#2237)
    await expect(page.getByTestId('money-headline')).toBeVisible();
    await expect(page.getByTestId('breakdown-toolbar')).toBeVisible();
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'budget-overview', theme);
    }
  });

  shot('Budget categories', async ({ page }) => {
    await page.goto(`${baseUrl}${ROUTES.budgetCategories}`);
    await page.waitForLoadState('networkidle');
    // Project setup (#2215): the legacy URL lands on the Cost categories section.
    await expect(page.getByTestId('project-setup-cost-categories')).toBeVisible();
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'budget-categories', theme);
    }
  });

  shot('Financing', async ({ page }) => {
    await page.goto(`${baseUrl}${ROUTES.financing}`);
    await page.waitForLoadState('networkidle');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Financing', exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'budget-sources', theme);
    }
  });

  shot('Funding source page', async ({ page }) => {
    const res = await page.request.get(`${baseUrl}${API.budgetSources}`);
    const body = (await res.json()) as { budgetSources?: Array<{ id: string }> };
    const sourceId = body.budgetSources?.[0]?.id;
    if (!sourceId) {
      test.skip(true, 'No funding sources available');
      return;
    }
    await page.goto(`${baseUrl}${routeUrl('fundingSource', { id: sourceId })}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('source-summary')).toBeVisible();
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'budget-source-page', theme);
    }
  });

  shot('Grant page', async ({ page }) => {
    const res = await page.request.get(`${baseUrl}${API.subsidyPrograms}`);
    const body = (await res.json()) as { subsidyPrograms?: Array<{ id: string }> };
    const grantId = body.subsidyPrograms?.[0]?.id;
    if (!grantId) {
      test.skip(true, 'No grants available');
      return;
    }
    await page.goto(`${baseUrl}${routeUrl('grant', { id: grantId })}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('grant-summary')).toBeVisible();
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'budget-subsidies', theme);
    }
  });

  shot('Vendor detail', async ({ page }) => {
    const vendorId = vendorIds[0];
    if (!vendorId) {
      test.skip(true, 'No vendors available');
      return;
    }

    // The company page lives at /companies/:id; the file name stays for the docs that use it
    await page.goto(`${baseUrl}${routeUrl('company', { id: vendorId })}`);
    await page.waitForLoadState('networkidle');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Sparky Electric Co.' }),
    ).toBeVisible();
    await page.waitForTimeout(500);
    await saveBothThemes(page, 'budget-vendor-detail');
  });

  shot('Invoice detail', async ({ page }) => {
    const invoiceId = invoiceIds[0];
    if (!invoiceId) {
      test.skip(true, 'No invoices available');
      return;
    }

    await page.goto(`${baseUrl}${routeUrl('invoice', { id: invoiceId })}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('INV-2026-001').first()).toBeVisible();
    await page.waitForTimeout(500);
    await saveBothThemes(page, 'budget-invoice-detail');
  });

  // Timeline screenshots

  shot('Timeline Gantt chart', async ({ page }) => {
    await page.goto(`${baseUrl}${ROUTES.timeline}`);
    await page.waitForLoadState('networkidle');
    // Wait for the Gantt's own SVG bars (a page-wide `svg rect` also matches sidebar icons)
    await expect(page.getByTestId('gantt-chart').locator('rect').first()).toBeVisible({
      timeout: 10000,
    });
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'timeline-gantt', theme);
    }
  });

  shot('Timeline Gantt dependencies', async ({ page }) => {
    await page.goto(`${baseUrl}${ROUTES.timeline}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('gantt-chart').locator('rect').first()).toBeVisible({
      timeout: 10000,
    });

    // Dependency arrows and the critical path are items of the Show menu (#2247): make sure both
    // are on, then close the menu
    await page.getByTestId('schedule-show-trigger').click();
    for (const key of ['arrows', 'critical']) {
      const item = page.getByTestId(`schedule-show-${key}`);
      if ((await item.getAttribute('aria-checked')) !== 'true') await item.click();
    }
    await page.keyboard.press('Escape');

    await page.waitForTimeout(300);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'timeline-gantt-dependencies', theme);
    }
  });

  shot('Timeline calendar view', async ({ page }) => {
    await page.goto(`${baseUrl}/schedule/calendar`);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'timeline-calendar', theme);
    }
  });

  // Milestones (#2246, #2250): the list replaces the old Gantt milestones panel shot

  shot('Milestones list', async ({ page }) => {
    await page.goto(`${baseUrl}${routeUrl('milestones')}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { level: 1, name: /^Milestones/ })).toBeVisible();
    await expect(page.getByText('Rough-ins Complete').first()).toBeVisible();
    await page.waitForTimeout(500);
    await saveBothThemes(page, 'milestones-list');
  });

  shot('Milestone page', async ({ page }) => {
    const id = milestoneIds[1];
    if (id === undefined) throw new Error('no milestone was seeded');
    await page.goto(`${baseUrl}${routeUrl('milestone', { id: String(id) }, { tab: 'work' })}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { level: 1, name: 'Rough-ins Complete' })).toBeVisible();
    await expect(page.getByTestId('milestone-summary')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Work', selected: true })).toBeVisible();
    await page.waitForTimeout(500);
    await saveBothThemes(page, 'milestone-page');
  });

  // Household items screenshots

  shot('Household items list', async ({ page }) => {
    await page.goto(`${baseUrl}${ROUTES.householdItems}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { level: 1, name: 'Purchases' })).toBeVisible();
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'household-items-list', theme);
    }
  });

  // Diary screenshots

  shot('Diary list', async ({ page }) => {
    await page.goto(`${baseUrl}${ROUTES.diary}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { level: 1, name: /diary/i })).toBeVisible();
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'diary-list', theme);
    }
  });

  shot('Diary entry detail', async ({ page }) => {
    // Navigate to first diary entry
    await page.goto(`${baseUrl}${ROUTES.diary}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { level: 1, name: /diary/i })).toBeVisible();

    // Click first entry to navigate to detail
    const firstEntry = page
      .locator('li[data-testid^="diary-entry-"] a[data-testid$="-link"]')
      .first();
    if ((await firstEntry.count()) > 0) {
      await firstEntry.click();
      await page.waitForLoadState('networkidle');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForTimeout(500);

      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        await page.waitForTimeout(300);
        await saveScreenshot(page, 'diary-entry-detail', theme);
      }
    }
  });

  shot('Household item detail', async ({ page }) => {
    const itemId = householdItemIds[0];
    if (!itemId) {
      test.skip(true, 'No household items available');
      return;
    }

    await page.goto(`${baseUrl}${ROUTES.householdItems}/${itemId}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(300);
      await saveScreenshot(page, 'household-item-detail', theme);
    }
  });
  // Documents (#2233, #2252). Paperless is off in the container, so its answers are mocked in the
  // browser with an invented library; the Documents button and panel and the Documents page read
  // those answers.

  /** Library titles end in a random token (unique per test); drop it for the screenshots. */
  async function mockLibrary(page: Page): Promise<LibraryMock> {
    const mock = await mockPaperlessLibrary(page);
    tidyLibrary(mock);
    // Registered last, so it answers before the library mock's own thumbnail
    await page.route('**/api/paperless/documents/*/thumb', (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: DOCUMENT_THUMBNAIL }),
    );
    return mock;
  }

  function tidyLibrary(mock: LibraryMock) {
    for (const doc of mock.docs) {
      const tidy = (text: string) => text.replace(new RegExp(`\\s*${mock.token}\\b`, 'g'), '');
      Object.assign(doc, {
        title: tidy(doc.title),
        content: tidy(doc.content ?? ''),
        originalFileName: (doc.originalFileName ?? '').replace(`-${mock.token}`, ''),
      });
    }
  }

  shot('Documents button and panel', async ({ page }) => {
    const mock = await mockLibrary(page);
    const itemId = await createHouseholdItemViaApi(page, {
      name: 'Kitchen island pendant lights',
      category: 'hic-fixtures',
      status: 'purchased',
      quantity: 3,
    });
    await page.route('**/api/document-links?*', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      const documentLinks = mock.docs.slice(0, 3).map((doc, index) => ({
        id: `shot-link-${index + 1}`,
        entityType: 'household_item',
        entityId: itemId,
        paperlessDocumentId: doc.id,
        attachmentType: null,
        createdBy: { id: 'shot-user', displayName: 'Sample Admin' },
        createdAt: '2026-03-12T10:00:00.000Z',
        document: doc,
      }));
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ documentLinks }),
      });
    });

    await page.goto(`${baseUrl}${routeUrl('householdItem', { id: itemId })}`);
    // Tasks, purchases and invoices open the panel from the Documents fact of their summary strip
    const trigger = page.getByTestId('summary-fact-documents');
    await expect(trigger).toBeVisible();
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: /^Documents \(3\)/ });
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId('documents-list').locator('li').first()).toBeVisible();
    // Let the side sheet finish sliding in
    await dialog.evaluate((el) =>
      Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished)),
    );
    await page.waitForTimeout(300);
    await saveBothThemes(page, 'documents-panel');
  });

  shot('Documents page', async ({ page }) => {
    const mock = await mockLibrary(page);
    const first = mock.docs[0];
    if (!first) throw new Error('the mocked library is empty');
    const library = new DocumentsLibraryPage(page);
    await library.goto(`doc=${first.id}`);
    await library.waitForLoaded();
    await expect(library.sheet).toBeVisible();
    await expect(library.sheetBody).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    await saveBothThemes(page, 'documents-page');
  });

  // Convert an offer to the final invoice (#2240)

  shot('Convert offer to final invoice', async ({ page }) => {
    const post = async <T>(url: string, data: unknown): Promise<T> => {
      const res = await page.request.post(`${baseUrl}${url}`, { data });
      expect(res.ok(), `POST ${url}: ${res.status()}`).toBeTruthy();
      return (await res.json()) as T;
    };
    const vendor = await post<{ vendor: { id: string } }>(API.vendors, {
      name: 'Harbor Construction Ltd',
    });
    const offer = await post<{ invoice: { id: string } }>(
      `${API.vendors}/${vendor.vendor.id}/invoices`,
      {
        status: 'quotation',
        amount: 12000,
        date: '2026-03-02',
        invoiceNumber: 'OFFER-2026-014',
        notes: 'Offer for the roof structure',
      },
    );
    const source = await post<{ budgetSource: { id: string } }>(API.budgetSources, {
      name: 'Roof fund',
      sourceType: 'savings',
      totalAmount: 90000,
    });
    const lines = [
      { task: 'Raise the roof trusses', description: 'Trusses and crane', amount: 7500 },
      { task: 'Lay the roof battens', description: 'Battens and fixings', amount: 3000 },
      { task: 'Fit the roof membrane', description: 'Membrane and labour', amount: 1500 },
    ];
    for (const line of lines) {
      const task = await post<{ id: string }>(API.workItems, { title: line.task });
      const budget = await post<{ budget: { id: string } }>(`${API.workItems}/${task.id}/budgets`, {
        confidence: 'own_estimate',
        plannedAmount: line.amount,
        budgetSourceId: source.budgetSource.id,
        description: line.description,
      });
      await post(`/api/invoices/${offer.invoice.id}/budget-lines`, {
        invoiceId: offer.invoice.id,
        workItemBudgetId: budget.budget.id,
        itemizedAmount: line.amount,
      });
    }

    // Tall enough for the details and the cost lines together
    await page.setViewportSize({ width: 1920, height: 1500 });
    await page.goto(`${baseUrl}${routeUrl('invoiceConvert', { id: offer.invoice.id })}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('Trusses and crane').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    // A final amount above the offer: the cost lines show the pro rata proposal
    await page.getByLabel(/^Final amount/).fill('12600');
    await expect(page.getByText(/12,600\.00/).first()).toBeVisible();
    // The heading takes focus on arrival: drop its focus ring for the picture
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.waitForTimeout(500);
    await saveBothThemes(page, 'invoice-convert');
  });

  // Area page (#2251) and the Areas index

  shot('Area page', async ({ page }) => {
    if (!kitchenAreaId) throw new Error('the Kitchen area was not seeded');
    // Tall enough for the sections down to the cost lines
    await page.setViewportSize({ width: 1920, height: 1700 });
    await page.goto(`${baseUrl}${routeUrl('area', { id: kitchenAreaId })}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Kitchen' })).toBeVisible();
    await expect(page.getByTestId('area-summary')).toBeVisible();
    await expect(page.getByText('Cabinets delivered').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(800);
    await saveBothThemes(page, 'area-page');
  });

  shot('Areas index', async ({ page }) => {
    await page.goto(`${baseUrl}${routeUrl('areas')}`);
    await expect(page.getByRole('heading', { level: 1, name: /^Areas/ })).toBeVisible();
    await expect(page.getByText('Kitchen').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    await saveBothThemes(page, 'areas-index');
  });

  // Account > API access (#2394): two tokens, created through the API so no secret is on screen

  shot('Account API access', async ({ page }) => {
    const tokensUrl = `${baseUrl}/api/users/me/api-tokens`;
    const existing = await page.request.get(tokensUrl);
    if (existing.ok()) {
      const { tokens } = (await existing.json()) as { tokens: Array<{ id: string }> };
      for (const token of tokens) await page.request.delete(`${tokensUrl}/${token.id}`);
    }
    for (const data of [
      { name: 'Home automation script', expiresInDays: 90 },
      { name: 'Weekly report agent', expiresInDays: null },
    ]) {
      const res = await page.request.post(tokensUrl, { data });
      expect(res.ok(), `create API token: ${res.status()}`).toBeTruthy();
    }

    await page.goto(`${baseUrl}${ROUTES.profile}`);
    const card = page.getByTestId('account-api');
    await expect(card).toBeVisible();
    await expect(card.getByText('Home automation script')).toBeVisible();
    await expect(card.getByText('Weekly report agent')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await saveBothThemes(page, 'profile-api-access');
  });

  // Lists and settings pages

  shot('Companies list', async ({ page }) => {
    await page.goto(`${baseUrl}${ROUTES.companies}`);
    await expect(page.getByRole('heading', { level: 1, name: /^Companies/ })).toBeVisible();
    await expect(page.getByText('Sparky Electric Co.').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    await saveBothThemes(page, 'companies-list');
  });

  shot('History', async ({ page, request }) => {
    // Status changes write the History events: move a few tasks along
    const moves: Array<[number, string]> = [
      [4, 'in_progress'],
      [5, 'in_progress'],
      [0, 'completed'],
    ];
    for (const [index, status] of moves) {
      const id = workItemIds[index];
      if (id) await request.patch(`${baseUrl}/api/work-items/${id}`, { data: { status } });
    }
    await page.goto(`${baseUrl}${routeUrl('history')}`);
    await expect(page.getByRole('heading', { level: 1, name: 'History' })).toBeVisible();
    await expect(page.locator('li[data-testid^="system-event-"]').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    await saveBothThemes(page, 'history');
  });

  shot('Integrations', async ({ page }) => {
    await page.goto(`${baseUrl}${routeUrl('settingsIntegrations')}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Integrations' })).toBeVisible();
    await expect(page.getByTestId('integration-paperless')).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    await saveBothThemes(page, 'integrations');
  });

  // Last on purpose: beforeAll seeds with the first test's storage state, which must be the admin's
  test.describe('Unauthenticated screenshots', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    shot('Login page', async ({ page }) => {
      await page.goto(`${baseUrl}${ROUTES.login}`);
      // Wait for the lazy-loaded LoginPage component to render — networkidle
      // fires before React finishes parsing and hydrating on slow CI runners,
      // so rely on the heading assertion with an explicit timeout instead.
      await expect(page.getByRole('heading', { name: 'Sign In' })).toBeVisible({
        timeout: 15000,
      });

      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme);
        await page.waitForTimeout(300);
        await saveScreenshot(page, 'login', theme);
      }
    });
  });
});
