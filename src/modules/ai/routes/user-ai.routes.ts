// AI 会话路由 —— 用户端
//
// spec 第 11 节：全部要求登录

import { Elysia, status, t } from 'elysia';
import { createUserAuthPlugin, type AuthenticatedUser } from '../../../middleware/auth-user';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond, respondEmpty } from '../../../utils/respond';
import { logger } from '../../../utils/logger';
import { executeAgentRun, executeAgentRunStream } from '../services/agent-orchestrator.service';
import { runAgentLoop } from '../services/agent-loop.service';
import { resolveProvider } from '../services/ai-provider-resolver.service';
import { chatCompletion } from '../services/chat-completion-client.service';
import { checkRateLimit } from '../services/ai-rate-limit.service';
import type { SearchPlan, GroundedItem } from '../services/query-intent.service';
import {
  createConversation,
  listConversations,
  getConversation,
  deleteConversation,
  listMessages,
  createUserMessage,
  createPendingAssistantMessage,
  completeAssistantMessage,
  failAssistantMessage,
  updateConversationTitle,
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

      // 创建用户消息和待定 assistant 消息
      const userMsg = await createUserMessage(convId, body.content);
      if (!userMsg.ok) return respond(userMsg);
      const pendingMsg = await createPendingAssistantMessage(convId);
      if (!pendingMsg.ok) return respond(pendingMsg);
      void updateConversationTitle(convId, body.content);

      const provider = await resolveProvider('user_agent_chat');
      const useTools = provider !== null && provider.supportsTools;

      let contentMarkdown: string;
      let itemCards: Array<{ item_id: number; name: string; price: string; cover_image: string | null }> = [];

      try {
        if (useTools) {
          // Tool Calling：LLM 自主决定是否搜商品、调哪个工具
          const loopResult = await runAgentLoop({
            userMessage: body.content,
            conversationId: convId,
            userId: user.userId,
            runId: 0,
            startedAt: Date.now(),
            signal: new AbortController().signal,
          });
          contentMarkdown = loopResult.contentMarkdown;
          itemCards = loopResult.artifacts
            .filter((a) => a.type === 'item_card')
            .map((a) => {
              const card = a as { itemId: number; name: string; price: string; coverImage: string | null };
              return { item_id: card.itemId, name: card.name, price: card.price, cover_image: card.coverImage };
            });
        } else {
          // 不支持 tools：后端直接搜索 → 结果塞进上下文 → LLM 生成回复
          const { retrieveItems } = await import('../services/item-retrieval.service');
          const searchResult = await retrieveItems({
            queryText: body.content, category: null, condition: null,
            minPriceCents: null, maxPriceCents: null, tradeLocations: [],
            sort: 'relevance', excludedItemIds: [], source: 'new',
          });
          const items = searchResult.items;
          if (items.length > 0) {
            const itemLines = items.map((it, idx) =>
              `${idx + 1}. item_id=${it.itemId}; name=${it.name}; price=${(it.priceCents / 100).toFixed(2)};`
            ).join('\n');
            const searchPrompt = `用户问题：${body.content}\n\n[可信商品数据开始]\n${itemLines}\n[可信商品数据结束]\n\n请用不超过200字概括这些结果，指出它们如何符合用户需求。`;
            const chatResult = await chatCompletion([{ role: 'user', content: searchPrompt }]);
            contentMarkdown = chatResult.ok ? chatResult.value.content : '我根据你的条件找到了以下在售商品。';
            itemCards = items.map((it) => ({ item_id: it.itemId, name: it.name, price: (it.priceCents / 100).toFixed(2), cover_image: null }));
          } else {
            const chatResult = await chatCompletion([{ role: 'user', content: body.content }]);
            contentMarkdown = chatResult.ok ? chatResult.value.content : '抱歉，暂未找到相关商品，请稍后再试。';
          }
        }
      } catch (_err) {
        contentMarkdown = '抱歉，回复生成失败，请稍后重试。';
        void failAssistantMessage(pendingMsg.value.id, 'internal_error');
      }

      await completeAssistantMessage(
        pendingMsg.value.id,
        contentMarkdown,
        itemCards.map((c) => c.item_id),
      );

      logger.info(
        { userId: user.userId, conversationId: convId, useTools },
        'AI message processed',
      );

      return respond({
        ok: true,
        value: {
          run_id: 0,
          user_message_id: userMsg.value.id,
          assistant_message: {
            message_id: pendingMsg.value.id,
            content_markdown: contentMarkdown,
            item_cards: itemCards,
            status: 'completed',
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
  )

  // ── 流式发送消息 ──
  .post(
    '/ai/conversations/:id/messages/stream',
    async ({ authenticatedUser, params, body }) => {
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
      if (!rateLimit.ok) return respond(rateLimit, { overrides: { rate_limited: 429 } });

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
