import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import {
  banUser,
  getUserDetail,
  listUserItems,
  listUserOrders,
  listUserPunishments,
  listUsers,
  revokeEmailVerification,
  unbanUser,
} from '../services/user-management.service';
import {
  adjustWallet,
  getUserWallet,
  listWalletTransactions,
} from '../services/wallet-management.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { UserId } from '../../../utils/ids';

// 用户状态对齐 DB 枚举与 Spec(active/banned);此前误用 'normal' 既不通过类型检查,
// 运行时也会查询 DB 中不存在的状态值导致筛选失效。
const userStatusSchema = t.Union([t.Literal('active'), t.Literal('banned'), t.Literal('all')]);

const userItemStatusSchema = t.Union([
  t.Literal('on_sale'),
  t.Literal('reserved'),
  t.Literal('trading'),
  t.Literal('sold'),
  t.Literal('off_shelf'),
  t.Literal('all'),
]);

const orderRoleSchema = t.Union([t.Literal('buyer'), t.Literal('seller'), t.Literal('all')]);

export const adminUsersRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .get(
    '/users',
    async ({ query }) => {
      const result = await listUsers({
        ...toPageQuery(query),
        ...(query.status === undefined || query.status === 'all' ? {} : { status: query.status }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
      });
      if (!result.ok) return respond(result);
      logger.info('Admin list users endpoint hit');
      return respond(result);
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
    async ({ params }) => {
      const userId = params.user_id as UserId;
      const result = await getUserDetail(userId);
      if (!result.ok) return respond(result);
      logger.info({ userId }, 'Admin get user details endpoint hit');
      return respond(result);
    },
    { params: t.Object({ user_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/users/:user_id/ban',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const userId = params.user_id as UserId;
      const result = await banUser(authenticatedAdmin, userId, body);
      if (!result.ok) return respond(result);
      logger.info({ userId }, 'Admin ban user endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ user_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({ reason: t.String({ minLength: 1 }), duration: t.Integer({ minimum: -1 }) }),
    },
  )
  .post(
    '/users/:user_id/unban',
    async ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const userId = params.user_id as UserId;
      const result = await unbanUser(authenticatedAdmin, userId);
      if (!result.ok) return respond(result);
      logger.info({ userId }, 'Admin unban user endpoint hit');
      return respond(result);
    },
    { params: t.Object({ user_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/users/:user_id/revoke-email-verification',
    async ({ authenticatedAdmin, params }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const userId = params.user_id as UserId;
      const result = await revokeEmailVerification(authenticatedAdmin, userId);
      if (!result.ok) return respond(result);
      logger.info({ userId }, 'Admin revoke email verification endpoint hit');
      return respond(result);
    },
    { params: t.Object({ user_id: t.Numeric({ minimum: 1 }) }) },
  )
  .get(
    '/users/:user_id/punishments',
    async ({ params, query }) => {
      const userId = params.user_id as UserId;
      const result = await listUserPunishments(userId, toPageQuery(query));
      if (!result.ok) return respond(result);
      logger.info({ userId }, 'Admin get user punishments endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ user_id: t.Numeric({ minimum: 1 }) }),
      query: t.Object({
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/users/:user_id/items',
    async ({ params, query }) => {
      const userId = params.user_id as UserId;
      const result = await listUserItems(userId, {
        ...toPageQuery(query),
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
      });
      if (!result.ok) return respond(result);
      logger.info({ userId }, 'Admin get user items endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ user_id: t.Numeric({ minimum: 1 }) }),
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
    async ({ params, query }) => {
      const userId = params.user_id as UserId;
      const result = await listUserOrders(userId, {
        ...toPageQuery(query),
        role: query.role ?? 'all',
      });
      if (!result.ok) return respond(result);
      logger.info({ userId }, 'Admin get user orders endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ user_id: t.Numeric({ minimum: 1 }) }),
      query: t.Object({
        role: t.Optional(orderRoleSchema),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/users/:user_id/wallet',
    async ({ params }) => {
      const userId = params.user_id as UserId;
      const result = await getUserWallet(userId);
      if (!result.ok) return respond(result);
      logger.info({ userId }, 'Admin get user wallet endpoint hit');
      return respond(result);
    },
    { params: t.Object({ user_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/users/:user_id/wallet/adjust',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const userId = params.user_id as UserId;
      const result = await adjustWallet(authenticatedAdmin, userId, body);
      if (!result.ok) return respond(result);
      logger.info({ userId }, 'Admin adjust wallet endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ user_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({
        amount: t.String({ minLength: 1 }),
        reason: t.String({ minLength: 1 }),
      }),
    },
  )
  .get(
    '/users/:user_id/wallet/transactions',
    async ({ params, query }) => {
      const userId = params.user_id as UserId;
      const pageQuery = toPageQuery(query);
      const q: {
        page: number;
        pageSize: number;
        type?: string;
        order_id?: number;
      } = { ...pageQuery };
      if (query.type !== undefined) q.type = query.type;
      if (query.order_id !== undefined) q.order_id = query.order_id;
      const result = await listWalletTransactions(userId, q);
      if (!result.ok) return respond(result);
      logger.info({ userId }, 'Admin list wallet transactions endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ user_id: t.Numeric({ minimum: 1 }) }),
      query: t.Object({
        type: t.Optional(
          t.Union([
            t.Literal('payment_hold'),
            t.Literal('settlement'),
            t.Literal('refund'),
            t.Literal('admin_adjust'),
          ]),
        ),
        order_id: t.Optional(t.Numeric({ minimum: 1 })),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  );
