import { Elysia, status, t } from 'elysia';

import { createUserAuthPlugin } from '../../../middleware/auth-user';
import {
  createOrder,
  listMyOrders,
  getMyOrderDetail,
  confirmOrderBySeller,
  cancelOrder,
  completeOrderByBuyer,
} from '../services/order.service';
import { payOrder } from '../services/payment.service';
import { submitReview, listMyReviews } from '../services/review.service';
import { createDispute } from '../services/dispute.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { ItemId, OrderId } from '../../../utils/ids';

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

export const userOrdersRoutes = new Elysia()
  .use(createUserAuthPlugin())
  .post(
    '/orders/create',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await createOrder(authenticatedUser, body.item_id as ItemId);
      if (!result.ok) return respond(result);
      logger.info({ orderId: result.value.order_id }, 'User create order endpoint hit');
      return respond(result, '下单成功');
    },
    { body: t.Object({ item_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/orders/:order_id/pay',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await payOrder(authenticatedUser, orderId);
      if (!result.ok)
        return respond(result, {
          overrides: { wallet_not_found: 409, wallet_unavailable: 409, insufficient_balance: 409 },
        });
      logger.info({ orderId }, 'Buyer pay order endpoint hit');
      return respond(result, '支付成功');
    },
    { params: t.Object({ order_id: t.Numeric({ minimum: 1 }) }) },
  )
  .get(
    '/my/orders',
    async ({ authenticatedUser, query }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      logger.info({ userId: authenticatedUser.userId, query }, '[DEBUG] listMyOrders query params');
      const result = await listMyOrders(authenticatedUser, {
        ...toPageQuery(query),
        ...(query.role === undefined ? {} : { role: query.role }),
        ...(query.status === undefined ? {} : { status: query.status }),
      });
      if (!result.ok) return respond(result);
      logger.info(
        {
          userId: authenticatedUser.userId,
          count: result.value.list.length,
          items: result.value.list.map((o) => ({
            orderId: o.order_id,
            role: o.role,
            status: o.status,
          })),
        },
        '[DEBUG] listMyOrders result',
      );
      return respond(result);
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
      if (!result.ok) return respond(result);
      logger.info({ orderId }, 'User get order detail endpoint hit');
      return respond(result);
    },
    { params: t.Object({ order_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/orders/:order_id/ship',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await confirmOrderBySeller(authenticatedUser, orderId);
      if (!result.ok) return respond(result);
      logger.info({ orderId }, 'Seller ship order endpoint hit');
      return respond(result, '已发货');
    },
    { params: t.Object({ order_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/orders/:order_id/cancel',
    async ({ authenticatedUser, params, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await cancelOrder(authenticatedUser, orderId, body ?? {});
      if (!result.ok) return respond(result);
      logger.info({ orderId }, 'User cancel order endpoint hit');
      return respond(result, '订单已取消');
    },
    {
      params: t.Object({ order_id: t.Numeric({ minimum: 1 }) }),
      // body 整体可选:取消/退款允许不带备注。前端不传 reason 时发空请求体,
      // 若声明为必传 t.Object 会被 Elysia 校验拒绝(422),故改为 Optional 并在上方兜底 {}。
      body: t.Optional(t.Object({ reason: t.Optional(t.String({ maxLength: 200 })) })),
    },
  )
  .post(
    '/orders/:order_id/confirm_receipt',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await completeOrderByBuyer(authenticatedUser, orderId);
      if (!result.ok) return respond(result);
      logger.info({ orderId }, 'Buyer confirm receipt endpoint hit');
      return respond(result, '交易已完成');
    },
    { params: t.Object({ order_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/orders/:order_id/review',
    async ({ authenticatedUser, params, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await submitReview(authenticatedUser, orderId, body);
      if (!result.ok) return respond(result);
      logger.info({ orderId, reviewId: result.value.review_id }, 'User submit review endpoint hit');
      return respond(result, '评价已提交');
    },
    {
      params: t.Object({ order_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({
        description_score: t.Number({ minimum: 1, maximum: 5 }),
        communication_score: t.Number({ minimum: 1, maximum: 5 }),
        fulfillment_score: t.Number({ minimum: 1, maximum: 5 }),
        content: t.String({ minLength: 1, maxLength: 500 }),
      }),
    },
  )
  .get(
    '/my/reviews',
    async ({ authenticatedUser, query }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await listMyReviews(authenticatedUser, query);
      if (!result.ok) return respond(result);
      logger.info({ userId: authenticatedUser.userId }, 'User list my reviews endpoint hit');
      return respond(result);
    },
    {
      query: t.Object({
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .post(
    '/orders/:order_id/dispute',
    async ({ authenticatedUser, params, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await createDispute(authenticatedUser, orderId, body);
      if (!result.ok) return respond(result);
      logger.info({ orderId }, 'User create dispute endpoint hit');
      return respond(result, '争议已提交');
    },
    {
      params: t.Object({ order_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({
        dispute_reason: t.String({ minLength: 1, maxLength: 200 }),
        description: t.Optional(t.String({ maxLength: 1000 })),
        evidence_image_ids: t.Optional(t.Array(t.Number({ minimum: 1 }))),
      }),
    },
  );
