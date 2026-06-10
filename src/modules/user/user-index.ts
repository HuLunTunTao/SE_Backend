import { Elysia, status, t } from 'elysia';

import { APP_ENV, DEV_AUTH_CONFIG } from '../../config/env';
import { authJwtPlugin } from '../../middleware/auth-shared';
import {
  createUserAuthPlugin,
  createUserLoginPayload,
  devLoginBodySchema,
  loginDevUserAndIssueToken,
  loginUserAndIssueToken,
  logoutUser,
  userLoginBodySchema,
} from '../../middleware/auth-user';
import {
  buildApiResponse,
  buildEmptyApiResponse,
  buildErrorResponse,
  buildServiceErrorResponse,
} from '../../utils/api-response';
import { logger } from '../../utils/logger';
import { normalizePageQuery, type PageQuery } from '../../utils/pagination';
import type { AppealId, ConversationId, ImageId, ItemId, OrderId } from '../../utils/ids';
import { getUserProfile, updateUserProfile } from './services/user-account.service';
import { browseItems, getItemDetailForBuyer } from './services/item-browse.service';
import {
  publishItem,
  listMyItems,
  getMyItemDetail,
  editItem,
  offShelfMyItem,
  restoreMyItem,
} from './services/item-management.service';
import {
  createOrder,
  listMyOrders,
  getMyOrderDetail,
  confirmOrderBySeller,
  cancelOrder,
  completeOrderByBuyer,
} from './services/order.service';
import { payOrder } from './services/payment.service';
import { sendVerificationCode, verifyEmailCode } from './services/email-verification.service';
import {
  claimApprovedVerificationAppeal,
  getLatestVerificationAppeal,
  getMyVerificationAppeal,
  submitVerificationAppeal,
} from './services/verification-appeal.service';
import { submitItemReport } from './services/item-report.service';
import { getSellerStatistics } from './services/seller-statistics.service';
import { getWalletBalance } from './services/wallet.service';
import {
  startConversation,
  listConversations,
  getConversation,
  markRead,
} from './services/chat/conversation.service';
import { sendMessage, listMessages } from './services/chat/message.service';
import type {
  ItemBrowseSort,
  ItemTradeLocation,
  MyItemStatusFilter,
  MyOrderRoleFilter,
  MyOrderStatusFilter,
} from './dto';

// ─── 公共 schema ─────────────────────────────────────────────────────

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

const itemConditionSchema = t.Union([
  t.Literal('brand_new'),
  t.Literal('cosmetic_damage'),
  t.Literal('partial_function_loss'),
  t.Literal('not_working'),
  t.Literal('other'),
]);

const itemBrowseSortSchema = t.Union([
  t.Literal('newest'),
  t.Literal('price_asc'),
  t.Literal('price_desc'),
]);

const itemTradeLocationValues = [
  'east_campus',
  'west_campus',
  'online',
  'peili',
  'yantai',
  'sanya',
  'other',
] as const;

const parseTradeLocations = (value: string | undefined): ItemTradeLocation[] | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const locations = value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry): entry is ItemTradeLocation =>
      itemTradeLocationValues.includes(entry as ItemTradeLocation),
    );
  return locations.length === 0 ? undefined : locations;
};

const myItemStatusSchema = t.Union([
  t.Literal('pending_review'),
  t.Literal('on_sale'),
  t.Literal('trading'),
  t.Literal('sold'),
  t.Literal('off_shelf'),
  t.Literal('rejected'),
  t.Literal('all'),
]);

const myOrderRoleSchema = t.Union([t.Literal('buyer'), t.Literal('seller'), t.Literal('all')]);

const myOrderStatusSchema = t.Union([
  t.Literal('pending_payment'),
  t.Literal('escrowed'),
  t.Literal('shipped'),
  t.Literal('disputed'),
  t.Literal('completed'),
  t.Literal('cancelled'),
  t.Literal('refunded'),
  t.Literal('closed'),
  t.Literal('all'),
]);

const publishItemBodySchema = t.Object({
  name: t.String({ minLength: 1, maxLength: 80 }),
  category: t.String({ minLength: 1, maxLength: 32 }),
  condition: itemConditionSchema,
  price: t.Number({ minimum: 0 }),
  description: t.String({ minLength: 1, maxLength: 2000 }),
  image_ids: t.Array(t.Number({ minimum: 1 }), { minItems: 1, maxItems: 9 }),
});

