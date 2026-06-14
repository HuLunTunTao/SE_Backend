// AI Agent 编排器 —— 支持 Tool Calling Agent Loop
//
// 主路径: runAgentLoop (LLM 动态选择工具)
// 降级路径: executeAgentRun (原固定工作流，兼容不支持 tools 的 Provider)

import { prisma } from '../../../database/db-client';
import type { Prisma } from '../../../database/schema/client';
import { logger } from '../../../utils/logger';
import {
  classifyIntent,
  type SearchPlan,
  type GroundedItem,
} from './query-intent.service';
import { retrieveItems } from './item-retrieval.service';
import { chatCompletion, type ChatMessage } from './chat-completion-client.service';
import { validateResponse } from './response-grounding.service';
import { SYSTEM_PROMPT, SEARCH_USER_PROMPT_TEMPLATE, ITEM_DETAIL_PROMPT, ITEM_NOT_VISIBLE_TEXT } from './system-prompts';
import { runAgentLoop } from './agent-loop.service';
import {
  createUserMessage,
  createPendingAssistantMessage,
  completeAssistantMessage,
  failAssistantMessage,
  updateConversationTitle,
  touchConversation,
} from './ai-conversation.service';
import type { StreamEvent } from './stream.service';

// ─── 状态类型 ────────────────────────────────────────────────────────────

export interface AgentRunState {
  runId: number;
  conversationId: number;
  userId: number;
  rawInput: string;
  intent: string | null;
  previousSearchPlan: SearchPlan | null;
  searchPlan: SearchPlan | null;
  referencedItemId: number | null;
  groundedItems: GroundedItem[];
  generatedMarkdown: string;
  finalMarkdown: string;
  isSearch: boolean;
  nodeErrors: Array<{ node: string; code: string }>;
  startedAt: number;
}

export interface RunResult {
  runId: number;
  userMessageId: number;
  assistantMessageId: number;
  contentMarkdown: string;
  itemCards: GroundedItem[];
  status: 'completed' | 'failed';
}

// ─── 公开 API ────────────────────────────────────────────────────────────

