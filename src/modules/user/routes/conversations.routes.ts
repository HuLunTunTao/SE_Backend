import { Elysia, status, t } from 'elysia';

import { createUserAuthPlugin } from '../../../middleware/auth-user';
import {
  startConversation,
  listConversations,
  getConversation,
  markRead,
} from '../services/chat/conversation.service';
import { sendMessage, listMessages } from '../services/chat/message.service';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond } from '../../../utils/respond';
import { toPageQuery } from '../../../utils/page-query';
import { logger } from '../../../utils/logger';
import type { ConversationId } from '../../../utils/ids';

export const userConversationsRoutes = new Elysia()
  .use(createUserAuthPlugin())
  .post(
    '/conversations/start',
    async ({ authenticatedUser, body }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await startConversation(authenticatedUser, body);
      if (!result.ok) {
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return respond(result);
      }
      logger.info(
        { userId: authenticatedUser.userId, conversationId: result.value.conversation_id },
        'User start conversation endpoint hit',
      );
      return respond(result);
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
    async ({ authenticatedUser, query }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const result = await listConversations(authenticatedUser, toPageQuery(query));
      if (!result.ok) return status(500, buildErrorResponse('internal_error'));
      logger.info({ userId: authenticatedUser.userId }, 'User list conversations endpoint hit');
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
  .get(
    '/conversations/:conversation_id',
    async ({ authenticatedUser, params }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const conversationId = params.conversation_id as ConversationId;
      const result = await getConversation(authenticatedUser, conversationId);
      if (!result.ok) {
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return respond(result);
      }
      logger.info({ conversationId }, 'User get conversation endpoint hit');
      return respond(result);
    },
    { params: t.Object({ conversation_id: t.Numeric({ minimum: 1 }) }) },
  )
  .get(
    '/conversations/:conversation_id/messages',
    async ({ authenticatedUser, params, query }) => {
      if (authenticatedUser === undefined) {
        return status(401, buildErrorResponse('unauthorized'));
      }
      const conversationId = params.conversation_id as ConversationId;
      const result = await listMessages(authenticatedUser, conversationId, toPageQuery(query));
      if (!result.ok) {
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return respond(result);
      }
      logger.info({ conversationId }, 'User list messages endpoint hit');
      return respond(result);
    },
    {
      params: t.Object({ conversation_id: t.Numeric({ minimum: 1 }) }),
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
        if (result.error === 'invalid_params')
          return status(400, buildErrorResponse('invalid_params'));
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return respond(result);
      }
      logger.info(
        { conversationId, messageId: result.value.message_id },
        'User send message endpoint hit',
      );
      return respond(result);
    },
    {
      params: t.Object({ conversation_id: t.Numeric({ minimum: 1 }) }),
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
        if (result.error === 'forbidden') return status(403, buildErrorResponse('forbidden'));
        return respond(result);
      }
      logger.info({ conversationId }, 'User mark conversation read endpoint hit');
      return respond(result, '已标记为已读');
    },
    { params: t.Object({ conversation_id: t.Numeric({ minimum: 1 }) }) },
  );
