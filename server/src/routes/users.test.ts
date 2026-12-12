import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { buildApp } from '../app.js';
import * as userService from '../services/userService.js';
import * as sessionService from '../services/sessionService.js';
import { users } from '../db/schema.js';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import configPlugin from '../plugins/config.js';
import dbPlugin from '../plugins/db.js';
import errorHandlerPlugin from '../plugins/errorHandler.js';
import userRoutes from './users.js';
import type { UserResponse, ApiErrorResponse } from '@cornerstone/shared';

describe('User Routes', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    // Save original environment
    originalEnv = { ...process.env };

    // Create temporary directory for test database
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-users-test-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false'; // Disable secure cookies for testing

    // Build app (runs migrations)
    app = await buildApp();
  });

  afterEach(async () => {
    // Close the app
    if (app) {
      await app.close();
    }

    // Restore original environment
    process.env = originalEnv;

    // Clean up temporary directory
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  /**
   * Helper: Create a local user and return a session cookie string
   */
  async function createUserWithSession(
    email: string,
    displayName: string,
    password: string,
    role: 'admin' | 'member' = 'admin',
  ): Promise<{ userId: string; cookie: string }> {
    const user = await userService.createLocalUser(app.db, email, displayName, password, role);
    const sessionToken = sessionService.createSession(
      app.db,
      user.id,
      3600, // 1 hour
    );
    return {
      userId: user.id,
      cookie: `cornerstone_session=${sessionToken}`,
    };
  }

  /**
   * Helper: Create an OIDC user directly in DB and return session cookie
   */
  function createOidcUserWithSession(
    email: string,
    displayName: string,
    oidcSubject: string,
  ): { userId: string; cookie: string } {
    const now = new Date().toISOString();
    const userId = `oidc-${Date.now()}`;

    app.db
      .insert(users)
      .values({
        id: userId,
        email,
        displayName,
        role: 'member',
        authProvider: 'oidc',
        oidcSubject,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const sessionToken = sessionService.createSession(app.db, userId, 3600);

    return {
      userId,
      cookie: `cornerstone_session=${sessionToken}`,
    };
  }

  describe('GET /api/users/me', () => {
    it('returns 401 when not authenticated', async () => {
      // Given: No session cookie
      // When: Requesting current user profile
      const response = await app.inject({
        method: 'GET',
        url: '/api/users/me',
      });

      // Then: Returns 401 Unauthorized
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('UNAUTHORIZED');
      expect(body.error.message).toContain('Authentication required');
    });

    it('returns the current user profile when authenticated', async () => {
      // Given: Authenticated user
      const { userId, cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'password123456',
        'member',
      );

      // When: Requesting profile
      const response = await app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers: { cookie },
      });

      // Then: Returns 200 with user profile
      expect(response.statusCode).toBe(200);
      const user = JSON.parse(response.body) as UserResponse;

      // And: All expected fields are present
      expect(user).toMatchObject({
        id: userId,
        email: 'user@example.com',
        displayName: 'Test User',
        role: 'member',
        authProvider: 'local',
      });
      expect(user.createdAt).toBeDefined();
      expect(user.updatedAt).toBeDefined();
      expect(user.deactivatedAt).toBeNull();
    });

    it('does NOT return sensitive fields (passwordHash, oidcSubject)', async () => {
      // Given: Authenticated local user
      const { cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'password123456',
      );

      // When: Requesting profile
      const response = await app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers: { cookie },
      });

      // Then: Response does not contain sensitive fields
      expect(response.statusCode).toBe(200);
      const user = JSON.parse(response.body);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((user as any).passwordHash).toBeUndefined();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((user as any).oidcSubject).toBeUndefined();
    });

    it('returns user directly (not wrapped in { user: ... })', async () => {
      // Given: Authenticated user
      const { cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'password123456',
      );

      // When: Requesting profile
      const response = await app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers: { cookie },
      });

      // Then: Returns user object directly, not nested
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.id).toBeDefined();
      expect(body.email).toBeDefined();
      // Not wrapped: { user: { id, email, ... } }
      expect(body.user).toBeUndefined();
    });
  });

  describe('PATCH /api/users/me', () => {
    it('returns 401 when not authenticated', async () => {
      // Given: No session cookie
      // When: Attempting to update display name
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/users/me',
        payload: { displayName: 'New Name' },
      });

      // Then: Returns 401 Unauthorized
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('UNAUTHORIZED');
    });

    it('updates displayName successfully', async () => {
      // Given: Authenticated user
      const { userId, cookie } = await createUserWithSession(
        'user@example.com',
        'Old Name',
        'password123456',
      );
      const oldUser = app.db.select().from(users).where(eq(users.id, userId)).get()!;

      // When: Updating display name
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/users/me',
        headers: { cookie },
        payload: { displayName: 'New Name' },
      });

      // Then: Returns 200 with updated user
      expect(response.statusCode).toBe(200);
      const updatedUser = JSON.parse(response.body) as UserResponse;

      expect(updatedUser.displayName).toBe('New Name');
      expect(updatedUser.id).toBe(userId);

      // And: updatedAt timestamp is newer
      expect(new Date(updatedUser.updatedAt!).getTime()).toBeGreaterThan(
        new Date(oldUser.updatedAt!).getTime(),
      );
    });

    it('returns 400 for empty displayName', async () => {
      // Given: Authenticated user
      const { cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'password123456',
      );

      // When: Sending empty display name
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/users/me',
        headers: { cookie },
        payload: { displayName: '' },
      });

      // Then: Returns 400 Bad Request
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for displayName > 100 chars', async () => {
      // Given: Authenticated user
      const { cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'password123456',
      );

      // When: Sending display name longer than 100 characters
      const longName = 'A'.repeat(101);
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/users/me',
        headers: { cookie },
        payload: { displayName: longName },
      });

      // Then: Returns 400 Bad Request
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for missing displayName', async () => {
      // Given: Authenticated user
      const { cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'password123456',
      );

      // When: Sending request without displayName field
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/users/me',
        headers: { cookie },
        payload: {},
      });

      // Then: Returns 400 Bad Request
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('ignores additional properties (Fastify strips them)', async () => {
      // Given: Authenticated user
      const { cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'password123456',
      );

      // When: Sending request with extra fields
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/users/me',
        headers: { cookie },
        payload: { displayName: 'New Name', extraField: 'not allowed' },
      });

      // Then: Request succeeds (extra field is stripped by Fastify)
      // Note: Fastify's default behavior with additionalProperties:false is to strip extras, not reject
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.displayName).toBe('New Name');
    });

    it('persists the updated display name (GET returns updated name)', async () => {
      // Given: Authenticated user
      const { cookie } = await createUserWithSession(
        'user@example.com',
        'Old Name',
        'password123456',
      );

      // When: Updating display name
      await app.inject({
        method: 'PATCH',
        url: '/api/users/me',
        headers: { cookie },
        payload: { displayName: 'New Name' },
      });

      // And: Fetching profile again
      const getResponse = await app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers: { cookie },
      });

      // Then: Updated name is persisted
      expect(getResponse.statusCode).toBe(200);
      const user = JSON.parse(getResponse.body) as UserResponse;
      expect(user.displayName).toBe('New Name');
    });
  });

  describe('POST /api/users/me/password', () => {
    it('returns 401 when not authenticated', async () => {
      // Given: No session cookie
      // When: Attempting to change password
      const response = await app.inject({
        method: 'POST',
        url: '/api/users/me/password',
        payload: {
          currentPassword: 'oldpassword123',
          newPassword: 'newpassword123',
        },
      });

      // Then: Returns 401 Unauthorized
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('UNAUTHORIZED');
    });

    it('changes password successfully', async () => {
      // Given: Authenticated local user
      const { userId, cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'oldpassword123',
      );

      // When: Changing password
      const response = await app.inject({
        method: 'POST',
        url: '/api/users/me/password',
        headers: { cookie },
        payload: {
          currentPassword: 'oldpassword123',
          newPassword: 'newpassword123',
        },
      });

      // Then: Returns 204 No Content
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');

      // And: New password is persisted in database
      const user = app.db.select().from(users).where(eq(users.id, userId)).get()!;
      expect(user.passwordHash).toBeDefined();

      // And: New password can be verified
      const isValid = await userService.verifyPassword(user.passwordHash!, 'newpassword123');
      expect(isValid).toBe(true);
    });

    it('allows login with new password after password change', async () => {
      // Given: User changed their password
      const { cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'oldpassword123',
      );

      await app.inject({
        method: 'POST',
        url: '/api/users/me/password',
        headers: { cookie },
        payload: {
          currentPassword: 'oldpassword123',
          newPassword: 'newpassword123',
        },
      });

      // When: Logging in with new password
      const loginResponse = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: {
          email: 'user@example.com',
          password: 'newpassword123',
        },
      });

      // Then: Login succeeds
      expect(loginResponse.statusCode).toBe(200);
      const body = JSON.parse(loginResponse.body);
      expect(body.user).toBeDefined();
      expect(body.user.email).toBe('user@example.com');
    });

    it('returns 401 INVALID_CREDENTIALS for wrong current password', async () => {
      // Given: Authenticated user
      const { cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'correctpassword',
      );

      // When: Providing wrong current password
      const response = await app.inject({
        method: 'POST',
        url: '/api/users/me/password',
        headers: { cookie },
        payload: {
          currentPassword: 'wrongpassword',
          newPassword: 'newpassword123',
        },
      });

      // Then: Returns 401 with INVALID_CREDENTIALS
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('INVALID_CREDENTIALS');
      expect(body.error.message).toContain('Current password is incorrect');
    });

    it('returns 403 FORBIDDEN for OIDC users', async () => {
      // Given: Authenticated OIDC user
      const { cookie } = createOidcUserWithSession('oidc@example.com', 'OIDC User', 'oidc-sub-123');

      // When: OIDC user attempts to change password
      const response = await app.inject({
        method: 'POST',
        url: '/api/users/me/password',
        headers: { cookie },
        payload: {
          currentPassword: 'anything',
          newPassword: 'newpassword123',
        },
      });

      // Then: Returns 403 Forbidden
      expect(response.statusCode).toBe(403);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('FORBIDDEN');
      expect(body.error.message).toContain('identity provider');
    });

    it('returns 400 for newPassword < 12 chars', async () => {
      // Given: Authenticated user
      const { cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'password123456',
      );

      // When: Providing new password shorter than 12 characters
      const response = await app.inject({
        method: 'POST',
        url: '/api/users/me/password',
        headers: { cookie },
        payload: {
          currentPassword: 'password123456',
          newPassword: 'short',
        },
      });

      // Then: Returns 400 Bad Request
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for missing currentPassword', async () => {
      // Given: Authenticated user
      const { cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'password123456',
      );

      // When: Not providing current password
      const response = await app.inject({
        method: 'POST',
        url: '/api/users/me/password',
        headers: { cookie },
        payload: {
          newPassword: 'newpassword123',
        },
      });

      // Then: Returns 400 Bad Request
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for missing newPassword', async () => {
      // Given: Authenticated user
      const { cookie } = await createUserWithSession(
        'user@example.com',
        'Test User',
        'password123456',
      );

      // When: Not providing new password
      const response = await app.inject({
        method: 'POST',
        url: '/api/users/me/password',
        headers: { cookie },
        payload: {
          currentPassword: 'password123456',
        },
      });

      // Then: Returns 400 Bad Request
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('GET /api/users', () => {
    it('returns 401 when not authenticated', async () => {
      // Given: No session cookie
      // When: Requesting user list
      const response = await app.inject({
        method: 'GET',
        url: '/api/users',
      });

      // Then: Returns 401 Unauthorized
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('UNAUTHORIZED');
    });

    it('returns 200 when authenticated as member', async () => {
      // Given: Authenticated member user
      const { cookie } = await createUserWithSession(
        'member@example.com',
        'Member User',
        'password123456',
        'member',
      );

      // When: Requesting user list
      const response = await app.inject({
        method: 'GET',
        url: '/api/users',
        headers: { cookie },
      });

      // Then: Returns 200 with users list
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.users).toBeDefined();
      expect(body.users).toBeInstanceOf(Array);
      expect(body.users.length).toBeGreaterThanOrEqual(1);
    });

    it('returns all users when authenticated as admin', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // And: Multiple users in database
      await userService.createLocalUser(
        app.db,
        'user1@example.com',
        'User One',
        'password123456',
        'member',
      );
      await userService.createLocalUser(
        app.db,
        'user2@example.com',
        'User Two',
        'password123456',
        'member',
      );

      // When: Requesting user list
      const response = await app.inject({
        method: 'GET',
        url: '/api/users',
        headers: { cookie },
      });

      // Then: Returns 200 with all users
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.users).toBeDefined();
      expect(body.users).toBeInstanceOf(Array);
      expect(body.users.length).toBeGreaterThanOrEqual(3); // Admin + 2 members
    });

    it('supports ?q= search query parameter', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // And: Users with searchable names/emails
      await userService.createLocalUser(
        app.db,
        'alice@example.com',
        'Alice Smith',
        'password123456',
      );
      await userService.createLocalUser(app.db, 'bob@example.com', 'Bob Jones', 'password123456');

      // When: Searching for "alice"
      const response = await app.inject({
        method: 'GET',
        url: '/api/users?q=alice',
        headers: { cookie },
      });

      // Then: Returns matching users
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.users).toBeDefined();

      // And: All results match search term (case-insensitive)
      const hasAlice = body.users.some(
        (u: UserResponse) =>
          u.email.toLowerCase().includes('alice') || u.displayName.toLowerCase().includes('alice'),
      );
      expect(hasAlice).toBe(true);
    });

    it('search is case-insensitive', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      await userService.createLocalUser(app.db, 'charlie@example.com', 'Charlie', 'password123456');

      // When: Searching with uppercase query
      const response = await app.inject({
        method: 'GET',
        url: '/api/users?q=CHARLIE',
        headers: { cookie },
      });

      // Then: Returns matching user
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      const hasCharlie = body.users.some((u: UserResponse) => u.displayName === 'Charlie');
      expect(hasCharlie).toBe(true);
    });

    it('returns empty array when no users match search', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Searching for non-existent user
      const response = await app.inject({
        method: 'GET',
        url: '/api/users?q=nonexistent',
        headers: { cookie },
      });

      // Then: Returns empty array (or only admin if admin matches)
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.users).toBeInstanceOf(Array);
    });

    it('does NOT return sensitive fields (passwordHash, oidcSubject)', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Requesting user list
      const response = await app.inject({
        method: 'GET',
        url: '/api/users',
        headers: { cookie },
      });

      // Then: Response does not contain sensitive fields
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      body.users.forEach((user: UserResponse) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((user as any).passwordHash).toBeUndefined();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((user as any).oidcSubject).toBeUndefined();
      });
    });
  });

  describe('GET /api/users lockedUntil (#2219)', () => {
    function lockUser(id: string, lockedUntil: string | null, attempts: number): void {
      app.db
        .update(users)
        .set({ lockedUntil, failedLoginAttempts: attempts })
        .where(eq(users.id, id))
        .run();
    }

    type Row = UserResponse & { lockedUntil?: string | null };

    async function makeMember(email: string, name: string) {
      return userService.createLocalUser(app.db, email, name, 'password123456', 'member');
    }

    it('admin gets lockedUntil on every row: future ISO, null never locked, null expired', async () => {
      const { cookie } = await createUserWithSession('adm@example.com', 'Adm', 'password123456');
      const locked = await makeMember('locked@example.com', 'Locked');
      const fresh = await makeMember('fresh@example.com', 'Fresh');
      const expired = await makeMember('expired@example.com', 'Expired');
      const future = new Date(Date.now() + 10 * 60_000).toISOString();
      lockUser(locked.id, future, 10);
      lockUser(expired.id, new Date(Date.now() - 60_000).toISOString(), 10);

      const response = await app.inject({ method: 'GET', url: '/api/users', headers: { cookie } });
      expect(response.statusCode).toBe(200);
      const rows = response.json<{ users: Row[] }>().users;
      expect(rows).toHaveLength(4);
      for (const row of rows) expect(row).toHaveProperty('lockedUntil');
      const byId = new Map(rows.map((r) => [r.id, r]));
      expect(byId.get(locked.id)!.lockedUntil).toBe(future);
      expect(byId.get(fresh.id)!.lockedUntil).toBeNull();
      expect(byId.get(expired.id)!.lockedUntil).toBeNull();
    });

    it('admin still gets lockedUntil for a locked and deactivated user', async () => {
      const { cookie } = await createUserWithSession('adm@example.com', 'Adm', 'password123456');
      const target = await makeMember('both@example.com', 'Both');
      const future = new Date(Date.now() + 10 * 60_000).toISOString();
      lockUser(target.id, future, 10);
      app.db
        .update(users)
        .set({ deactivatedAt: new Date().toISOString() })
        .where(eq(users.id, target.id))
        .run();

      const response = await app.inject({ method: 'GET', url: '/api/users', headers: { cookie } });
      const row = response.json<{ users: Row[] }>().users.find((r) => r.id === target.id)!;
      expect(row.lockedUntil).toBe(future);
    });

    it('member gets no lockedUntil key on any row, even when someone is locked', async () => {
      const { cookie } = await createUserWithSession(
        'mem@example.com',
        'Mem',
        'password123456',
        'member',
      );
      const locked = await makeMember('locked@example.com', 'Locked');
      lockUser(locked.id, new Date(Date.now() + 600_000).toISOString(), 10);

      const response = await app.inject({ method: 'GET', url: '/api/users', headers: { cookie } });
      expect(response.statusCode).toBe(200);
      const rows = response.json<{ users: Row[] }>().users;
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(row).not.toHaveProperty('lockedUntil');
    });

    it('returns 401 without a session', async () => {
      const response = await app.inject({ method: 'GET', url: '/api/users' });
      expect(response.statusCode).toBe(401);
    });

    it('unlock resets the lock and the list then shows null', async () => {
      const { cookie } = await createUserWithSession('adm@example.com', 'Adm', 'password123456');
      const locked = await makeMember('locked@example.com', 'Locked');
      lockUser(locked.id, new Date(Date.now() + 600_000).toISOString(), 10);

      const before = await app.inject({ method: 'GET', url: '/api/users', headers: { cookie } });
      const lockedBefore = before.json<{ users: Row[] }>().users.find((r) => r.id === locked.id)!;
      expect(lockedBefore.lockedUntil).not.toBeNull();

      const unlock = await app.inject({
        method: 'POST',
        url: `/api/users/${locked.id}/unlock`,
        headers: { cookie },
      });
      expect(unlock.statusCode).toBe(204);

      const after = await app.inject({ method: 'GET', url: '/api/users', headers: { cookie } });
      const lockedAfter = after.json<{ users: Row[] }>().users.find((r) => r.id === locked.id)!;
      expect(lockedAfter.lockedUntil).toBeNull();
    });

    it('GET /me for a locked user never carries lockedUntil', async () => {
      const { userId, cookie } = await createUserWithSession(
        'self@example.com',
        'Self',
        'password123456',
        'admin',
      );
      lockUser(userId, new Date(Date.now() + 600_000).toISOString(), 10);

      const response = await app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers: { cookie },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json<Row>()).not.toHaveProperty('lockedUntil');
    });

    it('PATCH /api/users/:id response never carries lockedUntil', async () => {
      const { cookie } = await createUserWithSession('adm@example.com', 'Adm', 'password123456');
      const target = await makeMember('target@example.com', 'Target');
      lockUser(target.id, new Date(Date.now() + 600_000).toISOString(), 10);

      const response = await app.inject({
        method: 'PATCH',
        url: `/api/users/${target.id}`,
        headers: { cookie },
        payload: { displayName: 'Renamed' },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json<Row>()).not.toHaveProperty('lockedUntil');
    });
  });

  describe('PATCH /api/users/:id', () => {
    it('returns 401 when not authenticated', async () => {
      // Given: No session cookie
      // When: Attempting to update user
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/users/some-id',
        payload: { displayName: 'New Name' },
      });

      // Then: Returns 401 Unauthorized
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('UNAUTHORIZED');
    });

    it('returns 403 when authenticated as member (not admin)', async () => {
      // Given: Authenticated member user
      const { cookie } = await createUserWithSession(
        'member@example.com',
        'Member User',
        'password123456',
        'member',
      );

      // When: Attempting to update another user
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/users/some-id',
        headers: { cookie },
        payload: { displayName: 'New Name' },
      });

      // Then: Returns 403 Forbidden
      expect(response.statusCode).toBe(403);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('FORBIDDEN');
    });

    it('updates displayName successfully (admin)', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // And: Target user
      const targetUser = await userService.createLocalUser(
        app.db,
        'target@example.com',
        'Old Name',
        'password123456',
        'member',
      );

      // When: Admin updates target user's display name
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/users/${targetUser.id}`,
        headers: { cookie },
        payload: { displayName: 'New Name' },
      });

      // Then: Returns 200 with updated user
      expect(response.statusCode).toBe(200);
      const updatedUser = JSON.parse(response.body) as UserResponse;
      expect(updatedUser.displayName).toBe('New Name');
      expect(updatedUser.id).toBe(targetUser.id);
    });

    it('updates email successfully (admin)', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // And: Target user
      const targetUser = await userService.createLocalUser(
        app.db,
        'old@example.com',
        'User',
        'password123456',
        'member',
      );

      // When: Admin updates target user's email
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/users/${targetUser.id}`,
        headers: { cookie },
        payload: { email: 'new@example.com' },
      });

      // Then: Returns 200 with updated user
      expect(response.statusCode).toBe(200);
      const updatedUser = JSON.parse(response.body) as UserResponse;
      expect(updatedUser.email).toBe('new@example.com');
    });

    it('updates role successfully (admin)', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // And: Target member user
      const targetUser = await userService.createLocalUser(
        app.db,
        'member@example.com',
        'Member',
        'password123456',
        'member',
      );

      // When: Admin promotes member to admin
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/users/${targetUser.id}`,
        headers: { cookie },
        payload: { role: 'admin' },
      });

      // Then: Returns 200 with updated user
      expect(response.statusCode).toBe(200);
      const updatedUser = JSON.parse(response.body) as UserResponse;
      expect(updatedUser.role).toBe('admin');
    });

    it('returns 404 when user does not exist', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Attempting to update non-existent user
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/users/nonexistent-id',
        headers: { cookie },
        payload: { displayName: 'New Name' },
      });

      // Then: Returns 404 Not Found
      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('NOT_FOUND');
      expect(body.error.message).toContain('User not found');
    });

    it('returns 409 LAST_ADMIN when demoting last admin', async () => {
      // Given: Single admin user
      const { userId, cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Attempting to demote the only admin
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/users/${userId}`,
        headers: { cookie },
        payload: { role: 'member' },
      });

      // Then: Returns 409 Conflict
      expect(response.statusCode).toBe(409);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('LAST_ADMIN');
      expect(body.error.message).toContain('at least one admin must remain');
    });

    it('allows demoting admin when multiple admins exist', async () => {
      // Given: Two admin users
      const { cookie } = await createUserWithSession(
        'admin1@example.com',
        'Admin One',
        'password123456',
        'admin',
      );

      const admin2 = await userService.createLocalUser(
        app.db,
        'admin2@example.com',
        'Admin Two',
        'password123456',
        'admin',
      );

      // When: Demoting one admin to member
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/users/${admin2.id}`,
        headers: { cookie },
        payload: { role: 'member' },
      });

      // Then: Update succeeds
      expect(response.statusCode).toBe(200);
      const updatedUser = JSON.parse(response.body) as UserResponse;
      expect(updatedUser.role).toBe('member');
    });

    it('returns 409 CONFLICT when email is already in use', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // And: Two users
      const user1 = await userService.createLocalUser(
        app.db,
        'user1@example.com',
        'User One',
        'password123456',
      );
      await userService.createLocalUser(app.db, 'user2@example.com', 'User Two', 'password123456');

      // When: Attempting to change user1's email to user2's email
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/users/${user1.id}`,
        headers: { cookie },
        payload: { email: 'user2@example.com' },
      });

      // Then: Returns 409 Conflict
      expect(response.statusCode).toBe(409);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('CONFLICT');
      expect(body.error.message).toContain('Email already in use');
    });

    it('returns 400 for invalid email format', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      const targetUser = await userService.createLocalUser(
        app.db,
        'user@example.com',
        'User',
        'password123456',
      );

      // When: Sending invalid email
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/users/${targetUser.id}`,
        headers: { cookie },
        payload: { email: 'not-an-email' },
      });

      // Then: Returns 400 Bad Request
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 when no fields provided', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      const targetUser = await userService.createLocalUser(
        app.db,
        'user@example.com',
        'User',
        'password123456',
      );

      // When: Sending empty body
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/users/${targetUser.id}`,
        headers: { cookie },
        payload: {},
      });

      // Then: Returns 400 Bad Request (minProperties: 1)
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('DELETE /api/users/:id', () => {
    it('returns 401 when not authenticated', async () => {
      // Given: No session cookie
      // When: Attempting to deactivate user
      const response = await app.inject({
        method: 'DELETE',
        url: '/api/users/some-id',
      });

      // Then: Returns 401 Unauthorized
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('UNAUTHORIZED');
    });

    it('returns 403 when authenticated as member (not admin)', async () => {
      // Given: Authenticated member user
      const { cookie } = await createUserWithSession(
        'member@example.com',
        'Member User',
        'password123456',
        'member',
      );

      // When: Attempting to deactivate user
      const response = await app.inject({
        method: 'DELETE',
        url: '/api/users/some-id',
        headers: { cookie },
      });

      // Then: Returns 403 Forbidden
      expect(response.statusCode).toBe(403);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('FORBIDDEN');
    });

    it('deactivates user successfully (admin)', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // And: Target user
      const targetUser = await userService.createLocalUser(
        app.db,
        'target@example.com',
        'Target User',
        'password123456',
        'member',
      );

      // When: Admin deactivates target user
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/users/${targetUser.id}`,
        headers: { cookie },
      });

      // Then: Returns 204 No Content
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');

      // And: User is deactivated in database
      const deactivatedUser = userService.findById(app.db, targetUser.id);
      expect(deactivatedUser?.deactivatedAt).not.toBeNull();
    });

    it('returns 404 when user does not exist', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Attempting to deactivate non-existent user
      const response = await app.inject({
        method: 'DELETE',
        url: '/api/users/nonexistent-id',
        headers: { cookie },
      });

      // Then: Returns 404 Not Found
      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('NOT_FOUND');
      expect(body.error.message).toContain('User not found');
    });

    it('returns 409 SELF_DEACTIVATION when admin tries to deactivate themselves', async () => {
      // Given: Admin user
      const { userId, cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Admin attempts to deactivate their own account
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/users/${userId}`,
        headers: { cookie },
      });

      // Then: Returns 409 Conflict
      expect(response.statusCode).toBe(409);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('SELF_DEACTIVATION');
      expect(body.error.message).toContain('cannot deactivate your own account');
    });

    // NOTE: LAST_ADMIN edge case tested via service-level tests in userService.test.ts
    // The route-level "allows deactivating admin when multiple admins exist" test covers the happy path

    it('allows deactivating admin when multiple admins exist', async () => {
      // Given: Three admin users
      const { cookie } = await createUserWithSession(
        'admin1@example.com',
        'Admin One',
        'password123456',
        'admin',
      );

      await userService.createLocalUser(
        app.db,
        'admin2@example.com',
        'Admin Two',
        'password123456',
        'admin',
      );

      const admin3 = await userService.createLocalUser(
        app.db,
        'admin3@example.com',
        'Admin Three',
        'password123456',
        'admin',
      );

      // When: Admin1 deactivates Admin3
      const response = await app.inject({
        method: 'DELETE',
        url: `/api/users/${admin3.id}`,
        headers: { cookie },
      });

      // Then: Deactivation succeeds
      expect(response.statusCode).toBe(204);
    });

    it('invalidates all sessions for deactivated user', async () => {
      // Given: Admin user
      const { cookie: adminCookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // And: Target user with active session
      const { userId: targetUserId, cookie: targetCookie } = await createUserWithSession(
        'target@example.com',
        'Target User',
        'password123456',
        'member',
      );

      // And: Verify target user's session works before deactivation
      const preDeactivationCheck = await app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers: { cookie: targetCookie },
      });
      expect(preDeactivationCheck.statusCode).toBe(200);

      // When: Admin deactivates target user
      const deactivateResponse = await app.inject({
        method: 'DELETE',
        url: `/api/users/${targetUserId}`,
        headers: { cookie: adminCookie },
      });
      expect(deactivateResponse.statusCode).toBe(204);

      // Then: Target user's session is invalidated
      const postDeactivationCheck = await app.inject({
        method: 'GET',
        url: '/api/users/me',
        headers: { cookie: targetCookie },
      });
      expect(postDeactivationCheck.statusCode).toBe(401);
    });
  });

  describe('POST /api/users', () => {
    it('admin creates a member user — returns 201 with user envelope, no passwordHash', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Admin creates a new member user
      const response = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { cookie },
        payload: {
          email: 'newmember@example.com',
          displayName: 'New Member',
          password: 'securepass123',
          role: 'member',
        },
      });

      // Then: Returns 201 Created
      expect(response.statusCode).toBe(201);
      const body = JSON.parse(response.body);

      // And: Response is wrapped in { user: ... } envelope
      expect(body.user).toBeDefined();
      expect(body.user.id).toBeDefined();
      expect(body.user.email).toBe('newmember@example.com');
      expect(body.user.displayName).toBe('New Member');
      expect(body.user.role).toBe('member');

      // And: No sensitive fields in response
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((body.user as any).passwordHash).toBeUndefined();
    });

    it('admin creates an admin user — returns 201 with role === "admin"', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Admin creates another admin
      const response = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { cookie },
        payload: {
          email: 'newadmin@example.com',
          displayName: 'New Admin',
          password: 'securepass123',
          role: 'admin',
        },
      });

      // Then: Returns 201 with correct role
      expect(response.statusCode).toBe(201);
      const body = JSON.parse(response.body);
      expect(body.user.role).toBe('admin');
    });

    it('returns 401 when not authenticated', async () => {
      // Given: No session cookie
      // When: Attempting to create user
      const response = await app.inject({
        method: 'POST',
        url: '/api/users',
        payload: {
          email: 'test@example.com',
          displayName: 'Test',
          password: 'securepass123',
          role: 'member',
        },
      });

      // Then: Returns 401
      expect(response.statusCode).toBe(401);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('UNAUTHORIZED');
    });

    it('returns 403 when authenticated as member (not admin)', async () => {
      // Given: Member user
      const { cookie } = await createUserWithSession(
        'member@example.com',
        'Member User',
        'password123456',
        'member',
      );

      // When: Member tries to create a user
      const response = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { cookie },
        payload: {
          email: 'test@example.com',
          displayName: 'Test',
          password: 'securepass123',
          role: 'member',
        },
      });

      // Then: Returns 403 Forbidden
      expect(response.statusCode).toBe(403);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('FORBIDDEN');
    });

    it('returns 400 for missing email', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Sending request without email
      const response = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { cookie },
        payload: {
          displayName: 'Test',
          password: 'securepass123',
          role: 'member',
        },
      });

      // Then: Returns 400
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for invalid email format', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Sending invalid email
      const response = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { cookie },
        payload: {
          email: 'not-an-email',
          displayName: 'Test',
          password: 'securepass123',
          role: 'member',
        },
      });

      // Then: Returns 400
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for password shorter than 12 characters', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Sending password that is too short
      const response = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { cookie },
        payload: {
          email: 'test@example.com',
          displayName: 'Test',
          password: 'short',
          role: 'member',
        },
      });

      // Then: Returns 400
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for empty displayName', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Sending empty displayName
      const response = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { cookie },
        payload: {
          email: 'test@example.com',
          displayName: '',
          password: 'securepass123',
          role: 'member',
        },
      });

      // Then: Returns 400
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 400 for invalid role value', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // When: Sending unsupported role
      const response = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { cookie },
        payload: {
          email: 'test@example.com',
          displayName: 'Test',
          password: 'securepass123',
          role: 'superadmin',
        },
      });

      // Then: Returns 400
      expect(response.statusCode).toBe(400);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
    });

    it('returns 409 CONFLICT on duplicate email', async () => {
      // Given: Admin user
      const { cookie } = await createUserWithSession(
        'admin@example.com',
        'Admin User',
        'password123456',
        'admin',
      );

      // And: An existing user with the same email
      await userService.createLocalUser(
        app.db,
        'duplicate@example.com',
        'Existing User',
        'password123456',
        'member',
      );

      // When: Trying to create another user with the same email
      const response = await app.inject({
        method: 'POST',
        url: '/api/users',
        headers: { cookie },
        payload: {
          email: 'duplicate@example.com',
          displayName: 'New User',
          password: 'securepass123',
          role: 'member',
        },
      });

      // Then: Returns 409 Conflict
      expect(response.statusCode).toBe(409);
      const body = JSON.parse(response.body);
      expect(body.error.code).toBe('CONFLICT');
    });

    describe('SSO-only accounts and field limits (issue #2122)', () => {
      async function enableOidc(): Promise<void> {
        await app.close();
        process.env.OIDC_ISSUER = 'https://oidc.example.com';
        process.env.OIDC_CLIENT_ID = 'client-123';
        process.env.OIDC_CLIENT_SECRET = 'secret-456';
        app = await buildApp();
      }

      async function adminCookie(): Promise<string> {
        const { cookie } = await createUserWithSession(
          'admin@example.com',
          'Admin User',
          'password123456',
          'admin',
        );
        return cookie;
      }

      function post(cookie: string, payload: Record<string, unknown>) {
        return app.inject({ method: 'POST', url: '/api/users', headers: { cookie }, payload });
      }

      function userCount(): number {
        return userService.countUsers(app.db);
      }

      it.each(['member', 'admin'] as const)(
        'creates an SSO-only %s with no password hash and no subject when OIDC is enabled',
        async (role) => {
          await enableOidc();
          const cookie = await adminCookie();

          const response = await post(cookie, {
            email: 'sso@example.com',
            displayName: 'SSO Person',
            role,
            authProvider: 'oidc',
          });

          expect(response.statusCode).toBe(201);
          const body = JSON.parse(response.body) as { user: UserResponse };
          expect(body.user.authProvider).toBe('oidc');
          expect(body.user.oidcLinked).toBe(false);
          expect(body.user.role).toBe(role);

          const row = app.db.select().from(users).where(eq(users.id, body.user.id)).get();
          expect(row?.passwordHash).toBeNull();
          expect(row?.oidcSubject).toBeNull();
          expect(row?.authProvider).toBe('oidc');
          expect(row?.role).toBe(role);
        },
      );

      it('returns 400 VALIDATION_ERROR with details.field "password" for oidc plus a password, writing no row', async () => {
        await enableOidc();
        const cookie = await adminCookie();
        const before = userCount();

        const response = await post(cookie, {
          email: 'sso@example.com',
          displayName: 'SSO Person',
          role: 'member',
          authProvider: 'oidc',
          password: 'securepass123',
        });

        expect(response.statusCode).toBe(400);
        const body = JSON.parse(response.body) as ApiErrorResponse;
        expect(body.error.code).toBe('VALIDATION_ERROR');
        expect(body.error.details).toEqual({ field: 'password' });
        expect(userCount()).toBe(before);
      });

      it('returns 400 OIDC_NOT_CONFIGURED for oidc when OIDC is disabled, writing no row', async () => {
        const cookie = await adminCookie();
        const before = userCount();

        const response = await post(cookie, {
          email: 'sso@example.com',
          displayName: 'SSO Person',
          role: 'member',
          authProvider: 'oidc',
        });

        expect(response.statusCode).toBe(400);
        const body = JSON.parse(response.body) as ApiErrorResponse;
        expect(body.error.code).toBe('OIDC_NOT_CONFIGURED');
        expect(userCount()).toBe(before);
      });

      it('reports VALIDATION_ERROR (not OIDC_NOT_CONFIGURED) for oidc plus a password when OIDC is disabled', async () => {
        const cookie = await adminCookie();
        const before = userCount();

        const response = await post(cookie, {
          email: 'sso@example.com',
          displayName: 'SSO Person',
          role: 'member',
          authProvider: 'oidc',
          password: 'securepass123',
        });

        expect(response.statusCode).toBe(400);
        const body = JSON.parse(response.body) as ApiErrorResponse;
        expect(body.error.code).toBe('VALIDATION_ERROR');
        expect(userCount()).toBe(before);
      });

      it.each([
        ['explicit local', { authProvider: 'local' }],
        ['no authProvider', {}],
      ])(
        'returns 400 VALIDATION_ERROR when the password is missing (%s)',
        async (_label, extra) => {
          const cookie = await adminCookie();
          const before = userCount();

          const response = await post(cookie, {
            email: 'nopw@example.com',
            displayName: 'No Password',
            role: 'member',
            ...extra,
          });

          expect(response.statusCode).toBe(400);
          const body = JSON.parse(response.body) as ApiErrorResponse;
          expect(body.error.code).toBe('VALIDATION_ERROR');
          expect(body.error.details).toEqual({ field: 'password' });
          expect(userCount()).toBe(before);
        },
      );

      it('creates a local user with a scrypt hash when authProvider is omitted, and that user can log in', async () => {
        const cookie = await adminCookie();

        const response = await post(cookie, {
          email: 'local@example.com',
          displayName: 'Local Person',
          role: 'member',
          password: 'twelve-chars!',
        });

        expect(response.statusCode).toBe(201);
        const body = JSON.parse(response.body) as { user: UserResponse };
        expect(body.user.authProvider).toBe('local');
        const row = app.db.select().from(users).where(eq(users.id, body.user.id)).get();
        expect(row?.passwordHash?.startsWith('$scrypt$')).toBe(true);

        const login = await app.inject({
          method: 'POST',
          url: '/api/auth/login',
          payload: { email: 'local@example.com', password: 'twelve-chars!' },
        });
        expect(login.statusCode).toBe(200);
      });

      it('creates a local user when authProvider is explicitly "local"', async () => {
        const cookie = await adminCookie();

        const response = await post(cookie, {
          email: 'local2@example.com',
          displayName: 'Local Person',
          role: 'member',
          password: 'twelve-chars!',
          authProvider: 'local',
        });

        expect(response.statusCode).toBe(201);
        expect((JSON.parse(response.body) as { user: UserResponse }).user.authProvider).toBe(
          'local',
        );
      });

      it('returns 400 for an unknown authProvider value', async () => {
        const cookie = await adminCookie();

        const response = await post(cookie, {
          email: 'saml@example.com',
          displayName: 'Saml',
          role: 'member',
          password: 'twelve-chars!',
          authProvider: 'saml',
        });

        expect(response.statusCode).toBe(400);
        expect((JSON.parse(response.body) as ApiErrorResponse).error.code).toBe('VALIDATION_ERROR');
      });

      it.each([
        [11, 400],
        [12, 201],
        [255, 201],
        [256, 400],
      ])('password of %i characters returns %i', async (length, expected) => {
        const cookie = await adminCookie();

        const response = await post(cookie, {
          email: 'len@example.com',
          displayName: 'Length',
          role: 'member',
          password: 'p'.repeat(length),
        });

        expect(response.statusCode).toBe(expected);
      });

      it.each([
        [100, 201],
        [101, 400],
      ])('displayName of %i characters returns %i', async (length, expected) => {
        const cookie = await adminCookie();

        const response = await post(cookie, {
          email: 'name@example.com',
          displayName: 'n'.repeat(length),
          role: 'member',
          password: 'twelve-chars!',
        });

        expect(response.statusCode).toBe(expected);
      });

      it.each([
        ['active', false],
        ['deactivated', true],
      ])(
        'returns 409 CONFLICT for an oidc create when the email belongs to an %s user',
        async (_label, deactivated) => {
          await enableOidc();
          const cookie = await adminCookie();
          const holder = await userService.createLocalUser(
            app.db,
            'taken@example.com',
            'Holder',
            'password123456',
          );
          if (deactivated) {
            userService.deactivateUser(app.db, holder.id);
          }
          const before = userCount();

          const response = await post(cookie, {
            email: 'taken@example.com',
            displayName: 'SSO Person',
            role: 'member',
            authProvider: 'oidc',
          });

          expect(response.statusCode).toBe(409);
          expect((JSON.parse(response.body) as ApiErrorResponse).error.code).toBe('CONFLICT');
          expect(userCount()).toBe(before);
        },
      );

      it('returns 403 FORBIDDEN when a member creates an SSO-only user', async () => {
        await enableOidc();
        const { cookie } = await createUserWithSession(
          'member@example.com',
          'Member',
          'password123456',
          'member',
        );
        const before = userCount();

        const response = await post(cookie, {
          email: 'sso@example.com',
          displayName: 'SSO Person',
          role: 'member',
          authProvider: 'oidc',
        });

        expect(response.statusCode).toBe(403);
        expect(userCount()).toBe(before);
      });
    });
  });

  describe('POST /api/users/:id/unlock', () => {
    it('admin can unlock a locked user account (204)', async () => {
      // Given: Admin with session
      const { cookie: adminCookie } = await createUserWithSession(
        'admin@unlock.com',
        'Admin',
        'password123456',
        'admin',
      );

      // And: A locked user
      const lockedUser = await userService.createLocalUser(
        app.db,
        'locked@example.com',
        'Locked User',
        'password123456',
        'member',
      );
      const futureTime = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      app.db
        .update(users)
        .set({
          lockedUntil: futureTime,
          failedLoginAttempts: 10,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(users.id, lockedUser.id))
        .run();

      // When: Admin unlocks the user
      const response = await app.inject({
        method: 'POST',
        url: `/api/users/${lockedUser.id}/unlock`,
        headers: { cookie: adminCookie },
      });

      // Then: Response is 204 No Content
      expect(response.statusCode).toBe(204);

      // And: User's lock fields are cleared
      const updatedUser = app.db.select().from(users).where(eq(users.id, lockedUser.id)).get();
      expect(updatedUser?.failedLoginAttempts).toBe(0);
      expect(updatedUser?.lockedUntil).toBeNull();
    });

    it('non-admin user receives 403 when attempting to unlock', async () => {
      // Given: Member user with session
      const { cookie: memberCookie } = await createUserWithSession(
        'member@unlock.com',
        'Member',
        'password123456',
        'member',
      );

      // And: Another user
      const targetUser = await userService.createLocalUser(
        app.db,
        'target@unlock.com',
        'Target',
        'password123456',
        'member',
      );

      // When: Member tries to unlock
      const response = await app.inject({
        method: 'POST',
        url: `/api/users/${targetUser.id}/unlock`,
        headers: { cookie: memberCookie },
      });

      // Then: Response is 403 Forbidden
      expect(response.statusCode).toBe(403);
      const body = JSON.parse(response.body) as ApiErrorResponse;
      expect(body.error.code).toBe('FORBIDDEN');
    });

    it('returns 404 when userId does not exist', async () => {
      // Given: Admin with session
      const { cookie: adminCookie } = await createUserWithSession(
        'admin2@unlock.com',
        'Admin',
        'password123456',
        'admin',
      );

      // When: Attempting to unlock a non-existent user
      const response = await app.inject({
        method: 'POST',
        url: '/api/users/nonexistent-user-id/unlock',
        headers: { cookie: adminCookie },
      });

      // Then: Response is 404
      expect(response.statusCode).toBe(404);
      const body = JSON.parse(response.body) as ApiErrorResponse;
      expect(body.error.code).toBe('NOT_FOUND');
    });

    it('returns 401 without authentication', async () => {
      // Given: A user
      const targetUser = await userService.createLocalUser(
        app.db,
        'noauth@unlock.com',
        'No Auth User',
        'password123456',
        'member',
      );

      // When: Unlock called without session
      const response = await app.inject({
        method: 'POST',
        url: `/api/users/${targetUser.id}/unlock`,
      });

      // Then: Response is 401
      expect(response.statusCode).toBe(401);
    });
  });
});