const emailSendCodeBodySchema = t.Object({
  email: t.String({ maxLength: 254 }),
});

const emailVerifyBodySchema = t.Object({
  email: t.String({ maxLength: 254 }),
  code: t.String({ pattern: '^[0-9]{6}$' }),
});

const appealBodySchema = t.Object({
  email: t.String({ minLength: 5, maxLength: 254 }),
  description: t.String({ minLength: 10, maxLength: 1000 }),
  evidence_image_ids: t.Array(t.Number({ minimum: 1 }), { minItems: 1, maxItems: 5 }),
});

const editItemBodySchema = t.Object({
  name: t.Optional(t.String({ minLength: 1, maxLength: 80 })),
  category: t.Optional(t.String({ minLength: 1, maxLength: 32 })),
  condition: t.Optional(itemConditionSchema),
  price: t.Optional(t.Number({ minimum: 0 })),
  description: t.Optional(t.String({ minLength: 1, maxLength: 2000 })),
  image_ids: t.Optional(t.Array(t.Number({ minimum: 1 }), { minItems: 1, maxItems: 9 })),
});

// ─── 鉴权后的路由 ────────────────────────────────────────────────────

const protectedUserApp = new Elysia()
  .use(createUserAuthPlugin())
  .post('/logout', ({ authenticatedUser }) => {
    if (authenticatedUser === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const result = logoutUser(authenticatedUser);
    logger.info({ userId: result.userId }, 'User logout successful');
    return buildEmptyApiResponse();
  })

  // ─── 2.7.1 资料 ────────────────────────────────────────────────────
  .get('/profile', async ({ authenticatedUser }) => {
    if (authenticatedUser === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const result = await getUserProfile(authenticatedUser.userId);
    if (!result.ok) {
      return buildServiceErrorResponse(result.error);
    }
    logger.info({ userId: authenticatedUser.userId }, 'User profile query endpoint hit');
    return buildApiResponse(result.value);
  })
  .post(
    '/profile/update',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await updateUserProfile(authenticatedUser, body);
      if (!result.ok) {
        if (result.error === 'invalid_params') {
          return status(400, buildErrorResponse('invalid_params'));
        }
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ userId: authenticatedUser.userId }, 'User profile update endpoint hit');
      return buildApiResponse(result.value, '资料已更新');
    },
    {
      body: t.Object({
        nickname: t.Optional(t.String({ minLength: 1, maxLength: 32 })),
        avatar_image_id: t.Optional(t.Union([t.Number({ minimum: 1 }), t.Null()])),
        contact: t.Optional(t.Union([t.String(), t.Null()])),
      }),
    },
  )

  // ─── 2.7.1.1 邮箱认证（@cau.edu.cn）────────────────────────────────
  .post(
    '/email/send-code',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await sendVerificationCode(authenticatedUser, body.email);
      if (!result.ok) {
        if (
          result.error === 'email_required' ||
          result.error === 'email_domain_not_allowed' ||
          result.error === 'email_identity_format_not_allowed'
        ) {
          return status(400, buildErrorResponse(result.error));
        }
        if (
          result.error === 'email_already_verified' ||
          result.error === 'email_already_bound' ||
          result.error === 'email_rate_limited'
        ) {
          return status(409, buildErrorResponse(result.error));
        }
        if (result.error === 'email_send_failed') {
          return status(500, buildErrorResponse(result.error));
        }
        if (result.error === 'invalid_params') {
          return status(400, buildErrorResponse('invalid_params'));
        }
        if (result.error === 'not_found') {
          return status(404, buildErrorResponse('not_found'));
        }
        if (result.error === 'conflict') {
          return status(409, buildErrorResponse('conflict'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ userId: authenticatedUser.userId }, 'Email send-code endpoint hit');
      return buildApiResponse(result.value, '验证码已发送');
    },
    { body: emailSendCodeBodySchema },
  )
  .post(
    '/email/verify',
    async ({ authenticatedUser, body, authJwt }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await verifyEmailCode(authenticatedUser, body.email, body.code, authJwt);
      if (!result.ok) {
        if (
          result.error === 'invalid_params' ||
          result.error === 'email_required' ||
          result.error === 'email_domain_not_allowed' ||
          result.error === 'email_identity_format_not_allowed'
        ) {
          return status(400, buildErrorResponse(result.error));
        }
        if (
          result.error === 'email_already_verified' ||
          result.error === 'email_already_bound' ||
          result.error === 'email_rate_limited'
        ) {
          return status(409, buildErrorResponse(result.error));
        }
        if (result.error === 'not_found') {
          return status(404, buildErrorResponse('not_found'));
        }
        if (result.error === 'conflict') {
          return status(409, buildErrorResponse('conflict'));
        }
        if (result.error === 'email_send_failed') {
          return status(500, buildErrorResponse(result.error));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ userId: authenticatedUser.userId }, 'Email verify endpoint hit');
      return buildApiResponse(result.value, '邮箱已验证');
    },
    { body: emailVerifyBodySchema },
  )

  // ─── 2.7.1.2 邮箱异常申诉 ─────────────────────────────────────────
  .post(
    '/appeals',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await submitVerificationAppeal(authenticatedUser, {
        email: body.email,
        description: body.description,
        evidenceImageIds: body.evidence_image_ids as ImageId[],
      });
      if (!result.ok) {
        if (result.error === 'invalid_params') {
          return status(400, buildErrorResponse('invalid_params'));
        }
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        if (result.error === 'not_found') {
          return status(404, buildErrorResponse('not_found'));
        }
        if (result.error === 'conflict') {
          return status(409, buildErrorResponse('conflict'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ userId: authenticatedUser.userId }, 'Verification appeal submitted');
      return buildApiResponse(result.value, '申诉已提交');
    },
    { body: appealBodySchema },
  )
  .get('/appeals/latest', async ({ authenticatedUser }) => {
    if (authenticatedUser === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const result = await getLatestVerificationAppeal(authenticatedUser);
    if (!result.ok) {
      if (result.error === 'not_found') {
        return status(404, buildErrorResponse('not_found'));
      }
      return buildServiceErrorResponse(result.error);
    }
    return buildApiResponse(result.value);
  })
  .get(
    '/appeals/:appeal_id',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await getMyVerificationAppeal(authenticatedUser, params.appeal_id as AppealId);
      if (!result.ok) {
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        if (result.error === 'not_found') {
          return status(404, buildErrorResponse('not_found'));
        }
        return buildServiceErrorResponse(result.error);
      }
      return buildApiResponse(result.value);
    },
    { params: t.Object({ appeal_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/appeals/:appeal_id/claim',
    async ({ authenticatedUser, params, authJwt }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await claimApprovedVerificationAppeal(
        authenticatedUser,
        params.appeal_id as AppealId,
        authJwt,
      );
      if (!result.ok) {
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        if (result.error === 'not_found') {
          return status(404, buildErrorResponse('not_found'));
        }
        if (result.error === 'conflict') {
          return status(409, buildErrorResponse('conflict'));
        }
        return buildServiceErrorResponse(result.error);
      }
      return buildApiResponse(result.value, '账号已完成认证');
    },
    { params: t.Object({ appeal_id: t.Numeric({ minimum: 1 }) }) },
  )

  // ─── 2.7.2 商品浏览 ────────────────────────────────────────────────
  .get(
    '/items',
    async ({
      query,
    }: {
      query: RoutePageQuery & {
        category?: string;
        min_price?: number;
        max_price?: number;
        keyword?: string;
        sort?: ItemBrowseSort;
        trade_location?: string;
      };
    }) => {
      const tradeLocations = parseTradeLocations(query.trade_location);
      const result = await browseItems({
        ...toPageQuery(query),
        ...(query.category === undefined ? {} : { category: query.category }),
        ...(query.min_price === undefined ? {} : { minPrice: query.min_price }),
        ...(query.max_price === undefined ? {} : { maxPrice: query.max_price }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
        ...(query.sort === undefined ? {} : { sort: query.sort }),
        ...(tradeLocations === undefined ? {} : { tradeLocations }),
      });
      if (!result.ok) {
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info('User browse items endpoint hit');
      return buildApiResponse(result.value);
    },
    {
      query: t.Object({
        category: t.Optional(t.String()),
        min_price: t.Optional(t.Number({ minimum: 0 })),
        max_price: t.Optional(t.Number({ minimum: 0 })),
        keyword: t.Optional(t.String()),
        sort: t.Optional(itemBrowseSortSchema),
        trade_location: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/items/:item_id',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await getItemDetailForBuyer(itemId, authenticatedUser);
      if (!result.ok) {
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ itemId }, 'User get item detail endpoint hit');
      return buildApiResponse(result.value);
    },
    {
      params: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )

  // ─── 2.7.3 商品发布与管理 ──────────────────────────────────────────
  .post(
    '/items/publish',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await publishItem(authenticatedUser, body);
      if (!result.ok) {
        if (result.error === 'invalid_params') {
          return status(400, buildErrorResponse('invalid_params'));
        }
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info({ userId: authenticatedUser.userId }, 'User publish item endpoint hit');
      return buildApiResponse(result.value, '已提交审核');
    },
    {
      body: publishItemBodySchema,
    },
  )
  .get(
    '/my/items',
    async ({
      authenticatedUser,
      query,
    }: {
      authenticatedUser: import('../../middleware/auth-user').AuthenticatedUser | undefined;
      query: RoutePageQuery & {
        status?: MyItemStatusFilter;
        keyword?: string;
      };
    }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await listMyItems(authenticatedUser, {
        ...toPageQuery(query),
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
      });
      if (!result.ok) {
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info({ userId: authenticatedUser.userId }, 'User list my items endpoint hit');
      return buildApiResponse(result.value);
    },
    {
      query: t.Object({
        status: t.Optional(myItemStatusSchema),
        keyword: t.Optional(t.String()),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/my/items/:item_id',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await getMyItemDetail(authenticatedUser, itemId);
      if (!result.ok) {
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ itemId }, 'User get my item detail endpoint hit');
      return buildApiResponse(result.value);
    },
    {
      params: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .post(
    '/items/:item_id/edit',
    async ({ authenticatedUser, params, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await editItem(authenticatedUser, itemId, body);
      if (!result.ok) {
        if (result.error === 'invalid_params') {
          return status(400, buildErrorResponse('invalid_params'));
        }
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ itemId }, 'User edit item endpoint hit');
      return buildApiResponse(result.value);
    },
    {
      params: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
      body: editItemBodySchema,
    },
  )
  .post(
    '/items/:item_id/off_shelf',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await offShelfMyItem(authenticatedUser, itemId);
      if (!result.ok) {
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ itemId }, 'User off shelf own item endpoint hit');
      return buildApiResponse(result.value, '商品已下架');
    },
    {
      params: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .post(
    '/items/:item_id/restore',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await restoreMyItem(authenticatedUser, itemId);
      if (!result.ok) {
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ itemId }, 'User restore own item endpoint hit');
      return buildApiResponse(result.value, '已重新提交审核');
    },
    {
      params: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )

  // ─── 2.7.x 商品举报 ────────────────────────────────────────────────
  .post(
    '/items/:item_id/report',
    async ({ authenticatedUser, params, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const itemId = params.item_id as ItemId;
      const result = await submitItemReport(authenticatedUser, itemId, body);
      if (!result.ok) {
        if (result.error === 'invalid_params') {
          return status(400, buildErrorResponse('invalid_params'));
        }
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info(
        { userId: authenticatedUser.userId, itemId, reportId: result.value.report_id },
        'User submit item report endpoint hit',
      );
      return buildApiResponse(result.value, '举报已提交');
    },
    {
      params: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
      body: t.Object({
        reason: t.String({ minLength: 1, maxLength: 500 }),
      }),
    },
  )

  // ─── 2.7.4 订单 ────────────────────────────────────────────────────
  .post(
    '/orders/create',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await createOrder(authenticatedUser, body.item_id as ItemId);
      if (!result.ok) {
        if (result.error === 'invalid_params') {
          return status(400, buildErrorResponse('invalid_params'));
        }
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ orderId: result.value.order_id }, 'User create order endpoint hit');
      return buildApiResponse(result.value, '下单成功');
    },
    {
      body: t.Object({
        item_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .post(
    '/orders/:order_id/pay',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await payOrder(authenticatedUser, orderId);
      if (!result.ok) {
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        if (
          result.error === 'wallet_not_found' ||
          result.error === 'wallet_unavailable' ||
          result.error === 'insufficient_balance'
        ) {
          return status(409, buildErrorResponse('conflict'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ orderId }, 'Buyer pay order endpoint hit');
      return buildApiResponse(result.value, '支付成功');
    },
    {
      params: t.Object({
        order_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .get(
    '/my/orders',
    async ({
      authenticatedUser,
      query,
    }: {
      authenticatedUser: import('../../middleware/auth-user').AuthenticatedUser | undefined;
      query: RoutePageQuery & {
        role?: MyOrderRoleFilter;
        status?: MyOrderStatusFilter;
      };
    }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await listMyOrders(authenticatedUser, {
        ...toPageQuery(query),
        ...(query.role === undefined ? {} : { role: query.role }),
        ...(query.status === undefined ? {} : { status: query.status }),
      });
      if (!result.ok) {
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info({ userId: authenticatedUser.userId }, 'User list my orders endpoint hit');
      return buildApiResponse(result.value);
    },
    {
      query: t.Object({
        role: t.Optional(myOrderRoleSchema),
        status: t.Optional(myOrderStatusSchema),
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/orders/:order_id',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await getMyOrderDetail(authenticatedUser, orderId);
      if (!result.ok) {
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ orderId }, 'User get order detail endpoint hit');
      return buildApiResponse(result.value);
    },
    {
      params: t.Object({
        order_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .post(
    '/orders/:order_id/confirm',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await confirmOrderBySeller(authenticatedUser, orderId);
      if (!result.ok) {
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ orderId }, 'Seller confirm order endpoint hit');
      return buildApiResponse(result.value, '已确认接单');
    },
    {
      params: t.Object({
        order_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .post(
    '/orders/:order_id/cancel',
    async ({ authenticatedUser, params, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await cancelOrder(authenticatedUser, orderId, body);
      if (!result.ok) {
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ orderId }, 'User cancel order endpoint hit');
      return buildApiResponse(result.value, '订单已取消');
    },
    {
      params: t.Object({
        order_id: t.Numeric({ minimum: 1 }),
      }),
      body: t.Object({
        reason: t.Optional(t.String({ maxLength: 200 })),
      }),
    },
  )
  .post(
    '/orders/:order_id/complete',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await completeOrderByBuyer(authenticatedUser, orderId);
      if (!result.ok) {
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ orderId }, 'Buyer complete order endpoint hit');
      return buildApiResponse(result.value, '交易已完成');
    },
    {
      params: t.Object({
        order_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .get('/my/statistics', async ({ authenticatedUser }) => {
    if (authenticatedUser === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const result = await getSellerStatistics(authenticatedUser);
    if (!result.ok) {
      return buildServiceErrorResponse(result.error);
    }
    logger.info({ userId: authenticatedUser.userId }, 'Seller statistics endpoint hit');
    return buildApiResponse(result.value);
  })

  // ─── 2.7.x 钱包（课程演示用模拟钱包）─────────────────────────────────
  .get('/wallet', async ({ authenticatedUser }) => {
    if (authenticatedUser === undefined) {
      return status(401, buildErrorResponse('unauthorized'));
    }
    const result = await getWalletBalance(authenticatedUser);
    if (!result.ok) {
      return buildServiceErrorResponse(result.error);
    }
    logger.info({ userId: authenticatedUser.userId }, 'Wallet balance endpoint hit');
    return buildApiResponse(result.value);
  })

  // ─── 2.7.6 站内私信 ────────────────────────────────────────────────
  .post(
    '/conversations/start',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await startConversation(authenticatedUser, body);
      if (!result.ok) {
        if (result.error === 'invalid_params') {
          return status(400, buildErrorResponse('invalid_params'));
        }
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info(
        { userId: authenticatedUser.userId, conversationId: result.value.conversation_id },
        'User start conversation endpoint hit',
      );
      return buildApiResponse(result.value);
    },
    {
      body: t.Object({
        peer_user_id: t.Numeric({ minimum: 1 }),
        item_id: t.Optional(t.Numeric({ minimum: 1 })),
      }),
    },
  )
  .get(
    '/conversations',
    async ({
      authenticatedUser,
      query,
    }: {
      authenticatedUser: import('../../middleware/auth-user').AuthenticatedUser | undefined;
      query: RoutePageQuery;
    }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await listConversations(authenticatedUser, toPageQuery(query));
      if (!result.ok) {
        return status(500, buildErrorResponse('internal_error'));
      }
      logger.info({ userId: authenticatedUser.userId }, 'User list conversations endpoint hit');
      return buildApiResponse(result.value);
    },
    {
      query: t.Object({
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/conversations/:conversation_id',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const conversationId = params.conversation_id as ConversationId;
      const result = await getConversation(authenticatedUser, conversationId);
      if (!result.ok) {
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ conversationId }, 'User get conversation endpoint hit');
      return buildApiResponse(result.value);
    },
    {
      params: t.Object({
        conversation_id: t.Numeric({ minimum: 1 }),
      }),
    },
  )
  .get(
    '/conversations/:conversation_id/messages',
    async ({
      authenticatedUser,
      params,
      query,
    }: {
      authenticatedUser: import('../../middleware/auth-user').AuthenticatedUser | undefined;
      params: { conversation_id: number };
      query: RoutePageQuery;
    }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const conversationId = params.conversation_id as ConversationId;
      const result = await listMessages(authenticatedUser, conversationId, toPageQuery(query));
      if (!result.ok) {
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ conversationId }, 'User list messages endpoint hit');
      return buildApiResponse(result.value);
    },
    {
      params: t.Object({
        conversation_id: t.Numeric({ minimum: 1 }),
      }),
      query: t.Object({
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .post(
    '/conversations/:conversation_id/messages',
    async ({ authenticatedUser, params, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const conversationId = params.conversation_id as ConversationId;
      const result = await sendMessage(authenticatedUser, conversationId, body);
      if (!result.ok) {
        if (result.error === 'invalid_params') {
          return status(400, buildErrorResponse('invalid_params'));
        }
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info(
        { conversationId, messageId: result.value.message_id },
        'User send message endpoint hit',
      );
      return buildApiResponse(result.value);
    },
    {
      params: t.Object({
        conversation_id: t.Numeric({ minimum: 1 }),
      }),
      body: t.Object({
        kind: t.Union([t.Literal('text'), t.Literal('image')]),
        content: t.Optional(t.String({ maxLength: 2000 })),
        image_id: t.Optional(t.Numeric({ minimum: 1 })),
      }),
    },
  )
  .post(
    '/conversations/:conversation_id/read',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const conversationId = params.conversation_id as ConversationId;
      const result = await markRead(authenticatedUser, conversationId);
      if (!result.ok) {
        if (result.error === 'forbidden') {
          return status(403, buildErrorResponse('forbidden'));
        }
        return buildServiceErrorResponse(result.error);
      }
      logger.info({ conversationId }, 'User mark conversation read endpoint hit');
      return buildApiResponse(result.value, '已标记为已读');
    },
    {
      params: t.Object({
        conversation_id: t.Numeric({ minimum: 1 }),
      }),
    },
  );

// ─── 公开路由（仅 /login）+ 鉴权 app ─────────────────────────────────

const userApp = new Elysia({ prefix: '/user' }).use(authJwtPlugin).post(
  '/login',
  async ({ body, authJwt }) => {
    const tokenResult = await loginUserAndIssueToken(body.code, authJwt);
    if (!tokenResult.ok) {
      logger.warn({ error: tokenResult.error }, 'User login failed');
      switch (tokenResult.error) {
        case 'invalid_code':
          return status(400, buildErrorResponse('invalid_params'));
        case 'wechat_exchange_failed':
          return status(401, buildErrorResponse('unauthorized'));
        case 'user_banned':
          return status(403, buildErrorResponse('forbidden'));
        case 'internal_error':
        default:
          return status(500, buildErrorResponse('internal_error'));
      }
    }
    logger.info({ userId: tokenResult.value.userId }, 'User login successful');
    return buildApiResponse(createUserLoginPayload(tokenResult.value), '登录成功');
  },
  {
    body: userLoginBodySchema,
  },
);

if (APP_ENV !== 'production' && DEV_AUTH_CONFIG.enabled) {
  userApp.post(
    '/dev-login',
    async ({ body, authJwt }) => {
      const tokenResult = await loginDevUserAndIssueToken(body.user_id, authJwt);
      if (!tokenResult.ok) {
        logger.warn({ error: tokenResult.error, userId: body.user_id }, 'Dev login failed');
        switch (tokenResult.error) {
          // 'dev_login_disabled' is unreachable here because the route is only
          // registered under the same APP_ENV + devAuth.enabled guards that
          // loginDevUserAndIssueToken evaluates. Keep this as a defensive
          // fallback in case the guards diverge in future refactors.
          case 'dev_login_disabled':
            return status(404, buildErrorResponse('not_found'));
          case 'user_not_found':
            return status(404, buildErrorResponse('not_found'));
          case 'user_banned':
            return status(403, buildErrorResponse('forbidden'));
          case 'internal_error':
          default:
            return status(500, buildErrorResponse('internal_error'));
        }
      }
      logger.info({ userId: tokenResult.value.userId }, 'Dev login successful');
      return buildApiResponse(createUserLoginPayload(tokenResult.value), '开发测试登录成功');
    },
    {
      body: devLoginBodySchema,
    },
  );
}

userApp.use(protectedUserApp);

export default userApp;