export async function executeAgentRun(
  conversationId: number,
  userId: number,
  rawInput: string,
  requestKey: string,
  context: {
    previousSearchPlan: SearchPlan | null;
    previousGroundedItems: GroundedItem[];
  },
): Promise<RunResult> {
  const startedAt = Date.now();

  // 创建用户消息和待定 assistant 消息
  const userMsg = await createUserMessage(conversationId, rawInput);
  if (!userMsg.ok) {
    return {
      runId: -1, userMessageId: -1, assistantMessageId: -1,
      contentMarkdown: '抱歉，消息发送失败，请稍后重试。',
      itemCards: [], status: 'failed' as const,
    };
  }

  const pendingMsg = await createPendingAssistantMessage(conversationId);
  if (!pendingMsg.ok) {
    return {
      runId: -1, userMessageId: -1, assistantMessageId: -1,
      contentMarkdown: '抱歉，消息发送失败，请稍后重试。',
      itemCards: [], status: 'failed' as const,
    };
  }

  // 更新标题（首条消息后）
  void updateConversationTitle(conversationId, rawInput);

  // 创建 run 记录
  const run = await prisma.aiAgentRun.create({
    data: {
      conversationId,
      userId,
      requestKey,
      userMessageId: userMsg.value.id,
      assistantMessageId: pendingMsg.value.id,
      status: 'running',
      startedAt: new Date(),
    },
  });

  // 初始状态
  let state: AgentRunState = {
    runId: run.id,
    conversationId,
    userId,
    rawInput,
    intent: null,
    previousSearchPlan: context.previousSearchPlan,
    searchPlan: null,
    referencedItemId: null,
    groundedItems: [],
    generatedMarkdown: '',
    finalMarkdown: '',
    isSearch: false,
    nodeErrors: [],
    startedAt,
  };

  try {
    // ── ROUTE_INTENT ─────────────────────────────────────────────────
    const intentResult = classifyIntent({
      rawInput: state.rawInput,
      previousSearchPlan: state.previousSearchPlan,
      previousGroundedItems: context.previousGroundedItems,
    });

    state.intent = intentResult.intent;
    state.searchPlan = intentResult.searchPlan;
    state.referencedItemId = intentResult.referencedItemId;

    await checkpoint(run.id, 'ROUTE_INTENT', state);

    // ── 检索阶段 ─────────────────────────────────────────────────────
    if (
      intentResult.intent === 'item_search_new' ||
      intentResult.intent === 'item_search_refine' ||
      intentResult.intent === 'item_search_more'
    ) {
      state.isSearch = true;

      if (state.searchPlan !== null) {
        const retrieval = await retrieveItems(state.searchPlan);
        state.groundedItems = retrieval.items;
        if (!retrieval.keywordOk) {
          state.nodeErrors.push({ node: 'RETRIEVE_KEYWORD', code: 'keyword_search_failed' });
        }
        if (!retrieval.semanticOk) {
          state.nodeErrors.push({ node: 'RETRIEVE_SEMANTIC', code: 'semantic_search_failed' });
        }
      }
    }

    if (intentResult.intent === 'item_reference_detail' && intentResult.referencedItemId !== null) {
      state.isSearch = true;
      // 从数据库加载完整商品详情
      const item = await prisma.item.findUnique({
        where: { id: intentResult.referencedItemId },
        select: {
          id: true, name: true, category: true, condition: true,
          price: true, description: true, tradeLocations: true,
          status: true, imageIds: true,
        },
      });

      if (item !== null && item.status === 'on_sale') {
        state.groundedItems = [{
          itemId: item.id,
          name: item.name,
          priceCents: item.price,
          detail: {
            category: item.category,
            condition: CONDITION_LABELS[item.condition] ?? item.condition,
            description: item.description,
            tradeLocations: item.tradeLocations,
            imageIds: item.imageIds,
          },
        }];
      }
      // 商品不可见时 groundedItems 保持空，后续由 VALIDATE_RESPONSE 输出固定提示
    }

    await checkpoint(run.id, 'RETRIEVE', state);

    // ── 构造消息 ─────────────────────────────────────────────────────
    const messages = buildMessages(state);

    // ── GENERATE_RESPONSE ─────────────────────────────────────────────
    const chatResult = await chatCompletion(messages);

    if (chatResult.ok) {
      state.generatedMarkdown = chatResult.value.content;
    } else {
      state.nodeErrors.push({ node: 'GENERATE_RESPONSE', code: chatResult.error });
    }

    await checkpoint(run.id, 'GENERATE_RESPONSE', state);

    // ── VALIDATE_RESPONSE ─────────────────────────────────────────────
    if (state.intent === 'item_reference_detail' && state.groundedItems.length === 0) {
      // 引用商品不可见
      state.finalMarkdown = ITEM_NOT_VISIBLE_TEXT;
    } else if (chatResult.ok && state.generatedMarkdown.length > 0) {
      const validated = validateResponse(
        state.generatedMarkdown,
        state.groundedItems,
        state.isSearch,
      );
      state.finalMarkdown = validated.contentMarkdown;
    } else if (state.isSearch && state.groundedItems.length > 0) {
      // LLM 失败但有搜索结果 → 模板降级
      const validated = validateResponse('', state.groundedItems, true);
      state.finalMarkdown = validated.contentMarkdown;
    } else if (state.isSearch) {
      const validated = validateResponse('', [], true);
      state.finalMarkdown = validated.contentMarkdown;
    } else {
      const validated = validateResponse('', [], false);
      state.finalMarkdown = validated.contentMarkdown;
    }

    await checkpoint(run.id, 'VALIDATE_RESPONSE', state);

    // ── PERSIST_RESULT ────────────────────────────────────────────────
    await completeAssistantMessage(
      pendingMsg.value.id,
      state.finalMarkdown,
      state.groundedItems.map((g) => g.itemId),
    );

    await prisma.aiAgentRun.update({
      where: { id: run.id },
      data: {
        status: 'completed',
        completedAt: new Date(),
        stateJson: state as unknown as Prisma.InputJsonValue,
      },
    });

    void touchConversation(conversationId);

    return {
      runId: run.id,
      userMessageId: userMsg.value.id,
      assistantMessageId: pendingMsg.value.id,
      contentMarkdown: state.finalMarkdown,
      itemCards: state.groundedItems,
      status: 'completed',
    };
  } catch (err) {
    logger.error({ err, runId: run.id }, 'Agent run failed');

    const validated = validateResponse('', state.groundedItems, state.isSearch);
    state.finalMarkdown = validated.contentMarkdown;

    try {
      await completeAssistantMessage(
        pendingMsg.value.id,
        state.finalMarkdown,
        state.groundedItems.map((g) => g.itemId),
      );
    } catch {
      void failAssistantMessage(pendingMsg.value.id, 'internal_error');
    }

    try {
      const now = new Date();
      await prisma.aiAgentRun.update({
        where: { id: run.id },
        data: {
          status: 'failed',
          completedAt: now,
          stateJson: state as unknown as Prisma.InputJsonValue,
          errorCode: 'internal_error',
        },
      });
    } catch {
      // best-effort
    }

    return {
      runId: run.id,
      userMessageId: userMsg.value.id,
      assistantMessageId: pendingMsg.value.id,
      contentMarkdown: state.finalMarkdown,
      itemCards: state.groundedItems,
      status: 'failed',
    };
  }
}

