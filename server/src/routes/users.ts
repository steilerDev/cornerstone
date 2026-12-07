import type { FastifyInstance } from 'fastify';
import {
  AppError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../errors/AppError.js';
import * as userService from '../services/userService.js';
import * as sessionService from '../services/sessionService.js';
import { requireRole } from '../plugins/auth.js';

export { NotFoundError };

// JSON schema for PATCH /api/users/me (update display name)
const updateDisplayNameSchema = {
  body: {
    type: 'object',
    required: ['displayName'],
    properties: {
      displayName: { type: 'string', minLength: 1, maxLength: 100 },
    },
    additionalProperties: false,
  },
};

// JSON schema for POST /api/users/me/password (change password)
const changePasswordSchema = {
  body: {
    type: 'object',
    required: ['currentPassword', 'newPassword'],
    properties: {
      currentPassword: { type: 'string' },
      newPassword: { type: 'string', minLength: 12 },
    },
    additionalProperties: false,
  },
};

// JSON schema for GET /api/users (list users with optional search)
const listUsersSchema = {
  querystring: {
    type: 'object',
    properties: {
      q: { type: 'string' },
    },
    additionalProperties: false,
  },
};

// JSON schema for POST /api/users (admin: create local or SSO-only user)
const createUserSchema = {
  body: {
    type: 'object',
    required: ['email', 'displayName', 'role'],
    properties: {
      email: { type: 'string', format: 'email', maxLength: 255 },
      displayName: { type: 'string', minLength: 1, maxLength: 100 },
      password: { type: 'string', minLength: 12, maxLength: 255 },
      role: { type: 'string', enum: ['admin', 'member'] },
      authProvider: { type: 'string', enum: ['local', 'oidc'] },
    },
    additionalProperties: false,
  },
};

// JSON schema for PATCH /api/users/:id (admin update user)
const adminUpdateUserSchema = {
  body: {
    type: 'object',
    properties: {
      displayName: { type: 'string', minLength: 1, maxLength: 100 },
      email: { type: 'string', format: 'email' },
      role: { type: 'string', enum: ['admin', 'member'] },
    },
    additionalProperties: false,
    minProperties: 1,
  },
  params: {
    type: 'object',
    required: ['id'],
    properties: {
      id: { type: 'string' },
    },
  },
};

export default async function userRoutes(fastify: FastifyInstance) {
  /**
   * GET /api/users/me
   *
   * Returns the full profile of the currently authenticated user.
   * Requires authentication.
   */
  fastify.get('/me', async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError('Authentication required');
    }

    return reply.status(200).send(userService.toUserResponse(request.user));
  });

  /**
   * PATCH /api/users/me
   *
   * Updates the current user's display name.
   * Requires authentication.
   */
  fastify.patch('/me', { schema: updateDisplayNameSchema }, async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError('Authentication required');
    }

    const { displayName } = request.body as { displayName: string };

    const updatedUser = userService.updateDisplayName(fastify.db, request.user.id, displayName);

    return reply.status(200).send(userService.toUserResponse(updatedUser));
  });

  /**
   * POST /api/users/me/password
   *
   * Changes the current user's password (local auth users only).
   * OIDC users receive 403 FORBIDDEN.
   * Requires authentication.
   */
  fastify.post(
    '/me/password',
    { schema: changePasswordSchema, config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      if (!request.user) {
        throw new UnauthorizedError('Authentication required');
      }

      // OIDC users cannot change password
      if (request.user.authProvider === 'oidc') {
        throw new ForbiddenError('OIDC users manage credentials through their identity provider');
      }

      const { currentPassword, newPassword } = request.body as {
        currentPassword: string;
        newPassword: string;
      };

      // Verify current password
      if (!request.user.passwordHash) {
        throw new AppError('INVALID_CREDENTIALS', 401, 'Current password is incorrect');
      }

      const passwordValid = await userService.verifyPassword(
        request.user.passwordHash,
        currentPassword,
      );

      if (!passwordValid) {
        throw new AppError('INVALID_CREDENTIALS', 401, 'Current password is incorrect');
      }

      // Hash new password and update
      const newPasswordHash = await userService.hashPassword(newPassword);
      userService.updatePassword(fastify.db, request.user.id, newPasswordHash);

      return reply.status(204).send();
    },
  );

  /**
   * POST /api/users
   *
   * Create a user (admin only). `authProvider` 'local' (default) requires `password`
   * (12-255 chars); 'oidc' creates an SSO-only account with no password and requires
   * OIDC to be enabled.
   */
  fastify.post(
    '/',
    { schema: createUserSchema, preHandler: requireRole('admin') },
    async (request, reply) => {
      const {
        email,
        displayName,
        password,
        role,
        authProvider = 'local',
      } = request.body as {
        email: string;
        displayName: string;
        password?: string;
        role: 'admin' | 'member';
        authProvider?: 'local' | 'oidc';
      };

      let localPassword: string | undefined;
      if (authProvider === 'oidc') {
        if (password !== undefined) {
          throw new ValidationError('A password cannot be set for an SSO-only account', {
            field: 'password',
          });
        }
        if (!fastify.config.oidcEnabled) {
          throw new AppError('OIDC_NOT_CONFIGURED', 400, 'OIDC is not configured');
        }
      } else {
        if (password === undefined) {
          throw new ValidationError('Password is required', { field: 'password' });
        }
        localPassword = password;
      }

      // Check if email is already in use
      const existingUser = userService.findByEmail(fastify.db, email);
      if (existingUser) {
        throw new AppError('CONFLICT', 409, 'Email already in use', { email });
      }

      const createdUser =
        localPassword === undefined
          ? userService.createSsoOnlyUser(fastify.db, email, displayName, role)
          : await userService.createLocalUser(fastify.db, email, displayName, localPassword, role);

      request.log.info({ userId: createdUser.id, authProvider }, 'User created by admin');

      return reply.status(201).send({ user: userService.toUserResponse(createdUser) });
    },
  );

  /**
   * GET /api/users
   *
   * List all users (all authenticated users).
   * Supports optional ?q=search query parameter for case-insensitive search on email/displayName.
   * Admin callers also get `lockedUntil` per row (#2219); members never do.
   */
  fastify.get('/', { schema: listUsersSchema }, async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError();
    }

    const { q } = request.query as { q?: string };

    const userRows = userService.listUsers(fastify.db, q);
    const isAdmin = request.user?.role === 'admin';
    const users = userRows.map((row) => userService.toUserListItem(row, isAdmin));

    return reply.status(200).send({ users });
  });

  /**
   * PATCH /api/users/:id
   *
   * Update a user's role, displayName, or email (admin only).
   * Enforces LAST_ADMIN check when changing role from admin to member.
   * Enforces email uniqueness.
   */
  fastify.patch(
    '/:id',
    { schema: adminUpdateUserSchema, preHandler: requireRole('admin') },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const updates = request.body as {
        displayName?: string;
        email?: string;
        role?: 'admin' | 'member';
      };

      // Find user first to check if it exists
      const user = userService.findById(fastify.db, id);
      if (!user) {
        throw new NotFoundError('User not found');
      }

      // LAST_ADMIN check: if changing role from admin to member
      if (updates.role === 'member' && user.role === 'admin') {
        const activeAdminCount = userService.countActiveAdmins(fastify.db);
        if (activeAdminCount <= 1) {
          throw new AppError(
            'LAST_ADMIN',
            409,
            'Cannot change role: at least one admin must remain',
          );
        }
      }

      // Update the user (will throw ConflictError if email is taken)
      const updatedUser = userService.updateUserById(fastify.db, id, updates);

      return reply.status(200).send(userService.toUserResponse(updatedUser));
    },
  );

  /**
   * DELETE /api/users/:id
   *
   * Soft-delete (deactivate) a user account (admin only).
   * Admins cannot deactivate themselves.
   * Cannot deactivate the last remaining admin.
   * Invalidates all user sessions immediately.
   */
  fastify.delete('/:id', { preHandler: requireRole('admin') }, async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError('Authentication required');
    }

    const { id } = request.params as { id: string };

    // Find user first to check if it exists
    const user = userService.findById(fastify.db, id);
    if (!user) {
      throw new NotFoundError('User not found');
    }

    // SELF_DEACTIVATION check: admin cannot deactivate themselves
    if (request.user.id === id) {
      throw new AppError('SELF_DEACTIVATION', 409, 'You cannot deactivate your own account');
    }

    // LAST_ADMIN check: cannot deactivate the last active admin
    if (user.role === 'admin' && !user.deactivatedAt) {
      const activeAdminCount = userService.countActiveAdmins(fastify.db);
      if (activeAdminCount <= 1) {
        throw new AppError('LAST_ADMIN', 409, 'Cannot deactivate the last remaining admin');
      }
    }

    // Deactivate the user
    userService.deactivateUser(fastify.db, id);

    // Invalidate all sessions for this user
    sessionService.destroyUserSessions(fastify.db, id);

    return reply.status(204).send();
  });

  /**
   * POST /api/users/:id/unlock
   * Admin-only: unlocks a locked user account.
   */
  fastify.post('/:id/unlock', { preHandler: requireRole('admin') }, async (request, reply) => {
    if (!request.user) {
      throw new UnauthorizedError('Authentication required');
    }

    const { id } = request.params as { id: string };
    const user = userService.findById(fastify.db, id);
    if (!user) {
      throw new NotFoundError('User not found');
    }

    userService.unlockUser(fastify.db, id);
    return reply.status(204).send();
  });
}
