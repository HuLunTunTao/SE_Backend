// AI 会话路由 —— 用户端
//
// spec 第 11 节：全部要求登录

import { Elysia, status, t } from 'elysia';
import { createUserAuthPlugin, type AuthenticatedUser } from '../../../middleware/auth-user';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond, respondEmpty } from '../../../utils/respond';
import { logger } from '../../../utils/logger';
import { executeAgentRun } from '../services/agent-orchestrator.service';
import { checkRateLimit } from '../services/ai-rate-limit.service';
import type { SearchPlan, GroundedItem } from '../services/query-intent.service';
import {
  createConversation,
  listConversations,
  getConversation,
  deleteConversation,
  listMessages,
} from '../services/ai-conversation.service';
import { prisma } from '../../../database/db-client';

export const userAiRoutes = new Elysia()
  .use(createUserAuthPlugin())

  // ── 创建会话 ──
  .post('/ai/conversations', async ({ authenticatedUser }) => {
    const user = authOrReject(authenticatedUser);
    if (user === null) return status(401, buildErrorResponse('unauthorized'));

    const result = await createConversation(user.userId);
    if (!result.ok) return respond(result);
    logger.info({ userId: user.userId, conversationId: result.value.id }, 'AI conversation created');
    return respond(result);
  })

  // ── 会话列表 ──
  .get('/ai/conversations', async ({ authenticatedUser, query }) => {
    const user = authOrReject(authenticatedUser);
    if (user === null) return status(401, buildErrorResponse('unauthorized'));

    const page = Number(query?.['page']) || 1;
    const pageSize = Math.min(Number(query?.['page_size']) || 20, 30);

    const result = await listConversations(user.userId, page, pageSize);
    if (!result.ok) return respond(result);
    return respond(result);
  })

  // ── 会话详情 ──
  .get('/ai/conversations/:id', async ({ authenticatedUser, params }) => {
    const user = authOrReject(authenticatedUser);
    if (user === null) return status(401, buildErrorResponse('unauthorized'));

    const convId = Number(params.id);
    if (!Number.isInteger(convId) || convId < 1) {
      return status(400, buildErrorResponse('invalid_params'));
    }

    const result = await getConversation(convId, user.userId);
    if (!result.ok) return respond(result);
    return respond(result);
  })

  // ── 消息历史 ──
  .get('/ai/conversations/:id/messages', async ({ authenticatedUser, params, query }) => {
    const user = authOrReject(authenticatedUser);
    if (user === null) return status(401, buildErrorResponse('unauthorized'));

    const convId = Number(params.id);
    if (!Number.isInteger(convId) || convId < 1) {
      return status(400, buildErrorResponse('invalid_params'));
    }

    const page = Number(query?.['page']) || 1;
    const pageSize = Math.min(Number(query?.['page_size']) || 30, 30);

    const result = await listMessages(convId, user.userId, page, pageSize);
    if (!result.ok) return respond(result);
    return respond(result);
  })

  // ── 删除会话 ──
  .post('/ai/conversations/:id/delete', async ({ authenticatedUser, params }) => {
    const user = authOrReject(authenticatedUser);
    if (user === null) return status(401, buildErrorResponse('unauthorized'));

    const convId = Number(params.id);
    if (!Number.isInteger(convId) || convId < 1) {
      return status(400, buildErrorResponse('invalid_params'));
    }

    const result = await deleteConversation(convId, user.userId);
    if (!result.ok) return respond(result);
    logger.info({ userId: user.userId, conversationId: convId }, 'AI conversation deleted');
    return respondEmpty(result);
  })

  // ── 非流式发送消息 ──
  .post(
    '/ai/conversations/:id/messages',
    async ({ authenticatedUser, params, body }) => {
      const user = authOrReject(authenticatedUser);
      if (user === null) return status(401, buildErrorResponse('unauthorized'));

      const convId = Number(params.id);
      if (!Number.isInteger(convId) || convId < 1) {
        return status(400, buildErrorResponse('invalid_params'));
      }

      // 所有权校验
      const conv = await prisma.aiConversation.findFirst({
        where: { id: convId, userId: user.userId, status: 'active' },
        select: { id: true },
      });
      if (conv === null) {
        return status(404, buildErrorResponse('not_found'));
      }

      // 限流
      const rateLimit = await checkRateLimit(user.userId);
      if (!rateLimit.ok) {
        return respond(rateLimit, { overrides: { rate_limited: 429 } });
      }

      // 获取上下文
      const prevMessages = await prisma.aiMessage.findMany({
        where: { conversationId: convId },
        orderBy: { createdAt: 'desc' },
        take: 8,
        select: { role: true, contentMarkdown: true, retrievedItemIds: true },
      });

      // 获取上一轮的搜索计划和结果
      const lastRun = await prisma.aiAgentRun.findFirst({
        where: { conversationId: convId, status: 'completed' },
        orderBy: { createdAt: 'desc' },
        select: { stateJson: true },
      });

      let previousSearchPlan = null;
      let previousGroundedItems: GroundedItem[] = [];

      if (lastRun?.stateJson !== null && lastRun?.stateJson !== undefined) {
        const state = lastRun.stateJson as Record<string, unknown> | null;
        if (state !== null) {
          previousSearchPlan = (state['searchPlan'] as SearchPlan) ?? null;
          previousGroundedItems = (state['groundedItems'] as GroundedItem[]) ?? [];
        }
      }

      const requestKey = `${convId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;

      const result = await executeAgentRun(convId, user.userId, body.content, requestKey, {
        previousSearchPlan,
        previousGroundedItems,
      });

      logger.info(
        {
          userId: user.userId,
          conversationId: convId,
          runId: result.runId,
          status: result.status,
        },
        'AI message processed',
      );

      return respond({
        ok: true,
        value: {
          run_id: result.runId,
          user_message_id: result.userMessageId,
          assistant_message: {
            message_id: result.assistantMessageId,
            content_markdown: result.contentMarkdown,
            item_cards: result.itemCards,
            status: result.status,
          },
        },
      });
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        content: t.String({ minLength: 1, maxLength: 1000 }),
        request_key: t.String({ minLength: 1 }),
      }),
    },
  );

  // ── 流式发送消息 ──
  .post(
    '/ai/conversations/:id/messages/stream',
    async ({ authenticatedUser, params, body, set }) => {
      const user = authOrReject(authenticatedUser);
      if (user === null) return status(401, buildErrorResponse('unauthorized'));

      const convId = Number(params.id);
      if (!Number.isInteger(convId) || convId < 1) {
        return status(400, buildErrorResponse('invalid_params'));
      }

      const conv = await prisma.aiConversation.findFirst({
        where: { id: convId, userId: user.userId, status: 'active' },
        select: { id: true },
      });
      if (conv === null) return status(404, buildErrorResponse('not_found'));

      const rateLimit = await checkRateLimit(user.userId);
      if (!rateLimit.ok) return status(429, buildErrorResponse('rate_limited' as never));

      const requestKey = `${convId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;

      // 创建消息和 run（复用非流式逻辑）
      const userMsg = await createUserMessage(convId, body.content);
      if (!userMsg.ok) return status(500, buildErrorResponse('internal_error'));
      const pendingMsg = await createPendingAssistantMessage(convId);
      if (!pendingMsg.ok) return status(500, buildErrorResponse('internal_error'));

      void updateConversationTitle(convId, body.content);

      const lastRun = await prisma.aiAgentRun.findFirst({
        where: { conversationId: convId, status: 'completed' },
        orderBy: { createdAt: 'desc' },
        select: { stateJson: true },
      });

      let previousSearchPlan = null;
      let previousGroundedItems: GroundedItem[] = [];
      if (lastRun?.stateJson !== null && lastRun?.stateJson !== undefined) {
        const s = lastRun.stateJson as Record<string, unknown> | null;
        if (s !== null) {
          previousSearchPlan = (s['searchPlan'] as SearchPlan) ?? null;
          previousGroundedItems = (s['groundedItems'] as GroundedItem[]) ?? [];
        }
      }

      const { createStreamResponse } = await import('../services/stream.service');

      return createStreamResponse(async (emit, signal) => {
        await executeAgentRunStream(
          convId,
          user.userId,
          body.content,
          requestKey,
          { previousSearchPlan, previousGroundedItems },
          userMsg.value.id,
          pendingMsg.value.id,
          emit,
          signal,
        );
      });
    },
    {
      params: t.Object({ id: t.String() }),
      body: t.Object({
        content: t.String({ minLength: 1, maxLength: 1000 }),
        request_key: t.String({ minLength: 1 }),
      }),
    },
  );

// ─── 辅助 ────────────────────────────────────────────────────────────────

function authOrReject(auth: AuthenticatedUser | undefined): { userId: number } | null {
  if (auth === undefined) return null;
  return { userId: auth.userId };
}
