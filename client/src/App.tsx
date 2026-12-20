import './i18n/index.js';
import { lazy, Suspense, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom';
import { LIVE_REDIRECT_ROUTES, liveConditionalRules, routePattern } from '@cornerstone/shared';
import { AppShell } from './components/AppShell/AppShell';
import { AuthProvider } from './contexts/AuthContext';
import { ThemeProvider, useTheme } from './contexts/ThemeContext';
import { LocaleProvider, useLocale } from './contexts/LocaleContext';
import { useAuth } from './contexts/AuthContext';
import { AuthGuard } from './components/AuthGuard/AuthGuard';
import { RoleGuard } from './components/AuthGuard/RoleGuard';
import { ToastProvider } from './components/Toast/ToastContext';
import { ToastList } from './components/Toast/Toast';
import { ChunkLoadErrorBoundary } from './components/ChunkLoadErrorBoundary/index.js';
import { RouteRedirect } from './navigation/RouteRedirect.js';
import { RouteGate } from './navigation/RouteGate.js';
import { RouteTitleFallback } from './navigation/RouteTitleFallback.js';
import { HouseNameProvider } from './contexts/HouseNameContext.js';
import { displayLocationFor } from './navigation/dialogRoutes.js';
import { RealLocationContext, RealLocationKeyContext } from './navigation/realLocation.js';
import { CaptureUploadProvider } from './capture/CaptureUploadProvider.js';
import { CompanyCreateProvider } from './objectForms/CompanyCreateProvider.js';
import { FinancingCreateProvider } from './objectForms/FinancingCreateProvider.js';
import { InvoiceCreateProvider } from './objectForms/InvoiceCreateProvider.js';
import { TagCreateProvider } from './objectForms/TagCreateProvider.js';
import { ApiTokenCreateProvider } from './objectForms/ApiTokenCreateProvider.js';
import { PhotoDialogsProvider } from './photos/PhotoDialogsProvider.js';
import { ObjectFormRoutes } from './objectForms/ObjectFormRoutes.js';

/** Translated Suspense fallback for lazily loaded routes. */
function RouteFallback() {
  const { t } = useTranslation('common');
  return <div>{t('loading')}</div>;
}

/**
 * Bridge component that syncs theme with server when user authenticates.
 * Must be placed inside AuthProvider but outside Routes to access useAuth and useTheme.
 */
function ThemeServerSync() {
  const { user } = useAuth();
  const { syncWithServer } = useTheme();

  useEffect(() => {
    if (user) {
      void syncWithServer(user.id);
    }
  }, [user, syncWithServer]);

  return null;
}

/**
 * Bridge component that syncs locale with server when user authenticates.
 * Must be placed inside AuthProvider but outside Routes to access useAuth and useLocale.
 */
function LocaleServerSync() {
  const { user } = useAuth();
  const { syncWithServer } = useLocale();

  useEffect(() => {
    if (user) {
      void syncWithServer(user.id);
    }
  }, [user, syncWithServer]);

  return null;
}

const SetupPage = lazy(() => import('./pages/SetupPage/SetupPage'));
const LoginPage = lazy(() => import('./pages/LoginPage/LoginPage'));
const HomePage = lazy(() => import('./pages/HomePage/HomePage'));
const WorkItemsPage = lazy(() => import('./pages/WorkItemsPage/WorkItemsPage'));
const WorkItemDetailPage = lazy(() => import('./pages/WorkItemDetailPage/WorkItemDetailPage'));
const BudgetOverviewPage = lazy(() => import('./pages/BudgetOverviewPage/BudgetOverviewPage'));
const VendorsPage = lazy(() => import('./pages/VendorsPage/VendorsPage'));
const VendorDetailPage = lazy(() => import('./pages/VendorDetailPage/VendorDetailPage'));
const FinancingPage = lazy(() => import('./pages/BudgetSourcesPage/FinancingPage'));
const FundingSourcePage = lazy(() => import('./pages/BudgetSourcesPage/FundingSourcePage'));
const GrantPage = lazy(() => import('./pages/SubsidyProgramsPage/GrantPage'));
const TimelinePage = lazy(() => import('./pages/TimelinePage/TimelinePage'));
const HouseholdItemsPage = lazy(() => import('./pages/HouseholdItemsPage/HouseholdItemsPage'));
const HouseholdItemDetailPage = lazy(
  () => import('./pages/HouseholdItemDetailPage/HouseholdItemDetailPage'),
);
const MilestonesPage = lazy(() => import('./pages/MilestonesPage/MilestonesPage'));
const MilestoneDetailPage = lazy(() => import('./pages/MilestoneDetailPage/MilestoneDetailPage'));
const ManagePage = lazy(() => import('./pages/ManagePage/ManagePage.js'));
const OAuthConsentPage = lazy(() => import('./pages/OAuthConsentPage/OAuthConsentPage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage/ProfilePage'));
const UserManagementPage = lazy(() => import('./pages/UserManagementPage/UserManagementPage'));
const BackupsPage = lazy(() => import('./pages/BackupsPage/BackupsPage'));
const IntegrationsPage = lazy(() => import('./pages/IntegrationsPage/IntegrationsPage'));
const InvoicesPage = lazy(() => import('./pages/InvoicesPage/InvoicesPage'));
const InvoiceDetailPage = lazy(() => import('./pages/InvoiceDetailPage/InvoiceDetailPage'));
const InvoiceConvertPage = lazy(() => import('./pages/InvoiceDetailPage/InvoiceConvertPage'));
const AutoItemizePage = lazy(() => import('./pages/AutoItemizePage/index.js'));
const ReportWizardPage = lazy(() => import('./pages/ReportWizardPage/index.js'));
const PaperlessInvoiceReviewPage = lazy(
  () => import('./pages/PaperlessInvoiceReviewPage/index.js'),
);
const DiaryPage = lazy(() => import('./pages/DiaryPage/DiaryPage'));
const HistoryPage = lazy(() => import('./pages/HistoryPage/HistoryPage'));
const DocumentsPage = lazy(() => import('./pages/DocumentsPage/DocumentsPage'));
const DiaryEntryDetailPage = lazy(
  () => import('./pages/DiaryEntryDetailPage/DiaryEntryDetailPage'),
);
const DiaryCapturePage = lazy(() => import('./pages/DiaryCapturePage/DiaryCapturePage'));
const PhotosPage = lazy(() => import('./pages/PhotosPage/PhotosPage'));
const AreasPage = lazy(() => import('./pages/AreasPage/AreasPage'));
const AreaDetailPage = lazy(() => import('./pages/AreaDetailPage/AreaDetailPage'));
const PhotoSpotViewerPage = lazy(() => import('./pages/PhotoSpotViewerPage/PhotoSpotViewerPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage/NotFoundPage'));
const NoAccessPage = lazy(() => import('./pages/NoAccessPage/NoAccessPage'));

/** Live conditional redirects (Paperless off) of the Paperless invoice review page. */
const PAPERLESS_REVIEW_RULES = liveConditionalRules('invoicePaperlessReview');

/** Live conditional redirects (Paperless off) of the Documents page. */
const DOCUMENTS_RULES = liveConditionalRules('documents');

/** Live conditional redirect (Paperless or AI off) of the Split with AI page: opens the invoice's Cost tab. */
const AUTO_ITEMIZE_RULES = liveConditionalRules('invoiceAutoItemize');

/**
 * The routed tree. `<Routes>` renders the display location (the page behind a dialog route);
 * the dialog host renders after it and sees the real location.
 */
function RoutedApp() {
  const location = useLocation();
  const display = useMemo(() => displayLocationFor(location), [location]);
  const real = useMemo(
    () => ({
      pathname: location.pathname,
      search: location.search,
      hash: location.hash,
      key: location.key,
    }),
    [location.pathname, location.search, location.hash, location.key],
  );
  return (
    <RealLocationContext value={real}>
      <RealLocationKeyContext value={location.key}>
        <TagCreateProvider>
          <ApiTokenCreateProvider>
            <CompanyCreateProvider>
              <InvoiceCreateProvider>
                <FinancingCreateProvider>
                  <PhotoDialogsProvider>
                    <CaptureUploadProvider>
                      <RouteTitleFallback />
                      <Routes location={display}>
                        {/* Auth routes (no AppShell wrapper) */}
                        <Route
                          path={routePattern('setup')}
                          element={
                            <Suspense fallback={<RouteFallback />}>
                              <SetupPage />
                            </Suspense>
                          }
                        />
                        <Route
                          path={routePattern('login')}
                          element={
                            <Suspense fallback={<RouteFallback />}>
                              <LoginPage />
                            </Suspense>
                          }
                        />
                        {/* Protected app routes (with AuthGuard and AppShell wrapper) */}
                        <Route element={<AuthGuard />}>
                          {/* OAuth consent (behind AuthGuard, no AppShell: nothing to wander off to mid-decision) */}
                          <Route
                            path={routePattern('oauthConsent')}
                            element={
                              <Suspense fallback={<RouteFallback />}>
                                <OAuthConsentPage />
                              </Suspense>
                            }
                          />
                          <Route element={<AppShell />}>
                            <Route path={routePattern('home')} element={<HomePage />} />
                            <Route path={routePattern('workItems')} element={<WorkItemsPage />} />
                            <Route path={routePattern('workItemNew')} element={<WorkItemsPage />} />
                            <Route
                              path={routePattern('workItem')}
                              element={<WorkItemDetailPage />}
                            />
                            <Route
                              path={routePattern('householdItems')}
                              element={<HouseholdItemsPage />}
                            />
                            <Route
                              path={routePattern('householdItemNew')}
                              element={<HouseholdItemsPage />}
                            />
                            <Route
                              path={routePattern('householdItem')}
                              element={<HouseholdItemDetailPage />}
                            />
                            <Route path={routePattern('milestones')} element={<MilestonesPage />} />
                            <Route
                              path={routePattern('milestoneNew')}
                              element={<MilestonesPage />}
                            />
                            <Route
                              path={routePattern('milestone')}
                              element={<MilestoneDetailPage />}
                            />
                            <Route
                              path={routePattern('budgetOverview')}
                              element={<BudgetOverviewPage />}
                            />
                            <Route path={routePattern('financing')} element={<FinancingPage />} />
                            <Route
                              path={routePattern('fundingSource')}
                              element={<FundingSourcePage />}
                            />
                            <Route path={routePattern('grant')} element={<GrantPage />} />
                            <Route path={routePattern('invoices')} element={<InvoicesPage />} />
                            <Route element={<RouteGate rules={PAPERLESS_REVIEW_RULES} />}>
                              <Route
                                path={routePattern('invoicePaperlessReview')}
                                element={
                                  <Suspense fallback={<RouteFallback />}>
                                    <PaperlessInvoiceReviewPage />
                                  </Suspense>
                                }
                              />
                            </Route>
                            <Route path={routePattern('invoice')} element={<InvoiceDetailPage />} />
                            <Route
                              path={routePattern('invoiceConvert')}
                              element={
                                <Suspense fallback={<RouteFallback />}>
                                  <InvoiceConvertPage />
                                </Suspense>
                              }
                            />
                            <Route element={<RouteGate rules={AUTO_ITEMIZE_RULES} />}>
                              <Route
                                path={routePattern('invoiceAutoItemize')}
                                element={
                                  <Suspense fallback={<RouteFallback />}>
                                    <AutoItemizePage />
                                  </Suspense>
                                }
                              />
                            </Route>
                            <Route
                              path={routePattern('bankReport')}
                              element={<ReportWizardPage />}
                            />
                            <Route
                              path={routePattern('scheduleGantt')}
                              element={<TimelinePage />}
                            />
                            <Route
                              path={routePattern('scheduleCalendar')}
                              element={<TimelinePage />}
                            />
                            <Route
                              path={routePattern('diary')}
                              element={
                                <Suspense fallback={<RouteFallback />}>
                                  <DiaryPage />
                                </Suspense>
                              }
                            />
                            <Route
                              path={routePattern('history')}
                              element={
                                <Suspense fallback={<RouteFallback />}>
                                  <HistoryPage />
                                </Suspense>
                              }
                            />
                            <Route element={<RouteGate rules={DOCUMENTS_RULES} />}>
                              <Route
                                path={routePattern('documents')}
                                element={
                                  <Suspense fallback={<RouteFallback />}>
                                    <DocumentsPage />
                                  </Suspense>
                                }
                              />
                            </Route>
                            <Route
                              path={routePattern('diaryEntryNew')}
                              element={
                                <Suspense fallback={<RouteFallback />}>
                                  <DiaryCapturePage key="diary-capture" />
                                </Suspense>
                              }
                            />
                            <Route
                              path={routePattern('diaryEntry')}
                              element={
                                <Suspense fallback={<RouteFallback />}>
                                  <DiaryEntryDetailPage />
                                </Suspense>
                              }
                            />
                            <Route
                              path={routePattern('diaryEntryEdit')}
                              element={
                                <Suspense fallback={<RouteFallback />}>
                                  <DiaryCapturePage key="diary-capture" />
                                </Suspense>
                              }
                            />
                            <Route
                              path={routePattern('areas')}
                              element={
                                <Suspense fallback={<RouteFallback />}>
                                  <AreasPage />
                                </Suspense>
                              }
                            />
                            <Route
                              path={routePattern('area')}
                              element={
                                <Suspense fallback={<RouteFallback />}>
                                  <AreaDetailPage />
                                </Suspense>
                              }
                            />
                            <Route
                              path={routePattern('photos')}
                              element={
                                <Suspense fallback={<RouteFallback />}>
                                  <PhotosPage />
                                </Suspense>
                              }
                            />
                            <Route
                              path={routePattern('photoSpot')}
                              element={
                                <Suspense fallback={<RouteFallback />}>
                                  <PhotoSpotViewerPage />
                                </Suspense>
                              }
                            />
                            <Route
                              path={routePattern('settingsProfile')}
                              element={<ProfilePage />}
                            />
                            <Route path={routePattern('settingsManage')} element={<ManagePage />} />
                            <Route path={routePattern('companies')} element={<VendorsPage />} />
                            <Route path={routePattern('companyNew')} element={<VendorsPage />} />
                            <Route path={routePattern('company')} element={<VendorDetailPage />} />
                            <Route
                              element={<RoleGuard allow={['admin']} fallback={<NoAccessPage />} />}
                            >
                              <Route
                                path={routePattern('settingsUsers')}
                                element={<UserManagementPage />}
                              />
                              <Route
                                path={routePattern('settingsBackups')}
                                element={<BackupsPage />}
                              />
                              <Route
                                path={routePattern('settingsIntegrations')}
                                element={<IntegrationsPage />}
                              />
                            </Route>
                            {/* Redirects generated from the shared route map (legacy URLs, section roots) */}
                            {LIVE_REDIRECT_ROUTES.map((r) => (
                              <Route
                                key={r.from}
                                path={r.from}
                                element={<RouteRedirect rule={r} />}
                              />
                            ))}
                            <Route path={routePattern('notFound')} element={<NotFoundPage />} />
                          </Route>
                        </Route>
                      </Routes>
                      <ObjectFormRoutes />
                    </CaptureUploadProvider>
                  </PhotoDialogsProvider>
                </FinancingCreateProvider>
              </InvoiceCreateProvider>
            </CompanyCreateProvider>
          </ApiTokenCreateProvider>
        </TagCreateProvider>
      </RealLocationKeyContext>
    </RealLocationContext>
  );
}

export function App() {
  return (
    <ChunkLoadErrorBoundary>
      <BrowserRouter>
        <ThemeProvider>
          <LocaleProvider>
            <ToastProvider>
              <AuthProvider>
                <HouseNameProvider>
                  <ThemeServerSync />
                  <LocaleServerSync />
                  <RoutedApp />
                </HouseNameProvider>
                {/* Toast notifications — rendered as a portal to document.body */}
                <ToastList />
              </AuthProvider>
            </ToastProvider>
          </LocaleProvider>
        </ThemeProvider>
      </BrowserRouter>
    </ChunkLoadErrorBoundary>
  );
}
