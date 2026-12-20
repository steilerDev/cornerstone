/**
 * @jest-environment jsdom
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import enBudget from './i18n/en/budget.json';
import enCommon from './i18n/en/common.json';
import { ROUTE_MAP } from '@cornerstone/shared';
import type * as AuthApiTypes from './lib/authApi.js';
import type * as BudgetCategoriesApiTypes from './lib/budgetCategoriesApi.js';
import type * as MilestonesApiTypes from './lib/milestonesApi.js';
import type * as TimelineApiTypes from './lib/timelineApi.js';
import type * as WorkItemsApiTypes from './lib/workItemsApi.js';
import type * as HouseholdItemsApiTypes from './lib/householdItemsApi.js';
import type * as VendorsApiTypes from './lib/vendorsApi.js';
import type * as UsersApiTypes from './lib/usersApi.js';
import type * as InvoicesApiTypes from './lib/invoicesApi.js';
import type * as WorkItemBudgetsApiTypes from './lib/workItemBudgetsApi.js';
import type * as HouseholdItemBudgetsApiTypes from './lib/householdItemBudgetsApi.js';
import type * as HouseholdItemCategoriesApiTypes from './lib/householdItemCategoriesApi.js';
import type * as BudgetOverviewApiTypes from './lib/budgetOverviewApi.js';
import type * as BudgetSourcesApiTypes from './lib/budgetSourcesApi.js';
import type * as SubsidyProgramsApiTypes from './lib/subsidyProgramsApi.js';
import type * as PreferencesApiTypes from './lib/preferencesApi.js';
import type * as DiaryApiTypes from './lib/diaryApi.js';
import type * as BackupsApiTypes from './lib/backupsApi.js';
import type * as SettingsApiTypes from './lib/settingsApi.js';
import type * as AppTypes from './App.js';
import { makeAreaSummary } from './test/areaPageFixtures.js';

const EMPTY_CHIP_COUNTS = {
  matching: { toPay: 0, offers: 0, paid: 0, submitted: 0, all: 0 },
  outsideToPay: { offers: 0, paid: 0, submitted: 0, all: 0 },
  totals: { toPay: 0, offers: 0, paid: 0, submitted: 0, all: 0 },
};

const mockGetAuthMe = jest.fn<typeof AuthApiTypes.getAuthMe>();
const mockLogin = jest.fn<typeof AuthApiTypes.login>();
const mockLogout = jest.fn<typeof AuthApiTypes.logout>();

const mockFetchBudgetCategories = jest.fn<typeof BudgetCategoriesApiTypes.fetchBudgetCategories>();
const mockCreateBudgetCategory = jest.fn<typeof BudgetCategoriesApiTypes.createBudgetCategory>();
const mockUpdateBudgetCategory = jest.fn<typeof BudgetCategoriesApiTypes.updateBudgetCategory>();
const mockDeleteBudgetCategory = jest.fn<typeof BudgetCategoriesApiTypes.deleteBudgetCategory>();

const mockListMilestones = jest.fn<typeof MilestonesApiTypes.listMilestones>();
const mockListMilestoneRows = jest.fn<typeof MilestonesApiTypes.listMilestoneRows>();
const mockGetTimeline = jest.fn<typeof TimelineApiTypes.getTimeline>();

// Must mock BEFORE importing the component
jest.unstable_mockModule('./lib/authApi.js', () => ({
  getAuthMe: mockGetAuthMe,
  login: mockLogin,
  logout: mockLogout,
  // LoginPage (lazy) imports it; the signed-out redirect test renders it.
  oidcLoginUrl: jest.fn(),
}));

// The consent page (lazy) loads its request on mount; a request that never settles keeps it quiet.
jest.unstable_mockModule('./lib/oauthApi.js', () => ({
  getAuthorizationRequest: jest.fn(() => new Promise(() => {})),
  decideAuthorizationRequest: jest.fn(),
  listOAuthGrants: jest.fn(() => new Promise(() => {})),
  revokeOAuthGrant: jest.fn(),
}));

jest.unstable_mockModule('./lib/budgetCategoriesApi.js', () => ({
  fetchBudgetCategories: mockFetchBudgetCategories,
  createBudgetCategory: mockCreateBudgetCategory,
  updateBudgetCategory: mockUpdateBudgetCategory,
  deleteBudgetCategory: mockDeleteBudgetCategory,
  reorderBudgetCategories: jest.fn<typeof BudgetCategoriesApiTypes.reorderBudgetCategories>(),
}));

// TimelinePage uses useMilestones which calls listMilestones on mount.
// Without this mock, the test environment (no fetch) throws and the Timeline
// test case times out waiting for the heading to appear.
jest.unstable_mockModule('./lib/milestonesApi.js', () => ({
  listMilestones: mockListMilestones,
  listMilestoneRows: mockListMilestoneRows,
  getMilestone: jest.fn<typeof MilestonesApiTypes.getMilestone>(),
  createMilestone: jest.fn<typeof MilestonesApiTypes.createMilestone>(),
  updateMilestone: jest.fn<typeof MilestonesApiTypes.updateMilestone>(),
  deleteMilestone: jest.fn<typeof MilestonesApiTypes.deleteMilestone>(),
  linkWorkItem: jest.fn<typeof MilestonesApiTypes.linkWorkItem>(),
  unlinkWorkItem: jest.fn<typeof MilestonesApiTypes.unlinkWorkItem>(),
  addDependentWorkItem: jest.fn<typeof MilestonesApiTypes.addDependentWorkItem>(),
  removeDependentWorkItem: jest.fn<typeof MilestonesApiTypes.removeDependentWorkItem>(),
}));

// TimelinePage uses useTimeline which calls getTimeline on mount.
// Mock this to prevent fetch calls in the jsdom test environment.
jest.unstable_mockModule('./lib/timelineApi.js', () => ({
  getTimeline: mockGetTimeline,
}));

// WorkItemsPage (and transitively MilestoneWorkItemLinker) imports workItemsApi.
// Mock to prevent fetch calls in the jsdom test environment.
// listWorkItems default value is set in beforeEach.
const mockListWorkItems = jest.fn<typeof WorkItemsApiTypes.listWorkItems>();
const mockListWorkItemRows = jest.fn<typeof WorkItemsApiTypes.listWorkItemRows>();
jest.unstable_mockModule('./lib/workItemsApi.js', () => ({
  listWorkItems: mockListWorkItems,
  listWorkItemRows: mockListWorkItemRows,
  getWorkItem: jest.fn<typeof WorkItemsApiTypes.getWorkItem>(),
  createWorkItem: jest.fn<typeof WorkItemsApiTypes.createWorkItem>(),
  updateWorkItem: jest.fn<typeof WorkItemsApiTypes.updateWorkItem>(),
  deleteWorkItem: jest.fn<typeof WorkItemsApiTypes.deleteWorkItem>(),
  fetchWorkItemSubsidies: jest.fn<typeof WorkItemsApiTypes.fetchWorkItemSubsidies>(),
  linkWorkItemSubsidy: jest.fn<typeof WorkItemsApiTypes.linkWorkItemSubsidy>(),
  unlinkWorkItemSubsidy: jest.fn<typeof WorkItemsApiTypes.unlinkWorkItemSubsidy>(),
}));

// HouseholdItemsPage calls listHouseholdItems and fetchVendors on mount.
// Mock to prevent fetch calls in the jsdom test environment.
const mockListHouseholdItems = jest.fn<typeof HouseholdItemsApiTypes.listHouseholdItems>();
const mockListHouseholdItemRows = jest.fn<typeof HouseholdItemsApiTypes.listHouseholdItemRows>();
jest.unstable_mockModule('./lib/householdItemsApi.js', () => ({
  listHouseholdItems: mockListHouseholdItems,
  listHouseholdItemRows: mockListHouseholdItemRows,
  getHouseholdItem: jest.fn<typeof HouseholdItemsApiTypes.getHouseholdItem>(),
  createHouseholdItem: jest.fn<typeof HouseholdItemsApiTypes.createHouseholdItem>(),
  updateHouseholdItem: jest.fn<typeof HouseholdItemsApiTypes.updateHouseholdItem>(),
  deleteHouseholdItem: jest.fn<typeof HouseholdItemsApiTypes.deleteHouseholdItem>(),
}));

const mockFetchVendors = jest.fn<typeof VendorsApiTypes.fetchVendors>();
const mockFetchVendor = jest.fn<typeof VendorsApiTypes.fetchVendor>();
jest.unstable_mockModule('./lib/vendorsApi.js', () => ({
  fetchVendors: mockFetchVendors,
  fetchVendor: mockFetchVendor,
  searchCompanies: jest.fn(async () => []),
  createVendor: jest.fn<typeof VendorsApiTypes.createVendor>(),
  updateVendor: jest.fn<typeof VendorsApiTypes.updateVendor>(),
  deleteVendor: jest.fn<typeof VendorsApiTypes.deleteVendor>(),
}));

// AreasPage (#2218) loads the tree with counts on mount; the other area helpers stay inert.
const mockFetchAreasWithCounts = jest.fn<() => Promise<unknown[]>>();
// The Area page (#2251) loads its summary and cost lines on mount.
const mockFetchAreaSummary = jest.fn<(id: string) => Promise<unknown>>();
const mockFetchAreaCostLines = jest.fn<(id: string) => Promise<unknown[]>>();
jest.unstable_mockModule('./lib/areasApi.js', () => ({
  fetchAreaSummary: mockFetchAreaSummary,
  fetchAreaCostLines: mockFetchAreaCostLines,
  fetchAreas: jest.fn(async () => ({ areas: [] })),
  fetchArea: jest.fn(),
  createArea: jest.fn(),
  updateArea: jest.fn(),
  deleteArea: jest.fn(),
  reorderAreas: jest.fn(),
  fetchAreasWithCounts: mockFetchAreasWithCounts,
}));

// WorkItemsPage calls listUsers on mount for the assigned-to filter dropdown.
// Mock to prevent fetch calls in the jsdom test environment.
const mockListUsers = jest.fn<typeof UsersApiTypes.listUsers>();
jest.unstable_mockModule('./lib/usersApi.js', () => ({
  listUsers: mockListUsers,
  getProfile: jest.fn<typeof UsersApiTypes.getProfile>(),
  updateProfile: jest.fn<typeof UsersApiTypes.updateProfile>(),
  changePassword: jest.fn<typeof UsersApiTypes.changePassword>(),
  adminUpdateUser: jest.fn<typeof UsersApiTypes.adminUpdateUser>(),
  deactivateUser: jest.fn<typeof UsersApiTypes.deactivateUser>(),
  createUser: jest.fn<typeof UsersApiTypes.createUser>(),
  unlockUser: jest.fn<typeof UsersApiTypes.unlockUser>(),
}));

// InvoicesPage calls fetchAllInvoices and createInvoice on mount.
const mockFetchAllInvoices = jest.fn<typeof InvoicesApiTypes.fetchAllInvoices>();
const mockFetchInvoiceById = jest.fn<typeof InvoicesApiTypes.fetchInvoiceById>();
jest.unstable_mockModule('./lib/invoicesApi.js', () => ({
  fetchAllInvoices: mockFetchAllInvoices,
  createInvoice: jest.fn<typeof InvoicesApiTypes.createInvoice>(),
  updateInvoice: jest.fn<typeof InvoicesApiTypes.updateInvoice>(),
  deleteInvoice: jest.fn<typeof InvoicesApiTypes.deleteInvoice>(),
  fetchInvoiceById: mockFetchInvoiceById,
  convertQuotation: jest.fn<typeof InvoicesApiTypes.convertQuotation>(),
}));

const mockFetchWorkItemBudgets = jest.fn<typeof WorkItemBudgetsApiTypes.fetchWorkItemBudgets>();
jest.unstable_mockModule('./lib/workItemBudgetsApi.js', () => ({
  fetchWorkItemBudgets: mockFetchWorkItemBudgets,
  createWorkItemBudget: jest.fn<typeof WorkItemBudgetsApiTypes.createWorkItemBudget>(),
  updateWorkItemBudget: jest.fn<typeof WorkItemBudgetsApiTypes.updateWorkItemBudget>(),
  deleteWorkItemBudget: jest.fn<typeof WorkItemBudgetsApiTypes.deleteWorkItemBudget>(),
}));

const mockFetchHouseholdItemBudgets =
  jest.fn<typeof HouseholdItemBudgetsApiTypes.fetchHouseholdItemBudgets>();
jest.unstable_mockModule('./lib/householdItemBudgetsApi.js', () => ({
  fetchHouseholdItemBudgets: mockFetchHouseholdItemBudgets,
  createHouseholdItemBudget:
    jest.fn<typeof HouseholdItemBudgetsApiTypes.createHouseholdItemBudget>(),
  updateHouseholdItemBudget:
    jest.fn<typeof HouseholdItemBudgetsApiTypes.updateHouseholdItemBudget>(),
  deleteHouseholdItemBudget:
    jest.fn<typeof HouseholdItemBudgetsApiTypes.deleteHouseholdItemBudget>(),
}));

// ManagePage calls fetchHouseholdItemCategories on mount.
// Mock to prevent fetch calls in the jsdom test environment.
const mockFetchHouseholdItemCategories =
  jest.fn<typeof HouseholdItemCategoriesApiTypes.fetchHouseholdItemCategories>();
jest.unstable_mockModule('./lib/householdItemCategoriesApi.js', () => ({
  fetchHouseholdItemCategories: mockFetchHouseholdItemCategories,
  createHouseholdItemCategory:
    jest.fn<typeof HouseholdItemCategoriesApiTypes.createHouseholdItemCategory>(),
  updateHouseholdItemCategory:
    jest.fn<typeof HouseholdItemCategoriesApiTypes.updateHouseholdItemCategory>(),
  deleteHouseholdItemCategory:
    jest.fn<typeof HouseholdItemCategoriesApiTypes.deleteHouseholdItemCategory>(),
  reorderHouseholdItemCategories:
    jest.fn<typeof HouseholdItemCategoriesApiTypes.reorderHouseholdItemCategories>(),
}));

// Home (#2230) loads its aggregates from these two clients on mount.
const mockGetAttention = jest.fn<() => Promise<unknown>>();
jest.unstable_mockModule('./lib/attentionApi.js', () => ({
  getAttention: mockGetAttention,
  notNow: jest.fn(),
  undoNotNow: jest.fn(),
}));
const mockGetHomeWeek = jest.fn<() => Promise<unknown>>();
const mockGetHomePulse = jest.fn<() => Promise<unknown>>();
const mockGetHomeSetup = jest.fn<() => Promise<unknown>>();
jest.unstable_mockModule('./lib/homeApi.js', () => ({
  getHomeWeek: mockGetHomeWeek,
  getHomePulse: mockGetHomePulse,
  getHomeSetup: mockGetHomeSetup,
}));

// Money pages call fetchBudgetOverview on mount.
const mockFetchBudgetOverview = jest.fn<typeof BudgetOverviewApiTypes.fetchBudgetOverview>();
jest.unstable_mockModule('./lib/budgetOverviewApi.js', () => ({
  fetchBudgetOverview: mockFetchBudgetOverview,
  // The Money overview page reads the full response (#2232): wrap the overview mock.
  fetchBudgetOverviewResponse: async () => ({
    overview: await mockFetchBudgetOverview(),
    money: { leftToSpend: { expected: 0, best: 0, worst: 0, verdict: null } },
  }),
  fetchBudgetBreakdown: jest.fn<typeof BudgetOverviewApiTypes.fetchBudgetBreakdown>(),
}));

// Money pages call fetchBudgetSources on mount.
const mockFetchBudgetSources = jest.fn<typeof BudgetSourcesApiTypes.fetchBudgetSources>();
jest.unstable_mockModule('./lib/budgetSourcesApi.js', () => ({
  fetchBudgetSources: mockFetchBudgetSources,
  fetchBudgetSource: jest.fn<typeof BudgetSourcesApiTypes.fetchBudgetSource>(),
  createBudgetSource: jest.fn<typeof BudgetSourcesApiTypes.createBudgetSource>(),
  updateBudgetSource: jest.fn<typeof BudgetSourcesApiTypes.updateBudgetSource>(),
  deleteBudgetSource: jest.fn<typeof BudgetSourcesApiTypes.deleteBudgetSource>(),
}));

// Money pages call fetchSubsidyPrograms on mount.
const mockFetchSubsidyPrograms = jest.fn<typeof SubsidyProgramsApiTypes.fetchSubsidyPrograms>();
jest.unstable_mockModule('./lib/subsidyProgramsApi.js', () => ({
  fetchSubsidyPrograms: mockFetchSubsidyPrograms,
  fetchSubsidyProgram: jest.fn<typeof SubsidyProgramsApiTypes.fetchSubsidyProgram>(),
  createSubsidyProgram: jest.fn<typeof SubsidyProgramsApiTypes.createSubsidyProgram>(),
  updateSubsidyProgram: jest.fn<typeof SubsidyProgramsApiTypes.updateSubsidyProgram>(),
  deleteSubsidyProgram: jest.fn<typeof SubsidyProgramsApiTypes.deleteSubsidyProgram>(),
}));

// Home uses usePreferences which calls listPreferences on mount.
const mockListPreferences = jest.fn<typeof PreferencesApiTypes.listPreferences>();
jest.unstable_mockModule('./lib/preferencesApi.js', () => ({
  listPreferences: mockListPreferences,
  upsertPreference: jest.fn<typeof PreferencesApiTypes.upsertPreference>(),
  deletePreference: jest.fn<typeof PreferencesApiTypes.deletePreference>(),
}));

// Home calls listDiaryEntries on mount (Latest from the site).
const mockListDiaryEntries = jest.fn<typeof DiaryApiTypes.listDiaryEntries>();
const mockGetDiaryEntry = jest.fn<typeof DiaryApiTypes.getDiaryEntry>();
jest.unstable_mockModule('./lib/diaryApi.js', () => ({
  listDiaryEntries: mockListDiaryEntries,
  createDiaryEntry: jest.fn<typeof DiaryApiTypes.createDiaryEntry>(),
  updateDiaryEntry: jest.fn<typeof DiaryApiTypes.updateDiaryEntry>(),
  deleteDiaryEntry: jest.fn<typeof DiaryApiTypes.deleteDiaryEntry>(),
  getDiaryEntry: mockGetDiaryEntry,
  promoteDiaryEntry: jest.fn<typeof DiaryApiTypes.promoteDiaryEntry>(),
  lookupDiaryEntries: jest.fn<typeof DiaryApiTypes.lookupDiaryEntries>(),
}));

// BackupsPage (admin only) loads these on mount; a member must never trigger them (D-23).
const mockListBackups = jest.fn<typeof BackupsApiTypes.listBackups>();
const mockGetSchedulerStatus = jest.fn<typeof BackupsApiTypes.getSchedulerStatus>();
jest.unstable_mockModule('./lib/backupsApi.js', () => ({
  listBackups: mockListBackups,
  createBackup: jest.fn<typeof BackupsApiTypes.createBackup>(),
  deleteBackup: jest.fn<typeof BackupsApiTypes.deleteBackup>(),
  restoreBackup: jest.fn<typeof BackupsApiTypes.restoreBackup>(),
  getSchedulerStatus: mockGetSchedulerStatus,
  uploadBackup: jest.fn<typeof BackupsApiTypes.uploadBackup>(),
  backupDownloadUrl: (filename: string) => `/api/backups/${filename}/download`,
}));

// IntegrationsPage (admin only) loads this on mount; a member must never trigger it (#2217).
const ENV = { required: [], optional: [] };
const mockGetIntegrationsStatus = jest.fn<() => Promise<unknown>>();
jest.unstable_mockModule('./lib/integrationsApi.js', () => ({
  getIntegrationsStatus: mockGetIntegrationsStatus,
}));
const integrationsBody = {
  paperless: { configured: false, host: null, filterTag: null, env: ENV },
  ai: { configured: false, provider: null, model: null, host: null, env: ENV },
  singleSignOn: {
    configured: false,
    issuerHost: null,
    jitProvisioning: false,
    redirectUri: 'http://localhost/api/auth/oidc/callback',
    env: ENV,
  },
  calendarContacts: { davUrl: 'http://localhost/dav/', env: ENV },
  backups: {
    enabled: false,
    cadence: null,
    retention: null,
    lastRun: null,
    nextRun: null,
    env: ENV,
  },
  diaryEvents: { enabled: true, env: ENV },
  money: { currency: 'EUR', vatRate: 0.19, env: ENV },
  photos: { storagePath: '/data/photos', maxFileSizeBytes: 20971520, env: ENV },
  publicAddress: { externalUrl: null, trustProxy: false, secureCookies: true, env: ENV },
};

// HouseNameProvider fetches the household settings once per signed-in user (browser title).
const mockFetchHouseholdSettings = jest.fn<typeof SettingsApiTypes.fetchHouseholdSettings>();
jest.unstable_mockModule('./lib/settingsApi.js', () => ({
  fetchHouseholdSettings: mockFetchHouseholdSettings,
  updateHouseholdSettings: jest.fn<typeof SettingsApiTypes.updateHouseholdSettings>(),
}));

// The Trade picker of the New company form (#2255) lists trades through this module.
jest.unstable_mockModule('./lib/tradesApi.js', () => ({
  fetchTrades: jest.fn(async () => ({ trades: [] })),
  createTrade: jest.fn(),
  updateTrade: jest.fn(),
  deleteTrade: jest.fn(),
  mergeTrade: jest.fn(),
}));

// The shell and the Documents route gate read GET /api/paperless/status (#2252).
const mockGetPaperlessStatus = jest.fn<() => Promise<unknown>>();
jest.unstable_mockModule('./lib/paperlessApi.js', () => ({
  getPaperlessStatus: mockGetPaperlessStatus,
  listPaperlessDocuments: jest.fn(),
  getPaperlessDocument: jest.fn(),
  listPaperlessTags: jest.fn(),
  listPaperlessCorrespondents: jest.fn(),
  listPaperlessDocumentTypes: jest.fn(),
  getDocumentThumbnailUrl: jest.fn(),
  getDocumentPreviewUrl: jest.fn(),
  uploadPaperlessDocument: jest.fn(),
}));

describe('App', () => {
  // Dynamic imports
  let App: typeof AppTypes.App;

  beforeEach(async () => {
    // Dynamic import modules (only once)
    if (!App) {
      const appModule = await import('./App.js');
      App = appModule.App;

      // Pre-resolve lazy-loaded route components so the redirect test does not race
      // their dynamic import under CPU pressure (#1438).
      // The root path / renders HomePage (lazy). Pre-importing here warms the module cache
      // before any test rendering starts, making the 5s waitFor timeout safe to keep.
      await import('./pages/HomePage/HomePage.js');
    }

    // Reset mocks
    mockGetAuthMe.mockReset();
    mockLogin.mockReset();
    mockLogout.mockReset();
    mockFetchBudgetCategories.mockReset();
    mockCreateBudgetCategory.mockReset();
    mockUpdateBudgetCategory.mockReset();
    mockDeleteBudgetCategory.mockReset();
    mockListMilestones.mockReset();
    mockListMilestoneRows.mockReset();
    mockGetTimeline.mockReset();
    mockListWorkItems.mockReset();
    mockListWorkItemRows.mockReset();
    mockListHouseholdItems.mockReset();
    mockListHouseholdItemRows.mockReset();
    mockFetchVendors.mockReset();
    mockFetchVendor.mockReset();
    mockListUsers.mockReset();
    mockFetchAreasWithCounts.mockReset();
    mockFetchAreasWithCounts.mockResolvedValue([]);
    mockFetchAreaSummary.mockReset();
    mockFetchAreaCostLines.mockReset();
    mockFetchAreaCostLines.mockResolvedValue([]);
    mockListBackups.mockReset();
    mockGetSchedulerStatus.mockReset();
    mockGetIntegrationsStatus.mockReset();
    mockFetchAllInvoices.mockReset();
    mockFetchInvoiceById.mockReset();
    mockFetchWorkItemBudgets.mockReset();
    mockFetchHouseholdItemBudgets.mockReset();
    mockFetchHouseholdItemCategories.mockReset();
    mockFetchBudgetOverview.mockReset();
    mockGetAttention.mockReset();
    mockGetPaperlessStatus.mockReset();
    mockGetPaperlessStatus.mockResolvedValue({
      configured: false,
      reachable: false,
      error: null,
      paperlessUrl: null,
      filterTag: null,
    });
    mockGetHomeWeek.mockReset();
    mockGetHomePulse.mockReset();
    mockGetHomeSetup.mockReset();
    mockFetchBudgetSources.mockReset();
    mockFetchSubsidyPrograms.mockReset();
    mockListPreferences.mockReset();
    mockListDiaryEntries.mockReset();
    mockGetDiaryEntry.mockReset();
    mockFetchHouseholdSettings.mockReset();
    mockFetchHouseholdSettings.mockResolvedValue({
      householdName: 'Synthetic House',
      householdAddress: null,
      entriesLanguage: 'en',
    });

    // Default: Home data sources (an empty build that is not in set-up mode)
    mockGetAttention.mockResolvedValue({
      today: '2026-03-10',
      count: 0,
      snoozedCount: 0,
      rows: [],
      tidyUp: [],
      standing: [],
      criticalLine: null,
      catchUp: null,
    });
    mockGetHomeWeek.mockResolvedValue({
      today: '2026-03-10',
      from: '2026-03-10',
      to: '2026-03-30',
      items: [],
    });
    mockGetHomePulse.mockResolvedValue({
      leftToSpend: { expected: 0, best: 0, worst: 0, verdict: null },
      stillToPay: 0,
      stillToPayCount: 0,
      progress: { total: 0, done: 0, inProgress: 0 },
    });
    mockGetHomeSetup.mockResolvedValue({ coreComplete: true, steps: [] });

    // Default: money page data sources
    mockFetchBudgetOverview.mockResolvedValue({
      subsidySummary: {
        totalReductions: 0,
        activeSubsidyCount: 0,
        minTotalPayback: 0,
        maxTotalPayback: 0,
        oversubscribedSubsidies: [],
      },
    });
    mockFetchBudgetSources.mockResolvedValue({ budgetSources: [] });
    mockFetchSubsidyPrograms.mockResolvedValue({ subsidyPrograms: [] });
    mockListPreferences.mockResolvedValue([]);
    mockListDiaryEntries.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 5, totalItems: 0, totalPages: 0 },
    });

    // Default: budget categories returns empty list
    mockFetchBudgetCategories.mockResolvedValue({ categories: [] });

    // Default: milestones returns empty list (used by TimelinePage via useMilestones)
    mockListMilestones.mockResolvedValue([]);
    mockListMilestoneRows.mockResolvedValue([]);

    // Default: timeline returns empty data (used by TimelinePage via useTimeline)
    mockGetTimeline.mockResolvedValue({
      workItems: [],
      dependencies: [],
      milestones: [],
      householdItems: [],
      criticalPath: [],
      dateRange: null,
    });

    // Default: work items returns empty paginated list (used by WorkItemsPage and
    // MilestoneWorkItemLinker via listWorkItems)
    mockListWorkItems.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 20, totalItems: 0, totalPages: 0 },
    });

    // The Tasks list reads the rows endpoint
    mockListWorkItemRows.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 },
      scopeTotal: 0,
    });

    // Default: household items returns empty paginated list (used by HouseholdItemsPage)
    mockListHouseholdItems.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 0 },
    });
    mockListHouseholdItemRows.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 },
      scopeTotal: 0,
      totals: { expectedCost: 0, invoiced: 0, paid: 0 },
    });

    // Default: fetchVendor stays pending — keeps VendorDetailPage in loading state
    // when the /settings/vendors/:id route is tested via App.test.tsx
    mockFetchVendor.mockReturnValue(new Promise(() => {}));

    // Default: vendors returns empty list (used by HouseholdItemsPage vendor filter)
    mockFetchVendors.mockResolvedValue({
      vendors: [],
      pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 0 },
    });

    // Default: users returns empty list (used by WorkItemsPage assigned-to filter)
    mockListUsers.mockResolvedValue({ users: [] });

    // Default: invoices returns empty data (used by InvoicesPage)
    mockFetchAllInvoices.mockResolvedValue({
      invoices: [],
      pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 0 },
      chipCounts: EMPTY_CHIP_COUNTS,
      summary: {
        pending: { count: 0, totalAmount: 0 },
        paid: { count: 0, totalAmount: 0 },
        claimed: { count: 0, totalAmount: 0 },
        quotation: { count: 0, totalAmount: 0 },
        overdue: { count: 0, totalAmount: 0 },
        claimable: { count: 0, totalAmount: 0 },
        quotationCoveredByDeposits: 0,
        openPayable: { count: 0, totalAmount: 0 },
        refundsDue: { count: 0, totalAmount: 0 },
      },
      listTotals: {
        openPayable: { count: 0, totalAmount: 0 },
        offers: { count: 0, amount: 0, paid: 0, stillToPay: 0, remainingOnOffer: 0 },
      },
    });
    mockFetchWorkItemBudgets.mockResolvedValue([]);
    mockFetchHouseholdItemBudgets.mockResolvedValue([]);
    mockFetchHouseholdItemCategories.mockResolvedValue({ categories: [] });

    // Default: authenticated user (no setup required)
    mockGetAuthMe.mockResolvedValue({
      user: {
        id: 'test-user-123',
        email: 'test@example.com',
        displayName: 'Test User',
        role: 'member',
        authProvider: 'local',
        oidcLinked: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
        deactivatedAt: null,
      },
      setupRequired: false,
      oidcEnabled: false,
    });
  });

  it('renders without crashing', async () => {
    render(<App />);
    expect(document.body).toBeInTheDocument();
    // Wait for auth check and lazy-loaded component to resolve
    await waitFor(() => expect(screen.queryByText('Loading...')).not.toBeInTheDocument(), {
      timeout: 5000,
    });
  });

  it('shows the translated Loading... fallback while a lazy route is pending (#2260)', async () => {
    render(<App />);
    // Synchronous first render: lazy chunk and auth check are both still pending.
    expect(screen.getByText('Loading...')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Loading...')).not.toBeInTheDocument(), {
      timeout: 5000,
    });
  });

  it('renders the compact AppShell below 1024 px: top bar, bottom bar and no sidebar or floating button', async () => {
    render(<App />);

    // Wait for auth loading to complete
    await waitFor(() => expect(screen.queryByText('Loading...')).not.toBeInTheDocument(), {
      timeout: 5000,
    });

    // jsdom's default matchMedia never matches, so the shell is the phone and tablet one
    expect(screen.getByTestId('bottom-bar')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBe(
      screen.getByTestId('bottom-bar'),
    );
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.queryByTestId('menu-fab')).toBeNull();
    expect(screen.queryByTestId('sidebar-overlay')).toBeNull();
    expect(screen.getByRole('banner')).toBe(screen.getByTestId('top-bar'));

    // Main content area should be present
    const main = screen.getByRole('main');
    expect(main).toBeInTheDocument();
  });

  // NOTE: bumped to 15000ms; underlying lazy-import flake tracked in #1438.
  it('shows the Home page at the root path /', async () => {
    render(<App />);

    // Wait for the lazy-loaded HomePage component to resolve
    const heading = await screen.findByRole('heading', { name: /^home$/i }, { timeout: 5000 });
    expect(heading).toBeInTheDocument();
  }, 15000);

  it('navigates to Work Items page when /project/work-items path is accessed', async () => {
    window.history.pushState({}, 'Work Items', '/project/work-items');
    render(<App />);

    // Wait for lazy-loaded WorkItems component to resolve
    // The WorkItemsPage h1 reads "Tasks" (page identity, #2202)
    const heading = await screen.findByRole(
      'heading',
      { name: /^tasks$/i, level: 1 },
      { timeout: 5000 },
    );
    expect(heading).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Tasks \u00B7 Synthetic House'));
  }, 15000);

  it('redirects /budget/categories to the Cost categories section of Project setup', async () => {
    window.history.pushState({}, 'Budget Categories', '/budget/categories');
    render(<App />);

    // The redirect is final (route map stage "done"): the page is Project setup, not a tab.
    // Extended timeout: requires lazy-load of ManagePage after the redirect.
    const heading = await screen.findByRole(
      'heading',
      { level: 2, name: 'Cost categories' },
      { timeout: 5000 },
    );
    expect(heading).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Budget Categories' })).not.toBeInTheDocument();
    expect(window.location.pathname).toBe('/settings/manage');
    expect(window.location.hash).toBe('#cost-categories');
    expect(window.location.search).toBe('');
  });

  it('navigates to Schedule page when /schedule/gantt path is accessed', async () => {
    window.history.pushState({}, 'Schedule', '/schedule/gantt');
    render(<App />);

    // Wait for lazy-loaded TimelinePage component to resolve.
    // Use an extended timeout because TimelinePage has more static imports
    // (useMilestones, MilestonePanel) which makes the lazy load slower in CI.
    const heading = await screen.findByRole('heading', { name: /schedule/i }, { timeout: 10000 });
    expect(heading).toBeInTheDocument();
  }, 15000);

  it('navigates to Household Items page when /project/household-items path is accessed', async () => {
    window.history.pushState({}, 'Household Items', '/project/household-items');
    render(<App />);

    // Wait for lazy-loaded HouseholdItems component to resolve.
    // The HouseholdItemsPage h1 reads "Purchases" (page identity, #2202).
    // Use level: 1 to match the page title h1 (not the h2 empty state).
    const heading = await screen.findByRole(
      'heading',
      { name: /^purchases( \(\d+\))?$/i, level: 1 },
      { timeout: 5000 },
    );
    expect(heading).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Purchases \u00B7 Synthetic House'));
  }, 15000);

  it('navigates to Invoices page when /budget/invoices path is accessed', async () => {
    window.history.pushState({}, 'Invoices', '/budget/invoices');
    render(<App />);

    // Wait for lazy-loaded Invoices component to resolve
    // The InvoicesPage h1 reads "Invoices" (page identity, #2203)
    const heading = await screen.findByRole(
      'heading',
      { name: /^invoices$/i, level: 1 },
      { timeout: 5000 },
    );
    expect(heading).toBeInTheDocument();
    await waitFor(() =>
      expect(document.title).toBe('Invoices \u00B7 Money \u00B7 Synthetic House'),
    );
  }, 15000);

  it('mounts the invoice create provider: ?create=1 opens the New offer dialog in place over the list', async () => {
    window.history.pushState({}, 'New offer', '/budget/invoices?create=1&kind=offer');
    render(<App />);

    const dialog = await screen.findByRole('dialog', { name: 'New offer' }, { timeout: 5000 });

    expect(dialog).toBeInTheDocument();
    // In place: the list page stays behind the dialog and the create params are gone.
    expect(
      screen.getByRole('heading', { name: /^invoices/i, level: 1, hidden: true }),
    ).toBeInTheDocument();
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(window.location.pathname).toBe('/budget/invoices');
  }, 15000);

  it('serves the Convert page at /budget/invoices/:id/convert (offer not found state)', async () => {
    const { ApiClientError } = await import('./lib/apiClient.js');
    mockFetchInvoiceById.mockRejectedValue(
      new ApiClientError(404, { code: 'NOT_FOUND', message: 'Invoice not found' }),
    );
    window.history.pushState({}, 'Convert', '/budget/invoices/off-404/convert');
    render(<App />);

    const heading = await screen.findByRole(
      'heading',
      { name: 'Offer not found', level: 1 },
      { timeout: 5000 },
    );
    expect(heading).toBeInTheDocument();
    expect(mockFetchInvoiceById).toHaveBeenCalledWith('off-404');
    expect(screen.getByTestId('convert-not-found')).toBeInTheDocument();
    // The Convert route is its own page: the offer page's header never renders.
    expect(screen.queryByTestId('convert-quotation-button')).toBeNull();
  }, 15000);

  it('serves the Offers chip at /budget/invoices?status=quotation', async () => {
    window.history.pushState({}, 'Offers', '/budget/invoices?status=quotation');
    render(<App />);

    const chip = await screen.findByTestId('invoices-chip-quotation', undefined, {
      timeout: 5000,
    });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(window.location.search).toBe('?status=quotation');
  }, 15000);

  it('redirects /invoices?status=quotation to the Offers chip of /budget/invoices', async () => {
    window.history.pushState({}, 'Offers', '/invoices?status=quotation');
    render(<App />);

    const chip = await screen.findByTestId('invoices-chip-quotation', undefined, {
      timeout: 5000,
    });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(window.location.pathname).toBe('/budget/invoices');
    expect(window.location.search).toBe('?status=quotation');
  }, 15000);

  it('rewrites the old /budget/invoices?openOnly=true link to the To pay chip in one replace', async () => {
    window.history.pushState({}, 'Open items', '/budget/invoices?openOnly=true&page=2&q=roof');
    const replace = jest.spyOn(window.history, 'replaceState');
    render(<App />);

    const chip = await screen.findByTestId('invoices-chip-pending', undefined, { timeout: 5000 });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(window.location.pathname).toBe('/budget/invoices');
    expect(new URLSearchParams(window.location.search).get('status')).toBe('pending');
    expect(new URLSearchParams(window.location.search).get('q')).toBe('roof');
    expect(window.location.search).not.toContain('openOnly');
    expect(window.location.search).not.toContain('page=');
    const toInvoices = replace.mock.calls.filter(([, , url]) =>
      String(url).includes('status=pending'),
    );
    expect(toInvoices).toHaveLength(1);
    replace.mockRestore();
  }, 15000);

  it('serves /diary/new with the capture screen (Story #2221)', async () => {
    mockListDiaryEntries.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 50, totalPages: 0, totalItems: 0 },
    });
    window.history.pushState({}, 'New entry', '/diary/new');
    render(<App />);

    expect(
      await screen.findByTestId('capture-screen', undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: /^New entry · / })).toBeInTheDocument();
    expect(mockGetDiaryEntry).not.toHaveBeenCalled();
  }, 15000);

  it('serves /diary/:id/edit with the same capture screen and loads the entry (Story #2221)', async () => {
    mockListDiaryEntries.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 50, totalPages: 0, totalItems: 0 },
    });
    mockGetDiaryEntry.mockResolvedValue({
      id: 'draft-9',
      entryType: 'daily_log',
      entryDate: '2026-10-18',
      title: 'Screed',
      body: '',
      metadata: null,
      isAutomatic: false,
      isSigned: false,
      status: 'draft',
    } as never);
    // The page loads the entry's photos through the real photo API; answer that one request.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ photos: [] }),
    })) as unknown as typeof fetch;
    window.history.pushState({}, 'Edit entry', '/diary/draft-9/edit');
    render(<App />);

    expect(
      await screen.findByTestId('capture-screen', undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(mockGetDiaryEntry).toHaveBeenCalledWith('draft-9');
    expect(screen.getByTestId('capture-title-input')).toHaveValue('Screed');
    globalThis.fetch = originalFetch;
  }, 15000);

  it('renders the Photos page at /photos (Story #2162)', async () => {
    window.history.pushState({}, 'Photos', '/photos');
    render(<App />);

    expect(
      await screen.findByTestId('photos-page', undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^photos$/i, level: 1 })).toBeInTheDocument();
  });

  it('renders the Areas page at /areas (Story #2218)', async () => {
    window.history.pushState({}, 'Areas', '/areas');
    render(<App />);

    expect(
      await screen.findByTestId('areas-page', undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^areas$/i, level: 1 })).toBeInTheDocument();
    await waitFor(() => expect(mockFetchAreasWithCounts).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.title).toContain('Areas'));
  }, 15000);

  it('renders the Area page at /areas/:id and loads that area (Story #2251)', async () => {
    mockFetchAreaSummary.mockResolvedValue(makeAreaSummary());
    mockListDiaryEntries.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 3, totalItems: 0, totalPages: 0 },
    } as never);
    window.history.pushState({}, 'Area', '/areas/floor');
    render(<App />);

    expect(
      await screen.findByRole('heading', { name: 'Ground floor', level: 1 }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(mockFetchAreaSummary).toHaveBeenCalledWith('floor');
    expect(screen.queryByTestId('areas-page')).not.toBeInTheDocument();
    await waitFor(() => expect(document.title).toContain('Ground floor'));
  }, 15000);

  it('lands the retired /tags path on the Areas page (Story #2218)', async () => {
    window.history.pushState({}, 'Tags', '/tags');
    render(<App />);

    expect(
      await screen.findByTestId('areas-page', undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(window.location.pathname).toBe('/areas');
  }, 15000);

  it('renders the photo spot viewer at /photos/spot/:areaKey/:orientationKey (Story #2162)', async () => {
    window.history.pushState({}, 'Spot', '/photos/spot/none/none');
    render(<App />);

    expect(
      await screen.findByTestId('photo-spot-viewer', undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it('shows NotFoundPage for unrecognized routes', async () => {
    window.history.pushState({}, 'Unknown', '/unknown-route');
    render(<App />);

    // Wait for lazy-loaded NotFound component to resolve
    const heading = await screen.findByRole(
      'heading',
      { level: 1, name: 'Page not found' },
      { timeout: 5000 },
    );
    expect(heading).toBeInTheDocument();
    // The compact shell has no sidebar logo, so the page's own link is the only one.
    expect(
      within(screen.getByRole('main')).getByRole('link', { name: 'Go to Home' }),
    ).toHaveAttribute('href', '/');
    expect(screen.getAllByRole('link', { name: 'Go to Home' })).toHaveLength(1);
  });

  it('navigates to the Companies page at /companies', async () => {
    window.history.pushState({}, 'Companies', '/companies');
    render(<App />);

    const heading = await screen.findByRole(
      'heading',
      { level: 1, name: 'Companies' },
      { timeout: 5000 },
    );
    expect(heading).toBeInTheDocument();
    expect(window.location.pathname).toBe('/companies');
  });

  it('redirects /settings/vendors to /companies in one hop, keeping the query', async () => {
    window.history.pushState({}, 'Vendors', '/settings/vendors?q=roof');
    render(<App />);

    const heading = await screen.findByRole(
      'heading',
      { level: 1, name: 'Companies' },
      { timeout: 5000 },
    );
    expect(heading).toBeInTheDocument();
    expect(window.location.pathname).toBe('/companies');
    expect(window.location.search).toBe('?q=roof');
  });

  it('navigates to VendorDetailPage at /companies/:id', async () => {
    window.history.pushState({}, 'Company Detail', '/companies/vendor-1');
    render(<App />);

    // fetchVendor never resolves, so the page stays in its loading state; no 404 appears.
    await waitFor(
      () => {
        expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
      },
      { timeout: 5000 },
    );
    expect(screen.queryByRole('heading', { name: /page not found/i })).not.toBeInTheDocument();
    expect(window.location.pathname).toBe('/companies/vendor-1');
  });

  it('redirects /settings/vendors/:id to /companies/:id (keeps the id)', async () => {
    window.history.pushState({}, 'Vendor Detail', '/settings/vendors/vendor-7');
    render(<App />);

    await waitFor(() => expect(window.location.pathname).toBe('/companies/vendor-7'), {
      timeout: 5000,
    });
    expect(screen.queryByRole('heading', { name: /page not found/i })).not.toBeInTheDocument();
  });

  describe('role guard on admin-only settings routes (D-23)', () => {
    const noAccessHeading = 'No access';

    function signInAs(role: 'admin' | 'member') {
      mockGetAuthMe.mockResolvedValue({
        user: {
          id: 'test-user-123',
          email: 'test@example.com',
          displayName: 'Test User',
          role,
          authProvider: 'local',
          oidcLinked: false,
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-01T00:00:00.000Z',
          deactivatedAt: null,
        },
        setupRequired: false,
        oidcEnabled: false,
      });
    }

    it('covers every admin-guarded page of the route map with a member test above', () => {
      // The ids whose member-sees-No-access test lives in this describe (users, backups,
      // integrations). A new admin page fails here until its member test is added and listed.
      const COVERED_BY_MEMBER_TESTS = [
        'settingsUsers',
        'settingsBackups',
        'settingsIntegrations',
      ].sort();
      interface LooseEntry {
        id?: string;
        kind: string;
        guard: string;
        stage: string;
        match?: { condition?: string; appliesTo?: readonly string[]; query?: object };
      }
      const entries: readonly LooseEntry[] = ROUTE_MAP;
      const adminPages = entries
        .filter((e) => e.kind === 'page' && e.guard === 'admin' && e.stage !== 'planned')
        .map((e) => e.id)
        .sort();
      expect(adminPages).toEqual(COVERED_BY_MEMBER_TESTS);

      const notAdminRule = entries.find(
        (e) => e.kind === 'redirect' && e.match?.condition === 'not-admin',
      );
      expect([...(notAdminRule?.match?.appliesTo ?? [])].sort()).toEqual(COVERED_BY_MEMBER_TESTS);
    });

    it('shows No access in place for a member at /settings/users without loading users', async () => {
      window.history.pushState({}, 'Users', '/settings/users');
      render(<App />);

      expect(
        await screen.findByRole('heading', { level: 1, name: noAccessHeading }, { timeout: 5000 }),
      ).toBeInTheDocument();
      expect(window.location.pathname).toBe('/settings/users');
      expect(screen.queryByRole('heading', { level: 1, name: 'Users' })).toBeNull();
      expect(mockListUsers).not.toHaveBeenCalled();
    });

    it('shows No access in place for a member at /settings/backups without loading backups', async () => {
      window.history.pushState({}, 'Backups', '/settings/backups');
      render(<App />);

      expect(
        await screen.findByRole('heading', { level: 1, name: noAccessHeading }, { timeout: 5000 }),
      ).toBeInTheDocument();
      expect(window.location.pathname).toBe('/settings/backups');
      expect(mockListBackups).not.toHaveBeenCalled();
      expect(mockGetSchedulerStatus).not.toHaveBeenCalled();
    });

    it('keeps Settings highlighted and offers Back to Home on the No access page', async () => {
      window.history.pushState({}, 'Users', '/settings/users');
      render(<App />);

      await screen.findByRole('heading', { level: 1, name: noAccessHeading }, { timeout: 5000 });
      expect(screen.getByRole('link', { name: 'Back to Home' })).toHaveAttribute('href', '/');
      expect(screen.getByRole('link', { name: /^settings$/i })).toHaveAttribute(
        'aria-current',
        'page',
      );
    });

    it('lets an admin through to the User Management page', async () => {
      signInAs('admin');
      window.history.pushState({}, 'Users', '/settings/users');
      render(<App />);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'Users' }, { timeout: 5000 }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: noAccessHeading })).toBeNull();
      await waitFor(() => expect(mockListUsers).toHaveBeenCalled());
    });

    it('lets an admin through to the Backups page', async () => {
      signInAs('admin');
      mockListBackups.mockResolvedValue({ backups: [], upload: { maxBytes: 21474836480 } });
      mockGetSchedulerStatus.mockResolvedValue({
        scheduler: { enabled: false, lastRun: null, nextRuns: [] },
      });
      window.history.pushState({}, 'Backups', '/settings/backups');
      render(<App />);

      await waitFor(() => expect(mockListBackups).toHaveBeenCalled(), { timeout: 5000 });
      expect(screen.queryByRole('heading', { name: noAccessHeading })).toBeNull();
    });

    it('shows No access in place for a member at /settings/integrations without loading it', async () => {
      window.history.pushState({}, 'Integrations', '/settings/integrations');
      render(<App />);

      expect(
        await screen.findByRole('heading', { level: 1, name: noAccessHeading }, { timeout: 5000 }),
      ).toBeInTheDocument();
      expect(window.location.pathname).toBe('/settings/integrations');
      expect(mockGetIntegrationsStatus).not.toHaveBeenCalled();
    });

    it('lets an admin through to the Integrations page', async () => {
      signInAs('admin');
      mockGetIntegrationsStatus.mockResolvedValue(integrationsBody);
      window.history.pushState({}, 'Integrations', '/settings/integrations');
      render(<App />);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'Integrations' }, { timeout: 5000 }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: noAccessHeading })).toBeNull();
      await waitFor(() => expect(mockGetIntegrationsStatus).toHaveBeenCalled());
    });

    it('ends a member following the legacy /admin/users link on the No access page', async () => {
      window.history.pushState({}, 'Admin users', '/admin/users');
      render(<App />);

      expect(
        await screen.findByRole('heading', { level: 1, name: noAccessHeading }, { timeout: 5000 }),
      ).toBeInTheDocument();
      expect(window.location.pathname).toBe('/settings/users');
    });
  });

  it('redirects /budget/vendors to /companies', async () => {
    window.history.pushState({}, 'Budget Vendors', '/budget/vendors');
    render(<App />);

    const heading = await screen.findByRole(
      'heading',
      { level: 1, name: 'Companies' },
      { timeout: 5000 },
    );
    expect(heading).toBeInTheDocument();
    expect(window.location.pathname).toBe('/companies');
  });

  it('redirects /budget/vendors/:id to /companies/:id (preserves id param)', async () => {
    window.history.pushState({}, 'Budget Vendor Detail', '/budget/vendors/vendor-42');
    render(<App />);

    await waitFor(() => expect(window.location.pathname).toBe('/companies/vendor-42'), {
      timeout: 5000,
    });
    expect(screen.queryByRole('heading', { name: /page not found/i })).not.toBeInTheDocument();
  });

  // ── Dialog routes (#2212): /…/new opens the ObjectForm over its list or the page you came from ──

  describe('signed-out visit to a dialog route (#2287)', () => {
    it('redirects to /login with next = the full create URL, search included (not the list)', async () => {
      mockGetAuthMe.mockResolvedValue({ user: null, setupRequired: false, oidcEnabled: false });
      window.history.pushState({}, '', '/project/work-items/new?areaId=x');
      render(<App />);

      await waitFor(() => expect(window.location.pathname).toBe('/login'), { timeout: 5000 });
      const next = new URLSearchParams(window.location.search).get('next');
      expect(next).toBe('/project/work-items/new?areaId=x');
    }, 15000);
  });

  describe('OAuth consent route (#2422)', () => {
    const REQUEST = `csq_${'a'.repeat(64)}`;

    it('sends a signed-out visitor to /login with next = the consent URL, request kept', async () => {
      mockGetAuthMe.mockResolvedValue({ user: null, setupRequired: false, oidcEnabled: false });
      window.history.pushState({}, '', '/connect?request=csq_x');
      render(<App />);

      await waitFor(() => expect(window.location.pathname).toBe('/login'), { timeout: 5000 });
      expect(window.location.search).toBe('?next=%2Fconnect%3Frequest%3Dcsq_x');
    }, 15000);

    it('renders the consent page for a signed-in user without the app shell', async () => {
      window.history.pushState({}, '', `/connect?request=${REQUEST}`);
      const { unmount } = render(<App />);

      expect(
        await screen.findByRole(
          'heading',
          { level: 1, name: 'Connect an app to Cornerstone' },
          { timeout: 5000 },
        ),
      ).toBeInTheDocument();
      expect(screen.queryByRole('banner')).toBeNull();
      expect(screen.queryByRole('navigation')).toBeNull();
      unmount();

      // The same checks would pass on a broken shell, so prove the shell does render a banner.
      window.history.pushState({}, '', '/');
      render(<App />);
      expect(await screen.findByRole('banner', undefined, { timeout: 5000 })).toBeInTheDocument();
    }, 15000);
  });

  describe('Documents route (#2252)', () => {
    function signIn() {
      mockGetAuthMe.mockResolvedValue({
        user: {
          id: 'test-user-123',
          email: 'test@example.com',
          displayName: 'Test User',
          role: 'member',
          authProvider: 'local',
          oidcLinked: false,
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-01T00:00:00.000Z',
          deactivatedAt: null,
        },
        setupRequired: false,
        oidcEnabled: false,
      });
    }

    it('redirects /documents to Home in one hop when Paperless is not configured', async () => {
      signIn();
      window.history.pushState({}, '', '/documents?q=roof');
      render(<App />);

      await waitFor(() => expect(window.location.pathname).toBe('/'), { timeout: 5000 });
      // the rule carries the whole query (carries: ['*'])
      expect(window.location.search).toBe('?q=roof');
    }, 15000);

    it('serves the Documents page (h1) when Paperless is configured', async () => {
      signIn();
      mockGetPaperlessStatus.mockResolvedValue({
        configured: true,
        reachable: false,
        error: null,
        paperlessUrl: 'https://paperless.example.test',
        filterTag: null,
      });
      window.history.pushState({}, '', '/documents');
      render(<App />);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'Documents' }, { timeout: 5000 }),
      ).toBeInTheDocument();
      expect(window.location.pathname).toBe('/documents');
    }, 15000);
  });

  describe('dialog routes', () => {
    function pushDialog(path: string, usr?: unknown) {
      window.history.pushState(
        usr === undefined ? {} : { usr, key: 'dialogkey', idx: 1 },
        '',
        path,
      );
    }

    it('a deep link to /project/work-items/new shows the Tasks list behind the New task dialog', async () => {
      pushDialog('/project/work-items/new');
      render(<App />);

      const dialog = await screen.findByRole('dialog', { name: 'New task' }, { timeout: 5000 });
      expect(dialog).toBeInTheDocument();
      expect(
        await screen.findByRole('heading', { name: /^tasks$/i, level: 1 }, { timeout: 5000 }),
      ).toBeInTheDocument();
      expect(window.location.pathname).toBe('/project/work-items/new');
    }, 15000);

    it('Cancel on a deep link replaces the entry with the list and closes the dialog', async () => {
      pushDialog('/project/work-items/new');
      render(<App />);
      const dialog = await screen.findByRole('dialog', { name: 'New task' }, { timeout: 5000 });

      fireEvent.click(within(dialog).getByTestId('object-form-cancel'));

      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(window.location.pathname).toBe('/project/work-items');
    }, 15000);

    it('with a background, the page you came from renders behind the dialog', async () => {
      pushDialog('/project/work-items/new', {
        background: {
          pathname: '/project/household-items',
          search: '',
          hash: '',
          state: null,
          key: 'bg',
        },
      });
      render(<App />);

      await screen.findByRole('dialog', { name: 'New task' }, { timeout: 5000 });
      expect(
        await screen.findByRole(
          'heading',
          { name: /^purchases( \(\d+\))?$/i, level: 1 },
          { timeout: 5000 },
        ),
      ).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: /^tasks$/i, level: 1 })).toBeNull();
    }, 15000);

    it('an unsafe background is ignored: the parent list renders instead', async () => {
      pushDialog('/project/work-items/new', {
        background: { pathname: '//evil.example', search: '', hash: '', state: null, key: 'bg' },
      });
      render(<App />);

      await screen.findByRole('dialog', { name: 'New task' }, { timeout: 5000 });
      expect(
        await screen.findByRole('heading', { name: /^tasks$/i, level: 1 }, { timeout: 5000 }),
      ).toBeInTheDocument();
    }, 15000);

    it('a background that is itself a dialog route is ignored (no dialog behind a dialog)', async () => {
      pushDialog('/project/milestones/new', {
        background: {
          pathname: '/project/work-items/new',
          search: '',
          hash: '',
          state: null,
          key: 'bg',
        },
      });
      render(<App />);

      await screen.findByRole('dialog', { name: 'New milestone' }, { timeout: 5000 });
      expect(
        await screen.findByRole(
          'heading',
          { name: /^milestones( \(\d+\))?$/i, level: 1 },
          { timeout: 5000 },
        ),
      ).toBeInTheDocument();
    }, 15000);

    it.each([
      ['/project/household-items/new', 'New purchase', /^purchases( \(\d+\))?$/i],
      ['/project/milestones/new', 'New milestone', /^milestones( \(\d+\))?$/i],
      ['/companies/new', 'New company', /^companies( \(\d+\))?$/i],
    ])(
      '%s opens %s over its own list',
      async (path, dialogName, listHeading) => {
        pushDialog(path);
        render(<App />);

        await screen.findByRole('dialog', { name: dialogName }, { timeout: 5000 });
        expect(
          await screen.findByRole('heading', { name: listHeading, level: 1 }, { timeout: 5000 }),
        ).toBeInTheDocument();
      },
      15000,
    );

    it('offers "New trade" in the New company step opened from a company picker (provider order, #2255)', async () => {
      const user = userEvent.setup();
      pushDialog('/budget/invoices?create=1&kind=offer');
      render(<App />);
      await screen.findByRole('dialog', { name: 'New offer' }, { timeout: 5000 });

      // The company picker of the New offer dialog -> "New company <text>" -> the company step.
      const companyInput = await screen.findByLabelText(enBudget.invoiceForm.company.label, {
        exact: false,
      });
      await user.type(companyInput, 'Synthetic Glazing Co');
      await user.click(
        await screen.findByRole('option', {
          name: enBudget.companies.picker.newNamed.replace('{{name}}', 'Synthetic Glazing Co'),
        }),
      );
      const tradeInput = await screen.findByLabelText(enBudget.companies.form.trade);
      await user.type(tradeInput, 'Glazing');

      expect(
        await screen.findByRole('option', {
          name: enCommon.entityPicker.new.trade.replace('{{name}}', 'Glazing'),
        }),
      ).toBeInTheDocument();
    }, 20000);

    it('renders exactly one dialog and one page heading in the tab title of the page behind', async () => {
      pushDialog('/project/work-items/new');
      render(<App />);
      await screen.findByRole('dialog', { name: 'New task' }, { timeout: 5000 });
      expect(screen.getAllByRole('dialog')).toHaveLength(1);
      await waitFor(() => expect(document.title).toContain('New task'));
    }, 15000);
  });
});

/**
 * The setup and login routes sit outside the shell, so they use the shared translated
 * `RouteFallback` (introduced by #2260) like every other lazy route. #2261 pins it because it is
 * the first thing a signed-out visitor sees. The fallback is not reachable with the lazy-route
 * mocks (the module resolves before the first assertion), so the source is pinned instead; the
 * rendered text is covered by the #2260 test above.
 */