// ─── Prompt 构造 ─────────────────────────────────────────────────────────

const CONDITION_LABELS: Record<string, string> = {
  brand_new: '全新', like_new: '几乎全新', lightly_used: '轻微使用',
  visibly_used: '明显使用', defective: '瑕疵',
};

function buildMessages(state: AgentRunState): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'system', content: SYSTEM_PROMPT }];

  // 商品详情引用
  if (state.intent === 'item_reference_detail' && state.groundedItems.length > 0) {
    const it = state.groundedItems[0]!;
    const detail = it.detail;
    if (detail) {
      const prompt = ITEM_DETAIL_PROMPT
        .replace('{name}', it.name)
        .replace('{category}', detail.category)
        .replace('{condition}', detail.condition)
        .replace('{price}', (it.priceCents / 100).toFixed(2))
        .replace('{locations}', detail.tradeLocations.join('、') || '未指定')
        .replace('{description}', detail.description.slice(0, 500));
      messages.push({ role: 'user', content: prompt });
      return messages;
    }
  }

  // 搜索结果
  if (state.isSearch && state.groundedItems.length > 0) {
    const itemLines = state.groundedItems
      .map(
        (it, idx) =>
          `${idx + 1}. item_id=${it.itemId}; name=${it.name}; price=${(it.priceCents / 100).toFixed(2)};`,
      )
      .join('\n');

    const userPrompt = SEARCH_USER_PROMPT_TEMPLATE.replace('{userInput}', state.rawInput).replace(
      '{itemLines}',
      itemLines,
    );
    messages.push({ role: 'user', content: userPrompt });
    return messages;
  }

  // 普通聊天
  messages.push({ role: 'user', content: state.rawInput });
  return messages;
}

// ─── 检查点 ──────────────────────────────────────────────────────────────

async function checkpoint(runId: number, node: string, state: AgentRunState): Promise<void> {
  try {
    await prisma.aiAgentRun.update({
      where: { id: runId },
      data: {
        currentNode: node,
        stateJson: state as unknown as Prisma.InputJsonValue,
        updatedAt: new Date(),
      },
    });
  } catch (err) {
    logger.warn({ err, runId, node }, 'Checkpoint update failed');
  }
}

// ─── 流式执行 ────────────────────────────────────────────────────────────

