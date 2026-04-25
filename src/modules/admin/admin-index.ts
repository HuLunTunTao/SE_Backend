import { Elysia, status, t, type ElysiaCustomStatusResponse } from 'elysia';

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
  type ErrorResponse,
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
import {
  banUser,
  getUserDetail,
  listUserItems,
  listUserOrders,
  listUserPunishments,
  listUsers,
  unbanUser,
} from './services/user-management.service';
import {
  getItemDetailForAdmin,
  listItemsForAdmin,
  offShelfItem,
  restoreItem,
  reviewItem,
} from './services/item-moderation.service';
import {
  closeOrder,
  getOrderDetailForAdmin,
  listOrdersForAdmin,
} from './services/order-management.service';
import { listOperationLogs, type OperationAction } from './services/operation-log.service';
import type { AdminId, ItemId, OrderId, UserId } from '../../utils/ids';
import type { ItemStatus, OperationTargetType, OrderRole, OrderStatus, UserStatus } from './dto';
import { normalizePageQuery, type PageQuery } from '../../utils/pagination';

interface RoutePageQuery {
  page?: number;
  pageSize?: number;
  page_size?: number;
}

function toPageQuery(query: RoutePageQuery): PageQuery {
  return normalizePageQuery({
    ...(query.page === undefined ? {} : { page: query.page }),
    ...(query.pageSize === undefined && query.page_size === undefined
      ? {}
      : { pageSize: query.pageSize ?? query.page_size }),
  });
}

type CommonServiceErrorResponse =
  | ElysiaCustomStatusResponse<404, ErrorResponse<404, 'not_found'>>
  | ElysiaCustomStatusResponse<409, ErrorResponse<409, 'conflict'>>
  | ElysiaCustomStatusResponse<500, ErrorResponse<500, 'internal_error'>>;

function buildServiceErrorResponse(
  error: 'not_found' | 'conflict' | 'internal_error',
): CommonServiceErrorResponse {
  switch (error) {
    case 'not_found':
      return status(404, buildErrorResponse('not_found'));
    case 'conflict':
      return status(409, buildErrorResponse('conflict'));
    case 'internal_error':
      return status(500, buildErrorResponse('internal_error'));
  }
}

const itemStatusSchema = t.Union([
  t.Literal('on_sale'),
  t.Literal('trading'),
  t.Literal('sold'),
  t.Literal('off_shelf'),
  t.Literal('pending_review'),
  t.Literal('rejected'),
  t.Literal('all'),
]);

const userItemStatusSchema = t.Union([
  t.Literal('on_sale'),
  t.Literal('trading'),
  t.Literal('sold'),
  t.Literal('off_shelf'),
  t.Literal('all'),
]);

const orderStatusSchema = t.Union([
  t.Literal('pending'),
  t.Literal('trading'),
  t.Literal('completed'),
  t.Literal('closed'),
  t.Literal('all'),
]);

const orderRoleSchema = t.Union([t.Literal('buyer'), t.Literal('seller'), t.Literal('all')]);

const operationActionSchema = t.Union([
  t.Literal('user_ban'),
  t.Literal('user_unban'),
  t.Literal('item_review'),
  t.Literal('item_off_shelf'),
  t.Literal('item_restore'),
  t.Literal('order_close'),
  t.Literal('admin_register'),
  t.Literal('admin_delete'),
]);

