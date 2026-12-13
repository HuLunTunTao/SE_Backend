// AI 会话路由 —— 用户端
//
// spec 第 11 节：全部要求登录
//
// 流式和非流式接口共享同一 Agent Runtime（runAiAgent / runAiAgentStreaming）。
// Provider 的 supportsTools 字段控制是否注册工具，不再维护独立的非工具降级路径。
// 路由不再直接调用模型或检索服务。

import { Elysia, status, t } from 'elysia';
import { createUserAuthPlugin, type AuthenticatedUser } from '../../../middleware/auth-user';
import { buildErrorResponse } from '../../../utils/api-response';
import { respond, respondEmpty } from '../../../utils/respond';
import { logger } from '../../../utils/logger';
import {
  runAiAgent,
  runAiAgentStreaming,
  type AgentEvent,
} from '../services/ai-agent-runtime.service';
import { checkRateLimit } from '../services/ai-rate-limit.service';
import {
  createConversation,
  listConversations,
  getConversation,
  deleteConversation,
  listMessages,
  createUserMessage,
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
    logger.info(
      { userId: user.userId, conversationId: result.value.id },
      'AI conversation created',
    );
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

  // ── 非流式发送消息（统一 Agent Runtime）─────────────────────────────────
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

      // 创建用户消息
      const userMsg = await createUserMessage(convId, body.content);
      if (!userMsg.ok) return respond(userMsg);
      void updateConversationTitle(convId, body.content);

      // 统一 Agent Runtime（非流式）
      const result = await runAiAgent({
        conversationId: convId,
        userId: user.userId,
        userMessage: body.content,
        userMessageId: userMsg.value.id,
      });

      // 检查 agent 是否实际失败
      if (result.runId === 0 || result.stopReason === 'ai_provider_unavailable') {
        // ai_provider_unavailable 已注册在 apiErrorDefinitions(502),走标准映射即可，无需 override。
        return respond({ ok: false as const, error: 'ai_provider_unavailable' as const });
      }

      logger.info(
        {
          userId: user.userId,
          conversationId: convId,
          runId: result.runId,
          stopReason: result.stopReason,
        },
        'AI message processed (non-stream)',
      );

      return respond({
        ok: true as const,
        value: {
          run_id: result.runId,
          user_message_id: userMsg.value.id,
          assistant_message: {
            message_id: result.assistantMessageId,
            content_markdown: result.contentMarkdown,
            item_cards: result.artifacts.map((a) => ({
              item_id: a.itemId,
              name: a.name,
              price: a.price,
              cover_image: a.coverImage,
            })),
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

  // ── 流式发送消息（真实模型增量）─────────────────────────────────────────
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

      // 创建用户消息
      const userMsg = await createUserMessage(convId, body.content);
      if (!userMsg.ok) return status(500, buildErrorResponse('internal_error'));
      void updateConversationTitle(convId, body.content);

      // 流式响应
      const encoder = new TextEncoder();
      const abortController = new AbortController();
      let seq = 0;
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

      const stream = new ReadableStream({
        async start(controller): Promise<void> {
          const emit = (event: StreamEvent): void => {
            if (abortController.signal.aborted) return;
            seq += 1;
            const line = JSON.stringify({ ...event, seq }) + '\n';
            try {
              controller.enqueue(encoder.encode(line));
            } catch {
              /* closed */
            }
          };

          // 心跳
          heartbeatTimer = setInterval(() => {
            if (abortController.signal.aborted) return;
            try {
              seq += 1;
              controller.enqueue(encoder.encode(JSON.stringify({ seq, type: 'heartbeat' }) + '\n'));
            } catch {
              // 流已关闭
            }
          }, 15_000);

          try {
            await runAiAgentStreaming(
              {
                conversationId: convId,
                userId: user.userId,
                userMessage: body.content,
                userMessageId: userMsg.value.id,
                signal: abortController.signal,
              },
              (agentEvent) => emitAgentToStream(agentEvent, emit),
            );
          } catch (err) {
            logger.error(
              { err, conversationId: convId, userId: user.userId },
              'AI streaming agent threw unexpectedly',
            );
            if (!abortController.signal.aborted) {
              try {
                seq += 1;
                controller.enqueue(
                  encoder.encode(
                    JSON.stringify({
                      seq,
                      type: 'error',
                      code: 'internal_error',
                      recoverable: false,
                    }) + '\n',
                  ),
                );
              } catch {
                // 流已关闭
              }
            }
          } finally {
            if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
            try {
              controller.close();
            } catch {
              // already closed
            }
          }
        },
        cancel(): void {
          abortController.abort();
          if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
        },
      });

      return new Response(stream, {
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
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

// ─── NDJSON 事件类型（兼容前端）─────────────────────────────────────────────

interface RunStartEvent {
  seq: number;
  type: 'run_start';
  run_id: number;
  assistant_message_id: number;
}

interface PhaseEvent {
  seq: number;
  type: 'phase';
  phase: string;
}

interface ContentDeltaEvent {
  seq: number;
  type: 'content_delta';
  delta: string;
}

interface ItemCardsEvent {
  seq: number;
  type: 'item_cards';
  items: { item_id: number; name: string; price: string; cover_image: string | null }[];
}

interface DoneEvent {
  seq: number;
  type: 'done';
  content_markdown: string;
  status: string;
}

interface ErrorEvent {
  seq: number;
  type: 'error';
  code: string;
  recoverable: boolean;
}

type StreamEvent =
  | RunStartEvent
  | PhaseEvent
  | ContentDeltaEvent
  | ItemCardsEvent
  | DoneEvent
  | ErrorEvent
  | { seq: number; type: 'heartbeat' };

// ─── 事件映射 ──────────────────────────────────────────────────────────────

function emitAgentToStream(event: AgentEvent, emit: (e: StreamEvent) => void): void {
  switch (event.type) {
    case 'run_started':
      emit({
        type: 'run_start',
        run_id: event.runId,
        assistant_message_id: event.assistantMessageId,
        seq: 0,
      });
      break;
    case 'phase_changed':
      emit({ type: 'phase', phase: event.phase, seq: 0 });
      break;
    case 'text_delta':
      emit({ type: 'content_delta', delta: event.delta, seq: 0 });
      break;
    case 'item_cards':
      emit({ type: 'item_cards', items: event.items, seq: 0 });
      break;
    case 'completed':
      emit({ type: 'done', content_markdown: event.contentMarkdown, status: 'completed', seq: 0 });
      break;
    case 'failed':
      emit({ type: 'error', code: event.code, recoverable: event.recoverable, seq: 0 });
      break;
    default:
      break;
  }
}

// ─── 辅助 ──────────────────────────────────────────────────────────────────

function authOrReject(auth: AuthenticatedUser | undefined): { userId: number } | null {
  if (auth === undefined) return null;
  return { userId: auth.userId };
}
