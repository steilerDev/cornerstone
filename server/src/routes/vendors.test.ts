import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../app.js';
import * as userService from '../services/userService.js';
import * as sessionService from '../services/sessionService.js';
import type { FastifyInstance } from 'fastify';
import type { Vendor, VendorDetail, ApiErrorResponse } from '@cornerstone/shared';
import {
  vendors,
  invoices,
  invoiceDeposits,
  workItems,
  workItemBudgets,
  trades,
  vendorContacts,
  diaryEntries,
} from '../db/schema.js';

describe('Vendor Routes', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    originalEnv = { ...process.env };

    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-vendor-routes-test-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';

    app = await buildApp();
    // Migration 0028 seeds 15 default trades — delete them so tests start with an empty trades table.
    // Tests that need trades create them explicitly via createTestTrade().
    app.db.delete(trades).run();
  });

  afterEach(async () => {
    if (app) {
      await app.close();
    }

    process.env = originalEnv;

    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  /**
   * Helper: Create a user and return a session cookie.
   */
  async function createUserWithSession(
    email: string,
    displayName: string,
    password: string,
    role: 'admin' | 'member' = 'member',
  ): Promise<{ userId: string; cookie: string }> {
    const user = await userService.createLocalUser(app.db, email, displayName, password, role);
    const sessionToken = sessionService.createSession(app.db, user.id, 3600);
    return {
      userId: user.id,
      cookie: `cornerstone_session=${sessionToken}`,
    };
  }

  /**
   * Helper: Insert a vendor directly into the database.
   */
  let vendorTimestampOffset = 0;

  function createTestVendor(
    name: string,
    options: {
      tradeId?: string | null;
      phone?: string | null;
      email?: string | null;
      address?: string | null;
      notes?: string | null;
      createdBy?: string | null;
    } = {},
  ) {
    const id = `vendor-${Date.now()}-${Math.random().toString(36).substring(7)}`;
    const timestamp = new Date(Date.now() + vendorTimestampOffset).toISOString();
    vendorTimestampOffset += 1;

    app.db
      .insert(vendors)
      .values({
        id,
        name,
        tradeId: options.tradeId ?? null,
        phone: options.phone ?? null,
        email: options.email ?? null,
        address: options.address ?? null,
        notes: options.notes ?? null,
        createdBy: options.createdBy ?? null,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .run();

    return { id, name, ...options, createdAt: timestamp, updatedAt: timestamp };
  }

  /**
   * Helper: Insert an invoice for a vendor.
   */
  function createTestInvoice(
    vendorId: string,
    status: 'pending' | 'paid' | 'claimed' = 'pending',
    amount = 1000,
  ) {
    const id = `invoice-${Date.now()}-${Math.random().toString(36).substring(7)}`;
    const now = new Date().toISOString();
    app.db
      .insert(invoices)
      .values({
        id,
        vendorId,
        amount,
        date: '2026-01-01',
        status,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    return id;
  }

  /**
   * Helper: Create a minimal work item and link it to a vendor via a budget line.
   */
  function createWorkItemVendorLink(vendorId: string) {
    const workItemId = `wi-${Date.now()}-${Math.random().toString(36).substring(7)}`;
    const budgetId = `bud-${Date.now()}-${Math.random().toString(36).substring(7)}`;
    const now = new Date().toISOString();
    app.db
      .insert(workItems)
      .values({
        id: workItemId,
        title: 'Test Work Item',
        status: 'not_started',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    app.db
      .insert(workItemBudgets)
      .values({
        id: budgetId,
        workItemId,
        vendorId,
        plannedAmount: 0,
        confidence: 'own_estimate',
        createdAt: now,
        updatedAt: now,
      })
      .run();
    return workItemId;
  }

  /**
   * Helper: Insert a trade directly into the database.
   */
  let tradeTimestampOffset = 0;

  function createTestTrade(
    name: string,
    options: {
      description?: string | null;
      color?: string | null;
      sortOrder?: number;
    } = {},
  ) {
    const id = `trade-${Date.now()}-${Math.random().toString(36).substring(7)}`;
    const timestamp = new Date(Date.now() + tradeTimestampOffset).toISOString();
    tradeTimestampOffset += 1;

    app.db
      .insert(trades)
      .values({
        id,
        name,
        description: options.description ?? null,
        color: options.color ?? null,
        sortOrder: options.sortOrder ?? 0,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .run();

    return { id, name, ...options, createdAt: timestamp, updatedAt: timestamp };
  }

  // ─── GET /api/vendors ──────────────────────────────────────────────────────

  describe('GET /api/vendors', () => {
    it('returns 200 with empty list when no vendors exist', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');

      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendors: Vendor[]; pagination: object }>();
      expect(body.vendors).toHaveLength(0);
      expect(body.pagination).toBeDefined();
    });

    it('returns scopeTotal for the tradeId filter, ignoring the search', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const trade = createTestTrade('Plumbing');
      createTestVendor('Acme Plumbing', { tradeId: trade.id });
      createTestVendor('Best Pipes', { tradeId: trade.id });
      createTestVendor('Cool Wires');

      const response = await app.inject({
        method: 'GET',
        url: `/api/vendors?tradeId=${trade.id}&q=Acme`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendors: Vendor[]; scopeTotal: number }>();
      expect(body.vendors).toHaveLength(1);
      expect(body.scopeTotal).toBe(2);
    });

    it('returns 200 with vendor list', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      createTestVendor('Acme Plumbing');
      createTestVendor('Best Electric');

      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendors: Vendor[]; pagination: object }>();
      expect(body.vendors).toHaveLength(2);
    });

    it('returns all vendor fields in list (trade is null when no tradeId set)', async () => {
      const { cookie, userId } = await createUserWithSession('user@test.com', 'User', 'password');
      createTestVendor('Full Vendor', {
        phone: '555-1234',
        email: 'full@vendor.com',
        address: '123 Main St',
        notes: 'Test notes',
        createdBy: userId,
      });

      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendors: Vendor[] }>();
      const vendor = body.vendors[0]!;
      expect(vendor.name).toBe('Full Vendor');
      expect(vendor.trade).toBeNull();
      expect(vendor.phone).toBe('555-1234');
      expect(vendor.email).toBe('full@vendor.com');
      expect(vendor.address).toBe('123 Main St');
      expect(vendor.notes).toBe('Test notes');
      expect(vendor.createdBy).not.toBeNull();
    });

    it('returns trade object in vendor when tradeId is set', async () => {
      const { cookie } = await createUserWithSession('user@trade-list.com', 'User', 'password');
      const trade = createTestTrade('Plumbing', { color: '#3B82F6' });
      createTestVendor('Trade Vendor', { tradeId: trade.id });

      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendors: Vendor[] }>();
      const vendor = body.vendors.find((v) => v.name === 'Trade Vendor');
      expect(vendor).toBeDefined();
      expect(vendor!.trade).not.toBeNull();
      expect(vendor!.trade!.id).toBe(trade.id);
      expect(vendor!.trade!.name).toBe('Plumbing');
      expect(vendor!.trade!.color).toBe('#3B82F6');
    });

    it('returns correct pagination metadata', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      for (let i = 1; i <= 5; i++) {
        createTestVendor(`Vendor ${i.toString().padStart(2, '0')}`);
      }

      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors?page=1&pageSize=2',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{
        vendors: Vendor[];
        pagination: { page: number; pageSize: number; totalItems: number; totalPages: number };
      }>();
      expect(body.vendors).toHaveLength(2);
      expect(body.pagination.page).toBe(1);
      expect(body.pagination.pageSize).toBe(2);
      expect(body.pagination.totalItems).toBe(5);
      expect(body.pagination.totalPages).toBe(3);
    });

    it('filters by search query', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      createTestVendor('Smith Plumbing');
      createTestVendor('Jones Electric');
      createTestVendor('Smith Roofing');

      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors?q=smith',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendors: Vendor[] }>();
      expect(body.vendors).toHaveLength(2);
      expect(body.vendors.every((v) => v.name.toLowerCase().includes('smith'))).toBe(true);
    });

    it('returns firstContactPhone on list rows only (#2197)', async () => {
      const { cookie } = await createUserWithSession('user@phone.com', 'User', 'password');
      const withContact = createTestVendor('Sample Drywall Ltd');
      createTestVendor('Test Roofing Co');
      const ts = new Date().toISOString();
      app.db
        .insert(vendorContacts)
        .values({
          id: 'contact-route-1',
          vendorId: withContact.id,
          name: 'Alex Example',
          phone: '555-0101',
          createdAt: ts,
          updatedAt: ts,
        })
        .run();

      const list = await app.inject({ method: 'GET', url: '/api/vendors', headers: { cookie } });
      expect(list.statusCode).toBe(200);
      const rows = list.json<{ vendors: Array<Vendor & { firstContactPhone: string | null }> }>()
        .vendors;
      expect(rows.find((v) => v.name === 'Sample Drywall Ltd')!.firstContactPhone).toBe('555-0101');
      expect(rows.find((v) => v.name === 'Test Roofing Co')!.firstContactPhone).toBeNull();

      const detail = await app.inject({
        method: 'GET',
        url: `/api/vendors/${withContact.id}`,
        headers: { cookie },
      });
      expect(detail.json<{ vendor: Record<string, unknown> }>().vendor).not.toHaveProperty(
        'firstContactPhone',
      );
    });

    it('filters by tradeId query parameter', async () => {
      const { cookie } = await createUserWithSession('user@trade-filter.com', 'User', 'password');
      const plumbing = createTestTrade('Plumbing');
      const electrical = createTestTrade('Electrical');
      createTestVendor('Plumber A', { tradeId: plumbing.id });
      createTestVendor('Plumber B', { tradeId: plumbing.id });
      createTestVendor('Electrician', { tradeId: electrical.id });

      const response = await app.inject({
        method: 'GET',
        url: `/api/vendors?tradeId=${plumbing.id}`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendors: Vendor[] }>();
      expect(body.vendors).toHaveLength(2);
      expect(body.vendors.every((v) => v.trade?.id === plumbing.id)).toBe(true);
    });

    it('sorts by name ascending', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      createTestVendor('Zeta Corp');
      createTestVendor('Alpha Services');

      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors?sortBy=name&sortOrder=asc',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendors: Vendor[] }>();
      expect(body.vendors[0]!.name).toBe('Alpha Services');
      expect(body.vendors[1]!.name).toBe('Zeta Corp');
    });

    it('sorts by name descending', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      createTestVendor('Zeta Corp');
      createTestVendor('Alpha Services');

      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors?sortBy=name&sortOrder=desc',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendors: Vendor[] }>();
      expect(body.vendors[0]!.name).toBe('Zeta Corp');
    });

    it('sorts by trade name ascending (sortBy=trade)', async () => {
      const { cookie } = await createUserWithSession('user@trade-sort.com', 'User', 'password');
      const roofing = createTestTrade('Roofing');
      const electrical = createTestTrade('Electrical');
      createTestVendor('Vendor A', { tradeId: roofing.id });
      createTestVendor('Vendor B', { tradeId: electrical.id });

      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors?sortBy=trade&sortOrder=asc',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendors: Vendor[] }>();
      // Electrical comes before Roofing alphabetically
      expect(body.vendors[0]!.trade?.id).toBe(electrical.id);
      expect(body.vendors[1]!.trade?.id).toBe(roofing.id);
    });

    it('returns 401 without authentication', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors',
      });

      expect(response.statusCode).toBe(401);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('UNAUTHORIZED');
    });

    it('allows member user to list vendors', async () => {
      const { cookie } = await createUserWithSession(
        'member@test.com',
        'Member',
        'password',
        'member',
      );

      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
    });

    it('rejects invalid sortBy enum value with 400', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');

      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors?sortBy=invalid',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(400);
    });

    describe('companies list query (#2213)', () => {
      const ids = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`).join(',');

      let listerCookie: string | undefined;
      beforeEach(() => {
        listerCookie = undefined;
      });
      async function list(query: string) {
        listerCookie ??= (await createUserWithSession('lister@test.com', 'User', 'password'))
          .cookie;
        const cookie = listerCookie;
        return app.inject({ method: 'GET', url: `/api/vendors?${query}`, headers: { cookie } });
      }

      it('accepts sortBy=last_on_site in both directions, nulls last, with contactCount and lastOnSite', async () => {
        const seen = createTestVendor('Seen Co');
        createTestVendor('Never Co');
        const now = new Date().toISOString();
        app.db
          .insert(diaryEntries)
          .values({
            id: 'diary-1',
            entryType: 'daily_log',
            entryDate: '2026-03-04',
            body: 'On site',
            metadata: JSON.stringify({ vendorId: seen.id }),
            status: 'saved',
            isAutomatic: false,
            createdAt: now,
            updatedAt: now,
          })
          .run();
        app.db
          .insert(vendorContacts)
          .values({ id: 'vc-1', vendorId: seen.id, name: 'Sam', createdAt: now, updatedAt: now })
          .run();

        for (const order of ['asc', 'desc']) {
          const res = await list(`sortBy=last_on_site&sortOrder=${order}`);
          expect(res.statusCode).toBe(200);
          const rows = res.json<{
            vendors: Array<{ name: string; lastOnSite: string | null; contactCount: number }>;
          }>().vendors;
          expect(rows.map((v) => v.name)).toEqual(['Seen Co', 'Never Co']);
          expect(rows[0]).toMatchObject({ lastOnSite: '2026-03-04', contactCount: 1 });
          expect(rows[1]).toMatchObject({ lastOnSite: null, contactCount: 0 });
        }
      });

      it('matches a folded umlaut query through the route', async () => {
        createTestVendor('Müller Bau');
        createTestVendor('Other Co');

        const res = await list('q=mueller');
        expect(res.json<{ vendors: Vendor[] }>().vendors.map((v) => v.name)).toEqual([
          'Müller Bau',
        ]);
      });

      it('widens a q match with tradeIds and ignores tradeIds without q', async () => {
        const tile = createTestTrade('Fliesen');
        createTestVendor('Alpha Co', { tradeId: tile.id });
        createTestVendor('Beta Co');

        const widened = await list(`q=tile&tradeIds=${tile.id},unknown`);
        expect(widened.json<{ vendors: Vendor[] }>().vendors.map((v) => v.name)).toEqual([
          'Alpha Co',
        ]);
        const noQ = await list(`tradeIds=${tile.id}`);
        expect(noQ.json<{ vendors: Vendor[] }>().vendors).toHaveLength(2);
      });

      it('accepts exactly 50 ids', async () => {
        expect((await list(`q=a&tradeIds=${ids(50)}`)).statusCode).toBe(200);
      });

      it('rejects more than 50 ids with VALIDATION_ERROR and details.tradeIds', async () => {
        const res = await list(`q=a&tradeIds=${ids(51)}`);
        expect(res.statusCode).toBe(400);
        const body = res.json<ApiErrorResponse>();
        expect(body.error.code).toBe('VALIDATION_ERROR');
        expect(body.error.details).toHaveProperty('tradeIds');
      });

      it('accepts a q of exactly 500 characters', async () => {
        expect((await list(`q=${'a'.repeat(500)}`)).statusCode).toBe(200);
      });

      it('rejects a q of 501 characters with VALIDATION_ERROR', async () => {
        const res = await list(`q=${'a'.repeat(501)}`);
        expect(res.statusCode).toBe(400);
        expect(res.json<ApiErrorResponse>().error.code).toBe('VALIDATION_ERROR');
      });

      it('rejects an id longer than 64 characters', async () => {
        const res = await list(`q=a&tradeIds=${'x'.repeat(65)}`);
        expect(res.statusCode).toBe(400);
        expect(res.json<ApiErrorResponse>().error.details).toHaveProperty('tradeIds');
      });

      it('de-duplicates before counting', async () => {
        expect((await list(`q=a&tradeIds=${ids(50)},${ids(10)}`)).statusCode).toBe(200);
      });
    });
  });

  // ─── POST /api/vendors ─────────────────────────────────────────────────────

  describe('POST /api/vendors', () => {
    it('creates a vendor with name only (201)', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');

      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: 'New Vendor' },
      });

      expect(response.statusCode).toBe(201);
      const body = response.json<{ vendor: Vendor }>();
      expect(body.vendor).toBeDefined();
      expect(body.vendor.id).toBeDefined();
      expect(body.vendor.name).toBe('New Vendor');
      expect(body.vendor.trade).toBeNull();
      expect(body.vendor.phone).toBeNull();
      expect(body.vendor.createdAt).toBeDefined();
    });

    it('creates a vendor with all fields (201)', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');

      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: {
          name: 'Full Vendor',
          phone: '+1 555-0001',
          email: 'full@vendor.com',
          address: '100 Oak Ave',
          notes: 'Excellent service',
        },
      });

      expect(response.statusCode).toBe(201);
      const body = response.json<{ vendor: Vendor }>();
      expect(body.vendor.name).toBe('Full Vendor');
      expect(body.vendor.trade).toBeNull(); // No tradeId provided
      expect(body.vendor.phone).toBe('+1 555-0001');
      expect(body.vendor.email).toBe('full@vendor.com');
      expect(body.vendor.address).toBe('100 Oak Ave');
      expect(body.vendor.notes).toBe('Excellent service');
    });

    it('creates vendor with tradeId and response includes trade object (201)', async () => {
      const { cookie } = await createUserWithSession('user@post-trade.com', 'User', 'password');
      const trade = createTestTrade('Carpentry', { color: '#123456' });

      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: 'Carpenter Co', tradeId: trade.id },
      });

      expect(response.statusCode).toBe(201);
      const body = response.json<{ vendor: Vendor }>();
      expect(body.vendor.trade).not.toBeNull();
      expect(body.vendor.trade!.id).toBe(trade.id);
      expect(body.vendor.trade!.name).toBe('Carpentry');
      expect(body.vendor.trade!.color).toBe('#123456');
    });

    it('creates vendor with tradeId: null and response has trade: null (201)', async () => {
      const { cookie } = await createUserWithSession(
        'user@post-null-trade.com',
        'User',
        'password',
      );

      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: 'No Trade Vendor', tradeId: null },
      });

      expect(response.statusCode).toBe(201);
      const body = response.json<{ vendor: Vendor }>();
      expect(body.vendor.trade).toBeNull();
    });

    it('returns 400 VALIDATION_ERROR when tradeId does not exist', async () => {
      const { cookie } = await createUserWithSession('user@post-bad-trade.com', 'User', 'password');

      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: 'Bad Trade Vendor', tradeId: 'non-existent-trade' },
      });

      expect(response.statusCode).toBe(400);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('sets createdBy to the authenticated user', async () => {
      const { cookie, userId } = await createUserWithSession(
        'user@test.com',
        'Test User',
        'password',
      );

      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: 'Owned Vendor' },
      });

      expect(response.statusCode).toBe(201);
      const body = response.json<{ vendor: Vendor }>();
      expect(body.vendor.createdBy).not.toBeNull();
      expect(body.vendor.createdBy?.id).toBe(userId);
    });

    it('trims name on creation', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');

      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: '  Trimmed Vendor  ' },
      });

      expect(response.statusCode).toBe(201);
      const body = response.json<{ vendor: Vendor }>();
      expect(body.vendor.name).toBe('Trimmed Vendor');
    });

    it('returns 400 VALIDATION_ERROR for missing name', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');

      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { tradeId: 'trade-plumbing' },
      });

      expect(response.statusCode).toBe(400);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 VALIDATION_ERROR for empty name string', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');

      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: '' },
      });

      expect(response.statusCode).toBe(400);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('strips unknown properties (additionalProperties: false)', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');

      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: 'Strip Test Vendor', unknownField: 'should be stripped' },
      });

      // Fastify strips extra properties and creates successfully
      expect(response.statusCode).toBe(201);
      const body = response.json<{ vendor: Vendor }>();
      expect(body.vendor.name).toBe('Strip Test Vendor');
    });

    it('returns 401 without authentication', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        payload: { name: 'No Auth Vendor' },
      });

      expect(response.statusCode).toBe(401);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('UNAUTHORIZED');
    });

    it('allows member user to create a vendor', async () => {
      const { cookie } = await createUserWithSession(
        'member@test.com',
        'Member',
        'password',
        'member',
      );

      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: 'Member Created Vendor' },
      });

      expect(response.statusCode).toBe(201);
    });

    it('allows duplicate vendor names (no uniqueness constraint)', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');

      const r1 = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: 'Duplicate Name' },
      });
      const r2 = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: 'Duplicate Name' },
      });

      expect(r1.statusCode).toBe(201);
      expect(r2.statusCode).toBe(201);
      const b1 = r1.json<{ vendor: Vendor }>();
      const b2 = r2.json<{ vendor: Vendor }>();
      expect(b1.vendor.id).not.toBe(b2.vendor.id);
    });

    it('returns 400 VALIDATION_ERROR for invalid email format on create', async () => {
      // Given: Authenticated user
      const { cookie } = await createUserWithSession('user@email-test.com', 'User', 'password');

      // When: Creating vendor with invalid email
      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: 'Email Test Vendor', email: 'not-an-email' },
      });

      // Then: 400 VALIDATION_ERROR
      expect(response.statusCode).toBe(400);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('accepts null email on create (null is valid)', async () => {
      // Given: Authenticated user
      const { cookie } = await createUserWithSession('user@null-email.com', 'User', 'password');

      // When: Creating vendor with null email
      const response = await app.inject({
        method: 'POST',
        url: '/api/vendors',
        headers: { cookie },
        payload: { name: 'Null Email Vendor', email: null },
      });

      // Then: 201 Created
      expect(response.statusCode).toBe(201);
      const body = response.json<{ vendor: Vendor }>();
      expect(body.vendor.email).toBeNull();
    });
  });

  // ─── GET /api/vendors/:id ──────────────────────────────────────────────────

  describe('GET /api/vendors/:id', () => {
    it('returns 200 with vendor detail (trade null when no tradeId)', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const vendor = createTestVendor('Detail Vendor');

      const response = await app.inject({
        method: 'GET',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendor: VendorDetail }>();
      expect(body.vendor).toBeDefined();
      expect(body.vendor.id).toBe(vendor.id);
      expect(body.vendor.name).toBe('Detail Vendor');
      expect(body.vendor.trade).toBeNull();
    });

    it('returns trade object in detail response when tradeId is set', async () => {
      const { cookie } = await createUserWithSession('user@get-trade.com', 'User', 'password');
      const trade = createTestTrade('HVAC', { color: '#AABBCC' });
      const vendor = createTestVendor('HVAC Vendor', { tradeId: trade.id });

      const response = await app.inject({
        method: 'GET',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendor: VendorDetail }>();
      expect(body.vendor.trade).not.toBeNull();
      expect(body.vendor.trade!.id).toBe(trade.id);
      expect(body.vendor.trade!.name).toBe('HVAC');
      expect(body.vendor.trade!.color).toBe('#AABBCC');
    });

    it('returns Still to pay: paid and claimed never count, paid progress payments are subtracted', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const vendor = createTestVendor('Stats Vendor');
      createTestInvoice(vendor.id, 'claimed', 300); // old SUM(pending+claimed) would add 300
      createTestInvoice(vendor.id, 'paid', 1000);
      const pendingId = createTestInvoice(vendor.id, 'pending', 1000);
      const now = new Date().toISOString();
      app.db
        .insert(invoiceDeposits)
        .values({
          id: `dep-${Math.random().toString(36).substring(7)}`,
          invoiceId: pendingId,
          amount: 400,
          dueDate: '2026-01-15',
          status: 'paid',
          entryType: 'deposit',
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const response = await app.inject({
        method: 'GET',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendor: VendorDetail }>();
      expect(body.vendor.invoiceCount).toBe(3);
      expect(body.vendor.stillToPay).toBe(600);
    });

    it('returns invoiceCount 0 and stillToPay 0 when no invoices', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const vendor = createTestVendor('Clean Vendor');

      const response = await app.inject({
        method: 'GET',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendor: VendorDetail }>();
      expect(body.vendor.invoiceCount).toBe(0);
      expect(body.vendor.stillToPay).toBe(0);
    });

    it('returns 404 NOT_FOUND for non-existent vendor', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');

      const response = await app.inject({
        method: 'GET',
        url: '/api/vendors/non-existent-id',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(404);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('NOT_FOUND');
    });

    it('returns 401 without authentication', async () => {
      const vendor = createTestVendor('Auth Vendor');

      const response = await app.inject({
        method: 'GET',
        url: `/api/vendors/${vendor.id}`,
      });

      expect(response.statusCode).toBe(401);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('UNAUTHORIZED');
    });

    it('allows member user to get vendor detail', async () => {
      const { cookie } = await createUserWithSession(
        'member@test.com',
        'Member',
        'password',
        'member',
      );
      const vendor = createTestVendor('Member View Vendor');

      const response = await app.inject({
        method: 'GET',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
    });
  });

  // ─── #2244: relations, money fields, still_to_pay sort ───────────────────

  describe('GET /api/vendors/:id/relations (#2244)', () => {
    it('returns 401 without a session', async () => {
      const vendor = createTestVendor('Rel Auth');

      const res = await app.inject({ method: 'GET', url: `/api/vendors/${vendor.id}/relations` });

      expect(res.statusCode).toBe(401);
      expect(res.json<ApiErrorResponse>().error.code).toBe('UNAUTHORIZED');
    });

    it('returns 404 NOT_FOUND for an unknown company', async () => {
      const { cookie } = await createUserWithSession('rel@test.com', 'Rel', 'password');

      const res = await app.inject({
        method: 'GET',
        url: '/api/vendors/no-such-vendor/relations',
        headers: { cookie },
      });

      expect(res.statusCode).toBe(404);
      expect(res.json<ApiErrorResponse>().error.code).toBe('NOT_FOUND');
    });

    it('returns 200 with the three sections for a member', async () => {
      const { cookie } = await createUserWithSession('rel2@test.com', 'Rel', 'password', 'member');
      const vendor = createTestVendor('Rel Co');
      const now = new Date().toISOString();
      app.db
        .insert(workItems)
        .values({
          id: 'rel-wi',
          title: 'Screed',
          status: 'in_progress',
          assignedVendorId: vendor.id,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      app.db
        .insert(workItemBudgets)
        .values({
          id: 'rel-line',
          workItemId: null,
          vendorId: vendor.id,
          plannedAmount: 42,
          confidence: 'own_estimate',
          createdAt: now,
          updatedAt: now,
        })
        .run();

      const res = await app.inject({
        method: 'GET',
        url: `/api/vendors/${vendor.id}/relations`,
        headers: { cookie },
      });

      expect(res.statusCode).toBe(200);
      const body = res.json<{
        workItems: Array<{ id: string; title: string }>;
        householdItems: unknown[];
        budgetLines: Array<{ id: string; parent: unknown }>;
      }>();
      expect(body.workItems.map((w) => w.title)).toEqual(['Screed']);
      expect(body.householdItems).toEqual([]);
      expect(body.budgetLines).toEqual([
        { id: 'rel-line', description: null, plannedAmount: 42, parent: null },
      ]);
    });
  });

  describe('GET /api/vendors money fields and still_to_pay sort (#2244)', () => {
    it('carries stillToPay, paid and offers on each list row, equal to the detail', async () => {
      const { cookie } = await createUserWithSession('money@test.com', 'Money', 'password');
      const a = createTestVendor('Money A');
      const b = createTestVendor('Money B');
      createTestInvoice(a.id, 'pending', 300);
      createTestInvoice(b.id, 'paid', 80);

      const list = await app.inject({ method: 'GET', url: '/api/vendors', headers: { cookie } });
      const rows = list.json<{ vendors: Array<VendorDetail> }>().vendors;

      expect(rows.find((v) => v.id === a.id)).toMatchObject({ stillToPay: 300, paid: 0 });
      expect(rows.find((v) => v.id === b.id)).toMatchObject({ stillToPay: 0, paid: 80 });
      for (const row of rows) {
        const detail = await app.inject({
          method: 'GET',
          url: `/api/vendors/${row.id}`,
          headers: { cookie },
        });
        const d = detail.json<{ vendor: VendorDetail }>().vendor;
        expect([row.stillToPay, row.paid, row.offers]).toEqual([d.stillToPay, d.paid, d.offers]);
      }
    });

    it.each([
      ['asc', ['Sort Zero', 'Sort Mid', 'Sort Big']],
      ['desc', ['Sort Big', 'Sort Mid', 'Sort Zero']],
    ] as const)('accepts sortBy=still_to_pay (%s)', async (order, expected) => {
      const { cookie } = await createUserWithSession('sort@test.com', 'Sort', 'password');
      createTestInvoice(createTestVendor('Sort Big').id, 'pending', 900);
      createTestInvoice(createTestVendor('Sort Mid').id, 'pending', 90);
      createTestVendor('Sort Zero');

      const res = await app.inject({
        method: 'GET',
        url: `/api/vendors?sortBy=still_to_pay&sortOrder=${order}`,
        headers: { cookie },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json<{ vendors: Vendor[] }>().vendors.map((v) => v.name)).toEqual([...expected]);
    });
  });

  // ─── PATCH /api/vendors/:id ────────────────────────────────────────────────

  describe('PATCH /api/vendors/:id', () => {
    it('updates vendor name successfully (200)', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const vendor = createTestVendor('Old Name Vendor');

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
        payload: { name: 'New Name Vendor' },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendor: VendorDetail }>();
      expect(body.vendor.id).toBe(vendor.id);
      expect(body.vendor.name).toBe('New Name Vendor');
      expect(body.vendor.trade).toBeNull(); // No tradeId set
    });

    it('updates tradeId to link to a trade (200)', async () => {
      const { cookie } = await createUserWithSession('user@patch-trade.com', 'User', 'password');
      const trade = createTestTrade('Electrical');
      const vendor = createTestVendor('Update Trade Vendor');

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
        payload: { tradeId: trade.id },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendor: VendorDetail }>();
      expect(body.vendor.trade).not.toBeNull();
      expect(body.vendor.trade!.id).toBe(trade.id);
      expect(body.vendor.trade!.name).toBe('Electrical');
    });

    it('clears tradeId by setting to null (200)', async () => {
      const { cookie } = await createUserWithSession('user@clear-trade.com', 'User', 'password');
      const trade = createTestTrade('Plumbing');
      const vendor = createTestVendor('Clear Trade Vendor', { tradeId: trade.id });

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
        payload: { tradeId: null },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendor: VendorDetail }>();
      expect(body.vendor.trade).toBeNull();
    });

    it('returns 400 VALIDATION_ERROR when PATCH tradeId does not exist', async () => {
      const { cookie } = await createUserWithSession(
        'user@patch-bad-trade.com',
        'User',
        'password',
      );
      const vendor = createTestVendor('Bad Trade PATCH Vendor');

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
        payload: { tradeId: 'non-existent-trade' },
      });

      expect(response.statusCode).toBe(400);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns VendorDetail shape (includes invoiceCount and stillToPay)', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const vendor = createTestVendor('Update Detail Vendor');
      createTestInvoice(vendor.id, 'pending', 250);

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
        payload: { name: 'Update Detail Vendor Renamed' },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendor: VendorDetail }>();
      expect(body.vendor.invoiceCount).toBe(1);
      expect(body.vendor.stillToPay).toBe(250);
      expect(body.vendor).toMatchObject({
        paid: 0,
        offers: { count: 0, amount: 0, paid: 0, stillToPay: 0, remainingOnOffer: 0 },
        openTaskCount: 0,
        onSiteDays: 0,
        lastOnSite: null,
      });
      expect(body.vendor).not.toHaveProperty('outstandingBalance');
    });

    // (tradeId null test moved to above, now unskipped)

    it('updates all fields at once', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const trade = createTestTrade('Masonry');
      const vendor = createTestVendor('All Fields Vendor');

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
        payload: {
          name: 'Updated All Fields',
          tradeId: trade.id,
          phone: '555-7777',
          email: 'updated@vendor.com',
          address: '456 Elm St',
          notes: 'Updated notes',
        },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendor: VendorDetail }>();
      expect(body.vendor.name).toBe('Updated All Fields');
      expect(body.vendor.trade).not.toBeNull();
      expect(body.vendor.trade!.id).toBe(trade.id);
      expect(body.vendor.phone).toBe('555-7777');
      expect(body.vendor.email).toBe('updated@vendor.com');
      expect(body.vendor.address).toBe('456 Elm St');
      expect(body.vendor.notes).toBe('Updated notes');
    });

    it('returns 404 NOT_FOUND for non-existent vendor', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');

      const response = await app.inject({
        method: 'PATCH',
        url: '/api/vendors/non-existent-id',
        headers: { cookie },
        payload: { name: 'Updated' },
      });

      expect(response.statusCode).toBe(404);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('NOT_FOUND');
    });

    it('returns 400 for empty payload (minProperties constraint)', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const vendor = createTestVendor('Empty PATCH Vendor');

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
        payload: {},
      });

      expect(response.statusCode).toBe(400);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 401 without authentication', async () => {
      const vendor = createTestVendor('No Auth PATCH Vendor');

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/vendors/${vendor.id}`,
        payload: { name: 'Updated' },
      });

      expect(response.statusCode).toBe(401);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('UNAUTHORIZED');
    });

    it('allows member user to update a vendor', async () => {
      const { cookie } = await createUserWithSession(
        'member@test.com',
        'Member',
        'password',
        'member',
      );
      const vendor = createTestVendor('Member Update Vendor');

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
        payload: { name: 'Member Updated Vendor' },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ vendor: VendorDetail }>();
      expect(body.vendor.name).toBe('Member Updated Vendor');
    });

    it('returns 400 VALIDATION_ERROR for invalid email format on update', async () => {
      // Given: Authenticated user with an existing vendor
      const { cookie } = await createUserWithSession('user@patch-email.com', 'User', 'password');
      const vendor = createTestVendor('Email Patch Vendor');

      // When: Updating vendor with invalid email
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
        payload: { email: 'not-an-email' },
      });

      // Then: 400 VALIDATION_ERROR
      expect(response.statusCode).toBe(400);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  // ─── DELETE /api/vendors/:id ───────────────────────────────────────────────

  describe('DELETE /api/vendors/:id', () => {
    it('deletes a vendor successfully (204)', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const vendor = createTestVendor('Delete Me Vendor');

      const response = await app.inject({
        method: 'DELETE',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
    });

    it('vendor no longer accessible after deletion', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const vendor = createTestVendor('Gone Vendor');

      await app.inject({
        method: 'DELETE',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
      });

      const getResponse = await app.inject({
        method: 'GET',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
      });

      expect(getResponse.statusCode).toBe(404);
    });

    it('returns 404 NOT_FOUND for non-existent vendor', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');

      const response = await app.inject({
        method: 'DELETE',
        url: '/api/vendors/non-existent-id',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(404);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('NOT_FOUND');
    });

    it('returns 409 VENDOR_IN_USE when vendor has invoices', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const vendor = createTestVendor('Invoice Blocked Vendor');
      createTestInvoice(vendor.id);

      const response = await app.inject({
        method: 'DELETE',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(409);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('VENDOR_IN_USE');
    });

    it('returns 409 VENDOR_IN_USE when vendor is linked to work items', async () => {
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const vendor = createTestVendor('WorkItem Blocked Vendor');
      createWorkItemVendorLink(vendor.id);

      const response = await app.inject({
        method: 'DELETE',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(409);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('VENDOR_IN_USE');
    });

    it('suppresses details in 409 VENDOR_IN_USE response (suppressDetails=true)', async () => {
      // Given: Vendor with invoices and work item links
      const { cookie } = await createUserWithSession('user@test.com', 'User', 'password');
      const vendor = createTestVendor('Count Details Vendor');
      createTestInvoice(vendor.id, 'pending', 100);
      createTestInvoice(vendor.id, 'paid', 200);
      createWorkItemVendorLink(vendor.id);

      // When: Attempting to delete the vendor
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
      });

      // Then: 409 is returned but details (invoiceCount, budgetLineCount) are suppressed
      expect(response.statusCode).toBe(409);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('VENDOR_IN_USE');
      expect(body.error.details).toBeUndefined();
      // The suppressed fields must NOT appear in the response
      expect(
        (body.error as { details?: { invoiceCount?: number } }).details?.invoiceCount,
      ).toBeUndefined();
    });

    it('returns 401 without authentication', async () => {
      const vendor = createTestVendor('No Auth Delete Vendor');

      const response = await app.inject({
        method: 'DELETE',
        url: `/api/vendors/${vendor.id}`,
      });

      expect(response.statusCode).toBe(401);
      const body = response.json<ApiErrorResponse>();
      expect(body.error.code).toBe('UNAUTHORIZED');
    });

    it('allows member user to delete a vendor', async () => {
      const { cookie } = await createUserWithSession(
        'member@test.com',
        'Member',
        'password',
        'member',
      );
      const vendor = createTestVendor('Member Delete Vendor');

      const response = await app.inject({
        method: 'DELETE',
        url: `/api/vendors/${vendor.id}`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(204);
    });
  });
});
