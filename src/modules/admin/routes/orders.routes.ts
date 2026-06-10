import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import {
  closeOrder,
  getOrderDetailForAdmin,
  listOrdersForAdmin,
  markDisputed,
  resolveDispute,
} from '../services/order-management.service';
import { buildEmptyApiResponse, buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { OrderId } from '../../../utils/ids';

const orderStatusSchema = t.Union([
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

export const adminOrdersRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .get(
    '/orders',
    async ({ query }) => {
      const result = await listOrdersForAdmin({
        ...toPageQuery(query),
        ...(query.status === undefined ? {} : { status: query.status }),
        ...(query.keyword === undefined ? {} : { keyword: query.keyword }),
      });
      if (!result.ok) return status(500, buildErrorResponse('internal_error'));
      logger.info('Admin list orders endpoint hit');
      return respond(result);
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
    async ({ params }) => {
      const orderId = params.order_id as OrderId;
      const result = await getOrderDetailForAdmin(orderId);
      if (!result.ok) return respond(result);
      logger.info({ orderId }, 'Admin get order details endpoint hit');
      return respond(result);
    },
    { params: t.Object({ order_id: t.Numeric({ minimum: 1 }) }) },
  )
  .post(
    '/orders/:order_id/close',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await closeOrder(authenticatedAdmin, orderId, body);
      if (!result.ok) return respond(result);
      logger.info({ orderId }, 'Admin close order endpoint hit');
      return buildEmptyApiResponse();
    },
    {
      params: t.Object({ order_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({ reason: t.String({ minLength: 1 }) }),
    },
  )
  .post(
    '/orders/:order_id/mark_disputed',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await markDisputed(authenticatedAdmin, orderId, body);
      if (!result.ok) return respond(result);
      logger.info({ orderId }, 'Admin mark disputed endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ order_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({ reason: t.String({ minLength: 1 }) }),
    },
  )
  .post(
    '/orders/:order_id/resolve_dispute',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const result = await resolveDispute(authenticatedAdmin, orderId, body);
      if (!result.ok) return respond(result);
      logger.info({ orderId }, 'Admin resolve dispute endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ order_id: t.Numeric({ minimum: 1 }) }),
      body: t.Object({
        dispute_result: t.Union([
          t.Literal('rejected_continue'),
          t.Literal('complete_order'),
          t.Literal('refund_buyer'),
          t.Literal('platform_closed'),
        ]),
        admin_note: t.Optional(t.String()),
        fund_action: t.Optional(
          t.Union([t.Literal('refund_buyer'), t.Literal('complete_order')]),
        ),
      }),
    },
  );
