import { Elysia, status, t } from 'elysia';

import { createAdminAuthPlugin } from '../../../middleware/auth-admin';
import {
  getOrderForConversationAccess,
  hideMessage,
  listConversationMessages,
  listOrderConversations,
  verifyConversationBelongsToOrder,
} from '../services/conversation-management.service';
import { writeLog } from '../services/operation-log.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { OrderId, ConversationId, MessageId } from '../../../utils/ids';

export const adminConversationRoutes = new Elysia()
  .use(createAdminAuthPlugin())
  .get(
    '/orders/:order_id/conversations',
    async ({ authenticatedAdmin, params, query }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const order = await getOrderForConversationAccess(orderId);
      if (order === null) return respond({ ok: false, error: 'not_found' });
      if (order.status !== 'disputed') {
        return status(403, buildErrorResponse('forbidden'));
      }
      const result = await listOrderConversations(orderId, toPageQuery(query));
      if (!result.ok) return respond(result);

      await writeLog({
        adminId: authenticatedAdmin.adminId,
        action: 'conversation_view',
        targetType: 'conversation',
        targetId: orderId,
      }).catch(() => {
        // 写日志失败不阻断主流程
      });

      logger.info({ orderId }, 'Admin list order conversations endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ order_id: t.Numeric({ minimum: 1 }) }),
      query: t.Object({
        page: t.Optional(t.Number()),
        pageSize: t.Optional(t.Number()),
        page_size: t.Optional(t.Number()),
      }),
    },
  )
  .get(
    '/orders/:order_id/conversations/:conversation_id/messages',
    async ({ authenticatedAdmin, params, query }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const orderId = params.order_id as OrderId;
      const conversationId = params.conversation_id as ConversationId;
      const order = await getOrderForConversationAccess(orderId);
      if (order === null) return respond({ ok: false, error: 'not_found' });
      if (order.status !== 'disputed') {
        return status(403, buildErrorResponse('forbidden'));
      }
      const belongs = await verifyConversationBelongsToOrder(
        conversationId,
        order.itemId,
        order.buyerId,
        order.sellerId,
      );
      if (!belongs) return respond({ ok: false, error: 'not_found' });
      const result = await listConversationMessages(conversationId, toPageQuery(query));
      if (!result.ok) return respond(result);
      logger.info({ orderId, conversationId }, 'Admin list conversation messages endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({
        order_id: t.Numeric({ minimum: 1 }),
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
    '/orders/:order_id/conversations/:conversation_id/messages/:message_id/hide',
    async ({ authenticatedAdmin, params, body }) => {
      if (authenticatedAdmin === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const messageId = params.message_id as MessageId;
      const result = await hideMessage(authenticatedAdmin, messageId, body);
      if (!result.ok) return respond(result);
      logger.info({ messageId }, 'Admin hide message endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({
        order_id: t.Numeric({ minimum: 1 }),
        conversation_id: t.Numeric({ minimum: 1 }),
        message_id: t.Numeric({ minimum: 1 }),
      }),
      body: t.Object({ reason: t.Optional(t.String()) }),
    },
  );
