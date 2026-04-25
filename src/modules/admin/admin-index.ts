import { Elysia, status, t } from 'elysia';

import {
  createAdminAuthPlugin,
  type AuthenticatedAdmin,
  type AdminLoginBody,
  createAdminLoginPayload,
  adminLoginBodySchema,
  loginAdminAndIssueToken,
  logoutAdmin,
} from '../../middleware/auth-admin';
import { authJwtPlugin, type AuthJwtAdapter } from '../../middleware/auth-shared';
import { userStatusSchema } from '../../middleware/auth-user';
import {
  buildApiResponse,
  buildEmptyApiResponse,
  buildErrorResponse,
} from '../../utils/api-response';
import { logger } from '../../utils/logger';
import { createPasswordPolicyPlugin } from '../../middleware/password-policy';
import {
  bootstrapFirstAdmin,
  changeAdminPassword,
  deleteAdmin,
  findAdminProfileById,
  registerAdmin,
} from './services/admin-account.service';
import type { AdminId } from '../../utils/ids';

const protectedAdminApp = new Elysia()
  .use(createAdminAuthPlugin())
  .use(createPasswordPolicyPlugin())
  .get('/test', () => {
    logger.info('Admin test endpoint hit');
    return 'Admin test successful';
  })
  .post(
    '/logout',
    ({
      authenticatedAdmin,
    }: Record<string, unknown> & { authenticatedAdmin?: AuthenticatedAdmin }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const logoutResult = logoutAdmin(authenticatedAdmin);
      logger.info({ username: logoutResult.username }, 'Admin logout successful');
      return buildEmptyApiResponse();
    },
  )
  .get(
    '/profile',
    async ({
      authenticatedAdmin,
    }: Record<string, unknown> & { authenticatedAdmin?: AuthenticatedAdmin }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const profileResult = await findAdminProfileById(authenticatedAdmin.adminId);
      logger.info({ adminId: authenticatedAdmin.adminId }, 'Admin profile query endpoint hit');
      if (profileResult.ok) {
        return buildApiResponse(profileResult.value);
      }
      return status(404, buildErrorResponse('not_found'));
    },
  )
  .post(
    '/change_password',
    async ({
      authenticatedAdmin,
      body,
    }: Record<string, unknown> & {
      authenticatedAdmin?: AuthenticatedAdmin;
      body: {
        old_password: string;
        new_password: string;
      };
    }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }

      const changePasswordResult = await changeAdminPassword(
        authenticatedAdmin,
        body.old_password,
        body.new_password,
      );

      if (!changePasswordResult.ok) {
        if (changePasswordResult.error === 'unauthorized') {
          return status(401, buildErrorResponse('unauthorized'));
        }
        if (changePasswordResult.error === 'invalid_params') {
          return status(400, buildErrorResponse('invalid_params'));
        }
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info({ adminId: authenticatedAdmin.adminId }, 'Admin password change successful');
      return buildEmptyApiResponse();
    },
    {
      passwordPolicy: {
        field: 'new_password',
      },
      body: t.Object({
        old_password: t.String({ minLength: 8 }),
        new_password: t.String({ minLength: 8 }),
      }),
    },
  )
  .post(
    '/bootstrap',
    async ({ body }: { body: AdminLoginBody }) => {
      const bootstrapResult = await bootstrapFirstAdmin(body.username, body.password);

      if (bootstrapResult.ok) {
        logger.info({ username: body.username }, 'First admin account bootstrapped');
        return buildApiResponse(bootstrapResult.value);
      }

      if (bootstrapResult.error === 'conflict') {
        return status(409, buildErrorResponse('conflict'));
      }

      return status(500, buildErrorResponse('internal_error'));
    },
    {
      passwordPolicy: {
        field: 'password',
      },
      body: t.Object({
        username: t.String({ minLength: 1 }),
        password: t.String({ minLength: 8 }),
      }),
    },
  )
  .post(
    '/register',
    async ({ body }: { body: AdminLoginBody }) => {
      const registraionResult = await registerAdmin(body.username, body.password);
      if (!registraionResult.ok) {
        if (registraionResult.error === 'conflict') {
          return status(409, buildErrorResponse('conflict'));
        }
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info({ username: body.username }, 'Admin registered successfully');
      return buildApiResponse(registraionResult.value);
    },
    {
      passwordPolicy: {
        field: 'password',
      },
      body: t.Object({
        username: t.String({ minLength: 1 }),
        password: t.String({ minLength: 8 }),
      }),
    },
  )
  .post(
    '/:admin_id/delete',
    async ({
      authenticatedAdmin,
      params,
    }: Record<string, unknown> & {
      authenticatedAdmin?: AuthenticatedAdmin;
      params: { admin_id: number };
    }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }

      const targetId = params.admin_id as AdminId;
      const deleteResult = await deleteAdmin(authenticatedAdmin, targetId);

      if (!deleteResult.ok) {
        if (deleteResult.error === 'not_found') {
          return status(404, buildErrorResponse('not_found'));
        }
        if (deleteResult.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info({ targetAdminId: targetId }, 'Admin deleted successfully');
      return buildEmptyApiResponse();
    },
    {
      params: t.Object({
        admin_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .get(
    '/users',
    ({
      query,
    }: {
      query: {
        status?: 'active' | 'banned';
        keyword?: string;
        page?: number;
        pageSize?: number;
      };
    }) => {
      void query;
      // TODO: Implement admin user list query.
      logger.info('Admin list users endpoint hit');
    },
    {
      query: t.Object({
        status: t.Optional(userStatusSchema),
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/users/:user_id',
    ({ params }: { params: { user_id: number } }) => {
      void params;
      // TODO: Implement admin user detail query.
      logger.info('Admin get user details endpoint hit');
    },
    {
      params: t.Object({
        user_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .post(
    '/users/:user_id/ban',
    ({ params }: { params: { user_id: number } }) => {
      void params;
      // TODO: Implement user ban action.
      logger.info('Admin ban user endpoint hit');
    },
    {
      params: t.Object({
        user_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .post(
    '/users/:user_id/unban',
    ({ params }: { params: { user_id: number } }) => {
      void params;
      // TODO: Implement user unban action.
      logger.info('Admin unban user endpoint hit');
    },
    {
      params: t.Object({
        user_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .get(
    '/users/:user_id/punishments',
    ({
      params,
      query,
    }: {
      params: { user_id: number };
      query: {
        page?: number;
        pageSize?: number;
      };
    }) => {
      void params;
      void query;
      // TODO: Implement user punishment list query.
      logger.info('Admin get user punishments endpoint hit');
    },
    {
      params: t.Object({
        user_id: t.Numeric({ minimum: 1 }),
      }),
      query: t.Object({
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/users/:user_id/items',
    ({
      params,
      query,
    }: {
      params: { user_id: number };
      query: {
        status?: string;
        keyword?: string;
        page?: number;
        pageSize?: number;
      };
    }) => {
      void params;
      void query;
      // TODO: Implement user item list query.
      logger.info('Admin get user items endpoint hit');
    },
    {
      params: t.Object({
        user_id: t.Numeric({ minimum: 1 }),
      }),
      query: t.Object({
        status: t.Optional(t.String()), // TODO: Define item status schema
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/users/:user_id/orders',
    ({
      params,
      query,
    }: {
      params: { user_id: number };
      query: {
        role?: string;
        page?: number;
        pageSize?: number;
      };
    }) => {
      void params;
      void query;
      // TODO: Implement user order list query.
      logger.info('Admin get user orders endpoint hit');
    },
    {
      params: t.Object({
        user_id: t.Numeric({ minimum: 1 }),
      }),
      query: t.Object({
        role: t.Optional(t.String()), // TODO: Define order role schema
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/items',
    ({
      query,
    }: {
      query: {
        status?: string;
        keyword?: string;
        page?: number;
        pageSize?: number;
      };
    }) => {
      void query;
      // TODO: Implement admin item list query.
      logger.info('Admin list items endpoint hit');
    },
    {
      query: t.Object({
        status: t.Optional(t.String()), // TODO: Define item status schema
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/items/:item_id',
    ({ params }: { params: { item_id: number } }) => {
      void params;
      // TODO: Implement item detail query.
      logger.info('Admin get item details endpoint hit');
    },
    {
      params: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .post(
    'items/:item_id/review',
    ({
      params,
      body,
    }: {
      params: { item_id: number };
      body: {
        action: 'approve' | 'reject';
        reason?: string;
      };
    }) => {
      void params;
      void body;
      // TODO: Implement item review action.
      logger.info('Admin review item endpoint hit');
    },
    {
      params: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
      body: t.Object({
        action: t.Enum({
          approve: 'approve',
          reject: 'reject',
        }),
        reason: t.Optional(t.String()),
      }),
    },
  )
  .post(
    '/items/:item_id/off_shelf',
    ({ params, body }: { params: { item_id: number }; body: { reason?: string } }) => {
      void params;
      void body;
      // TODO: Implement item off-shelf action.
      logger.info('Admin take item off shelf endpoint hit');
    },
    {
      params: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
      body: t.Object({
        reason: t.Optional(t.String()),
      }),
    },
  )
  .post(
    '/items/:item_id/restore',
    ({ params }: { params: { item_id: number } }) => {
      void params;
      // TODO: Implement item restore action.
      logger.info('Admin restore item endpoint hit');
    },
    {
      params: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .get(
    '/orders',
    ({
      query,
    }: {
      query: {
        status?: string;
        page?: number;
        pageSize?: number;
      };
    }) => {
      void query;
      // TODO: Implement admin order list query.
      logger.info('Admin list orders endpoint hit');
    },
    {
      query: t.Object({
        status: t.Optional(t.String()), // TODO: Define order status schema
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/orders/:order_id',
    ({ params }: { params: { order_id: number } }) => {
      void params;
      // TODO: Implement order detail query.
      logger.info('Admin get order details endpoint hit');
    },
    {
      params: t.Object({
        order_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .post(
    '/orders/:order_id/close',
    ({ params, body }: { params: { order_id: number }; body: { reason?: string } }) => {
      void params;
      void body;
      // TODO: Implement order close action.
      logger.info('Admin close order endpoint hit');
    },
    {
      params: t.Object({
        order_id: t.Numeric({ minimum: 1 }),
      }),
      body: t.Object({
        reason: t.Optional(t.String()),
      }),
    },
  );

const adminApp = new Elysia({ prefix: '/admin' })
  .use(authJwtPlugin)
  .post(
    '/login',
    async ({ body, authJwt }: { body: AdminLoginBody; authJwt: AuthJwtAdapter }) => {
      const { username, password } = body;
      const tokenResult = await loginAdminAndIssueToken(username, password, authJwt);
      if (!tokenResult.ok) {
        logger.warn({ username }, 'Admin login failed: Invalid credentials');
        return status(401, buildErrorResponse('unauthorized'));
      }
      logger.info({ username }, 'Admin login successful');
      return buildApiResponse(createAdminLoginPayload(tokenResult.value));
    },
    {
      body: adminLoginBodySchema,
    },
  )
  .use(protectedAdminApp);

export default adminApp;