const operationTargetTypeSchema = t.Union([
  t.Literal('admin'),
  t.Literal('user'),
  t.Literal('item'),
  t.Literal('order'),
  t.Literal('all'),
]);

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
    async ({
      query,
    }: {
      query: RoutePageQuery & {
        status?: UserStatus;
        keyword?: string;
      };
    }) => {
      const usersResult = await listUsers({
        ...toPageQuery(query),
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
      });

      if (!usersResult.ok) {
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info('Admin list users endpoint hit');
      return buildApiResponse(usersResult.value);
    },
    {
      query: t.Object({
        status: t.Optional(userStatusSchema),
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/users/:user_id',
    async ({ params }: { params: { user_id: number } }) => {
      const userId = params.user_id as UserId;
      const userResult = await getUserDetail(userId);

      if (!userResult.ok) {
        return buildServiceErrorResponse(userResult.error);
      }
      logger.info({ userId }, 'Admin get user details endpoint hit');
      return buildApiResponse(userResult.value);
    },
    {
      params: t.Object({
        user_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .post(
    '/users/:user_id/ban',
    async ({
      authenticatedAdmin,
      params,
      body,
    }: Record<string, unknown> & {
      authenticatedAdmin?: AuthenticatedAdmin;
      params: { user_id: number };
      body: {
        reason: string;
        duration: number;
      };
    }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }

      const userId = params.user_id as UserId;
      const banResult = await banUser(authenticatedAdmin, userId, body);

      if (!banResult.ok) {
        return buildServiceErrorResponse(banResult.error);
      }
      logger.info({ userId }, 'Admin ban user endpoint hit');
      return buildApiResponse(banResult.value);
    },
    {
      params: t.Object({
        user_id: t.Numeric({ minimum: 1 }),
      }),
      body: t.Object({
        reason: t.String({ minLength: 1 }),
        duration: t.Integer({ minimum: -1 }),
      }),
    },
  )
  .post(
    '/users/:user_id/unban',
    async ({
      authenticatedAdmin,
      params,
    }: Record<string, unknown> & {
      authenticatedAdmin?: AuthenticatedAdmin;
      params: { user_id: number };
    }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }

      const userId = params.user_id as UserId;
      const unbanResult = await unbanUser(authenticatedAdmin, userId);

      if (!unbanResult.ok) {
        return buildServiceErrorResponse(unbanResult.error);
      }
      logger.info({ userId }, 'Admin unban user endpoint hit');
      return buildApiResponse(unbanResult.value);
    },
    {
      params: t.Object({
        user_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .get(
    '/users/:user_id/punishments',
    async ({ params, query }: { params: { user_id: number }; query: RoutePageQuery }) => {
      const userId = params.user_id as UserId;
      const punishmentsResult = await listUserPunishments(userId, toPageQuery(query));

      if (!punishmentsResult.ok) {
        return buildServiceErrorResponse(punishmentsResult.error);
      }
      logger.info({ userId }, 'Admin get user punishments endpoint hit');
      return buildApiResponse(punishmentsResult.value);
    },
    {
      params: t.Object({
        user_id: t.Numeric({ minimum: 1 }),
      }),
      query: t.Object({
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/users/:user_id/items',
    async ({
      params,
      query,
    }: {
      params: { user_id: number };
      query: RoutePageQuery & {
        status?: ItemStatus | 'all';
        keyword?: string;
      };
    }) => {
      const userId = params.user_id as UserId;
      const itemsResult = await listUserItems(userId, {
        ...toPageQuery(query),
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
      });

      if (!itemsResult.ok) {
        return buildServiceErrorResponse(itemsResult.error);
      }
      logger.info({ userId }, 'Admin get user items endpoint hit');
      return buildApiResponse(itemsResult.value);
    },
    {
      params: t.Object({
        user_id: t.Numeric({ minimum: 1 }),
      }),
      query: t.Object({
        status: t.Optional(userItemStatusSchema),
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/users/:user_id/orders',
    async ({
      params,
      query,
    }: {
      params: { user_id: number };
      query: RoutePageQuery & {
        role?: OrderRole | 'all';
      };
    }) => {
      const userId = params.user_id as UserId;
      const ordersResult = await listUserOrders(userId, {
        ...toPageQuery(query),
        role: query.role ?? 'all',
      });

      if (!ordersResult.ok) {
        return buildServiceErrorResponse(ordersResult.error);
      }
      logger.info({ userId }, 'Admin get user orders endpoint hit');
      return buildApiResponse(ordersResult.value);
    },
    {
      params: t.Object({
        user_id: t.Numeric({ minimum: 1 }),
      }),
      query: t.Object({
        role: t.Optional(orderRoleSchema),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/items',
    async ({
      query,
    }: {
      query: RoutePageQuery & {
        status?: ItemStatus | 'all';
        category?: string;
        keyword?: string;
      };
    }) => {
      const itemsResult = await listItemsForAdmin({
        ...toPageQuery(query),
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.category === undefined ? {} : { category: query.category }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
      });

      if (!itemsResult.ok) {
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info('Admin list items endpoint hit');
      return buildApiResponse(itemsResult.value);
    },
    {
      query: t.Object({
        status: t.Optional(itemStatusSchema),
        category: t.Optional(t.String()),
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/items/:item_id',
    async ({ params }: { params: { item_id: number } }) => {
      const itemId = params.item_id as ItemId;
      const itemResult = await getItemDetailForAdmin(itemId);

      if (!itemResult.ok) {
        return buildServiceErrorResponse(itemResult.error);
      }
      logger.info({ itemId }, 'Admin get item details endpoint hit');
      return buildApiResponse(itemResult.value);
    },
    {
      params: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .post(
    '/items/:item_id/review',
    async ({
      authenticatedAdmin,
      params,
      body,
    }: Record<string, unknown> & {
      authenticatedAdmin?: AuthenticatedAdmin;
      params: { item_id: number };
      body: {
        action: 'approve' | 'reject';
        reason?: string;
      };
    }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }

      const itemId = params.item_id as ItemId;
      const reviewResult = await reviewItem(authenticatedAdmin, itemId, body);

      if (!reviewResult.ok) {
        return buildServiceErrorResponse(reviewResult.error);
      }
      logger.info({ itemId, action: body.action }, 'Admin review item endpoint hit');
      return buildEmptyApiResponse();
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
    async ({
      authenticatedAdmin,
      params,
      body,
    }: Record<string, unknown> & {
      authenticatedAdmin?: AuthenticatedAdmin;
      params: { item_id: number };
      body: { reason?: string };
    }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }

      const itemId = params.item_id as ItemId;
      const offShelfResult = await offShelfItem(authenticatedAdmin, itemId, body);

      if (!offShelfResult.ok) {
        return buildServiceErrorResponse(offShelfResult.error);
      }
      logger.info({ itemId }, 'Admin take item off shelf endpoint hit');
      return buildEmptyApiResponse();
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
    async ({
      authenticatedAdmin,
      params,
    }: Record<string, unknown> & {
      authenticatedAdmin?: AuthenticatedAdmin;
      params: { item_id: number };
    }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }

      const itemId = params.item_id as ItemId;
      const restoreResult = await restoreItem(authenticatedAdmin, itemId);

      if (!restoreResult.ok) {
        return buildServiceErrorResponse(restoreResult.error);
      }
      logger.info({ itemId }, 'Admin restore item endpoint hit');
      return buildEmptyApiResponse();
    },
    {
      params: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .get(
    '/orders',
    async ({
      query,
    }: {
      query: RoutePageQuery & {
        status?: OrderStatus | 'all';
        keyword?: string;
      };
    }) => {
      const ordersResult = await listOrdersForAdmin({
        ...toPageQuery(query),
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
      });

      if (!ordersResult.ok) {
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info('Admin list orders endpoint hit');
      return buildApiResponse(ordersResult.value);
    },
    {
      query: t.Object({
        status: t.Optional(orderStatusSchema),
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/orders/:order_id',
    async ({ params }: { params: { order_id: number } }) => {
      const orderId = params.order_id as OrderId;
      const orderResult = await getOrderDetailForAdmin(orderId);

      if (!orderResult.ok) {
        return buildServiceErrorResponse(orderResult.error);
      }
      logger.info({ orderId }, 'Admin get order details endpoint hit');
      return buildApiResponse(orderResult.value);
    },
    {
      params: t.Object({
        order_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .post(
    '/orders/:order_id/close',
    async ({
      authenticatedAdmin,
      params,
      body,
    }: Record<string, unknown> & {
      authenticatedAdmin?: AuthenticatedAdmin;
      params: { order_id: number };
      body: { reason: string };
    }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }

      const orderId = params.order_id as OrderId;
      const closeResult = await closeOrder(authenticatedAdmin, orderId, body);

      if (!closeResult.ok) {
        return buildServiceErrorResponse(closeResult.error);
      }
      logger.info({ orderId }, 'Admin close order endpoint hit');
      return buildEmptyApiResponse();
    },
    {
      params: t.Object({
        order_id: t.Numeric({ minimum: 1 }),
      }),
      body: t.Object({
        reason: t.String({ minLength: 1 }),
      }),
    },
  )
  .get(
    '/operation_logs',
    async ({
      query,
    }: {
      query: RoutePageQuery & {
        action?: OperationAction;
        target_type?: OperationTargetType | 'all';
      };
    }) => {
      const logsResult = await listOperationLogs({
        ...toPageQuery(query),
        ...(query.action === undefined ? {} : { action: query.action }),
        ...(query.target_type === undefined ? {} : { targetType: query.target_type }),
      });

      if (!logsResult.ok) {
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info('Admin list operation logs endpoint hit');
      return buildApiResponse(logsResult.value);
    },
    {
      query: t.Object({
        action: t.Optional(operationActionSchema),
        target_type: t.Optional(operationTargetTypeSchema),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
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