describe('GET /api/users handler without the authentication hook', () => {
  let app: FastifyInstance;
  let tempDir: string;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(async () => {
    originalEnv = { ...process.env };
    tempDir = mkdtempSync(join(tmpdir(), 'cornerstone-users-bare-test-'));
    process.env.DATABASE_URL = join(tempDir, 'test.db');
    process.env.SECURE_COOKIES = 'false';

    // Same plugins as the app, except the authentication plugin: only the route itself
    // can decide here. request.user stays null, as it does for an unauthenticated request.
    app = Fastify({ logger: false });
    await app.register(configPlugin);
    await app.register(dbPlugin);
    await app.register(errorHandlerPlugin);
    app.decorateRequest('user', null);
    await app.register(userRoutes, { prefix: '/api/users' });
    await app.ready();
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

  it('returns 401 when the request has no user', async () => {
    await userService.createLocalUser(
      app.db,
      'listed@example.com',
      'Listed User',
      'password123456',
      'member',
    );

    const response = await app.inject({ method: 'GET', url: '/api/users' });

    expect(response.statusCode).toBe(401);
    const body = JSON.parse(response.body) as ApiErrorResponse;
    expect(body.error.code).toBe('UNAUTHORIZED');
    expect(response.body).not.toContain('listed@example.com');
  });

  it('returns 401 for a search query without a user', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/users?q=a' });

    expect(response.statusCode).toBe(401);
  });
});
