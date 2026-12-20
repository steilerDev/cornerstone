import Fastify, { LogController } from 'fastify';
import type { FastifyInstance } from 'fastify';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import fastifyCompress from '@fastify/compress';
import fastifyCookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import { sql } from 'drizzle-orm';
import type { ApiErrorResponse } from '@cornerstone/shared';
import { MULTIPART_FILE_SIZE_CAP_MB } from './constants.js';
import configPlugin from './plugins/config.js';
import mcpEnablementPlugin from './plugins/mcpEnablement.js';
import { attachToolRegistry } from './mcp/toolRegistry.js';
import dbPlugin from './plugins/db.js';
import errorHandlerPlugin from './plugins/errorHandler.js';
import authPlugin from './plugins/auth.js';
import helmetPlugin from './plugins/helmetPlugin.js';
import rateLimitPlugin from './plugins/rateLimitPlugin.js';
import configRoutes from './routes/config.js';
import authRoutes from './routes/auth.js';
import oidcRoutes from './routes/oidc.js';
import userRoutes from './routes/users.js';
import workItemRoutes from './routes/workItems.js';
import noteRoutes from './routes/notes.js';
import subtaskRoutes from './routes/subtasks.js';
import dependencyRoutes from './routes/dependencies.js';
import budgetCategoryRoutes from './routes/budgetCategories.js';
import budgetSourceRoutes from './routes/budgetSources.js';
import areaRoutes from './routes/areas.js';
import tradeRoutes from './routes/trades.js';
import orientationRoutes from './routes/orientations.js';
import vendorRoutes from './routes/vendors.js';
import invoiceRoutes from './routes/invoices.js';
import standaloneInvoiceRoutes from './routes/standaloneInvoices.js';
import invoiceBudgetLineRoutes from './routes/invoiceBudgetLines.js';
import invoiceAutoItemizeRoutes from './routes/invoiceAutoItemize.js';
import budgetLineAssignRoutes from './routes/budgetLineAssign.js';
import budgetLineBatchRoutes from './routes/budgetLineBatch.js';
import invoiceDepositRoutes from './routes/invoiceDeposits.js';
import subsidyProgramRoutes from './routes/subsidyPrograms.js';
import workItemVendorRoutes from './routes/workItemVendors.js';
import workItemSubsidyRoutes from './routes/workItemSubsidies.js';
import workItemSubsidyPaybackRoutes from './routes/workItemSubsidyPayback.js';
import workItemBudgetRoutes from './routes/workItemBudgets.js';
import budgetOverviewRoutes from './routes/budgetOverview.js';
import sourceReportRoutes from './routes/sourceReports.js';
import milestoneRoutes from './routes/milestones.js';
import workItemMilestoneRoutes from './routes/workItemMilestones.js';
import scheduleRoutes from './routes/schedule.js';
import timelineRoutes from './routes/timeline.js';
import paperlessRoutes from './routes/paperless.js';
import documentLinksRoutes from './routes/documentLinks.js';
import photoRoutes from './routes/photos.js';
import preferencesRoutes from './routes/preferences.js';
import settingsRoutes from './routes/settings.js';
import householdItemCategoryRoutes from './routes/householdItemCategories.js';
import householdItemRoutes from './routes/householdItems.js';
import diaryRoutes from './routes/diary.js';
import historyRoutes from './routes/history.js';
import householdItemBudgetRoutes from './routes/householdItemBudgets.js';
import householdItemSubsidyRoutes from './routes/householdItemSubsidies.js';
import householdItemSubsidyPaybackRoutes from './routes/householdItemSubsidyPayback.js';
import vendorContactRoutes from './routes/vendorContacts.js';
import davTokenRoutes from './routes/davTokens.js';
import apiTokenRoutes from './routes/apiTokens.js';
import oauthGrantRoutes from './routes/oauthGrants.js';
import oauthConsentRoutes from './routes/oauthConsent.js';
import oauthRoutes from './routes/oauth.js';
import mcpRoutes from './mcp/mcpEndpoint.js';
import { isMcpDispatchRequest } from './mcp/mcpLogging.js';
import davRoutes from './routes/dav.js';
import backupRoutes from './routes/backups.js';
import undoRoutes from './routes/undo.js';
import deleteImpactRoutes from './routes/deleteImpact.js';
import searchRoutes from './routes/search.js';
import attentionRoutes from './routes/attention.js';
import homeRoutes from './routes/home.js';
import { withDisplayName } from './plugins/pluginDisplayName.js';
import * as backupService from './services/backupService.js';
import { killAllBackupChecks } from './services/backupCheckRunner.js';
import * as photoService from './services/photoService.js';
import * as draftCleanupService from './services/draftCleanupService.js';
import { hashPassword, verifyPassword } from './services/userService.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export async function buildApp(): Promise<FastifyInstance> {
  const app: FastifyInstance = Fastify({
    logger: {
      level: process.env.LOG_LEVEL || 'info',
    },
    trustProxy: process.env.TRUST_PROXY === 'true',
    // Internal MCP tool-call requests carry the tool arguments in their URL: no request log lines
    // for them (ADR-041 §6, ADR-043 §10)
    logController: new LogController({
      disableRequestLogging: (req) => isMcpDispatchRequest(app, req.headers),
    }),
  });

  // MCP tool registry (ADR-043 §11): collects every /api route; frozen at onReady
  attachToolRegistry(app);

  // Add custom HTTP methods for WebDAV (CalDAV/CardDAV)
  app.addHttpMethod('PROPFIND', { hasBody: true });
  app.addHttpMethod('REPORT', { hasBody: true });
  app.addHttpMethod('PROPPATCH', { hasBody: true });

  // Configuration (must be first)
  await app.register(configPlugin);

  // MCP / OAuth activation (needs config; before auth, which reads it)
  await app.register(mcpEnablementPlugin);

  // Photos in the trash belong to Undo tokens, which do not survive a restart (#2221)
  await photoService.purgePhotoTrash(app.config.photoStoragePath).catch((err: unknown) => {
    app.log.error({ err }, 'Failed to empty the photo trash');
  });

  // Error handler (after config, before routes)
  await app.register(errorHandlerPlugin);

  // Compression (gzip/deflate/brotli)
  await app.register(fastifyCompress);

  // Cookie parsing (required for session management)
  await app.register(fastifyCookie);

  // Multipart form data parsing (for file uploads)
  await app.register(multipart, {
    limits: {
      fileSize: MULTIPART_FILE_SIZE_CAP_MB * 1024 * 1024, // hard cap; effective photo limit is min(config, cap)
    },
  });

  // XML content type parser for WebDAV (CalDAV/CardDAV PROPFIND/REPORT bodies)
  app.addContentTypeParser(
    ['application/xml', 'text/xml'],
    { parseAs: 'string' },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- addContentTypeParser callback signature
    async (_req: any, body: string) => body,
  );

  // Database connection & migrations
  await app.register(dbPlugin);

  // Security headers (CSP, HSTS, X-Frame-Options, etc.)
  await app.register(helmetPlugin);

  // Rate limiting (global defaults, per-route overrides on auth endpoints)
  await app.register(rateLimitPlugin);

  // Authentication & session management (after db and rate limiting, before routes)
  await app.register(authPlugin);

  // Config routes (public — no auth required)
  await app.register(withDisplayName(configRoutes), { prefix: '/api/config' });

  // Auth routes
  await app.register(withDisplayName(authRoutes), { prefix: '/api/auth' });

  // OIDC routes
  await app.register(withDisplayName(oidcRoutes), { prefix: '/api/auth/oidc' });

  // User profile routes
  await app.register(withDisplayName(userRoutes), { prefix: '/api/users' });

  // DAV token routes (nested under users)
  await app.register(withDisplayName(davTokenRoutes), { prefix: '/api/users/me/dav' });

  // Personal API token routes (nested under users)
  await app.register(withDisplayName(apiTokenRoutes), { prefix: '/api/users/me/api-tokens' });

  // OAuth: connected apps (grants), consent API, and the protocol endpoints (ADR-043)
  await app.register(withDisplayName(oauthGrantRoutes), { prefix: '/api/users/me/oauth-grants' });
  await app.register(withDisplayName(oauthConsentRoutes), {
    prefix: '/api/oauth/authorization-requests',
  });
  await app.register(withDisplayName(oauthRoutes));

  // MCP endpoint (ADR-043 §10): POST /mcp, outside /api
  await app.register(withDisplayName(mcpRoutes));

  // Work item routes
  await app.register(withDisplayName(workItemRoutes), { prefix: '/api/work-items' });

  // Note routes (nested under work items)
  await app.register(withDisplayName(noteRoutes), { prefix: '/api/work-items/:workItemId/notes' });

  // Subtask routes (nested under work items)
  await app.register(withDisplayName(subtaskRoutes), {
    prefix: '/api/work-items/:workItemId/subtasks',
  });

  // Dependency routes (nested under work items)
  await app.register(withDisplayName(dependencyRoutes), {
    prefix: '/api/work-items/:workItemId/dependencies',
  });

  // Budget category routes
  await app.register(withDisplayName(budgetCategoryRoutes), { prefix: '/api/budget-categories' });

  // Budget source routes
  await app.register(withDisplayName(budgetSourceRoutes), { prefix: '/api/budget-sources' });

  // Area routes (EPIC-18: Areas Management)
  await app.register(withDisplayName(areaRoutes), { prefix: '/api/areas' });

  // Trade routes (EPIC-18: Trades Management)
  await app.register(withDisplayName(tradeRoutes), { prefix: '/api/trades' });

  // Orientation routes (Story #1674: Mobile photo upload optimization)
  await app.register(withDisplayName(orientationRoutes), { prefix: '/api/orientations' });

  // Vendor/contractor routes
  await app.register(withDisplayName(vendorRoutes), { prefix: '/api/vendors' });

  // Vendor contact routes (nested under vendors)
  await app.register(withDisplayName(vendorContactRoutes), {
    prefix: '/api/vendors/:vendorId/contacts',
  });

  // Invoice routes (nested under vendors)
  await app.register(withDisplayName(invoiceRoutes), { prefix: '/api/vendors/:vendorId/invoices' });

  // Standalone invoice routes (cross-vendor)
  await app.register(withDisplayName(standaloneInvoiceRoutes), { prefix: '/api/invoices' });

  // Invoice budget line routes (nested under invoices)
  await app.register(withDisplayName(invoiceBudgetLineRoutes), {
    prefix: '/api/invoices/:invoiceId/budget-lines',
  });

  // Invoice auto-itemize routes (EPIC-16 Story #1547: LLM-powered line extraction)
  await app.register(withDisplayName(invoiceAutoItemizeRoutes), { prefix: '/api/invoices' });

  // Budget line assignment routes (cross-resource, for assigning orphan budget lines)
  await app.register(withDisplayName(budgetLineAssignRoutes), { prefix: '/api/budget-lines' });
  await app.register(withDisplayName(budgetLineBatchRoutes), { prefix: '/api/budget-lines' });

  // Invoice deposit routes (nested under invoices, both vendor-scoped and standalone)
  await app.register(withDisplayName(invoiceDepositRoutes), {
    prefix: '/api/vendors/:vendorId/invoices/:invoiceId/deposits',
  });
  await app.register(withDisplayName(invoiceDepositRoutes), {
    prefix: '/api/invoices/:invoiceId/deposits',
  });

  // Subsidy program routes
  await app.register(withDisplayName(subsidyProgramRoutes), { prefix: '/api/subsidy-programs' });

  // Work item vendor linking routes (nested under work items)
  await app.register(withDisplayName(workItemVendorRoutes), {
    prefix: '/api/work-items/:workItemId/vendors',
  });

  // Work item subsidy linking routes (nested under work items)
  await app.register(withDisplayName(workItemSubsidyRoutes), {
    prefix: '/api/work-items/:workItemId/subsidies',
  });

  // Work item subsidy payback (per-work-item expected payback calculation)
  await app.register(withDisplayName(workItemSubsidyPaybackRoutes), {
    prefix: '/api/work-items/:workItemId/subsidy-payback',
  });

  // Work item budget line routes (nested under work items)
  await app.register(withDisplayName(workItemBudgetRoutes), {
    prefix: '/api/work-items/:workItemId/budgets',
  });

  // Budget overview (aggregation dashboard endpoint)
  await app.register(withDisplayName(budgetOverviewRoutes), { prefix: '/api/budget' });

  // Source report routes (EPIC-20: Creditor Reporting)
  await app.register(withDisplayName(sourceReportRoutes), { prefix: '/api/source-reports' });

  // Milestone routes (EPIC-06: Timeline, Gantt Chart & Dependency Management)
  await app.register(withDisplayName(milestoneRoutes), { prefix: '/api/milestones' });

  // Work item milestone relationship routes (EPIC-06 UAT Fix 4: bidirectional milestone deps)
  await app.register(withDisplayName(workItemMilestoneRoutes), {
    prefix: '/api/work-items/:workItemId/milestones',
  });

  // Schedule routes (EPIC-06: Scheduling Engine — CPM, Auto-Schedule, Conflict Detection)
  await app.register(withDisplayName(scheduleRoutes), { prefix: '/api/schedule' });

  // Timeline routes (EPIC-06: Aggregated timeline data for Gantt chart)
  await app.register(withDisplayName(timelineRoutes), { prefix: '/api/timeline' });

  // Paperless-ngx proxy routes (EPIC-08: Document Integration)
  await app.register(withDisplayName(paperlessRoutes), { prefix: '/api/paperless' });

  // Document link routes (EPIC-08: Link Paperless-ngx documents to entities)
  await app.register(withDisplayName(documentLinksRoutes), { prefix: '/api/document-links' });

  // Photo attachment routes (shared infrastructure for EPIC-13 and EPIC-16)
  await app.register(withDisplayName(photoRoutes), { prefix: '/api/photos' });

  // User preferences routes (EPIC-09 Story #470: User Preferences Infrastructure)
  await app.register(withDisplayName(preferencesRoutes), { prefix: '/api/users/me/preferences' });

  // Application settings routes (Story #1877: Household metadata settings)
  await app.register(withDisplayName(settingsRoutes), { prefix: '/api/settings' });

  // Household item category routes (EPIC-09: Story #509 - Unified Tags & Categories Management)
  await app.register(withDisplayName(householdItemCategoryRoutes), {
    prefix: '/api/household-item-categories',
  });

  // Household item routes (EPIC-04: Household Items & Furniture Management)
  await app.register(withDisplayName(householdItemRoutes), { prefix: '/api/household-items' });

  // Household item budget line routes (EPIC-04: Household Items & Furniture Management)
  await app.register(withDisplayName(householdItemBudgetRoutes), {
    prefix: '/api/household-items/:householdItemId/budgets',
  });

  // Household item subsidy linking routes (EPIC-04: Household Items & Furniture Management)
  await app.register(withDisplayName(householdItemSubsidyRoutes), {
    prefix: '/api/household-items/:householdItemId/subsidies',
  });

  // Household item subsidy payback (per-household-item expected payback calculation)
  await app.register(withDisplayName(householdItemSubsidyPaybackRoutes), {
    prefix: '/api/household-items/:householdItemId/subsidy-payback',
  });

  // DAV routes (CalDAV/CardDAV WebDAV server — replaces legacy /feeds)
  await app.register(withDisplayName(davRoutes), { prefix: '/dav' });

  // Diary entry routes (EPIC-13: Construction Diary)
  await app.register(withDisplayName(diaryRoutes), { prefix: '/api/diary-entries' });
  await app.register(withDisplayName(historyRoutes), { prefix: '/api/history' });

  // Backup and restore routes (EPIC-19: Backup and Restore Feature)
  await app.register(withDisplayName(backupRoutes), { prefix: '/api/backups' });

  // Undo snapshots and delete-impact counts (EPIC-21 story 1.3)
  await app.register(withDisplayName(undoRoutes), { prefix: '/api/undo' });
  await app.register(withDisplayName(deleteImpactRoutes), { prefix: '/api/delete-impact' });
  await app.register(withDisplayName(searchRoutes), { prefix: '/api/search' });
  await app.register(withDisplayName(attentionRoutes), { prefix: '/api/attention' });
  await app.register(withDisplayName(homeRoutes), { prefix: '/api/home' });

  // Remove what an interrupted backup or upload left behind, then start the scheduler
  await backupService.sweepBackupDir(app.config.backupDir, app.log);

  // Initialize automatic backup scheduler (if configured)
  backupService.initScheduler(app.db, app.config, app.log);

  // Initialize draft cleanup scheduler (if configured)
  draftCleanupService.initScheduler(app.db, app.config, app.log);

  // Stop schedulers on shutdown
  app.addHook('onClose', () => {
    backupService.stopScheduler();
    killAllBackupChecks();
    draftCleanupService.stopScheduler();
  });

  // Well-known redirects for CalDAV/CardDAV discovery
  app.get('/.well-known/caldav', (request, reply) => {
    return reply.status(301).redirect('/dav/');
  });

  app.get('/.well-known/carddav', (request, reply) => {
    return reply.status(301).redirect('/dav/');
  });

  app.propfind('/.well-known/caldav', (request, reply) => {
    return reply.status(301).redirect('/dav/');
  });

  app.propfind('/.well-known/carddav', (request, reply) => {
    return reply.status(301).redirect('/dav/');
  });

  // Health check endpoint (liveness)
  app.get('/api/health', async () => {
    return { status: 'ok', timestamp: new Date().toISOString() };
  });

  let hashSelfCheck: Promise<void> | undefined;

  // Readiness probe — verifies critical runtime components
  app.get('/api/health/ready', async () => {
    // Verify database is accessible
    app.db.run(sql`SELECT 1`);

    // Password hashing round-trip: run once (lazily) and cache only a success, because a
    // scrypt hash is expensive (~128 MiB) and the probe runs every 30 s. A failure clears
    // the cache so the next probe retries instead of failing until restart.
    hashSelfCheck ??= (async () => {
      const hash = await hashPassword('healthcheck');
      if (!(await verifyPassword(hash, 'healthcheck'))) {
        throw new Error('Password hash verification failed');
      }
    })();
    try {
      await hashSelfCheck;
    } catch (err) {
      hashSelfCheck = undefined;
      throw err;
    }

    return { status: 'ready', timestamp: new Date().toISOString() };
  });

  // Serve the client build in production
  const clientDistPath = join(__dirname, '../../client/dist');
  if (existsSync(join(clientDistPath, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: clientDistPath,
      prefix: '/',
      maxAge: 31536000 * 1000, // 1 year in milliseconds (for hashed assets)
      immutable: true,
    });

    // @fastify/static applies its immutable Cache-Control via reply.headers() AFTER
    // its setHeaders callback runs, so neither setHeaders nor a pre-sendFile
    // reply.header() survives. An onSend hook is the final header write and reliably
    // wins. Scope by content-type: the SPA shell (text/html) must always revalidate so
    // clients pick up new content-hashed bundles after a deploy; hashed JS/CSS assets
    // are not text/html and therefore keep their long-lived immutable cache header.
    app.addHook('onSend', async (_request, reply, payload) => {
      const contentType = reply.getHeader('content-type');
      if (typeof contentType === 'string' && contentType.includes('text/html')) {
        void reply.header('Cache-Control', 'no-cache');
      }
      return payload;
    });

    // SPA fallback: serve index.html for any non-API route
    app.setNotFoundHandler((request, reply) => {
      // API and legacy feed routes: return JSON 404 (unchanged behavior)
      // /mcp/... is no SPA route either: only POST /mcp exists (ADR-043 §10)
      if (
        request.url.startsWith('/api/') ||
        request.url.startsWith('/feeds/') ||
        request.url.startsWith('/mcp/')
      ) {
        const response: ApiErrorResponse = {
          error: {
            code: 'ROUTE_NOT_FOUND',
            message: `Route ${request.method} ${request.url} not found`,
          },
        };
        return reply.status(404).send(response);
      }

      // Detect "asset-like" requests: the URL path has a file extension AND the
      // client is not a browser performing a navigation (navigation requests always
      // include `text/html` in Accept). This catches stale content-hashed
      // bundle/CSS requests from an outdated SPA shell after a deploy, and returns
      // a proper 404 instead of silently serving index.html as HTML (which would
      // cause ChunkLoadError in the browser).
      //
      // Intentional edge-case: SPA routes like /work-items/1.5 have an
      // extension-looking segment but browsers send Accept: text/html for them,
      // so they correctly fall through to the shell below.
      const pathname = request.url.split('?')[0] ?? '/';
      const isAssetLike = /\/[^/]*\.[^/]+$/.test(pathname);
      const acceptsHtml = (request.headers.accept ?? '').includes('text/html');
      if (isAssetLike && !acceptsHtml) {
        const response: ApiErrorResponse = {
          error: {
            code: 'NOT_FOUND',
            message: 'Static asset not found',
          },
        };
        return reply.status(404).send(response);
      }

      // SPA shell fallback: return reply.sendFile('index.html'). The onSend hook
      // above ensures HTML responses receive Cache-Control: no-cache.
      return reply.sendFile('index.html');
    });
  } else {
    // Development: no static files, just API
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/') || request.url.startsWith('/mcp/')) {
        const response: ApiErrorResponse = {
          error: {
            code: 'ROUTE_NOT_FOUND',
            message: `Route ${request.method} ${request.url} not found`,
          },
        };
        return reply.status(404).send(response);
      }
      const response: ApiErrorResponse = {
        error: {
          code: 'NOT_FOUND',
          message: 'Client assets not found. Run "npm run build -w client" first.',
        },
      };
      return reply.status(404).send(response);
    });
  }

  return app;
}