export async function executeAgentRunStream(
  conversationId: number,
  userId: number,
  rawInput: string,
  requestKey: string,
  context: { previousSearchPlan: SearchPlan | null; previousGroundedItems: GroundedItem[] },
  userMessageId: number,
  assistantMessageId: number,
  emit: (event: StreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  emit({ type: 'run_start', seq: 0, run_id: 0, assistant_message_id: assistantMessageId });

  // ROUTE_INTENT
  const intentResult = classifyIntent({
    rawInput,
    previousSearchPlan: context.previousSearchPlan,
    previousGroundedItems: context.previousGroundedItems,
  });

  // RETRIEVE
  let groundedItems: GroundedItem[] = [];
  if (
    intentResult.intent === 'item_search_new' ||
    intentResult.intent === 'item_search_refine' ||
    intentResult.intent === 'item_search_more'
  ) {
    emit({ type: 'phase', seq: 0, phase: 'retrieving' });

    if (intentResult.searchPlan !== null && !signal.aborted) {
      const retrieval = await retrieveItems(intentResult.searchPlan);
      groundedItems = retrieval.items;
    }
  }

  if (
    intentResult.intent === 'item_reference_detail' &&
    intentResult.referencedItemId !== null
  ) {
    const item = await prisma.item.findUnique({
      where: { id: intentResult.referencedItemId },
      select: {
        id: true, name: true, category: true, condition: true,
        price: true, description: true, tradeLocations: true,
        status: true, imageIds: true,
      },
    });

    if (item !== null && item.status === 'on_sale') {
      groundedItems = [{
        itemId: item.id, name: item.name, priceCents: item.price,
        detail: {
          category: item.category,
          condition: CONDITION_LABELS[item.condition] ?? item.condition,
          description: item.description,
          tradeLocations: item.tradeLocations,
          imageIds: item.imageIds,
        },
      }];
    } else {
      // 商品不可见
      emit({
        type: 'done', seq: 0,
        content_markdown: ITEM_NOT_VISIBLE_TEXT,
        status: 'completed',
      });
      return;
    }
  }

  // 商品卡片事件
  if (groundedItems.length > 0) {
    emit({
      type: 'item_cards',
      seq: 0,
      items: groundedItems.map((it) => ({
        item_id: it.itemId,
        name: it.name,
        price: (it.priceCents / 100).toFixed(2),
      })),
    });
  }

  const isSearch = groundedItems.length > 0;

  if (signal.aborted) return;
  emit({ type: 'phase', seq: 0, phase: 'generating' });

  // GENERATE
  const messages = buildMessages({
    runId: 0, conversationId, userId, rawInput,
    intent: intentResult.intent, previousSearchPlan: context.previousSearchPlan,
    searchPlan: intentResult.searchPlan, referencedItemId: intentResult.referencedItemId,
    groundedItems, generatedMarkdown: '', finalMarkdown: '', isSearch,
    nodeErrors: [], startedAt: Date.now(),
  });

  const chatResult = await chatCompletion(messages);

  if (signal.aborted) return;

  let finalMarkdown: string;

  if (chatResult.ok) {
    // 流式输出内容
    const content = chatResult.value.content;
    const { typewriterStream } = await import('./stream.service');
    await typewriterStream(content, emit, signal);

    const validated = validateResponse(content, groundedItems, isSearch);
    finalMarkdown = validated.contentMarkdown;
  } else {
    // 降级
    const validated = validateResponse('', groundedItems, isSearch);
    finalMarkdown = validated.contentMarkdown;
  }

  emit({
    type: 'done',
    seq: 0,
    content_markdown: finalMarkdown,
    status: chatResult.ok ? 'completed' : 'failed',
  });

  // PERSIST
  try {
    await completeAssistantMessage(assistantMessageId, finalMarkdown, groundedItems.map((g) => g.itemId));
    await prisma.aiAgentRun.create({
      data: {
        conversationId, userId, requestKey,
        userMessageId, assistantMessageId,
        status: chatResult.ok ? 'completed' : 'failed',
        startedAt: new Date(),
        completedAt: new Date(),
      },
    });
    void touchConversation(conversationId);
  } catch (err) {
    logger.error({ err }, 'Failed to persist stream result');
  }
}
