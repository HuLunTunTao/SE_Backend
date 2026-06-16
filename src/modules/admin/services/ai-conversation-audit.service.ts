// 管理员 AI 对话审计 service
import { prisma } from '../../../database/db-client';
import type { Result } from '../../../utils/result';
import type { Pagination } from '../../../utils/api-response';
import { normalizePageQuery, toPrismaPagination, buildPagination } from '../../../utils/pagination';
import type {
  AiConversationListItemDto,
  AiConversationMessageDto,
  AiAgentRunSummaryDto,
  AiToolExecutionDto,
} from '../dto';

// ─── 对话列表 ─────────────────────────────────────────────────────────

export async function listAiConversations(
  page: number,
  pageSize: number,
  filters?: { status?: string; keyword?: string },
): Promise<
  Result<{ list: AiConversationListItemDto[]; pagination: Pagination }, 'internal_error'>
> {
  try {
    const query = normalizePageQuery({ page, pageSize });
    const { skip, take } = toPrismaPagination(query);

    const where: Record<string, unknown> = {};
    if (filters?.status && filters.status !== 'all') {
      where['status'] = filters.status;
    }

    // keyword: 匹配用户昵称或对话标题
    const keywordWhere = filters?.keyword
      ? {
          OR: [
            { user: { nickname: { contains: filters.keyword, mode: 'insensitive' as const } } },
            { title: { contains: filters.keyword, mode: 'insensitive' as const } },
          ],
        }
      : {};

    const [convs, total] = await Promise.all([
      prisma.aiConversation.findMany({
        where: { ...where, ...keywordWhere },
        orderBy: { lastMessageAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          userId: true,
          title: true,
          status: true,
          lastMessageAt: true,
          createdAt: true,
          user: { select: { nickname: true } },
          _count: { select: { messages: true } },
        },
      }),
      prisma.aiConversation.count({ where: { ...where, ...keywordWhere } }),
    ]);

    return {
      ok: true,
      value: {
        list: convs.map((c) => ({
          conversation_id: c.id,
          user_id: c.userId,
          user_nickname: c.user.nickname,
          title: c.title,
          status: c.status,
          message_count: c._count.messages,
          last_message_at: Math.floor(c.lastMessageAt.getTime() / 1000),
          created_at: Math.floor(c.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(query, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 对话详情 ─────────────────────────────────────────────────────────

export async function getAiConversation(
  conversationId: number,
): Promise<Result<AiConversationListItemDto, 'not_found' | 'internal_error'>> {
  try {
    const c = await prisma.aiConversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        userId: true,
        title: true,
        status: true,
        lastMessageAt: true,
        createdAt: true,
        user: { select: { nickname: true } },
        _count: { select: { messages: true } },
      },
    });
    if (c === null) return { ok: false, error: 'not_found' };

    return {
      ok: true,
      value: {
        conversation_id: c.id,
        user_id: c.userId,
        user_nickname: c.user.nickname,
        title: c.title,
        status: c.status,
        message_count: c._count.messages,
        last_message_at: Math.floor(c.lastMessageAt.getTime() / 1000),
        created_at: Math.floor(c.createdAt.getTime() / 1000),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 消息列表 ─────────────────────────────────────────────────────────

export async function listAiMessages(
  conversationId: number,
  page: number,
  pageSize: number,
): Promise<
  Result<
    { list: AiConversationMessageDto[]; pagination: Pagination },
    'not_found' | 'internal_error'
  >
> {
  try {
    const conv = await prisma.aiConversation.findUnique({
      where: { id: conversationId },
      select: { id: true },
    });
    if (conv === null) return { ok: false, error: 'not_found' };

    const query = normalizePageQuery({ page, pageSize });
    const { skip, take } = toPrismaPagination(query);

    const [msgs, total] = await Promise.all([
      prisma.aiMessage.findMany({
        where: { conversationId },
        orderBy: { createdAt: 'asc' },
        skip,
        take,
        select: {
          id: true,
          role: true,
          contentMarkdown: true,
          status: true,
          retrievedItemIds: true,
          errorCode: true,
          createdAt: true,
        },
      }),
      prisma.aiMessage.count({ where: { conversationId } }),
    ]);

    return {
      ok: true,
      value: {
        list: msgs.map((m) => ({
          message_id: m.id,
          role: m.role as 'user' | 'assistant',
          content_markdown: m.contentMarkdown,
          status: m.status,
          retrieved_item_ids: m.retrievedItemIds,
          error_code: m.errorCode ?? null,
          created_at: Math.floor(m.createdAt.getTime() / 1000),
        })),
        pagination: buildPagination(query, total),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

// ─── Agent 运行列表 ───────────────────────────────────────────────────

export async function listAiAgentRuns(
  conversationId: number,
): Promise<Result<AiAgentRunSummaryDto[], 'not_found' | 'internal_error'>> {
  try {
    const conv = await prisma.aiConversation.findUnique({
      where: { id: conversationId },
      select: { id: true },
    });
    if (conv === null) return { ok: false, error: 'not_found' };

    const runs = await prisma.aiAgentRun.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        status: true,
        assistantMessageId: true,
        stateJson: true,
        startedAt: true,
        completedAt: true,
      },
    });

    return {
      ok: true,
      value: runs.map((r) => {
        const state = (r.stateJson as Record<string, unknown>) ?? {};
        return {
          run_id: r.id,
          assistant_message_id: r.assistantMessageId,
          status: r.status,
          model_name: (state['modelName'] as string) ?? null,
          model_call_count: (state['modelCallCount'] as number) ?? 0,
          tool_call_count: (state['toolCallCount'] as number) ?? 0,
          stop_reason: (state['stopReason'] as string) ?? null,
          started_at: r.startedAt ? Math.floor(r.startedAt.getTime() / 1000) : null,
          completed_at: r.completedAt ? Math.floor(r.completedAt.getTime() / 1000) : null,
        };
      }),
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}

// ─── 单次运行详情 + 工具执行 ─────────────────────────────────────────

export async function getAiAgentRunDetail(
  conversationId: number,
  runId: number,
): Promise<
  Result<
    { run: AiAgentRunSummaryDto; tool_executions: AiToolExecutionDto[] },
    'not_found' | 'internal_error'
  >
> {
  try {
    const run = await prisma.aiAgentRun.findFirst({
      where: { id: runId, conversationId },
      select: {
        id: true,
        status: true,
        assistantMessageId: true,
        stateJson: true,
        startedAt: true,
        completedAt: true,
        toolExecutions: {
          orderBy: { startedAt: 'asc' },
          select: {
            id: true,
            toolCallId: true,
            toolName: true,
            argumentsJson: true,
            status: true,
            resultSummaryJson: true,
            durationMs: true,
          },
        },
      },
    });
    if (run === null) return { ok: false, error: 'not_found' };

    const state = (run.stateJson as Record<string, unknown>) ?? {};

    return {
      ok: true,
      value: {
        run: {
          run_id: run.id,
          assistant_message_id: run.assistantMessageId,
          status: run.status,
          model_name: (state['modelName'] as string) ?? null,
          model_call_count: (state['modelCallCount'] as number) ?? 0,
          tool_call_count: (state['toolCallCount'] as number) ?? 0,
          stop_reason: (state['stopReason'] as string) ?? null,
          started_at: run.startedAt ? Math.floor(run.startedAt.getTime() / 1000) : null,
          completed_at: run.completedAt ? Math.floor(run.completedAt.getTime() / 1000) : null,
        },
        tool_executions: run.toolExecutions.map((t) => ({
          tool_execution_id: t.id,
          tool_call_id: t.toolCallId,
          tool_name: t.toolName,
          arguments_json: t.argumentsJson,
          status: t.status,
          result_summary_json: t.resultSummaryJson,
          duration_ms: t.durationMs,
        })),
      },
    };
  } catch {
    return { ok: false, error: 'internal_error' };
  }
}