describe('auth route Suspense fallback (#2261)', () => {
  const appSource = fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), 'App.tsx'),
    'utf8',
  );

  it('translates the fallback through the common loading key', () => {
    const body = /function RouteFallback\(\) \{([\s\S]*?)\n\}/.exec(appSource)?.[1] ?? '';
    expect(body).toContain("useTranslation('common')");
    expect(body).toContain("t('loading')");
    expect(appSource).not.toContain("'Loading...'");
    expect(appSource).not.toMatch(/>\s*Loading\.\.\.\s*</);
  });

  it('uses the shared fallback for the setup and login routes', () => {
    for (const route of ['setup', 'login']) {
      const at = appSource.indexOf(`path={routePattern('${route}')}`);
      expect(at).toBeGreaterThan(-1);
      expect(appSource.slice(at, at + 400)).toContain('<Suspense fallback={<RouteFallback />}>');
    }
  });

  it('the common loading key exists in both locales', () => {
    const de = JSON.parse(
      fs.readFileSync(
        path.join(path.dirname(fileURLToPath(import.meta.url)), 'i18n/de/common.json'),
        'utf8',
      ),
    ) as { loading?: string };
    expect(enCommon.loading).toBe('Loading...');
    expect(de.loading).toBeTruthy();
  });
});
